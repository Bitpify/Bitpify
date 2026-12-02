-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Store analytics without cookies or IP addresses (core/analytics.ts).
-- A visitor is a hash of (daily random salt, IP, user agent). The salt is
-- deleted after the day ends, so a hash can't be tied back to an IP or
-- linked across days. Hits are kept for ANALYTICS_RETENTION_DAYS.
CREATE TABLE analytics_hits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  day TEXT NOT NULL,
  ts INTEGER NOT NULL,
  visitor TEXT NOT NULL CHECK (length(visitor) = 16),
  kind TEXT NOT NULL CHECK (kind IN ('view', 'cart', 'checkout')),
  path TEXT NOT NULL,
  product TEXT,
  referrer TEXT,
  source TEXT,
  country TEXT,
  device TEXT CHECK (device IN ('desktop', 'mobile', 'tablet'))
);
CREATE INDEX analytics_hits_day ON analytics_hits (day, kind);

CREATE TABLE analytics_salts (
  day TEXT PRIMARY KEY,
  salt TEXT NOT NULL
);
