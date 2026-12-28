-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Company accounts (lib/companies.ts). Additive: a shop without companies works as before.
--
-- Names, VAT numbers, addresses and invited emails are sealed like all buyer data (lib/pii.ts), in `pii`.

-- pii: {name, vatId, phone, note}
CREATE TABLE companies (
  id TEXT PRIMARY KEY,
  pii TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- One company per account. 'buyer' orders for it; 'manager' also sees all its orders and keeps its people and addresses.
CREATE TABLE company_members (
  customer_id TEXT PRIMARY KEY REFERENCES cms_customers(id) ON DELETE CASCADE,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'buyer' CHECK (role IN ('buyer', 'manager')),
  created_at INTEGER NOT NULL
);
CREATE INDEX company_members_company ON company_members (company_id);

-- Someone asked to join. They join when they accept it, signed in with that email confirmed. pii: {email}
CREATE TABLE company_invites (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  email_idx TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'buyer' CHECK (role IN ('buyer', 'manager')),
  pii TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  UNIQUE (company_id, email_idx)
);
CREATE INDEX company_invites_email ON company_invites (email_idx);

-- Delivery addresses its buyers can pick at checkout. pii: {label, name, phone, country, city, address, postal_code}
CREATE TABLE company_addresses (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
  pii TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX company_addresses_company ON company_addresses (company_id);

-- The company an order was placed for. Emptied when the company is deleted; the order keeps the name it was made out to.
ALTER TABLE orders ADD COLUMN company_id TEXT;
CREATE INDEX orders_company ON orders (company_id, created_at) WHERE company_id IS NOT NULL;
