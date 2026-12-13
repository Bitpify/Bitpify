-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Exchanges in returns. An exchange is a row in order_returns (the returned items) linked to a replacement order.
-- credit_cents is the part of what the buyer paid on the original order that the replacement used up; it counts
-- against what can still be refunded there, for as long as the replacement order is not cancelled or expired
-- (src/core/exchange.ts). Plain returns keep the defaults.
ALTER TABLE order_returns ADD COLUMN exchange_order_id TEXT;
ALTER TABLE order_returns ADD COLUMN credit_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE order_returns ADD COLUMN received_at INTEGER;
CREATE UNIQUE INDEX order_returns_exchange ON order_returns (exchange_order_id) WHERE exchange_order_id IS NOT NULL;

-- What the buyer asked for with a return request.
ALTER TABLE return_requests ADD COLUMN want TEXT NOT NULL DEFAULT 'refund' CHECK (want IN ('refund','exchange'));

-- Aborts a batch that would return more pieces than were bought, or spend more than the buyer paid.
CREATE TABLE exchange_guard (
  sentinel INTEGER PRIMARY KEY CHECK (sentinel = 0)
);
CREATE TRIGGER exchange_guard_abort
BEFORE INSERT ON exchange_guard
FOR EACH ROW
WHEN NEW.sentinel <> 0
BEGIN
  SELECT RAISE(ABORT, 'exchange_conflict');
END;
