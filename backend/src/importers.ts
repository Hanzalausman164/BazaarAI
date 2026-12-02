/**
 * Pick the right importer for a store URL or an uploaded export: Shopify, WooCommerce, or auto-detect.
 */
import { parseCsv } from "./catalog.ts";
import { ImportError, normalizeStoreUrl, type FetchOptions, type ImportSource, type MappedProduct } from "./importHttp.ts";
import { fetchShopifyProducts, isShopifyCsvHeader, looksLikeShopifyJson, mapShopifyProduct, parseShopifyFile } from "./shopify.ts";
import { fetchWooProducts, isWooCsvHeader, looksLikeWooJson, mapWooProduct, parseWooFile } from "./woocommerce.ts";

export type PlatformChoice = ImportSource | "auto";
export const PLATFORM_LABEL: Record<ImportSource, string> = { shopify: "Shopify", woocommerce: "WooCommerce" };

/**
 * Fetch and map a store's products. With "auto", Shopify's /products.json is tried first, then WooCommerce's Store API.
 * Network failures (timeouts, DNS, refused connections) are reported straight away rather than masked by the fallback.
 */
export async function fetchStoreProducts(url: string, platform: PlatformChoice = "auto", opts: FetchOptions = {}):
  Promise<{ platform: ImportSource; base: string; items: MappedProduct[] }> {
  normalizeStoreUrl(url); // validate before any network access
  if (platform === "shopify") {
    const r = await fetchShopifyProducts(url, opts);
    return { platform, base: r.base, items: r.products.map((p) => mapShopifyProduct(p, r.base)) };
  }
  if (platform === "woocommerce") {
    const r = await fetchWooProducts(url, opts);
    return { platform, base: r.base, items: r.products.map(mapWooProduct) };
  }
  try {
    return await fetchStoreProducts(url, "shopify", opts);
  } catch (e) {
    if (!(e instanceof ImportError) || (e.code !== "not_found" && e.code !== "not_json")) throw e;
  }
  try {
    return await fetchStoreProducts(url, "woocommerce", opts);
  } catch (e) {
    if (e instanceof ImportError && e.code === "not_found")
      throw new ImportError(`No Shopify or WooCommerce product feed was found on this site. ${e.message}`, 422, "not_found");
    throw e;
  }
}

/** Detect the platform of an uploaded export (Shopify or WooCommerce, JSON or CSV) and parse it. */
export function parseImportFile(text: string, platform: PlatformChoice = "auto", base?: string): { platform: ImportSource; items: MappedProduct[] } {
  const t = text.replace(/^﻿/, "").trim();
  if (!t) throw new ImportError("The uploaded file is empty", 400, "bad_input");
  let detected: ImportSource | null = platform === "auto" ? null : platform;
  if (!detected) {
    if (t[0] === "{" || t[0] === "[") {
      let j: any;
      try { j = JSON.parse(t); } catch { throw new ImportError("The uploaded JSON could not be parsed", 400, "bad_input"); }
      const list: any[] = Array.isArray(j) ? j : Array.isArray(j?.products) ? j.products : j?.product ? [j.product] : [];
      detected = looksLikeWooJson(list) ? "woocommerce" : looksLikeShopifyJson(list) ? "shopify" : null;
    } else {
      const header = parseCsv(t.split(/\r?\n/, 1)[0] ?? "")[0] ?? [];
      detected = isShopifyCsvHeader(header) ? "shopify" : isWooCsvHeader(header) ? "woocommerce" : null;
    }
  }
  if (!detected) throw new ImportError("This file isn't a Shopify or WooCommerce product export. For other sources use the simple CSV import (name, price, category).", 400, "bad_input");
  return { platform: detected, items: detected === "shopify" ? parseShopifyFile(t, base) : parseWooFile(t) };
}
