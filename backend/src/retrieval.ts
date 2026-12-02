/**
 * Retrieval: character n-gram hashing embeddings + cosine similarity.
 *
 * Why this design: Roman Urdu has no standard spelling ("kitne ka hai" /
 * "kitnay ka hy"), and Urdu script, Roman Urdu and English are mixed in one
 * message. Character n-grams over a normalised string tolerate spelling
 * variation without needing an external embedding API, so retrieval works
 * offline and is deterministic. The `Embedder` interface lets a hosted
 * embedding model (e.g. into pgvector) replace it later.
 */
import type { Db } from "./db.ts";

export const DIM = 768;

/** Normalise a string for matching: lowercase, strip diacritics/punctuation, collapse repeats, unify common Roman Urdu variants. */
export function normalize(s: string): string {
  let t = s.normalize("NFKC").toLowerCase();
  // Urdu/Arabic diacritics and common letter variants
  t = t.replace(/[ً-ٰٟ]/g, "").replace(/ي/g, "ی").replace(/ك/g, "ک").replace(/ە|ہ|ھ/g, "ہ");
  t = t.replace(/[^\p{L}\p{N}\s]/gu, " ");
  // Roman Urdu spelling variants -> canonical form
  t = t
    .replace(/\bkitnay\b|\bkitny\b|\bkitne\b|\bkitna\b/g, "kitne")
    .replace(/\bhy\b|\bhe\b|\bhai\b|\bhain\b|\bhen\b/g, "hai")
    .replace(/\bqeemat\b|\bkeemat\b|\bqimat\b|\bkimat\b/g, "price")
    .replace(/\bpay\b|\bpas\b/g, "pas")
    .replace(/(.)\1{2,}/g, "$1$1"); // heeeello -> heello
  return t.replace(/\s+/g, " ").trim();
}

function hash(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

export function embed(text: string): number[] {
  const v = new Array<number>(DIM).fill(0);
  const t = normalize(text);
  const words = t.split(" ").filter(Boolean);
  // word unigrams
  for (const w of words) v[hash("w:" + w) % DIM] += 1.5;
  // char 2-4 grams within words (spelling-variant tolerance)
  for (const w of words) {
    const p = `^${w}$`;
    for (let n = 2; n <= 4; n++)
      for (let i = 0; i + n <= p.length; i++) v[hash("c:" + p.slice(i, i + n)) % DIM] += 1;
  }
  const norm = Math.sqrt(v.reduce((a, b) => a + b * b, 0)) || 1;
  return v.map((x) => x / norm);
}

export const cosine = (a: number[], b: number[]) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };

export type ProductRow = {
  id: number; store_id: string; name: string; aliases: string; category: string; price: number; in_stock: number;
  description: string; variants: string; last_verified: string; embedding: string | null;
};
export type PolicyRow = {
  id: number; store_id: string; topic: string; text: string; text_ur: string; text_ro: string; last_verified: string; embedding: string | null; needs_review?: number;
};

/** English / Urdu / Roman Urdu phrases for the category names used by the demo verticals (extend per store). */
export const CATEGORY_ALIASES: Record<string, string[]> = {
  Oriental: ["oriental", "مشرقی", "mashriqi"], Floral: ["floral", "پھولوں والا", "پھولوں", "phoolon"], Woody: ["woody", "لکڑی", "lakri"], Fresh: ["fresh", "تازہ", "taza"],
  "Lawn Suit": ["lawn suit", "لان سوٹ", "lawn"], Kurta: ["kurta", "کرتا"], "Shalwar Kameez": ["shalwar kameez", "شلوار قمیض"], Abaya: ["abaya", "عبایا"],
  Dupatta: ["dupatta", "دوپٹہ"], Hoodie: ["hoodie", "ہوڈی"], Khussa: ["khussa", "کھسہ"], Shawl: ["shawl", "شال"],
  Lipstick: ["lipstick", "لپ اسٹک"], Foundation: ["foundation", "فاؤنڈیشن"], Kajal: ["kajal", "کاجل"], "Compact Powder": ["compact powder", "کمپیکٹ پاؤڈر"],
  "Face Wash": ["face wash", "فیس واش"], Serum: ["serum", "سیرم"], Moisturizer: ["moisturizer", "موئسچرائزر"], Mascara: ["mascara", "مسکارا"],
  "Nail Polish": ["nail polish", "نیل پالش"], "Lip Balm": ["lip balm", "لپ بام"],
  Perfume: ["perfume", "پرفیوم", "khushboo", "خوشبو", "fragrance", "attar", "عطر"],
};

/** Which of the store's categories (if any) does the customer's message ask for? Longest phrase wins. */
export function detectCategory(db: Db, storeId: string, query: string): string | null {
  const cats = (db.prepare("SELECT DISTINCT category FROM products WHERE store_id=?").all(storeId) as { category: string }[]).map((r) => r.category);
  const nq = ` ${normalize(query)} `;
  let best: string | null = null; let bestLen = 0;
  for (const c of cats) {
    for (const phrase of [c, ...(CATEGORY_ALIASES[c] ?? [])]) {
      const np = normalize(phrase);
      if (np && nq.includes(` ${np} `) && np.length > bestLen) { best = c; bestLen = np.length; }
    }
  }
  return best;
}

export const productDocText = (p: Pick<ProductRow, "name" | "aliases" | "category" | "description">) =>
  `${p.name} ${p.aliases.split("|").join(" ")} ${p.category} ${(CATEGORY_ALIASES[p.category] ?? []).join(" ")} ${p.description}`;
export const policyDocText = (p: Pick<PolicyRow, "topic" | "text" | "text_ur" | "text_ro">) =>
  `${p.topic.replace(/_/g, " ")} ${p.text} ${p.text_ur} ${p.text_ro} ${POLICY_KEYWORDS[p.topic] ?? ""}`;

/** Multilingual cue words that anchor each policy topic, so short questions like "COD hai?" retrieve the right policy. */
export const POLICY_KEYWORDS: Record<string, string> = {
  delivery_charges: "delivery charges shipping cost fee kharcha charges ڈیلیوری چارجز خرچہ",
  cod: "cod cash on delivery payment کیش آن ڈیلیوری ادائیگی",
  returns: "return refund wapsi واپسی return policy wapas",
  delivery_time: "delivery time kitne din kab tak how long arrive pohanch وقت کب پہنچے din lagte",
  exchange: "exchange damaged wrong item kharab galat تبدیل خراب غلط",
  hours: "hours timing open close support time kab khule اوقات کھلے",
};

export function reindexStore(db: Db, storeId: string) {
  const ps = db.prepare("SELECT * FROM products WHERE store_id = ?").all(storeId) as unknown as ProductRow[];
  const upP = db.prepare("UPDATE products SET embedding = ? WHERE id = ?");
  for (const p of ps) upP.run(JSON.stringify(embed(productDocText(p))), p.id);
  const pol = db.prepare("SELECT * FROM policies WHERE store_id = ?").all(storeId) as unknown as PolicyRow[];
  const upPol = db.prepare("UPDATE policies SET embedding = ? WHERE id = ?");
  for (const p of pol) upPol.run(JSON.stringify(embed(policyDocText(p))), p.id);
}

export function reindexProduct(db: Db, id: number) {
  const p = db.prepare("SELECT * FROM products WHERE id = ?").get(id) as unknown as ProductRow | undefined;
  if (p) db.prepare("UPDATE products SET embedding = ? WHERE id = ?").run(JSON.stringify(embed(productDocText(p))), id);
}

export type Scored<T> = T & { score: number };

export function searchProducts(db: Db, storeId: string, query: string, k = 5): Scored<ProductRow>[] {
  const q = embed(query);
  const rows = db.prepare("SELECT * FROM products WHERE store_id = ?").all(storeId) as unknown as ProductRow[];
  return rows
    .map((r) => ({ ...r, score: r.embedding ? cosine(q, JSON.parse(r.embedding)) : 0 }))
    .sort((a, b) => b.score - a.score)
    .slice(0, k);
}

export function searchPolicies(db: Db, storeId: string, query: string, k = 2): Scored<PolicyRow>[] {
  const q = embed(query);
  const rows = db.prepare("SELECT * FROM policies WHERE store_id = ?").all(storeId) as unknown as PolicyRow[];
  return rows
    .map((r) => ({ ...r, score: r.embedding ? cosine(q, JSON.parse(r.embedding)) : 0 }))
    .sort((a, b) => b.score - a.score)
    .slice(0, k);
}

/** Baseline B: plain keyword overlap (no n-grams, no normalisation beyond lowercase). */
export function keywordSearchProducts(db: Db, storeId: string, query: string, k = 5): Scored<ProductRow>[] {
  const toks = query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2);
  const rows = db.prepare("SELECT * FROM products WHERE store_id = ?").all(storeId) as unknown as ProductRow[];
  return rows
    .map((r) => {
      const hay = productDocText(r).toLowerCase();
      return { ...r, score: toks.filter((w) => hay.includes(w)).length / (toks.length || 1) };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, k);
}
