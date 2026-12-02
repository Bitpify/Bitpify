-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Merchant-managed redirects (Online store → Redirects). Checked only when a page is not found.
CREATE TABLE redirects (
  from_path  TEXT PRIMARY KEY,
  to_url     TEXT NOT NULL,
  status     INTEGER NOT NULL DEFAULT 301,
  created_at INTEGER NOT NULL,
  created_by TEXT NOT NULL DEFAULT ''
);
