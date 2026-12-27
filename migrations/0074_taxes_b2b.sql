-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Tax classes, VAT per line and reverse charge for business buyers (src/core/orderTax.ts). Additive: orders from
-- before this keep NULL here and are shown from vat_rate_bps, vat_cents and vat_mode, exactly as before.

-- A tax class is a rate other than the standard one, such as "Reduced" or "Zero". NULL on a product: standard.
CREATE TABLE tax_classes (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 40),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  -- The rate in countries without a rate of their own in tax_class_rates. NULL: the country's standard rate.
  fallback_bps INTEGER CHECK (fallback_bps IS NULL OR fallback_bps BETWEEN 0 AND 10000),
  created_at INTEGER NOT NULL
);
CREATE TABLE tax_class_rates (
  class_id TEXT NOT NULL,
  country TEXT NOT NULL,
  rate_bps INTEGER NOT NULL CHECK (typeof(rate_bps) = 'integer' AND rate_bps BETWEEN 0 AND 10000),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (class_id, country)
);
ALTER TABLE products ADD COLUMN tax_class TEXT;

-- The country the VAT was worked out for (ISO code, '' when unknown) and its standard rate then. NULL: an order
-- from before this migration, or one sold without VAT.
ALTER TABLE orders ADD COLUMN vat_country TEXT;
ALTER TABLE orders ADD COLUMN vat_std_bps INTEGER;
-- 1: sold under reverse charge. vat_cents is 0, and vat_relief_cents is the VAT taken out of the goods' listed
-- prices (0 when prices are listed without VAT): total_cents is goods after discounts, less it, plus the tip.
ALTER TABLE orders ADD COLUMN vat_reverse INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN vat_relief_cents INTEGER NOT NULL DEFAULT 0;
-- Net and VAT per rate, goods and shipping together: [{"rate":1900,"net":10000,"vat":1900}, ...].
ALTER TABLE orders ADD COLUMN vat_bands TEXT;
-- The check of the buyer's VAT number as JSON: status, when, the VIES request date and consultation number, and the
-- shop's own number it was asked with. The buyer's number itself is only in buyer_pii (sealed).
ALTER TABLE orders ADD COLUMN vat_check TEXT;

-- The line's rate and its VAT. Under reverse charge that VAT was not charged (orders.vat_reverse).
ALTER TABLE order_lines ADD COLUMN vat_rate_bps INTEGER;
ALTER TABLE order_lines ADD COLUMN vat_cents INTEGER;

-- A waiting change of a paid order carries its VAT split (JSON), applied together with the lines.
ALTER TABLE order_edits ADD COLUMN tax TEXT;

-- Recent answers of the VIES service, so one checkout asks once (src/lib/vies.ts). The key is a keyed hash of the
-- number, never the number; rows go after a day. valid NULL: VIES could not answer.
CREATE TABLE vies_checks (
  key TEXT PRIMARY KEY,
  valid INTEGER,
  request_date TEXT NOT NULL DEFAULT '',
  request_id TEXT NOT NULL DEFAULT '',
  checked_at INTEGER NOT NULL
);
CREATE INDEX vies_checks_at ON vies_checks (checked_at);
