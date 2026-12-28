-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Quantity rules (core/quantityRules.ts). Additive: every product starts with none, and is sold as before.
--
-- min_qty: the fewest of one item (a product, or one of its variants) a buyer can order.
-- qty_step: the case size: only multiples of it are sold.
-- max_qty: the most per order, in place of the shop's own limit (Settings → Order limits). NULL: that limit.
ALTER TABLE products ADD COLUMN min_qty INTEGER NOT NULL DEFAULT 1 CHECK (typeof(min_qty) = 'integer' AND min_qty BETWEEN 1 AND 10000);
ALTER TABLE products ADD COLUMN qty_step INTEGER NOT NULL DEFAULT 1 CHECK (typeof(qty_step) = 'integer' AND qty_step BETWEEN 1 AND 10000);
ALTER TABLE products ADD COLUMN max_qty INTEGER CHECK (max_qty IS NULL OR (typeof(max_qty) = 'integer' AND max_qty BETWEEN 1 AND 10000));
