import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { openDb } from "../src/db.ts";
import { upsertStore, addProduct, setPolicy } from "../src/catalog.ts";
import { reindexStore } from "../src/retrieval.ts";
import { createApp } from "../src/server.ts";
import { MockProvider } from "../src/llm/mock.ts";

let server: Server; let base = "";
const H = { "x-merchant-token": "tok", "content-type": "application/json" };
const j = (path: string, init?: RequestInit) => fetch(base + path, init).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) as any }));

before(() => {
  const db = openDb(":memory:");
  upsertStore(db, { id: "t", name: "T", vertical: "perfume", data_origin: "synthetic" });
  addProduct(db, "t", { name: "Royal Oud", aliases: "shahi oud", category: "Oriental", price: 9500, in_stock: true });
  setPolicy(db, "t", "returns", "Returns within 7 days.");
  reindexStore(db, "t");
  server = createApp(db, new MockProvider(), "tok").listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

test("chat returns reply and conversation id only (no internal meta)", async () => {
  const r = await j("/api/stores/t/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message: "How much is Royal Oud?" }) });
  assert.equal(r.status, 200);
  assert.match(r.body.reply, /Rs 9,500/);
  assert.deepEqual(Object.keys(r.body).sort(), ["conversationId", "lang", "reply"]);
});

test("chat validates input and unknown store", async () => {
  assert.equal((await j("/api/stores/t/chat", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status, 400);
  assert.equal((await j("/api/stores/nope/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message: "hi there" }) })).status, 404);
});

test("merchant endpoints require the token", async () => {
  assert.equal((await j("/api/stores/t/products")).status, 401);
  assert.equal((await j("/api/stores/t/orders", { headers: { "x-merchant-token": "wrong" } })).status, 401);
  assert.equal((await j("/api/stores/t/products", { headers: H })).status, 200);
});

test("product create/update validates and CSV import works", async () => {
  assert.equal((await j("/api/stores/t/products", { method: "POST", headers: H, body: JSON.stringify({ name: "X", category: "Y", price: -5 }) })).status, 400);
  const c = await j("/api/stores/t/products", { method: "POST", headers: H, body: JSON.stringify({ name: "Amber Night", category: "Oriental", price: 7000 }) });
  assert.equal(c.status, 201);
  assert.equal((await j(`/api/stores/t/products/${c.body.id}`, { method: "PATCH", headers: H, body: JSON.stringify({ price: 7200 }) })).status, 200);
  const imp = await j("/api/stores/t/import-csv", { method: "POST", headers: { "x-merchant-token": "tok", "content-type": "text/csv" }, body: "name,price,category\nCedar Calm,5100,Woody\n" });
  assert.equal(imp.body.imported, 1);
});

test("escalation: customer asks, merchant replies and saves FAQ, FAQ then answers", async () => {
  const q = await j("/api/stores/t/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message: "Do you gift wrap?" }) });
  assert.match(q.body.reply, /store team/);
  const esc = (await j("/api/stores/t/escalations", { headers: H })).body;
  assert.equal(esc.length, 1);
  assert.equal((await j(`/api/stores/t/escalations/${esc[0].id}/reply`, { method: "POST", headers: H, body: JSON.stringify({ reply: "Yes, gift wrap is Rs 150.", save_as_faq: true }) })).status, 200);
  assert.equal((await j("/api/stores/t/escalations", { headers: H })).body[0].status, "answered");
  const stats = (await j("/api/stores/t/stats", { headers: H })).body;
  assert.equal(stats.open_escalations, 0);
});

test("chat-based update via API: propose, then apply", async () => {
  const p = await j("/api/stores/t/catalog-chat", { method: "POST", headers: H, body: JSON.stringify({ message: "Royal Oud out of stock" }) });
  assert.equal(p.body.proposal.changes.in_stock, false);
  assert.equal((await j("/api/stores/t/catalog-chat/apply", { method: "POST", headers: H, body: JSON.stringify(p.body.proposal) })).status, 200);
  const r = await j("/api/stores/t/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message: "Is Royal Oud available?" }) });
  assert.match(r.body.reply, /out of stock/);
});
