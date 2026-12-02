"use client";
// Voice input (speech-to-text) and voice output (text-to-speech).
// Voice input tries the browser's built-in recognition first (Chrome/Edge). If that is unavailable or its speech
// service can't be reached (Firefox, Brave, Opera, VPN/firewall, "network" error), it records audio with
// MediaRecorder and sends it to the backend's /api/transcribe (Gemini or Whisper).
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { URDU_CHAR, normalizeForSpeech, segmentByScript } from "@/lib/speechText";

/** Language the customer will speak in. "ro" (Roman Urdu output) always uses server transcription. */
export type VoiceLang = "ur" | "ro" | "en";
export type ReplyLang = "en" | "ur" | "ro";

const BROWSER_LANG: Record<VoiceLang, string> = { ur: "ur-PK", ro: "ur-PK", en: "en-US" };
const FORCE_SERVER_KEY = "bazaarai.voice.server";

function getRecognitionCtor(): any {
  if (typeof window === "undefined") return null;
  const w = window as any;
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}
function canRecord() {
  return typeof window !== "undefined" && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== "undefined";
}
function readForceServer() { try { return localStorage.getItem(FORCE_SERVER_KEY) === "1"; } catch { return false; } }
function writeForceServer() { try { localStorage.setItem(FORCE_SERVER_KEY, "1"); } catch { /* ignore */ } }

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

// errors from the browser's recogniser meaning "its speech service is unusable here" -> fall back to the server
const FALLBACK_ERRORS = new Set(["network", "language-not-supported", "service-not-allowed"]);

type MediaState = { rec: MediaRecorder; stream: MediaStream; ctx: AudioContext; timer: number; discard: boolean };

/** Speech-to-text. `onFinal` receives the transcript once the user stops talking. */
export function useSpeechRecognition(onFinal: (text: string) => void) {
  const [supported, setSupported] = useState(false);
  const [listening, setListening] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [interim, setInterim] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<"browser" | "server">("browser");

  const recRef = useRef<any>(null);
  const finalRef = useRef("");
  const fallbackRef = useRef<VoiceLang | null>(null);
  const mediaRef = useRef<MediaState | null>(null);
  const onFinalRef = useRef(onFinal);
  onFinalRef.current = onFinal;

  useEffect(() => {
    const native = !!getRecognitionCtor();
    setSupported(native || canRecord());
    setMode(!native || readForceServer() ? "server" : "browser");
  }, []);

  const stopRec = useCallback((discard: boolean) => {
    const m = mediaRef.current;
    if (!m) return;
    m.discard = discard;
    if (m.rec.state !== "inactive") m.rec.stop();
  }, []);

  // ---------- server mode: record, auto-stop on silence, send to /api/transcribe ----------
  const startRecording = useCallback(async (lang: VoiceLang) => {
    if (!canRecord()) { setError("Voice input is not supported in this browser."); setListening(false); return; }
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
        setError(e.message || "Transcription failed.");
      } finally {
        setTranscribing(false);
      }
    };

    rec.start(250);
    setListening(true);
    setInterim("Recording… speak now (tap ■ when done)");
  }, [stopRec]);

  // ---------- browser mode ----------
  const startBrowser = useCallback((lang: VoiceLang) => {
    const Ctor = getRecognitionCtor();
    recRef.current?.abort();
    const rec = new Ctor();
    rec.lang = BROWSER_LANG[lang];
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;
    finalRef.current = "";
    fallbackRef.current = null;

    rec.onresult = (e: any) => {
      let fin = "", mid = "";
      for (let i = 0; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) fin += r[0].transcript; else mid += r[0].transcript;
      }
      finalRef.current = fin;
      setInterim((fin + " " + mid).trim());
    };
    rec.onerror = (e: any) => {
      if (FALLBACK_ERRORS.has(e.error) && canRecord()) {
        // browser speech service unreachable: remember it and switch to recording + server transcription
        fallbackRef.current = lang;
        writeForceServer();
        setMode("server");
        return;
      }
      const msg: Record<string, string> = {
        "not-allowed": "Microphone permission was denied.",
        "no-speech": "No speech heard. Try again.",
        "audio-capture": "No microphone found.",
        "network": "The browser's speech service is unreachable.",
      };
      if (e.error !== "aborted") setError(msg[e.error] ?? `Voice input error: ${e.error}`);
    };
    rec.onend = () => {
      recRef.current = null;
      if (fallbackRef.current) { const l = fallbackRef.current; fallbackRef.current = null; startRecording(l); return; }
      setListening(false);
      setInterim("");
      const t = finalRef.current.trim();
      if (t) onFinalRef.current(t);
    };

    recRef.current = rec;
    try { rec.start(); setListening(true); setInterim(""); } catch { setListening(false); }
  }, [startRecording]);

  const start = useCallback((lang: VoiceLang) => {
    setError(null);
    if (mode === "server" || lang === "ro" || !getRecognitionCtor()) startRecording(lang);
    else startBrowser(lang);
  }, [mode, startBrowser, startRecording]);

  const stop = useCallback(() => {
    if (mediaRef.current) stopRec(false);
    else recRef.current?.stop();
  }, [stopRec]);

  useEffect(() => () => { recRef.current?.abort(); stopRec(true); }, [stopRec]);

  return { supported, listening, transcribing, interim, error, mode, start, stop };
}

// ---------- text-to-speech ----------
// Each reply is split into Urdu-script and Latin-script runs and every run is spoken with a matching voice, so English
// words inside an Urdu reply ("Rs", COD, product names) are not read with an Urdu accent and vice versa. Roman Urdu replies
// are first converted to Urdu script by the server (/api/speech-text), because a voice reading Roman letters sounds English.

function pickVoice(voices: SpeechSynthesisVoice[], prefs: string[]) {
  for (const p of prefs) {
    const v = voices.find((x) => x.lang.toLowerCase().replace("_", "-").startsWith(p));
    if (v) return v;
  }
  return null;
}

/** Split long text into sentence-sized chunks; some browsers cut off long utterances. */
function chunk(text: string, max = 180): string[] {
  const parts = text.replace(/\s+/g, " ").split(/(?<=[.!?۔؟\n])\s+/);
  const out: string[] = [];
  let cur = "";
  for (const p of parts) {
    if ((cur + " " + p).length > max && cur) { out.push(cur); cur = p; } else cur = cur ? `${cur} ${p}` : p;
  }
  if (cur) out.push(cur);
  return out;
}

const urduSpeechCache = new Map<string, { text: string; converted: boolean }>();
async function toUrduSpeech(text: string) {
  const hit = urduSpeechCache.get(text);
  if (hit) return hit;
  const r = await api<{ text: string; converted: boolean }>("/api/speech-text", { body: { text } });
  urduSpeechCache.set(text, r);
  return r;
}

export function useSpeechSynthesis() {
  const [supported, setSupported] = useState(false);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [speakingId, setSpeakingId] = useState<number | null>(null);
  const token = useRef(0);

  useEffect(() => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    setSupported(true);
    const load = () => setVoices(window.speechSynthesis.getVoices());
    load();
    window.speechSynthesis.addEventListener("voiceschanged", load);
    return () => {
      window.speechSynthesis.removeEventListener("voiceschanged", load);
      window.speechSynthesis.cancel();
    };
  }, []);

  const cancel = useCallback(() => {
    token.current++;
    if (typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.cancel();
    setSpeakingId(null);
  }, []);

  /** Returns false if no suitable voice is installed (e.g. no Urdu voice). */
  const speak = useCallback(async (text: string, id: number, lang?: ReplyLang): Promise<boolean> => {
    if (!supported) return false;
    const synth = window.speechSynthesis;
    synth.cancel();
    const my = ++token.current;
    setSpeakingId(id);

    // Roman Urdu -> Urdu script (server side). If that is not possible the Roman text is read with the English voice.
    let spoken = text;
    if (lang === "ro" && !URDU_CHAR.test(text)) {
      try { spoken = (await toUrduSpeech(text)).text; } catch { /* keep Roman text */ }
      if (my !== token.current) return true; // stopped or replaced while converting
    }

    const segs = segmentByScript(normalizeForSpeech(spoken));
    const urVoice = pickVoice(voices, ["ur-pk", "ur"]);
    const enVoice = pickVoice(voices, ["en-pk", "en-us", "en-gb", "en-in", "en"]);
    if (segs.some((s) => s.script === "ur") && !urVoice) { setSpeakingId(null); return false; }

    const utterances: SpeechSynthesisUtterance[] = [];
    for (const seg of segs) {
      const voice = seg.script === "ur" ? urVoice : enVoice;
      for (const piece of chunk(seg.text)) {
        const u = new SpeechSynthesisUtterance(piece);
        if (voice) { u.voice = voice; u.lang = voice.lang; } else u.lang = seg.script === "ur" ? "ur-PK" : "en-US";
        u.rate = 1;
        utterances.push(u);
      }
    }
    if (!utterances.length) { setSpeakingId(null); return true; }
    const done = () => setSpeakingId((cur) => (cur === id ? null : cur));
    utterances[utterances.length - 1].onend = done;
    utterances[utterances.length - 1].onerror = done;
    utterances.forEach((u) => synth.speak(u));
    return true;
  }, [supported, voices]);

  return { supported, speak, cancel, speakingId };
}
