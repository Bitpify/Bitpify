-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Product add-ons: engraving, gift wrapping, a paid extra (core/addons.ts). Additive: no product has any until one is
-- set up, and every order made before keeps its totals.
--
-- products.addons: JSON list of {"id","kind","name","help","required","price","max","choices"}. Prices are in the
-- product's own price unit (minor units of the store currency, or sats).
ALTER TABLE products ADD COLUMN addons TEXT NOT NULL DEFAULT '[]';

-- What the add-ons of a line cost in all. line_cents stays the product's price times the quantity; the buyer pays both.
ALTER TABLE order_lines ADD COLUMN addon_cents INTEGER NOT NULL DEFAULT 0 CHECK (typeof(addon_cents) = 'integer' AND addon_cents >= 0);

-- One row per set of choices on a line: "2 of these, engraved ANNA". Units of a line that no row covers are plain ones.
-- items: JSON list of {"id","name","choice","cents","text"} as ordered; "text": 1 means the buyer typed something.
-- What they typed is buyer data: it is only in pii, sealed (lib/pii.ts), and goes when the order's details are erased.
CREATE TABLE order_line_addons (
  order_id   TEXT NOT NULL REFERENCES orders (id),
  n          INTEGER NOT NULL,
  line_slug  TEXT NOT NULL,
  units      INTEGER NOT NULL CHECK (typeof(units) = 'integer' AND units > 0),
  unit_cents INTEGER NOT NULL CHECK (typeof(unit_cents) = 'integer' AND unit_cents >= 0),
  items      TEXT NOT NULL,
  pii        TEXT,
  PRIMARY KEY (order_id, n)
);

-- Aborts an order whose product changed its add-ons between reading them and writing the order.
CREATE TABLE addon_guard (sentinel INTEGER PRIMARY KEY CHECK (sentinel = 0));
CREATE TRIGGER addon_guard_abort BEFORE INSERT ON addon_guard FOR EACH ROW WHEN NEW.sentinel <> 0
BEGIN
  SELECT RAISE(ABORT, 'addons_changed');
END;
