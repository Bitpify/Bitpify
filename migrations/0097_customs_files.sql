-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- DHL Parcel Germany gives a customs declaration (CN23) next to the label, and the shop makes the commercial invoice:
-- a third kind of file. SQLite can't change a CHECK, so the table is made again with the same rows.
CREATE TABLE shipping_label_files_new (
  label_id   INTEGER NOT NULL REFERENCES shipping_labels (id),
  kind       TEXT NOT NULL CHECK (kind IN ('label', 'invoice', 'customs')),
  part       INTEGER NOT NULL,
  mime       TEXT NOT NULL,
  data       TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (label_id, kind, part)
);
INSERT INTO shipping_label_files_new (label_id, kind, part, mime, data, created_at) SELECT label_id, kind, part, mime, data, created_at FROM shipping_label_files;
DROP TABLE shipping_label_files;
ALTER TABLE shipping_label_files_new RENAME TO shipping_label_files;
CREATE INDEX shipping_label_files_created ON shipping_label_files (created_at);
