"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { Icon, VERTICAL } from "@/components/ui";

const slug = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);

export default function NewStorePage() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [id, setId] = useState("");
  const [idTouched, setIdTouched] = useState(false);
  const [vertical, setVertical] = useState("perfume");
  const [otherVertical, setOtherVertical] = useState("");
  const [shopify, setShopify] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => { try { setToken(sessionStorage.getItem("bz_token") ?? ""); } catch { /* storage unavailable */ } }, []);
  useEffect(() => { if (!idTouched) setId(slug(name)); }, [name, idTouched]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError("");
    try {
      const v = vertical === "other" ? otherVertical.trim() : vertical;
      const r = await api<{ id: string }>("/api/stores", { token, body: { name: name.trim(), id: id || undefined, vertical: v, website_url: shopify.trim() || undefined } });
      try { sessionStorage.setItem("bz_token", token); } catch { /* ignore */ }
      // land on Products, where the Shopify panel is open and pre-filled when a URL was given
      router.push(`/dashboard/${r.id}?tab=${shopify.trim() ? "products" : "policies"}`);
    } catch (er: any) { setError(er.message); setBusy(false); }
  }

  const verticals = [...Object.keys(VERTICAL), "other"];
  const ready = name.trim().length >= 2 && token && (vertical !== "other" || otherVertical.trim().length >= 2);

  return (
    <div className="mx-auto max-w-xl space-y-4">
      <Link href="/" className="btn btn-ghost btn-sm -ml-2"><Icon name="back" size={15} /> All stores</Link>
      <form onSubmit={submit} className="card fade-up space-y-5 p-6" style={{ boxShadow: "var(--shadow)" }}>
        <div>
          <h1 className="text-xl font-bold tracking-tight">Add your store</h1>
          <p className="mt-1 text-sm muted">Creates a <b>real</b> store (kept separate from the synthetic demo stores in reports). You can import products from Shopify or WooCommerce next, or add them by hand or CSV.</p>
        </div>

        <div>
          <label className="label" htmlFor="name">Store name</label>
          <input id="name" className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Khushboo Ghar" autoFocus required />
        </div>

        <div>
          <label className="label" htmlFor="sid">Store id <span className="font-normal">(used in links)</span></label>
          <div className="flex items-center gap-2">
            <span className="text-sm muted shrink-0">/chat/</span>
            <input id="sid" className="input" value={id} pattern="[a-z0-9][a-z0-9\-]{1,39}" title="2-40 lowercase letters, digits or dashes"
              onChange={(e) => { setIdTouched(true); setId(slug(e.target.value)); }} placeholder="khushboo-ghar" />
          </div>
        </div>

        <div>
          <span className="label">What do you sell?</span>
          <div className="flex flex-wrap gap-2">
            {verticals.map((v) => (
              <button type="button" key={v} onClick={() => setVertical(v)} className="chip capitalize"
                style={vertical === v ? { background: "var(--brand-soft)", borderColor: "var(--brand)", color: "var(--brand)" } : undefined}>
                {VERTICAL[v]?.emoji ?? "🛍️"} {v}
              </button>
            ))}
          </div>
          {vertical === "other" && <input className="input mt-2" value={otherVertical} onChange={(e) => setOtherVertical(e.target.value)} placeholder="e.g. shoes, jewellery, home decor" />}
        </div>

        <div>
          <label className="label" htmlFor="shop">Store website <span className="font-normal">(optional; Shopify or WooCommerce)</span></label>
          <input id="shop" className="input" value={shopify} onChange={(e) => setShopify(e.target.value)} placeholder="yourbrand.com, yourbrand.myshopify.com, or your WordPress shop" />
          <p className="mt-1.5 text-xs muted">Only with the owner&apos;s consent. You&apos;ll preview the products before anything is imported.</p>
        </div>

        <div>
          <label className="label" htmlFor="tok">Merchant token</label>
          <input id="tok" className="input" type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="••••••••" />
          <p className="mt-1.5 text-xs muted">For the demo it is <code>demo-merchant</code>.</p>
        </div>

        <div className="rounded-xl border p-3 text-xs muted" style={{ borderColor: "var(--line)", background: "var(--surface-2)" }}>
          <b>Next steps after creating:</b> import or add products → confirm the six placeholder policies (delivery, COD, returns…)
          → approve Urdu / Roman Urdu names. Until a policy is confirmed, the assistant passes those questions to you instead of answering.
        </div>

        {error && <p className="flex items-center gap-1.5 text-sm" style={{ color: "var(--bad)" }} role="alert"><Icon name="alert" size={14} /> {error}</p>}
        <button className="btn btn-primary w-full" disabled={!ready || busy}><Icon name="store" size={15} /> {busy ? "Creating…" : "Create store"}</button>
      </form>
    </div>
  );
}
