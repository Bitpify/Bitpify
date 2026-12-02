-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Staff permissions (src/lib/permissions.ts). The owner ignores this column.
-- Comma list of areas: orders, customers, export, products, discounts,
-- content, theme, shipping, analytics, newsletter, settings.
ALTER TABLE cms_admins ADD COLUMN permissions TEXT NOT NULL DEFAULT '';

-- Staff added before this migration could open every area, so they keep
-- all of them; the owner can narrow each one in Settings → Staff.
UPDATE cms_admins
   SET permissions = 'orders,customers,export,products,discounts,content,theme,shipping,analytics,newsletter,settings'
 WHERE role = 'staff';
