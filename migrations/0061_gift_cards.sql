-- Gift cards (roadmap P1.7), on the balance ledger of 0060: the account 'gift:<card id>' holds what a card is worth.
-- A gift card is a digital product with gift_card = 1; its price (or its variants' prices) are the denominations.
ALTER TABLE products ADD COLUMN gift_card INTEGER NOT NULL DEFAULT 0;
-- Snapshot at order time, so a product changed later does not change what an order sold.
ALTER TABLE order_lines ADD COLUMN gift_card INTEGER NOT NULL DEFAULT 0;

-- The code itself is never stored: only its keyed hash (PII_INDEX_KEY) and its last 4 characters.
CREATE TABLE gift_cards (
  id TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL UNIQUE,
  last4 TEXT NOT NULL,
  currency TEXT NOT NULL,
  value_cents INTEGER NOT NULL CHECK (typeof(value_cents) = 'integer' AND value_cents > 0),
  order_id TEXT NOT NULL,
  line_slug TEXT NOT NULL,
  unit_no INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  emailed_at INTEGER,
  -- Disabled: cannot be spent until staff enable it again. Voided: its balance was removed for good.
  disabled_at INTEGER,
  voided_at INTEGER,
  -- One card per unit sold, however often issuing runs.
  UNIQUE (order_id, line_slug, unit_no)
);

-- Checked in the same batch that holds the money, so a card disabled during checkout cannot be spent.
CREATE TRIGGER ledger_entries_gift_usable BEFORE INSERT ON ledger_entries
WHEN NEW.kind = 'hold' AND NEW.account LIKE 'gift:%'
BEGIN
  SELECT RAISE(ABORT, 'ledger_insufficient')
  WHERE NOT EXISTS (SELECT 1 FROM gift_cards WHERE 'gift:' || id = NEW.account AND disabled_at IS NULL AND voided_at IS NULL);
END;
