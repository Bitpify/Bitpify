-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Bitpify CMS tables: admin, customer accounts, newsletter, BTCPay invoices.
-- Runs after 0001_shop.sql (it references `orders`). Everything the CMS adds
-- about an order lives in cms_order_meta. Timestamps in cms_* tables are unix
-- epoch milliseconds.

CREATE TABLE cms_settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- ── Customer accounts ────────────────────────────────────────────────────
-- Orders are matched to an account by buyer_email once the account's email
-- is verified. There is no customer_id on the orders table.
CREATE TABLE cms_customers (
  id                TEXT PRIMARY KEY,
  email             TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash     TEXT NOT NULL,
  first_name        TEXT NOT NULL DEFAULT '',
  last_name         TEXT NOT NULL DEFAULT '',
  phone             TEXT NOT NULL DEFAULT '',
  email_verified_at INTEGER,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
);

-- Staff notes about a buyer, keyed by email (guest buyers have no account).
CREATE TABLE cms_customer_notes (
  email      TEXT PRIMARY KEY COLLATE NOCASE,
  note       TEXT NOT NULL DEFAULT '',
  tags       TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);

CREATE TABLE cms_addresses (
  id          TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES cms_customers(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  phone       TEXT NOT NULL DEFAULT '',
  country     TEXT NOT NULL,
  city        TEXT NOT NULL,
  address     TEXT NOT NULL,           -- street, or a carrier branch / locker
  postal_code TEXT NOT NULL DEFAULT '',
  is_default  INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL
);
CREATE INDEX cms_addresses_customer ON cms_addresses(customer_id);

-- ── Staff ────────────────────────────────────────────────────────────────
CREATE TABLE cms_admins (
  id            TEXT PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name          TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'staff' CHECK (role IN ('owner','staff')),
  created_at    INTEGER NOT NULL
);

CREATE TABLE cms_sessions (
  token_hash TEXT PRIMARY KEY,           -- SHA-256 of the cookie value
  kind       TEXT NOT NULL CHECK (kind IN ('customer','admin')),
  subject_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX cms_sessions_subject ON cms_sessions(kind, subject_id);

CREATE TABLE cms_tokens (
  token_hash TEXT PRIMARY KEY,
  kind       TEXT NOT NULL,
  subject    TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at    INTEGER
);

CREATE TABLE cms_login_attempts (
  key TEXT NOT NULL,
  at  INTEGER NOT NULL
);
CREATE INDEX cms_login_attempts_key ON cms_login_attempts(key, at);

-- ── Order extension (1:1 with the orders row) ─────────────────────
CREATE TABLE cms_order_meta (
  order_id            TEXT PRIMARY KEY REFERENCES orders(id),
  source              TEXT NOT NULL DEFAULT 'web' CHECK (source IN ('web','admin')),
  shipping_cents      INTEGER CHECK (shipping_cents IS NULL OR shipping_cents >= 0),
  invoice_total_cents INTEGER,
  btcpay_invoice_id   TEXT UNIQUE,
  checkout_link       TEXT,
  invoice_status      TEXT,
  invoice_additional  TEXT,
  invoice_checked_at  INTEGER,
  -- Payment sub-state on top of orders.status:
  --   ''                normal
  --   'processing'      payment seen, waiting for confirmations
  --   'invoice_expired' invoice ran out unpaid; staff decide (new invoice or expire)
  --   'needs_attention' partial / invalid / late payment — check BTCPay
  flag                TEXT NOT NULL DEFAULT '' CHECK (flag IN ('','processing','invoice_expired','needs_attention')),
  flag_note           TEXT NOT NULL DEFAULT '',
  paid_at             INTEGER,
  tracking_carrier    TEXT NOT NULL DEFAULT '',
  tracking_number     TEXT NOT NULL DEFAULT '',
  tracking_status     TEXT NOT NULL DEFAULT '',
  tracking_code       TEXT NOT NULL DEFAULT '',
  tracking_checked_at INTEGER,
  shipped_at          INTEGER,
  delivered_at        INTEGER,
  pii_erased_at       INTEGER,
  updated_at          INTEGER NOT NULL
);
CREATE INDEX cms_order_meta_flag ON cms_order_meta(flag);

CREATE TABLE cms_order_events (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id TEXT NOT NULL REFERENCES orders(id),
  at       INTEGER NOT NULL,
  kind     TEXT NOT NULL,                -- system | comment | email | payment | fulfillment
  author   TEXT NOT NULL DEFAULT '',
  message  TEXT NOT NULL
);
CREATE INDEX cms_order_events_order ON cms_order_events(order_id, at);

CREATE TABLE cms_webhook_deliveries (
  delivery_id TEXT PRIMARY KEY,
  received_at INTEGER NOT NULL,
  type        TEXT NOT NULL,
  invoice_id  TEXT
);

-- ── Newsletter ───────────────────────────────────────────────────────────
CREATE TABLE cms_subscribers (
  email        TEXT PRIMARY KEY COLLATE NOCASE,
  status       TEXT NOT NULL CHECK (status IN ('pending','subscribed','unsubscribed')),
  source       TEXT NOT NULL DEFAULT 'form',
  unsub_token  TEXT NOT NULL UNIQUE,
  created_at   INTEGER NOT NULL,
  confirmed_at INTEGER,
  updated_at   INTEGER NOT NULL
);

CREATE TABLE cms_campaigns (
  id         TEXT PRIMARY KEY,
  subject    TEXT NOT NULL,
  body       TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','sending','sent')),
  total      INTEGER NOT NULL DEFAULT 0,
  sent_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  sent_at    INTEGER
);

CREATE TABLE cms_campaign_sends (
  campaign_id TEXT NOT NULL REFERENCES cms_campaigns(id) ON DELETE CASCADE,
  email       TEXT NOT NULL,
  sent_at     INTEGER,
  error       TEXT,
  PRIMARY KEY (campaign_id, email)
);
