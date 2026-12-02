-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Collections (Shopify: Products → Collections).
--
-- kind 'manual': products picked by hand, ordered by collection_products.position.
-- kind 'automated': products matching rules (JSON [{"field","op","value"}],
-- all or any of them), so new products join on their own.
-- Products gain tags and a type, the usual things automated rules match on.
ALTER TABLE products ADD COLUMN tags TEXT NOT NULL DEFAULT '[]';
ALTER TABLE products ADD COLUMN product_type TEXT NOT NULL DEFAULT '';

CREATE TABLE collections (
  handle TEXT PRIMARY KEY CHECK (
    length(handle) BETWEEN 1 AND 80
    AND handle NOT GLOB '*[^a-z0-9-]*'
    AND handle NOT GLOB '-*'
    AND handle <> 'all'
  ),
  title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 120),
  description TEXT NOT NULL DEFAULT '',
  image TEXT,
  kind TEXT NOT NULL DEFAULT 'manual' CHECK (kind IN ('manual', 'automated')),
  rules TEXT NOT NULL DEFAULT '[]',
  match TEXT NOT NULL DEFAULT 'all' CHECK (match IN ('all', 'any')),
  sort TEXT NOT NULL DEFAULT 'manual' CHECK (sort IN ('manual', 'best-selling', 'title', 'price-asc', 'price-desc', 'newest')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'draft')),
  sort_key INTEGER NOT NULL DEFAULT 0,
  seo_title TEXT NOT NULL DEFAULT '',
  seo_description TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE collection_products (
  handle TEXT NOT NULL REFERENCES collections (handle) ON DELETE CASCADE,
  product_slug TEXT NOT NULL REFERENCES products (slug) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (handle, product_slug)
);
CREATE INDEX collection_products_product ON collection_products (product_slug);
