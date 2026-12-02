-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- What staff changed (products, discounts, collections, pages, shipping, theme, settings...): ids and handles only, no customer data.
CREATE TABLE cms_activity (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  at       INTEGER NOT NULL,
  admin_id TEXT NOT NULL,
  admin    TEXT NOT NULL,
  what     TEXT NOT NULL
);
CREATE INDEX cms_activity_at ON cms_activity(at);
