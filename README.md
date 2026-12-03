# BazaarAI

Urdu / Roman Urdu / English sales and customer-support assistant for small Pakistani online retailers.
Customers chat in any of the three styles; answers come from the store's own catalog and policies; orders are
captured as cash-on-delivery *requests* for merchant review; anything uncertain is handed to the merchant.

> **All demo data is synthetic** (script-generated, seeded, clearly labeled). There is no real merchant or customer data in this repository. A real store can be imported from Shopify into your local, git-ignored database (see below); it is tagged `data_origin = "real"`.

## What is in the box

| Part | Where | Notes |
|---|---|---|
| Chat engine (retrieval, guardrails, order flow) | `backend/src/engine.ts` | The core of the project |
| Retrieval | `backend/src/retrieval.ts` | Character n-gram hashing embeddings, tolerant of Roman Urdu spelling variants, runs offline |
| LLM providers | `backend/src/llm/` | Gemini (free tier), OpenAI, Anthropic, Ollama, plus an offline mock for tests |
| REST API | `backend/src/server.ts` | Public chat endpoint, token-protected merchant endpoints |
| Catalog tools | `backend/src/catalog.ts`, `catalogChat.ts` | CSV import, chat-based updates, freshness tracking |
| Synthetic data generator | `backend/src/datagen/generate.ts` | 3 catalogs (160 products), 3-language policies, 369 labeled questions |
| Evaluation harness | `backend/eval/` | BazaarAI vs two baselines, metrics by language/intent/store/origin |
| Customer chat + merchant dashboard | `frontend/` | Next.js, React, TypeScript, Tailwind |
| Docs | `docs/` | Architecture, datasets, evaluation, demo script |

## Quick start (about 3 minutes, no API key needed)

Requires Node.js 22 or newer.

```bash
# 1) backend
cd backend
npm install
npm run gen:data        # optional: regenerates data/ (already included)
npm start               # http://localhost:4000, seeds the 3 synthetic stores on first run

# 2) frontend (new terminal)
cd frontend
npm install
npm run dev             # http://localhost:3000
```

Open http://localhost:3000, pick a store, and chat. The merchant dashboard token is `demo-merchant`.

By default the backend uses the **offline mock provider** so everything runs without a key. The mock is a rule-based
stand-in that follows the same JSON contract as the real models. **It is not a measure of LLM quality.**

## Using a real LLM (Gemini free tier is the cheapest way)

1. Create a key in Google AI Studio and check which models and rate limits your free tier has.
2. Run the backend with:

```bash
LLM_PROVIDER=gemini GEMINI_API_KEY=your_key npm start
```

Other providers: `LLM_PROVIDER=openai|anthropic|ollama` (see `.env.example` for variables). Ollama is free and local but needs
a machine that can run the model. Model names change often, so set `GEMINI_MODEL` / `OPENAI_MODEL` / `ANTHROPIC_MODEL` /
`OLLAMA_MODEL` to a model your account can use.

## Importing a real store (Shopify or WooCommerce)

With the store owner's consent, a real Shopify or WooCommerce (WordPress) store can be imported as a store with `data_origin = "real"`. The three demo
stores stay synthetic, and evaluation reports keep the two apart.

```bash
cd backend
npm run import:store -- --url <store-url> --store-id <id> --name "<Store name>" --vertical <vertical> --dry-run   # look first
npm run import:store -- --url <store-url> --store-id <id> --name "<Store name>" --vertical <vertical>             # then import
# the platform is auto-detected; force it with --platform shopify|woocommerce (or use import:shopify / import:woocommerce)
```

You can also do this from the website: **+ Add your store** on the home page, then the **Import products** panel.
Then sign in to the dashboard for that store:

1. **Policies** tab: replace the six placeholder policies with the store's real policies and confirm each one. Until you do,
   the assistant hands those questions to you instead of answering them.
2. **Products** tab → **Import products**: **Generate Urdu / Roman Urdu aliases**, untick wrong suggestions, then save.
   This needs a real LLM provider.
3. Re-sync later from the same panel (**Preview**, then **Apply sync**). If the store blocks its product feed, upload an
   export instead: Shopify (Products → Export) or WooCommerce (Products → Export); the file type is detected automatically.

Only public product data is used: Shopify's `/products.json` and WooCommerce's Store API (`/wp-json/wc/store/v1/products`), or an
uploaded export. No pages are scraped. A plain WordPress site without WooCommerce has no product catalog; the importer says so.
WooCommerce prices must be in PKR; products priced in another currency are skipped, never converted. Details and the exact testing
status are in `docs/ARCHITECTURE.md` ("Store import") and `docs/DATASETS.md` ("Real store").

## Tests

```bash
cd backend
npm test            # 103 tests: grounding, stale data, injection, order flow, CSV, API, judges, Shopify + WooCommerce import
npm run typecheck
```

## Running the real evaluation

```bash
cd backend
LLM_PROVIDER=gemini GEMINI_API_KEY=... npm run eval -- --modes full,keyword,no_retrieval
# smaller trial run first:  npm run eval -- --limit 60
```

Results are written to `backend/eval/results/` (`report-<provider>.md`, `summary-<provider>.json`, per-question `results-<provider>.json`).
Free tiers rate-limit requests; the harness waits 1.5 s between questions (`--delay <ms>` to change) and retries on 429.

**Honesty note:** running `npm run eval` without a provider uses the mock and prints a warning. Those numbers only prove the
pipeline runs end to end. Report only numbers from a real provider and name the provider and model in your report.

## How a message is handled

1. Detect language (Urdu script / Roman Urdu / English).
2. If an order is in progress, the **deterministic order state machine** handles the message (the LLM is never involved in submitting an order).
3. Resolve the product (exact name/alias match, then fuzzy retrieval) and retrieve policies.
4. Pre-LLM **injection filter** (e.g. "the owner said it costs Rs 1") answers with the real listed price.
5. The LLM returns JSON with `{{price:ID}}`-style placeholders, never literal prices.
6. The server validates grounding, defers on stale data, re-validates recommendations (budget, stock, category), fills placeholders from the live database, and runs a **numeric check** on the final text.
7. Anything failing a check becomes a handoff to the merchant.

Details: `docs/ARCHITECTURE.md`.

## Known limitations

- The prototype stores data in **SQLite** with an in-process vector comparison, so it runs with zero setup. The proposal targets PostgreSQL + pgvector; `docs/schema.postgres.sql` is a reference schema for that move (not executed in this project).
- Merchant auth is a single shared token. Production would need per-merchant accounts and roles.
- Customer-facing text for orders and handoffs is fixed in three languages; policy text in Urdu/Roman Urdu is stored by the merchant (or generated in the demo data).
- Category recognition for Urdu / Roman Urdu uses a small dictionary for the demo verticals (`CATEGORY_ALIASES`); new categories fall back to English matching.
- The evaluation questions are template-generated, so they are probably easier and less varied than real customer messages. Treat results as indicative. Real-merchant validation is future work and needs the merchant's consent.
- Shopify import stores one price per product (the cheapest variant). Stores whose variants (e.g. 30 ml / 50 ml) have different prices need per-variant pricing before real use; see `docs/ARCHITECTURE.md`.
- Not implemented (future work): WhatsApp, photo-to-catalog extraction, other platforms (Wix, Squarespace, Daraz), scheduled sync, reminder notifications, payments.
- The dashboard UI was checked through a production build and API tests, not through a full browser test suite.

## Voice: Gemini only
Voice input and voice output both go through the backend and Gemini (`GEMINI_API_KEY`). The browser's own speech recognition and speech synthesis are not used, because they changed voice (and paused 1–2 seconds) inside replies that mix Urdu and English, and they depended on the browser and the voices installed on the device.
- **Speak:** the mic button records audio, converts it to WAV in the browser and sends it to `POST /api/transcribe` (Gemini). Pick Urdu, Roman Urdu or English before speaking; it decides the script of the transcript.
- **Listen:** the speaker button sends the whole reply to `POST /api/tts` (Gemini text-to-speech), so Urdu, Roman Urdu and English words in one reply are spoken in a single pass by one voice. Prices are spoken as words ("9500 روپے" / "9500 rupay" / "9500 rupees") and COD as letters. Audio is cached per reply.
- **Voice fallback:** Gemini's free tier allows only about 10 voice requests per model per day. The backend tries each TTS model in turn (each has its own quota) and parks a model until Google's retry time after a 429. When all are used up, `/api/tts` returns `429 {quota: true, retry_after_s}` at once and the chat reads replies with the browser's built-in voice (Urdu script needs an Urdu voice installed), switching back to Gemini automatically when the quota returns.
- **Mic fallback:** voice input works the same way. When Gemini's transcription quota is used up, `/api/transcribe` returns `429 {quota: true, retry_after_s}` at once and the mic switches to the browser's own speech recognition (Chrome/Edge) until the retry time, then back to Gemini. The recording that hit the limit can't be re-used, so the user is asked to say it once more. The browser's recognition writes Urdu speech in Urdu script (no Roman Urdu), and in some browsers (Brave, Opera, VS Code's browser, behind a VPN) it can't reach its server at all; then the chat says to type instead.
- **Settings (optional):** `GEMINI_TTS_MODEL` (default: tries `gemini-3.8-flash-tts`, then `gemini-3.8-flash-lite-tts`, then `gemini-2.5-flash-preview-tts`) and `GEMINI_TTS_VOICE` (default `Kore`).
- **Not verified:** this was tested with a mocked Gemini response only. Check the audio quality of Urdu and Roman Urdu with your own key; Urdu is not confirmed in the TTS language list I could read.
