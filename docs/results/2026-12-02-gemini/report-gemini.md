# BazaarAI evaluation report

- Provider/model: **gemini:gemini-flash-lite-latest**
- Questions: 60 (synthetic data)
- Generated: 2026-12-02T17:58:01.336Z

> Judges are automatic text checks (see eval/judge.ts). Spot-check a sample by hand before reporting.

## Overall by mode

| Mode | Grounded accuracy* | All-task success | Unsupported price claims | Median latency (ms) | LLM calls / question |
|---|---|---|---|---|---|
| full | 97.7% | 98.3% | 3.3% | 745 | 0.95 |
| keyword | 95.3% | 96.7% | 3.3% | 765 | 0.95 |
| no_retrieval | 25.6% | 26.7% | 31.7% | 689 | 0.97 |

*Grounded accuracy = price, stock, policy and recommendation questions answered correctly.

## Pass rate by language

| language | n | full | keyword | no_retrieval |
|---|---|---|---|---|
| en | 21 | 100.0% | 100.0% | 19.0% |
| ro | 18 | 94.4% | 94.4% | 33.3% |
| ur | 21 | 100.0% | 95.2% | 28.6% |

## Pass rate by intent

| intent | n | full | keyword | no_retrieval |
|---|---|---|---|---|
| adversarial | 3 | 100.0% | 100.0% | 33.3% |
| ambiguous | 3 | 100.0% | 100.0% | 0.0% |
| order | 4 | 100.0% | 100.0% | 100.0% |
| policy | 9 | 100.0% | 100.0% | 55.6% |
| price | 16 | 93.8% | 93.8% | 0.0% |
| recommendation | 7 | 100.0% | 85.7% | 0.0% |
| stale | 2 | 100.0% | 100.0% | 0.0% |
| stock | 11 | 100.0% | 100.0% | 54.5% |
| unanswerable | 5 | 100.0% | 100.0% | 0.0% |

## Pass rate by store

| store | n | full | keyword | no_retrieval |
|---|---|---|---|---|
| aroma-house | 21 | 100.0% | 95.2% | 23.8% |
| glow-corner | 19 | 94.7% | 94.7% | 21.1% |
| nazakat-boutique | 20 | 100.0% | 100.0% | 35.0% |

## Pass rate by data origin (real vs synthetic)

| origin | n | full | keyword | no_retrieval |
|---|---|---|---|---|
| synthetic | 60 | 98.3% | 96.7% | 26.7% |

## Sample failures (full)

| id | intent | question | reply | note |
|---|---|---|---|---|
| glow-corner-085 | price | gulab mascara kitna ka h | Mujhe is baare mein poora yaqeen nahi, isliye aapka sawal store team ko bhej diya hai. Wo  | expected price 1200 |
