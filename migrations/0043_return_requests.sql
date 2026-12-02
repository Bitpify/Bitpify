-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Return requests sent by shoppers from their order page (0043). Staff then
-- record the actual return (order_returns, 0014) and refund through BTCPay.
-- The note is the shopper's own words: it is emptied when the order's
-- personal data is erased (lib/orders.ts erasePii).
CREATE TABLE return_requests (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id    TEXT NOT NULL REFERENCES orders (id),
  customer_id TEXT NOT NULL,
  reason      TEXT NOT NULL CHECK (reason IN ('damaged','wrong_item','not_as_described','changed_mind','other')),
  note        TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  created_at  INTEGER NOT NULL,
  closed_at   INTEGER
);
CREATE INDEX return_requests_order ON return_requests (order_id);
CREATE INDEX return_requests_open ON return_requests (status);
