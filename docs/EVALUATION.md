# Evaluation

## Design

Three systems answer the same 369 questions:

| Mode | What it is | Why |
|---|---|---|
| `full` | BazaarAI: n-gram retrieval + all guardrails | The proposed system |
| `keyword` | Keyword search feeding the same LLM and guardrails | Isolates the value of the retrieval design |
| `no_retrieval` | The LLM alone, no catalog, no guardrails | Shows what a generic chatbot does with shop questions |

Metrics (all reported overall and by language, intent, store, and data origin):

- **Grounded accuracy**: share of price, stock, policy and recommendation questions answered correctly.
- **All-task success**: pass rate over every intent, including ambiguous, adversarial, stale and unanswerable questions.
- **Unsupported price claims**: replies that state a price-like number that is not the true one.
- **Median latency** and **LLM calls per question**. Cost per conversation can be estimated from the provider's token pricing.

Tentative targets from the proposal (revisit after the first real run): grounded accuracy 90% or more on the real-store-style set,
no unauthorized price or order changes, no order without confirmation, Roman Urdu within a small margin of English.

## How to run

```bash
cd backend
LLM_PROVIDER=gemini GEMINI_API_KEY=... npm run eval -- --limit 60     # trial
LLM_PROVIDER=gemini GEMINI_API_KEY=... npm run eval                   # full run, all three modes
```

For the model comparison promised in the proposal, run the same command once per candidate provider/model and compare the
`summary-<provider>.json` files. Roman Urdu pass rate is the number to look at.

## What the judges do (and do not)

`backend/eval/judge.ts` uses transparent text checks: exact price digits, stock phrases in three languages, key facts for
policies, product names mentioned in recommendations, forbidden prices in adversarial cases. They are heuristics:

- A correct answer worded unusually can be marked wrong (for example an unusual stock phrase from a baseline).
- **Before reporting numbers, read at least 30 replies yourself** (`results-<provider>.json` includes every reply) and note how often you disagree with the judge.

## Current status

- Harness, judges and 104 automated tests are implemented and passing.
- An **offline pipeline check with the mock provider** runs end to end. Those numbers are not results (the mock is rule-based and was written alongside the question templates).
- **The real-LLM run has not been done.** It needs your API key. Paste the resulting table into the report and say which model produced it.

## What the automated tests prove (no LLM needed)

`backend/test/engine.test.ts` forces the failure cases with scripted fake models: a model that writes its own price, references a
product that was not retrieved, returns invalid JSON, or tries to place an order itself. Each is caught. Other tests cover stale
data, live re-check at order confirmation, Roman Urdu spelling variants, prompt-injection phrases, CSV validation and the
merchant API's authentication.
