-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Checkout invoices (src/lib/autoInvoice.ts).
--
-- invoice_attempts / invoice_next_at: bounded retries when BTCPay was down
-- at checkout. The every-minute job and the order page pick these up.
-- invoice_claim / invoice_claim_at: only one creator at a time for an order
-- that does not yet have an invoice (or is replacing a named one).
-- stock_release_at: when an Expired or Invalid invoice should give its stock
-- back. Null means hold (staff decide, or the grace has not been scheduled).
ALTER TABLE cms_order_meta ADD COLUMN invoice_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE cms_order_meta ADD COLUMN invoice_next_at INTEGER;
ALTER TABLE cms_order_meta ADD COLUMN invoice_claim TEXT;
ALTER TABLE cms_order_meta ADD COLUMN invoice_claim_at INTEGER;
ALTER TABLE cms_order_meta ADD COLUMN stock_release_at INTEGER;
-- Set while a replacement is waiting to void the previous BTCPay invoice.
ALTER TABLE cms_order_meta ADD COLUMN invoice_invalidate_id TEXT;

CREATE INDEX cms_order_meta_invoice_retry ON cms_order_meta (invoice_next_at) WHERE invoice_next_at IS NOT NULL;
CREATE INDEX cms_order_meta_stock_release ON cms_order_meta (stock_release_at) WHERE stock_release_at IS NOT NULL;
