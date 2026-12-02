-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Refunds issued from the admin through BTCPay (a pull payment the buyer claims to their own address).
-- view_link is the claim link: staff-only, and BTCPay still needs the merchant to approve the payout.
CREATE TABLE order_refunds (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id        TEXT NOT NULL REFERENCES orders (id),
  amount_cents    INTEGER NOT NULL CHECK (typeof(amount_cents) = 'integer' AND amount_cents > 0),
  currency        TEXT NOT NULL CHECK (length(currency) = 3),
  pull_payment_id TEXT NOT NULL DEFAULT '',
  view_link       TEXT NOT NULL DEFAULT '',
  note            TEXT NOT NULL DEFAULT '',
  created_by      TEXT NOT NULL DEFAULT '',
  created_at      INTEGER NOT NULL
);
CREATE INDEX order_refunds_order ON order_refunds (order_id);
