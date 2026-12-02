-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Shipping zones and rates (Shopify: Settings → Shipping and delivery).
-- A zone is a set of countries (ISO 3166-1 alpha-2 codes, core/countries.ts),
-- or the rest of the world (countries = ["*"]), with one or more rates.
-- The buyer picks a rate at checkout; it pre-fills the invoice's shipping,
-- which staff can still change per order.
CREATE TABLE shipping_zones (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  countries TEXT NOT NULL DEFAULT '[]',
  position INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

-- min/max_subtotal_cents: the rate applies only when the order (after
-- discounts) is within this range, e.g. a free rate over 300.00.
CREATE TABLE shipping_rates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  zone_id INTEGER NOT NULL REFERENCES shipping_zones (id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  price_cents INTEGER NOT NULL CHECK (typeof(price_cents) = 'integer' AND price_cents >= 0),
  min_subtotal_cents INTEGER CHECK (min_subtotal_cents IS NULL OR min_subtotal_cents >= 0),
  max_subtotal_cents INTEGER CHECK (max_subtotal_cents IS NULL OR max_subtotal_cents >= 0),
  position INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX shipping_rates_zone ON shipping_rates (zone_id, position);

-- What the buyer picked at checkout (NULL on older orders).
ALTER TABLE orders ADD COLUMN shipping_rate TEXT;
ALTER TABLE orders ADD COLUMN shipping_quote_cents INTEGER;
