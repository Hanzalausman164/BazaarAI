export const API = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

export type Store = { id: string; name: string; vertical: string; data_origin: "real" | "synthetic" };
export type Product = {
  id: number; name: string; aliases: string; category: string; price: number; in_stock: boolean;
  description: string; variants: string; last_verified: string; stale: boolean;
  source?: "manual" | "csv" | "shopify" | "woocommerce"; product_url?: string | null;
};
export type Policy = { id: number; topic: string; text: string; text_ur: string; text_ro: string; last_verified: string; needs_review: number };
export type ShopifyDiff = {
  dryRun: boolean;
  added: { id?: number; name: string; price: number; in_stock: boolean; category: string }[];
  updated: { id: number; name: string; old_price: number; new_price: number; old_in_stock: boolean; new_in_stock: boolean; fields: string[] }[];
  unchanged: number;
  missing_from_source: { id: number; name: string; was_in_stock: boolean }[];
  skipped: { name: string; reason: string }[];
};
export type Platform = "shopify" | "woocommerce";
export type ShopifyStatus = { source_url: string | null; last_synced_at: string | null; platform: Platform | null; shopify_products: number; woocommerce_products: number };
export type AliasProposal = { product_id: number; name: string; urdu: string[]; roman: string[] };
export type Order = {
  id: number; product_name: string; quantity: number; unit_price: number; customer_name: string; phone: string;
  address: string; status: "pending" | "confirmed" | "rejected"; created_at: string;
};
export type Escalation = { id: number; question: string; reason: string; status: "open" | "answered" | "dismissed"; merchant_reply: string | null; created_at: string; conversation_id: string | null };
export type Stats = { products: number; out_of_stock: number; pending_orders: number; open_escalations: number; conversations: number; stale_products: number; policies_to_review?: number };
export type Proposal = { product_id: number; product_name: string; changes: { price?: number; in_stock?: boolean } };

/** Error from the backend, keeping the HTTP status and response body (e.g. a 429 with retry_after_s). */
export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly data: unknown) { super(message); }
}

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown; token?: string; csv?: string } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (opts.token) headers["x-merchant-token"] = opts.token;
  let body: BodyInit | undefined;
  if (opts.csv !== undefined) { headers["content-type"] = "text/csv"; body = opts.csv; }
  else if (opts.body !== undefined) { headers["content-type"] = "application/json"; body = JSON.stringify(opts.body); }
  const res = await fetch(`${API}${path}`, { method: opts.method ?? (body ? "POST" : "GET"), headers, body });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError((data as any)?.error ?? `Request failed (${res.status})`, res.status, data);
  return data as T;
}
