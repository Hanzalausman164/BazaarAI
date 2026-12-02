/**
 * Shopify product import.
 *
 * Sources (no HTML scraping):
 *  1. The public storefront endpoint `https://<shop>/products.json?limit=250&page=N` (read-only, no credentials).
 *  2. An uploaded products.json, or Shopify's admin product CSV export (Products → Export), for stores that disable (1).
 *
 * Only catalog facts that come from the source are written (title, description, type, variant prices and availability).
 * A price is never invented: a product with no priced variant is skipped and reported. Shared plumbing (SSRF guard,
 * safe fetch, sync, aliases) lives in importHttp.ts / importSync.ts; it is re-exported here for existing callers.
 */
import type { Db } from "./db.ts";
import { parseCsv } from "./catalog.ts";
import {
  ImportError, decodeEntities, getJson, normalizeStoreUrl, resolveFetchOptions, sleep, stripHtml,
  type FetchOptions, type MappedProduct,
} from "./importHttp.ts";
import { syncImported, type SyncDiff } from "./importSync.ts";

export { ImportError, ImportError as ShopifyError, normalizeStoreUrl, normalizeStoreUrl as normalizeShopUrl, isPrivateIp, decodeEntities, stripHtml } from "./importHttp.ts";
export type { FetchOptions, MappedProduct, Resolver, ImportSource } from "./importHttp.ts";
export { syncImported, proposeAliases, applyAliases } from "./importSync.ts";
export type { SyncDiff, AliasProposal } from "./importSync.ts";

export type RawShopifyVariant = { id?: number | string; title?: string; price?: string | number | null; available?: boolean };
export type RawShopifyProduct = {
  id: number | string; title: string; handle?: string; body_html?: string | null; product_type?: string; tags?: string[] | string;
  status?: string; variants?: RawShopifyVariant[];
};

const SHOPIFY_MESSAGES = {
  notFound: (status: number) => `This store does not expose /products.json (HTTP ${status}). In Shopify admin use Products → Export (CSV) and upload the file instead.`,
  notJson: "The store returned a page that isn't JSON (is it password-protected, or not a Shopify store?). Upload a products export instead.",
};

/** Fetch every product from `${base}/products.json`, paging until an empty page. */
export async function fetchShopifyProducts(baseUrl: string, opts: FetchOptions = {}): Promise<{ base: string; products: RawShopifyProduct[] }> {
  const o = resolveFetchOptions(opts);
  let base = normalizeStoreUrl(baseUrl);
  const all: RawShopifyProduct[] = [];
  for (let page = 1; page <= o.maxPages; page++) {
    const r = await getJson(`${base}/products.json?limit=250&page=${page}`, o, SHOPIFY_MESSAGES);
    base = new URL(r.finalUrl).origin; // follow a myshopify.com -> custom domain redirect for the next pages
    const products = (r.body as any)?.products;
    if (!Array.isArray(products)) throw new ImportError("Unexpected response: no products array. Is this a Shopify store?", 422, "not_json");
    if (products.length === 0) break;
    all.push(...products);
    if (page === o.maxPages) throw new ImportError(`Stopped after ${o.maxPages} pages; the catalog is larger than this importer supports`, 422);
    await sleep(o.delayMs);
  }
  return { base, products: all };
}

// ---------------------------------------------------------------- mapping

const tagsOf = (t: RawShopifyProduct["tags"]) => (Array.isArray(t) ? t : String(t ?? "").split(",")).map((x) => x.trim()).filter(Boolean);
const priceOf = (v: RawShopifyVariant): number | null => {
  if (v.price === null || v.price === undefined || String(v.price).trim() === "") return null;
  const n = Number(String(v.price).replace(/[^\d.]/g, ""));
  return Number.isFinite(n) && n > 0 ? n : null;
};

export function mapShopifyProduct(p: RawShopifyProduct, base?: string): MappedProduct {
  const variants = p.variants ?? [];
  const prices = variants.map(priceOf).filter((x): x is number => x !== null);
  const handle = p.handle?.trim() || null;
  const status = (p.status ?? "").toLowerCase();
  const m: MappedProduct = {
    external_id: String(p.id),
    handle,
    product_url: base && handle ? `${base}/products/${handle}` : null,
    name: decodeEntities(String(p.title ?? "")).trim(),
    description: stripHtml(p.body_html),
    category: (p.product_type ?? "").trim() || tagsOf(p.tags)[0] || "General",
    price: prices.length ? Math.round(Math.min(...prices)) : null,
    in_stock: variants.some((v) => v.available === true),
    variants: variants.map((v) => (v.title ?? "").trim()).filter((t) => t && t !== "Default Title").join(", "),
  };
  if (!m.name) m.skip = "no title";
  else if (status === "draft" || status === "archived") m.skip = `status is ${status}`;
  else if (m.price === null) m.skip = "no variant has a price";
  return m;
}

/** True if the parsed JSON looks like Shopify products (has `variants`), as opposed to WooCommerce (`prices`). */
export const looksLikeShopifyJson = (list: any[]) => list.length > 0 && list.some((p) => Array.isArray(p?.variants) && !p?.prices);

/** True if a CSV header row is a Shopify product export. */
export const isShopifyCsvHeader = (header: string[]) => {
  const h = header.map((x) => x.trim().toLowerCase());
  return h.includes("handle") && h.includes("title") && h.includes("variant price");
};

/**
 * Parse an uploaded export: products.json ({products:[...]}, a bare array, or {product:{...}}),
 * or Shopify's admin product CSV (one row per variant; product fields only on the first row of each handle).
 */
export function parseShopifyFile(text: string, base?: string): MappedProduct[] {
  const t = text.replace(/^﻿/, "").trim();
  if (!t) throw new ImportError("The uploaded file is empty", 400, "bad_input");
  if (t[0] === "{" || t[0] === "[") {
    let j: any;
    try { j = JSON.parse(t); } catch { throw new ImportError("The uploaded JSON could not be parsed", 400, "bad_input"); }
    const list: RawShopifyProduct[] = Array.isArray(j) ? j : Array.isArray(j?.products) ? j.products : j?.product ? [j.product] : [];
    if (!list.length) throw new ImportError("No products found in the uploaded JSON", 400, "bad_input");
    return list.map((p) => mapShopifyProduct(p, base));
  }

  const rows = parseCsv(t);
  if (rows.length < 2) throw new ImportError("The uploaded CSV has no data rows", 400, "bad_input");
  const header = rows[0].map((h) => h.trim().toLowerCase());
  if (!isShopifyCsvHeader(header)) throw new ImportError("This is not a Shopify product export (needs Handle, Title and Variant Price columns)", 400, "bad_input");
  const col = (n: string) => header.indexOf(n.toLowerCase());
  const get = (r: string[], n: string) => (col(n) >= 0 ? (r[col(n)] ?? "").trim() : "");

  const byHandle = new Map<string, { first: string[]; variants: RawShopifyVariant[] }>();
  for (const r of rows.slice(1)) {
    const h = get(r, "Handle");
    if (!h) continue;
    if (!byHandle.has(h)) byHandle.set(h, { first: r, variants: [] });
    const g = byHandle.get(h)!;
    if (!get(g.first, "Title") && get(r, "Title")) g.first = r;
    const price = get(r, "Variant Price");
    if (!price && !get(r, "Option1 Value") && !get(r, "Variant SKU")) continue; // image-only row
    const qtyRaw = get(r, "Variant Inventory Qty");
    const qty = qtyRaw === "" ? NaN : Number(qtyRaw);
    const tracker = get(r, "Variant Inventory Tracker").toLowerCase();
    const policy = get(r, "Variant Inventory Policy").toLowerCase();
    // available if stock isn't tracked, positive quantity, or overselling allowed; unknown quantity counts as unavailable
    const available = (col("Variant Inventory Tracker") >= 0 && tracker === "") || (Number.isFinite(qty) && qty > 0) || policy === "continue";
    const optionTitle = ["Option1 Value", "Option2 Value", "Option3 Value"].map((n) => get(r, n)).filter(Boolean).join(" / ");
    g.variants.push({ title: optionTitle || "Default Title", price, available });
  }
  return [...byHandle.entries()].map(([handle, g]) =>
    mapShopifyProduct({
      id: `handle:${handle}`, handle, title: get(g.first, "Title"), body_html: get(g.first, "Body (HTML)"),
      product_type: get(g.first, "Type") || get(g.first, "Product Category").split(">").pop()?.trim(),
      tags: get(g.first, "Tags"), status: get(g.first, "Status"), variants: g.variants,
    }, base));
}

/** Shopify sync (kept for existing callers): the generic sync with source = "shopify". */
export function syncShopify(db: Db, storeId: string, items: MappedProduct[], opts: { dryRun?: boolean; sourceUrl?: string | null } = {}): SyncDiff {
  return syncImported(db, storeId, items, { ...opts, source: "shopify" });
}
