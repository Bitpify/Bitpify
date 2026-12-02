-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- A product can be priced in BTC instead of the store currency.
-- price_unit = 'btc': products.price_cents / compare_at_cents and the
-- product's product_variants.price_cents / compare_at_cents hold satoshis.
-- The shop converts them to the store currency at the current BTC rate.
-- cost_cents stays in the store currency.
ALTER TABLE products ADD COLUMN price_unit TEXT NOT NULL DEFAULT 'fiat' CHECK (price_unit IN ('fiat', 'btc'));
