-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Where an order was sold, for channels other than the online store and staff orders (cms_order_meta.source keeps
-- telling those two apart). NULL: neither changes. 'pos': point of sale.
ALTER TABLE orders ADD COLUMN channel TEXT;
