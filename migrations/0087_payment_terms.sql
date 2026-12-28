-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Payment terms for companies (core/terms.ts, lib/terms.ts): the goods go out now and are paid later. Additive: no
-- company may pay later until the owner gives it terms, and no order changes.

-- Days a company has to pay. NULL: it pays at checkout like everyone.
ALTER TABLE companies ADD COLUMN terms_days INTEGER CHECK (terms_days IS NULL OR (typeof(terms_days) = 'integer' AND terms_days BETWEEN 1 AND 365));
-- The most it may owe at once. NULL: no limit.
ALTER TABLE companies ADD COLUMN credit_limit_cents INTEGER CHECK (credit_limit_cents IS NULL OR (typeof(credit_limit_cents) = 'integer' AND credit_limit_cents > 0));
-- 1: while one of its orders is overdue, new ones are paid at checkout.
ALTER TABLE companies ADD COLUMN terms_pause INTEGER NOT NULL DEFAULT 1 CHECK (terms_pause IN (0, 1));

-- Set on an order that is paid later. While 'reserved' it is what the buyer asked for; once accepted the order has status
-- 'paid' (cleared to ship) with balance_open = 1 until the money is there, and a row in order_balances with its due date.
ALTER TABLE orders ADD COLUMN terms_days INTEGER CHECK (terms_days IS NULL OR (typeof(terms_days) = 'integer' AND terms_days BETWEEN 1 AND 365));
-- What staff took off the amount owed, for goods that came back for example. Becomes a refund line when the rest is paid.
ALTER TABLE orders ADD COLUMN owed_less_cents INTEGER NOT NULL DEFAULT 0 CHECK (typeof(owed_less_cents) = 'integer' AND owed_less_cents >= 0);
-- The buyer's own reference: a purchase order number.
ALTER TABLE orders ADD COLUMN po_number TEXT CHECK (po_number IS NULL OR length(po_number) BETWEEN 1 AND 40);
CREATE INDEX orders_on_terms ON orders (company_id) WHERE terms_days IS NOT NULL;

-- A checkout that would take a company over its limit, or whose terms changed meanwhile, writes nothing.
CREATE TABLE order_terms_guard (sentinel INTEGER NOT NULL);
CREATE TRIGGER order_terms_guard_abort BEFORE INSERT ON order_terms_guard FOR EACH ROW
BEGIN
  SELECT RAISE(ABORT, 'terms_refused');
END;

-- Goods not paid in full do not leave (0082), unless the order is on payment terms.
DROP TRIGGER orders_balance_before_ship;
CREATE TRIGGER orders_balance_before_ship BEFORE UPDATE OF status ON orders FOR EACH ROW
  WHEN NEW.status = 'shipped' AND OLD.status <> 'shipped' AND NEW.balance_open = 1 AND NEW.terms_days IS NULL
BEGIN
  SELECT RAISE(ABORT, 'balance_open');
END;
DROP TRIGGER order_shipments_balance;
CREATE TRIGGER order_shipments_balance BEFORE INSERT ON order_shipments FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM orders WHERE id = NEW.order_id AND balance_open = 1 AND terms_days IS NULL)
BEGIN
  SELECT RAISE(ABORT, 'balance_open');
END;
