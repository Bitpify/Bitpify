-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Apps (lib/apps.ts, docs/apps.md): programs on their developer's own server that the owner let in. An app has API tokens
-- (made and renewed by the shop) and at most one webhook; both go with it when it is removed. Adds only.
CREATE TABLE apps (
  id           TEXT PRIMARY KEY,
  handle       TEXT NOT NULL UNIQUE,          -- the id in its manifest: one of each per shop
  manifest_url TEXT NOT NULL,
  manifest     TEXT NOT NULL,                 -- JSON, exactly as the owner approved it
  secret       TEXT NOT NULL,                 -- signs what the shop sends it; sealed like integration secrets
  status       TEXT NOT NULL CHECK (status IN ('connecting', 'on', 'paused', 'failed')),
  created_by   TEXT NOT NULL,                 -- cms_admins.id: its tokens work only while that account is an owner
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  renew_at     INTEGER NOT NULL,
  last_error   TEXT NOT NULL DEFAULT ''
);
ALTER TABLE api_tokens ADD COLUMN app_id TEXT REFERENCES apps (id) ON DELETE CASCADE;
ALTER TABLE webhook_endpoints ADD COLUMN app_id TEXT REFERENCES apps (id) ON DELETE CASCADE;
CREATE INDEX api_tokens_app ON api_tokens (app_id) WHERE app_id IS NOT NULL;
CREATE INDEX webhook_endpoints_app ON webhook_endpoints (app_id) WHERE app_id IS NOT NULL;
