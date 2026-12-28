-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- What the shop buys (src/lib/purchases.ts, docs/purchasing.md): suppliers, purchase orders and what arrived.
CREATE TABLE suppliers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
  contact TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  -- For staff: account number, terms.
  note TEXT NOT NULL DEFAULT '',
  currency TEXT NOT NULL CHECK (length(currency) = 3),
  archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
  created_at INTEGER NOT NULL
);

CREATE TABLE purchase_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  supplier_id INTEGER NOT NULL REFERENCES suppliers (id),
  -- draft: being written; ordered: waiting for goods; closed: nothing more comes; cancelled: nothing ever came.
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'ordered', 'closed', 'cancelled')),
  -- Where the goods go. NULL: the shop has no locations.
  location_id INTEGER REFERENCES stock_locations (id),
  currency TEXT NOT NULL CHECK (length(currency) = 3),
  -- Units of the store currency for 1 of `currency`. NULL: not known yet; asked for before it is ordered.
  rate REAL CHECK (rate IS NULL OR rate > 0),
  -- The supplier's own number for it.
  reference TEXT NOT NULL DEFAULT '',
  deliver_to TEXT NOT NULL DEFAULT '',
  -- To the supplier.
  message TEXT NOT NULL DEFAULT '',
  -- For staff.
  note TEXT NOT NULL DEFAULT '',
  tracking TEXT NOT NULL DEFAULT '',
  -- YYYY-MM-DD.
  expected_on TEXT,
  -- Freight and fees on the supplier's invoice, in `currency`; customs and other costs in the store currency. Hundredths.
  freight_cents INTEGER NOT NULL DEFAULT 0 CHECK (typeof(freight_cents) = 'integer' AND freight_cents >= 0),
  other_cents INTEGER NOT NULL DEFAULT 0 CHECK (typeof(other_cents) = 'integer' AND other_cents >= 0),
  created_at INTEGER NOT NULL,
  ordered_at INTEGER,
  emailed_at INTEGER,
  closed_at INTEGER
);
CREATE INDEX purchase_orders_status ON purchase_orders (status, id);
CREATE INDEX purchase_orders_supplier ON purchase_orders (supplier_id, id);

CREATE TABLE purchase_lines (
  po_id INTEGER NOT NULL REFERENCES purchase_orders (id) ON DELETE CASCADE,
  -- A stock key: a product, or one of its variants.
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  supplier_sku TEXT NOT NULL DEFAULT '',
  qty INTEGER NOT NULL CHECK (typeof(qty) = 'integer' AND qty BETWEEN 1 AND 100000),
  -- Hundredths of the order's currency. NULL: not known; the item's cost then stays as it is.
  unit_cents INTEGER CHECK (unit_cents IS NULL OR (typeof(unit_cents) = 'integer' AND unit_cents >= 0)),
  received INTEGER NOT NULL DEFAULT 0 CHECK (typeof(received) = 'integer' AND received >= 0),
  position INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (po_id, slug)
);
CREATE INDEX purchase_lines_slug ON purchase_lines (slug);

-- Each time goods arrived.
CREATE TABLE purchase_receipts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  po_id INTEGER NOT NULL REFERENCES purchase_orders (id),
  -- Made with the form, so sending it twice counts once.
  token TEXT NOT NULL UNIQUE,
  at INTEGER NOT NULL,
  by TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT ''
);
CREATE INDEX purchase_receipts_po ON purchase_receipts (po_id, id);
CREATE TABLE purchase_receipt_lines (
  receipt_id INTEGER NOT NULL REFERENCES purchase_receipts (id),
  slug TEXT NOT NULL,
  qty INTEGER NOT NULL CHECK (typeof(qty) = 'integer' AND qty > 0),
  -- What one unit cost, with its share of freight and customs, in the store currency.
  cost_cents INTEGER,
  PRIMARY KEY (receipt_id, slug)
);

-- Goods are only received on an order that waits for some.
CREATE TRIGGER purchase_receipts_open
BEFORE INSERT ON purchase_receipts
WHEN NOT EXISTS (SELECT 1 FROM purchase_orders WHERE id = NEW.po_id AND status = 'ordered')
BEGIN
  SELECT RAISE(ABORT, 'purchase_not_open');
END;

-- Units of an item the shop holds: in stock at every location, and set aside for orders that are not paid yet (a paid
-- order has its own cost already). What a new purchase is averaged with.
CREATE VIEW units_held AS
  SELECT s.slug AS slug,
         COALESCE((SELECT SUM(v.qty) FROM stock_levels v WHERE v.slug = s.slug), s.qty)
         + COALESCE((SELECT SUM(l.quantity - l.backorder_owed) FROM order_lines l JOIN orders o ON o.id = l.order_id
                      WHERE l.slug = s.slug AND o.status IN ('reserved', 'awaiting_payment')
                        AND NOT EXISTS (SELECT 1 FROM order_line_components c WHERE c.order_id = l.order_id AND c.line_slug = l.slug)), 0)
         + COALESCE((SELECT SUM(c.quantity * l.quantity) FROM order_line_components c JOIN order_lines l ON l.order_id = c.order_id AND l.slug = c.line_slug
                      JOIN orders o ON o.id = c.order_id WHERE c.slug = s.slug AND o.status IN ('reserved', 'awaiting_payment')), 0) AS units
    FROM stock s;
