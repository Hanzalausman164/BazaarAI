// Prepares Roman Urdu replies for text-to-speech.
// A voice reading Roman Urdu letters pronounces them with an English accent. Converting the reply to Urdu script
// lets an Urdu voice read it properly. Product names, brand names and numbers are kept exactly as they are.
import type { LlmProvider, MockMeta } from "./llm/types.ts";

const SYSTEM = [
  "You convert a customer-support reply written in Roman Urdu into Urdu (Arabic/Nastaliq script) so a text-to-speech voice can read it aloud.",
  "Rules:",
  "- Translate the words faithfully. Do not add, remove or change any information.",
  "- Keep product names, brand names and codes (for example \"Golden Amber\" or \"COD\") exactly as written, in Latin letters.",
  "- Keep every number exactly as written (same digits). Write prices as \"<number> روپے\".",
  "- Output only the Urdu text. No quotes, no notes.",
].join("\n");

const ARABIC_SCRIPT = /[؀-ۿ]/;
const digitsOf = (s: string) => (s.replace(/(\d),(?=\d{3})/g, "$1").match(/\d+/g) ?? []).join(",");

const cache = new Map<string, string>();
const CACHE_MAX = 300;

const DUMMY_META: MockMeta = {
  mode: "no_retrieval", query: "", lang: "ro", budget: null, matched: null, candidates: [], policies: [], quantity: null, requestedCategory: null,
};

/** Returns the Urdu-script version of a Roman Urdu reply, or the original text with converted=false when that is not possible or not safe. */
export async function toSpokenUrdu(provider: LlmProvider, text: string): Promise<{ text: string; converted: boolean }> {
  const src = text.trim().slice(0, 700);
  if (!src || ARABIC_SCRIPT.test(src) || provider.name.startsWith("mock")) return { text: src, converted: false };
  const hit = cache.get(src);
  if (hit) return { text: hit, converted: true };
  let out = "";
  try {
    out = (await provider.generate({ system: SYSTEM, user: src, meta: DUMMY_META })).trim().replace(/^```\w*\n?|```$/g, "").trim();
  } catch {
    return { text: src, converted: false };
  }
  // safety checks: must be Urdu script, must keep every number, must not balloon
  if (!ARABIC_SCRIPT.test(out) || out.length > src.length * 3 || digitsOf(out) !== digitsOf(src)) return { text: src, converted: false };
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
  cache.set(src, out);
  return { text: out, converted: true };
}
