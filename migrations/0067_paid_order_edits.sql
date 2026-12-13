-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Changes to the items of a paid, unshipped order (src/lib/orderEdits.ts). A change that costs more waits here as
-- 'pending' until the invoice for the difference is paid; the order's own lines are untouched until then.
CREATE TABLE order_edits (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders (id),
  status TEXT NOT NULL CHECK (status IN ('pending', 'applied', 'cancelled', 'expired')),
  -- The order's lines after the change (JSON), and the extra units it holds in stock until then.
  lines TEXT NOT NULL,
  held TEXT NOT NULL DEFAULT '[]',
  -- The order's totals after the change. value_cents: what it is then worth, shipping and VAT included.
  subtotal_cents INTEGER NOT NULL,
  discount_cents INTEGER NOT NULL,
  discount_lines TEXT,
  total_cents INTEGER NOT NULL,
  vat_cents INTEGER,
  value_cents INTEGER NOT NULL CHECK (typeof(value_cents) = 'integer' AND value_cents >= 0),
  -- What was paid before the change, and what has to be paid for it (0: nothing).
  paid_before_cents INTEGER NOT NULL CHECK (typeof(paid_before_cents) = 'integer' AND paid_before_cents >= 0),
  due_cents INTEGER NOT NULL CHECK (typeof(due_cents) = 'integer' AND due_cents >= 0),
  -- The invoice for the difference.
  invoice_id TEXT,
  checkout_link TEXT,
  connection TEXT,
  invoice_status TEXT,
  invoice_checked_at INTEGER,
  summary TEXT NOT NULL DEFAULT '',
  author TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  closed_at INTEGER
);
CREATE INDEX order_edits_order ON order_edits (order_id);
CREATE UNIQUE INDEX order_edits_pending ON order_edits (order_id) WHERE status = 'pending';
CREATE UNIQUE INDEX order_edits_invoice ON order_edits (invoice_id) WHERE invoice_id IS NOT NULL;

-- A change batch inserts sentinel 1 when the order is no longer what the preview showed; this aborts the whole batch.
CREATE TABLE order_change_guard (
  sentinel INTEGER PRIMARY KEY CHECK (sentinel = 0)
);
CREATE TRIGGER order_change_guard_abort
BEFORE INSERT ON order_change_guard
FOR EACH ROW
WHEN NEW.sentinel <> 0
BEGIN
  SELECT RAISE(ABORT, 'order_change_conflict');
END;

-- While a change waits for payment the order stays paid and unshipped, and nothing is returned or refunded on it,
-- whichever code path tries.
CREATE TRIGGER order_edits_hold_status
BEFORE UPDATE OF status ON orders
WHEN OLD.status = 'paid' AND NEW.status <> 'paid'
BEGIN
  SELECT RAISE(ABORT, 'order_change_pending') WHERE EXISTS (SELECT 1 FROM order_edits WHERE order_id = OLD.id AND status = 'pending');
END;
CREATE TRIGGER order_edits_hold_shipments
BEFORE INSERT ON order_shipments
BEGIN
  SELECT RAISE(ABORT, 'order_change_pending') WHERE EXISTS (SELECT 1 FROM order_edits WHERE order_id = NEW.order_id AND status = 'pending');
END;
CREATE TRIGGER order_edits_hold_returns
BEFORE INSERT ON order_returns
BEGIN
  SELECT RAISE(ABORT, 'order_change_pending') WHERE EXISTS (SELECT 1 FROM order_edits WHERE order_id = NEW.order_id AND status = 'pending');
END;
CREATE TRIGGER order_edits_hold_refunds
BEFORE INSERT ON order_refunds
BEGIN
  SELECT RAISE(ABORT, 'order_change_pending') WHERE EXISTS (SELECT 1 FROM order_edits WHERE order_id = NEW.order_id AND status = 'pending');
END;

-- A stock row whose units a waiting change holds is kept (order_lines will point to it).
CREATE TRIGGER order_edits_keep_stock
BEFORE DELETE ON stock
WHEN EXISTS (SELECT 1 FROM order_edits e, json_each(e.held) j WHERE e.status = 'pending' AND json_extract(j.value, '$.slug') = OLD.slug)
BEGIN
  SELECT RAISE(IGNORE);
END;
