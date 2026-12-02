import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

/**
 * SQLite is used for the local demo so the project runs with zero setup.
 * The schema is plain SQL and maps 1:1 to PostgreSQL (see docs/ARCHITECTURE.md);
 * retrieval vectors are stored as JSON and compared in-process, which is the
 * piece that would move to pgvector in a production deployment.
 */
export function openDb(file = process.env.DB_PATH ?? path.join(process.cwd(), "data", "bazaarai.db")): DatabaseSync {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS stores (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      vertical TEXT NOT NULL,
      data_origin TEXT NOT NULL DEFAULT 'synthetic' CHECK (data_origin IN ('real','synthetic')),
      stale_after_days INTEGER NOT NULL DEFAULT 14
    );
    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id TEXT NOT NULL REFERENCES stores(id),
      name TEXT NOT NULL,
      aliases TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL,
      price INTEGER NOT NULL CHECK (price >= 0),
      in_stock INTEGER NOT NULL DEFAULT 1,
      description TEXT NOT NULL DEFAULT '',
      variants TEXT NOT NULL DEFAULT '',
      last_verified TEXT NOT NULL,
      embedding TEXT
    );
    CREATE TABLE IF NOT EXISTS policies (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id TEXT NOT NULL REFERENCES stores(id),
      topic TEXT NOT NULL,
      text TEXT NOT NULL,
      text_ur TEXT NOT NULL DEFAULT '',
      text_ro TEXT NOT NULL DEFAULT '',
      last_verified TEXT NOT NULL,
      embedding TEXT
    );
    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id TEXT NOT NULL REFERENCES stores(id),
      product_id INTEGER NOT NULL REFERENCES products(id),
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      unit_price INTEGER NOT NULL,
      customer_name TEXT NOT NULL,
      phone TEXT NOT NULL,
      address TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','rejected')),
      conversation_id TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS escalations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id TEXT NOT NULL REFERENCES stores(id),
      conversation_id TEXT,
      question TEXT NOT NULL,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','answered','dismissed')),
      merchant_reply TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      store_id TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      conversation_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('customer','assistant','merchant')),
      text TEXT NOT NULL,
      meta TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id TEXT,
      event TEXT NOT NULL,
      detail TEXT,
      created_at TEXT NOT NULL
    );
  `);
  migrate(db);
  return db;
}

/** Allowed values of products.source. */
const SOURCES = "'manual','csv','shopify','woocommerce'";

/**
 * Databases created before WooCommerce support have `CHECK (source IN ('manual','csv','shopify'))`.
 * SQLite can't alter a CHECK constraint, so rebuild the table with the wider check, keeping every row and id.
 * (Foreign keys are not enforced by this app's connections; orders keep pointing at the same product ids.)
 */
function widenSourceCheck(db: DatabaseSync) {
  const sql = (db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='products'").get() as { sql: string } | undefined)?.sql;
  const OLD = "CHECK (source IN ('manual','csv','shopify'))";
  if (!sql || !sql.includes(OLD)) return;
  const createNew = sql.replace(OLD, `CHECK (source IN (${SOURCES}))`).replace(/^CREATE TABLE\s+("?)products\1/i, "CREATE TABLE products__rebuild");
  db.exec("BEGIN");
  try {
    db.exec("DROP TABLE IF EXISTS products__rebuild");
    db.exec(createNew);
    db.exec("INSERT INTO products__rebuild SELECT * FROM products");
    db.exec("DROP TABLE products");
    db.exec("ALTER TABLE products__rebuild RENAME TO products");
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

/**
 * Additive, idempotent migrations for databases created by older versions.
 * SQLite has no "ADD COLUMN IF NOT EXISTS", so check PRAGMA table_info first.
 */
function migrate(db: DatabaseSync) {
  const has = (table: string, col: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((c) => c.name === col);
  const add = (table: string, col: string, def: string) => { if (!has(table, col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`); };

  // products imported from an external source (Shopify) are matched on (store_id, external_id)
  add("products", "external_id", "TEXT");
  add("products", "source", `TEXT NOT NULL DEFAULT 'manual' CHECK (source IN (${SOURCES}))`);
  widenSourceCheck(db);
  add("products", "handle", "TEXT");
  add("products", "product_url", "TEXT");
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS ux_products_store_external ON products(store_id, external_id) WHERE external_id IS NOT NULL");

  add("stores", "source_url", "TEXT");
  add("stores", "last_synced_at", "TEXT");
  add("stores", "source_platform", "TEXT"); // 'shopify' | 'woocommerce'

  // placeholder policies (e.g. created for an imported real store) must be confirmed by the merchant before use
  add("policies", "needs_review", "INTEGER NOT NULL DEFAULT 0");
}

export type Db = DatabaseSync;

export const nowIso = () => new Date().toISOString();

export function audit(db: Db, storeId: string | null, event: string, detail: unknown) {
  db.prepare("INSERT INTO audit_log (store_id, event, detail, created_at) VALUES (?,?,?,?)").run(
    storeId,
    event,
    JSON.stringify(detail),
    nowIso(),
  );
}
