-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Staff tags on orders ("gift", "wholesale", "call back"), for filtering and bulk actions.
CREATE TABLE order_tags (
  order_id TEXT NOT NULL REFERENCES orders (id),
  tag      TEXT NOT NULL CHECK (length(tag) BETWEEN 1 AND 30),
  PRIMARY KEY (order_id, tag)
);
CREATE INDEX order_tags_tag ON order_tags (tag);
