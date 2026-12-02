-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Discounts (Shopify: Discounts). A discount is a code the buyer types, or
-- automatic. Types: amount off the order, amount off products, buy X get Y,
-- free shipping. Values: percent (1–100) or a fixed amount in cents.
--
-- targets / buy_targets: JSON {"kind": "all" | "collections" | "products", "ids": [...]}
-- ("products": the items discounted, or the "get" items of buy X get Y;
-- "buy_targets": what must be bought for buy X get Y).
CREATE TABLE discounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  method TEXT NOT NULL CHECK (method IN ('code', 'automatic')),
  code TEXT UNIQUE CHECK (code IS NULL OR (length(code) BETWEEN 3 AND 40 AND code NOT GLOB '*[^A-Z0-9_-]*')),
  title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 120),
  type TEXT NOT NULL CHECK (type IN ('order', 'products', 'bxgy', 'shipping')),
  value_kind TEXT NOT NULL DEFAULT 'percent' CHECK (value_kind IN ('percent', 'fixed')),
  value INTEGER NOT NULL DEFAULT 0 CHECK (typeof(value) = 'integer' AND value >= 0),
  targets TEXT NOT NULL DEFAULT '{"kind":"all","ids":[]}',
  buy_targets TEXT NOT NULL DEFAULT '{"kind":"all","ids":[]}',
  buy_qty INTEGER NOT NULL DEFAULT 1 CHECK (buy_qty >= 1),
  get_qty INTEGER NOT NULL DEFAULT 1 CHECK (get_qty >= 1),
  max_uses_per_order INTEGER CHECK (max_uses_per_order IS NULL OR max_uses_per_order >= 1),
  min_kind TEXT NOT NULL DEFAULT 'none' CHECK (min_kind IN ('none', 'amount', 'quantity')),
  min_value INTEGER NOT NULL DEFAULT 0 CHECK (min_value >= 0),
  usage_limit INTEGER CHECK (usage_limit IS NULL OR usage_limit >= 1),
  once_per_customer INTEGER NOT NULL DEFAULT 0 CHECK (once_per_customer IN (0, 1)),
  starts_at INTEGER NOT NULL,
  ends_at INTEGER,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK ((method = 'code') = (code IS NOT NULL))
);

-- One row per order that used a discount. Usage limits count the rows whose
-- order is not cancelled or expired, so an unpaid request that lapses gives
-- its use back. email_idx is the buyer email's blind index (core/seal.ts).
CREATE TABLE discount_redemptions (
  discount_id INTEGER NOT NULL REFERENCES discounts (id) ON DELETE CASCADE,
  order_id TEXT NOT NULL REFERENCES orders (id),
  email_idx TEXT,
  amount_cents INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (discount_id, order_id)
);
CREATE INDEX discount_redemptions_email ON discount_redemptions (discount_id, email_idx);

-- Same trick as stock_write_guard: a conditional redemption insert that
-- changed nothing (limit reached in a race) aborts the whole order batch.
CREATE TABLE discount_guard (sentinel INTEGER PRIMARY KEY CHECK (sentinel = 0));
CREATE TRIGGER discount_guard_abort BEFORE INSERT ON discount_guard FOR EACH ROW WHEN NEW.sentinel <> 0
BEGIN
  SELECT RAISE(ABORT, 'discount_unavailable');
END;

-- total_cents stays "what the pieces cost" and is now after the discount;
-- subtotal_cents is before it (NULL on older orders: equal to total_cents).
ALTER TABLE orders ADD COLUMN subtotal_cents INTEGER;
ALTER TABLE orders ADD COLUMN discount_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN discount_title TEXT;
ALTER TABLE orders ADD COLUMN free_shipping INTEGER NOT NULL DEFAULT 0;
