"use client";
// Voice input (speech-to-text) and voice output (text-to-speech) through the backend and Gemini.
// Voice output falls back to the browser's own voice only when Gemini can't answer (quota used up, outage):
// that voice may switch or pause inside mixed Urdu / English replies and depends on installed voices, so it is a fallback.
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "@/lib/api";

/** Language the customer will speak in; it decides the script of the transcript. */
export type VoiceLang = "ur" | "ro" | "en";
export type ReplyLang = "en" | "ur" | "ro";

function canRecord() {
  return typeof window !== "undefined" && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== "undefined";
}

function pickMime() {
  for (const m of ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"]) {
    if (MediaRecorder.isTypeSupported?.(m)) return m;
  }
  return "";
}
/** Convert any recorded audio (webm/ogg/mp4) to 16 kHz mono 16-bit WAV, which every transcription API accepts. */
async function toWav16k(b: Blob): Promise<Blob> {
  const ctx = new AudioContext();
  let decoded: AudioBuffer;
  try { decoded = await ctx.decodeAudioData(await b.arrayBuffer()); } finally { ctx.close().catch(() => {}); }
  const sr = 16000;
  const off = new OfflineAudioContext(1, Math.max(1, Math.ceil(decoded.duration * sr)), sr);
  const src = off.createBufferSource();
  src.buffer = decoded;
  src.connect(off.destination);
  src.start();
  const pcm = (await off.startRendering()).getChannelData(0);
  const out = new DataView(new ArrayBuffer(44 + pcm.length * 2));
  const w = (o: number, s: string) => { for (let i = 0; i < s.length; i++) out.setUint8(o + i, s.charCodeAt(i)); };
  w(0, "RIFF"); out.setUint32(4, 36 + pcm.length * 2, true); w(8, "WAVE"); w(12, "fmt ");
  out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 1, true); out.setUint32(24, sr, true);
  out.setUint32(28, sr * 2, true); out.setUint16(32, 2, true); out.setUint16(34, 16, true); w(36, "data"); out.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) out.setInt16(44 + i * 2, Math.max(-1, Math.min(1, pcm[i])) * 0x7fff, true);
  return new Blob([out.buffer], { type: "audio/wav" });
}

function blobToBase64(b: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
    r.onerror = () => reject(r.error);
    r.readAsDataURL(b);
  });
}

type MediaState = { rec: MediaRecorder; stream: MediaStream; ctx: AudioContext; timer: number; discard: boolean };

// ----- browser speech recognition (fallback when Gemini's quota is used up) -----
const STT_PAUSE_KEY = "bazaarai.stt.geminiPausedUntil";
let sttPausedUntil = 0;
try { sttPausedUntil = Number(sessionStorage.getItem(STT_PAUSE_KEY) ?? 0) || 0; } catch { /* no storage (SSR / private mode) */ }
function pauseGeminiStt(seconds: number) {
  sttPausedUntil = Date.now() + seconds * 1000;
  try { sessionStorage.setItem(STT_PAUSE_KEY, String(sttPausedUntil)); } catch { /* ignore */ }
}
const geminiSttPaused = () => Date.now() < sttPausedUntil;
const minutesLeft = () => Math.max(1, Math.round((sttPausedUntil - Date.now()) / 60000));

function browserRecognizer(): any {
  if (typeof window === "undefined") return null;
  const w = window as any;
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}
// Roman Urdu can't come from browser recognition: Urdu speech is written in Urdu script there
const BROWSER_LANG: Record<VoiceLang, string> = { ur: "ur-PK", ro: "ur-PK", en: "en-US" };

/**
 * Speech-to-text. Gemini first (record, then /api/transcribe). When Gemini's quota is used up (HTTP 429) the mic
 * switches to the browser's own speech recognition until Google's retry time, then goes back to Gemini by itself.
 * `onFinal` receives the transcript once the speaker stops talking.
 */
export function useSpeechRecognition(onFinal: (text: string) => void) {
  const [supported, setSupported] = useState(false);
  const [listening, setListening] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [interim, setInterim] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null); // informational, e.g. "using the browser's recognition"
  const [engine, setEngine] = useState<"gemini" | "browser">("gemini");

  const mediaRef = useRef<MediaState | null>(null);
  const recogRef = useRef<any>(null);
  const onFinalRef = useRef(onFinal);
  onFinalRef.current = onFinal;

  useEffect(() => {
    setSupported(canRecord() || !!browserRecognizer());
    setEngine(geminiSttPaused() ? "browser" : "gemini");
  }, []);

  const stopRec = useCallback((discard: boolean) => {
    const m = mediaRef.current;
    if (!m) return;
    m.discard = discard;
    if (m.rec.state !== "inactive") m.rec.stop();
  }, []);

  // ---- browser recognition
  const startBrowser = useCallback((lang: VoiceLang) => {
    const Ctor = browserRecognizer();
    if (!Ctor) { setError(`Gemini's voice typing is paused for about ${minutesLeft()} min and this browser has no speech recognition of its own. Please type your message for now.`); return; }
    recogRef.current?.abort();
    const rec = new Ctor();
    rec.lang = BROWSER_LANG[lang];
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;
    let finalText = "";
    rec.onresult = (e: any) => {
      let fin = "", mid = "";
      for (let i = 0; i < e.results.length; i++) { const r = e.results[i]; if (r.isFinal) fin += r[0].transcript; else mid += r[0].transcript; }
      finalText = fin;
      setInterim((fin + " " + mid).trim() || "Listening…");
    };
    rec.onerror = (e: any) => {
      const msg: Record<string, string> = {
        "not-allowed": "Microphone permission was denied.",
        "service-not-allowed": "Microphone permission was denied.",
        "no-speech": "No speech heard. Try again.",
        "audio-capture": "No microphone found.",
        // the browser's speech service is unreachable (common in Brave, Opera, VS Code's browser, or behind a VPN/firewall)
        "network": `The browser's own speech recognition can't reach its server either. Please type your message, or use the mic again in about ${minutesLeft()} min when Gemini's voice typing is back.`,
        "language-not-supported": "This browser can't recognise that language. Try the EN option or type your message.",
      };
      if (e.error !== "aborted") setError(msg[e.error] ?? `Voice input error: ${e.error}`);
    };
    rec.onend = () => {
      recogRef.current = null;
      setListening(false);
      setInterim("");
      const t = finalText.trim();
      if (t) onFinalRef.current(t);
    };
    recogRef.current = rec;
    try { rec.start(); setListening(true); setInterim("Listening… (browser speech recognition)"); }
    catch { setListening(false); setError("Could not start the browser's speech recognition."); }
  }, []);

  // ---- Gemini: record, auto-stop on silence, send to /api/transcribe
  const startGemini = useCallback(async (lang: VoiceLang) => {
    if (!canRecord()) { startBrowser(lang); return; }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch {
      setError("Microphone permission was denied, or no microphone was found.");
      setListening(false);
      return;
    }
    const mime = pickMime();
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };

    // simple voice-activity detection: stop ~1.5s after the speaker goes quiet, give up after 7s of silence, cap at 30s
    const ctx = new AudioContext();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    ctx.createMediaStreamSource(stream).connect(analyser);
    const buf = new Uint8Array(analyser.fftSize);
    const t0 = performance.now();
    let heard = false, lastLoud = t0;
    const timer = window.setInterval(() => {
      analyser.getByteTimeDomainData(buf);
      let sum = 0;
      for (const v of buf) { const x = (v - 128) / 128; sum += x * x; }
      const rms = Math.sqrt(sum / buf.length);
      const now = performance.now();
      if (rms > 0.03) { heard = true; lastLoud = now; }
      if ((heard && now - lastLoud > 1500) || now - t0 > 30000) stopRec(false);
      else if (!heard && now - t0 > 7000) { setError("No speech heard. Try again."); stopRec(true); }
    }, 100);

    const state: MediaState = { rec, stream, ctx, timer, discard: false };
    mediaRef.current = state;

    rec.onstop = async () => {
      window.clearInterval(state.timer);
      state.stream.getTracks().forEach((t) => t.stop());
      state.ctx.close().catch(() => {});
      mediaRef.current = null;
      setListening(false);
      setInterim("");
      if (state.discard || !chunks.length) return;
      setTranscribing(true);
      try {
        const raw = new Blob(chunks, { type: rec.mimeType || mime || "audio/webm" });
        const blob = await toWav16k(raw).catch(() => raw); // Gemini doesn't accept webm; fall back to raw if decoding fails
        const audio = await blobToBase64(blob);
        const r = await api<{ text: string }>("/api/transcribe", { body: { audio, mimeType: blob.type, lang } });
        const t = r.text.trim();
        if (t) onFinalRef.current(t); else setError("Couldn't make out any words. Try again.");
      } catch (e: any) {
        if (e instanceof ApiError && e.status === 429) {
          // this recording can't be re-used by the browser recogniser, so ask the user to say it once more
          pauseGeminiStt(Number((e.data as any)?.retry_after_s) || 600);
          setEngine("browser");
          setNotice(browserRecognizer()
            ? `Gemini's free voice-typing limit is used up for now, so the mic now uses the browser's speech recognition. Please tap the mic and say that again. Gemini comes back in about ${minutesLeft()} min.`
            : null);
          if (!browserRecognizer()) setError(`Gemini's free voice-typing limit is used up for about ${minutesLeft()} min, and this browser has no speech recognition of its own. Please type your message.`);
        } else {
          setError(e.message || "Transcription failed.");
        }
      } finally {
        setTranscribing(false);
      }
    };

    rec.start(250);
    setListening(true);
    setInterim("Recording… speak now (tap ■ when done)");
  }, [stopRec, startBrowser]);

  const start = useCallback((lang: VoiceLang) => {
    setError(null);
    if (geminiSttPaused()) {
      setEngine("browser");
      setNotice(`Using the browser's speech recognition while Gemini's voice-typing limit resets (about ${minutesLeft()} min).${lang === "ro" ? " Roman Urdu isn't available here: Urdu speech is written in Urdu script." : ""}`);
      startBrowser(lang);
      return;
    }
    if (engine === "browser") { setEngine("gemini"); setNotice(null); } // the pause is over: back to Gemini
    startGemini(lang);
  }, [engine, startBrowser, startGemini]);

  const stop = useCallback(() => {
    if (mediaRef.current) stopRec(false);
    else recogRef.current?.stop();
  }, [stopRec]);

  useEffect(() => () => { stopRec(true); recogRef.current?.abort(); }, [stopRec]);

  return { supported, listening, transcribing, interim, error, notice, engine, start, stop };
}

// ---------- text-to-speech: Gemini first, the browser's own voice as a fallback ----------
// The whole reply goes to the backend in one request, so Urdu, Roman Urdu and English words in the same sentence
// are spoken by one Gemini voice with no pause in the middle. Gemini's free tier allows only ~10 voice requests per
// model per day, so when the backend reports the quota is used up (HTTP 429) or the voice fails, the reply is read
// by the browser's built-in voice instead. After a 429, Gemini is skipped until Google's retry time has passed.

export type VoiceEngine = "gemini" | "browser";
export type SpeakResult = { ok: boolean; engine?: VoiceEngine; error?: string; notice?: string };

const audioCache = new Map<string, string>(); // text -> object URL, so replaying a reply costs nothing
const COOLDOWN_KEY = "bazaarai.tts.geminiPausedUntil";
let geminiPausedUntil = 0;
try { geminiPausedUntil = Number(sessionStorage.getItem(COOLDOWN_KEY) ?? 0) || 0; } catch { /* no storage (SSR / private mode) */ }
function pauseGemini(seconds: number) {
  geminiPausedUntil = Date.now() + seconds * 1000;
  try { sessionStorage.setItem(COOLDOWN_KEY, String(geminiPausedUntil)); } catch { /* ignore */ }
}
const geminiPaused = () => Date.now() < geminiPausedUntil;

function wavUrl(b64: string): string {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }));
}

// ----- browser voice (fallback) -----
const URDU_SCRIPT = /[؀-ۿ]/;

/** Same spoken-form cleanup the backend does: Rs 9,500 -> "9500 rupees/rupay/روپے", COD -> letters. */
function speakable(text: string, urdu: boolean, roman: boolean): string {
  const rupees = urdu ? "روپے" : roman ? "rupay" : "rupees";
  return text
    .replace(/[*_`#>~|]/g, " ")
    .replace(/\p{Extended_Pictographic}|️/gu, " ")
    .replace(/(\d),(?=\d{3}\b)/g, "$1")
    .replace(/(?:\bRs\.?|\bPKR|₨)\s*(\d+(?:\.\d+)?)/gi, `$1 ${rupees}`)
    .replace(/\bCOD\b/g, urdu ? "سی او ڈی" : "C O D")
    .replace(/\s+/g, " ")
    .trim();
}

function loadVoices(): Promise<SpeechSynthesisVoice[]> {
  const synth = window.speechSynthesis;
  const now = synth.getVoices();
  if (now.length) return Promise.resolve(now);
  return new Promise((resolve) => {
    const done = () => { synth.removeEventListener("voiceschanged", done); resolve(synth.getVoices()); };
    synth.addEventListener("voiceschanged", done);
    setTimeout(done, 1500); // some browsers never fire the event
  });
}
const pickVoice = (voices: SpeechSynthesisVoice[], prefs: string[]) => {
  for (const p of prefs) {
    const v = voices.find((x) => x.lang.toLowerCase().replace("_", "-").startsWith(p));
    if (v) return v;
  }
  return null;
};
/** Sentence-sized chunks; some browsers cut off long utterances. */
function chunks(text: string, max = 180): string[] {
  const out: string[] = []; let cur = "";
  for (const p of text.split(/(?<=[.!?۔؟])\s+/)) {
    if ((cur + " " + p).length > max && cur) { out.push(cur); cur = p; } else cur = cur ? `${cur} ${p}` : p;
  }
  if (cur) out.push(cur);
  return out;
}

export function useSpeechSynthesis() {
  const [supported, setSupported] = useState(false);
  const [speakingId, setSpeakingId] = useState<number | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const token = useRef(0);

  useEffect(() => {
    setSupported(typeof window !== "undefined" && (typeof Audio !== "undefined" || "speechSynthesis" in window));
  }, []);

  const cancel = useCallback(() => {
    token.current++;
    audioRef.current?.pause();
    audioRef.current = null;
    if (typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.cancel();
    setSpeakingId(null);
  }, []);

  /** Read with the browser's built-in voice. Fails only if no voice fits (e.g. Urdu script with no Urdu voice installed). */
  const speakWithBrowser = useCallback(async (text: string, id: number, my: number, lang?: ReplyLang): Promise<SpeakResult> => {
    if (!("speechSynthesis" in window)) return { ok: false, error: "This browser has no built-in voice." };
    const urdu = URDU_SCRIPT.test(text);
    const roman = !urdu && lang === "ro";
    const voices = await loadVoices();
    // Urdu script needs a real Urdu voice; Roman Urdu reads best with a South Asian English voice
    const voice = urdu ? pickVoice(voices, ["ur-pk", "ur"])
      : roman ? pickVoice(voices, ["en-pk", "en-in", "en-gb", "en"])
      : pickVoice(voices, ["en-pk", "en-in", "en-gb", "en-us", "en"]);
    if (urdu && !voice)
      return { ok: false, error: "Gemini's voice is unavailable and no Urdu voice is installed for the browser to use. On Windows: Settings → Time & language → Speech → Add voices → Urdu." };
    if (my !== token.current) return { ok: true, engine: "browser" };
    const synth = window.speechSynthesis;
    synth.cancel();
    const parts = chunks(speakable(text, urdu, roman));
    parts.forEach((p, i) => {
      const u = new SpeechSynthesisUtterance(p);
      if (voice) { u.voice = voice; u.lang = voice.lang; }
      if (i === parts.length - 1) {
        const done = () => { if (my === token.current) setSpeakingId(null); };
        u.onend = done; u.onerror = done;
      }
      synth.speak(u);
    });
    return { ok: true, engine: "browser" };
  }, []);

  /** Speaks one reply: Gemini's voice when available, otherwise the browser's voice. */
  const speak = useCallback(async (text: string, id: number, lang?: ReplyLang): Promise<SpeakResult> => {
    if (!supported) return { ok: false, error: "Audio playback is not supported in this browser." };
    cancel();
    const my = ++token.current;
    setSpeakingId(id);
    const key = `${lang ?? "ur"}|${text}`;
    const fail = (r: SpeakResult) => { if (my === token.current) { audioRef.current = null; setSpeakingId(null); } return r; };

    let notice: string | undefined;
    let url = audioCache.get(key);
    if (!url && geminiPaused())
      notice = `Gemini's free voice limit is used up for now, so the browser's voice is reading replies. Gemini's voice comes back in about ${Math.max(1, Math.round((geminiPausedUntil - Date.now()) / 60000))} min.`;
    if (!url && !geminiPaused()) {
      try {
        const r = await api<{ audio: string }>("/api/tts", { body: { text: text.slice(0, 700), lang: lang ?? "ur" } });
        url = wavUrl(r.audio);
        audioCache.set(key, url);
      } catch (e: any) {
        if (e instanceof ApiError && e.status === 429) {
          const wait = Number((e.data as any)?.retry_after_s) || 600;
          pauseGemini(wait);
          notice = `Gemini's free voice limit is used up for now, so the browser's voice is reading replies. Gemini's voice comes back in about ${Math.max(1, Math.round(wait / 60))} min.`;
        } else {
          notice = "Gemini's voice isn't available right now, so the browser's voice read this reply.";
        }
      }
    }
    if (my !== token.current) return { ok: true }; // stopped or replaced while generating

    if (url) {
      try {
        const a = new Audio(url);
        audioRef.current = a;
        const done = () => { if (my === token.current) { audioRef.current = null; setSpeakingId(null); } };
        a.onended = done; a.onerror = done;
        await a.play();
        return { ok: true, engine: "gemini" };
      } catch { notice = "Gemini's audio couldn't be played, so the browser's voice read this reply."; }
    }

    const b = await speakWithBrowser(text, id, my, lang);
    return b.ok ? { ...b, notice } : fail({ ok: false, error: b.error });
  }, [supported, cancel, speakWithBrowser]);

  useEffect(() => () => {
    audioRef.current?.pause();
    if (typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.cancel();
  }, []);

  return { supported, speak, cancel, speakingId };
}
