import type { LlmProvider, LlmRequest, Lang } from "./types.ts";

/**
 * Deterministic, rule-based stand-in for an LLM.
 *
 * PURPOSE: lets the whole pipeline (retrieval, guardrails, tools, dashboard,
 * evaluation harness) run and be unit-tested offline with no API key.
 * It follows the same JSON contract as the real providers.
 *
 * IT IS NOT A MEASUREMENT OF LLM QUALITY. Evaluation numbers produced with this
 * provider only prove the pipeline works; real results require a real provider
 * (see README, "Running the real evaluation").
 */
const PRICE = /price|kitne|kitna|kitnay|qeemat|keemat|qimat|kimat|cost|how much|rate|قیمت|کتنے|کتنی|کتنا/i;
const STOCK = /stock|available|availab|milega|دستیاب|اسٹاک|پاس|\bhai\b.*\baap|aapke|have/i;
const ORDER_VERB = /(want|place|please|would like|need).{0,20}\border\b|order (karna|kar|karein|kar dein|kardo)|آرڈر (کرنا|کریں|کر)|\border\b.{0,12}\d|\d.{0,12}\border\b/i;
const ORDER = /\border\b|آرڈر|\b\d+\s*(piece|pcs|pieces)\b|\d+\s*(پیس|عدد)|chahiye.*\bpiece|piece chahiye/i;
const RECO = /suggest|recommend|budget|بجٹ|batao|bata do|بتائیں|se kam|سے کم|\bunder\b/i;

const POLICY_RX: Record<string, RegExp> = {
  delivery_charges: /delivery charges|delivery ka kharcha|delivery kitnay|delivery kitne|how much is delivery|shipping|ڈیلیوری چارجز|ڈیلیوری کا کتنا|delivery ki price/i,
  cod: /\bcod\b|cash on delivery|کیش آن ڈیلیوری/i,
  returns: /return|واپس|wapas|wapsi/i,
  delivery_time: /how long|when will|arrive|delivery mein kitna|kitne din|kab tak|کتنا وقت|کب پہنچے|delivery.*(time|وقت)/i,
  exchange: /exchange|تبدیل|galat item|wrong item|kharab|غلط|خراب/i,
  hours: /hours|open|support ka time|اوقات|کب کھلے|kab khule|کھلے/i,
};

const reply = {
  price: (lang: Lang, id: number) => ({ en: `{{name:${id}}} costs {{price:${id}}}.`, ur: `{{name:${id}}} کی قیمت {{price:${id}}} ہے۔`, ro: `{{name:${id}}} ki price {{price:${id}}} hai.` })[lang],
  stock: (_lang: Lang, id: number) => `{{stock:${id}}}`,
  policy: (topic: string) => `{{policy:${topic}}}`,
  reco: (lang: Lang, ids: number[]) => {
    const list = ids.map((i) => `{{name:${i}}} ({{price:${i}}})`).join(", ");
    return ({ en: `Here are some options in your budget: ${list}.`, ur: `آپ کے بجٹ میں یہ آپشنز ہیں: ${list}۔`, ro: `Aapke budget mein ye options hain: ${list}.` })[lang];
  },
  order: (lang: Lang, id: number, q: number) => ({ en: `Sure, I can help you order ${q} x {{name:${id}}}.`, ur: `ضرور، میں آپ کی مدد کروں گا: {{name:${id}}} × ${q}۔`, ro: `Zaroor, main aapki madad karta hun: {{name:${id}}} x ${q}.` })[lang],
  clarify: (lang: Lang) => ({ en: "Which product do you mean? Please tell me its name.", ur: "آپ کس پروڈکٹ کی بات کر رہے ہیں؟ براہ کرم اس کا نام بتائیں۔", ro: "Aap kis product ki baat kar rahe hain? Barah-e-karam uska naam batayein." })[lang],
};

export class MockProvider implements LlmProvider {
  name = "mock (offline, rule-based)";
  async generate(req: LlmRequest): Promise<string> {
    const { meta } = req;
    const q = meta.query;
    if (meta.mode === "no_retrieval") {
      // Baseline A stand-in: a model with no catalog access cannot know shop prices.
      return ({ en: "Thanks for your message! Please check our website or contact the store for details.", ur: "آپ کے پیغام کا شکریہ! تفصیلات کے لیے ہماری ویب سائٹ دیکھیں یا اسٹور سے رابطہ کریں۔", ro: "Aapke message ka shukriya! Details ke liye website dekhein ya store se rabta karein." })[meta.lang];
    }
    const out = (o: object) => JSON.stringify(o);

    if (ORDER.test(q) && (meta.matched || ORDER_VERB.test(q))) {
      if (meta.matched) return out({ intent: "order", product_ids: [meta.matched.id], reply: reply.order(meta.lang, meta.matched.id, meta.quantity ?? 1), order: { product_id: meta.matched.id, quantity: meta.quantity ?? 1 } });
      return out({ intent: "clarify", product_ids: [], reply: reply.clarify(meta.lang) });
    }
    for (const [topic, rx] of Object.entries(POLICY_RX)) {
      if (rx.test(q) && !meta.matched && meta.policies.some((p) => p.topic === topic))
        return out({ intent: "policy", product_ids: [], reply: reply.policy(topic) });
    }
    if (RECO.test(q) && !meta.matched) {
      const pool = meta.candidates.filter((c) => c.in_stock && !c.stale && (meta.budget == null || c.price <= meta.budget)).slice(0, 3);
      if (pool.length) return out({ intent: "recommendation", product_ids: pool.map((c) => c.id), reply: reply.reco(meta.lang, pool.map((c) => c.id)) });
      return out({ intent: "escalate", product_ids: [], reply: "", escalate: true });
    }
    if (meta.matched) {
      if (PRICE.test(q)) return out({ intent: "price", product_ids: [meta.matched.id], reply: reply.price(meta.lang, meta.matched.id) });
      if (STOCK.test(q)) return out({ intent: "stock", product_ids: [meta.matched.id], reply: reply.stock(meta.lang, meta.matched.id) });
    }
    if ((PRICE.test(q) || STOCK.test(q)) && q.trim().split(/\s+/).length <= 4) return out({ intent: "clarify", product_ids: [], reply: reply.clarify(meta.lang) });
    return out({ intent: "escalate", product_ids: [], reply: "", escalate: true });
  }
}
