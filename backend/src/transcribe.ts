// Speech-to-text with Gemini (GEMINI_API_KEY). When its free quota is used up, /api/transcribe answers
// 429 {quota, retry_after_s} at once and the frontend switches to the browser's own speech recognition.

import { withGeminiFallback } from "./llm/providers.ts";

export type ScriptHint = "ur" | "ro" | "en";

const SCRIPT_RULE: Record<ScriptHint, string> = {
  ur: "The speaker is most likely speaking Urdu. Write Urdu in Urdu (Nastaliq/Arabic) script.",
  ro: "The speaker is most likely speaking Urdu. Write it in Roman Urdu (Urdu written with English letters, e.g. 'delivery kitne din mein hogi?').",
  en: "The speaker is most likely speaking English. Write English words in English.",
};

export function transcriptionAvailable() {
  return !!process.env.GEMINI_API_KEY;
}

/** Gemini's transcription quota is used up; the browser's own speech recognition can take over until then. */
export class TranscribeQuotaError extends Error {
  constructor(readonly retryAfterS: number) { super(`Gemini voice-typing quota reached; try again in about ${Math.ceil(retryAfterS / 60)} min`); }
}
let pausedUntil = 0; // after a 429, answer at once (no slow request) until Google's retry time
/** For tests. */
export function resetTranscribeState() { pausedUntil = 0; }
/** Google's 429 carries RetryInfo.retryDelay like "9276s"; default to 10 minutes if it's missing. */
function retryDelaySeconds(message: string): number {
  const m = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(message);
  return m ? Math.max(30, Math.ceil(Number(m[1]))) : 600;
}

export async function transcribe(audioB64: string, mimeType: string, hint: ScriptHint): Promise<string> {
  if (!process.env.GEMINI_API_KEY) throw new Error("No transcription provider: set GEMINI_API_KEY on the backend");
  if (Date.now() < pausedUntil) throw new TranscribeQuotaError((pausedUntil - Date.now()) / 1000);
  try {
    return await geminiTranscribe(audioB64, mimeType, hint);
  } catch (e: any) {
    const msg = String(e?.message ?? "");
    if (/^429\b/.test(msg)) {
      const s = retryDelaySeconds(msg);
      pausedUntil = Date.now() + s * 1000;
      throw new TranscribeQuotaError(s);
    }
    throw e;
  }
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
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    // keep Google's RetryInfo (it sits at the end of the body) so a 429 can say when to retry
    const retry = /"retryDelay"\s*:\s*"[\d.]+s"/.exec(body)?.[0] ?? "";
    throw new Error(`${res.status} Gemini:${body.slice(0, 200)}${retry ? ` ${retry}` : ""}`);
  }
  const j: any = await res.json();
  return String(j?.candidates?.[0]?.content?.parts?.map((p: any) => p.text ?? "").join("") ?? "").trim();
}
