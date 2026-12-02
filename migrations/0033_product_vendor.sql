-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- A product's vendor (brand or maker), like Shopify's. Shown on the product page, in search and in structured data.
ALTER TABLE products ADD COLUMN vendor TEXT NOT NULL DEFAULT '';
