-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Shipping labels and live carrier prices (lib/parcels/). Every column has a default that keeps today's behaviour:
-- existing rates stay fixed prices, and nothing calls a carrier until the shop sets one up.

-- A rate whose price comes from the carrier: '' = a fixed price, as before. price_cents is then the price used
-- whenever the carrier gives none, and is what any code that doesn't ask the carrier (renewals, staff orders) charges.
ALTER TABLE shipping_rates ADD COLUMN live_carrier TEXT NOT NULL DEFAULT '';
ALTER TABLE shipping_rates ADD COLUMN live_service TEXT NOT NULL DEFAULT '';
-- Added to the carrier's price: basis points first, then a fixed amount.
ALTER TABLE shipping_rates ADD COLUMN live_markup_bps INTEGER NOT NULL DEFAULT 0 CHECK (typeof(live_markup_bps) = 'integer' AND live_markup_bps BETWEEN 0 AND 100000);
ALTER TABLE shipping_rates ADD COLUMN live_markup_cents INTEGER NOT NULL DEFAULT 0 CHECK (typeof(live_markup_cents) = 'integer' AND live_markup_cents >= 0);

-- Carrier prices kept for a few minutes, so the price shown and the price charged are the same answer. The key is a
-- hash of the question (carrier, service, city, weight, size, value); no buyer or order is in here.
-- price_cents NULL = the carrier gave no price: don't ask again for a minute.
CREATE TABLE carrier_quotes (
  key TEXT PRIMARY KEY,
  price_cents INTEGER CHECK (price_cents IS NULL OR (typeof(price_cents) = 'integer' AND price_cents >= 0)),
  expires_at INTEGER NOT NULL
);
CREATE INDEX carrier_quotes_expires ON carrier_quotes (expires_at);

-- One row for each label asked for. It is written before the carrier is called, so a double click or a retry finds
-- it and buys nothing. No name, address, phone or locker is kept here, and no label file.
--   creating   claimed, the carrier is being asked
--   unknown    the carrier may have made it: no clear answer came back
--   waiting    the carrier made it (carrier_ref); not on the order yet, for example its number isn't ready
--   created    done
--   cancelling the carrier is being asked to cancel it
--   cancelled  cancelled with the carrier, or closed by staff
--   failed     the carrier refused, nothing was made
CREATE TABLE shipping_labels (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id        TEXT NOT NULL REFERENCES orders (id),
  form_key        TEXT NOT NULL UNIQUE,
  carrier         TEXT NOT NULL,
  service         TEXT NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('creating', 'unknown', 'waiting', 'created', 'cancelling', 'cancelled', 'failed')),
  carrier_ref     TEXT NOT NULL DEFAULT '',
  tracking_number TEXT NOT NULL DEFAULT '',
  cost_cents      INTEGER,
  currency        TEXT NOT NULL DEFAULT '',
  weight_g        INTEGER NOT NULL,
  -- What goes in the parcel, as [{"slug","quantity"}], and how many parcels the order had when it was planned.
  items           TEXT NOT NULL,
  parcels_before  INTEGER NOT NULL,
  notify          INTEGER NOT NULL DEFAULT 0,
  shipment_id     INTEGER,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  created_by      TEXT NOT NULL DEFAULT ''
);
CREATE INDEX shipping_labels_order ON shipping_labels (order_id, id);
-- At most one unfinished label an order.
CREATE UNIQUE INDEX shipping_labels_open ON shipping_labels (order_id) WHERE status IN ('creating', 'unknown', 'waiting', 'cancelling');

-- The items of an order can't change while a label for them is unfinished (lib/orderEdits.ts reports it).
CREATE TRIGGER shipping_labels_hold_edits
BEFORE INSERT ON order_edits
BEGIN
  SELECT RAISE(ABORT, 'order_change_conflict')
   WHERE EXISTS (SELECT 1 FROM shipping_labels WHERE order_id = NEW.order_id AND status IN ('creating', 'unknown', 'waiting'));
END;
