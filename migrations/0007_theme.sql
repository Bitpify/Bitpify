-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Theme editor (src/theme). One theme with a draft and a live copy, like a
-- Shopify theme being edited while the published one stays up.
-- json: a normalized Theme (src/theme/schema.ts), at most 200 kB.
CREATE TABLE theme (
  slot       TEXT PRIMARY KEY CHECK (slot IN ('draft', 'live')),
  json       TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT
);

-- Every published version, newest last; the editor can restore one into the draft.
CREATE TABLE theme_history (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  json         TEXT NOT NULL,
  published_at INTEGER NOT NULL,
  published_by TEXT
);
