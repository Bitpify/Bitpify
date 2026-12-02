-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Admin passkeys (WebAuthn), a second factor after the password.
-- Once a staff member has at least one passkey, signing in needs the
-- password AND one of their passkeys (src/lib/passkeys.ts).
CREATE TABLE cms_admin_passkeys (
  id           TEXT PRIMARY KEY,               -- credential id, base64url
  admin_id     TEXT NOT NULL REFERENCES cms_admins(id) ON DELETE CASCADE,
  public_key   TEXT NOT NULL,                  -- COSE public key, base64url
  counter      INTEGER NOT NULL DEFAULT 0,
  transports   TEXT NOT NULL DEFAULT '',
  name         TEXT NOT NULL DEFAULT '',
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER
);
CREATE INDEX cms_admin_passkeys_admin ON cms_admin_passkeys(admin_id);
