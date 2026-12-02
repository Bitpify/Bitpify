-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Compare-at price (shown struck through next to the price), cost per item (admin only, for margin) and barcode.
-- Variants get their own compare-at price and barcode; the cost per item is set on the product.
ALTER TABLE products ADD COLUMN compare_at_cents INTEGER;
ALTER TABLE products ADD COLUMN cost_cents INTEGER;
ALTER TABLE products ADD COLUMN barcode TEXT NOT NULL DEFAULT '';
ALTER TABLE product_variants ADD COLUMN compare_at_cents INTEGER;
ALTER TABLE product_variants ADD COLUMN barcode TEXT NOT NULL DEFAULT '';
