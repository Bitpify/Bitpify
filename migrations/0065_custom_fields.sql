-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Custom fields (core/customFields.ts): extra typed fields the owner defines for products and collections.
-- Additive only: a shop with no definitions looks and behaves as before.
-- key and type are permanent: to change either, delete the field and add it again (its values go with it).
CREATE TABLE custom_field_defs (
  resource TEXT NOT NULL CHECK (resource IN ('product', 'collection')),
  key TEXT NOT NULL CHECK (length(key) BETWEEN 1 AND 40 AND key NOT GLOB '*[^a-z0-9_]*' AND key GLOB '[a-z]*'),
  label TEXT NOT NULL CHECK (length(trim(label)) BETWEEN 1 AND 60),
  type TEXT NOT NULL CHECK (type IN ('text', 'long_text', 'number', 'yes_no', 'date', 'url')),
  show_on_page INTEGER NOT NULL DEFAULT 1 CHECK (show_on_page IN (0, 1)),
  position INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (resource, key)
);

-- One row per filled field: an empty value has no row. entity_id is the product slug or the collection handle.
-- value is the checked, canonical text (yes/no as '1'/'0', dates as YYYY-MM-DD).
CREATE TABLE custom_field_values (
  resource TEXT NOT NULL,
  entity_id TEXT NOT NULL CHECK (length(entity_id) BETWEEN 1 AND 80),
  key TEXT NOT NULL,
  value TEXT NOT NULL CHECK (length(value) BETWEEN 1 AND 5000),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (resource, entity_id, key),
  FOREIGN KEY (resource, key) REFERENCES custom_field_defs (resource, key) ON DELETE CASCADE
);
CREATE INDEX custom_field_values_key ON custom_field_values (resource, key);

-- A deleted product or collection takes its values with it, so a new one with the same address starts empty.
CREATE TRIGGER custom_fields_product_gone AFTER DELETE ON products
BEGIN DELETE FROM custom_field_values WHERE resource = 'product' AND entity_id = OLD.slug; END;
CREATE TRIGGER custom_fields_collection_gone AFTER DELETE ON collections
BEGIN DELETE FROM custom_field_values WHERE resource = 'collection' AND entity_id = OLD.handle; END;
