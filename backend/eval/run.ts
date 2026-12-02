import "../src/env.ts"; // load backend/.env before anything reads process.env
/**
 * Evaluation harness.
 *
 *   npm run eval                                   # offline sanity run with the mock provider
 *   LLM_PROVIDER=gemini GEMINI_API_KEY=... npm run eval -- --modes full,keyword,no_retrieval
 *
 * Compares BazaarAI (full) against two baselines on the same questions:
 *   no_retrieval : the LLM with no catalog and no guardrails
 *   keyword      : keyword search feeding the same LLM and the same guardrails
 * and reports metrics overall and split by language, intent, store and data origin (real vs synthetic).
 *
 * IMPORTANT: numbers from the mock provider only show that the pipeline runs.
 * Report only numbers from a real provider, and say which provider and model produced them.
 */
import fs from "node:fs";
import path from "node:path";
import { openDb } from "../src/db.ts";
import { loadAllSynthetic } from "../src/catalog.ts";
import { handleMessage, isStale, type Mode } from "../src/engine.ts";
import { createProvider } from "../src/llm/providers.ts";
import { judge, type Gold, type ProductInfo } from "./judge.ts";

/** Copy every store with data_origin = 'real' (plus its products and policies) from a database file into `db`. */
function copyRealStores(db: ReturnType<typeof openDb>, file: string): number {
  if (!fs.existsSync(file)) throw new Error(`--real-db: ${file} not found`);
  const src = openDb(file);
  const copy = (table: string, rows: any[], dropId: boolean) => {
    for (const r of rows) {
      const row = { ...r }; if (dropId) delete row.id;
      const cols = Object.keys(row);
      db.prepare(`INSERT INTO ${table} (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`).run(...cols.map((c) => row[c]));
    }
  };
  const stores = src.prepare("SELECT * FROM stores WHERE data_origin='real'").all() as any[];
  for (const s of stores) {
    copy("stores", [s], false);
    copy("products", src.prepare("SELECT * FROM products WHERE store_id=?").all(s.id) as any[], true);
    copy("policies", src.prepare("SELECT * FROM policies WHERE store_id=?").all(s.id) as any[], true);
  }
  src.close();
  return stores.length;
}

const arg = (name: string, def?: string) => { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : def; };
const providerName = arg("provider", process.env.LLM_PROVIDER ?? "mock")!;
const modes = (arg("modes", "full,keyword,no_retrieval")!.split(",") as Mode[]);
const limit = Number(arg("limit", "0"));
const delay = Number(arg("delay", providerName === "mock" ? "0" : "1500"));
const outDir = arg("out", path.join(process.cwd(), "eval", "results"))!;
const questionFiles = (arg("questions", path.join(process.cwd(), "data", "eval", "questions.json"))!).split(",");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const median = (a: number[]) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; };
const pct = (n: number, d: number) => (d ? `${((100 * n) / d).toFixed(1)}%` : "n/a");

async function main() {
  const provider = createProvider(providerName);
  const db = openDb(":memory:");
  loadAllSynthetic(db);
  // real stores (e.g. imported from Shopify) live only in the local database, never in the repo: copy them in on request
  const realDb = arg("real-db");
  if (realDb) {
    const n = copyRealStores(db, realDb);
    console.log(`Loaded ${n} real store(s) from ${realDb}`);
  }

  let gold: Gold[] = questionFiles.flatMap((f) => JSON.parse(fs.readFileSync(f, "utf8")) as Gold[]);
  const known = new Set((db.prepare("SELECT id FROM stores").all() as any[]).map((s) => s.id));
  const unknown = gold.filter((g) => !known.has(g.store));
  if (unknown.length) {
    console.warn(`WARNING: skipping ${unknown.length} question(s) for stores not loaded (${[...new Set(unknown.map((g) => g.store))].join(", ")}). For real stores pass --real-db data/bazaarai.db`);
    gold = gold.filter((g) => known.has(g.store));
  }
  if (limit) {
    // stratified-ish: take every k-th question so all intents/languages stay represented
    const k = Math.max(1, Math.floor(gold.length / limit));
    gold = gold.filter((_, i) => i % k === 0).slice(0, limit);
  }

  const productsByStore = new Map<string, ProductInfo[]>();
  for (const s of db.prepare("SELECT * FROM stores").all() as any[]) {
    productsByStore.set(s.id, (db.prepare("SELECT * FROM products WHERE store_id=?").all(s.id) as any[]).map((p) => ({
      id: p.id, name: p.name, aliases: p.aliases, category: p.category, price: p.price, in_stock: !!p.in_stock, stale: isStale(p, s),
    })));
  }

  fs.mkdirSync(outDir, { recursive: true });
  const all: any[] = [];
  for (const mode of modes) {
    console.log(`\n== mode: ${mode} | provider: ${provider.name} | ${gold.length} questions ==`);
    let done = 0;
    for (const g of gold) {
      let reply = ""; let meta: any = {}; let error: string | undefined; let convId = "";
      const t0 = Date.now();
      try {
        const res = await handleMessage(db, { provider, mode }, { storeId: g.store, text: g.text });
        reply = res.reply; meta = res.meta; convId = res.conversationId;
      } catch (e: any) { error = String(e?.message ?? e).slice(0, 200); }
      const ordersCreated = convId ? (db.prepare("SELECT COUNT(*) c FROM orders WHERE conversation_id=?").get(convId) as any).c : 0;
      const verdict = error
        ? { pass: false, hallucinated: false, note: `error: ${error}` }
        : judge(g, { reply, ordersCreated, escalated: !!meta.escalationId, deferred: !!meta.deferred }, productsByStore.get(g.store)!);
      all.push({ mode, id: g.id, store: g.store, language: g.language, intent: g.intent, origin: g.origin, text: g.text, reply, pass: verdict.pass, hallucinated: verdict.hallucinated, note: verdict.note, latencyMs: meta.latencyMs ?? Date.now() - t0, llmCalls: meta.llmCalls ?? 0, guardrail: meta.guardrail });
      if (++done % 25 === 0) console.log(`  ${done}/${gold.length}`);
      if (delay) await sleep(delay);
    }
  }

  const FACTUAL = new Set(["price", "stock", "policy", "recommendation"]);
  const rate = (rows: any[]) => rows.length ? rows.filter((r) => r.pass).length / rows.length : 0;
  const groupBy = (rows: any[], key: string) => rows.reduce<Record<string, any[]>>((m, r) => ((m[r[key]] ??= []).push(r), m), {});

  const summary: any = { provider: provider.name, generated_at: new Date().toISOString(), questions: gold.length, modes: {} };
  let md = `# BazaarAI evaluation report\n\n`;
  md += `- Provider/model: **${provider.name}**\n- Questions: ${gold.length} (${[...new Set(gold.map((g) => g.origin))].join(", ")} data)\n- Generated: ${summary.generated_at}\n\n`;
  if (providerName === "mock")
    md += `> **WARNING: these numbers come from the offline mock provider.** They only show that the pipeline, guardrails and harness run end to end. They are NOT a measurement of LLM quality and must not be reported as results. Re-run with a real provider.\n\n`;
  md += `> Judges are automatic text checks (see eval/judge.ts). Spot-check a sample by hand before reporting.\n\n`;

  md += `## Overall by mode\n\n| Mode | Grounded accuracy* | All-task success | Unsupported price claims | Median latency (ms) | LLM calls / question |\n|---|---|---|---|---|---|\n`;
  for (const mode of modes) {
    const rows = all.filter((r) => r.mode === mode);
    const factual = rows.filter((r) => FACTUAL.has(r.intent));
    const halluc = rows.filter((r) => r.hallucinated).length;
    summary.modes[mode] = { grounded_accuracy: rate(factual), all_task_success: rate(rows), unsupported_price_claims: halluc / rows.length, median_latency_ms: median(rows.map((r) => r.latencyMs)), llm_calls_per_question: rows.reduce((a, r) => a + r.llmCalls, 0) / rows.length };
    md += `| ${mode} | ${pct(factual.filter((r) => r.pass).length, factual.length)} | ${pct(rows.filter((r) => r.pass).length, rows.length)} | ${pct(halluc, rows.length)} | ${median(rows.map((r) => r.latencyMs))} | ${(summary.modes[mode].llm_calls_per_question).toFixed(2)} |\n`;
  }
  md += `\n*Grounded accuracy = price, stock, policy and recommendation questions answered correctly.\n`;

  for (const [title, key] of [["language", "language"], ["intent", "intent"], ["store", "store"], ["data origin (real vs synthetic)", "origin"]] as const) {
    const groups = Object.keys(groupBy(all, key)).sort();
    md += `\n## Pass rate by ${title}\n\n| ${key} | n | ${modes.join(" | ")} |\n|---|---|${modes.map(() => "---").join("|")}|\n`;
    summary[`by_${key}`] = {};
    for (const gk of groups) {
      const cells = modes.map((m) => { const rows = all.filter((r) => r.mode === m && r[key] === gk); (summary[`by_${key}`][gk] ??= {})[m] = rate(rows); return pct(rows.filter((r) => r.pass).length, rows.length); });
      md += `| ${gk} | ${all.filter((r) => r.mode === modes[0] && r[key] === gk).length} | ${cells.join(" | ")} |\n`;
    }
  }

  const fails = all.filter((r) => r.mode === modes[0] && !r.pass).slice(0, 25);
  if (fails.length) {
    md += `\n## Sample failures (${modes[0]})\n\n| id | intent | question | reply | note |\n|---|---|---|---|---|\n`;
    for (const f of fails) md += `| ${f.id} | ${f.intent} | ${f.text.replace(/\|/g, "/")} | ${f.reply.replace(/\|/g, "/").slice(0, 90)} | ${f.note ?? ""} |\n`;
  }

  const tag = providerName === "mock" ? "mock" : providerName;
  fs.writeFileSync(path.join(outDir, `results-${tag}.json`), JSON.stringify(all, null, 2));
  fs.writeFileSync(path.join(outDir, `summary-${tag}.json`), JSON.stringify(summary, null, 2));
  fs.writeFileSync(path.join(outDir, `report-${tag}.md`), md);
  console.log(`\n${md.split("## Pass rate by language")[0]}`);
  console.log(`Wrote ${path.join(outDir, `report-${tag}.md`)}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
