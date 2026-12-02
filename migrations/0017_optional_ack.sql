-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Optional checkout acknowledgement.
-- Databases that already applied 0001_shop stored this flag as ack_maker_funding.
-- Rename keeps every existing 0/1 value. Fresh installs run 0001 first, then this.
ALTER TABLE orders RENAME COLUMN ack_maker_funding TO ack_optional;
