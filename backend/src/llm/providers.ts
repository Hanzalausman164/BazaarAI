import type { LlmProvider, LlmRequest } from "./types.ts";
import { MockProvider } from "./mock.ts";

async function withRetry<T>(fn: () => Promise<T>, tries = 4): Promise<T> {
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try { return await fn(); } catch (e: any) {
      last = e;
      // free tiers return 429 when RPM is exceeded; back off and retry
      const retryable = /429|503|500|ECONNRESET|fetch failed/i.test(String(e?.message ?? e));
      if (!retryable || i === tries - 1) break;
      await new Promise((r) => setTimeout(r, 1500 * 2 ** i));
    }
  }
  throw last;
}

async function postJson(url: string, body: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`${res.status} ${await res.text().catch(() => "")}`.slice(0, 300));
  return res.json() as Promise<any>;
}

/**
 * Gemini models get overloaded (503) or retired for new users (404) fairly often. If the configured model fails
 * that way, retry once on GEMINI_FALLBACK_MODEL (default: gemini-flash-lite-latest) instead of failing.
 */
export async function withGeminiFallback<T>(model: string, run: (model: string) => Promise<T>): Promise<T> {
  const fallback = process.env.GEMINI_FALLBACK_MODEL ?? "gemini-flash-lite-latest";
  try { return await run(model); } catch (e: any) {
    if (fallback === model || !/^(503|404|429)\b/.test(String(e?.message ?? ""))) throw e;
    console.warn(`Gemini model "${model}" unavailable (${String(e.message).slice(0, 3)}), using fallback "${fallback}"`);
    return run(fallback);
  }
}

/** Google Gemini API (has a rate-limited free tier via Google AI Studio). Set GEMINI_API_KEY. */
export class GeminiProvider implements LlmProvider {
  name: string;
  constructor(private key = process.env.GEMINI_API_KEY ?? "", private model = process.env.GEMINI_MODEL ?? "gemini-flash-latest") {
    this.name = `gemini:${model}`;
    if (!key) throw new Error("GEMINI_API_KEY is not set");
  }
  generate(req: LlmRequest) {
    return withGeminiFallback(this.model, (model) => this.call(model, req));
  }
  private call(model: string, req: LlmRequest) {
    return withRetry(async () => {
      const wantsJson = req.meta.mode !== "no_retrieval";
      const j = await postJson(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
          systemInstruction: { parts: [{ text: req.system }] },
          contents: [{ role: "user", parts: [{ text: req.user }] }],
          generationConfig: { temperature: 0.2, ...(wantsJson ? { responseMimeType: "application/json" } : {}) },
        },
        { "x-goog-api-key": this.key },
      );
      return String(j?.candidates?.[0]?.content?.parts?.map((p: any) => p.text ?? "").join("") ?? "");
    });
  }
}

/** OpenAI Chat Completions. Set OPENAI_API_KEY. */
export class OpenAIProvider implements LlmProvider {
  name: string;
  constructor(private key = process.env.OPENAI_API_KEY ?? "", private model = process.env.OPENAI_MODEL ?? "gpt-4o-mini") {
    this.name = `openai:${model}`;
    if (!key) throw new Error("OPENAI_API_KEY is not set");
  }
  generate(req: LlmRequest) {
    return withRetry(async () => {
      const j = await postJson(
        "https://api.openai.com/v1/chat/completions",
        {
          model: this.model, temperature: 0.2,
          messages: [{ role: "system", content: req.system }, { role: "user", content: req.user }],
          ...(req.meta.mode !== "no_retrieval" ? { response_format: { type: "json_object" } } : {}),
        },
        { authorization: `Bearer ${this.key}` },
      );
      return String(j?.choices?.[0]?.message?.content ?? "");
    });
  }
}

/** Anthropic Messages API. Set ANTHROPIC_API_KEY. */
export class AnthropicProvider implements LlmProvider {
  name: string;
  constructor(private key = process.env.ANTHROPIC_API_KEY ?? "", private model = process.env.ANTHROPIC_MODEL ?? "claude-haiku-5-5") {
    this.name = `anthropic:${model}`;
    if (!key) throw new Error("ANTHROPIC_API_KEY is not set");
  }
  generate(req: LlmRequest) {
    return withRetry(async () => {
      const j = await postJson(
        "https://api.anthropic.com/v1/messages",
        { model: this.model, max_tokens: 700, temperature: 0.2, system: req.system, messages: [{ role: "user", content: req.user }] },
        { "x-api-key": this.key, "anthropic-version": "2023-06-01" },
      );
      return String(j?.content?.map((c: any) => c.text ?? "").join("") ?? "");
    });
  }
}

/** Local models through Ollama (free, runs on your machine). Needs `ollama serve` and a pulled model. */
export class OllamaProvider implements LlmProvider {
  name: string;
  constructor(private host = process.env.OLLAMA_HOST ?? "http://localhost:11434", private model = process.env.OLLAMA_MODEL ?? "qwen2.5:7b") {
    this.name = `ollama:${model}`;
  }
  generate(req: LlmRequest) {
    return withRetry(async () => {
      const j = await postJson(`${this.host}/api/chat`, {
        model: this.model, stream: false, options: { temperature: 0.2 },
        ...(req.meta.mode !== "no_retrieval" ? { format: "json" } : {}),
        messages: [{ role: "system", content: req.system }, { role: "user", content: req.user }],
      });
      return String(j?.message?.content ?? "");
    });
  }
}

export function createProvider(name = process.env.LLM_PROVIDER ?? "mock"): LlmProvider {
  switch (name) {
    case "gemini": return new GeminiProvider();
    case "openai": return new OpenAIProvider();
    case "anthropic": return new AnthropicProvider();
    case "ollama": return new OllamaProvider();
    case "mock": return new MockProvider();
    default: throw new Error(`Unknown LLM_PROVIDER "${name}" (use gemini | openai | anthropic | ollama | mock)`);
  }
}
