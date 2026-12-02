-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Product variants (Shopify: up to 3 options per product, e.g. Finish × Size).
--
-- products.options: JSON [{"name": "Finish", "values": ["Proof", "Matte"]}, …],
-- at most 3 options. A product with no options sells as itself (stock key =
-- slug). A product with options sells only through its variants, each with its
-- own stock row keyed `<slug>:<variant id>`; that key is what order_lines.slug
-- holds for a variant line.
ALTER TABLE products ADD COLUMN options TEXT NOT NULL DEFAULT '[]';

CREATE TABLE product_variants (
  product_slug TEXT NOT NULL REFERENCES products (slug) ON DELETE CASCADE,
  id TEXT NOT NULL CHECK (length(id) = 8 AND id NOT GLOB '*[^a-f0-9]*'),
  position INTEGER NOT NULL DEFAULT 0,
  option1 TEXT NOT NULL,
  option2 TEXT,
  option3 TEXT,
  price_cents INTEGER NOT NULL CHECK (typeof(price_cents) = 'integer' AND price_cents >= 0),
  sku TEXT NOT NULL DEFAULT '',
  image TEXT,
  PRIMARY KEY (product_slug, id)
);

-- The variant as the buyer saw it ("Proof / 1 oz"), kept with the order line
-- so old orders read right after a variant is renamed or removed.
ALTER TABLE order_lines ADD COLUMN variant_title TEXT;
