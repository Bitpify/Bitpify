-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Local delivery (src/core/localDelivery.ts): a rate for the postal codes the shop delivers to itself, with the times it
-- comes by. Such a rate has the kind 'ship': an address is needed, and all that is true of an address stays true.
-- local_codes: one entry per line. Empty: an ordinary rate.
ALTER TABLE shipping_rates ADD COLUMN local_codes TEXT NOT NULL DEFAULT '';
-- JSON: [{"days":[1,2],"from":"17:00","to":"20:00","max":10}], days 1 (Monday) to 7, max null for no limit. '[]': the
-- buyer picks no time.
ALTER TABLE shipping_rates ADD COLUMN local_windows TEXT NOT NULL DEFAULT '[]';
-- An order has to be placed this many hours before a time begins, and at most this many days ahead.
ALTER TABLE shipping_rates ADD COLUMN local_notice_h INTEGER NOT NULL DEFAULT 24;
ALTER TABLE shipping_rates ADD COLUMN local_days INTEGER NOT NULL DEFAULT 14;
-- Days without delivery: YYYY-MM-DD, one per line.
ALTER TABLE shipping_rates ADD COLUMN local_closed TEXT NOT NULL DEFAULT '';

-- The shop's own delivery. NULL: it is not one; '': the buyer was asked no time; else the time picked, in the shop's time
-- zone: '2027-01-07 17:00-20:00'. One column, because an order is read with nearly all of the 100 columns a D1 query can have.
ALTER TABLE orders ADD COLUMN local_delivery TEXT;
CREATE INDEX orders_local_delivery ON orders (local_delivery) WHERE local_delivery IS NOT NULL;

-- Two buyers can't both take the last place of a time. Only when the order is placed: staff may move an order to a full one.
CREATE TRIGGER orders_delivery_time_full
AFTER UPDATE OF local_delivery ON orders
WHEN NEW.local_delivery <> '' AND OLD.local_delivery IS NULL
BEGIN
  SELECT RAISE(ABORT, 'delivery_time_full') FROM shipping_rates r, json_each(r.local_windows) w
   WHERE r.id = NEW.shipping_rate_id AND json_extract(w.value, '$.from') || '-' || json_extract(w.value, '$.to') = substr(NEW.local_delivery, 12)
     AND json_extract(w.value, '$.max') IS NOT NULL
     AND EXISTS (SELECT 1 FROM json_each(w.value, '$.days') d WHERE d.value = CAST(strftime('%w', substr(NEW.local_delivery, 1, 10), '-1 day') AS INTEGER) + 1)
     AND (SELECT COUNT(*) FROM orders o WHERE o.local_delivery = NEW.local_delivery
            AND o.shipping_rate_id = NEW.shipping_rate_id AND o.status NOT IN ('cancelled', 'expired')) > json_extract(w.value, '$.max');
END;
