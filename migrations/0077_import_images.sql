-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Product images waiting to be copied from the web after an import (Admin → Import). One row per product and image
-- address; a copied row stays, so importing the same file again downloads nothing. No personal data.
CREATE TABLE import_images (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  product_slug    TEXT NOT NULL,
  url             TEXT NOT NULL,
  -- Option values (JSON array of arrays) of the variants that show this image.
  variant_options TEXT NOT NULL DEFAULT '[]',
  status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','fetching','done','failed')),
  error           TEXT NOT NULL DEFAULT '',
  claimed_at      INTEGER NOT NULL DEFAULT 0,
  created_at      INTEGER NOT NULL,
  UNIQUE (product_slug, url)
);
CREATE INDEX import_images_status ON import_images(status, id);
