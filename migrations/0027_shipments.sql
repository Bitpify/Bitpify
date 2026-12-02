-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Partial fulfilment: an order can ship in several parcels, each with its own carrier, tracking number and items.
-- Orders shipped before this migration have no rows here; a shipped order counts as fully shipped.
CREATE TABLE order_shipments (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id        TEXT NOT NULL REFERENCES orders (id),
  carrier         TEXT NOT NULL DEFAULT '',
  tracking_number TEXT NOT NULL DEFAULT '',
  shipped_at      INTEGER NOT NULL,
  created_by      TEXT NOT NULL DEFAULT ''
);
CREATE INDEX order_shipments_order ON order_shipments (order_id);

CREATE TABLE order_shipment_items (
  shipment_id INTEGER NOT NULL REFERENCES order_shipments (id),
  slug        TEXT NOT NULL,
  quantity    INTEGER NOT NULL CHECK (typeof(quantity) = 'integer' AND quantity > 0),
  PRIMARY KEY (shipment_id, slug)
);
