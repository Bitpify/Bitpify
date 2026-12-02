-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Order tools (Shopify: edit order, returns).

-- Same trick as stock_write_guard: an edit batch inserts sentinel 1 when the
-- order is no longer editable (already invoiced, cancelled...), and the
-- trigger aborts the whole batch, stock moves included.
CREATE TABLE order_edit_guard (
  sentinel INTEGER PRIMARY KEY CHECK (sentinel = 0)
);
CREATE TRIGGER order_edit_guard_abort
BEFORE INSERT ON order_edit_guard
FOR EACH ROW
WHEN NEW.sentinel <> 0
BEGIN
  SELECT RAISE(ABORT, 'order_not_editable');
END;

-- Returns recorded on paid or shipped orders. lines: [{"slug","quantity"}].
-- The refund itself is made in BTCPay; refund_cents records how much.
CREATE TABLE order_returns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id TEXT NOT NULL REFERENCES orders (id),
  lines TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('changed_mind', 'damaged', 'wrong_item', 'not_as_described', 'other')),
  note TEXT NOT NULL DEFAULT '',
  restocked INTEGER NOT NULL DEFAULT 0 CHECK (restocked IN (0, 1)),
  refund_cents INTEGER NOT NULL DEFAULT 0 CHECK (typeof(refund_cents) = 'integer' AND refund_cents >= 0),
  author TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX order_returns_order ON order_returns (order_id);
