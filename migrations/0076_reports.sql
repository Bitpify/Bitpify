-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Reports (src/lib/reports.ts) and products with hundreds of variants. Only adds a table and two indexes.

-- The scheduled report email (src/lib/reportEmail.ts): one row per period and owner account. It is claimed before the
-- email is sent, so a cron that runs twice sends it once. No email address and no figures are stored.
CREATE TABLE report_sends (
  period TEXT NOT NULL,
  admin_id TEXT NOT NULL,
  claimed_at INTEGER NOT NULL,
  sent_at INTEGER,
  attempts INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (period, admin_id)
);

-- Reports read the paid orders changed since the start of their period.
CREATE INDEX IF NOT EXISTS orders_status_updated ON orders (status, updated_at);
-- Removing hundreds of variants asks for each whether an order line refers to it.
CREATE INDEX IF NOT EXISTS order_lines_slug ON order_lines (slug);
