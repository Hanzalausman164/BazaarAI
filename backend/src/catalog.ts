import fs from "node:fs";
import path from "node:path";
import type { Db } from "./db.ts";
import { audit, nowIso } from "./db.ts";
import { reindexProduct, reindexStore } from "./retrieval.ts";

export function upsertStore(db: Db, s: { id: string; name: string; vertical: string; data_origin: "real" | "synthetic"; stale_after_days?: number }) {
  db.prepare(
    `INSERT INTO stores (id,name,vertical,data_origin,stale_after_days) VALUES (?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET name=excluded.name, vertical=excluded.vertical, data_origin=excluded.data_origin`,
  ).run(s.id, s.name, s.vertical, s.data_origin, s.stale_after_days ?? 14);
}

export type ProductSource = "manual" | "csv" | "shopify" | "woocommerce";
export type ProductInput = {
  name: string; aliases?: string; category: string; price: number; in_stock: boolean; description?: string; variants?: string; last_verified?: string;
  source?: ProductSource; external_id?: string | null; handle?: string | null; product_url?: string | null;
};

export function addProduct(db: Db, storeId: string, p: ProductInput): number {
  const r = db.prepare(
    `INSERT INTO products (store_id,name,aliases,category,price,in_stock,description,variants,last_verified,source,external_id,handle,product_url)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(storeId, p.name, p.aliases ?? "", p.category, Math.round(p.price), p.in_stock ? 1 : 0, p.description ?? "", p.variants ?? "", p.last_verified ?? nowIso(),
    p.source ?? "manual", p.external_id ?? null, p.handle ?? null, p.product_url ?? null);
  const id = Number(r.lastInsertRowid);
  reindexProduct(db, id);
  return id;
}

export function updateProduct(db: Db, storeId: string, id: number, patch: Partial<ProductInput>) {
  const cur = db.prepare("SELECT * FROM products WHERE id=? AND store_id=?").get(id, storeId) as any;
  if (!cur) return false;
  const next = {
    name: patch.name ?? cur.name, aliases: patch.aliases ?? cur.aliases, category: patch.category ?? cur.category,
    price: patch.price !== undefined ? Math.round(patch.price) : cur.price,
    in_stock: patch.in_stock !== undefined ? (patch.in_stock ? 1 : 0) : cur.in_stock,
    description: patch.description ?? cur.description, variants: patch.variants ?? cur.variants,
    last_verified: nowIso(), // any merchant edit counts as verification
  };
  db.prepare(`UPDATE products SET name=?,aliases=?,category=?,price=?,in_stock=?,description=?,variants=?,last_verified=? WHERE id=?`)
    .run(next.name, next.aliases, next.category, next.price, next.in_stock, next.description, next.variants, next.last_verified, id);
  reindexProduct(db, id);
  audit(db, storeId, "product_updated", { id, patch });
  return true;
}

export function verifyProducts(db: Db, storeId: string, ids: number[]) {
  const st = db.prepare("UPDATE products SET last_verified=? WHERE id=? AND store_id=?");
  for (const id of ids) st.run(nowIso(), id, storeId);
  audit(db, storeId, "products_verified", { ids });
}

/** Minimal RFC-4180-ish CSV parser (handles quotes and commas inside quotes). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = []; let cur = ""; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(cur); cur = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(cur); cur = ""; if (row.some((x) => x !== "")) rows.push(row); row = []; }
    else cur += c;
  }
  if (cur !== "" || row.length) { row.push(cur); if (row.some((x) => x !== "")) rows.push(row); }
  return rows;
}

/** Import products from CSV. Required columns: name, price, category. Optional: in_stock, aliases, description, variants. */
export function importCsv(db: Db, storeId: string, csv: string): { imported: number; errors: string[] } {
  const rows = parseCsv(csv);
  if (rows.length < 2) return { imported: 0, errors: ["CSV has no data rows"] };
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const col = (n: string) => header.indexOf(n);
  const errors: string[] = [];
  for (const need of ["name", "price", "category"]) if (col(need) < 0) errors.push(`Missing required column: ${need}`);
  if (errors.length) return { imported: 0, errors };
  let imported = 0;
  rows.slice(1).forEach((r, i) => {
    const get = (n: string) => (col(n) >= 0 ? (r[col(n)] ?? "").trim() : "");
    const price = Number(get("price").replace(/[^\d.]/g, ""));
    if (!get("name")) return errors.push(`Row ${i + 2}: missing name`);
    if (!Number.isFinite(price) || price <= 0) return errors.push(`Row ${i + 2}: invalid price "${get("price")}"`);
    const stockRaw = get("in_stock").toLowerCase();
    const in_stock = col("in_stock") < 0 ? true : !["no", "false", "0", "out", "out of stock", "نہیں"].includes(stockRaw);
    const existing = db.prepare("SELECT id FROM products WHERE store_id=? AND lower(name)=lower(?)").get(storeId, get("name")) as any;
    const data = { name: get("name"), aliases: get("aliases"), category: get("category") || "General", price, in_stock, description: get("description"), variants: get("variants") };
    if (existing) updateProduct(db, storeId, existing.id, data); else addProduct(db, storeId, { ...data, source: "csv" });
    imported++;
  });
  audit(db, storeId, "csv_import", { imported, errors: errors.length });
  return { imported, errors };
}

/** Write a policy. Text written by the merchant (or the demo generator) counts as confirmed (needs_review = 0). */
export function setPolicy(db: Db, storeId: string, topic: string, text: string, text_ur = "", text_ro = "") {
  const ex = db.prepare("SELECT id FROM policies WHERE store_id=? AND topic=?").get(storeId, topic) as any;
  if (ex) db.prepare("UPDATE policies SET text=?, text_ur=?, text_ro=?, last_verified=?, needs_review=0 WHERE id=?").run(text, text_ur, text_ro, nowIso(), ex.id);
  else db.prepare("INSERT INTO policies (store_id,topic,text,text_ur,text_ro,last_verified,needs_review) VALUES (?,?,?,?,?,?,0)").run(storeId, topic, text, text_ur, text_ro, nowIso());
  reindexStore(db, storeId);
}

export const PLACEHOLDER_MARK = "[PLACEHOLDER: needs the store owner's confirmation]";
/** Placeholder policies for a store whose real policies we don't have yet. Never quoted until the merchant confirms them. */
export const PLACEHOLDER_POLICIES: Record<string, string> = {
  delivery_charges: "Delivery charges and areas covered.",
  delivery_time: "How many days delivery takes in big cities and elsewhere.",
  cod: "Whether cash on delivery (COD) is available and where.",
  returns: "Return policy: how many days, condition of the item, who pays shipping.",
  exchange: "Exchange policy for damaged or wrong items.",
  hours: "Customer support hours and contact channel.",
};

/** Insert placeholder policies for topics the store doesn't have yet. Existing policies are left untouched. */
export function addPlaceholderPolicies(db: Db, storeId: string): string[] {
  const added: string[] = [];
  const ins = db.prepare("INSERT INTO policies (store_id,topic,text,last_verified,needs_review) VALUES (?,?,?,?,1)");
  for (const [topic, what] of Object.entries(PLACEHOLDER_POLICIES)) {
    if (db.prepare("SELECT 1 FROM policies WHERE store_id=? AND topic=?").get(storeId, topic)) continue;
    ins.run(storeId, topic, `${PLACEHOLDER_MARK} ${what}`, nowIso());
    added.push(topic);
  }
  if (added.length) { reindexStore(db, storeId); audit(db, storeId, "placeholder_policies_added", { topics: added }); }
  return added;
}

/** Merchant edits and confirms a policy; it becomes usable by the assistant. */
export function confirmPolicy(db: Db, storeId: string, id: number, t: { text: string; text_ur?: string; text_ro?: string }): "ok" | "not_found" | "still_placeholder" {
  const pol = db.prepare("SELECT * FROM policies WHERE id=? AND store_id=?").get(id, storeId) as any;
  if (!pol) return "not_found";
  if ([t.text, t.text_ur ?? "", t.text_ro ?? ""].some((x) => x.includes("[PLACEHOLDER"))) return "still_placeholder";
  db.prepare("UPDATE policies SET text=?, text_ur=?, text_ro=?, last_verified=?, needs_review=0 WHERE id=?")
    .run(t.text, t.text_ur ?? pol.text_ur, t.text_ro ?? pol.text_ro, nowIso(), id);
  reindexStore(db, storeId);
  audit(db, storeId, "policy_confirmed", { id, topic: pol.topic });
  return "ok";
}

/**
 * Permanently delete a store and everything that belongs to it (products, policies, orders with customer details,
 * escalations, conversations and messages, and its audit history). One audit entry records that the deletion happened.
 */
export function deleteStore(db: Db, storeId: string): { deleted: Record<string, number> } | null {
  const s = db.prepare("SELECT id, name, data_origin FROM stores WHERE id=?").get(storeId) as { id: string; name: string; data_origin: string } | undefined;
  if (!s) return null;
  const deleted: Record<string, number> = {};
  const del = (label: string, sql: string) => { deleted[label] = Number(db.prepare(sql).run(storeId).changes); };
  db.exec("BEGIN");
  try {
    del("messages", "DELETE FROM messages WHERE conversation_id IN (SELECT id FROM conversations WHERE store_id=?)");
    del("conversations", "DELETE FROM conversations WHERE store_id=?");
    del("orders", "DELETE FROM orders WHERE store_id=?");
    del("escalations", "DELETE FROM escalations WHERE store_id=?");
    del("policies", "DELETE FROM policies WHERE store_id=?");
    del("products", "DELETE FROM products WHERE store_id=?");
    del("audit_entries", "DELETE FROM audit_log WHERE store_id=?");
    db.prepare("DELETE FROM stores WHERE id=?").run(storeId);
    // kept outside the store's own history (store_id NULL) so the deletion itself stays on record
    audit(db, null, "store_deleted", { id: s.id, name: s.name, data_origin: s.data_origin, deleted });
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return { deleted };
}

/** Load a generated synthetic catalog JSON (see src/datagen/generate.ts) into the DB. */
export function loadCatalogFile(db: Db, file: string) {
  const c = JSON.parse(fs.readFileSync(file, "utf8"));
  upsertStore(db, { id: c.id, name: c.name, vertical: c.vertical, data_origin: c.data_origin ?? "synthetic" });
  db.prepare("DELETE FROM products WHERE store_id=?").run(c.id);
  db.prepare("DELETE FROM policies WHERE store_id=?").run(c.id);
  const now = Date.now();
  for (const p of c.products) {
    addProduct(db, c.id, {
      name: p.name, aliases: p.aliases.join("|"), category: p.category, price: p.price, in_stock: p.in_stock,
      description: p.description, variants: p.variants, last_verified: new Date(now - p.days_since_verified * 86400000).toISOString(),
    });
  }
  for (const pol of c.policies) setPolicy(db, c.id, pol.topic, pol.en, pol.ur, pol.ro);
  reindexStore(db, c.id);
  return c.id as string;
}

export function loadAllSynthetic(db: Db, dir = path.join(process.cwd(), "data", "catalogs")) {
  return fs.readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => loadCatalogFile(db, path.join(dir, f)));
}
