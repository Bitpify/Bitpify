-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Carts and checkouts an AI assistant prepares for a buyer (lib/agentCheckout.ts, docs/ucp.md). They end after a day.
-- Whoever holds an id can read and change that cart, and whoever holds its link can open it, so only hashes are kept.
-- Name, email, phone and address are sealed like an order's, and erased when it is ordered or cancelled. Adds only.
CREATE TABLE agent_checkouts (
  id_hash    TEXT PRIMARY KEY,
  link_hash  TEXT NOT NULL UNIQUE,
  kind       TEXT NOT NULL CHECK (kind IN ('cart', 'checkout')),
  status     TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'canceled', 'completed')),
  lines      TEXT NOT NULL,                 -- JSON: [{ slug, quantity }]
  wants      TEXT NOT NULL,                 -- JSON: discount codes, country, language, delivery choice
  pii        TEXT,                          -- sealed: buyer and addresses
  shown      TEXT,                          -- JSON: the last answer without anything about the buyer, for after the order
  order_id   TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX agent_checkouts_expiry ON agent_checkouts (expires_at);

-- Requests already carried out, by their Idempotency-Key: a repeat does nothing a second time.
CREATE TABLE agent_requests (
  key_hash   TEXT PRIMARY KEY,
  body_hash  TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX agent_requests_age ON agent_requests (created_at);
