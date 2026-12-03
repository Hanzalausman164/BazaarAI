// Prepares a reply for text-to-speech: symbols and abbreviations become speakable words.
// Language handling itself is left to the Gemini TTS model, which reads Urdu, Roman Urdu and English in ONE pass
// (no switching between voices, so no pause in the middle of a mixed sentence).

const URDU_CHAR = /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/;

export function prepareForSpeech(text: string): string {
  const urdu = URDU_CHAR.test(text);
  const roman = !urdu && /\b(hai|hain|kya|ki|ka|ke|aap|iski|qeemat|abhi)\b/i.test(text);
  const rupees = urdu ? "روپے" : roman ? "rupay" : "rupees";
  return text
    .replace(/[*_`#>~|]/g, " ")                                     // markdown noise
    .replace(/\p{Extended_Pictographic}|\uFE0F/gu, " ")            // emoji
    .replace(/(\d),(?=\d{3}\b)/g, "$1")                            // 9,500 -> 9500
    .replace(/(?:\bRs\.?|\bPKR|₨)\s*(\d+(?:\.\d+)?)/gi, `$1 ${rupees}`)
    .replace(/(\d+(?:\.\d+)?)\s*(?:\bRs\b\.?|\bPKR\b)/gi, `$1 ${rupees}`)
    .replace(/\bCOD\b/g, urdu ? "سی او ڈی" : "C O D")
    .replace(/\bFAQ\b/g, urdu ? "ایف اے کیو" : "F A Q")
    .replace(/\s+/g, " ")
    .trim();
}
