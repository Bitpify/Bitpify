-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Saved customer segments: a name and a set of filters (JSON, validated by
-- src/core/segments.ts). A campaign may target one; the audience is snapshotted
-- when it is sent, as before.
CREATE TABLE customer_segments (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL CHECK (length(trim(name)) > 0),
  filters    TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

ALTER TABLE cms_campaigns ADD COLUMN segment_id TEXT REFERENCES customer_segments(id);
ALTER TABLE cms_campaigns ADD COLUMN segment_name TEXT;
