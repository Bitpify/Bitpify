-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- What the owner, their own programs and their apps add to checkout (core/checkoutParts.ts, docs/checkout-blocks.md):
-- texts, questions and tick boxes on the page, and rules that stop an order or hide a delivery option. Declared, never
-- code. Answers are not here: they are sealed with the buyer's details of the order. Adds only.
CREATE TABLE checkout_parts (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id     TEXT REFERENCES apps (id) ON DELETE CASCADE,  -- the app that added it; it goes when the app does
  ext_id     TEXT,                                          -- its name in the program that added it; NULL: made in the admin
  kind       TEXT NOT NULL CHECK (kind IN ('text', 'question', 'tick', 'stop', 'hide')),
  content    TEXT NOT NULL,                                 -- JSON, by kind
  conditions TEXT NOT NULL DEFAULT '{}',                    -- JSON; {} is always
  pending    TEXT,                                          -- of an app: what it wants it to say now, until an owner says yes
  position   INTEGER NOT NULL DEFAULT 0,
  enabled    INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX checkout_parts_ext ON checkout_parts (COALESCE(app_id, ''), ext_id) WHERE ext_id IS NOT NULL;
