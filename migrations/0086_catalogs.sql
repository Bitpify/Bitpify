-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Catalogs (core/catalogView.ts, lib/catalogs.ts): what a company's buyers see, at which prices. Additive: nothing
-- changes until a catalog is made and given to a company.

-- targets: which products are in it, like price_rules.targets. percent: off the normal prices.
-- allow_discounts: 1 = price rules for everyone, discount codes and automatic discounts also apply to its buyers.
CREATE TABLE catalogs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  targets TEXT NOT NULL DEFAULT '{"kind":"all","ids":[]}',
  percent INTEGER NOT NULL DEFAULT 0 CHECK (typeof(percent) = 'integer' AND percent BETWEEN 0 AND 99),
  min_order_cents INTEGER NOT NULL DEFAULT 0 CHECK (typeof(min_order_cents) = 'integer' AND min_order_cents >= 0),
  allow_discounts INTEGER NOT NULL DEFAULT 0 CHECK (allow_discounts IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- What differs for one item. item_key is a stock key: a price is per product or variant. The quantities are on the row of
-- the product itself and hold for all its variants. NULL: as the catalog, or as the product, says.
-- price is in `unit`, the price unit the product had: when the product changes its unit, the price no longer counts.
CREATE TABLE catalog_items (
  catalog_id INTEGER NOT NULL REFERENCES catalogs(id) ON DELETE CASCADE,
  item_key TEXT NOT NULL,
  product_slug TEXT NOT NULL REFERENCES products(slug) ON DELETE CASCADE,
  price INTEGER CHECK (price IS NULL OR (typeof(price) = 'integer' AND price > 0)),
  unit TEXT CHECK (unit IS NULL OR unit IN ('fiat', 'btc')),
  min_qty INTEGER CHECK (min_qty IS NULL OR (typeof(min_qty) = 'integer' AND min_qty BETWEEN 1 AND 10000)),
  qty_step INTEGER CHECK (qty_step IS NULL OR (typeof(qty_step) = 'integer' AND qty_step BETWEEN 1 AND 10000)),
  max_qty INTEGER CHECK (max_qty IS NULL OR (typeof(max_qty) = 'integer' AND max_qty BETWEEN 1 AND 10000)),
  PRIMARY KEY (catalog_id, item_key),
  CHECK ((price IS NULL) = (unit IS NULL))
);
CREATE INDEX catalog_items_product ON catalog_items (product_slug);

-- A company's catalog. NULL: it sees the shop as everyone does. A catalog in use is not deleted (lib/catalogs.ts).
ALTER TABLE companies ADD COLUMN catalog_id INTEGER REFERENCES catalogs(id);

-- 1: only for companies whose catalog has it. Everyone else gets "not found".
ALTER TABLE products ADD COLUMN company_only INTEGER NOT NULL DEFAULT 0 CHECK (company_only IN (0, 1));

-- A price rule for the buyers of one catalog, in place of a segment. NULL: as before.
ALTER TABLE price_rules ADD COLUMN catalog_id INTEGER REFERENCES catalogs(id) ON DELETE CASCADE;
