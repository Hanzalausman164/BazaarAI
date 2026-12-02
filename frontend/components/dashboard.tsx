"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api, type Escalation, type Order, type Product, type Proposal, type Stats } from "@/lib/api";
import { Empty, Icon, type IconName } from "@/components/ui";
import { ShopifyPanel } from "@/components/shopify";

export const rs = (n: number) => `Rs ${n.toLocaleString("en-US")}`;
export const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
export type P = { sid: string; token: string; onChange?: () => void };

export function useLoad<T>(path: string, token: string, initial: T) {
  const [data, setData] = useState<T>(initial);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const reload = useCallback(
    () => api<T>(path, { token }).then((d) => { setData(d); setError(""); }).catch((e) => setError(e.message)).finally(() => setLoading(false)),
    [path, token],
  );
  useEffect(() => { reload(); }, [reload]);
  return { data, error, loading, reload };
}

export const Err = ({ msg }: { msg: string }) =>
  msg ? <p className="flex items-center gap-1.5 text-sm" style={{ color: "var(--bad)" }} role="alert"><Icon name="alert" size={14} /> {msg}</p> : null;

export const Toast = ({ msg, ok = true }: { msg: string; ok?: boolean }) =>
  msg ? <p className={`badge ${ok ? "badge-ok" : "badge-bad"} !text-sm !px-3 !py-1.5`} role="status"><Icon name={ok ? "check" : "alert"} size={14} /> {msg}</p> : null;

export const SectionTitle = ({ title, hint, right }: { title: string; hint?: string; right?: React.ReactNode }) => (
  <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
    <div>
      <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
      {hint && <p className="text-sm muted">{hint}</p>}
    </div>
    {right}
  </div>
);

export const Skeletons = ({ n = 3, h = "h-20" }: { n?: number; h?: string }) => (
  <div className="space-y-3">{Array.from({ length: n }, (_, i) => <div key={i} className={`skeleton ${h}`} />)}</div>
);

// ---------------------------------------------------------------- overview
export function Overview({ sid, token, onGo, onChange }: P & { onGo: (t: string) => void }) {
  const stats = useLoad<Stats | null>(`/api/stores/${sid}/stats`, token, null);
  const stale = useLoad<Product[]>(`/api/stores/${sid}/stale`, token, []);
  const [busy, setBusy] = useState(false);

  async function confirmAll() {
    setBusy(true);
    try { await api(`/api/stores/${sid}/products/verify`, { token, body: { ids: stale.data.map((p) => p.id) } }); stats.reload(); stale.reload(); onChange?.(); } finally { setBusy(false); }
  }

  const s = stats.data;
  const cards: { label: string; v?: number; icon: IconName; go?: string; tone?: "warn" | "bad" | "brand" }[] = [
    { label: "Products", v: s?.products, icon: "box", go: "products", tone: "brand" },
    { label: "Out of stock", v: s?.out_of_stock, icon: "x", go: "products", tone: s?.out_of_stock ? "bad" : undefined },
    { label: "Need re-checking", v: s?.stale_products, icon: "clock", go: "products", tone: s?.stale_products ? "warn" : undefined },
    { label: "Pending orders", v: s?.pending_orders, icon: "cart", go: "orders", tone: s?.pending_orders ? "bad" : undefined },
    { label: "Open questions", v: s?.open_escalations, icon: "help", go: "questions", tone: s?.open_escalations ? "bad" : undefined },
    { label: "Conversations", v: s?.conversations, icon: "chats", go: "chats", tone: "brand" },
  ];
  const toneColor = (t?: string) => (t === "bad" ? "var(--bad)" : t === "warn" ? "var(--warn)" : t === "brand" ? "var(--brand)" : "var(--muted)");
  const toneBg = (t?: string) => (t === "bad" ? "var(--bad-soft)" : t === "warn" ? "var(--warn-soft)" : t === "brand" ? "var(--brand-soft)" : "var(--surface-2)");

  return (
    <div className="space-y-6">
      <SectionTitle title="Overview" hint="What needs your attention today." />
      <Err msg={stats.error} />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {cards.map((c) => (
          <button key={c.label} className="card card-hover p-4 text-left" onClick={() => c.go && onGo(c.go)}>
            <span className="flex h-8 w-8 items-center justify-center rounded-lg" style={{ background: toneBg(c.tone), color: toneColor(c.tone) }}><Icon name={c.icon} size={16} /></span>
            <div className="mt-3 text-2xl font-bold tabular-nums">{c.v ?? <span className="skeleton inline-block h-7 w-10 align-middle" />}</div>
            <div className="text-xs muted">{c.label}</div>
          </button>
        ))}
      </div>

      <div className="card overflow-hidden">
        <div className="flex flex-wrap items-start justify-between gap-3 p-5">
          <div className="flex gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg" style={{ background: stale.data.length ? "var(--warn-soft)" : "var(--ok-soft)", color: stale.data.length ? "var(--warn)" : "var(--ok)" }}>
              <Icon name={stale.data.length ? "clock" : "check"} size={18} />
            </span>
            <div>
              <h3 className="font-semibold">Freshness check</h3>
              <p className="max-w-xl text-sm muted">
                Items not verified recently are never quoted to customers; the assistant says it will confirm with you instead.
                If nothing has changed, one click confirms them.
              </p>
            </div>
          </div>
          {stale.data.length > 0 && (
            <button className="btn btn-primary" disabled={busy} onClick={confirmAll}><Icon name="check" size={15} /> Confirm all {stale.data.length} still correct</button>
          )}
        </div>
        {stale.loading ? <div className="p-5 pt-0"><Skeletons n={2} h="h-8" /></div> : stale.data.length === 0 ? (
          <div className="border-t px-5 py-3 text-sm" style={{ borderColor: "var(--line)", color: "var(--ok)" }}>All items are fresh. Nice work.</div>
        ) : (
          <ul className="border-t text-sm" style={{ borderColor: "var(--line)" }}>
            {stale.data.map((p) => (
              <li key={p.id} className="flex flex-wrap justify-between gap-2 border-b px-5 py-2.5 last:border-b-0" style={{ borderColor: "var(--line)" }}>
                <span className="font-medium">{p.name}</span>
                <span className="muted">{rs(p.price)} · last verified {day(p.last_verified)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- products
export function Products({ sid, token, onChange }: P) {
  const { data, error, loading, reload } = useLoad<Product[]>(`/api/stores/${sid}/products`, token, []);
  const [q, setQ] = useState("");
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const [form, setForm] = useState({ name: "", category: "", price: "" });
  const [adding, setAdding] = useState(false);
  const rows = useMemo(() => data.filter((p) => `${p.name} ${p.category} ${p.aliases}`.toLowerCase().includes(q.toLowerCase())), [data, q]);

  const refresh = () => { reload(); onChange?.(); };
  const patch = async (id: number, body: object) => {
    try { await api(`/api/stores/${sid}/products/${id}`, { token, method: "PATCH", body }); setMsg({ text: "Saved.", ok: true }); refresh(); } catch (e: any) { setMsg({ text: e.message, ok: false }); }
  };
  async function add(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api(`/api/stores/${sid}/products`, { token, body: { name: form.name.trim(), category: form.category.trim(), price: Math.round(Number(form.price)), in_stock: true } });
      setForm({ name: "", category: "", price: "" }); setMsg({ text: "Product added.", ok: true }); setAdding(false); refresh();
    } catch (e: any) { setMsg({ text: e.message, ok: false }); }
  }
  async function importCsv(file: File) {
    try {
      const r = await api<{ imported: number; errors: string[] }>(`/api/stores/${sid}/import-csv`, { token, csv: await file.text() });
      setMsg({ text: `Imported ${r.imported} product(s).${r.errors.length ? ` Skipped: ${r.errors.slice(0, 3).join("; ")}` : ""}`, ok: !r.errors.length }); refresh();
    } catch (e: any) { setMsg({ text: e.message, ok: false }); }
  }

  return (
    <div className="space-y-4">
      <SectionTitle
        title="Products"
        hint={`${data.length} items · edit a price and click away to save`}
        right={
          <div className="flex gap-2">
            <label className="btn cursor-pointer" title="CSV columns: name, price, category; optional in_stock, aliases, description, variants">
              <Icon name="upload" size={15} /> Import CSV
              <input type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) importCsv(f); e.target.value = ""; }} />
            </label>
            <button className="btn btn-primary" onClick={() => setAdding((a) => !a)}>{adding ? <><Icon name="x" size={15} /> Close</> : <>+ Add product</>}</button>
          </div>
        }
      />

      {adding && (
        <form className="card fade-up grid gap-3 p-4 sm:grid-cols-[1fr_1fr_8rem_auto] sm:items-end" onSubmit={add}>
          <div><label className="label">Name</label><input className="input" required autoFocus value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
          <div><label className="label">Category</label><input className="input" required value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} /></div>
          <div><label className="label">Price (Rs)</label><input className="input" required type="number" min={1} value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} /></div>
          <button className="btn btn-primary">Add</button>
          <p className="text-xs muted sm:col-span-4">CSV import needs columns <code>name, price, category</code>; optional <code>in_stock, aliases, description, variants</code>. Re-importing a name updates it.</p>
        </form>
      )}

      <ShopifyPanel sid={sid} token={token} onSynced={refresh} />

      <Err msg={error} />
      {msg && <Toast msg={msg.text} ok={msg.ok} />}

      <div className="relative">
        <Icon name="search" size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2" style={{ color: "var(--muted)" }} />
        <input className="input !pl-9" placeholder="Search by name, category or alias…" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>

      {loading ? <Skeletons n={5} h="h-12" /> : rows.length === 0 ? (
        <Empty icon="box" title={q ? "No matching products" : "No products yet"} hint={q ? "Try a different search." : "Add one above or import a CSV."} />
      ) : (
        <div className="card scroll-thin overflow-x-auto">
          <table className="table">
            <thead><tr><th>Product</th><th>Category</th><th>Price (Rs)</th><th>Stock</th><th>Last verified</th><th></th></tr></thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.id}>
                  <td className="min-w-[12rem]">
                    <div className="flex items-center gap-1.5 font-medium">
                      {p.name}
                      {(p.source === "shopify" || p.source === "woocommerce") && (() => {
                        const label = p.source === "shopify" ? "Shopify" : "WooCommerce";
                        return p.product_url
                          ? <a href={p.product_url} target="_blank" rel="noreferrer" className="badge badge-brand !text-[0.65rem]" title={`Imported from ${label}; open on the store`}>{label} ↗</a>
                          : <span className="badge badge-brand !text-[0.65rem]">{label}</span>;
                      })()}
                    </div>
                    {p.aliases && <div className="text-xs muted" dir="auto">{p.aliases.split("|").join(" · ")}</div>}
                  </td>
                  <td><span className="badge badge-muted capitalize">{p.category}</span></td>
                  <td>
                    <input className="input !w-28 tabular-nums" type="number" defaultValue={p.price} key={`${p.id}-${p.price}`}
                      onBlur={(e) => { const v = Math.round(Number(e.target.value)); if (v > 0 && v !== p.price) patch(p.id, { price: v }); }}
                      onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                      aria-label={`Price of ${p.name}`} />
                  </td>
                  <td>
                    <button className={`badge cursor-pointer ${p.in_stock ? "badge-ok" : "badge-bad"}`} onClick={() => patch(p.id, { in_stock: !p.in_stock })} title="Click to toggle">
                      <span className="h-1.5 w-1.5 rounded-full" style={{ background: "currentColor" }} /> {p.in_stock ? "In stock" : "Out of stock"}
                    </button>
                  </td>
                  <td className="whitespace-nowrap">
                    <span className="muted">{day(p.last_verified)}</span>{" "}
                    {p.stale && <span className="badge badge-warn"><Icon name="clock" size={11} /> check</span>}
                  </td>
                  <td className="text-right">
                    <button className="btn btn-sm" onClick={() => api(`/api/stores/${sid}/products/verify`, { token, body: { ids: [p.id] } }).then(refresh)} title="Mark price and stock as still correct">
                      <Icon name="check" size={13} /> Still correct
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- chat-based catalog updates
const UPDATE_EXAMPLES = ["Royal Oud out of stock", "Royal Oud price 7500", "shahi oud wapas stock mein"];

export function CatalogChat({ sid, token }: P) {
  const [text, setText] = useState("");
  const [res, setRes] = useState<{ proposal?: Proposal; summary: string; error?: string } | null>(null);
  const [done, setDone] = useState("");
  const [busy, setBusy] = useState(false);

  async function propose(e?: React.FormEvent, override?: string) {
    e?.preventDefault(); setDone(""); setBusy(true);
    const message = override ?? text;
    try { setRes(await api(`/api/stores/${sid}/catalog-chat`, { token, body: { message } })); } catch (er: any) { setRes({ summary: "", error: er.message }); } finally { setBusy(false); }
  }
  async function apply() {
    if (!res?.proposal) return;
    try { await api(`/api/stores/${sid}/catalog-chat/apply`, { token, body: res.proposal }); setDone(`Applied: ${res.summary}`); setRes(null); setText(""); } catch (e: any) { setRes({ summary: "", error: e.message }); }
  }

  return (
    <div className="max-w-2xl space-y-4">
      <SectionTitle title="Update by chat" hint="Type a change the way you'd say it. You review it before anything is saved." />
      <div className="card space-y-4 p-5">
        <form className="flex gap-2" onSubmit={propose}>
          <input className="input" dir="auto" value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. Royal Oud price 7500" autoFocus />
          <button className="btn btn-primary shrink-0" disabled={busy || text.trim().length < 2}><Icon name="sparkles" size={15} /> {busy ? "Reading…" : "Preview"}</button>
        </form>
        <div className="flex flex-wrap items-center gap-2 text-xs muted">
          Examples:
          {UPDATE_EXAMPLES.map((x) => <button key={x} type="button" className="chip !text-xs" dir="auto" onClick={() => { setText(x); propose(undefined, x); }}>{x}</button>)}
        </div>
        {res?.error && <Err msg={res.error} />}
        {res?.proposal && (
          <div className="fade-up rounded-xl border p-4" style={{ borderColor: "color-mix(in srgb, var(--brand) 35%, var(--line))", background: "var(--brand-soft)" }}>
            <div className="text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--brand)" }}>Proposed change</div>
            <div className="mt-1 font-medium">{res.summary}</div>
            <div className="mt-3 flex gap-2">
              <button className="btn btn-primary" onClick={apply}><Icon name="check" size={15} /> Apply</button>
              <button className="btn" onClick={() => setRes(null)}>Cancel</button>
            </div>
          </div>
        )}
        {done && <Toast msg={done} />}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- orders
const ORDER_BADGE: Record<Order["status"], string> = { pending: "badge-warn", confirmed: "badge-ok", rejected: "badge-bad" };

export function Orders({ sid, token, onChange }: P) {
  const { data, error, loading, reload } = useLoad<Order[]>(`/api/stores/${sid}/orders`, token, []);
  const [filter, setFilter] = useState<"all" | Order["status"]>("all");
  const set = (id: number, status: string) => api(`/api/stores/${sid}/orders/${id}`, { token, method: "PATCH", body: { status } }).then(() => { reload(); onChange?.(); });
  const rows = data.filter((o) => filter === "all" || o.status === filter);
  const count = (s: Order["status"]) => data.filter((o) => o.status === s).length;

  return (
    <div className="space-y-4">
      <SectionTitle
        title="Orders"
        hint="Cash-on-delivery requests captured by the assistant. Confirm before you ship."
        right={
          <div className="seg" role="group" aria-label="Filter orders">
            {(["all", "pending", "confirmed", "rejected"] as const).map((f) => (
              <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)} className="capitalize">
                {f}{f !== "all" && count(f) > 0 ? ` (${count(f)})` : ""}
              </button>
            ))}
          </div>
        }
      />
      <Err msg={error} />
      {loading ? <Skeletons /> : rows.length === 0 ? (
        <Empty icon="cart" title={filter === "all" ? "No order requests yet" : `No ${filter} orders`} hint={filter === "all" ? "Place one from the customer chat, e.g. “I want to order …”." : undefined} />
      ) : rows.map((o) => (
        <div key={o.id} className="card flex flex-wrap items-start justify-between gap-4 p-4 text-sm">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold">#{o.id}</span>
              <span className={`badge capitalize ${ORDER_BADGE[o.status]}`}>{o.status}</span>
              <span className="muted text-xs">{day(o.created_at)}</span>
            </div>
            <div className="text-base font-medium">{o.quantity} × {o.product_name}</div>
            <div className="flex flex-wrap gap-x-4 gap-y-1 muted">
              <span className="inline-flex items-center gap-1"><Icon name="user" size={13} /> {o.customer_name}</span>
              <span className="inline-flex items-center gap-1"><Icon name="phone" size={13} /> {o.phone}</span>
              <span className="inline-flex items-center gap-1" dir="auto"><Icon name="pin" size={13} /> {o.address}</span>
            </div>
          </div>
          <div className="flex flex-col items-end gap-2">
            <div className="text-lg font-bold tabular-nums">{rs(o.unit_price * o.quantity)} <span className="text-xs font-normal muted">COD</span></div>
            {o.status === "pending" && (
              <div className="flex gap-2">
                <button className="btn btn-primary btn-sm" onClick={() => set(o.id, "confirmed")}><Icon name="check" size={13} /> Confirm</button>
                <button className="btn btn-danger btn-sm" onClick={() => set(o.id, "rejected")}><Icon name="x" size={13} /> Reject</button>
              </div>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- escalations (review queue)
const REASONS: Record<string, string> = {
  assistant_uncertain: "Assistant was not sure",
  stale_data: "Price/stock needs your confirmation",
  numeric_check_failed: "Answer failed a safety check",
  llm_output_invalid: "Assistant error",
  order_unavailable: "Order could not be submitted",
  policy_unconfirmed: "Policy not confirmed yet (see the Policies tab)",
};

export function Questions({ sid, token, onChange }: P) {
  const { data, error, loading, reload } = useLoad<Escalation[]>(`/api/stores/${sid}/escalations`, token, []);
  const [reply, setReply] = useState<Record<number, string>>({});
  const [faq, setFaq] = useState<Record<number, boolean>>({});
  const [err, setErr] = useState("");
  const refresh = () => { reload(); onChange?.(); };

  async function send(id: number) {
    try { await api(`/api/stores/${sid}/escalations/${id}/reply`, { token, body: { reply: reply[id], save_as_faq: !!faq[id] } }); setErr(""); refresh(); } catch (e: any) { setErr(e.message); }
  }
  const open = data.filter((e) => e.status === "open");
  const closed = data.filter((e) => e.status !== "open");

  return (
    <div className="space-y-4">
      <SectionTitle title="Questions" hint="Questions the assistant handed to you instead of guessing." right={open.length > 0 ? <span className="badge badge-bad">{open.length} open</span> : undefined} />
      <Err msg={error || err} />
      {loading ? <Skeletons /> : data.length === 0 ? <Empty icon="inbox" title="Nothing to review" hint="When the assistant isn't sure, the question lands here." /> : (
        <>
          {open.map((e) => (
            <div key={e.id} className="card space-y-3 p-4 text-sm" style={{ borderLeft: "3px solid var(--warn)" }}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <span className="text-base font-medium" dir="auto">“{e.question}”</span>
                <span className="badge badge-warn">open</span>
              </div>
              <div className="flex items-center gap-1.5 text-xs muted"><Icon name="alert" size={12} /> {REASONS[e.reason] ?? e.reason} · {day(e.created_at)}</div>
              <textarea className="input" rows={2} dir="auto" placeholder="Your reply to the customer…" value={reply[e.id] ?? ""} onChange={(ev) => setReply({ ...reply, [e.id]: ev.target.value })} />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="flex items-center gap-2 text-xs muted"><input type="checkbox" checked={!!faq[e.id]} onChange={(ev) => setFaq({ ...faq, [e.id]: ev.target.checked })} /> Save as FAQ so the assistant can reuse it</label>
                <div className="flex gap-2">
                  <button className="btn btn-sm btn-ghost" onClick={() => api(`/api/stores/${sid}/escalations/${e.id}/dismiss`, { token, body: {} }).then(refresh)}>Dismiss</button>
                  <button className="btn btn-sm btn-primary" disabled={!reply[e.id]?.trim()} onClick={() => send(e.id)}><Icon name="send" size={13} /> Send reply</button>
                </div>
              </div>
            </div>
          ))}
          {closed.length > 0 && (
            <details className="card p-4 text-sm" open={open.length === 0}>
              <summary className="cursor-pointer font-medium">Handled ({closed.length})</summary>
              <div className="mt-3 space-y-3">
                {closed.map((e) => (
                  <div key={e.id} className="border-t pt-3" style={{ borderColor: "var(--line)" }}>
                    <div className="flex justify-between gap-2"><span dir="auto">“{e.question}”</span><span className={`badge ${e.status === "answered" ? "badge-ok" : "badge-muted"}`}>{e.status}</span></div>
                    {e.merchant_reply && <div className="mt-1 muted" dir="auto">↳ {e.merchant_reply}</div>}
                  </div>
                ))}
              </div>
            </details>
          )}
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- conversations
export function Conversations({ sid, token }: P) {
  const { data, error, loading } = useLoad<{ id: string; created_at: string; first_message: string; messages: number }[]>(`/api/stores/${sid}/conversations`, token, []);
  const [open, setOpen] = useState<string | null>(null);
  const [log, setLog] = useState<{ role: string; text: string }[]>([]);
  async function view(id: string) { setOpen(id); setLog([]); setLog(await api(`/api/stores/${sid}/conversations/${id}`, { token })); }

  return (
    <div>
      <SectionTitle title="Conversations" hint="Read what customers asked and how the assistant answered." />
      <Err msg={error} />
      {loading ? <Skeletons /> : data.length === 0 ? <Empty icon="chats" title="No conversations yet" hint="Open the customer chat and ask something." /> : (
        <div className="grid gap-4 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <div className="scroll-thin max-h-[36rem] space-y-2 overflow-y-auto pr-1">
            {data.map((c) => (
              <button key={c.id} onClick={() => view(c.id)} className="card w-full p-3 text-left text-sm transition-colors"
                style={open === c.id ? { borderColor: "var(--brand)", background: "var(--brand-soft)" } : undefined}>
                <div className="truncate font-medium" dir="auto">{c.first_message}</div>
                <div className="mt-0.5 text-xs muted">{c.messages} messages · {day(c.created_at)}</div>
              </button>
            ))}
          </div>
          <div className="card scroll-thin max-h-[36rem] space-y-3 overflow-y-auto p-4 text-sm" style={{ background: "var(--bg)" }}>
            {!open ? (
              <div className="flex h-full min-h-40 flex-col items-center justify-center gap-2 muted"><Icon name="chat" size={22} /> Select a conversation to read it.</div>
            ) : log.length === 0 ? <Skeletons n={3} h="h-10" /> : log.map((m, i) => {
              const mine = m.role === "customer";
              return (
                <div key={i} className={`flex ${mine ? "justify-end" : "justify-start"}`}>
                  <div dir="auto" className={`max-w-[85%] whitespace-pre-wrap rounded-2xl px-3 py-2 ${mine ? "rounded-br-md" : "rounded-bl-md border"}`}
                    style={mine ? { background: "var(--brand)", color: "var(--brand-ink)" } : { background: "var(--surface)", borderColor: "var(--line)" }}>
                    {m.text}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
