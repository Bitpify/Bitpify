-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Pre-order deposits (core/deposits.ts, lib/balances.ts): the buyer pays part of a pre-order at checkout and the rest
-- later, on a second Bitcoin invoice. Additive: no product takes a deposit until one is set, and no order changes.

-- Percent of a pre-order item's price paid at checkout; 0: all of it.
ALTER TABLE products ADD COLUMN deposit_pct INTEGER NOT NULL DEFAULT 0 CHECK (typeof(deposit_pct) = 'integer' AND deposit_pct BETWEEN 0 AND 99);

-- What the first payment is for, on an order paid in two. NULL: paid at once, as before.
ALTER TABLE orders ADD COLUMN deposit_cents INTEGER CHECK (deposit_cents IS NULL OR (typeof(deposit_cents) = 'integer' AND deposit_cents > 0));
-- 1 until the rest is paid too. Such an order has status 'paid' once its deposit is, but it is not a sale in the
-- reports yet and nothing of it can ship.
ALTER TABLE orders ADD COLUMN balance_open INTEGER NOT NULL DEFAULT 0 CHECK (balance_open IN (0, 1));

CREATE TABLE order_balances (
  order_id        TEXT PRIMARY KEY REFERENCES orders (id),
  -- JSON {stock key: percent}: the deposit each line was sold with, for when the order is edited before its invoice.
  pcts            TEXT NOT NULL,
  deposit_paid_at INTEGER,
  -- When staff asked for the rest, until when it should be paid, and how far reminding got (1: buyer, 2: owner told it is late).
  requested_at    INTEGER,
  due_at          INTEGER,
  reminded        INTEGER NOT NULL DEFAULT 0,
  paid_at         INTEGER,
  -- The invoice that paid the rest; NULL when staff recorded it by hand.
  invoice_id      TEXT,
  -- One request at a time makes an invoice.
  claim           TEXT,
  claim_at        INTEGER
);
CREATE INDEX order_balances_due ON order_balances (due_at) WHERE requested_at IS NOT NULL AND paid_at IS NULL;

-- Every invoice made for the rest of an order. They run out like any other, and the buyer opens a new one when they pay.
CREATE TABLE order_balance_invoices (
  invoice_id    TEXT PRIMARY KEY,
  order_id      TEXT NOT NULL REFERENCES orders (id),
  amount_cents  INTEGER NOT NULL CHECK (typeof(amount_cents) = 'integer' AND amount_cents > 0),
  currency      TEXT NOT NULL,
  connection    TEXT NOT NULL,
  checkout_link TEXT NOT NULL,
  status        TEXT NOT NULL,
  additional    TEXT NOT NULL DEFAULT 'None',
  -- 'pending' while the payment app holds it for the owner's decision, then 'approved'.
  hold          TEXT,
  checked_at    INTEGER,
  created_at    INTEGER NOT NULL
);
CREATE INDEX order_balance_invoices_order ON order_balance_invoices (order_id, created_at);
CREATE INDEX order_balance_invoices_live ON order_balance_invoices (checked_at) WHERE status IN ('New', 'Processing');

-- Whatever asks for it: goods that are not paid in full do not leave.
CREATE TRIGGER orders_balance_before_ship BEFORE UPDATE OF status ON orders FOR EACH ROW
  WHEN NEW.status = 'shipped' AND OLD.status <> 'shipped' AND NEW.balance_open = 1
BEGIN
  SELECT RAISE(ABORT, 'balance_open');
END;
CREATE TRIGGER order_shipments_balance BEFORE INSERT ON order_shipments FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM orders WHERE id = NEW.order_id AND balance_open = 1)
BEGIN
  SELECT RAISE(ABORT, 'balance_open');
END;
