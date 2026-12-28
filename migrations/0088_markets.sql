-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Markets (core/market.ts, lib/markets.ts): prices, and the currency they show in, by country. Additive: a shop without
-- markets works as before, and orders stay in the store currency either way.

-- countries: JSON list of codes, or ["*"] for every country no other market names.
-- own_rate: units of `currency` for 1 of the store currency, set by hand. NULL: the daily rate (fx_rates).
-- percent: added to the normal prices, or taken off when negative. rounding: how a converted price is tidied.
CREATE TABLE markets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 60),
  countries TEXT NOT NULL DEFAULT '[]',
  currency TEXT NOT NULL CHECK (length(currency) = 3),
  own_rate REAL CHECK (own_rate IS NULL OR own_rate > 0),
  percent INTEGER NOT NULL DEFAULT 0 CHECK (typeof(percent) = 'integer' AND percent BETWEEN -90 AND 300),
  rounding TEXT NOT NULL DEFAULT '' CHECK (rounding IN ('', 'whole', '99', '95', 'five', 'ten')),
  active INTEGER NOT NULL DEFAULT 0 CHECK (active IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- A price of its own for one item in a market, in hundredths of the market's currency. item_key is a stock key.
-- `currency` is the market's when it was typed: when the market changes its currency, the price no longer counts.
CREATE TABLE market_items (
  market_id INTEGER NOT NULL REFERENCES markets (id) ON DELETE CASCADE,
  item_key TEXT NOT NULL,
  product_slug TEXT NOT NULL REFERENCES products (slug) ON DELETE CASCADE,
  price INTEGER NOT NULL CHECK (typeof(price) = 'integer' AND price > 0),
  currency TEXT NOT NULL CHECK (length(currency) = 3),
  PRIMARY KEY (market_id, item_key)
);
CREATE INDEX market_items_product ON market_items (product_slug);

-- Daily reference rates: units per 1 EUR, and the day they are for (lib/fx.ts).
CREATE TABLE fx_rates (
  currency TEXT PRIMARY KEY CHECK (length(currency) = 3),
  per_eur REAL NOT NULL CHECK (per_eur > 0),
  day TEXT NOT NULL,
  fetched_at INTEGER NOT NULL
);

-- What the buyer saw, on an order placed in a market with another currency: the currency, its rate that day, and the
-- amounts as shown (JSON pairs [store cents, shown hundredths]) where the plain conversion would differ.
ALTER TABLE orders ADD COLUMN buyer_currency TEXT CHECK (buyer_currency IS NULL OR length(buyer_currency) = 3);
ALTER TABLE orders ADD COLUMN buyer_rate REAL CHECK (buyer_rate IS NULL OR buyer_rate > 0);
ALTER TABLE orders ADD COLUMN buyer_shown TEXT;
ALTER TABLE orders ADD COLUMN market_id INTEGER;
