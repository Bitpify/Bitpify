-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Saved order views: a named tab + tag filter that staff can open in one click.
-- The search text is not stored on purpose (it can be a buyer's email address).
CREATE TABLE order_views (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 40),
  tab TEXT NOT NULL DEFAULT 'all',
  tag TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
