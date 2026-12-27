-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Point of sale (src/lib/pos.ts). One row per counter sale, written in the batch that reserves its order
-- (orders.channel = 'pos'). No buyer data: a customer's email or a note is sealed in the order, like any other.
CREATE TABLE pos_sales (
  order_id TEXT PRIMARY KEY REFERENCES orders (id),
  -- Made by the till for each sale. Unique, so a second tap or a retried request can never make a second order.
  client_key TEXT NOT NULL UNIQUE,
  -- What that key was used for (items, codes, tip, location), so a reused key with another cart is refused.
  cart_sha256 TEXT NOT NULL,
  -- Who sold it (cms_admins.id) and where (NULL: the shop has no locations).
  admin_id TEXT NOT NULL,
  location_id INTEGER,
  created_at INTEGER NOT NULL,
  -- Last look for money on the invoice of a sale that was cancelled or expired.
  closed_checked_at INTEGER
);
CREATE INDEX pos_sales_created ON pos_sales (created_at);
