-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Pre-orders: a product with a pre-order note is sold ahead of shipping ("Ships in March 2027").
-- The order keeps the note it was placed with, so changing the product later does not rewrite old orders.
ALTER TABLE products ADD COLUMN preorder_note TEXT NOT NULL DEFAULT '';
ALTER TABLE cms_order_meta ADD COLUMN preorder_note TEXT NOT NULL DEFAULT '';
