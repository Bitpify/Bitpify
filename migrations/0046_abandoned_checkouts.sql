-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Abandoned checkouts (Orders → Abandoned checkouts): a checkout where the
-- shopper entered an email but did not send the order. The browser keeps a
-- random token; only its hash is stored. Email and name are sealed like
-- order data, with a blind index for matching. Not completed rows are
-- deleted after 30 days (lib/retention.ts).
CREATE TABLE checkouts (
  id              TEXT PRIMARY KEY,
  token_hash      TEXT NOT NULL UNIQUE,
  email_idx       TEXT,
  pii             TEXT,
  country         TEXT,
  lines           TEXT NOT NULL,
  item_count      INTEGER NOT NULL DEFAULT 0,
  subtotal_cents  INTEGER NOT NULL DEFAULT 0,
  discount_code   TEXT,
  customer_id     TEXT,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  completed_at    INTEGER,
  order_id        TEXT,
  recovery_hash   TEXT,
  recovery_sent_at INTEGER,
  recovery_count  INTEGER NOT NULL DEFAULT 0,
  recovered       INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX checkouts_by_update ON checkouts(completed_at, updated_at);
CREATE INDEX checkouts_by_email ON checkouts(email_idx);
CREATE INDEX checkouts_by_recovery ON checkouts(recovery_hash);

-- Bitpify Email automation "abandoned": one reminder per abandoned checkout,
-- `hours` after the shopper left, to everyone who left an email at checkout
-- or only to subscribers (`audience`). SQLite can't change a CHECK in place,
-- so the automations table is rebuilt with the new key and columns.
CREATE TABLE cms_email_automations_new (
  key        TEXT PRIMARY KEY CHECK (key IN ('welcome','winback','abandoned')),
  enabled    INTEGER NOT NULL DEFAULT 0,
  subject    TEXT NOT NULL,
  preheader  TEXT NOT NULL DEFAULT '',
  blocks     TEXT NOT NULL,
  days       INTEGER NOT NULL DEFAULT 90 CHECK (days BETWEEN 14 AND 730),
  hours      INTEGER NOT NULL DEFAULT 10 CHECK (hours BETWEEN 1 AND 72),
  audience   TEXT NOT NULL DEFAULT 'everyone' CHECK (audience IN ('everyone','subscribers')),
  enabled_at INTEGER,
  sent_count INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
INSERT INTO cms_email_automations_new (key, enabled, subject, preheader, blocks, days, enabled_at, sent_count, updated_at)
  SELECT key, enabled, subject, preheader, blocks, days, enabled_at, sent_count, updated_at FROM cms_email_automations;
DROP TABLE cms_email_automations;
ALTER TABLE cms_email_automations_new RENAME TO cms_email_automations;
