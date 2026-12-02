/**
 * WooCommerce (WordPress) product import.
 *
 * Sources (no HTML scraping):
 *  1. WooCommerce's public Store API: `/wp-json/wc/store/v1/products?per_page=100&page=N` (read-only, no credentials;
 *     it is what the store's own cart and checkout blocks use). Fallbacks: `/?rest_route=/wc/store/v1/products`
 *     for sites without pretty permalinks, and the older `/wp-json/wc/store/products`.
 *  2. An uploaded Store API JSON, or WooCommerce's CSV export (Products → Export), for stores that disable (1).
 *
 * A plain WordPress site (no WooCommerce) has no product catalog: the importer detects that and says so.
 * Prices: the lowest price (price_range.min_amount for variable products), converted from minor units and rounded.
 * Only PKR prices are imported; a store priced in another currency is skipped, never converted.
 */
import { parseCsv } from "./catalog.ts";
import {
  ImportError, decodeEntities, getJson, normalizeStoreUrl, resolveFetchOptions, sleep, stripHtml,
  type FetchOptions, type MappedProduct,
} from "./importHttp.ts";

export type RawWooProduct = {
  id: number | string; name: string; slug?: string; permalink?: string; type?: string;
  description?: string; short_description?: string;
  prices?: {
    price?: string; regular_price?: string; sale_price?: string; currency_code?: string; currency_minor_unit?: number;
    price_range?: { min_amount?: string; max_amount?: string } | null;
  };
  is_in_stock?: boolean; is_purchasable?: boolean;
  categories?: { name: string }[]; tags?: { name: string }[];
  attributes?: { name: string; has_variations?: boolean; terms?: { name: string }[] }[];
  variations?: { id: number; attributes?: { name: string; value: string }[] }[];
};

const ENDPOINTS = [
  (page: number) => `/wp-json/wc/store/v1/products?per_page=100&page=${page}`,
  (page: number) => `/?rest_route=/wc/store/v1/products&per_page=100&page=${page}`,
  (page: number) => `/wp-json/wc/store/products?per_page=100&page=${page}`,
];
const WOO_MESSAGES = {
  notFound: (status: number) => `No WooCommerce product feed found (HTTP ${status}).`,
  notJson: "The site answered with a web page instead of product data.",
};

/** Explain why there's no product feed: plain WordPress, WooCommerce with the Store API off, or not WordPress at all. */
async function diagnose(base: string, o: ReturnType<typeof resolveFetchOptions>): Promise<ImportError> {
  const exportHint = "In WordPress admin use Products → Export (CSV) and upload the file instead.";
  try {
    const r = await getJson(`${base}/wp-json/`, o, WOO_MESSAGES);
    const ns: string[] = Array.isArray((r.body as any)?.namespaces) ? (r.body as any).namespaces : [];
    if (ns.some((n) => n.startsWith("wc/store")))
      return new ImportError(`WooCommerce is installed but its public product API is blocked on this site. ${exportHint}`, 422, "not_found");
    if (ns.some((n) => n.startsWith("wc/")))
      return new ImportError(`WooCommerce is installed but its public Store API is turned off or too old. ${exportHint}`, 422, "not_found");
    return new ImportError("This is a WordPress website without WooCommerce, so it has no product catalog to import. Add products by hand or with a CSV file.", 422, "not_found");
  } catch (e) {
    if (e instanceof ImportError && e.code === "network") return e;
    return new ImportError("This doesn't look like a WooCommerce (WordPress) store: no product feed was found.", 422, "not_found");
  }
}

/** Fetch every product through the Store API, paging until an empty page or X-WP-TotalPages. */
export async function fetchWooProducts(baseUrl: string, opts: FetchOptions = {}): Promise<{ base: string; products: RawWooProduct[] }> {
  const o = resolveFetchOptions(opts);
  let base = normalizeStoreUrl(baseUrl);

  // find the endpoint that works on this site
  let endpoint: ((p: number) => string) | null = null;
  let first: { body: unknown; headers: Headers; finalUrl: string } | null = null;
  for (const ep of ENDPOINTS) {
    try { first = await getJson(base + ep(1), o, WOO_MESSAGES); endpoint = ep; break; }
    catch (e) { if (!(e instanceof ImportError) || (e.code !== "not_found" && e.code !== "not_json")) throw e; }
  }
  if (!endpoint || !first) throw await diagnose(base, o);
  base = new URL(first.finalUrl).origin;

  const all: RawWooProduct[] = [];
  let r = first;
  for (let page = 1; page <= o.maxPages; page++) {
    if (page > 1) r = await getJson(base + endpoint(page), o, WOO_MESSAGES);
    if (!Array.isArray(r.body)) throw new ImportError("Unexpected response from the WooCommerce API (not a product list).", 422, "not_json");
    if (r.body.length === 0) break;
    all.push(...(r.body as RawWooProduct[]));
    const total = Number(r.headers.get("x-wp-totalpages"));
    if (Number.isFinite(total) && total > 0 && page >= total) break;
    if (page === o.maxPages) throw new ImportError(`Stopped after ${o.maxPages} pages; the catalog is larger than this importer supports`, 422);
    await sleep(o.delayMs);
  }
  return { base, products: all };
}

// ---------------------------------------------------------------- mapping

const firstUseful = (list: { name: string }[] | undefined) =>
  (list ?? []).map((c) => decodeEntities(c.name ?? "").trim()).find((n) => n && n.toLowerCase() !== "uncategorized");

export function mapWooProduct(p: RawWooProduct): MappedProduct {
  const pr = p.prices ?? {};
  const minor = Number.isInteger(pr.currency_minor_unit) ? pr.currency_minor_unit! : 2;
  const raw = pr.price_range?.min_amount ?? pr.price;
  const amount = raw === undefined || raw === null || String(raw).trim() === "" ? NaN : Number(raw) / 10 ** minor;
  const variantNames = (p.attributes ?? []).filter((a) => a.has_variations).flatMap((a) => (a.terms ?? []).map((t) => decodeEntities(t.name).trim()));
  const fromVariations = [...new Set((p.variations ?? []).flatMap((v) => (v.attributes ?? []).map((a) => decodeEntities(a.value ?? "").trim())).filter(Boolean))];
  const permalink = p.permalink && /^https?:\/\//i.test(p.permalink) ? p.permalink : null;
  const m: MappedProduct = {
    external_id: `woo:${p.id}`,
    handle: p.slug?.trim() || null,
    product_url: permalink,
    name: decodeEntities(String(p.name ?? "")).trim(),
    description: stripHtml(p.description) || stripHtml(p.short_description),
    category: firstUseful(p.categories) || firstUseful(p.tags) || "General",
    price: Number.isFinite(amount) && amount > 0 ? Math.round(amount) : null,
    in_stock: p.is_in_stock === true,
    variants: (variantNames.length ? variantNames : fromVariations).join(", "),
  };
  const currency = (pr.currency_code ?? "").toUpperCase();
  if (!m.name) m.skip = "no title";
  else if (currency && currency !== "PKR") m.skip = `prices are in ${currency}; only PKR prices are imported (no currency conversion)`;
  else if (m.price === null) m.skip = "no price";
  return m;
}

/** True if a CSV header row is a WooCommerce product export. */
export const isWooCsvHeader = (header: string[]) => {
  const h = header.map((x) => x.trim().toLowerCase());
  return h.includes("type") && h.includes("name") && h.includes("regular price");
};
/** True if parsed JSON looks like WooCommerce Store API products. */
export const looksLikeWooJson = (list: any[]) => list.length > 0 && list.some((p) => p && typeof p === "object" && "prices" in p);

/** Parse an uploaded WooCommerce export: Store API JSON (array) or the admin CSV export (variations grouped under parents). */
export function parseWooFile(text: string): MappedProduct[] {
  const t = text.replace(/^﻿/, "").trim();
  if (!t) throw new ImportError("The uploaded file is empty", 400, "bad_input");
  if (t[0] === "{" || t[0] === "[") {
    let j: any;
    try { j = JSON.parse(t); } catch { throw new ImportError("The uploaded JSON could not be parsed", 400, "bad_input"); }
    const list: RawWooProduct[] = Array.isArray(j) ? j : Array.isArray(j?.products) ? j.products : [];
    if (!list.length) throw new ImportError("No products found in the uploaded JSON", 400, "bad_input");
    return list.map(mapWooProduct);
  }

  const rows = parseCsv(t);
  if (rows.length < 2) throw new ImportError("The uploaded CSV has no data rows", 400, "bad_input");
  const header = rows[0].map((h) => h.trim().toLowerCase());
  if (!isWooCsvHeader(header)) throw new ImportError("This is not a WooCommerce product export (needs Type, Name and Regular price columns)", 400, "bad_input");
  const col = (n: string) => header.indexOf(n.toLowerCase());
  const get = (r: string[], n: string) => (col(n) >= 0 ? (r[col(n)] ?? "").trim() : "");
  const num = (s: string) => { const n = Number(s.replace(/[^\d.]/g, "")); return s.trim() && Number.isFinite(n) && n > 0 ? n : null; };
  const rowPrice = (r: string[]) => num(get(r, "Sale price")) ?? num(get(r, "Regular price"));
  const rowInStock = (r: string[]) => { const v = get(r, "In stock?").toLowerCase(); return v === "1" || v === "backorder" || v === "onbackorder"; };
  const attrValues = (r: string[]) => [1, 2, 3].map((i) => get(r, `Attribute ${i} value(s)`)).filter(Boolean).join(" / ");

  type Group = { row: string[]; variations: string[][] };
  const parents = new Map<string, Group>(); // key: "id:<ID>" or "sku:<SKU>"
  const order: Group[] = [];
  const variations: string[][] = [];
  for (const r of rows.slice(1)) {
    const type = get(r, "Type").toLowerCase();
    if (type.includes("variation")) { variations.push(r); continue; }
    const g: Group = { row: r, variations: [] };
    order.push(g);
    if (get(r, "ID")) parents.set(`id:${get(r, "ID")}`, g);
    if (get(r, "SKU")) parents.set(`sku:${get(r, "SKU")}`, g);
  }
  for (const v of variations) {
    const parent = get(v, "Parent");
    const g = parents.get(parent.startsWith("id:") ? parent : `sku:${parent}`);
    if (g && get(v, "Published") !== "-1") g.variations.push(v);
  }

  return order.map(({ row, variations: vs }) => {
    const id = get(row, "ID"), sku = get(row, "SKU"), name = decodeEntities(get(row, "Name"));
    const prices = (vs.length ? vs.map(rowPrice) : [rowPrice(row)]).filter((x): x is number => x !== null);
    const cats = get(row, "Categories").split(",").map((c) => c.split(">")[0].trim()).filter((c) => c && c.toLowerCase() !== "uncategorized");
    const tags = get(row, "Tags").split(",").map((x) => x.trim()).filter(Boolean);
    const published = get(row, "Published");
    const m: MappedProduct = {
      external_id: id ? `woo:${id}` : sku ? `woo-sku:${sku}` : `woo-name:${name.toLowerCase()}`,
      handle: null,
      product_url: null,
      name: name.trim(),
      description: stripHtml(get(row, "Description")) || stripHtml(get(row, "Short description")),
      category: cats[0] || tags[0] || "General",
      price: prices.length ? Math.round(Math.min(...prices)) : null,
      in_stock: vs.length ? vs.some(rowInStock) : rowInStock(row),
      variants: [...new Set(vs.map(attrValues).filter(Boolean))].join(", "),
    };
    if (!m.name) m.skip = "no title";
    else if (published && published !== "1") m.skip = published === "-1" ? "status is draft" : "not published";
    else if (m.price === null) m.skip = "no price";
    return m;
  });
}
