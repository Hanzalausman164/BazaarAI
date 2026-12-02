import type { Db } from "./db.ts";
import { resolveProduct, type StoreRow } from "./engine.ts";
import { normalize } from "./retrieval.ts";
import { updateProduct } from "./catalog.ts";
import { money } from "./i18n.ts";

/**
 * Chat-based catalog updates for merchants, e.g.
 *   "Golden Amber out of stock"     "price 7500 kar do for Royal Oud"     "Royal Oud wapas stock mein"
 * Two steps: `propose` parses the message into a change, the merchant reviews it, `apply` writes it.
 * Parsing is deterministic and multilingual (English / Urdu / Roman Urdu); an LLM can be layered on top
 * for freer phrasing, but nothing is ever written without the merchant's confirmation.
 */
export type Proposal = { product_id: number; product_name: string; changes: { price?: number; in_stock?: boolean } };

const OUT = /out of stock|sold out|finished|khatam|khatm|stock nahi|nahi hai|ختم|اسٹاک میں نہیں|نہیں ہے/i;
const IN = /back in stock|in stock|restock|available again|wapas|stock mein|stock aa gaya|دستیاب|واپس|اسٹاک میں ہے/i;

export function propose(db: Db, store: StoreRow, message: string): { proposal?: Proposal; summary: string; error?: string } {
  const { matched } = resolveProduct(db, store, message, "full");
  if (!matched) return { summary: "", error: "I couldn't tell which product you mean. Please include the product name." };
  const changes: Proposal["changes"] = {};
  const t = normalize(message);
  const price = (message.replace(/,/g, "").match(/(?:rs\.?|price|قیمت)?\s*(\d{3,6})/i) ?? [])[1];
  if (price) changes.price = Number(price);
  if (OUT.test(t) || OUT.test(message)) changes.in_stock = false;
  else if (IN.test(t) || IN.test(message)) changes.in_stock = true;
  if (changes.price === undefined && changes.in_stock === undefined)
    return { summary: "", error: `I found "${matched.name}" but no change. Try "${matched.name} out of stock" or "${matched.name} price 7500".` };
  const parts: string[] = [];
  if (changes.price !== undefined) parts.push(`price ${money(matched.price)} → ${money(changes.price)}`);
  if (changes.in_stock !== undefined) parts.push(`stock ${matched.in_stock ? "in stock" : "out of stock"} → ${changes.in_stock ? "in stock" : "out of stock"}`);
  return { proposal: { product_id: matched.id, product_name: matched.name, changes }, summary: `${matched.name}: ${parts.join(", ")}` };
}

export function apply(db: Db, storeId: string, p: Proposal): boolean {
  return updateProduct(db, storeId, p.product_id, { price: p.changes.price, in_stock: p.changes.in_stock });
}
