-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Pay what you want (core/pwyw.ts). Additive only: every new column is nullable or has a default,
-- so existing products stay fixed-price and existing orders keep their totals.

-- A product can let the buyer name the price. products.price_cents is then the minimum (in the product's
-- price unit: minor units of the store currency, or sats when price_unit = 'btc'); pwyw_suggested is the
-- amount the product page starts with and pwyw_max the most a buyer may enter (NULL: the built-in ceiling).
ALTER TABLE products ADD COLUMN pwyw INTEGER NOT NULL DEFAULT 0 CHECK (pwyw IN (0, 1));
ALTER TABLE products ADD COLUMN pwyw_suggested INTEGER;
ALTER TABLE products ADD COLUMN pwyw_max INTEGER;

-- What the buyer chose for a line, in the product's price unit, and the bounds it was checked against when the
-- order was placed. unit_price_cents stays the store-currency price the order is invoiced at. NULL on every
-- fixed-price line.
ALTER TABLE order_lines ADD COLUMN chosen_amount INTEGER;
ALTER TABLE order_lines ADD COLUMN chosen_unit TEXT CHECK (chosen_unit IS NULL OR chosen_unit IN ('fiat', 'btc'));
ALTER TABLE order_lines ADD COLUMN chosen_min INTEGER;
ALTER TABLE order_lines ADD COLUMN chosen_max INTEGER;

-- A tip at checkout, in minor units of the store currency. orders.total_cents includes it (goods after discounts,
-- plus the tip); shipping and VAT never apply to it. tip_max_pct is the cap the shop had when the order was placed.
ALTER TABLE orders ADD COLUMN tip_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN tip_max_pct INTEGER;

-- Aborts an order whose pay-what-you-want terms changed between the price check and the insert (same pattern as
-- stock_write_guard and discount_guard): the checkout statement inserts here when the product no longer accepts
-- the amount, and the whole batch rolls back.
CREATE TABLE pwyw_guard (sentinel INTEGER PRIMARY KEY CHECK (sentinel = 0));
CREATE TRIGGER pwyw_guard_abort BEFORE INSERT ON pwyw_guard FOR EACH ROW WHEN NEW.sentinel <> 0
BEGIN
  SELECT RAISE(ABORT, 'pwyw_changed');
END;
