import { test, after } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { transcribe, resetTranscribeState, TranscribeQuotaError } from "../src/transcribe.ts";
import { createApp } from "../src/server.ts";
import { openDb } from "../src/db.ts";
import { MockProvider } from "../src/llm/mock.ts";

const realFetch = globalThis.fetch;
after(() => { globalThis.fetch = realFetch; });

/** Mock only Google's API; let other requests (to our own test server) through. */
function mockGemini(handler: () => { status: number; text: string }) {
  let calls = 0;
  globalThis.fetch = (async (url: any, init: any) => {
    if (!String(url).includes("generativelanguage.googleapis.com")) return realFetch(url, init);
    calls++;
    const r = handler();
    return new Response(r.text, { status: r.status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { get calls() { return calls; } };
}
// a 429 body long enough that RetryInfo sits past the first 200 characters, like Google's real answer
const QUOTA_429 = (delay: string) => ({
  status: 429,
  text: JSON.stringify({ error: { code: 429, message: "You exceeded your current quota, please check your plan and billing details. ".repeat(3),
    details: [{ "@type": "type.googleapis.com/google.rpc.QuotaFailure" }, { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: delay }] } }),
});

test("transcribe: quota used up -> TranscribeQuotaError with Google's retry time, then answered without calling Google", async () => {
  process.env.GEMINI_API_KEY = "test-key";
  resetTranscribeState();
  const g = mockGemini(() => QUOTA_429("300s"));
  try {
    await assert.rejects(() => transcribe("AAAA", "audio/wav", "ur"), (e: any) => e instanceof TranscribeQuotaError && e.retryAfterS === 300);
    const before = g.calls;
    await assert.rejects(() => transcribe("AAAA", "audio/wav", "ur"), TranscribeQuotaError);
    assert.equal(g.calls, before); // paused: no new request
  } finally { resetTranscribeState(); }
});

test("transcribe: other errors are passed through unchanged (no pause)", async () => {
  process.env.GEMINI_API_KEY = "test-key";
  resetTranscribeState();
  mockGemini(() => ({ status: 500, text: "internal" }));
  await assert.rejects(() => transcribe("AAAA", "audio/wav", "ur"), (e: any) => !(e instanceof TranscribeQuotaError) && /500/.test(e.message));
  mockGemini(() => ({ status: 200, text: JSON.stringify({ candidates: [{ content: { parts: [{ text: " salam " }] } }] }) }));
  assert.equal(await transcribe("AAAA", "audio/wav", "ur"), "salam");
});

test("/api/transcribe answers 429 {quota, retry_after_s} so the browser can switch to its own recognition", async () => {
  process.env.GEMINI_API_KEY = "test-key";
  resetTranscribeState();
  mockGemini(() => QUOTA_429("120s"));
  const server = createApp(openDb(":memory:"), new MockProvider(), "tok").listen(0);
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const r = await fetch(`${base}/api/transcribe`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ audio: "AAAAAAAAAAAA", mimeType: "audio/wav", lang: "ur" }) });
    const body = (await r.json()) as any;
    assert.equal(r.status, 429);
    assert.equal(body.quota, true);
    assert.equal(body.retry_after_s, 120);
  } finally { server.close(); resetTranscribeState(); }
});
