// Text-to-speech with Gemini. One request per reply, so Urdu, Roman Urdu and English words in the same
// reply are spoken by one voice without a pause in between.
import { prepareForSpeech } from "./speechText.ts";

export type TtsLang = "ur" | "ro" | "en";

const MODELS = (process.env.GEMINI_TTS_MODEL ? [process.env.GEMINI_TTS_MODEL] : []).concat(["gemini-3.8-flash-tts", "gemini-3.8-flash-lite-tts", "gemini-2.5-flash-preview-tts"]);
let workingModel: string | null = null;

// Gemini TTS models reject a separate system instruction ("Developer instruction is not enabled"), and an
// instruction glued in front of the text gets READ ALOUD. The labelled "director's notes / transcript" layout
// keeps the style guidance out of the audio: measured audio length matched the plain reply (4.6-5.1 s vs
// 4.4-5.1 s), while the old prefix produced 19 s and a short "Say in ...:" cue 7.7 s.
const NOTES: Record<TtsLang, string> = {
  ur: "Voice: a friendly Pakistani shop assistant. Language: Urdu; speak clear, natural Pakistani Urdu. Say English words, product names and numbers naturally within the same sentence, without pausing.",
  ro: "Voice: a friendly Pakistani shop assistant. Language: Roman Urdu (Urdu written in English letters); pronounce it as natural Pakistani Urdu, not with an English accent. Say English words and product names naturally within the same sentence.",
  en: "Voice: a friendly Pakistani shop assistant. Language: English; speak clearly and naturally.",
};
/** Only the text under TRANSCRIPT is spoken; the notes steer accent and tone. */
export const ttsPrompt = (text: string, lang: TtsLang) => `### DIRECTOR'S NOTES\n${NOTES[lang]}\n\n### TRANSCRIPT\n${text}`;

export function ttsAvailable() { return !!process.env.GEMINI_API_KEY; }

/** Wrap raw 16-bit mono PCM in a WAV header so any browser can play it. */
export function pcmToWav(pcm: Buffer, sampleRate = 24000): Buffer {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.length, 4); h.write("WAVE", 8); h.write("fmt ", 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(sampleRate, 24);
  h.writeUInt32LE(sampleRate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

async function callModel(model: string, text: string, lang: TtsLang): Promise<Buffer> {
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY! },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: ttsPrompt(text, lang) }] }],
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: process.env.GEMINI_TTS_VOICE ?? "Kore" } } },
      },
    }),
  });
  if (!res.ok) throw new Error(`${res.status} Gemini TTS (${model}): ${(await res.text().catch(() => "")).slice(0, 200)}`);
  const j: any = await res.json();
  const part = j?.candidates?.[0]?.content?.parts?.find((p: any) => p?.inlineData?.data);
  if (!part) throw new Error(`Gemini TTS (${model}) returned no audio`);
  const bytes = Buffer.from(part.inlineData.data, "base64");
  if (bytes.subarray(0, 4).toString() === "RIFF") return bytes;   // already a WAV file
  const rate = Number(/rate=(\d+)/.exec(String(part.inlineData.mimeType ?? ""))?.[1] ?? 24000);
  return pcmToWav(bytes, rate);                                     // raw PCM: add the header
}

/** Every TTS model is out of quota (the free tier allows only ~10 requests per model per day). */
export class TtsQuotaError extends Error {
  constructor(readonly retryAfterS: number) { super(`Gemini voice quota reached; try again in about ${Math.ceil(retryAfterS / 60)} min`); }
}

// model -> time (ms) until which it is skipped, after Google said its quota is used up
const cooldownUntil = new Map<string, number>();
/** Google's 429 carries RetryInfo.retryDelay like "9276s"; default to 10 minutes if it's missing. */
function retryDelaySeconds(message: string): number {
  const m = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(message);
  return m ? Math.max(30, Math.ceil(Number(m[1]))) : 600;
}
/** For tests. */
export function resetTtsState() { cooldownUntil.clear(); workingModel = null; }

/**
 * Returns a WAV file for the reply. Tries the configured model, then the known fallbacks. Each model has its own
 * daily free quota, so a 429 on one model moves on to the next and parks that model until Google's retry time.
 * When every model is parked, throws TtsQuotaError at once (no slow request), so the browser voice can take over.
 */
export async function synthesizeSpeech(text: string, lang: TtsLang): Promise<Buffer> {
  const clean = prepareForSpeech(text);
  if (!clean) throw new Error("nothing to speak");
  const now = Date.now();
  const order = (workingModel ? [workingModel, ...MODELS.filter((m) => m !== workingModel)] : MODELS)
    .filter((m) => (cooldownUntil.get(m) ?? 0) <= now);
  let last: unknown;
  for (const m of order) {
    try { const wav = await callModel(m, clean, lang); workingModel = m; return wav; }
    catch (e: any) {
      last = e;
      const msg = String(e?.message);
      if (/^429\b/.test(msg)) { cooldownUntil.set(m, Date.now() + retryDelaySeconds(msg) * 1000); continue; }
      if (/^(503)\b/.test(msg)) continue; // overloaded: try the next model
      if (!/^(404|400)\b|not found|not supported|no longer available/i.test(msg)) break; // only try the next model for "model unavailable" errors
    }
  }
  const parked = MODELS.map((m) => cooldownUntil.get(m) ?? 0);
  if (parked.every((t) => t > Date.now())) throw new TtsQuotaError((Math.min(...parked) - Date.now()) / 1000);
  throw last ?? new Error("no TTS model available");
}
