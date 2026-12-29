-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Rules that run by themselves (src/core/rules.ts, src/lib/rules.ts): when something happens, and every condition holds,
-- email staff or tag the order or its customer.
CREATE TABLE auto_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  event TEXT NOT NULL,
  -- JSON. Conditions and actions as core/rules.ts reads them.
  conditions TEXT NOT NULL DEFAULT '{}',
  actions TEXT NOT NULL DEFAULT '{}',
  -- event 'stock.low': when what is for sale of an item falls to this number or below.
  stock_at INTEGER CHECK (stock_at IS NULL OR (typeof(stock_at) = 'integer' AND stock_at >= 0)),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  runs INTEGER NOT NULL DEFAULT 0,
  last_run_at INTEGER,
  last_error TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX auto_rules_event ON auto_rules (event) WHERE enabled = 1;

-- What happened and is not dealt with yet; the every-minute job works through it. `ref`: an order id or a stock key.
CREATE TABLE rule_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rule_id INTEGER NOT NULL REFERENCES auto_rules (id) ON DELETE CASCADE,
  ref TEXT NOT NULL,
  at INTEGER NOT NULL,
  lease_until INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  UNIQUE (rule_id, ref)
);

-- In the database, so it sees every way an item runs low: sales, the till, files, the Admin API, transfers, counts by hand.
CREATE TRIGGER stock_low_rules
AFTER UPDATE OF qty ON stock
WHEN NEW.qty < OLD.qty AND EXISTS (SELECT 1 FROM auto_rules r WHERE r.enabled = 1 AND r.event = 'stock.low' AND OLD.qty > r.stock_at AND NEW.qty <= r.stock_at)
BEGIN
  INSERT OR IGNORE INTO rule_events (rule_id, ref, at)
    SELECT r.id, NEW.slug, CAST(strftime('%s', 'now') AS INTEGER) * 1000 FROM auto_rules r
     WHERE r.enabled = 1 AND r.event = 'stock.low' AND OLD.qty > r.stock_at AND NEW.qty <= r.stock_at;
END;
