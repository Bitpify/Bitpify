-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Subscriptions (0044). A product can offer "subscribe and save" plans; a
-- signed-in shopper who picks one gets a subscription that renews on a
-- schedule. Each renewal is a normal order with its own BTCPay invoice,
-- emailed to the shopper (lib/subscriptions.ts). Nothing is charged
-- automatically: Bitcoin payments are pushed by the shopper.

-- The plans a product offers. Archived (active = 0) rather than deleted, so
-- existing subscriptions keep pointing at the plan they were sold under.
CREATE TABLE subscription_plans (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  product_slug   TEXT NOT NULL,
  interval       TEXT NOT NULL CHECK (interval IN ('week','month')),
  interval_count INTEGER NOT NULL CHECK (interval_count BETWEEN 1 AND 12),
  discount_pct   INTEGER NOT NULL DEFAULT 0 CHECK (discount_pct BETWEEN 0 AND 50),
  active         INTEGER NOT NULL DEFAULT 1,
  created_at     INTEGER NOT NULL
);
CREATE INDEX subscription_plans_product ON subscription_plans (product_slug, active);

-- One subscription per subscribed line. The plan's terms are copied at sign-up,
-- so editing or archiving a plan never changes what a shopper agreed to.
-- `pii` is the sealed delivery address {name, address, city, postalCode, phone}
-- (lib/pii.ts sealRow); it is emptied when the subscription is cancelled.
-- The email always comes from the customer's account.
CREATE TABLE subscriptions (
  id              TEXT PRIMARY KEY,
  customer_id     TEXT NOT NULL,
  plan_id         INTEGER NOT NULL REFERENCES subscription_plans (id),
  item_key        TEXT NOT NULL,
  quantity        INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 1000),
  interval        TEXT NOT NULL CHECK (interval IN ('week','month')),
  interval_count  INTEGER NOT NULL CHECK (interval_count BETWEEN 1 AND 12),
  discount_pct    INTEGER NOT NULL DEFAULT 0 CHECK (discount_pct BETWEEN 0 AND 50),
  status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','paused','cancelled')),
  pause_reason    TEXT NOT NULL DEFAULT '' CHECK (pause_reason IN ('','customer','unpaid','stock','shipping','staff')),
  pii             TEXT,
  country         TEXT NOT NULL,
  shipping_rate   TEXT,
  cycles          INTEGER NOT NULL DEFAULT 0,
  next_at         INTEGER,
  skip_next       INTEGER NOT NULL DEFAULT 0,
  origin_order_id TEXT NOT NULL,
  last_order_id   TEXT,
  last_order_at   INTEGER,
  -- 0 = renewal not chased yet, 1 = reminder sent, 2 = settled (paused or resumed past it)
  reminded        INTEGER NOT NULL DEFAULT 0,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  cancelled_at    INTEGER
);
CREATE INDEX subscriptions_due ON subscriptions (status, next_at);
CREATE INDEX subscriptions_customer ON subscriptions (customer_id);
CREATE INDEX subscriptions_origin ON subscriptions (origin_order_id);

-- Every order a subscription produced. The primary key makes a renewal cycle
-- impossible to create twice, even if two cron runs overlap.
CREATE TABLE subscription_orders (
  subscription_id TEXT NOT NULL REFERENCES subscriptions (id),
  cycle           INTEGER NOT NULL,
  order_id        TEXT NOT NULL,
  created_at      INTEGER NOT NULL,
  PRIMARY KEY (subscription_id, cycle)
);
CREATE INDEX subscription_orders_order ON subscription_orders (order_id);
