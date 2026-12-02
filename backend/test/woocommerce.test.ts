import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { openDb, type Db } from "../src/db.ts";
import { upsertStore, addProduct } from "../src/catalog.ts";
import { mapWooProduct, parseWooFile, fetchWooProducts, type RawWooProduct } from "../src/woocommerce.ts";
import { fetchStoreProducts, parseImportFile } from "../src/importers.ts";
import { syncImported } from "../src/importSync.ts";
import { ImportError, type MappedProduct } from "../src/importHttp.ts";
import { createApp } from "../src/server.ts";
import { MockProvider } from "../src/llm/mock.ts";

const FIX = path.join(import.meta.dirname, "fixtures");
const WOO_TEXT = fs.readFileSync(path.join(FIX, "woocommerce-products.json"), "utf8");
const SHOPIFY_TEXT = fs.readFileSync(path.join(FIX, "shopify-products.json"), "utf8");
const woo = (): RawWooProduct[] => JSON.parse(WOO_TEXT);
const byId = (items: MappedProduct[], id: string) => items.find((i) => i.external_id === id)!;
const BASE = "https://example-woo.pk";

const WOO_CSV = [
  "ID,Type,SKU,Name,Published,Short description,Description,In stock?,Stock,Sale price,Regular price,Categories,Tags,Parent,Attribute 1 name,Attribute 1 value(s)",
  '20,variable,SN,Saffron Nights,1,,"<p>Warm &amp; sweet</p>",1,,,,"Perfumes > Unisex, Gifts",,,Size,"30ml, 50ml"',
  "21,variation,SN-30,Saffron Nights - 30ml,1,,,0,0,,2499,,,id:20,Size,30ml",
  "22,variation,SN-50,Saffron Nights - 50ml,1,,,1,5,3499,3999,,,id:20,Size,50ml",
  "23,variation,SN-100,Saffron Nights - 100ml,-1,,,1,5,,1000,,,id:20,Size,100ml",
  "30,simple,GW,Gift Wrap,1,Box,,backorder,,,350,Uncategorized,Gifts,,,",
  "40,simple,DR,Draft Scent,-1,,,1,,,900,Perfumes,,,,",
  "41,simple,PV,Private Scent,0,,,1,,,900,Perfumes,,,,",
  "50,simple,NP,No Price Scent,1,,,1,,,,Perfumes,,,,",
].join("\n");

// ------------------------------------------------------------------ mapping
describe("mapWooProduct (Store API)", () => {
  const m = woo().map(mapWooProduct);

  test("variable product: lowest price from price_range, variant sizes, entities decoded, permalink kept", () => {
    const a = byId(m, "woo:501");
    assert.equal(a.name, "Saffron Nights – Eau de Parfum");
    assert.equal(a.price, 2499);
    assert.equal(a.in_stock, true);
    assert.equal(a.variants, "30ml, 50ml");
    assert.equal(a.category, "Perfumes");
    assert.equal(a.description, "Warm saffron & amber.");
    assert.equal(a.handle, "saffron-nights");
    assert.equal(a.product_url, "https://example-woo.pk/product/saffron-nights/");
  });

  test("minor units: '34950' with 2 decimals is Rs 349.50 -> 350; 'Uncategorized' falls back to a tag; short description used", () => {
    const b = byId(m, "woo:502");
    assert.equal(b.price, 350);
    assert.equal(b.category, "Gifts");
    assert.equal(b.description, "Hand made box");
  });

  test("out of stock is kept as out of stock", () => assert.equal(byId(m, "woo:503").in_stock, false));
  test("no price -> skipped, never invented", () => assert.equal(byId(m, "woo:504").skip, "no price"));
  test("a non-PKR price is skipped, never converted", () => assert.match(byId(m, "woo:505").skip!, /USD; only PKR/));
});

describe("parseWooFile (WooCommerce CSV export)", () => {
  test("variations grouped under their parent; sale price wins; drafts/private skipped; backorder counts as in stock", () => {
    const items = parseWooFile(WOO_CSV);
    const g = (id: string) => byId(items, id);
    assert.equal(items.length, 5);
    assert.equal(g("woo:20").price, 2499); // min(2499, sale 3499); the draft 100ml variation (1000) is ignored
    assert.equal(g("woo:20").in_stock, true); // 50ml is in stock
    assert.equal(g("woo:20").variants, "30ml, 50ml");
    assert.equal(g("woo:20").category, "Perfumes");
    assert.equal(g("woo:20").description, "Warm & sweet");
    assert.equal(g("woo:30").in_stock, true);
    assert.equal(g("woo:30").category, "Gifts");
    assert.equal(g("woo:40").skip, "status is draft");
    assert.equal(g("woo:41").skip, "not published");
    assert.equal(g("woo:50").skip, "no price");
  });
  test("CSV ids line up with Store API ids (woo:<id>)", () => assert.equal(parseWooFile(WOO_CSV)[0].external_id, "woo:20"));
});

describe("parseImportFile (auto-detect)", () => {
  test("detects Shopify and WooCommerce JSON and CSV", () => {
    assert.equal(parseImportFile(WOO_TEXT).platform, "woocommerce");
    assert.equal(parseImportFile(SHOPIFY_TEXT).platform, "shopify");
    assert.equal(parseImportFile(WOO_CSV).platform, "woocommerce");
    assert.equal(parseImportFile("Handle,Title,Variant Price\na,A,100\n").platform, "shopify");
  });
  test("anything else is a clear 400", () => {
    assert.throws(() => parseImportFile("name,price,category\nx,1,y"), (e: any) => e instanceof ImportError && e.status === 400 && /Shopify or WooCommerce/.test(e.message));
  });
});

// ------------------------------------------------------------------ fetching (global fetch mocked; no network)
describe("fetchWooProducts / fetchStoreProducts", () => {
  const realFetch = globalThis.fetch;
  after(() => { globalThis.fetch = realFetch; });
  const opts = { resolve: async () => ["93.184.216.34"], delayMs: 0 };
  const json = (body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json", ...headers } });
  const notFound = () => new Response("<html>404</html>", { status: 404 });
  /** Route a mocked fetch by URL path; records every URL requested. */
  const route = (routes: [RegExp, (u: URL) => Response][]) => {
    const seen: string[] = [];
    globalThis.fetch = (async (url: string) => {
      seen.push(url);
      const u = new URL(url);
      const hit = routes.find(([re]) => re.test(u.pathname + u.search));
      return hit ? hit[1](u) : notFound();
    }) as typeof fetch;
    return seen;
  };

  test("pages through the Store API using X-WP-TotalPages", async () => {
    const pages = [woo().slice(0, 3), woo().slice(3)];
    const seen = route([[/\/wp-json\/wc\/store\/v1\/products/, (u) => json(pages[Number(u.searchParams.get("page")) - 1] ?? [], { "x-wp-totalpages": "2" })]]);
    const r = await fetchWooProducts("example-woo.pk", opts);
    assert.equal(r.products.length, 5);
    assert.equal(r.base, BASE);
    assert.equal(seen.length, 2); // stopped at the last page without asking for page 3
    assert.match(seen[0], /per_page=100&page=1$/);
  });

  test("falls back to ?rest_route= for sites without pretty permalinks", async () => {
    route([[/rest_route=\/wc\/store\/v1\/products/, () => json(woo(), { "x-wp-totalpages": "1" })]]);
    const r = await fetchWooProducts(BASE, opts);
    assert.equal(r.products.length, 5);
  });

  test("plain WordPress (no WooCommerce) is explained clearly", async () => {
    route([[/^\/wp-json\/$/, () => json({ namespaces: ["oembed/1.0", "wp/v2"] })]]);
    await assert.rejects(fetchWooProducts(BASE, opts), /WordPress website without WooCommerce/);
  });

  test("WooCommerce with the Store API turned off is explained clearly", async () => {
    route([[/^\/wp-json\/$/, () => json({ namespaces: ["wp/v2", "wc/v3"] })]]);
    await assert.rejects(fetchWooProducts(BASE, opts), /Store API is turned off/);
  });

  test("not WordPress at all", async () => {
    route([]);
    await assert.rejects(fetchWooProducts(BASE, opts), /doesn't look like a WooCommerce/);
  });

  test("auto-detect: Shopify first, then WooCommerce", async () => {
    route([[/\/wp-json\/wc\/store\/v1\/products/, () => json(woo(), { "x-wp-totalpages": "1" })]]);
    const w = await fetchStoreProducts(BASE, "auto", opts);
    assert.equal(w.platform, "woocommerce");
    assert.equal(w.items.length, 5);

    const shop = JSON.parse(SHOPIFY_TEXT).products;
    route([[/\/products\.json/, (u) => json({ products: u.searchParams.get("page") === "1" ? shop : [] })]]);
    const s = await fetchStoreProducts("https://example-shop.com", "auto", opts);
    assert.equal(s.platform, "shopify");
  });

  test("auto-detect on a site with neither gives one clear message", async () => {
    route([]);
    await assert.rejects(fetchStoreProducts(BASE, "auto", opts), /No Shopify or WooCommerce product feed/);
  });

  test("a timeout is reported as a timeout, not hidden by the fallback", async () => {
    globalThis.fetch = ((_u: string, init: RequestInit) => new Promise((_r, rej) => { const keep = setTimeout(() => {}, 5000); init.signal!.addEventListener("abort", () => { clearTimeout(keep); rej(init.signal!.reason); }); })) as typeof fetch;
    await assert.rejects(fetchStoreProducts(BASE, "auto", { ...opts, timeoutMs: 30 }), /did not answer/);
  });

  test("SSRF rules apply to WooCommerce too", async () => {
    await assert.rejects(fetchWooProducts("http://example-woo.pk", opts), ImportError);
    await assert.rejects(fetchWooProducts("https://10.0.0.8", opts), ImportError);
    await assert.rejects(fetchWooProducts(BASE, { ...opts, resolve: async () => ["127.0.0.1"] }), /private or local/);
  });
});

// ------------------------------------------------------------------ sync + migration
describe("sync with WooCommerce", () => {
  function store(): Db {
    const db = openDb(":memory:");
    upsertStore(db, { id: "w", name: "Woo Store", vertical: "perfume", data_origin: "real" });
    return db;
  }
  const rows = (db: Db) => db.prepare("SELECT * FROM products WHERE store_id='w' ORDER BY id").all() as any[];

  test("imports as source=woocommerce and records the platform on the store", () => {
    const db = store();
    const d = syncImported(db, "w", woo().map(mapWooProduct), { source: "woocommerce", sourceUrl: BASE });
    assert.equal(d.added.length, 3);
    assert.equal(d.skipped.length, 2);
    assert.ok(rows(db).every((r) => r.source === "woocommerce" && r.external_id.startsWith("woo:")));
    assert.equal((db.prepare("SELECT source_platform FROM stores WHERE id='w'").get() as any).source_platform, "woocommerce");
    assert.equal((db.prepare("SELECT COUNT(*) c FROM audit_log WHERE event='woocommerce_sync'").get() as any).c, 1);
  });

  test("a CSV export then the Store API: same products (no duplicates), price change detected", () => {
    const db = store();
    syncImported(db, "w", parseWooFile(WOO_CSV), { source: "woocommerce" });
    const api = woo().map(mapWooProduct).map((p) => (p.external_id === "woo:501" ? { ...p, external_id: "woo:20" } : p));
    const d = syncImported(db, "w", api, { source: "woocommerce" });
    assert.equal(d.updated.find((u) => u.name.startsWith("Saffron"))?.fields.includes("name"), true);
    assert.equal(rows(db).filter((r) => r.external_id === "woo:20").length, 1);
  });

  test("platforms are isolated: a WooCommerce sync never marks Shopify or manual products missing", () => {
    const db = store();
    const manual = addProduct(db, "w", { name: "Hand Made", category: "Attar", price: 500, in_stock: true });
    syncImported(db, "w", [{ external_id: "1", handle: "s", product_url: null, name: "From Shopify", description: "", category: "Perfume", price: 900, in_stock: true, variants: "" }], { source: "shopify" });
    const d = syncImported(db, "w", woo().map(mapWooProduct), { source: "woocommerce" });
    assert.equal(d.missing_from_source.length, 0);
    assert.ok(rows(db).filter((r) => r.source !== "woocommerce").every((r) => r.in_stock === 1));
    assert.ok(rows(db).some((r) => r.id === manual));
  });

  test("migration: an older database (source CHECK without woocommerce) is rebuilt with all rows kept", () => {
    const file = path.join(fs.mkdtempSync(path.join(process.env.TEMP ?? "/tmp", "bz-mig-")), "old.db");
    const old = new DatabaseSync(file);
    old.exec(`CREATE TABLE stores (id TEXT PRIMARY KEY, name TEXT NOT NULL, vertical TEXT NOT NULL, data_origin TEXT NOT NULL DEFAULT 'synthetic', stale_after_days INTEGER NOT NULL DEFAULT 14);
      CREATE TABLE products (id INTEGER PRIMARY KEY AUTOINCREMENT, store_id TEXT NOT NULL REFERENCES stores(id), name TEXT NOT NULL, aliases TEXT NOT NULL DEFAULT '',
        category TEXT NOT NULL, price INTEGER NOT NULL CHECK (price >= 0), in_stock INTEGER NOT NULL DEFAULT 1, description TEXT NOT NULL DEFAULT '',
        variants TEXT NOT NULL DEFAULT '', last_verified TEXT NOT NULL, embedding TEXT, external_id TEXT,
        source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','csv','shopify')), handle TEXT, product_url TEXT);
      INSERT INTO stores VALUES ('w','W','perfume','real',14);
      INSERT INTO products (id,store_id,name,category,price,last_verified,source,external_id) VALUES (7,'w','Kept','Perfume',100,'2026-01-01','shopify','9');`);
    old.close();
    const db = openDb(file);
    assert.match((db.prepare("SELECT sql FROM sqlite_master WHERE name='products'").get() as any).sql, /'woocommerce'/);
    assert.deepEqual({ ...(db.prepare("SELECT id, name, source, external_id FROM products").get() as any) }, { id: 7, name: "Kept", source: "shopify", external_id: "9" });
    db.prepare("INSERT INTO products (store_id,name,category,price,last_verified,source) VALUES ('w','New','Perfume',1,'2026-01-01','woocommerce')").run();
    assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE name='ux_products_store_external'").get());
    db.close();
    openDb(file).close(); // idempotent
  });
});

// ------------------------------------------------------------------ API
describe("import API", () => {
  let server: Server; let base = ""; let db: Db;
  const H = { "x-merchant-token": "tok", "content-type": "application/json" };
  const post = (p: string, body: unknown, headers: Record<string, string> = H) =>
    fetch(base + p, { method: "POST", headers, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: (await r.json()) as any }));

  before(() => {
    db = openDb(":memory:");
    upsertStore(db, { id: "w", name: "Woo Store", vertical: "perfume", data_origin: "real" });
    server = createApp(db, new MockProvider(), "tok").listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(() => server.close());

  test("/import/preview auto-detects a WooCommerce upload and writes nothing", async () => {
    const r = await post("/api/stores/w/import/preview", { file: WOO_TEXT });
    assert.equal(r.status, 200);
    assert.equal(r.body.platform, "woocommerce");
    assert.equal(r.body.diff.added.length, 3);
    assert.equal((db.prepare("SELECT COUNT(*) c FROM products").get() as any).c, 0);
  });

  test("/import/sync writes; status reports the platform; token and SSRF rules apply", async () => {
    assert.equal((await post("/api/stores/w/import/sync", { file: WOO_TEXT }, { "content-type": "application/json" })).status, 401);
    assert.equal((await post("/api/stores/w/import/preview", { url: "https://192.168.0.10", platform: "woocommerce" })).status, 400);
    const r = await post("/api/stores/w/import/sync", { file: WOO_CSV });
    assert.equal(r.status, 200);
    assert.equal(r.body.platform, "woocommerce");
    const st = await fetch(`${base}/api/stores/w/import/status`, { headers: H }).then((x) => x.json()) as any;
    assert.equal(st.platform, "woocommerce");
    assert.equal(st.woocommerce_products, 2);
  });

  test("create store accepts a website_url for any platform", async () => {
    const r = await post("/api/stores", { name: "Attar Corner", vertical: "perfume", website_url: "example-woo.pk" });
    assert.equal(r.status, 201);
    assert.equal((db.prepare("SELECT source_url FROM stores WHERE id='attar-corner'").get() as any).source_url, BASE);
  });
});
