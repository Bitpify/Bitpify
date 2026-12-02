-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Bitpify Email (0045): designed campaigns, scheduling, automations, click
-- counts and bounce protection. See lib/email.ts.

-- Campaign content as blocks (core/emailBlocks.ts). NULL = a plain-text
-- campaign written before 0045, which still renders from `body`.
ALTER TABLE cms_campaigns ADD COLUMN blocks TEXT;
-- The line inbox apps show after the subject.
ALTER TABLE cms_campaigns ADD COLUMN preheader TEXT NOT NULL DEFAULT '';
-- A draft with a time is sent by the cron at that time.
ALTER TABLE cms_campaigns ADD COLUMN scheduled_at INTEGER;
-- Add utm_* tags to links that point at the shop.
ALTER TABLE cms_campaigns ADD COLUMN utm INTEGER NOT NULL DEFAULT 1;
-- Frozen when sending starts, so every batch sends the same email.
ALTER TABLE cms_campaigns ADD COLUMN rendered_html TEXT;
ALTER TABLE cms_campaigns ADD COLUMN rendered_text TEXT;

-- Each link in an email goes through /email/l/<owner>/<id>, which counts the
-- click and redirects. Counts only: nothing says who clicked.
-- owner = 'c:<campaign id>' or 'a:<automation key>'.
CREATE TABLE cms_email_links (
  owner  TEXT NOT NULL,
  id     INTEGER NOT NULL,
  url    TEXT NOT NULL,
  label  TEXT NOT NULL DEFAULT '',
  clicks INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (owner, id),
  UNIQUE (owner, url)
);

-- The welcome email (after a subscriber confirms) and the win-back email
-- (a past buyer who hasn't ordered for `days`). Both start switched off.
CREATE TABLE cms_email_automations (
  key        TEXT PRIMARY KEY CHECK (key IN ('welcome','winback')),
  enabled    INTEGER NOT NULL DEFAULT 0,
  subject    TEXT NOT NULL,
  preheader  TEXT NOT NULL DEFAULT '',
  blocks     TEXT NOT NULL,
  days       INTEGER NOT NULL DEFAULT 90 CHECK (days BETWEEN 14 AND 730),
  enabled_at INTEGER,
  sent_count INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

-- Who already got an automation, by the email's blind index, so nobody gets
-- the same one twice.
CREATE TABLE cms_automation_sends (
  key     TEXT NOT NULL,
  email   TEXT NOT NULL,
  sent_at INTEGER NOT NULL,
  PRIMARY KEY (key, email)
);

-- Set by Resend's bounce and spam-complaint webhook; such an address is
-- unsubscribed and gets no more marketing email until it confirms again.
ALTER TABLE cms_subscribers ADD COLUMN suppressed TEXT CHECK (suppressed IN ('bounce','complaint'));
