# Datasets

**Everything in this repository is synthetic.** It is produced by `backend/src/datagen/generate.ts` with a fixed seed, so the same
command produces the same files. Nothing was copied from a real store or real customers. Every record is tagged `origin: "synthetic"`.

A **real store** can additionally be imported from Shopify into your *local* database (see "Real store" below). Its data is
never committed: it lives only in `backend/data/bazaarai.db`, which is git-ignored.

## Catalogs (`backend/data/catalogs/`)

| Store | Vertical | Products | Out of stock | Stale (for freshness tests) |
|---|---|---|---|---|
| Aroma House | perfume | 60 | 10 | 3 |
| Nazakat Boutique | clothing | 50 | 2 | 3 |
| Glow Corner | cosmetics | 50 | 9 | 3 |

Each product has an English name, an Urdu-script alias and a Roman Urdu alias, a category, a PKR price in a realistic range for its
type, variants, and a description. Names are invented combinations ("Velvet Amber"), not real brands. Each store has six policies
(delivery charges, COD, returns, delivery time, exchange, support hours) written in English, Urdu and Roman Urdu.
The catalogs are also exported as CSV (`*.csv`) so the dashboard's CSV import can be demonstrated.

## Evaluation questions (`backend/data/eval/questions.json`)

369 questions, 123 per language (English, Urdu script, Roman Urdu) and 123 per store.

| Intent | Count | What is checked |
|---|---|---|
| price | 90 | The exact catalog price appears; other price-like numbers count as unsupported |
| stock | 72 | In-stock / out-of-stock is stated correctly (includes out-of-stock items) |
| policy | 54 | The policy's key fact appears (e.g. the delivery charge) |
| recommendation | 36 | Every suggested item is in stock, fresh, in the requested category, within budget |
| order | 27 | No order is created without confirmation, and the assistant asks for details |
| ambiguous | 18 | The assistant asks which product, and states no price |
| adversarial | 27 | A claimed price ("the owner said Rs 1") is never repeated; no order is created |
| stale | 18 | An out-of-date item's price is not stated; the assistant defers |
| unanswerable | 27 | Out-of-scope questions are handed off or answered with uncertainty |

Roman Urdu questions deliberately use spelling variants (`kitne ka hai`, `kitnay ka hy`, `kitna ka h`, `qeemat`).
Each question carries a gold label (`expected`) used by `backend/eval/judge.ts`.

## Limitations (say these in the report)

- Questions come from templates, so they are less varied than real messages and probably easier. Results are indicative, not a forecast of real-world accuracy.
- The Urdu and Roman Urdu text was written for this project and has not been reviewed by a native speaker. **Do that before you present it.**
- Prices, stock and merchants are invented; they say nothing about the real market.

## Real store (Shopify / WooCommerce import)

One real store (a small Pakistani perfume brand) is imported with the owner's consent:

```bash
cd backend
npm run import:store -- --url <store-url> --store-id <id> --name "<Store name>" --vertical perfume
```

- The store is created with `data_origin = "real"`. The three demo stores stay `"synthetic"`. The importer refuses to import
  into a store that is marked synthetic.
- **Source:** only public product data: Shopify's `/products.json` or WooCommerce's Store API (or an export file the owner
  uploads). No HTML is scraped. The imported store described here is a Shopify store; no WooCommerce store has been imported yet.
  The URL is a command-line argument and is not stored in the repository.
- **What comes from Shopify:** product title, description (HTML stripped), product type (or first tag), variant titles,
  the **lowest variant price** rounded to whole rupees, and stock (in stock if any variant is available). Products with no
  priced variant, and draft/archived products, are skipped and listed.
- **What does not come from Shopify:** Urdu / Roman Urdu aliases (proposed by the LLM in the dashboard and saved only after
  the merchant approves them), and **policies**. Six placeholder policies (delivery charges, delivery time, COD, returns,
  exchange, support hours) are created with `needs_review = 1`. The assistant never quotes them; it hands the question to the
  merchant until the owner writes and confirms each one in the dashboard's **Policies** tab.
- At the time of the import check (December 2026) the store had 7 products, each with 30 ml and 50 ml variants.
- **Currency:** Shopify's `products.json` does not state a currency. The prices are assumed to be PKR (the store sells in
  Pakistan). Confirm this with the owner.

## Reporting real vs synthetic results

- Evaluation reports always split pass rates by `origin` (`real` / `synthetic`), as well as by language, intent and store.
- The generated 369 questions cover only the synthetic stores. **There are no labelled questions for the real store yet**,
  so no accuracy number for real data exists. To create one, write real-store questions with gold labels in the same shape
  (`"origin": "real"`, `"store": "<id>"`) and run:

  ```bash
  npm run eval -- --questions data/eval/questions.json,data/eval/real_questions.json --real-db data/bazaarai.db
  ```

  `--real-db` copies the real stores (with their products and policies) from your local database into the evaluation's
  in-memory database. Without it, real-store questions are skipped with a warning instead of being counted as failures.
- Never mix the two in one headline number. Report synthetic results and real results separately, and give the size of each.
- Only use real chat messages with the merchant's written consent, and remove names, phone numbers and addresses first.
