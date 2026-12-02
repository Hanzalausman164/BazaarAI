"use client";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api, type Stats } from "@/lib/api";
import { Icon } from "@/components/ui";

/** "Delete store" button + a confirmation panel that requires typing the store id. Deletion is permanent. */
export default function DeleteStore({ sid, name, token, synthetic, stats }: { sid: string; name: string; token: string; synthetic: boolean; stats: Stats | null }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) setOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, busy]);

  async function remove() {
    setBusy(true); setError("");
    try {
      await api(`/api/stores/${sid}`, { token, method: "DELETE", body: { confirm: sid } });
      router.push("/");
    } catch (e: any) { setError(e.message); setBusy(false); }
  }

  return (
    <>
      <button className="btn btn-ghost btn-danger" onClick={() => { setOpen(true); setTyped(""); setError(""); }}>
        <Icon name="x" size={15} /> Delete store
      </button>

      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="del-title"
          style={{ background: "rgb(0 0 0 / 0.45)" }} onClick={() => !busy && setOpen(false)}>
          <div className="card fade-up w-full max-w-md space-y-4 p-6" style={{ boxShadow: "var(--shadow)" }} onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full" style={{ background: "var(--bad-soft)", color: "var(--bad)" }}><Icon name="alert" size={20} /></span>
              <div>
                <h2 id="del-title" className="text-lg font-semibold">Delete {name}?</h2>
                <p className="text-sm muted">This permanently removes the store and everything in it. It can&apos;t be undone.</p>
              </div>
            </div>

            <ul className="space-y-1 rounded-xl border p-3 text-sm" style={{ borderColor: "var(--line)", background: "var(--surface-2)" }}>
              <li>• {stats ? stats.products : "All"} products and their Urdu / Roman Urdu names</li>
              <li>• All policies</li>
              <li>• All orders, including customers&apos; names, phone numbers and addresses{stats?.pending_orders ? <b style={{ color: "var(--bad)" }}> ({stats.pending_orders} still pending)</b> : null}</li>
              <li>• {stats ? stats.conversations : "All"} customer conversations and the question queue</li>
            </ul>
            {synthetic && <p className="text-xs muted">This is a synthetic demo store. You can bring the demo stores back later with <code>npm run seed</code> in <code>backend/</code>.</p>}
            {!synthetic && <p className="text-xs muted">Products on the Shopify / WooCommerce store itself are not affected; only BazaarAI&apos;s copy is deleted.</p>}

            <div>
              <label className="label" htmlFor="del-confirm">Type <code>{sid}</code> to confirm</label>
              <input id="del-confirm" className="input" value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus autoComplete="off" spellCheck={false} />
            </div>
            {error && <p className="flex items-center gap-1.5 text-sm" style={{ color: "var(--bad)" }} role="alert"><Icon name="alert" size={14} /> {error}</p>}
            <div className="flex justify-end gap-2">
              <button className="btn" disabled={busy} onClick={() => setOpen(false)}>Cancel</button>
              <button className="btn" disabled={typed !== sid || busy} onClick={remove}
                style={typed === sid ? { background: "var(--bad)", borderColor: "var(--bad)", color: "#fff" } : undefined}>
                {busy ? "Deleting…" : "Delete permanently"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
