-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Digital products (roadmap item 2): files bought as downloads, and optional license keys.
-- kind = 'digital': no shipping, no weight. The files are in R2 under digital/<slug>/,
-- a prefix /media never serves; buyers download them through signed links (lib/digital.ts).
ALTER TABLE products ADD COLUMN kind TEXT NOT NULL DEFAULT 'physical' CHECK (kind IN ('physical', 'digital'));
-- Days a paid order can download for (0 = no end), and downloads per order (0 = no limit).
ALTER TABLE products ADD COLUMN download_days INTEGER NOT NULL DEFAULT 30 CHECK (download_days BETWEEN 0 AND 3650);
ALTER TABLE products ADD COLUMN download_limit INTEGER NOT NULL DEFAULT 5 CHECK (download_limit BETWEEN 0 AND 1000);
-- 1 = each unit sold gets one key from the product's pool (license_keys).
ALTER TABLE products ADD COLUMN license_keys INTEGER NOT NULL DEFAULT 0 CHECK (license_keys IN (0, 1));

CREATE TABLE product_files (
  id TEXT PRIMARY KEY,                -- 16 hex
  product_slug TEXT NOT NULL,
  r2_key TEXT NOT NULL UNIQUE,        -- digital/<slug>/<id>
  name TEXT NOT NULL,                 -- the file name buyers get
  size INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX product_files_slug ON product_files(product_slug, created_at);

-- Download access of one paid order to one product's files. Written when the order is paid,
-- with the product's terms of that moment, so later changes never shorten what was sold.
CREATE TABLE order_downloads (
  order_id TEXT NOT NULL,
  product_slug TEXT NOT NULL,
  expires_at INTEGER,                 -- epoch ms; NULL = no end
  max_downloads INTEGER NOT NULL,     -- 0 = no limit
  downloads INTEGER NOT NULL DEFAULT 0,
  revoked_at INTEGER,                 -- set by a refund or a cancel; staff can restore
  created_at INTEGER NOT NULL,
  PRIMARY KEY (order_id, product_slug)
);

-- License keys: a pool per product. A key is sealed like customer data; key_idx is its
-- keyed hash, so the same key can't be added twice. order_id is set when it is assigned.
CREATE TABLE license_keys (
  id TEXT PRIMARY KEY,                -- 16 hex
  product_slug TEXT NOT NULL,
  sealed TEXT NOT NULL,
  key_idx TEXT NOT NULL,
  hint TEXT NOT NULL DEFAULT '',      -- last 4 characters, for staff
  order_id TEXT,
  assigned_at INTEGER,
  revealed_at INTEGER,                -- first time the order page showed it in full
  created_at INTEGER NOT NULL,
  UNIQUE (product_slug, key_idx)
);
CREATE INDEX license_keys_pool ON license_keys(product_slug, order_id, created_at);
CREATE INDEX license_keys_order ON license_keys(order_id);

-- 'digital' = every item of the order is digital: it is delivered when paid, with nothing to ship.
ALTER TABLE cms_order_meta ADD COLUMN delivery TEXT NOT NULL DEFAULT '' CHECK (delivery IN ('', 'digital'));
