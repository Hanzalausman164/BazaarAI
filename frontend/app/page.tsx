"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api, type Store } from "@/lib/api";
import { Icon, cleanStoreName, verticalOf, type IconName } from "@/components/ui";

const FEATURES: [IconName, string, string][] = [
  ["globe", "Three languages", "English, اردو and Roman Urdu, in any mix"],
  ["shield", "Grounded answers", "Prices come from the live catalog, never made up"],
  ["truck", "COD order capture", "Orders become requests for the merchant to confirm"],
  ["mic", "Voice in & out", "Speak your question, hear the answer"],
];

export default function Home() {
  const [stores, setStores] = useState<Store[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    api<Store[]>("/api/stores").then(setStores).catch((e) => setError(e.message));
  }, []);

  return (
    <div className="space-y-12">
      {/* hero */}
      <section className="relative grid items-center gap-10 overflow-hidden rounded-3xl border px-6 py-12 sm:px-10 lg:grid-cols-[1.2fr_1fr]" style={{ borderColor: "var(--line)", background: "radial-gradient(1200px 400px at 85% -20%, color-mix(in srgb, var(--brand) 18%, transparent), transparent), var(--surface)" }}>
        <div>
          <span className="badge badge-brand"><Icon name="sparkles" size={13} /> AI shop assistant for Pakistani small businesses</span>
          <h1 className="mt-4 text-3xl font-bold leading-tight tracking-tight sm:text-5xl">
            Answer every customer, <span style={{ color: "var(--brand)" }}>in their language</span>.
          </h1>
          <p className="mt-4 max-w-xl text-base muted sm:text-lg">
            Customers chat in English, Urdu or Roman Urdu. Answers come from the store&apos;s own catalog and policies, orders are
            captured as cash-on-delivery requests, and anything uncertain is handed to the merchant.
          </p>
          <div className="mt-6 flex flex-wrap items-center gap-4">
            <a href="#stores" className="btn btn-primary">Explore stores <Icon name="arrow" size={16} /></a>
            <Link href="/stores/new" className="btn">+ Add your store</Link>
            <span className="text-xl muted" lang="ur" dir="rtl">آپ کی آن لائن دکان کا مددگار</span>
          </div>
        </div>

        {/* illustrative chat preview */}
        <div className="card mx-auto w-full max-w-sm space-y-3 p-4 text-sm" style={{ boxShadow: "var(--shadow)" }} aria-hidden="true">
          <div className="flex items-center gap-2 border-b pb-3" style={{ borderColor: "var(--line)" }}>
            <span className="flex h-8 w-8 items-center justify-center rounded-full" style={{ background: "color-mix(in srgb, #7c3aed 15%, var(--surface))" }}>🌸</span>
            <div className="leading-tight"><div className="font-semibold">Aroma House</div><div className="text-xs muted">AI assistant · online</div></div>
          </div>
          <div className="ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-md px-3 py-2" style={{ background: "var(--brand)", color: "var(--brand-ink)" }}>Midnight Oud ki price kya hai? COD milega?</div>
          <div className="w-fit max-w-[85%] rounded-2xl rounded-bl-md border px-3 py-2" style={{ background: "var(--bg)", borderColor: "var(--line)" }}>Midnight Oud Rs 9,050 ka hai aur stock mein hai. Ji haan, COD available hai. Order karna chahenge?</div>
          <div className="ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-md px-3 py-2" dir="rtl" lang="ur" style={{ background: "var(--brand)", color: "var(--brand-ink)" }}>جی، ایک بوتل بھیج دیں</div>
          <div className="flex items-center gap-2 text-xs muted"><span className="dots flex gap-1"><span /><span /><span /></span> typing…</div>
        </div>
      </section>

      {/* features */}
      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {FEATURES.map(([icon, title, text]) => (
          <div key={title} className="card p-4">
            <span className="flex h-9 w-9 items-center justify-center rounded-lg" style={{ background: "var(--brand-soft)", color: "var(--brand)" }}><Icon name={icon} size={18} /></span>
            <div className="mt-3 font-semibold">{title}</div>
            <p className="mt-1 text-sm muted" dir="auto">{text}</p>
          </div>
        ))}
      </section>

      {/* stores */}
      <section id="stores" className="scroll-mt-24 space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 className="text-xl font-bold tracking-tight">Stores</h2>
            <p className="text-sm muted">Chat as a customer, or sign in as the merchant to manage the store.</p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-xs muted flex items-center gap-1.5"><Icon name="lock" size={13} /> Merchant token: <code>demo-merchant</code></span>
            <Link href="/stores/new" className="btn btn-primary btn-sm">+ Add your store</Link>
          </div>
        </div>

        {error && (
          <div className="card flex items-start gap-3 p-4 text-sm" style={{ borderColor: "color-mix(in srgb, var(--bad) 35%, var(--line))", background: "var(--bad-soft)" }}>
            <Icon name="alert" size={18} style={{ color: "var(--bad)", marginTop: 2 }} />
            <div>
              <div className="font-semibold" style={{ color: "var(--bad)" }}>Can&apos;t reach the API</div>
              <div className="muted">{error}. Start the backend with <code>npm start</code> in <code>backend/</code>, then refresh.</div>
            </div>
          </div>
        )}

        <div className="grid gap-4 md:grid-cols-3">
          {!stores && !error && [0, 1, 2].map((i) => <div key={i} className="skeleton h-52" />)}
          {stores?.map((s, i) => {
            const v = verticalOf(s.vertical);
            return (
              <div key={s.id} className="card card-hover fade-up flex flex-col overflow-hidden" style={{ animationDelay: `${i * 60}ms` }}>
                <div className="flex h-24 items-center justify-between px-5" style={{ background: `linear-gradient(135deg, color-mix(in srgb, ${v.hue} 22%, var(--surface)), color-mix(in srgb, ${v.hue} 6%, var(--surface)))` }}>
                  <span className="text-4xl drop-shadow-sm">{v.emoji}</span>
                  <span className={`badge capitalize ${s.data_origin === "real" ? "badge-ok" : "badge-muted"}`}>{s.data_origin === "real" ? "Real store" : s.data_origin}</span>
                </div>
                <div className="flex flex-1 flex-col p-5">
                  <h3 className="text-lg font-semibold">{cleanStoreName(s.name)}</h3>
                  <p className="text-sm muted">{v.tagline}</p>
                  <div className="mt-5 flex flex-wrap gap-2">
                    <Link className="btn btn-primary flex-1" href={`/chat/${s.id}`}><Icon name="chat" size={16} /> Customer chat</Link>
                    <Link className="btn" href={`/dashboard/${s.id}`} title="Merchant dashboard"><Icon name="grid" size={16} /> Dashboard</Link>
                  </div>
                </div>
              </div>
            );
          })}
          {stores && (
            <Link href="/stores/new" className="card card-hover flex min-h-52 flex-col items-center justify-center gap-2 border-dashed p-5 text-center" style={{ borderStyle: "dashed", background: "transparent" }}>
              <span className="flex h-11 w-11 items-center justify-center rounded-full text-xl" style={{ background: "var(--brand-soft)", color: "var(--brand)" }}>+</span>
              <span className="font-semibold">Add your store</span>
              <span className="max-w-[16rem] text-sm muted">Create a real store and import from Shopify, WooCommerce, CSV, or add products by hand.</span>
            </Link>
          )}
        </div>
      </section>
    </div>
  );
}
