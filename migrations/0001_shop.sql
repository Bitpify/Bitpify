-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Bitpify shop tables: stock, orders, order lines.
--
-- Prices are minor units (cents) of store.config.ts `currency`. Stock rows are
-- created (qty 0) for every catalog slug the first time the admin Stock page
-- loads, or by `node scripts/seed-stock.mjs`. Do not put BEGIN/COMMIT in a
-- migration: D1 rejects them, and `wrangler d1 migrations apply` already runs
-- each file in one transaction.

CREATE TABLE stock (
  slug TEXT PRIMARY KEY,
  qty INTEGER NOT NULL CHECK (typeof(qty) = 'integer' AND qty >= 0),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Holds no rows. reserveOrder appends, after each stock decrement:
--   INSERT INTO stock_write_guard (sentinel, slug) SELECT 1, ? WHERE changes() <> 1;
-- A decrement that changed nothing (unknown slug, or qty too low) inserts
-- sentinel 1; the trigger aborts with out_of_stock:<slug> and D1 rolls the
-- whole batch back, including the order insert and earlier decrements.
CREATE TABLE stock_write_guard (
  sentinel INTEGER PRIMARY KEY CHECK (sentinel = 0),
  slug TEXT
);

CREATE TRIGGER stock_write_guard_abort
BEFORE INSERT ON stock_write_guard
FOR EACH ROW
WHEN NEW.sentinel <> 0
BEGIN
  SELECT RAISE(ABORT, 'out_of_stock:' || COALESCE(NEW.slug, 'unknown'));
END;

-- id shape: <prefix>-YYYYMMDD-xxxxxxxx, prefix 2–8 chars (identity.orderIdPrefix,
-- checked in code). Hex is two 4-char GLOBs: D1 rejects one 8-class GLOB as
-- "LIKE or GLOB pattern too complex".
--
-- Buyer data is sealed (src/core/seal.ts): buyer_pii holds the sealed JSON
-- {name, email, address, city, postalCode, phone, note}, buyer_email_idx the
-- blind index HMAC-SHA256(PII_INDEX_KEY, lowercase email). buyer_name and
-- buyer_email hold '[sealed]'; the other buyer_* text columns stay NULL.
-- buyer_country stays plain: the shipping quote needs it, and alone it
-- identifies nobody.
CREATE TABLE orders (
  id TEXT PRIMARY KEY CHECK (
    length(id) BETWEEN 20 AND 26
    AND substr(id, -18, 1) = '-'
    AND substr(id, -17, 8) GLOB '[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]'
    AND substr(id, -9, 1) = '-'
    AND substr(id, -8, 4) GLOB '[0-9a-f][0-9a-f][0-9a-f][0-9a-f]'
    AND substr(id, -4, 4) GLOB '[0-9a-f][0-9a-f][0-9a-f][0-9a-f]'
  ),
  status TEXT NOT NULL CHECK (
    status IN ('reserved', 'awaiting_payment', 'paid', 'shipped', 'cancelled', 'expired')
  ),
  currency TEXT NOT NULL CHECK (length(currency) = 3),
  total_cents INTEGER NOT NULL CHECK (typeof(total_cents) = 'integer' AND total_cents >= 0),
  buyer_name TEXT NOT NULL CHECK (length(trim(buyer_name)) > 0),
  buyer_email TEXT NOT NULL CHECK (length(trim(buyer_email)) > 0),
  buyer_country TEXT NOT NULL CHECK (length(trim(buyer_country)) > 0),
  buyer_address TEXT,
  buyer_city TEXT,
  buyer_postal_code TEXT,
  buyer_phone TEXT,
  buyer_note TEXT,
  buyer_pii TEXT,
  buyer_email_idx TEXT,
  ack_pay_invoiced INTEGER NOT NULL DEFAULT 0 CHECK (ack_pay_invoiced IN (0, 1)),
  ack_read_pay_page INTEGER NOT NULL DEFAULT 0 CHECK (ack_read_pay_page IN (0, 1)),
  ack_maker_funding INTEGER NOT NULL DEFAULT 0 CHECK (ack_maker_funding IN (0, 1)),
  invoice_sent_at TEXT,
  -- Receipt token for the public order summary: only its SHA-256 is stored.
  receipt_sha256 TEXT,
  receipt_expires_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE order_lines (
  order_id TEXT NOT NULL REFERENCES orders (id),
  slug TEXT NOT NULL REFERENCES stock (slug),
  quantity INTEGER NOT NULL CHECK (typeof(quantity) = 'integer' AND quantity > 0),
  unit_price_cents INTEGER NOT NULL CHECK (typeof(unit_price_cents) = 'integer' AND unit_price_cents >= 0),
  line_cents INTEGER NOT NULL CHECK (
    typeof(line_cents) = 'integer'
    AND line_cents = unit_price_cents * quantity
  ),
  PRIMARY KEY (order_id, slug)
);

CREATE INDEX orders_status_created ON orders (status, created_at);
CREATE INDEX orders_buyer_email_idx ON orders (buyer_email_idx);
