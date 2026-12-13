-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Scoped tokens for the admin API (lib/apiTokens.ts, routes/adminApi.ts, docs/api.md). The API is off until the owner
-- turns it on (cms_settings api_enabled). Only the SHA-256 of a token is stored; the token itself is shown once.

CREATE TABLE api_tokens (
  id           TEXT PRIMARY KEY,
  token_hash   TEXT NOT NULL UNIQUE,
  name         TEXT NOT NULL,
  scopes       TEXT NOT NULL,               -- comma list, e.g. products:read,inventory:write
  hint         TEXT NOT NULL,               -- the last 4 characters, to tell tokens apart
  created_by   TEXT NOT NULL,               -- cms_admins.id; the token works only while that account is an owner
  created_at   INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL,            -- required: there are no tokens without an end
  revoked_at   INTEGER,
  last_used_at INTEGER
);

-- Every request made with a known token, and every change it made. `change` is NULL for a request that changed nothing.
CREATE TABLE api_token_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  at         INTEGER NOT NULL,
  token_id   TEXT NOT NULL,
  token_name TEXT NOT NULL,
  method     TEXT NOT NULL,
  path       TEXT NOT NULL,                 -- without the query string
  status     INTEGER NOT NULL,
  change     TEXT
);
CREATE INDEX api_token_log_at ON api_token_log(at);

-- A change is refused when the row moved since it was read: inserting here fails the CHECK and rolls the batch back.
CREATE TABLE api_write_guard (sentinel INTEGER NOT NULL CHECK (sentinel = 0));
