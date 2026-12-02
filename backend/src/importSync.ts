/**
 * Platform-independent catalog sync + Urdu / Roman Urdu alias proposals.
 * Importers (shopify.ts, woocommerce.ts) produce MappedProduct[]; this module writes them.
 */
import { z } from "zod";
import type { Db } from "./db.ts";
import { audit, nowIso } from "./db.ts";
import { addProduct } from "./catalog.ts";
import { reindexProduct } from "./retrieval.ts";
import type { LlmProvider, MockMeta } from "./llm/types.ts";
import type { ImportSource, MappedProduct } from "./importHttp.ts";

export type SyncDiff = {
  dryRun: boolean;
  added: { id?: number; name: string; price: number; in_stock: boolean; category: string }[];
  updated: { id: number; name: string; old_price: number; new_price: number; old_in_stock: boolean; new_in_stock: boolean; fields: string[] }[];
  unchanged: number;
  missing_from_source: { id: number; name: string; was_in_stock: boolean }[];
  skipped: { name: string; reason: string }[];
};

type Row = { id: number; name: string; category: string; price: number; in_stock: number; description: string; variants: string; external_id: string | null; handle: string | null; product_url: string | null };

/**
 * Upsert imported products by external_id (falling back to the handle/slug, so a file import and a URL import of the
 * same store line up). Only rows from the same `source` platform are considered. Rules:
 *  - price / stock / text changes update the row; aliases are never touched (they belong to the merchant)
 *  - every imported row gets last_verified = now (the source is the live store)
 *  - products that disappeared from the source are NOT deleted: they are marked out of stock and listed
 *  - only changed products are re-embedded; one audit entry per sync; all writes in one transaction
 */
export function syncImported(db: Db, storeId: string, items: MappedProduct[],
  opts: { source: ImportSource; dryRun?: boolean; sourceUrl?: string | null }): SyncDiff {
  const dryRun = !!opts.dryRun;
  const diff: SyncDiff = { dryRun, added: [], updated: [], unchanged: 0, missing_from_source: [], skipped: [] };
  const existing = db.prepare("SELECT id,name,category,price,in_stock,description,variants,external_id,handle,product_url FROM products WHERE store_id=? AND source=?")
    .all(storeId, opts.source) as unknown as Row[];
  const byExt = new Map(existing.filter((r) => r.external_id).map((r) => [r.external_id!, r]));
  const byHandle = new Map(existing.filter((r) => r.handle).map((r) => [r.handle!, r]));
  const seen = new Set<number>();
  const seenExt = new Set<string>();
  const now = nowIso();

  if (!dryRun) db.exec("BEGIN");
  try {
    for (const it of items) {
      if (it.skip) { diff.skipped.push({ name: it.name || `(product ${it.external_id})`, reason: it.skip }); continue; }
      if (seenExt.has(it.external_id)) { diff.skipped.push({ name: it.name, reason: "duplicate in source" }); continue; }
      seenExt.add(it.external_id);
      const cur = byExt.get(it.external_id) ?? (it.handle ? byHandle.get(it.handle) : undefined);
      const price = it.price!;

      if (!cur) {
        const id = dryRun ? undefined : addProduct(db, storeId, {
          name: it.name, aliases: "", category: it.category, price, in_stock: it.in_stock, description: it.description, variants: it.variants,
          last_verified: now, source: opts.source, external_id: it.external_id, handle: it.handle, product_url: it.product_url,
        });
        diff.added.push({ id, name: it.name, price, in_stock: it.in_stock, category: it.category });
        continue;
      }

      seen.add(cur.id);
      const fields: string[] = [];
      if (cur.price !== price) fields.push("price");
      if (!!cur.in_stock !== it.in_stock) fields.push("stock");
      if (cur.name !== it.name) fields.push("name");
      if (cur.category !== it.category) fields.push("category");
      if (cur.description !== it.description) fields.push("description");
      if (cur.variants !== it.variants) fields.push("variants");
      if (fields.length) diff.updated.push({ id: cur.id, name: it.name, old_price: cur.price, new_price: price, old_in_stock: !!cur.in_stock, new_in_stock: it.in_stock, fields });
      else diff.unchanged++;
      if (dryRun) continue;

      if (fields.length) {
        db.prepare(`UPDATE products SET name=?, category=?, price=?, in_stock=?, description=?, variants=?, external_id=?, handle=?, product_url=COALESCE(?, product_url), last_verified=? WHERE id=?`)
          .run(it.name, it.category, price, it.in_stock ? 1 : 0, it.description, it.variants, it.external_id, it.handle, it.product_url, now, cur.id);
        reindexProduct(db, cur.id);
      } else {
        db.prepare("UPDATE products SET last_verified=? WHERE id=?").run(now, cur.id);
      }
    }

    for (const r of existing) {
      if (seen.has(r.id)) continue;
      diff.missing_from_source.push({ id: r.id, name: r.name, was_in_stock: !!r.in_stock });
      if (!dryRun && r.in_stock) db.prepare("UPDATE products SET in_stock=0, last_verified=? WHERE id=?").run(now, r.id);
    }

    if (!dryRun) {
      db.prepare("UPDATE stores SET last_synced_at=?, source_url=COALESCE(?, source_url), source_platform=? WHERE id=?").run(now, opts.sourceUrl ?? null, opts.source, storeId);
      audit(db, storeId, `${opts.source}_sync`, {
        source: opts.sourceUrl ?? "uploaded file", added: diff.added.length, updated: diff.updated.length, unchanged: diff.unchanged,
        missing_from_source: diff.missing_from_source.length, skipped: diff.skipped.length,
      });
      db.exec("COMMIT");
    }
  } catch (e) {
    if (!dryRun) db.exec("ROLLBACK");
    throw e;
  }
  return diff;
}

// ---------------------------------------------------------------- Urdu / Roman Urdu alias proposals (LLM, merchant-approved)

export type AliasProposal = { product_id: number; name: string; urdu: string[]; roman: string[] };

const AliasOut = z.object({
  aliases: z.array(z.object({ id: z.number().int(), urdu: z.array(z.string()).default([]), roman: z.array(z.string()).default([]) })),
});

const ALIAS_SYSTEM = `You help a Pakistani online store. For each product, suggest how customers would write its name
in Urdu script and in Roman Urdu (Urdu written with English letters), e.g. "Royal Oud" -> urdu ["شاہی عود","رائل عود"], roman ["shahi oud","royal ood"].
Include transliterations and common spelling variants. Do NOT include prices, numbers that are not part of the name, or descriptions.
At most 3 per list. Reply with JSON only: {"aliases":[{"id":<product id>,"urdu":[...],"roman":[...]}]}`;

const URDU_SCRIPT = /[؀-ۿ]/;
function cleanAliases(list: string[], name: string, wantUrdu: boolean): string[] {
  const out = new Set<string>();
  for (const raw of list) {
    const a = raw.replace(/[|{}<>"]/g, "").replace(/\s+/g, " ").trim();
    if (a.length < 2 || a.length > 60) continue;
    if (URDU_SCRIPT.test(a) !== wantUrdu) continue;
    if (a.toLowerCase() === name.toLowerCase()) continue;
    out.add(a);
  }
  return [...out].slice(0, 3);
}

/** Ask the configured LLM for alias proposals. Returns [] with the offline mock provider. Nothing is written here. */
export async function proposeAliases(db: Db, storeId: string, provider: LlmProvider, productIds?: number[]): Promise<{ proposals: AliasProposal[]; note?: string }> {
  const rows = (productIds?.length
    ? db.prepare(`SELECT id,name,category,aliases FROM products WHERE store_id=? AND id IN (${productIds.map(() => "?").join(",")})`).all(storeId, ...productIds)
    : db.prepare("SELECT id,name,category,aliases FROM products WHERE store_id=? AND aliases='' ORDER BY id LIMIT 40").all(storeId)) as { id: number; name: string; category: string; aliases: string }[];
  if (!rows.length) return { proposals: [], note: "No products without aliases." };
  if (provider.name.startsWith("mock")) return { proposals: [], note: "The offline mock provider can't generate aliases. Set LLM_PROVIDER (e.g. gemini) to use this." };

  const meta: MockMeta = { mode: "full", query: "", lang: "en", budget: null, matched: null, candidates: [], policies: [], quantity: null, requestedCategory: null };
  const user = `Products:\n${rows.map((r) => JSON.stringify({ id: r.id, name: r.name, category: r.category })).join("\n")}`;
  let parsed: z.infer<typeof AliasOut>;
  try {
    const raw = await provider.generate({ system: ALIAS_SYSTEM, user, meta });
    const s = raw.indexOf("{"), e = raw.lastIndexOf("}");
    parsed = AliasOut.parse(JSON.parse(raw.slice(s, e + 1)));
  } catch (err: any) {
    return { proposals: [], note: `The model's answer could not be used (${String(err?.message ?? err).slice(0, 120)}). Try again.` };
  }
  const byId = new Map(rows.map((r) => [r.id, r]));
  const proposals: AliasProposal[] = [];
  for (const a of parsed.aliases) {
    const r = byId.get(a.id);
    if (!r) continue; // ignore ids we didn't ask about
    const existing = new Set(r.aliases.split("|").map((x) => x.trim().toLowerCase()).filter(Boolean));
    const urdu = cleanAliases(a.urdu, r.name, true).filter((x) => !existing.has(x.toLowerCase()));
    const roman = cleanAliases(a.roman, r.name, false).filter((x) => !existing.has(x.toLowerCase()));
    if (urdu.length || roman.length) proposals.push({ product_id: r.id, name: r.name, urdu, roman });
  }
  return { proposals };
}

/** Save merchant-approved aliases: merged into the existing list (never replacing hand-written ones). Price/stock untouched. */
export function applyAliases(db: Db, storeId: string, items: { product_id: number; aliases: string[] }[]): number {
  let n = 0;
  for (const it of items) {
    const r = db.prepare("SELECT id, name, aliases FROM products WHERE id=? AND store_id=?").get(it.product_id, storeId) as { id: number; name: string; aliases: string } | undefined;
    if (!r) continue;
    const merged = [...r.aliases.split("|").map((x) => x.trim()).filter(Boolean)];
    for (const a of it.aliases) {
      const c = a.replace(/[|{}<>"]/g, "").replace(/\s+/g, " ").trim();
      if (c.length >= 2 && c.length <= 60 && !merged.some((m) => m.toLowerCase() === c.toLowerCase())) merged.push(c);
    }
    db.prepare("UPDATE products SET aliases=? WHERE id=?").run(merged.join("|"), r.id);
    reindexProduct(db, r.id);
    n++;
  }
  audit(db, storeId, "aliases_approved", { products: n });
  return n;
}
