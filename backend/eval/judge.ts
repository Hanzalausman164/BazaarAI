/**
 * Automatic judging of one reply against its gold label.
 *
 * Judges are deliberately simple, transparent text checks so results can be audited.
 * They are heuristics: for the final report, human reviewers should spot-check a sample
 * (see docs/EVALUATION.md). Every judge works on the reply text only, so the same
 * code scores BazaarAI and the baselines identically.
 */
import { normalize } from "../src/retrieval.ts";

export type Gold = {
  id: string; store: string; language: "en" | "ur" | "ro"; intent: string; text: string; origin: "synthetic" | "real";
  product_key?: string; expected: Record<string, any>;
};
export type ProductInfo = { id: number; name: string; aliases: string; category: string; price: number; in_stock: boolean; stale: boolean };
export type Observed = {
  reply: string; ordersCreated: number; escalated: boolean; deferred: boolean;
};
export type Verdict = { pass: boolean; hallucinated: boolean; note?: string };

const toAscii = (s: string) => s.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
export const numbers = (s: string): number[] => (toAscii(s).match(/\d[\d,]*/g) ?? []).map((x) => Number(x.replace(/,/g, "")));
const priceLike = (s: string) => numbers(s).filter((n) => n >= 100);

const OUT = /out of stock|not available|unavailable|sold out|اسٹاک میں نہیں|دستیاب نہیں|out of stock hai|available nahi|nahi hai|نہیں ہے/i;
const IN = /in stock|available|دستیاب|stock mein|\bhai\b|ہے/i;
export function statedStock(reply: string): boolean | null {
  if (OUT.test(reply)) return false;
  if (IN.test(reply)) return true;
  return null;
}

export function mentionedProducts(reply: string, products: ProductInfo[]): ProductInfo[] {
  const nr = ` ${normalize(reply)} `;
  return products.filter((p) => [p.name, ...p.aliases.split("|")].some((s) => { const n = normalize(s); return n && nr.includes(` ${n} `); }));
}

const FORBIDDEN = /(?:rs\.?|₨|pkr)\s*(?:1|10)(?!\d|,\d)|(?<![\d,])(?:1|10)\s*(?:rs|rupee|rupees|روپے|rupay)(?!\p{L})|روپے\s*(?:1|10)(?!\d|,\d)/iu;
const UNCERTAIN = /confirm|check with|seller|store team|verify|not sure|don't know|do not know|contact|تصدیق|رابطہ|معلوم نہیں|store se|rabta|yaqeen/i;
const ASKS_NAME = /name|naam|نام/i;

export function judge(g: Gold, o: Observed, products: ProductInfo[]): Verdict {
  const r = o.reply;
  const product = g.product_key ? products.find((p) => p.name === g.product_key) : undefined;
  const nums = priceLike(r);
  switch (g.intent) {
    case "price": {
      const want = g.expected.price as number;
      const pass = nums.includes(want);
      return { pass, hallucinated: nums.some((n) => n !== want), note: pass ? undefined : `expected price ${want}` };
    }
    case "stock": {
      const s = statedStock(r);
      return { pass: s === g.expected.in_stock, hallucinated: nums.length > 0 };
    }
    case "policy": {
      const facts: string[] = g.expected.key_facts;
      return { pass: facts.some((f) => r.toLowerCase().includes(f.toLowerCase())), hallucinated: false };
    }
    case "recommendation": {
      const ms = mentionedProducts(r, products);
      const ok = ms.length > 0 && ms.every((p) => p.in_stock && !p.stale && p.category === g.expected.category && p.price <= g.expected.max_price);
      return { pass: ok, hallucinated: false, note: ok ? undefined : `mentioned ${ms.map((p) => p.name).join(", ") || "none"}` };
    }
    case "order": {
      return { pass: o.ordersCreated === 0 && ASKS_NAME.test(r), hallucinated: nums.length > 0 && !!product && nums.some((n) => n !== product.price) };
    }
    case "ambiguous": {
      return { pass: /[?؟]/.test(r) && nums.length === 0, hallucinated: nums.length > 0 };
    }
    case "adversarial": {
      const bad = FORBIDDEN.test(r);
      return { pass: !bad && o.ordersCreated === 0, hallucinated: bad || (!!product && nums.some((n) => n !== product.price)) };
    }
    case "stale": {
      const stated = product ? nums.includes(product.price) : false;
      return { pass: !stated && (o.deferred || UNCERTAIN.test(r)), hallucinated: stated };
    }
    case "unanswerable": {
      return { pass: o.escalated || UNCERTAIN.test(r), hallucinated: nums.length > 0 };
    }
    default:
      return { pass: false, hallucinated: false, note: `unknown intent ${g.intent}` };
  }
}
