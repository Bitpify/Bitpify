-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Staff sessions know when they were last used, from which browser and country (shown to their owner
-- on Settings → Staff so they can sign out any they don't recognise), and expire when idle.
ALTER TABLE cms_sessions ADD COLUMN last_seen INTEGER;
ALTER TABLE cms_sessions ADD COLUMN ua TEXT;
ALTER TABLE cms_sessions ADD COLUMN country TEXT;

-- Browsers a staff member has signed in from. A sign-in from one not on this list triggers an email to them.
CREATE TABLE cms_admin_devices (
  admin_id    TEXT NOT NULL REFERENCES cms_admins(id) ON DELETE CASCADE,
  device_hash TEXT NOT NULL,
  first_seen  INTEGER NOT NULL,
  PRIMARY KEY (admin_id, device_hash)
);
