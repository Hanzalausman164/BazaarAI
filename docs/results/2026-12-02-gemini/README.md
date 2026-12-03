# Evaluation run: 2 December 2026, Gemini

- **Provider / model:** Google Gemini, `gemini-flash-lite-latest` (free tier)
- **Command:** `npm run eval -- --limit 60` (run from `backend/`)
- **Questions:** 60 of the 369 synthetic questions (every k-th question, so all languages and intents are represented)
- **Methods compared:** `full` (BazaarAI), `keyword` (keyword search + same guardrails), `no_retrieval` (LLM without the catalog)
- **Data:** synthetic demo stores only; no real-store questions were included

| Method | Grounded accuracy | Task success | Unsupported price claims |
|---|---|---|---|
| BazaarAI (full) | 97.7% | 98.3% | 3.3% |
| Keyword baseline | 95.3% | 96.7% | 3.3% |
| No retrieval | 25.6% | 26.7% | see `summary-gemini.json` |

Files: `report-gemini.md` (readable report), `summary-gemini.json` (all metrics), `results-gemini.json` (every question and reply).

Copied from `backend/eval/results/`, which is git-ignored and overwritten by each run.
Caveat for the report: the questions are template-generated, so they are probably easier than real customer messages.
