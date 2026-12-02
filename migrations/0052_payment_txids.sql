-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Orders: the on-chain transaction id(s) that paid the order, read from BTCPay when the order is
-- marked paid (comma-separated, 64 hex characters each; empty = none known). Shown to the buyer
-- only when the owner sets an explorer link (Settings → Payments). Cleared when the order's buyer data is erased.
ALTER TABLE cms_order_meta ADD COLUMN payment_txids TEXT NOT NULL DEFAULT '';
