import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { openDb, type Db } from "../src/db.ts";
import { upsertStore, addProduct, updateProduct, addPlaceholderPolicies, confirmPolicy } from "../src/catalog.ts";
import {
  mapShopifyProduct, parseShopifyFile, normalizeShopUrl, fetchShopifyProducts, syncShopify, proposeAliases, applyAliases,
  ShopifyError, type RawShopifyProduct, type MappedProduct,
} from "../src/shopify.ts";
import { handleMessage } from "../src/engine.ts";
import { createApp } from "../src/server.ts";
import { MockProvider } from "../src/llm/mock.ts";
import type { LlmProvider } from "../src/llm/types.ts";

const FIXTURE_TEXT = fs.readFileSync(path.join(import.meta.dirname, "fixtures", "shopify-products.json"), "utf8");
const fixture = (): RawShopifyProduct[] => JSON.parse(FIXTURE_TEXT).products;
const BASE = "https://example-shop.com";
const byId = (items: MappedProduct[], id: string) => items.find((i) => i.external_id === id)!;

function store(): Db {
  const db = openDb(":memory:");
  upsertStore(db, { id: "real1", name: "Real Test Store", vertical: "perfume", data_origin: "real" });
  return db;
}
const productRows = (db: Db) => db.prepare("SELECT * FROM products WHERE store_id='real1' ORDER BY id").all() as any[];
const auditCount = (db: Db, event: string) => (db.prepare("SELECT COUNT(*) c FROM audit_log WHERE event=?").get(event) as any).c as number;

// ------------------------------------------------------------------ mapping
describe("mapShopifyProduct", () => {
  const m = fixture().map((p) => mapShopifyProduct(p, BASE));

  test("multiple variants: lowest priced variant, rounded; in stock if ANY variant is available; variant titles kept", () => {
    const a = byId(m, "9001");
    assert.equal(a.name, "Amber Dusk — Eau de Parfum");
    assert.equal(a.price, 2299); // 2299.40 is the lowest, rounded to whole PKR
    assert.equal(a.in_stock, true); // the cheapest variant is unavailable, but others are
    assert.equal(a.variants, "50ml, 30ml, 100ml");
    assert.equal(a.category, "Perfume");
    assert.equal(a.handle, "amber-dusk");
    assert.equal(a.product_url, `${BASE}/products/amber-dusk`);
    assert.equal(a.skip, undefined);
  });

  test("HTML description: tags stripped, entities decoded, whitespace collapsed", () => {
    assert.equal(byId(m, "9001").description, "Warm amber & vanilla notes – lasts 8+ hours. Unisex Made in Pakistan");
    assert.equal(byId(m, "9004").description, 'Refillable "pocket" spray – 10 ml');
  });

  test("a product with no priced variant is skipped, never given an invented price", () => {
    const b = byId(m, "9002");
    assert.equal(b.price, null);
    assert.equal(b.skip, "no variant has a price");
  });

  test("all variants unavailable -> out of stock; no type and no tags -> General", () => {
    const c = byId(m, "9003");
    assert.equal(c.in_stock, false);
    assert.equal(c.category, "General");
    assert.equal(c.price, 1500);
  });

  test('"Default Title" variant is not listed; category falls back to the first tag', () => {
    const d = byId(m, "9004");
    assert.equal(d.variants, "");
    assert.equal(d.category, "Accessories");
    assert.equal(d.price, 500); // 499.60 rounded
  });

  test("draft products are skipped", () => assert.equal(byId(m, "9005").skip, "status is draft"));
});

describe("parseShopifyFile", () => {
  test("uploaded products.json maps the same way", () => {
    const items = parseShopifyFile(FIXTURE_TEXT, BASE);
    assert.equal(items.length, 5);
    assert.deepEqual(items.map((i) => i.skip ?? "ok"), ["ok", "no variant has a price", "ok", "ok", "status is draft"]);
  });

  test("Shopify admin CSV export: variants grouped by handle, inventory mapped, draft/archived skipped", () => {
    const csv = [
      "Handle,Title,Body (HTML),Vendor,Type,Tags,Published,Option1 Name,Option1 Value,Variant SKU,Variant Inventory Tracker,Variant Inventory Qty,Variant Inventory Policy,Variant Price,Image Src,Status",
      'amber-dusk,Amber Dusk,"<p>Warm &amp; sweet</p>",Brand,Perfume,"Unisex, EDP",true,Size,50ml,AD-50,shopify,0,deny,2999.00,,active',
      "amber-dusk,,,,,,,,30ml,AD-30,shopify,4,deny,2299.00,,",
      "amber-dusk,,,,,,,,,,,,,,https://cdn.example/img.jpg,",
      "sold-out,Sold Out Scent,,Brand,,Gift,true,Title,Default Title,SO-1,shopify,0,deny,1800,,active",
      "preorder,Preorder Scent,,Brand,Perfume,,true,Title,Default Title,PO-1,shopify,0,continue,2500,,active",
      "untracked,Untracked Scent,,Brand,Perfume,,true,Title,Default Title,UT-1,,,deny,1200,,active",
      "old-one,Old One,,Brand,Perfume,,false,Title,Default Title,OO-1,shopify,9,deny,900,,archived",
      "wip,Work In Progress,,Brand,Perfume,,false,Title,Default Title,WP-1,shopify,9,deny,950,,draft",
    ].join("\n");
    const items = parseShopifyFile(csv);
    const h = (handle: string) => items.find((i) => i.handle === handle)!;
    assert.equal(items.length, 6);
    assert.equal(h("amber-dusk").price, 2299);
    assert.equal(h("amber-dusk").in_stock, true); // 30ml has qty 4
    assert.equal(h("amber-dusk").variants, "50ml, 30ml");
    assert.equal(h("amber-dusk").description, "Warm & sweet");
    assert.equal(h("amber-dusk").category, "Perfume");
    assert.equal(h("amber-dusk").external_id, "handle:amber-dusk");
    assert.equal(h("sold-out").in_stock, false);
    assert.equal(h("sold-out").category, "Gift");
    assert.equal(h("preorder").in_stock, true); // policy "continue" allows overselling
    assert.equal(h("untracked").in_stock, true); // inventory not tracked
    assert.equal(h("old-one").skip, "status is archived");
    assert.equal(h("wip").skip, "status is draft");
  });

  test("rejects files that aren't Shopify exports", () => {
    assert.throws(() => parseShopifyFile("name,price\nX,1"), ShopifyError);
    assert.throws(() => parseShopifyFile("{not json"), ShopifyError);
    assert.throws(() => parseShopifyFile("   "), ShopifyError);
  });
});

// ------------------------------------------------------------------ URL validation
describe("normalizeShopUrl (SSRF guard)", () => {
  test("accepts the usual forms", () => {
    assert.equal(normalizeShopUrl("brand.com"), "https://brand.com");
    assert.equal(normalizeShopUrl("https://Brand.com/"), "https://brand.com");
    assert.equal(normalizeShopUrl("brand.myshopify.com"), "https://brand.myshopify.com");
    assert.equal(normalizeShopUrl("https://brand.com/collections/all?x=1"), "https://brand.com");
  });
  test("rejects http, credentials, odd ports, localhost, internal names and private/reserved IPs", () => {
    for (const bad of ["http://brand.com", "https://user:pw@brand.com", "https://brand.com:8443", "localhost", "https://localhost/", "https://shop.localhost",
      "https://127.0.0.1", "https://10.0.0.5", "https://192.168.1.1", "https://172.20.0.1", "https://169.254.169.254", "https://100.64.0.1",
      "https://0.0.0.0", "https://[::1]", "https://[fd00::1]", "https://[::ffff:127.0.0.1]", "https://intranet", "ftp://brand.com", ""]) {
      assert.throws(() => normalizeShopUrl(bad), ShopifyError, bad);
    }
  });
});

// ------------------------------------------------------------------ fetching (global fetch mocked; no network)
describe("fetchShopifyProducts", () => {
  const realFetch = globalThis.fetch;
  after(() => { globalThis.fetch = realFetch; });
  const publicDns = { resolve: async () => ["23.227.38.65"], delayMs: 0 };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  test("pages until an empty page, sends our User-Agent, normalises the URL", async () => {
    const calls: { url: string; ua: string | null }[] = [];
    const pages = [fixture().slice(0, 3), fixture().slice(3), []];
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, ua: new Headers(init.headers).get("user-agent") });
      return json({ products: pages[calls.length - 1] });
    }) as typeof fetch;
    const r = await fetchShopifyProducts("example-shop.com/", publicDns);
    assert.equal(r.products.length, 5);
    assert.equal(r.base, BASE);
    assert.deepEqual(calls.map((c) => c.url), [1, 2, 3].map((p) => `${BASE}/products.json?limit=250&page=${p}`));
    assert.ok(calls.every((c) => c.ua === "BazaarAI-importer"));
  });

  test("404 / 401 / 403 -> clear 'does not expose /products.json' error", async () => {
    for (const status of [404, 401, 403]) {
      globalThis.fetch = (async () => new Response("nope", { status })) as typeof fetch;
      await assert.rejects(fetchShopifyProducts(BASE, publicDns), (e: any) => e instanceof ShopifyError && /does not expose \/products\.json/.test(e.message) && e.message.includes(String(status)));
    }
  });

  test("non-JSON (e.g. password page) -> clear error", async () => {
    globalThis.fetch = (async () => new Response("<html>Enter store password</html>", { status: 200, headers: { "content-type": "text/html" } })) as typeof fetch;
    await assert.rejects(fetchShopifyProducts(BASE, publicDns), /isn't JSON/);
    globalThis.fetch = (async () => json({ hello: "world" })) as typeof fetch;
    await assert.rejects(fetchShopifyProducts(BASE, publicDns), /no products array/);
  });

  test("timeout -> clear error", async () => {
    globalThis.fetch = ((_u: string, init: RequestInit) => new Promise((_res, rej) => { const keep = setTimeout(() => {}, 5000); init.signal!.addEventListener("abort", () => { clearTimeout(keep); rej(init.signal!.reason); }); })) as typeof fetch;
    await assert.rejects(fetchShopifyProducts(BASE, { ...publicDns, timeoutMs: 30 }), (e: any) => e instanceof ShopifyError && /did not answer/.test(e.message));
  });

  test("a host that resolves to a private address is refused before any request", async () => {
    let called = false;
    globalThis.fetch = (async () => { called = true; return json({ products: [] }); }) as typeof fetch;
    await assert.rejects(fetchShopifyProducts(BASE, { resolve: async () => ["10.0.0.7"], delayMs: 0 }), /private or local/);
    assert.equal(called, false);
  });

  test("a redirect to a private address is refused", async () => {
    globalThis.fetch = (async () => new Response(null, { status: 301, headers: { location: "https://127.0.0.1/products.json" } })) as typeof fetch;
    await assert.rejects(fetchShopifyProducts(BASE, publicDns), ShopifyError);
  });
});

// ------------------------------------------------------------------ sync
describe("syncShopify", () => {
  const items = (mutate?: (p: RawShopifyProduct[]) => void) => { const p = fixture(); mutate?.(p); return p.map((x) => mapShopifyProduct(x, BASE)); };

  test("first import adds priced products, skips the rest, tags rows as shopify with external ids", () => {
    const db = store();
    const d = syncShopify(db, "real1", items(), { sourceUrl: BASE });
    assert.deepEqual(d.added.map((a) => a.name).sort(), ["Amber Dusk — Eau de Parfum", "Cedar Mist", "Travel Atomizer"]);
    assert.deepEqual(d.skipped.map((s) => s.reason).sort(), ["no variant has a price", "status is draft"]);
    const rows = productRows(db);
    assert.equal(rows.length, 3);
    assert.ok(rows.every((r) => r.source === "shopify" && r.external_id && r.aliases === "" && r.embedding));
    const s = db.prepare("SELECT source_url, last_synced_at, data_origin FROM stores WHERE id='real1'").get() as any;
    assert.equal(s.source_url, BASE);
    assert.ok(s.last_synced_at);
    assert.equal(s.data_origin, "real");
    assert.equal(auditCount(db, "shopify_sync"), 1);
  });

  test("re-import of an unchanged catalog: nothing updated, but last_verified refreshed", () => {
    const db = store();
    syncShopify(db, "real1", items());
    db.prepare("UPDATE products SET last_verified='2020-01-01T00:00:00.000Z'").run();
    const emb = productRows(db).map((r) => r.embedding);
    const d = syncShopify(db, "real1", items());
    assert.equal(d.added.length + d.updated.length + d.missing_from_source.length, 0);
    assert.equal(d.unchanged, 3);
    assert.ok(productRows(db).every((r) => r.last_verified > "2025"));
    assert.deepEqual(productRows(db).map((r) => r.embedding), emb); // unchanged products are not re-embedded
    assert.equal(auditCount(db, "shopify_sync"), 2);
  });

  test("price change is detected and written", () => {
    const db = store();
    syncShopify(db, "real1", items());
    const d = syncShopify(db, "real1", items((p) => { p[0].variants![1].price = "1999.00"; }));
    assert.equal(d.updated.length, 1);
    assert.deepEqual({ ...d.updated[0], id: 0 }, { id: 0, name: "Amber Dusk — Eau de Parfum", old_price: 2299, new_price: 1999, old_in_stock: true, new_in_stock: true, fields: ["price"] });
    assert.equal(productRows(db).find((r) => r.external_id === "9001").price, 1999);
  });

  test("stock change is detected and written", () => {
    const db = store();
    syncShopify(db, "real1", items());
    const d = syncShopify(db, "real1", items((p) => { p[2].variants![0].available = true; }));
    assert.equal(d.updated.length, 1);
    assert.equal(d.updated[0].old_in_stock, false);
    assert.equal(d.updated[0].new_in_stock, true);
    assert.equal(productRows(db).find((r) => r.external_id === "9003").in_stock, 1);
  });

  test("a product removed from the source is kept but marked out of stock and listed", () => {
    const db = store();
    syncShopify(db, "real1", items());
    const d = syncShopify(db, "real1", items((p) => { p.splice(3, 1); }));
    assert.deepEqual(d.missing_from_source.map((x) => x.name), ["Travel Atomizer"]);
    const row = productRows(db).find((r) => r.external_id === "9004");
    assert.ok(row, "row is not deleted");
    assert.equal(row.in_stock, 0);
  });

  test("aliases added by hand survive a re-import that changes the product", () => {
    const db = store();
    syncShopify(db, "real1", items());
    const id = productRows(db).find((r) => r.external_id === "9001").id;
    updateProduct(db, "real1", id, { aliases: "امبر ڈسک|amber dusk" });
    syncShopify(db, "real1", items((p) => { p[0].variants![1].price = "2100"; p[0].body_html = "<p>New text</p>"; }));
    const row = productRows(db).find((r) => r.id === id);
    assert.equal(row.aliases, "امبر ڈسک|amber dusk");
    assert.equal(row.price, 2100);
    assert.equal(row.description, "New text");
  });

  test("dry run writes nothing; manual products are never touched", () => {
    const db = store();
    const manual = addProduct(db, "real1", { name: "Hand Made Attar", category: "Attar", price: 800, in_stock: true });
    const d = syncShopify(db, "real1", items(), { dryRun: true });
    assert.equal(d.added.length, 3);
    assert.equal(productRows(db).length, 1);
    assert.equal(auditCount(db, "shopify_sync"), 0);
    assert.equal((db.prepare("SELECT last_synced_at FROM stores WHERE id='real1'").get() as any).last_synced_at, null);
    syncShopify(db, "real1", items());
    syncShopify(db, "real1", []); // everything "disappears" from the source
    assert.equal(productRows(db).find((r) => r.id === manual).in_stock, 1);
  });

  test("CSV and JSON imports of the same product line up by handle (no duplicates)", () => {
    const db = store();
    syncShopify(db, "real1", items());
    const csv = "Handle,Title,Type,Variant Price,Variant Inventory Tracker,Variant Inventory Qty,Status\namber-dusk,Amber Dusk — Eau de Parfum,Perfume,2299,shopify,3,active\n";
    const d = syncShopify(db, "real1", parseShopifyFile(csv));
    assert.equal(d.added.length, 0);
    assert.equal(productRows(db).length, 3);
  });
});

// ------------------------------------------------------------------ placeholder policies
test("placeholder policies are never quoted: the assistant hands off until the merchant confirms", async () => {
  const db = store();
  syncShopify(db, "real1", fixture().map((p) => mapShopifyProduct(p)));
  assert.equal(addPlaceholderPolicies(db, "real1").length, 6);
  assert.equal(addPlaceholderPolicies(db, "real1").length, 0); // idempotent

  const r1 = await handleMessage(db, { provider: new MockProvider() }, { storeId: "real1", text: "What is your return policy?" });
  assert.doesNotMatch(r1.reply, /PLACEHOLDER/);
  assert.equal(r1.meta.intent, "escalate");
  const esc = db.prepare("SELECT reason FROM escalations WHERE store_id='real1'").all() as any[];
  assert.deepEqual(esc.map((e) => e.reason), ["policy_unconfirmed"]);
  assert.equal(r1.meta.guardrail, "policy_unconfirmed");

  const pol = db.prepare("SELECT id FROM policies WHERE store_id='real1' AND topic='returns'").get() as any;
  assert.equal(confirmPolicy(db, "real1", pol.id, { text: "[PLACEHOLDER: x] still" }), "still_placeholder");
  assert.equal(confirmPolicy(db, "real1", pol.id, { text: "Returns are accepted within 7 days if the seal is unbroken." }), "ok");
  const r2 = await handleMessage(db, { provider: new MockProvider() }, { storeId: "real1", text: "What is your return policy?" });
  assert.match(r2.reply, /7 days/);
});

// ------------------------------------------------------------------ alias proposals
describe("aliases", () => {
  test("mock provider returns no proposals (and writes nothing)", async () => {
    const db = store();
    syncShopify(db, "real1", fixture().map((p) => mapShopifyProduct(p)));
    const r = await proposeAliases(db, "real1", new MockProvider());
    assert.deepEqual(r.proposals, []);
    assert.match(r.note!, /mock/);
  });

  test("LLM proposals are validated and filtered; only approved aliases are merged; price untouched", async () => {
    const db = store();
    syncShopify(db, "real1", fixture().map((p) => mapShopifyProduct(p)));
    const rows = productRows(db);
    const amber = rows.find((r) => r.external_id === "9001");
    const scripted: LlmProvider = {
      name: "scripted",
      async generate() {
        return "Here you go: " + JSON.stringify({ aliases: [
          { id: amber.id, urdu: ["امبر ڈسک", "amber dusk"], roman: ["amber dask", "امبر", "x", "a|b"] },
          { id: 999999, urdu: ["ignored"], roman: ["ignored"] },
        ] });
      },
    };
    const r = await proposeAliases(db, "real1", scripted, [amber.id]);
    assert.deepEqual(r.proposals, [{ product_id: amber.id, name: amber.name, urdu: ["امبر ڈسک"], roman: ["amber dask", "ab"] }]);

    updateProduct(db, "real1", amber.id, { aliases: "hand made" });
    assert.equal(applyAliases(db, "real1", [{ product_id: amber.id, aliases: ["امبر ڈسک", "HAND MADE"] }]), 1);
    const after = productRows(db).find((r) => r.id === amber.id);
    assert.equal(after.aliases, "hand made|امبر ڈسک");
    assert.equal(after.price, amber.price);
  });

  test("an unusable model answer gives no proposals instead of an error", async () => {
    const db = store();
    syncShopify(db, "real1", fixture().map((p) => mapShopifyProduct(p)));
    const r = await proposeAliases(db, "real1", { name: "bad", generate: async () => "sorry, no JSON" });
    assert.deepEqual(r.proposals, []);
  });
});

// ------------------------------------------------------------------ API
describe("Shopify API", () => {
  let server: Server; let base = ""; let db: Db;
  const H = { "x-merchant-token": "tok", "content-type": "application/json" };
  const call = (p: string, body?: unknown, headers: Record<string, string> = H) =>
    fetch(base + p, { method: body === undefined ? "GET" : "POST", headers, body: body === undefined ? undefined : JSON.stringify(body) })
      .then(async (r) => ({ status: r.status, body: (await r.json().catch(() => null)) as any }));
  const count = () => productRows(db).length;

  before(() => {
    db = store();
    server = createApp(db, new MockProvider(), "tok").listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(() => server.close());

  test("merchant token required", async () => {
    assert.equal((await call("/api/stores/real1/shopify/preview", { file: FIXTURE_TEXT }, { "content-type": "application/json" })).status, 401);
    assert.equal((await call("/api/stores/real1/shopify/sync", { file: FIXTURE_TEXT }, { "content-type": "application/json", "x-merchant-token": "nope" })).status, 401);
    assert.equal((await call("/api/stores/real1/aliases/propose", {}, { "content-type": "application/json" })).status, 401);
  });

  test("SSRF-style URLs are rejected before any request", async () => {
    for (const url of ["http://example.com", "https://127.0.0.1", "https://localhost", "https://10.1.2.3", "https://[::1]", "https://169.254.169.254"]) {
      const r = await call("/api/stores/real1/shopify/preview", { url });
      assert.equal(r.status, 400, url);
    }
  });

  test("preview returns the diff and writes nothing", async () => {
    const r = await call("/api/stores/real1/shopify/preview", { file: FIXTURE_TEXT });
    assert.equal(r.status, 200);
    assert.equal(r.body.diff.dryRun, true);
    assert.equal(r.body.diff.added.length, 3);
    assert.equal(r.body.diff.skipped.length, 2);
    assert.equal(count(), 0);
  });

  test("sync writes, reports status, and is rate-limited to one per store per minute", async () => {
    const r = await call("/api/stores/real1/shopify/sync", { file: FIXTURE_TEXT });
    assert.equal(r.status, 200);
    assert.equal(r.body.diff.added.length, 3);
    assert.ok(r.body.last_synced_at);
    assert.equal(count(), 3);
    const st = await call("/api/stores/real1/shopify/status");
    assert.equal(st.body.shopify_products, 3);
    assert.equal((await call("/api/stores/real1/shopify/sync", { file: FIXTURE_TEXT })).status, 429);
    const prods = await call("/api/stores/real1/products");
    assert.ok(prods.body.every((p: any) => p.source === "shopify"));
  });

  test("raw CSV upload is accepted; bad input is a 400", async () => {
    const csv = "Handle,Title,Type,Variant Price,Status\nnew-one,New One,Perfume,1000,active\n";
    const r = await fetch(`${base}/api/stores/real1/shopify/preview`, { method: "POST", headers: { "x-merchant-token": "tok", "content-type": "text/csv" }, body: csv });
    assert.equal(r.status, 200);
    assert.equal(((await r.json()) as any).diff.added.length, 1);
    assert.equal((await call("/api/stores/real1/shopify/preview", {})).status, 400);
    assert.equal((await call("/api/stores/real1/shopify/preview", { file: "name,price\nx,1" })).status, 400);
  });

  test("policies: placeholders can't be confirmed unchanged; real text confirms them", async () => {
    addPlaceholderPolicies(db, "real1");
    const list = (await call("/api/stores/real1/policies")).body;
    assert.equal(list.filter((p: any) => p.needs_review === 1).length, 6);
    const ret = list.find((p: any) => p.topic === "returns");
    const put = (text: string) => fetch(`${base}/api/stores/real1/policies/${ret.id}`, { method: "PUT", headers: H, body: JSON.stringify({ text }) }).then((r) => r.status);
    assert.equal(await put(ret.text), 400);
    assert.equal(await put("Returns within 7 days, unopened bottles only."), 200);
    assert.equal((await call("/api/stores/real1/stats")).body.policies_to_review, 5);
  });

  test("create store from the website: token required, validated, real origin, placeholder policies, no duplicates", async () => {
    const post = (body: unknown, headers: Record<string, string> = H) => call("/api/stores", body, headers);
    assert.equal((await post({ name: "My Shop", vertical: "perfume" }, { "content-type": "application/json" })).status, 401);
    assert.equal((await post({ name: "x", vertical: "perfume" })).status, 400);
    assert.equal((await post({ name: "My Shop", vertical: "perfume", shopify_url: "http://127.0.0.1" })).status, 400);
    const r = await post({ name: "Khushboo Ghar!", vertical: "Perfume", shopify_url: "Example-Shop.com/" });
    assert.equal(r.status, 201);
    assert.equal(r.body.id, "khushboo-ghar");
    assert.equal(r.body.placeholder_policies.length, 6);
    const s = db.prepare("SELECT data_origin, vertical, source_url FROM stores WHERE id='khushboo-ghar'").get() as any;
    assert.deepEqual({ ...s }, { data_origin: "real", vertical: "perfume", source_url: BASE });
    assert.equal((await post({ name: "Khushboo Ghar", vertical: "perfume" })).status, 409);
    const list = (await call("/api/stores")).body;
    assert.ok(list.some((x: any) => x.id === "khushboo-ghar" && x.data_origin === "real"));
  });

  test("delete store: token + confirmation required; removes all its data; other stores untouched; deletion audited", async () => {
    const del = (sid: string, body: unknown, headers: Record<string, string> = H) =>
      fetch(`${base}/api/stores/${sid}`, { method: "DELETE", headers, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: (await r.json()) as any }));
    upsertStore(db, { id: "keep-me", name: "Keep", vertical: "perfume", data_origin: "synthetic" });
    addProduct(db, "keep-me", { name: "Stays", category: "X", price: 100, in_stock: true });
    upsertStore(db, { id: "gone", name: "Gone Store", vertical: "perfume", data_origin: "real" });
    const pid = addProduct(db, "gone", { name: "Bye", category: "X", price: 100, in_stock: true });
    addPlaceholderPolicies(db, "gone");
    db.prepare("INSERT INTO conversations (id, store_id, created_at) VALUES ('c-gone-1','gone','2026-01-01')").run();
    db.prepare("INSERT INTO messages (conversation_id, role, text, created_at) VALUES ('c-gone-1','customer','hi','2026-01-01')").run();
    db.prepare("INSERT INTO orders (store_id, product_id, quantity, unit_price, customer_name, phone, address, created_at) VALUES ('gone',?,1,100,'Ali','03001234567','Lahore','2026-01-01')").run(pid);

    assert.equal((await del("gone", { confirm: "gone" }, { "content-type": "application/json" })).status, 401);
    assert.equal((await del("gone", {})).status, 400);
    assert.equal((await del("gone", { confirm: "keep-me" })).status, 400);
    const r = await del("gone", { confirm: "gone" });
    assert.equal(r.status, 200);
    assert.deepEqual({ products: r.body.deleted.products, orders: r.body.deleted.orders, messages: r.body.deleted.messages, policies: r.body.deleted.policies }, { products: 1, orders: 1, messages: 1, policies: 6 });
    for (const t of ["products", "policies", "orders", "conversations", "escalations"])
      assert.equal((db.prepare(`SELECT COUNT(*) c FROM ${t} WHERE store_id='gone'`).get() as any).c, 0, t);
    assert.equal((db.prepare("SELECT COUNT(*) c FROM messages WHERE conversation_id='c-gone-1'").get() as any).c, 0);
    assert.equal((await del("gone", { confirm: "gone" })).status, 404);
    assert.equal((db.prepare("SELECT COUNT(*) c FROM products WHERE store_id='keep-me'").get() as any).c, 1);
    assert.equal((db.prepare("SELECT COUNT(*) c FROM audit_log WHERE event='store_deleted' AND store_id IS NULL").get() as any).c, 1);
  });

  test("alias propose with the mock provider returns empty proposals", async () => {
    const r = await call("/api/stores/real1/aliases/propose", {});
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.proposals, []);
  });
});
