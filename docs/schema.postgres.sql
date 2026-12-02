-- Reference PostgreSQL + pgvector schema for the production path described in the proposal.
-- NOTE: this file was NOT executed in this project (the prototype runs on SQLite). Review and test before use.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE stores (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  vertical TEXT NOT NULL,
  data_origin TEXT NOT NULL DEFAULT 'synthetic' CHECK (data_origin IN ('real','synthetic')),
  stale_after_days INTEGER NOT NULL DEFAULT 14,
  source_url TEXT,                -- e.g. the Shopify store a real store is synced from
  last_synced_at TIMESTAMPTZ,
  source_platform TEXT            -- 'shopify' | 'woocommerce'
);

CREATE TABLE products (
  id BIGSERIAL PRIMARY KEY,
  store_id TEXT NOT NULL REFERENCES stores(id),
  name TEXT NOT NULL,
  aliases TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL,
  price INTEGER NOT NULL CHECK (price >= 0),
  in_stock BOOLEAN NOT NULL DEFAULT TRUE,
  description TEXT NOT NULL DEFAULT '',
  variants TEXT NOT NULL DEFAULT '',
  last_verified TIMESTAMPTZ NOT NULL DEFAULT now(),
  embedding vector(768),
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','csv','shopify','woocommerce')),
  external_id TEXT,               -- Shopify product id ('handle:<h>' for CSV exports) or 'woo:<id>' for WooCommerce
  handle TEXT,
  product_url TEXT
);
CREATE UNIQUE INDEX products_store_external_uq ON products (store_id, external_id) WHERE external_id IS NOT NULL;
CREATE INDEX products_store_idx ON products (store_id);
CREATE INDEX products_embedding_idx ON products USING hnsw (embedding vector_cosine_ops);

CREATE TABLE policies (
  id BIGSERIAL PRIMARY KEY,
  store_id TEXT NOT NULL REFERENCES stores(id),
  topic TEXT NOT NULL,
  text TEXT NOT NULL,
  text_ur TEXT NOT NULL DEFAULT '',
  text_ro TEXT NOT NULL DEFAULT '',
  last_verified TIMESTAMPTZ NOT NULL DEFAULT now(),
  embedding vector(768),
  needs_review BOOLEAN NOT NULL DEFAULT FALSE  -- placeholder policy: never quoted until the merchant confirms it
);

CREATE TABLE orders (
  id BIGSERIAL PRIMARY KEY,
  store_id TEXT NOT NULL REFERENCES stores(id),
  product_id BIGINT NOT NULL REFERENCES products(id),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price INTEGER NOT NULL,
  customer_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  address TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','rejected')),
  conversation_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE escalations (
  id BIGSERIAL PRIMARY KEY,
  store_id TEXT NOT NULL REFERENCES stores(id),
  conversation_id TEXT,
  question TEXT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','answered','dismissed')),
  merchant_reply TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE conversations (
  id TEXT PRIMARY KEY,
  store_id TEXT NOT NULL REFERENCES stores(id),
  state JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE messages (
  id BIGSERIAL PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id),
  role TEXT NOT NULL CHECK (role IN ('customer','assistant','merchant')),
  text TEXT NOT NULL,
  meta JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE audit_log (
  id BIGSERIAL PRIMARY KEY,
  store_id TEXT,
  event TEXT NOT NULL,
  detail JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Retrieval query that would replace the in-process cosine loop:
--   SELECT id, name, price, in_stock, 1 - (embedding <=> $2) AS score
--   FROM products WHERE store_id = $1 ORDER BY embedding <=> $2 LIMIT 10;
