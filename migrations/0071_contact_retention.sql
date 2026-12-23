-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Orders that close unpaid (never invoiced, invoice ran out, or cancelled) lose their shipping details at once
-- but keep the buyer's name and email for 30 days, so the shop can still write to the buyer (src/lib/retention.ts).
-- This column is when the shipping details went; the full erasure still sets pii_erased_at.
ALTER TABLE cms_order_meta ADD COLUMN shipping_erased_at INTEGER;
