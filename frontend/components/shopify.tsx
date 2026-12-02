"use client";
// Shopify import panel (preview -> apply sync), merchant review of AI-suggested Urdu / Roman Urdu aliases,
// and the Policies tab (placeholder policies must be confirmed before the assistant quotes them).
import { useEffect, useState } from "react";
import { api, type AliasProposal, type Platform, type Policy, type ShopifyDiff, type ShopifyStatus } from "@/lib/api";
import { Empty, Icon } from "@/components/ui";
import { Err, SectionTitle, Skeletons, Toast, day, rs, useLoad, type P } from "@/components/dashboard";

export const PLATFORM_LABEL: Record<Platform, string> = { shopify: "Shopify", woocommerce: "WooCommerce" };
type Choice = "auto" | Platform;
const CHOICES: [Choice, string, string][] = [
  ["auto", "Auto-detect", "Try Shopify, then WooCommerce"],
  ["shopify", "Shopify", "Reads /products.json"],
  ["woocommerce", "WooCommerce", "WordPress + WooCommerce: reads the public Store API"],
];

const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

function DiffSection({ title, tone, n, children }: { title: string; tone: string; n: number; children: React.ReactNode }) {
  if (n === 0) return null;
  return (
    <div>
      <div className="mb-1.5 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide muted">{title} <span className={`badge ${tone}`}>{n}</span></div>
      <div className="card scroll-thin max-h-60 overflow-auto"><table className="table"><tbody>{children}</tbody></table></div>
    </div>
  );
}
const StockPill = ({ b }: { b: boolean }) => <span className={`badge ${b ? "badge-ok" : "badge-bad"}`}>{b ? "In stock" : "Out of stock"}</span>;

export function DiffView({ diff }: { diff: ShopifyDiff }) {
  const priceChanged = diff.updated.filter((u) => u.fields.includes("price"));
  const stockChanged = diff.updated.filter((u) => u.fields.includes("stock"));
  const textOnly = diff.updated.filter((u) => !u.fields.includes("price") && !u.fields.includes("stock"));
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2 text-xs">
        <span className="badge badge-ok">{diff.added.length} new</span>
        <span className="badge badge-warn">{priceChanged.length} price changed</span>
        <span className="badge badge-warn">{stockChanged.length} stock changed</span>
        {textOnly.length > 0 && <span className="badge badge-muted">{textOnly.length} text changed</span>}
        <span className="badge badge-muted">{diff.unchanged} unchanged</span>
        <span className="badge badge-bad">{diff.missing_from_source.length} missing from the store</span>
        {diff.skipped.length > 0 && <span className="badge badge-muted">{diff.skipped.length} skipped</span>}
      </div>
      <DiffSection title="New products" tone="badge-ok" n={diff.added.length}>
        {diff.added.map((a, i) => <tr key={i}><td className="font-medium">{a.name}</td><td className="muted">{a.category}</td><td className="tabular-nums">{rs(a.price)}</td><td><StockPill b={a.in_stock} /></td></tr>)}
      </DiffSection>
      <DiffSection title="Price changed" tone="badge-warn" n={priceChanged.length}>
        {priceChanged.map((u) => <tr key={u.id}><td className="font-medium">{u.name}</td><td className="tabular-nums"><span className="muted line-through">{rs(u.old_price)}</span> → <b>{rs(u.new_price)}</b></td></tr>)}
      </DiffSection>
      <DiffSection title="Stock changed" tone="badge-warn" n={stockChanged.length}>
        {stockChanged.map((u) => <tr key={u.id}><td className="font-medium">{u.name}</td><td><StockPill b={u.old_in_stock} /> → <StockPill b={u.new_in_stock} /></td></tr>)}
      </DiffSection>
      <DiffSection title="Text changed" tone="badge-muted" n={textOnly.length}>
        {textOnly.map((u) => <tr key={u.id}><td className="font-medium">{u.name}</td><td className="muted">{u.fields.join(", ")}</td></tr>)}
      </DiffSection>
      <DiffSection title="Missing from the store (kept, marked out of stock)" tone="badge-bad" n={diff.missing_from_source.length}>
        {diff.missing_from_source.map((m) => <tr key={m.id}><td className="font-medium">{m.name}</td><td className="muted">{m.was_in_stock ? "will be marked out of stock" : "already out of stock"}</td></tr>)}
      </DiffSection>
      <DiffSection title="Skipped" tone="badge-muted" n={diff.skipped.length}>
        {diff.skipped.map((s, i) => <tr key={i}><td className="font-medium">{s.name}</td><td className="muted">{s.reason}</td></tr>)}
      </DiffSection>
    </div>
  );
}

export function ShopifyPanel({ sid, token, onSynced }: { sid: string; token: string; onSynced: () => void }) {
  const status = useLoad<ShopifyStatus | null>(`/api/stores/${sid}/import/status`, token, null);
  const [open, setOpen] = useState<boolean | null>(null);
  const [url, setUrl] = useState("");
  const [choice, setChoice] = useState<Choice>("auto");
  const [detected, setDetected] = useState<Platform | null>(null);
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [diff, setDiff] = useState<ShopifyDiff | null>(null);
  const [busy, setBusy] = useState<"" | "preview" | "sync">("");
  const [err, setErr] = useState("");
  const [done, setDone] = useState("");
  const [aliasIds, setAliasIds] = useState<number[] | null>(null);

  useEffect(() => {
    if (status.data?.source_url) setUrl((u) => u || status.data!.source_url!);
    if (status.data?.platform) setChoice((c) => (c === "auto" ? status.data!.platform! : c));
  }, [status.data]);
  const imported = (status.data?.shopify_products ?? 0) + (status.data?.woocommerce_products ?? 0);
  const isOpen = open ?? !!(status.data && (imported > 0 || status.data.source_url));

  async function run(kind: "preview" | "sync") {
    setBusy(kind); setErr(""); setDone("");
    try {
      // a file is auto-detected (Shopify or WooCommerce export); a URL uses the chosen platform
      const body = file ? { file: file.text } : { url, platform: choice };
      const r = await api<{ diff: ShopifyDiff; source: string; platform: Platform }>(`/api/stores/${sid}/import/${kind}`, { token, body });
      setDetected(r.platform);
      if (kind === "preview") { setDiff(r.diff); return; }
      const d = r.diff;
      setDiff(null);
      setDone(`Synced ${PLATFORM_LABEL[r.platform]} from ${r.source}: ${d.added.length} added, ${d.updated.length} updated, ${d.unchanged} unchanged, ${d.missing_from_source.filter((m) => m.was_in_stock).length} marked out of stock.`);
      const newIds = d.added.map((a) => a.id).filter((x): x is number => typeof x === "number");
      if (newIds.length) setAliasIds(newIds); // offer aliases for the newly imported products straight away
      status.reload(); onSynced();
    } catch (e: any) { setErr(e.message); } finally { setBusy(""); }
  }

  return (
    <div className="card overflow-hidden">
      <button type="button" className="flex w-full items-center gap-3 p-4 text-left" onClick={() => setOpen(!isOpen)} aria-expanded={isOpen}>
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-lg" style={{ background: "color-mix(in srgb, #5e8e3e 15%, var(--surface))" }}>🛍️</span>
        <span className="min-w-0 flex-1">
          <span className="block font-semibold">Import products <span className="font-normal muted">· Shopify or WooCommerce</span></span>
          <span className="block truncate text-xs muted">
            {status.data?.last_synced_at
              ? <>Last synced {when(status.data.last_synced_at)}{status.data.platform ? ` from ${PLATFORM_LABEL[status.data.platform]}` : ""}{status.data.source_url ? ` · ${status.data.source_url}` : ""} · {imported} products</>
              : "Bring in products, prices and stock from a Shopify or WooCommerce (WordPress) store"}
          </span>
        </span>
        <span className="muted text-sm" aria-hidden="true">{isOpen ? "▾" : "▸"}</span>
      </button>

      {isOpen && (
        <div className="space-y-4 border-t p-4" style={{ borderColor: "var(--line)" }}>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="muted">Platform</span>
            <div className="seg" role="group" aria-label="Store platform">
              {CHOICES.map(([id, label, hint]) => (
                <button key={id} type="button" aria-pressed={choice === id} title={hint} disabled={!!file}
                  onClick={() => { setChoice(id); setDiff(null); setDetected(null); }}>{label}</button>
              ))}
            </div>
            {detected && <span className="badge badge-brand">Detected: {PLATFORM_LABEL[detected]}</span>}
          </div>
          <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
            <div>
              <label className="label" htmlFor="shop-url">Store URL</label>
              <input id="shop-url" className="input" placeholder="yourbrand.com, yourbrand.myshopify.com or your WordPress shop" value={url} disabled={!!file}
                onChange={(e) => { setUrl(e.target.value); setDiff(null); setDetected(null); }} />
            </div>
            <div className="flex gap-2">
              <button className="btn" disabled={!!busy || (!url.trim() && !file)} onClick={() => run("preview")}><Icon name="eye" size={15} /> {busy === "preview" ? "Checking…" : "Preview"}</button>
              <button className="btn btn-primary" disabled={!!busy || !diff} onClick={() => run("sync")} title={diff ? "Write these changes" : "Preview first"}>
                <Icon name="refresh" size={15} /> {busy === "sync" ? "Syncing…" : "Apply sync"}
              </button>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs muted">
            Store blocks its product feed? Upload an export instead (detected automatically):
            <label className="btn btn-sm cursor-pointer"><Icon name="upload" size={13} /> Shopify or WooCommerce export (JSON / CSV)
              <input type="file" accept=".json,.csv,application/json,text/csv" className="hidden" onChange={async (e) => {
                const f = e.target.files?.[0]; e.target.value = "";
                if (f) { setFile({ name: f.name, text: await f.text() }); setDiff(null); }
              }} />
            </label>
            {file && (
              <span className="badge badge-brand">{file.name}
                <button type="button" onClick={() => { setFile(null); setDiff(null); }} aria-label="Remove file"><Icon name="x" size={11} /></button>
              </span>
            )}
          </div>
          <p className="text-xs muted">
            Reads only public product data (Shopify <code>/products.json</code>, WooCommerce Store API) or your export; no pages are scraped.
            Price = the cheapest variant; a product without a price, or priced in a currency other than PKR, is skipped.
            Products removed from the store are kept and marked out of stock. Aliases you typed are never overwritten.
            A plain WordPress site without WooCommerce has no product catalog to import.
          </p>
          <Err msg={err} />
          {done && <Toast msg={done} />}
          {diff && <DiffView diff={diff} />}
          <div className="border-t pt-3" style={{ borderColor: "var(--line)" }}>
            {aliasIds === null
              ? <button className="btn btn-sm" onClick={() => setAliasIds([])}><Icon name="sparkles" size={13} /> Generate Urdu / Roman Urdu aliases</button>
              : <AliasReview sid={sid} token={token} productIds={aliasIds} onDone={() => { setAliasIds(null); onSynced(); }} />}
          </div>
        </div>
      )}
    </div>
  );
}

/** The LLM proposes aliases; the merchant unticks wrong ones; only ticked aliases are saved. */
export function AliasReview({ sid, token, productIds, onDone }: { sid: string; token: string; productIds: number[]; onDone: () => void }) {
  const [proposals, setProposals] = useState<AliasProposal[] | null>(null);
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const key = (id: number, a: string) => `${id}::${a}`;

  async function generate() {
    setBusy(true); setNote(""); setMsg(""); setProposals(null);
    try {
      const r = await api<{ proposals: AliasProposal[]; note?: string }>(`/api/stores/${sid}/aliases/propose`, { token, body: productIds.length ? { product_ids: productIds } : {} });
      setProposals(r.proposals);
      setNote(r.note ?? (r.proposals.length ? "" : "No suggestions this time."));
      setPicked(Object.fromEntries(r.proposals.flatMap((p) => [...p.urdu, ...p.roman].map((a) => [key(p.product_id, a), true]))));
    } catch (e: any) { setNote(e.message); } finally { setBusy(false); }
  }
  useEffect(() => { generate(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function save() {
    const items = (proposals ?? [])
      .map((p) => ({ product_id: p.product_id, aliases: [...p.urdu, ...p.roman].filter((a) => picked[key(p.product_id, a)]) }))
      .filter((i) => i.aliases.length);
    if (!items.length) { onDone(); return; }
    setBusy(true);
    try {
      const r = await api<{ updated: number }>(`/api/stores/${sid}/aliases/apply`, { token, body: { items } });
      setMsg(`Saved aliases for ${r.updated} product(s).`); setProposals(null);
      setTimeout(onDone, 1200);
    } catch (e: any) { setNote(e.message); } finally { setBusy(false); }
  }

  return (
    <div className="space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="font-semibold">Urdu / Roman Urdu aliases</div>
          <p className="text-xs muted">Suggested by the AI so customers can find products by the names they actually type. Untick anything wrong; only ticked aliases are saved.</p>
        </div>
        <button className="btn btn-sm btn-ghost" onClick={onDone} aria-label="Close"><Icon name="x" size={14} /></button>
      </div>
      {busy && !proposals && <Skeletons n={2} h="h-10" />}
      {note && <p className="text-sm muted">{note}</p>}
      {msg && <Toast msg={msg} />}
      {proposals && proposals.length > 0 && (
        <>
          <div className="scroll-thin max-h-80 space-y-2 overflow-auto">
            {proposals.map((p) => (
              <div key={p.product_id} className="rounded-xl border p-3" style={{ borderColor: "var(--line)" }}>
                <div className="mb-2 text-sm font-medium">{p.name}</div>
                <div className="flex flex-wrap gap-1.5 text-sm">
                  {[...p.urdu, ...p.roman].map((a) => {
                    const on = !!picked[key(p.product_id, a)];
                    return (
                      <label key={a} className="chip inline-flex cursor-pointer items-center gap-1.5 !py-1" dir="auto"
                        style={on ? { background: "var(--brand-soft)", borderColor: "var(--brand)" } : { opacity: 0.55 }}>
                        <input type="checkbox" checked={on} onChange={(e) => setPicked({ ...picked, [key(p.product_id, a)]: e.target.checked })} /> {a}
                      </label>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
          <div className="flex gap-2">
            <button className="btn btn-primary btn-sm" disabled={busy} onClick={save}><Icon name="check" size={13} /> Save approved aliases</button>
            <button className="btn btn-sm" disabled={busy} onClick={generate}><Icon name="refresh" size={13} /> Suggest again</button>
          </div>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- policies
type Draft = { text: string; text_ur: string; text_ro: string };

export function Policies({ sid, token, onChange }: P) {
  const { data, error, loading, reload } = useLoad<Policy[]>(`/api/stores/${sid}/policies`, token, []);
  const [edit, setEdit] = useState<Record<number, Draft>>({});
  const [err, setErr] = useState("");
  const [ok, setOk] = useState("");
  const draft = (p: Policy): Draft => edit[p.id] ?? { text: p.text, text_ur: p.text_ur, text_ro: p.text_ro };
  const setDraft = (p: Policy, k: keyof Draft, v: string) => setEdit({ ...edit, [p.id]: { ...draft(p), [k]: v } });
  const drop = (id: number) => setEdit((e) => { const n = { ...e }; delete n[id]; return n; });

  async function save(p: Policy) {
    setErr(""); setOk("");
    try {
      await api(`/api/stores/${sid}/policies/${p.id}`, { token, method: "PUT", body: draft(p) });
      setOk(`"${p.topic.replace(/_/g, " ")}" confirmed.`);
      drop(p.id); reload(); onChange?.();
    } catch (e: any) { setErr(e.message); }
  }
  const pending = data.filter((p) => p.needs_review);

  return (
    <div className="space-y-4">
      <SectionTitle title="Policies" hint="Delivery, COD, returns and other answers the assistant quotes word for word."
        right={pending.length > 0 ? <span className="badge badge-warn">{pending.length} need your confirmation</span> : undefined} />
      {pending.length > 0 && (
        <div className="card flex gap-3 p-4 text-sm" style={{ background: "var(--warn-soft)", borderColor: "color-mix(in srgb, var(--warn) 30%, var(--line))" }}>
          <Icon name="alert" size={18} style={{ color: "var(--warn)", flexShrink: 0, marginTop: 2 }} />
          <div>Policies marked <b>needs confirmation</b> are placeholders. Until you replace the text and confirm, the assistant won&apos;t answer these questions; it passes them to you instead.</div>
        </div>
      )}
      <Err msg={error || err} />
      {ok && <Toast msg={ok} />}
      {loading ? <Skeletons /> : data.length === 0 ? <Empty icon="shield" title="No policies yet" /> : data.map((p) => {
        const d = draft(p);
        const dirty = !!edit[p.id];
        return (
          <div key={p.id} className="card space-y-3 p-4 text-sm" style={p.needs_review ? { borderLeft: "3px solid var(--warn)" } : undefined}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold capitalize">{/^faq_\d+$/.test(p.topic) ? "Saved FAQ" : p.topic.replace(/_/g, " ")}</span>
              {p.needs_review
                ? <span className="badge badge-warn"><Icon name="clock" size={11} /> needs confirmation</span>
                : <span className="badge badge-ok"><Icon name="check" size={11} /> confirmed {day(p.last_verified)}</span>}
            </div>
            <div><label className="label">English</label><textarea className="input" rows={2} value={d.text} onChange={(e) => setDraft(p, "text", e.target.value)} /></div>
            <div className="grid gap-3 md:grid-cols-2">
              <div><label className="label">اردو (optional)</label><textarea className="input" rows={2} dir="rtl" lang="ur" value={d.text_ur} onChange={(e) => setDraft(p, "text_ur", e.target.value)} /></div>
              <div><label className="label">Roman Urdu (optional)</label><textarea className="input" rows={2} value={d.text_ro} onChange={(e) => setDraft(p, "text_ro", e.target.value)} /></div>
            </div>
            {(p.needs_review || dirty) ? (
              <div className="flex gap-2">
                <button className="btn btn-primary btn-sm" onClick={() => save(p)}><Icon name="check" size={13} /> {p.needs_review ? "Confirm policy" : "Save changes"}</button>
                {dirty && <button className="btn btn-sm btn-ghost" onClick={() => drop(p.id)}>Discard</button>}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
