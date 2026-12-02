-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Per-country VAT, with tax-inclusive prices (0020).
--
-- Prices already contain the tax: the listed cents ARE the gross, so VAT
-- changes no total anywhere — it is extracted and shown. Rates are basis
-- points (1900 = 19%, 550 = 5.5%); a country without a row is untaxed.
CREATE TABLE tax_rates (
  country TEXT PRIMARY KEY CHECK (country GLOB '[A-Z][A-Z]'),
  rate_bps INTEGER NOT NULL CHECK (rate_bps BETWEEN 0 AND 10000),
  updated_at INTEGER NOT NULL
);

-- What the order itself carries: the rate at order time and the VAT included
-- in its invoiced shape (goods after discounts + shipping). Stored so later
-- rate changes never rewrite past receipts. NULL/0: untaxed order.
-- vat_mode: 'inclusive' (prices contained the tax) or 'exclusive' (pre-tax
-- prices, the invoice added it), so a receipt renders the way it was sold.
ALTER TABLE orders ADD COLUMN vat_rate_bps INTEGER;
ALTER TABLE orders ADD COLUMN vat_cents INTEGER;
ALTER TABLE orders ADD COLUMN vat_mode TEXT;
