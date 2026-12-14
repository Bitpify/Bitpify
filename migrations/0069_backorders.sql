-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Backorders (src/core/backorders.ts). An item with a ship date keeps selling once its stock is used up.
-- Stock never goes below 0: the units a line could not take from stock are recorded on the line instead.

-- Per purchasable key (a product without variants, or one variant). NULL (the default): it sells from stock only.
ALTER TABLE stock ADD COLUMN backorder_date TEXT;

-- backorder_qty: units of the line that were not in stock when it was ordered (kept as the record).
-- backorder_owed: of those, the units still not taken from stock. The line holds quantity - backorder_owed.
-- backorder_date: the ship date the order was placed with (YYYY-MM-DD).
ALTER TABLE order_lines ADD COLUMN backorder_qty INTEGER NOT NULL DEFAULT 0
  CHECK (typeof(backorder_qty) = 'integer' AND backorder_qty >= 0 AND backorder_qty <= quantity);
ALTER TABLE order_lines ADD COLUMN backorder_owed INTEGER NOT NULL DEFAULT 0
  CHECK (typeof(backorder_owed) = 'integer' AND backorder_owed >= 0 AND backorder_owed <= backorder_qty);
ALTER TABLE order_lines ADD COLUMN backorder_date TEXT;

CREATE INDEX order_lines_backorder ON order_lines (slug) WHERE backorder_owed > 0;

-- A checkout batch inserts sentinel 1 when a line would be backordered and the buyer was not shown that ship date;
-- the trigger aborts the whole order (same trick as stock_write_guard).
CREATE TABLE backorder_guard (
  sentinel INTEGER PRIMARY KEY CHECK (sentinel = 0),
  slug TEXT
);
CREATE TRIGGER backorder_guard_abort
BEFORE INSERT ON backorder_guard
FOR EACH ROW
WHEN NEW.sentinel <> 0
BEGIN
  SELECT RAISE(ABORT, 'backorder_changed:' || COALESCE(NEW.slug, 'unknown'));
END;

-- New stock set aside for a waiting line. One insert moves the units: out of stock, off what the line is owed.
CREATE TABLE backorder_fills (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id TEXT NOT NULL REFERENCES orders (id),
  slug TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (typeof(quantity) = 'integer' AND quantity > 0),
  created_at INTEGER NOT NULL
);
CREATE TRIGGER backorder_fills_apply
AFTER INSERT ON backorder_fills
FOR EACH ROW
BEGIN
  -- The CHECK constraints (stock >= 0, owed >= 0) abort a fill that is too large.
  UPDATE stock SET qty = qty - NEW.quantity, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE slug = NEW.slug;
  UPDATE order_lines SET backorder_owed = backorder_owed - NEW.quantity WHERE order_id = NEW.order_id AND slug = NEW.slug;
  INSERT INTO cms_order_events (order_id, at, kind, author, message)
    VALUES (NEW.order_id, NEW.created_at, 'system', '', NEW.quantity || ' backordered unit(s) of ' || NEW.slug || ' now set aside from stock');
END;
