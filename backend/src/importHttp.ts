/**
 * Shared plumbing for store importers (Shopify, WooCommerce): URL validation with an SSRF guard, a safe JSON GET
 * (timeout, User-Agent, manually followed and re-validated redirects), HTML/entity cleanup, and the mapped-product shape.
 * Importers only call documented, public JSON endpoints; no HTML pages are scraped.
 */
import dns from "node:dns/promises";
import net from "node:net";

export class ImportError extends Error {
  constructor(message: string, readonly status = 400, readonly code: "bad_input" | "not_found" | "not_json" | "network" | "other" = "other") { super(message); }
}

export type ImportSource = "shopify" | "woocommerce";

/** What every importer produces; `syncImported` writes these. */
export type MappedProduct = {
  external_id: string; handle: string | null; product_url: string | null;
  name: string; description: string; category: string; price: number | null; in_stock: boolean; variants: string;
  skip?: string; // reason this product is not imported
};

// ---------------------------------------------------------------- URL validation (SSRF guard)

const BLOCKED_HOST = /(^|\.)(localhost|local|internal|intranet|lan|home|corp|localdomain)$/i;

/** True for loopback, private, link-local, CGNAT, multicast, reserved and other non-public addresses. */
export function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19));
  }
  if (net.isIPv6(ip)) {
    const x = ip.toLowerCase().replace(/^\[|\]$/g, "");
    if (x === "::" || x === "::1") return true;
    // IPv4-mapped addresses, in dotted form or the hex form URL parsing produces (::ffff:7f00:1 == 127.0.0.1)
    const mapped = x.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateIp(mapped[1]);
    const hex = x.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hex) { const hi = parseInt(hex[1], 16), lo = parseInt(hex[2], 16); return isPrivateIp(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`); }
    if (x.startsWith("::ffff:") || x.startsWith("64:ff9b:")) return true; // any other mapped / NAT64 form: refuse
    return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(x);
  }
  return true; // not an IP at all: treat as unsafe
}

/**
 * Accepts "brand.com", "https://brand.com/", "brand.myshopify.com" or a deeper URL and returns "https://host".
 * https only, no credentials, default port only, no localhost / internal names / private IP literals.
 */
export function normalizeStoreUrl(input: string): string {
  let s = (input ?? "").trim();
  if (!s) throw new ImportError("Store URL is required", 400, "bad_input");
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `https://${s}`;
  let u: URL;
  try { u = new URL(s); } catch { throw new ImportError("That doesn't look like a valid store URL", 400, "bad_input"); }
  if (u.protocol !== "https:") throw new ImportError("Only https:// store URLs are allowed", 400, "bad_input");
  if (u.username || u.password) throw new ImportError("Store URL must not contain credentials", 400, "bad_input");
  if (u.port && u.port !== "443") throw new ImportError("Store URL must use the default https port", 400, "bad_input");
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  const bare = host.replace(/^\[|\]$/g, "");
  if (net.isIP(bare)) {
    if (isPrivateIp(bare)) throw new ImportError("Private, local and reserved addresses are not allowed", 400, "bad_input");
  } else if (!host.includes(".") || BLOCKED_HOST.test(host)) {
    throw new ImportError("Local or internal host names are not allowed", 400, "bad_input");
  }
  return `https://${host}`;
}

export type Resolver = (host: string) => Promise<string[]>;
const defaultResolver: Resolver = async (host) => (await dns.lookup(host, { all: true })).map((a) => a.address);

/** Resolve the host and refuse if ANY address is private (blocks DNS names that point inside the network). */
async function assertPublicHost(url: string, resolve: Resolver) {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
  const addrs = net.isIP(host) ? [host] : await resolve(host).catch(() => { throw new ImportError(`Could not resolve ${host}`, 502, "network"); });
  if (!addrs.length || addrs.some(isPrivateIp)) throw new ImportError("The store URL resolves to a private or local address", 400, "bad_input");
}

// ---------------------------------------------------------------- safe JSON GET

export type FetchOptions = { timeoutMs?: number; delayMs?: number; maxPages?: number; resolve?: Resolver };
export type ResolvedFetchOptions = Required<Omit<FetchOptions, "resolve">> & { resolve: Resolver };
export const resolveFetchOptions = (o: FetchOptions = {}): ResolvedFetchOptions =>
  ({ timeoutMs: o.timeoutMs ?? 15000, delayMs: o.delayMs ?? 500, maxPages: o.maxPages ?? 40, resolve: o.resolve ?? defaultResolver });

export const USER_AGENT = "BazaarAI-importer";
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * GET a JSON document with a timeout, our User-Agent, and manually followed redirects (each hop re-validated).
 * `messages` lets each importer explain a missing endpoint / non-JSON answer in its own terms.
 */
export async function getJson(url: string, o: ResolvedFetchOptions, messages: { notFound: (status: number) => string; notJson: string }):
  Promise<{ body: unknown; headers: Headers; finalUrl: string }> {
  let current = url;
  for (let hop = 0; hop < 4; hop++) {
    await assertPublicHost(current, o.resolve);
    let res: Response;
    try {
      res = await fetch(current, { headers: { "user-agent": USER_AGENT, accept: "application/json" }, redirect: "manual", signal: AbortSignal.timeout(o.timeoutMs) });
    } catch (e: any) {
      if (e?.name === "TimeoutError" || e?.name === "AbortError") throw new ImportError(`The store did not answer within ${Math.round(o.timeoutMs / 1000)} s`, 504, "network");
      throw new ImportError(`Could not connect to the store (${e?.cause?.code ?? e?.message ?? "network error"})`, 502, "network");
    }
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      const next = new URL(res.headers.get("location")!, current);
      current = normalizeStoreUrl(next.origin) + next.pathname + next.search; // re-validates scheme/host
      continue;
    }
    if ([401, 403, 404].includes(res.status)) throw new ImportError(messages.notFound(res.status), 422, "not_found");
    if (res.status === 429) throw new ImportError("The store is rate-limiting requests (HTTP 429). Try again in a minute.", 429, "network");
    if (!res.ok) throw new ImportError(`The store returned HTTP ${res.status}`, 502, "network");
    const text = await res.text();
    try { return { body: JSON.parse(text), headers: res.headers, finalUrl: current }; }
    catch { throw new ImportError(messages.notJson, 422, "not_json"); }
  }
  throw new ImportError("Too many redirects", 502, "network");
}

// ---------------------------------------------------------------- text cleanup

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”",
  hellip: "…", copy: "©", reg: "®", trade: "™", bull: "•", middot: "·", deg: "°", times: "×", eacute: "é",
};
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const cp = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}
export function stripHtml(html: string | null | undefined): string {
  if (!html) return "";
  const text = html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|li|h[1-6]|tr)>/gi, " ")
    .replace(/<[^>]+>/g, "");
  return decodeEntities(text).replace(/\s+/g, " ").trim().slice(0, 1500);
}
