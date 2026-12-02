import { test } from "node:test";
import assert from "node:assert/strict";
import { toSpokenUrdu } from "../src/speechText.ts";
import type { LlmProvider } from "../src/llm/types.ts";

const fake = (out: string | Error, name = "fake"): LlmProvider => ({ name, generate: async () => { if (out instanceof Error) throw out; return out; } });

test("converts Roman Urdu to Urdu script when numbers are preserved", async () => {
  const r = await toSpokenUrdu(fake("Golden Amber کی قیمت 9500 روپے ہے"), "Golden Amber ki qeemat Rs 9,500 hai");
  assert.equal(r.converted, true);
  assert.match(r.text, /9500/);
});
test("rejects output that changes a number", async () => {
  const r = await toSpokenUrdu(fake("Royal Oud کی قیمت 9000 روپے ہے"), "Royal Oud ki qeemat Rs 9,500 hai");
  assert.equal(r.converted, false);
});
test("rejects output that is not Urdu script", async () => {
  assert.equal((await toSpokenUrdu(fake("The price is 9500"), "qeemat 9500 hai")).converted, false);
});
test("falls back to the original text when the provider fails", async () => {
  const r = await toSpokenUrdu(fake(new Error("429")), "delivery kitne din mein hogi");
  assert.deepEqual(r, { text: "delivery kitne din mein hogi", converted: false });
});
test("mock provider and Urdu-script input are left alone", async () => {
  assert.equal((await toSpokenUrdu(fake("اردو", "mock"), "kya haal hai")).converted, false);
  assert.equal((await toSpokenUrdu(fake("x"), "ڈیلیوری کتنے کی ہے")).converted, false);
});
