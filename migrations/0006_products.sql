-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Products, editable in Admin → Products. store.config.ts `catalog` only seeds
-- this table the first time it is empty.
--
-- slug is permanent once created: stock rows and order lines refer to it.
-- images: JSON array of image references, first = main image. A reference is
-- either `media:<R2 key>` (uploaded in the admin, served from /media/…) or a
-- site path starting with `/` (a file under public/).
-- specs: JSON array of {"label": "...", "value": "..."} shown on the product
-- page. Timestamps are unix epoch milliseconds.
CREATE TABLE products (
  slug TEXT PRIMARY KEY CHECK (
    length(slug) BETWEEN 1 AND 80
    AND slug NOT GLOB '*[^a-z0-9-]*'
    AND slug NOT GLOB '-*'
  ),
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
  price_cents INTEGER NOT NULL CHECK (typeof(price_cents) = 'integer' AND price_cents >= 0),
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('active', 'draft', 'archived')),
  sort_key INTEGER NOT NULL DEFAULT 0,
  mintage INTEGER CHECK (mintage IS NULL OR (typeof(mintage) = 'integer' AND mintage > 0)),
  specs TEXT NOT NULL DEFAULT '[]',
  images TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX products_status_sort ON products (status, sort_key);
