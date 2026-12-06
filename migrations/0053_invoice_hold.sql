-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Orders: whether the payment app is holding the invoice for the shop owner's decision (OpenTill's manual
-- approval). 'pending' = created and waiting, 'approved' = decided, NULL = never held (every BTCPay
-- invoice, and every OpenTill invoice the app did not hold). Additive and nullable: no manual step.
ALTER TABLE cms_order_meta ADD COLUMN invoice_hold TEXT;
