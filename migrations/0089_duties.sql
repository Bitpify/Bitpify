-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Import duties and taxes by delivery country (core/duties.ts), at percentages the owner enters. Additive: a country
-- without a row works as before.
-- mode: 'collect' charges them at checkout, 'notice' tells the buyer to pay them on delivery.
-- *_from_cents: only when the goods are worth more than this. on_shipping: the duty also counts the shipping price.
-- hs: JSON list of [HS code beginning, rate in basis points], for goods with a duty of their own.
CREATE TABLE duty_rules (
  country TEXT PRIMARY KEY CHECK (length(country) = 2),
  mode TEXT NOT NULL CHECK (mode IN ('collect', 'notice')),
  duty_bps INTEGER NOT NULL DEFAULT 0 CHECK (typeof(duty_bps) = 'integer' AND duty_bps BETWEEN 0 AND 30000),
  duty_from_cents INTEGER NOT NULL DEFAULT 0 CHECK (typeof(duty_from_cents) = 'integer' AND duty_from_cents >= 0),
  on_shipping INTEGER NOT NULL DEFAULT 0 CHECK (on_shipping IN (0, 1)),
  tax_bps INTEGER NOT NULL DEFAULT 0 CHECK (typeof(tax_bps) = 'integer' AND tax_bps BETWEEN 0 AND 10000),
  tax_from_cents INTEGER NOT NULL DEFAULT 0 CHECK (typeof(tax_from_cents) = 'integer' AND tax_from_cents >= 0),
  hs TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL
);

-- What an order was placed with. duty_cents is part of total_cents, like a tip. duty_terms: the rule and each product's
-- rate then (JSON), so a later change of the order is worked out the same way.
ALTER TABLE orders ADD COLUMN duty_cents INTEGER NOT NULL DEFAULT 0 CHECK (typeof(duty_cents) = 'integer' AND duty_cents >= 0);
ALTER TABLE orders ADD COLUMN duty_terms TEXT;
ALTER TABLE order_edits ADD COLUMN duty_cents INTEGER;
