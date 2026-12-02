# Architecture

```
Customer (web chat)                 Merchant (dashboard)
        |                                   |
        v                                   v
  POST /api/stores/:id/chat        /api/stores/:id/* (token)
        |                                   |
        +-------------- Express API --------+
                           |
                    engine.handleMessage
   +-----------+-----------+------------+----------------+
   | language  | order     | injection  | retrieval      |
   | detect    | state     | filter     | (n-gram        |
   |           | machine   | (pre-LLM)  |  embeddings)   |
   +-----------+-----------+------------+----------------+
                           |
                 LLM provider (JSON in/out)
                           |
        validate -> stale check -> placeholders -> numeric check
                           |
                     SQLite (catalog, orders, escalations, audit log)
```

## Principle: the LLM talks, the server decides

The LLM is never an authority on price, stock, or orders.

| Concern | Who decides |
|---|---|
| Price and stock in a reply | The database. The model writes `{{price:12}}` and the server substitutes the live value |
| Whether an order is created | A deterministic state machine: item, name, phone, address, then an explicit YES. Price and stock are re-read at the moment of confirmation |
| Which products can be recommended | The server re-validates every suggested id: retrieved, in stock, fresh, within budget, requested category |
| Stale data | Items past `stale_after_days` are never quoted; the assistant defers and opens an escalation |
| Prompt injection | Layer 1: pre-LLM pattern filter (answers with the real listed price). Layer 2: numeric check on the final text rejects any number the server did not supply |

## Request flow in `engine.ts`

1. `detectLang` (Urdu script, Roman Urdu markers, else English).
2. If the conversation is mid-order, `handleOrderStage` handles the message. Nothing below runs.
3. `resolveProduct`: longest exact match on a product name/alias, else a fuzzy n-gram match above a threshold with a margin over the runner-up. If the customer names a category (`detectCategory`), candidates are limited to it.
4. `looksLikeInjection` runs before the model.
5. Prompt = rules + candidate catalog (prices visible for budget reasoning) + top policies + last few turns + the untrusted message.
6. Model output is parsed and validated with zod. Invalid JSON means handoff.
7. Grounding: every product id the model references must be among the retrieved candidates, otherwise handoff.
8. Intent handling (order start, stale deferral, recommendation re-validation).
9. `substitute` fills placeholders from live rows; `numeric check` verifies every number in the final text is in the allowed set (live price, policy numbers, product variants, quantity, the customer's budget for recommendations).

## Retrieval

`embed()` normalises text (case, Urdu diacritics, Roman Urdu variants such as `kitnay/kitne/kitna -> kitne`, `hy/hai -> hai`),
then hashes word unigrams and character 2-4 grams into a 768-dimension vector. Cosine similarity ranks products and
policies. Character n-grams make `makhmali anbar` and `makhmali anbr` land close together without an external API.
`Baseline B` (keyword search) in `retrieval.ts` is the comparison used in the evaluation.

To use pgvector: replace `embed()` with a hosted multilingual embedding model, store vectors in a `vector` column, and
replace the in-process cosine loop with `ORDER BY embedding <=> $1 LIMIT k`. See `docs/schema.postgres.sql`.

## Data model

`stores` (`data_origin` real/synthetic, `source_url`, `last_synced_at`), `products` (price, in_stock, `last_verified`, aliases in
Urdu/Roman Urdu, `source` manual/csv/shopify, `external_id`, `handle`, `product_url`), `policies` (English, Urdu, Roman Urdu text, `needs_review`),
`orders` (status pending/confirmed/rejected, price captured at submission), `escalations` (the merchant review queue),
`conversations`/`messages`, `audit_log` (every order, escalation, injection block and catalog change).

## Catalog upkeep (the small-merchant problem)

- Required fields are only name, price, category. Stock is a toggle.
- CSV import (re-importing a name updates it).
- Chat-based updates: "Royal Oud out of stock" is parsed into a proposal the merchant must confirm.
- Any merchant edit re-verifies an item. "Still correct" is one click per item or for all stale items.
- A merchant reply to an escalation can be saved as a reusable FAQ.

## Store import: Shopify and WooCommerce

Modules: `importHttp.ts` (URL validation / SSRF guard, safe JSON fetch, HTML cleanup), `shopify.ts` and `woocommerce.ts`
(fetch + map each platform), `importers.ts` (pick or auto-detect the platform for a URL or an uploaded file),
`importSync.ts` (platform-independent sync and alias proposals). CLI: `npm run import:store` (or `import:shopify` / `import:woocommerce`).

**WooCommerce** (WordPress shop plugin): reads the public Store API `/wp-json/wc/store/v1/products?per_page=100&page=N`
(paged by `X-WP-TotalPages`), falling back to `/?rest_route=…` (sites without pretty permalinks) and the older
`/wp-json/wc/store/products`. Price = `price_range.min_amount` (variable products) or `price`, divided by
`10^currency_minor_unit` and rounded; **only PKR is imported**, other currencies are skipped, never converted. Category = first
category that isn't "Uncategorized", then first tag, then "General". Variants = the variation attribute terms (e.g. sizes).
External ids are `woo:<product id>`, so the admin CSV export (Products → Export; variations grouped under their parent,
sale price preferred, drafts/private skipped) and the Store API line up. If no feed is found, `/wp-json/` is checked to
explain why: **plain WordPress without WooCommerce** (no product catalog exists), WooCommerce with the Store API off, or
not WordPress at all. Auto-detect tries Shopify first, then WooCommerce; network errors are reported, not masked.
Products are matched only against rows from the same platform, so a WooCommerce sync never touches Shopify or manual products.
Older databases whose `products.source` CHECK lacked `woocommerce` are rebuilt on startup with every row and id kept.
Endpoints: `/api/stores/:sid/import/{status,preview,sync}` (`{url, platform}` or `{file}`); `/shopify/*` remain as aliases.

### Shopify details (`backend/src/shopify.ts`)

```
URL ──normalise + SSRF checks──► GET /products.json?limit=250&page=N (paged, 500 ms apart, 15 s timeout)
upload (products.json / admin CSV) ─┐                    │
                                    ▼                    ▼
                         mapShopifyProduct ──► syncShopify(dryRun?) ──► diff {added, updated, unchanged, missing, skipped}
```

- **Endpoints** (merchant token): `POST /api/stores/:sid/shopify/preview` (dry run, writes nothing),
  `POST /api/stores/:sid/shopify/sync` (applies; one sync per store per 60 s), `GET /api/stores/:sid/shopify/status`.
  The body is `{url}`, `{file}` (the export's text), or a raw `text/csv` body. CLI: `npm run import:shopify`.
- **Mapping:** price = the lowest priced variant, rounded; a product with no priced variant is skipped (a price is never
  invented); in stock if any variant is `available`; category = `product_type`, then the first tag, then "General";
  description = `body_html` with tags stripped and entities decoded; "Default Title" variants are dropped.
- **Sync rules:** rows are matched on `(store_id, external_id)` (unique index), falling back to the Shopify handle so a CSV
  and a JSON import of the same store line up. Any imported row gets `last_verified = now`. Products that disappear from the
  source are **not deleted** (orders reference them); they are marked out of stock and listed. Aliases are never touched by a
  sync. Only rows whose content changed are re-embedded. Writes happen in one transaction, with one `shopify_sync` audit entry.
- **SSRF guard:** https only, no credentials, default port, no `localhost`/`.local`/`.internal` names, no private, loopback,
  link-local, CGNAT or IPv4-mapped IPv6 literals. The host's DNS answers are checked before each request, and redirects are
  followed manually so every hop is checked again. Known gap: there is still a small window between the DNS check and the
  connection (DNS rebinding). Production should pin the resolved IP or route through an egress proxy.
- **Aliases:** `POST /aliases/propose` asks the configured LLM for Urdu/Roman Urdu names (JSON, validated with zod, filtered
  to the requested ids and the right script). The mock provider returns no proposals. `POST /aliases/apply` merges only what
  the merchant ticked into the existing aliases. Neither endpoint can change price or stock.
- **Placeholder policies:** `policies.needs_review = 1` rows are sent to the LLM without their text. If the model still uses
  `{{policy:topic}}`, substitution refuses and the engine escalates with reason `policy_unconfirmed`. `PUT /policies/:id`
  confirms a policy, but only after the placeholder text has been replaced.
- The LLM still never sees a write path for prices or stock: those come only from the Shopify source or the merchant.

**Testing status (be precise about this in the report):**

| What | Fixture / mocks only | Against the live store |
|---|---|---|
| Mapping edge cases (no price, all variants unavailable, entities, "Default Title", draft, CSV export) | ✅ `test/shopify.test.ts` | ❌ The live store has none of these cases |
| Paging, 404/401/403, non-JSON, timeout, private-DNS and redirect refusal | ✅ mocked `fetch` | Only the normal path: 2 pages (7 products, then empty) |
| Sync: first import, re-import unchanged, price/stock change, removed product, alias kept | ✅ | First import and an unchanged re-import only, into a **throwaway** database |
| CLI `import:shopify` (dry run + real run) | n/a | ✅ throwaway database |
| Chat on imported data with Gemini (price, recommendation, placeholder-policy handoff) | n/a | ✅ a few manual questions, not a scored evaluation |
| Alias proposals with Gemini | ✅ scripted model | ✅ proposals generated and reviewed by eye, not saved |
| Dashboard Shopify panel / Policies tab | Frontend build only | ❌ not clicked through in a browser |
| **WooCommerce** mapping, CSV export, paging, endpoint fallbacks, plain-WordPress / API-off diagnosis, auto-detect, migration | ✅ `test/woocommerce.test.ts` (synthetic fixture, mocked fetch) | ❌ **not run against any live WooCommerce store** (none with owner consent was available) |
| Auto-detect on a non-store site | ✅ | ✅ `example.com` gives the "no product feed" message |
| CSV / JSON upload path | ✅ | ❌ no real export file was available |

**Known limitation: variant prices.** The spec stores one price per product: the cheapest variant. For a store that sells
30 ml and 50 ml at different prices, that means a question like "SRK 50ml kitne ka hai?" is answered with the 30 ml price.
This was observed in the live check. It needs a per-variant price table (and a matching `{{price:ID:variant}}` placeholder)
before the assistant is used with real customers.

## Security notes

- Customers only receive `reply`, `conversationId` and `lang`; internal metadata never leaves the server.
- Merchant routes need `x-merchant-token`. This is a demo-grade shared secret.
- All inputs are validated with zod and length-limited. SQL uses bound parameters.
- Order phone numbers are validated as Pakistani mobile numbers; only the fields needed for delivery are stored.
