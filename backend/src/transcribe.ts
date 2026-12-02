// Server-side speech-to-text, used when the browser's own speech recognition is unavailable
// (Firefox, Brave, Opera, VPN/firewall blocking Google's speech servers, etc.).
// Uses Gemini (GEMINI_API_KEY) or OpenAI Whisper (OPENAI_API_KEY), whichever key is set.

import { withGeminiFallback } from "./llm/providers.ts";

export type ScriptHint = "ur" | "ro" | "en";

const SCRIPT_RULE: Record<ScriptHint, string> = {
  ur: "The speaker is most likely speaking Urdu. Write Urdu in Urdu (Nastaliq/Arabic) script.",
  ro: "The speaker is most likely speaking Urdu. Write it in Roman Urdu (Urdu written with English letters, e.g. 'delivery kitne din mein hogi?').",
  en: "The speaker is most likely speaking English. Write English words in English.",
};

export function transcriptionAvailable() {
  return !!(process.env.GEMINI_API_KEY || process.env.OPENAI_API_KEY);
}

export async function transcribe(audioB64: string, mimeType: string, hint: ScriptHint): Promise<string> {
  if (process.env.GEMINI_API_KEY) return geminiTranscribe(audioB64, mimeType, hint);
  if (process.env.OPENAI_API_KEY) return whisperTranscribe(audioB64, mimeType, hint);
  throw new Error("No transcription provider: set GEMINI_API_KEY or OPENAI_API_KEY on the backend");
}

async function geminiTranscribe(audioB64: string, mimeType: string, hint: ScriptHint) {
  const model = process.env.GEMINI_TRANSCRIBE_MODEL ?? process.env.GEMINI_MODEL ?? "gemini-flash-latest";
  return withGeminiFallback(model, (m) => geminiTranscribeWith(m, audioB64, mimeType, hint));
}

async function geminiTranscribeWith(model: string, audioB64: string, mimeType: string, hint: ScriptHint) {
  const prompt =
    "Transcribe this voice message from a customer of an online shop, word for word. " +
    SCRIPT_RULE[hint] +
    " Keep English product names, brands and numbers as spoken. Output only the transcript, with no quotes, labels or commentary. " +
    "If there is no intelligible speech, output nothing.";
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY! },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt }, { inlineData: { mimeType: mimeType.split(";")[0], data: audioB64 } }] }],
      generationConfig: { temperature: 0 },
    }),
  });
  if (!res.ok) throw new Error(`${res.status} Gemini:${(await res.text().catch(() => "")).slice(0, 200)}`);
  const j: any = await res.json();
  return String(j?.candidates?.[0]?.content?.parts?.map((p: any) => p.text ?? "").join("") ?? "").trim();
}

async function whisperTranscribe(audioB64: string, mimeType: string, hint: ScriptHint) {
  const ext = mimeType.includes("ogg") ? "ogg" : mimeType.includes("mp4") ? "mp4" : "webm";
  const form = new FormData();
  form.append("file", new Blob([Buffer.from(audioB64, "base64")], { type: mimeType }), `voice.${ext}`);
  form.append("model", process.env.OPENAI_TRANSCRIBE_MODEL ?? "whisper-1");
  if (hint !== "ro") form.append("language", hint); // Roman Urdu: let Whisper decide, prompt nudges the script
  if (hint === "ro") form.append("prompt", "Delivery kitne din mein hogi? COD available hai?");
  const res = await fetch("https://api.openai.com/v1/audio/transcriptions", {
    method: "POST",
    headers: { authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
    body: form,
  });
  if (!res.ok) throw new Error(`OpenAI ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`);
  const j: any = await res.json();
  return String(j?.text ?? "").trim();
}
