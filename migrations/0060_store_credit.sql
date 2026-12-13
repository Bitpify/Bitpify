-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Store credit (roadmap P1.6): an append-only ledger of balances that can pay part or all of an order.
-- An account's balance is the sum of its entries. Entries are never changed or removed: a correction is a new entry.
-- account: 'credit:<customer id>'. Amounts are signed integer minor units of the currency.
CREATE TABLE ledger_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account TEXT NOT NULL,
  currency TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (typeof(amount_cents) = 'integer' AND amount_cents <> 0),
  -- adjust: added or removed by staff. hold: taken by an order when it is placed. release: given back because
  -- that order was cancelled or expired. excess: the part given back early because the order came to less.
  -- refund: given back by a refund. issue: the opening value of a gift card.
  -- close: zeroed because the account was deleted.
  kind TEXT NOT NULL CHECK (kind IN ('adjust', 'hold', 'excess', 'release', 'refund', 'issue', 'close')),
  order_id TEXT,
  -- A staff form's one-time value, so sending it twice records one entry.
  once_key TEXT UNIQUE,
  note TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX ledger_entries_account ON ledger_entries (account, currency);
CREATE INDEX ledger_entries_order ON ledger_entries (order_id) WHERE order_id IS NOT NULL;
-- An order holds from an account once, gets an excess back once and the rest back once, and a gift card is opened once.
CREATE UNIQUE INDEX ledger_entries_once ON ledger_entries (order_id, account, kind) WHERE kind IN ('hold', 'excess', 'release');
CREATE UNIQUE INDEX ledger_entries_issue_once ON ledger_entries (account) WHERE kind = 'issue';

-- No balance ever goes below zero, whoever writes and however many write at once.
CREATE TRIGGER ledger_entries_no_overdraft BEFORE INSERT ON ledger_entries
WHEN NEW.amount_cents < 0
BEGIN
  SELECT RAISE(ABORT, 'ledger_insufficient')
  WHERE (SELECT COALESCE(SUM(amount_cents), 0) FROM ledger_entries WHERE account = NEW.account AND currency = NEW.currency) + NEW.amount_cents < 0;
END;

CREATE TRIGGER ledger_entries_no_delete BEFORE DELETE ON ledger_entries
BEGIN
  SELECT RAISE(ABORT, 'ledger_append_only');
END;

-- Only the note may change (blanked when a customer is erased).
CREATE TRIGGER ledger_entries_no_update BEFORE UPDATE OF id, account, currency, amount_cents, kind, order_id, once_key, created_by, created_at ON ledger_entries
BEGIN
  SELECT RAISE(ABORT, 'ledger_append_only');
END;

-- What an order is paying from balances. The Bitcoin invoice is for the rest.
ALTER TABLE orders ADD COLUMN tender_cents INTEGER NOT NULL DEFAULT 0;

-- A refund goes to 'bitcoin' (through the payment app) or back to a balance ('credit').
ALTER TABLE order_refunds ADD COLUMN method TEXT NOT NULL DEFAULT 'bitcoin';
