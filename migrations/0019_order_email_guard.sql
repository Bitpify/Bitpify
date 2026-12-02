-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Enforce limits.maxOpenOrdersPerEmail inside the reservation batch.
--
-- The count in core/placeOrder.ts runs before the batch, so concurrent
-- checkouts from many IPs can all pass it and all reserve (check-then-act).
-- Pushing a sentinel row into this table aborts the batch with
-- 'too_many_open_orders' before any row is written -- the same pattern as
-- stock_write_guard (out_of_stock) and discount_guard (discount_unavailable).

CREATE TABLE order_email_guard (sentinel INTEGER PRIMARY KEY CHECK (sentinel = 0));

CREATE TRIGGER order_email_guard_abort BEFORE INSERT ON order_email_guard FOR EACH ROW WHEN NEW.sentinel <> 0
BEGIN
  SELECT RAISE(ABORT, 'too_many_open_orders');
END;
