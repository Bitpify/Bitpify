-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Retention + PII access log (SECURITY.md).
--
-- cms_order_meta.customer_id keeps an erased order in its owner's account
-- history after the buyer's email is removed from the order (30 days after
-- delivery). It is set only for a verified account with the same email.
ALTER TABLE cms_order_meta ADD COLUMN customer_id TEXT;
CREATE INDEX cms_order_meta_customer ON cms_order_meta(customer_id);

-- Who looked at or exported customer data, and when. Kept 1 year.
CREATE TABLE cms_pii_access (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  at       INTEGER NOT NULL,
  admin_id TEXT NOT NULL,
  admin    TEXT NOT NULL,
  action   TEXT NOT NULL,
  subject  TEXT NOT NULL DEFAULT ''
);
CREATE INDEX cms_pii_access_at ON cms_pii_access(at);
