-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Scheduled products (core/catalog.ts). Additive: empty on every product, and nothing changes until a date is set.
--
-- publish_at: when a draft goes on sale (unix epoch milliseconds). The row stays 'draft' until then, so code that does
-- not know this column keeps the product hidden. Once the time has come the shop treats the draft as active, and the
-- every-minute job makes it so in the row and empties the date.
ALTER TABLE products ADD COLUMN publish_at INTEGER CHECK (publish_at IS NULL OR (typeof(publish_at) = 'integer' AND publish_at > 0));
CREATE INDEX products_publish_at ON products (publish_at) WHERE publish_at IS NOT NULL;
