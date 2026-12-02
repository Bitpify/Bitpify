-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Integration keys entered in Settings → Notifications & integrations (0023).
--
-- value: "<iv>.<ciphertext>", both base64url. AES-256-GCM; the key is derived
-- from the PASSWORD_PEPPER secret (lib/secrets.ts), and the setting's name is
-- the authenticated data, so a row cannot be copied under another name.
-- A saved value wins over the Worker variable of the same name; deleting the
-- row falls back to the variable.
CREATE TABLE IF NOT EXISTS integration_secrets (
  name       TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT NOT NULL DEFAULT ''
);
