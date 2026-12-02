-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Product reviews (roadmap item 3). Off until Settings → Product reviews turns them on.
-- A review keeps no email and no full name: only the name as shown ("Mara L.") and the
-- email's blind index (core/seal.ts), which finds the buyer's orders, stops a second
-- review of the same product, and erases their reviews with their account.
CREATE TABLE product_reviews (
  id TEXT PRIMARY KEY,                      -- 16 hex
  product_slug TEXT NOT NULL,
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  display_name TEXT NOT NULL,
  email_idx TEXT NOT NULL,
  -- The delivered order that proves the purchase: set only when the reviewer proved the
  -- email (a signed review link, or a signed-in account), so the badge can't be borrowed.
  order_id TEXT,
  verified INTEGER NOT NULL DEFAULT 0 CHECK (verified IN (0, 1)),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  reply TEXT NOT NULL DEFAULT '',           -- the shop's public answer
  reply_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  moderated_at INTEGER,
  moderated_by TEXT,
  UNIQUE (product_slug, email_idx)
);
CREATE INDEX product_reviews_shown ON product_reviews(product_slug, status, created_at);
CREATE INDEX product_reviews_queue ON product_reviews(status, created_at);
CREATE INDEX product_reviews_email ON product_reviews(email_idx);

-- Review request emails: one per order, ever.
CREATE TABLE review_requests (
  order_id TEXT PRIMARY KEY,
  sent_at INTEGER NOT NULL,
  result TEXT NOT NULL DEFAULT 'sent'       -- sent | failed | skipped (unsubscribed, nothing to review)
);
