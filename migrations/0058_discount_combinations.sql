-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Stacking discounts (core/discounts.ts). Each discount says which other
-- classes it may combine with: product (amount off products, buy X get Y),
-- order, shipping. Two discounts apply together only when each allows the
-- other's class.
ALTER TABLE discounts ADD COLUMN combines_product INTEGER NOT NULL DEFAULT 0 CHECK (combines_product IN (0, 1));
ALTER TABLE discounts ADD COLUMN combines_order INTEGER NOT NULL DEFAULT 0 CHECK (combines_order IN (0, 1));
ALTER TABLE discounts ADD COLUMN combines_shipping INTEGER NOT NULL DEFAULT 0 CHECK (combines_shipping IN (0, 1));

-- Discounts that already exist keep behaving as before: one amount discount,
-- plus free shipping.
UPDATE discounts SET combines_shipping = 1 WHERE type <> 'shipping';
UPDATE discounts SET combines_product = 1, combines_order = 1 WHERE type = 'shipping';

-- Every discount an order got, as it was then: JSON
-- [{"id", "title", "code", "amountCents", "freeShipping"}]. The amounts add up
-- to discount_cents. NULL on older orders (discount_title / discount_cents).
ALTER TABLE orders ADD COLUMN discount_lines TEXT;
