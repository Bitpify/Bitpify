-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- A shopper's pending email change: the new address (sealed, with its blind index)
-- waits here until they open the link sent to it. One pending change per account.
CREATE TABLE cms_email_change (
  customer_id TEXT PRIMARY KEY REFERENCES cms_customers(id) ON DELETE CASCADE,
  new_key     TEXT NOT NULL,
  pii         TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);
