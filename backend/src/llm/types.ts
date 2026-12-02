export type Lang = "en" | "ur" | "ro";

export type Candidate = {
  id: number; name: string; aliases: string; category: string; variants: string; description: string;
  price: number; in_stock: boolean; stale: boolean; score: number;
};

/** Structured copy of the request for the offline mock provider (real providers only use `system` and `user`). */
export type MockMeta = {
  mode: "full" | "keyword" | "no_retrieval";
  query: string; lang: Lang; budget: number | null;
  matched: Candidate | null;           // product resolved from the message or the conversation
  candidates: Candidate[];             // top retrieved products
  policies: { topic: string; score: number }[];
  quantity: number | null;
  requestedCategory: string | null;    // category the customer asked for, if recognised
};

export type LlmRequest = { system: string; user: string; meta: MockMeta };

export interface LlmProvider {
  readonly name: string;
  generate(req: LlmRequest): Promise<string>;
}
