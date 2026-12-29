-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Transfers between stock locations that take time (src/lib/transfers.ts). While they are on the way, units are at no
-- location: they left one when the transfer was sent, and join the other when they are received there.
CREATE TABLE stock_transfers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  from_id INTEGER NOT NULL REFERENCES stock_locations (id),
  to_id INTEGER NOT NULL REFERENCES stock_locations (id),
  -- draft: being packed; sent: on the way; closed: nothing is on the way any more; cancelled: all of it went back.
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent', 'closed', 'cancelled')),
  tracking TEXT NOT NULL DEFAULT '',
  -- YYYY-MM-DD.
  expected_on TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  sent_at INTEGER,
  closed_at INTEGER,
  CHECK (from_id <> to_id)
);
CREATE INDEX stock_transfers_status ON stock_transfers (status, id);

CREATE TABLE stock_transfer_lines (
  transfer_id INTEGER NOT NULL REFERENCES stock_transfers (id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  qty INTEGER NOT NULL CHECK (typeof(qty) = 'integer' AND qty BETWEEN 1 AND 100000),
  received INTEGER NOT NULL DEFAULT 0,
  -- Went back to where they came from. What is neither received nor returned when the transfer is closed was lost.
  returned INTEGER NOT NULL DEFAULT 0,
  position INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (transfer_id, slug),
  CONSTRAINT transfer_too_many CHECK (received >= 0 AND returned >= 0 AND received + returned <= qty)
);
CREATE INDEX stock_transfer_lines_slug ON stock_transfer_lines (slug);

CREATE TABLE stock_transfer_receipts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  transfer_id INTEGER NOT NULL REFERENCES stock_transfers (id),
  -- Made with the form, so sending it twice counts once.
  token TEXT NOT NULL UNIQUE,
  at INTEGER NOT NULL,
  by TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  -- What came, as JSON: [{"slug", "qty"}].
  items TEXT NOT NULL
);
CREATE INDEX stock_transfer_receipts_transfer ON stock_transfer_receipts (transfer_id, id);

-- The three movements, each in the statement that says it happened, so neither can happen without the other.
CREATE TRIGGER stock_transfers_send
AFTER UPDATE OF status ON stock_transfers
WHEN NEW.status = 'sent' AND OLD.status = 'draft'
BEGIN
  INSERT INTO stock_moves (slug, location_id, units) SELECT slug, NEW.from_id, -qty FROM stock_transfer_lines WHERE transfer_id = NEW.id;
END;
CREATE TRIGGER stock_transfers_receive
BEFORE INSERT ON stock_transfer_receipts
BEGIN
  SELECT RAISE(ABORT, 'transfer_not_open') WHERE NOT EXISTS (SELECT 1 FROM stock_transfers WHERE id = NEW.transfer_id AND status = 'sent');
  -- Only items of this transfer, each once: anything else would be units from nowhere.
  SELECT RAISE(ABORT, 'transfer_bad_item') WHERE (SELECT COUNT(*) <> COUNT(DISTINCT json_extract(value, '$.slug')) FROM json_each(NEW.items))
    OR EXISTS (SELECT 1 FROM json_each(NEW.items) j WHERE json_type(j.value, '$.qty') IS NOT 'integer' OR json_extract(j.value, '$.qty') < 1
         OR NOT EXISTS (SELECT 1 FROM stock_transfer_lines l WHERE l.transfer_id = NEW.transfer_id AND l.slug = json_extract(j.value, '$.slug')));
  UPDATE stock_transfer_lines SET received = received + (SELECT json_extract(value, '$.qty') FROM json_each(NEW.items) WHERE json_extract(value, '$.slug') = stock_transfer_lines.slug)
   WHERE transfer_id = NEW.transfer_id AND slug IN (SELECT json_extract(value, '$.slug') FROM json_each(NEW.items));
  INSERT INTO stock_moves (slug, location_id, units)
    SELECT json_extract(j.value, '$.slug'), t.to_id, json_extract(j.value, '$.qty') FROM json_each(NEW.items) j, stock_transfers t WHERE t.id = NEW.transfer_id;
END;
-- Cancelled: what is still on the way goes back.
CREATE TRIGGER stock_transfers_back
AFTER UPDATE OF status ON stock_transfers
WHEN NEW.status = 'cancelled' AND OLD.status = 'sent'
BEGIN
  INSERT INTO stock_moves (slug, location_id, units) SELECT slug, NEW.from_id, qty - received - returned FROM stock_transfer_lines WHERE transfer_id = NEW.id AND qty > received + returned;
  UPDATE stock_transfer_lines SET returned = qty - received WHERE transfer_id = NEW.id;
END;

-- Units between two locations, by item.
CREATE VIEW units_moving AS
  SELECT l.slug AS slug, SUM(l.qty - l.received - l.returned) AS units
    FROM stock_transfer_lines l JOIN stock_transfers t ON t.id = l.transfer_id WHERE t.status = 'sent' GROUP BY l.slug;

-- 0092, with the units that are on the way between two locations.
DROP VIEW units_held;
CREATE VIEW units_held AS
  SELECT s.slug AS slug,
         COALESCE((SELECT SUM(v.qty) FROM stock_levels v WHERE v.slug = s.slug), s.qty)
         + COALESCE((SELECT SUM(l.qty - l.received - l.returned) FROM stock_transfer_lines l JOIN stock_transfers t ON t.id = l.transfer_id WHERE l.slug = s.slug AND t.status = 'sent'), 0)
         + COALESCE((SELECT SUM(l.quantity - l.backorder_owed) FROM order_lines l JOIN orders o ON o.id = l.order_id
                      WHERE l.slug = s.slug AND o.status IN ('reserved', 'awaiting_payment')
                        AND NOT EXISTS (SELECT 1 FROM order_line_components c WHERE c.order_id = l.order_id AND c.line_slug = l.slug)), 0)
         + COALESCE((SELECT SUM(c.quantity * l.quantity) FROM order_line_components c JOIN order_lines l ON l.order_id = c.order_id AND l.slug = c.line_slug
                      JOIN orders o ON o.id = c.order_id WHERE c.slug = s.slug AND o.status IN ('reserved', 'awaiting_payment')), 0) AS units
    FROM stock s;
