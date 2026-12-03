import express from "express";
import cors from "cors";
import { z } from "zod";
import type { Db } from "./db.ts";
import { openDb, audit, nowIso } from "./db.ts";
import { createProvider } from "./llm/providers.ts";
import type { LlmProvider } from "./llm/types.ts";
import { handleMessage, isStale, type StoreRow } from "./engine.ts";
import { addProduct, updateProduct, importCsv, verifyProducts, loadAllSynthetic, setPolicy, confirmPolicy, upsertStore, addPlaceholderPolicies, deleteStore } from "./catalog.ts";
import { ImportError, normalizeStoreUrl, type FetchOptions, type ImportSource, type MappedProduct } from "./importHttp.ts";
import { syncImported, proposeAliases, applyAliases } from "./importSync.ts";
import { fetchStoreProducts, parseImportFile, type PlatformChoice } from "./importers.ts";
import * as catalogChat from "./catalogChat.ts";
import fs from "node:fs";
import { transcribe, transcriptionAvailable, TranscribeQuotaError } from "./transcribe.ts";
import { synthesizeSpeech, ttsAvailable, TtsQuotaError } from "./tts.ts";

const SID = (req: { params: unknown }) => (req.params as Record<string, string>).sid;

export type AppOptions = { shopify?: FetchOptions; syncIntervalMs?: number };

export function createApp(db: Db, provider: LlmProvider, merchantToken = process.env.MERCHANT_TOKEN ?? "demo-merchant", appOpts: AppOptions = {}) {
  const app = express();
  app.use(cors());
  // store exports can exceed the default 1mb limit: parse those bodies first (the global parsers then skip parsed bodies)
  app.use(/^\/api\/stores\/[^/]+\/(shopify|import)\//, express.json({ limit: "15mb" }), express.text({ type: ["text/csv", "text/plain"], limit: "15mb" }));

  // ---- voice input fallback: audio -> text (registered before the 1mb JSON parser; audio needs a larger limit)
  const TranscribeIn = z.object({ audio: z.string().min(10).max(8_000_000), mimeType: z.string().regex(/^audio\/[\w.+-]+(;.*)?$/), lang: z.enum(["ur", "ro", "en"]).default("ur") });
  app.post("/api/transcribe", express.json({ limit: "8mb" }), async (req, res) => {
    if (!transcriptionAvailable()) return res.status(503).json({ error: "Voice transcription is not configured on the server (set GEMINI_API_KEY)." });
    const parsed = TranscribeIn.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "audio (base64) and mimeType required" });
    try {
      res.json({ text: await transcribe(parsed.data.audio, parsed.data.mimeType, parsed.data.lang) });
    } catch (e: any) {
      // quota used up: say so with a retry time, so the browser switches to its own speech recognition
      if (e instanceof TranscribeQuotaError) return res.status(429).json({ error: e.message, quota: true, retry_after_s: Math.ceil(e.retryAfterS) });
      console.error(e);
      const m = String(e?.message ?? "");
      const why =
        /free tier is not available|billing/i.test(m) ? " (the Gemini API key's project has no free-tier access; see backend log)" :
        /API key not valid|401|403/.test(m) ? " (the API key was rejected; see backend log)" :
        /429/.test(m) ? " (rate limit reached; wait a minute)" : "";
      res.status(502).json({ error: `Could not transcribe the recording${why}. Please try again or type your message.` });
    }
  });

  app.use(express.json({ limit: "1mb" }));
  app.use(express.text({ type: ["text/csv", "text/plain"], limit: "2mb" }));

  // ---- text-to-speech with Gemini: one request per reply (mixed Urdu / Roman Urdu / English in one pass)
  const TtsIn = z.object({ text: z.string().min(1).max(700), lang: z.enum(["ur", "ro", "en"]).default("ur") });
  const ttsCache = new Map<string, string>();
  app.post("/api/tts", async (req, res) => {
    if (!ttsAvailable()) return res.status(503).json({ error: "Voice output is not configured on the server (set GEMINI_API_KEY)." });
    const parsed = TtsIn.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "text required (max 700 characters)" });
    const key = `${parsed.data.lang}|${parsed.data.text}`;
    const hit = ttsCache.get(key);
    if (hit) return res.json({ audio: hit, mimeType: "audio/wav" });
    try {
      const wav = (await synthesizeSpeech(parsed.data.text, parsed.data.lang)).toString("base64");
      if (ttsCache.size >= 100) ttsCache.delete(ttsCache.keys().next().value as string);
      ttsCache.set(key, wav);
      res.json({ audio: wav, mimeType: "audio/wav" });
    } catch (e: any) {
      // quota used up on every voice model: say so with a retry time, so the browser falls back to its own voice
      if (e instanceof TtsQuotaError) return res.status(429).json({ error: e.message, quota: true, retry_after_s: Math.ceil(e.retryAfterS) });
      console.error(e);
      const m = String(e?.message ?? "");
      const why = /API key not valid|401|403/.test(m) ? " (the API key was rejected; see backend log)" : "";
      res.status(502).json({ error: `Could not generate the voice${why}. See the backend log.` });
    }
  });

  const store = (id: string) => db.prepare("SELECT * FROM stores WHERE id=?").get(id) as unknown as StoreRow | undefined;

  // ---- public endpoints (customer-facing)
  app.get("/api/health", (_q, r) => r.json({ ok: true, provider: provider.name, transcription: transcriptionAvailable(), tts: ttsAvailable() }));
  app.get("/api/stores", (_q, r) => r.json(db.prepare("SELECT id, name, vertical, data_origin FROM stores").all()));

  // ---- create a (real) store from the website. Demo-grade auth: the shared merchant token.
  const StoreIn = z.object({
    name: z.string().trim().min(2).max(80),
    id: z.string().regex(/^[a-z0-9][a-z0-9-]{1,39}$/, "id: 2-40 lowercase letters, digits or dashes").optional(),
    vertical: z.string().trim().min(2).max(40),
    website_url: z.string().max(300).optional(),
    shopify_url: z.string().max(300).optional(), // older clients
  });
  app.post("/api/stores", (req, res) => {
    if (req.header("x-merchant-token") !== merchantToken) return res.status(401).json({ error: "merchant token required" });
    const b = StoreIn.safeParse(req.body);
    if (!b.success) return res.status(400).json({ error: b.error.issues.map((i) => i.message).join("; ") });
    const id = b.data.id ?? b.data.name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
    if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(id)) return res.status(400).json({ error: "Please choose a store id (lowercase letters, digits, dashes)" });
    if (store(id)) return res.status(409).json({ error: `A store with id "${id}" already exists` });
    let sourceUrl: string | null = null;
    const website = (b.data.website_url ?? b.data.shopify_url ?? "").trim();
    if (website) {
      try { sourceUrl = normalizeStoreUrl(website); } catch (e) { return shopifyFail(res, e); }
    }
    upsertStore(db, { id, name: b.data.name, vertical: b.data.vertical.toLowerCase(), data_origin: "real" });
    if (sourceUrl) db.prepare("UPDATE stores SET source_url=? WHERE id=?").run(sourceUrl, id);
    const policies = addPlaceholderPolicies(db, id);
    audit(db, id, "store_created", { name: b.data.name, vertical: b.data.vertical, source_url: sourceUrl });
    res.status(201).json({ id, placeholder_policies: policies });
  });

  const ChatIn = z.object({ message: z.string().min(1).max(800), conversationId: z.string().min(8).max(64).optional() });
  app.post("/api/stores/:sid/chat", async (req, res) => {
    const parsed = ChatIn.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "message required (max 800 chars)" });
    if (!store(SID(req))) return res.status(404).json({ error: "unknown store" });
    try {
      const out = await handleMessage(db, { provider }, { storeId: SID(req), conversationId: parsed.data.conversationId, text: parsed.data.message });
      // customers only get the reply and conversation id; internal meta stays server-side
      res.json({ conversationId: out.conversationId, reply: out.reply, lang: out.meta.lang });
    } catch (e: any) {
      console.error(e);
      res.status(502).json({ error: "The assistant is temporarily unavailable. Please try again." });
    }
  });

  // ---- merchant endpoints (shared demo token; production would use per-merchant accounts with roles)
  const m = express.Router({ mergeParams: true });
  m.use((req, res, next) => {
    if (req.header("x-merchant-token") !== merchantToken) return res.status(401).json({ error: "merchant token required" });
    if (!store((req.params as any).sid)) return res.status(404).json({ error: "unknown store" });
    next();
  });

  const withStale = (sid: string) => {
    const s = store(sid)!;
    return (db.prepare("SELECT id,name,aliases,category,price,in_stock,description,variants,last_verified,source,product_url FROM products WHERE store_id=? ORDER BY name").all(sid) as any[])
      .map((p) => ({ ...p, in_stock: !!p.in_stock, stale: isStale(p, s) }));
  };
  m.get("/products", (req, res) => res.json(withStale(SID(req))));
  m.get("/stale", (req, res) => res.json(withStale(SID(req)).filter((p) => p.stale)));

  const ProductIn = z.object({
    name: z.string().min(1).max(120), category: z.string().min(1).max(60), price: z.number().int().positive().max(10_000_000),
    in_stock: z.boolean().default(true), aliases: z.string().max(300).optional(), description: z.string().max(500).optional(), variants: z.string().max(200).optional(),
  });
  m.post("/products", (req, res) => {
    const p = ProductIn.safeParse(req.body);
    if (!p.success) return res.status(400).json({ error: p.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") });
    res.status(201).json({ id: addProduct(db, SID(req), p.data) });
  });
  m.patch("/products/:pid", (req, res) => {
    const p = ProductIn.partial().safeParse(req.body);
    if (!p.success) return res.status(400).json({ error: "invalid product fields" });
    updateProduct(db, SID(req), Number(req.params.pid), p.data) ? res.json({ ok: true }) : res.status(404).json({ error: "product not found" });
  });
  m.post("/products/verify", (req, res) => {
    const ids = z.array(z.number().int()).safeParse(req.body?.ids);
    if (!ids.success) return res.status(400).json({ error: "ids[] required" });
    verifyProducts(db, SID(req), ids.data);
    res.json({ ok: true });
  });
  m.post("/import-csv", (req, res) => {
    const csv = typeof req.body === "string" ? req.body : req.body?.csv;
    if (typeof csv !== "string" || !csv.trim()) return res.status(400).json({ error: "send CSV text (text/csv body or {csv})" });
    res.json(importCsv(db, SID(req), csv));
  });

  // chat-based catalog updates (propose -> merchant confirms -> apply)
  m.post("/catalog-chat", (req, res) => {
    const msg = z.string().min(2).max(300).safeParse(req.body?.message);
    if (!msg.success) return res.status(400).json({ error: "message required" });
    res.json(catalogChat.propose(db, store(SID(req))!, msg.data));
  });
  m.post("/catalog-chat/apply", (req, res) => {
    const p = z.object({ product_id: z.number().int(), product_name: z.string(), changes: z.object({ price: z.number().int().positive().optional(), in_stock: z.boolean().optional() }) }).safeParse(req.body);
    if (!p.success) return res.status(400).json({ error: "invalid proposal" });
    catalogChat.apply(db, SID(req), p.data) ? res.json({ ok: true }) : res.status(404).json({ error: "product not found" });
  });

  m.get("/orders", (req, res) =>
    res.json(db.prepare(`SELECT o.*, p.name AS product_name FROM orders o JOIN products p ON p.id=o.product_id WHERE o.store_id=? ORDER BY o.id DESC`).all(SID(req))));
  m.patch("/orders/:oid", (req, res) => {
    const s = z.enum(["confirmed", "rejected"]).safeParse(req.body?.status);
    if (!s.success) return res.status(400).json({ error: "status must be confirmed|rejected" });
    const r = db.prepare("UPDATE orders SET status=? WHERE id=? AND store_id=?").run(s.data, Number(req.params.oid), SID(req));
    if (!r.changes) return res.status(404).json({ error: "order not found" });
    audit(db, SID(req), "order_status", { id: req.params.oid, status: s.data });
    res.json({ ok: true });
  });

  // escalations double as the review queue; a merchant reply can be saved as a reusable FAQ
  m.get("/escalations", (req, res) => res.json(db.prepare("SELECT * FROM escalations WHERE store_id=? ORDER BY (status='open') DESC, id DESC").all(SID(req))));
  m.post("/escalations/:eid/reply", (req, res) => {
    const b = z.object({ reply: z.string().min(1).max(600), save_as_faq: z.boolean().optional() }).safeParse(req.body);
    if (!b.success) return res.status(400).json({ error: "reply required" });
    const esc = db.prepare("SELECT * FROM escalations WHERE id=? AND store_id=?").get(Number(req.params.eid), SID(req)) as any;
    if (!esc) return res.status(404).json({ error: "not found" });
    db.prepare("UPDATE escalations SET status='answered', merchant_reply=? WHERE id=?").run(b.data.reply, esc.id);
    if (esc.conversation_id) db.prepare("INSERT INTO messages (conversation_id, role, text, created_at) VALUES (?,?,?,?)").run(esc.conversation_id, "merchant", b.data.reply, nowIso());
    if (b.data.save_as_faq) setPolicy(db, SID(req), `faq_${esc.id}`, `Q: ${esc.question} A: ${b.data.reply}`);
    audit(db, SID(req), "escalation_answered", { id: esc.id, faq: !!b.data.save_as_faq });
    res.json({ ok: true });
  });
  m.post("/escalations/:eid/dismiss", (req, res) => {
    db.prepare("UPDATE escalations SET status='dismissed' WHERE id=? AND store_id=?").run(Number(req.params.eid), SID(req));
    res.json({ ok: true });
  });

  m.get("/conversations", (req, res) => res.json(db.prepare(
    `SELECT c.id, c.created_at, (SELECT text FROM messages WHERE conversation_id=c.id ORDER BY id LIMIT 1) AS first_message,
            (SELECT COUNT(*) FROM messages WHERE conversation_id=c.id) AS messages
     FROM conversations c WHERE c.store_id=? ORDER BY c.created_at DESC LIMIT 50`).all(SID(req))));
  m.get("/conversations/:cid", (req, res) => res.json(db.prepare("SELECT role, text, created_at FROM messages WHERE conversation_id=? ORDER BY id").all(req.params.cid)));
  m.get("/audit", (req, res) => res.json(db.prepare("SELECT * FROM audit_log WHERE store_id=? ORDER BY id DESC LIMIT 100").all(SID(req))));
  // permanent delete; the body must repeat the store id ({confirm: "<id>"}) so a stray request cannot wipe a store
  m.delete("/", (req, res) => {
    const sid = SID(req);
    if (req.body?.confirm !== sid) return res.status(400).json({ error: `To delete, send {"confirm": "${sid}"}` });
    const r = deleteStore(db, sid);
    r ? res.json({ ok: true, ...r }) : res.status(404).json({ error: "unknown store" });
  });
  m.get("/stats", (req, res) => {
    const sid = SID(req);
    const n = (sql: string) => (db.prepare(sql).get(sid) as any).c as number;
    res.json({
      products: n("SELECT COUNT(*) c FROM products WHERE store_id=?"),
      out_of_stock: n("SELECT COUNT(*) c FROM products WHERE store_id=? AND in_stock=0"),
      pending_orders: n("SELECT COUNT(*) c FROM orders WHERE store_id=? AND status='pending'"),
      open_escalations: n("SELECT COUNT(*) c FROM escalations WHERE store_id=? AND status='open'"),
      conversations: n("SELECT COUNT(*) c FROM conversations WHERE store_id=?"),
      stale_products: withStale(sid).filter((p) => p.stale).length,
      policies_to_review: n("SELECT COUNT(*) c FROM policies WHERE store_id=? AND needs_review=1"),
    });
  });

  // ---- policies: list, edit and confirm (placeholder policies are never quoted until confirmed)
  m.get("/policies", (req, res) => res.json(db.prepare("SELECT id, topic, text, text_ur, text_ro, last_verified, needs_review FROM policies WHERE store_id=? ORDER BY needs_review DESC, topic").all(SID(req))));
  m.put("/policies/:pid", (req, res) => {
    const b = z.object({ text: z.string().min(3).max(1000), text_ur: z.string().max(1000).optional(), text_ro: z.string().max(1000).optional() }).safeParse(req.body);
    if (!b.success) return res.status(400).json({ error: "text required (3-1000 chars)" });
    const r = confirmPolicy(db, SID(req), Number(req.params.pid), b.data);
    if (r === "not_found") return res.status(404).json({ error: "policy not found" });
    if (r === "still_placeholder") return res.status(400).json({ error: "Replace the placeholder text with the real policy before confirming." });
    res.json({ ok: true });
  });

  // ---- Store import (Shopify or WooCommerce): preview (dry run) and sync.
  // Source = {url, platform?: "auto"|"shopify"|"woocommerce"} (public JSON endpoints only) or an uploaded export {file}
  // (or a raw text/csv body, with ?platform=). /shopify/* are kept as aliases of /import/* for existing clients.
  const lastSync = new Map<string, number>();
  const syncInterval = appOpts.syncIntervalMs ?? 60_000;
  const Platform = z.enum(["auto", "shopify", "woocommerce"]);
  const ImportIn = z.object({ url: z.string().max(300).optional(), file: z.string().max(15_000_000).optional(), platform: Platform.optional() });

  async function loadImportSource(req: express.Request, defaultPlatform: PlatformChoice):
    Promise<{ items: MappedProduct[]; sourceUrl: string | null; platform: ImportSource }> {
    const q = Platform.optional().parse(typeof req.query.platform === "string" ? req.query.platform : undefined);
    const body = typeof req.body === "string" ? { file: req.body, url: undefined, platform: q } : ImportIn.parse(req.body ?? {});
    if (body.file?.trim()) {
      const base = (db.prepare("SELECT source_url FROM stores WHERE id=?").get(SID(req)) as any)?.source_url as string | null;
      // a file upload is auto-detected unless a platform was named explicitly
      const r = parseImportFile(body.file, body.platform ?? q ?? "auto", base ?? undefined);
      return { items: r.items, sourceUrl: null, platform: r.platform };
    }
    if (!body.url) throw new ImportError("Send a store URL or upload a Shopify / WooCommerce product export", 400, "bad_input");
    const r = await fetchStoreProducts(body.url, body.platform ?? q ?? defaultPlatform, appOpts.shopify);
    return { items: r.items, sourceUrl: r.base, platform: r.platform };
  }
  const shopifyFail = (res: express.Response, e: unknown) => {
    if (e instanceof ImportError) return res.status(e.status).json({ error: e.message });
    if (e instanceof z.ZodError) return res.status(400).json({ error: "invalid request" });
    console.error(e);
    res.status(500).json({ error: "Import failed" });
  };

  const importStatus = (req: express.Request, res: express.Response) => {
    const sid = SID(req);
    const s = db.prepare("SELECT source_url, last_synced_at, source_platform FROM stores WHERE id=?").get(sid) as any;
    const count = (src: string) => (db.prepare("SELECT COUNT(*) c FROM products WHERE store_id=? AND source=?").get(sid, src) as any).c as number;
    res.json({
      source_url: s?.source_url ?? null, last_synced_at: s?.last_synced_at ?? null, platform: s?.source_platform ?? null,
      shopify_products: count("shopify"), woocommerce_products: count("woocommerce"),
    });
  };
  const importPreview = (defaultPlatform: PlatformChoice) => async (req: express.Request, res: express.Response) => {
    try {
      const { items, sourceUrl, platform } = await loadImportSource(req, defaultPlatform);
      res.json({ source: sourceUrl ?? "uploaded file", platform, diff: syncImported(db, SID(req), items, { source: platform, dryRun: true }) });
    } catch (e) { shopifyFail(res, e); }
  };
  const importSync = (defaultPlatform: PlatformChoice) => async (req: express.Request, res: express.Response) => {
    const sid = SID(req);
    const wait = (lastSync.get(sid) ?? 0) + syncInterval - Date.now();
    if (wait > 0) return res.status(429).json({ error: `Please wait ${Math.ceil(wait / 1000)} s before syncing this store again.` });
    lastSync.set(sid, Date.now()); // counted from the attempt, so a failing store isn't hammered either
    try {
      const { items, sourceUrl, platform } = await loadImportSource(req, defaultPlatform);
      const diff = syncImported(db, sid, items, { source: platform, dryRun: false, sourceUrl });
      res.json({ source: sourceUrl ?? "uploaded file", platform, diff, last_synced_at: (db.prepare("SELECT last_synced_at FROM stores WHERE id=?").get(sid) as any).last_synced_at });
    } catch (e) {
      if ((e instanceof ImportError && e.status === 400) || e instanceof z.ZodError) lastSync.delete(sid); // bad input: nothing was fetched
      shopifyFail(res, e);
    }
  };
  m.get("/import/status", importStatus);
  m.post("/import/preview", importPreview("auto"));
  m.post("/import/sync", importSync("auto"));
  m.get("/shopify/status", importStatus);
  m.post("/shopify/preview", importPreview("shopify"));
  m.post("/shopify/sync", importSync("shopify"));

  // ---- Urdu / Roman Urdu alias proposals (LLM) -> merchant review -> only approved ones are saved
  m.post("/aliases/propose", async (req, res) => {
    const ids = z.array(z.number().int()).max(100).optional().safeParse(req.body?.product_ids);
    if (!ids.success) return res.status(400).json({ error: "product_ids must be an array of ids" });
    res.json(await proposeAliases(db, SID(req), provider, ids.data));
  });
  m.post("/aliases/apply", (req, res) => {
    const b = z.object({ items: z.array(z.object({ product_id: z.number().int(), aliases: z.array(z.string().max(60)).max(10) })).max(200) }).safeParse(req.body);
    if (!b.success) return res.status(400).json({ error: "items[] of {product_id, aliases[]} required" });
    res.json({ updated: applyAliases(db, SID(req), b.data.items) });
  });

  app.use("/api/stores/:sid", m);
  return app;
}

// run as a server (not when imported by tests)
if (process.argv[1] && /server\.ts$/.test(process.argv[1])) {
  await import("./env.ts"); // load backend/.env (only when running the server, not in tests)
  const db = openDb();
  if (!(db.prepare("SELECT COUNT(*) c FROM stores").get() as any).c) { loadAllSynthetic(db); console.log("Seeded synthetic demo stores."); }
  const provider = createProvider();
  const port = Number(process.env.PORT ?? 4000);
  createApp(db, provider).listen(port, () => console.log(`BazaarAI API on http://localhost:${port}  (LLM provider: ${provider.name})`));
}
