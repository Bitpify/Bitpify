-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Product weights and weight-based shipping rates (0021).
--
-- weight_g: the product's weight in grams, as Shopify stores it. NULL = not
-- weighed: the product counts as 0 g toward the weight brackets.
ALTER TABLE products ADD COLUMN weight_g INTEGER CHECK (
  weight_g IS NULL OR (typeof(weight_g) = 'integer' AND weight_g >= 0)
);

-- A rate can be limited to a weight range, mirroring the order-value range:
-- e.g. "Standard up to 500 g", "Heavy over 500 g". Variants inherit their
-- product's weight.
ALTER TABLE shipping_rates ADD COLUMN min_weight_g INTEGER CHECK (
  min_weight_g IS NULL OR (typeof(min_weight_g) = 'integer' AND min_weight_g >= 0)
);
ALTER TABLE shipping_rates ADD COLUMN max_weight_g INTEGER CHECK (
  max_weight_g IS NULL OR (typeof(max_weight_g) = 'integer' AND max_weight_g >= 0)
);
