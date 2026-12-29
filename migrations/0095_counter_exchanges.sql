-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Exchanges made at the counter (src/lib/posExchange.ts). The returned items are handed in there, and count as received
-- once the new sale is paid. 1: they then go back in stock, at the location of the new sale; 0: they don't.
-- NULL: not an exchange at the counter.
ALTER TABLE order_returns ADD COLUMN counter_restock INTEGER CHECK (counter_restock IS NULL OR counter_restock IN (0, 1));
