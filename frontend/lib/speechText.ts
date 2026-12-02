// Pure helpers that prepare a reply for the browser's text-to-speech voices.
// Problem solved here: one voice reading a mixed Urdu + English reply mispronounces the other language
// ("Rs", "COD", product names). We split the reply into runs by script and let the caller pick a voice per run.

export const URDU_CHAR = /[؀-ۿݐ-ݿﭐ-﷿ﹰ-﻿]/;
const LATIN_CHAR = /[A-Za-z]/;

export type Seg = { text: string; script: "ur" | "en" };

/** Make symbols and abbreviations speakable in the reply's main language. */
export function normalizeForSpeech(text: string): string {
  const urdu = URDU_CHAR.test(text);
  let t = text
    .replace(/[*_`#>~|]/g, " ")                                    // markdown noise
    .replace(/\p{Extended_Pictographic}|️/gu, " ")           // emoji
    .replace(/(\d),(?=\d{3}\b)/g, "$1")                           // 9,500 -> 9500
    .replace(/(?:\bRs\.?|\bPKR|₨)\s*(\d+(?:\.\d+)?)/gi, urdu ? "$1 روپے" : "$1 rupees")
    .replace(/(\d+(?:\.\d+)?)\s*(?:\bRs\b\.?|\bPKR\b)/gi, urdu ? "$1 روپے" : "$1 rupees")
    .replace(/\bCOD\b/g, urdu ? "سی او ڈی" : "C O D")
    .replace(/\bFAQ\b/g, urdu ? "ایف اے کیو" : "F A Q")
    .replace(/\s+/g, " ")
    .trim();
  return t;
}

/** Split into consecutive runs of Urdu script and Latin script. Digits, spaces and punctuation stay with the run before them. */
export function segmentByScript(text: string): Seg[] {
  const segs: Seg[] = [];
  let pending = ""; // neutral characters before the first letter
  for (const ch of text) {
    const script: "ur" | "en" | null = URDU_CHAR.test(ch) ? "ur" : LATIN_CHAR.test(ch) ? "en" : null;
    const last = segs[segs.length - 1];
    if (script === null) {
      if (last) last.text += ch; else pending += ch;
    } else if (last && last.script === script) {
      last.text += ch;
    } else {
      segs.push({ script, text: pending + ch });
      pending = "";
    }
  }
  if (!segs.length && pending.trim()) segs.push({ script: "en", text: pending });
  return segs.map((s) => ({ ...s, text: s.text.trim() })).filter((s) => /[\p{L}\p{N}]/u.test(s.text));
}
