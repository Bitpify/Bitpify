-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Every BTCPay invoice this shop created, one row per invoice.
--
-- A payment only counts when it lands on one of these. An invoice made some
-- other way on the same BTCPay store (a pay button, another plugin, someone in
-- the BTCPay UI) can carry any orderId in its metadata; before this table, a
-- settled invoice like that could mark the named order paid whatever its
-- amount. Now it only flags the order for attention (lib/orders.ts).
CREATE TABLE order_invoices (
  invoice_id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders (id),
  amount_cents INTEGER NOT NULL CHECK (typeof(amount_cents) = 'integer' AND amount_cents >= 0),
  currency TEXT NOT NULL CHECK (length(currency) = 3),
  created_at INTEGER NOT NULL
);
CREATE INDEX order_invoices_order ON order_invoices (order_id);

-- Invoices created before this migration: each order's current invoice.
-- Invoices an order replaced earlier are not known; a late payment on one of
-- those is flagged for attention instead of marking the order paid.
INSERT OR IGNORE INTO order_invoices (invoice_id, order_id, amount_cents, currency, created_at)
SELECT m.btcpay_invoice_id, m.order_id,
       COALESCE(m.invoice_total_cents, o.total_cents + COALESCE(m.shipping_cents, 0)),
       o.currency,
       COALESCE(m.invoice_checked_at, m.updated_at)
  FROM cms_order_meta m JOIN orders o ON o.id = m.order_id
 WHERE m.btcpay_invoice_id IS NOT NULL AND m.btcpay_invoice_id != '';
