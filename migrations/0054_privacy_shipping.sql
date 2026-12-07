-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Privacy shipping kit (core/shipping.ts). Every column is additive with a default that keeps today's
-- behaviour: existing rates stay "ship to an address", existing zones follow the store-wide phone setting,
-- existing orders were shipped to an address.

-- A rate is one of: 'ship' (to the buyer's street address, as before), 'pickup' (the buyer collects it from
-- the shop), or 'locker' (the buyer types a parcel locker or parcel shop id instead of a street address).
ALTER TABLE shipping_rates ADD COLUMN kind TEXT NOT NULL DEFAULT 'ship' CHECK (kind IN ('ship', 'pickup', 'locker'));
-- Pickup only. pickup_area is public: the checkout shows it before payment ("Kreuzberg, Berlin").
-- pickup_address and pickup_instructions are shown to the buyer only once the order is paid, and are
-- never read by anything that serves the storefront, the API or webhooks (core/shipping.ts pickupDetails).
ALTER TABLE shipping_rates ADD COLUMN pickup_area TEXT NOT NULL DEFAULT '' CHECK (length(pickup_area) <= 80);
ALTER TABLE shipping_rates ADD COLUMN pickup_address TEXT NOT NULL DEFAULT '' CHECK (length(pickup_address) <= 300);
ALTER TABLE shipping_rates ADD COLUMN pickup_instructions TEXT NOT NULL DEFAULT '' CHECK (length(pickup_instructions) <= 500);

-- Phone number at checkout for this zone: '' follows the store-wide setting (Settings → Checkout text),
-- 'optional' or 'off' ask for less. A zone can never ask for more than the store does.
ALTER TABLE shipping_zones ADD COLUMN phone TEXT NOT NULL DEFAULT '' CHECK (phone IN ('', 'optional', 'off'));

-- How the order is delivered, and the rate it was placed with (NULL on older orders and when the rate was
-- deleted later; a pickup order whose rate is gone shows "ask the shop" instead of an address).
ALTER TABLE orders ADD COLUMN shipping_kind TEXT NOT NULL DEFAULT 'ship' CHECK (shipping_kind IN ('ship', 'pickup', 'locker'));
ALTER TABLE orders ADD COLUMN shipping_rate_id INTEGER;
-- Pickup orders: the blind index (HMAC with PII_INDEX_KEY) of the order's pickup code. The code itself is
-- sealed with the buyer's details in buyer_pii, like a locker id; this column only keeps codes unique and lets
-- staff find an order by its code. Erased (set to NULL) with the rest of the buyer's data.
ALTER TABLE orders ADD COLUMN pickup_code_idx TEXT;
CREATE UNIQUE INDEX orders_pickup_code ON orders (pickup_code_idx) WHERE pickup_code_idx IS NOT NULL;
