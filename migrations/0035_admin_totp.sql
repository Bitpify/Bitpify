-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Authenticator-app codes (TOTP) and recovery codes: a second sign-in factor, for staff and for shoppers.
-- Someone with a confirmed row here (staff: or a passkey) signs in with the password AND a code.
-- The tables are twins: one for staff (cms_admins), one for shoppers (cms_customers).
CREATE TABLE cms_admin_totp (
  owner_id     TEXT PRIMARY KEY REFERENCES cms_admins(id) ON DELETE CASCADE,
  secret       TEXT NOT NULL,                 -- sealed with the pepper, never stored in the clear
  confirmed_at INTEGER,                       -- NULL while the person is still setting it up
  last_step    INTEGER NOT NULL DEFAULT 0     -- newest 30 s step accepted: a code works once
);
CREATE TABLE cms_admin_recovery (
  owner_id   TEXT NOT NULL REFERENCES cms_admins(id) ON DELETE CASCADE,
  code_hash  TEXT NOT NULL,                   -- sha-256 of the code; the codes are shown once
  created_at INTEGER NOT NULL,
  used_at    INTEGER,
  PRIMARY KEY (owner_id, code_hash)
);
CREATE TABLE cms_customer_totp (
  owner_id     TEXT PRIMARY KEY REFERENCES cms_customers(id) ON DELETE CASCADE,
  secret       TEXT NOT NULL,
  confirmed_at INTEGER,
  last_step    INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE cms_customer_recovery (
  owner_id   TEXT NOT NULL REFERENCES cms_customers(id) ON DELETE CASCADE,
  code_hash  TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  used_at    INTEGER,
  PRIMARY KEY (owner_id, code_hash)
);
