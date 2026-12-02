"use client";
import { useParams } from "next/navigation";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { api, type Stats, type Store } from "@/lib/api";
import { CatalogChat, Conversations, Orders, Overview, Products, Questions } from "@/components/dashboard";
import { Policies } from "@/components/shopify";
import DeleteStore from "@/components/DeleteStore";
import { Icon, cleanStoreName, verticalOf, type IconName } from "@/components/ui";

type Tab = "overview" | "products" | "update" | "policies" | "orders" | "questions" | "chats";
const TABS: [Tab, string, IconName, keyof Stats | null][] = [
  ["overview", "Overview", "grid", null],
  ["products", "Products", "box", "stale_products"],
  ["update", "Update by chat", "pencil", null],
  ["policies", "Policies", "shield", "policies_to_review"],
  ["orders", "Orders", "cart", "pending_orders"],
  ["questions", "Questions", "help", "open_escalations"],
  ["chats", "Conversations", "chats", null],
];

export default function DashboardPage() {
  const { store } = useParams<{ store: string }>();
  const [token, setToken] = useState("");
  const [input, setInput] = useState("");
  const [tab, setTab] = useState<Tab>("overview");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [info, setInfo] = useState<Store>();
  const [stats, setStats] = useState<Stats | null>(null);

  useEffect(() => {
    try { const t = sessionStorage.getItem("bz_token"); if (t) setToken(t); } catch { /* storage unavailable */ }
    const want = new URLSearchParams(window.location.search).get("tab");
    if (want && TABS.some(([id]) => id === want)) setTab(want as Tab);
    api<Store[]>("/api/stores").then((s) => setInfo(s.find((x) => x.id === store))).catch(() => {});
  }, [store]);

  const loadStats = useCallback(() => {
    if (token) api<Stats>(`/api/stores/${store}/stats`, { token }).then(setStats).catch(() => {});
  }, [store, token]);
  useEffect(() => { loadStats(); }, [loadStats, tab]);

  async function login(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api(`/api/stores/${store}/stats`, { token: input });
      setToken(input); setError("");
      try { sessionStorage.setItem("bz_token", input); } catch { /* ignore */ }
    } catch (er: any) { setError(er.message); } finally { setBusy(false); }
  }
  function logout() {
    setToken(""); setInput(""); setStats(null);
    try { sessionStorage.removeItem("bz_token"); } catch { /* ignore */ }
  }

  const v = verticalOf(info?.vertical);
  const name = info ? cleanStoreName(info.name) : store;

  if (!token)
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <form onSubmit={login} className="card fade-up w-full max-w-sm space-y-4 p-6" style={{ boxShadow: "var(--shadow)" }}>
          <div className="flex items-center gap-3">
            <span className="flex h-11 w-11 items-center justify-center rounded-xl text-2xl" style={{ background: `color-mix(in srgb, ${v.hue} 15%, var(--surface))` }}>{v.emoji}</span>
            <div>
              <h1 className="text-lg font-semibold leading-tight">Merchant sign-in</h1>
              <p className="text-sm muted">{name}</p>
            </div>
          </div>
          <div>
            <label className="label" htmlFor="tok">Merchant token</label>
            <input id="tok" className="input" type="password" value={input} onChange={(e) => setInput(e.target.value)} placeholder="••••••••" autoFocus />
            <p className="mt-1.5 text-xs muted">For the demo it is <code>demo-merchant</code>.</p>
          </div>
          {error && <p className="flex items-center gap-1.5 text-sm" style={{ color: "var(--bad)" }} role="alert"><Icon name="alert" size={14} /> {error}</p>}
          <button className="btn btn-primary w-full" disabled={!input || busy}><Icon name="lock" size={15} /> {busy ? "Signing in…" : "Sign in"}</button>
          <Link href="/" className="block text-center text-xs muted hover:underline">← Back to all stores</Link>
        </form>
      </div>
    );

  const p = { sid: store, token };
  return (
    <div className="space-y-6">
      {/* store header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl text-2xl" style={{ background: `color-mix(in srgb, ${v.hue} 15%, var(--surface))` }}>{v.emoji}</span>
          <div>
            <h1 className="text-xl font-bold tracking-tight">{name}</h1>
            <p className="text-sm muted">Merchant dashboard</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link className="btn" href={`/chat/${store}`}><Icon name="eye" size={15} /> Customer view</Link>
          <button className="btn btn-ghost" onClick={logout}><Icon name="logout" size={15} /> Sign out</button>
          <DeleteStore sid={store} name={name} token={token} synthetic={info?.data_origin === "synthetic"} stats={stats} />
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-[13rem_1fr]">
        {/* navigation: vertical on desktop, scrollable row on mobile */}
        <nav className="scroll-thin -mx-1 flex gap-1 overflow-x-auto px-1 pb-1 lg:sticky lg:top-20 lg:mx-0 lg:flex-col lg:self-start lg:overflow-visible lg:px-0" aria-label="Dashboard sections">
          {TABS.map(([id, label, icon, countKey]) => {
            const count = countKey && stats ? stats[countKey] ?? 0 : 0;
            const active = tab === id;
            return (
              <button
                key={id}
                onClick={() => setTab(id)}
                aria-current={active ? "page" : undefined}
                className="flex shrink-0 items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm font-medium transition-colors"
                style={active ? { background: "var(--brand-soft)", color: "var(--brand)" } : { color: "var(--muted)" }}
              >
                <Icon name={icon} size={17} />
                <span className="flex-1 whitespace-nowrap">{label}</span>
                {count > 0 && <span className={`badge ${id === "products" || id === "policies" ? "badge-warn" : "badge-bad"}`}>{count}</span>}
              </button>
            );
          })}
        </nav>

        <section className="min-w-0 fade-up" key={tab}>
          {tab === "overview" && <Overview {...p} onGo={(t) => setTab(t as Tab)} onChange={loadStats} />}
          {tab === "products" && <Products {...p} onChange={loadStats} />}
          {tab === "update" && <CatalogChat {...p} />}
          {tab === "policies" && <Policies {...p} onChange={loadStats} />}
          {tab === "orders" && <Orders {...p} onChange={loadStats} />}
          {tab === "questions" && <Questions {...p} onChange={loadStats} />}
          {tab === "chats" && <Conversations {...p} />}
        </section>
      </div>
    </div>
  );
}
