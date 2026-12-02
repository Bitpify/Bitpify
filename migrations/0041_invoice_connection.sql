-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Which BTCPay connection (server origin and store id) created each invoice (0041).
--
-- Since 1.0 the owner can change the BTCPay connection in the admin. A payment
-- status only counts when it comes from the connection that created the
-- invoice: a different server cannot confirm an invoice by echoing its id and
-- amount. Invoices created before this migration have NULL here and keep the
-- old rule (they were created on the Worker's own configuration).
ALTER TABLE order_invoices ADD COLUMN connection TEXT;
