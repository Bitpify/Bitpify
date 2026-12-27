-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- International carriers (lib/parcels/). Additive: every column is empty or 0 by default, and nothing changes for a
-- shop that has not set one of these carriers up.

-- What customs asks about a product: its HS code (digits only) and the country it was made in (ISO code).
-- Only for customs papers; the storefront never shows them.
ALTER TABLE products ADD COLUMN hs_code TEXT;
ALTER TABLE products ADD COLUMN origin_country TEXT;

-- 1 = made in the carrier's test environment: not a real parcel, so it never touches the order or writes to the buyer.
ALTER TABLE shipping_labels ADD COLUMN test INTEGER NOT NULL DEFAULT 0 CHECK (test IN (0, 1));

-- Label and invoice files of carriers that hand them out only once. They show the buyer's name and address, so `data`
-- is sealed (lib/pii.ts), and they go when the label is closed, the order is erased, or after 30 days.
-- A large file is kept in parts, because a database value has a size limit.
CREATE TABLE shipping_label_files (
  label_id   INTEGER NOT NULL REFERENCES shipping_labels (id),
  kind       TEXT NOT NULL CHECK (kind IN ('label', 'invoice')),
  part       INTEGER NOT NULL,
  mime       TEXT NOT NULL,
  data       TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (label_id, kind, part)
);
CREATE INDEX shipping_label_files_created ON shipping_label_files (created_at);
