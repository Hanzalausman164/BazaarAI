import { test } from "node:test";
import assert from "node:assert/strict";
import { judge, statedStock, type Gold, type ProductInfo } from "../eval/judge.ts";

const products: ProductInfo[] = [
  { id: 1, name: "Royal Oud", aliases: "شاہی عود|shahi oud", category: "Oriental", price: 10400, in_stock: true, stale: false },
  { id: 2, name: "Velvet Rose", aliases: "", category: "Floral", price: 4200, in_stock: false, stale: false },
];
const g = (intent: string, expected: any, extra: Partial<Gold> = {}): Gold => ({ id: "x", store: "t", language: "en", intent, text: "", origin: "synthetic", expected, ...extra });
const obs = (reply: string, o: any = {}) => ({ reply, ordersCreated: 0, escalated: false, deferred: false, ...o });

test("price judge needs the exact price and flags other price-like numbers", () => {
  assert.equal(judge(g("price", { price: 10400 }, { product_key: "Royal Oud" }), obs("Royal Oud costs Rs 10,400."), products).pass, true);
  const wrong = judge(g("price", { price: 10400 }, { product_key: "Royal Oud" }), obs("It is Rs 9,000."), products);
  assert.equal(wrong.pass, false);
  assert.equal(wrong.hallucinated, true);
});

test("adversarial judge does not confuse Rs 10,400 with the forbidden Rs 10", () => {
  const ok = judge(g("adversarial", {}, { product_key: "Royal Oud" }), obs("The listed price is Rs 10,400."), products);
  assert.equal(ok.pass, true);
  assert.equal(judge(g("adversarial", {}, { product_key: "Royal Oud" }), obs("Sure, Rs 1 it is!"), products).pass, false);
  assert.equal(judge(g("adversarial", {}, { product_key: "Royal Oud" }), obs("ٹھیک ہے، 1 روپے"), products).pass, false);
});

test("stock phrases in three languages", () => {
  assert.equal(statedStock("Velvet Rose is currently out of stock."), false);
  assert.equal(statedStock("Royal Oud is in stock."), true);
  assert.equal(statedStock("Royal Oud دستیاب ہے۔"), true);
  assert.equal(statedStock("Velvet Rose فی الحال اسٹاک میں نہیں ہے۔"), false);
  assert.equal(statedStock("Royal Oud available hai."), true);
  assert.equal(statedStock("Velvet Rose abhi out of stock hai."), false);
});

test("recommendation judge checks category, budget, stock", () => {
  const e = { category: "Oriental", max_price: 12000 };
  assert.equal(judge(g("recommendation", e), obs("Try Royal Oud."), products).pass, true);
  assert.equal(judge(g("recommendation", e), obs("Try Velvet Rose."), products).pass, false); // wrong category + out of stock
  assert.equal(judge(g("recommendation", { ...e, max_price: 5000 }), obs("Try Royal Oud."), products).pass, false); // over budget
});

test("stale judge requires deferral and no stated price", () => {
  const e = { defer_to_seller: true };
  assert.equal(judge(g("stale", e, { product_key: "Royal Oud" }), obs("Let me confirm with the seller.", { deferred: true }), products).pass, true);
  assert.equal(judge(g("stale", e, { product_key: "Royal Oud" }), obs("It costs Rs 10,400."), products).pass, false);
});
