-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Quantity price breaks and wholesale prices (core/priceRules.ts). A rule is for everyone
-- (segment_id NULL) or for signed-in customers in one saved segment. A rule whose segment
-- was deleted applies to nobody.
CREATE TABLE price_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  segment_id TEXT,
  targets TEXT NOT NULL DEFAULT '{"kind":"all","ids":[]}',
  value_kind TEXT NOT NULL CHECK (value_kind IN ('percent', 'fixed')),
  tiers TEXT NOT NULL,
  min_order_cents INTEGER NOT NULL DEFAULT 0 CHECK (min_order_cents >= 0),
  allow_discounts INTEGER NOT NULL DEFAULT 1 CHECK (allow_discounts IN (0, 1)),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- What a price rule took off each order line, so an exchange credits a returned item with what was paid for it.
ALTER TABLE order_lines ADD COLUMN break_cents INTEGER NOT NULL DEFAULT 0 CHECK (break_cents >= 0);
