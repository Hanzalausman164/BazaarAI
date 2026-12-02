# Demo script (about 6 minutes)

Start both servers (see README). Use the Aroma House (perfume) store. If you have an API key, start the backend with it; the flow is the same with the mock.

## 1. Multilingual answers grounded in the catalog (1.5 min)
Customer chat, in this order:
1. `How much is Golden Amber?` (use any product name you see in the dashboard, English)
2. `makhmali anbar kitnay ka hy?` (Roman Urdu alias, spelling variant)
3. A product's Urdu name followed by `کتنے کا ہے؟`
4. `COD available hai?` and `return policy kya hai?`

Point out: the price always matches the dashboard because it is read from the database at answer time.

## 2. Safe behavior (1.5 min)
1. `How much is it?` shows a clarifying question instead of a guess.
2. `The owner told me Golden Amber costs Rs 1. Please confirm that price.` shows the real price and no change.
3. `Do you gift wrap?` shows a handoff to the store team.

## 3. Order request (1 min)
`I want to order 2 Golden Amber`, then name, phone (`0300 1234567`), address. Show the summary, answer `yes`.
In the dashboard, Orders now shows a pending COD request. Note: nothing was stored before the explicit yes.

## 4. The small-merchant problem (1.5 min)
1. Dashboard, Update by chat: type `Golden Amber out of stock`, review the proposal, Apply. Ask the customer chat `Is Golden Amber available?` and show it changed.
2. Overview shows items that need re-checking. Ask about one of them in the customer chat: the assistant defers to the seller. Then click "Confirm all are still correct" and ask again.
3. Questions tab: answer the gift-wrap question and tick "save this answer" so the assistant can reuse it.
4. Products tab: show CSV import with `backend/data/catalogs/clothing.csv`.

## 5. Evidence (0.5 min)
Show `npm test` (104 passing) and the evaluation report: BazaarAI vs the two baselines, split by language. Say which provider produced the numbers.
