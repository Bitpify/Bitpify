-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Field-level encryption of customer data (SECURITY.md).
--
-- From here on, every `email` column in cms_* tables holds the email's BLIND
-- INDEX (hex HMAC-SHA256 with PII_INDEX_KEY), not the address. Lookups,
-- joins and UNIQUE keep working on the index. The address itself, names,
-- phones, street addresses and staff notes live in a sealed `pii` blob
-- (src/lib/seal.ts) that only the CMS Worker can open; the plain columns keep
-- '' placeholders (their NOT NULLs stay).
--
-- Existing rows are converted by the CMS cron (src/lib/backlog.ts),
-- 50 per table per minute, until none are left.
ALTER TABLE cms_customers ADD COLUMN pii TEXT;        -- {email, first_name, last_name, phone}
ALTER TABLE cms_addresses ADD COLUMN pii TEXT;        -- {name, phone, country, city, address, postal_code}
ALTER TABLE cms_subscribers ADD COLUMN pii TEXT;      -- {email}
ALTER TABLE cms_customer_notes ADD COLUMN pii TEXT;   -- {note, tags}
