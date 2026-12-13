-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Product bundles (src/core/bundles.ts): a product made of set quantities of other products or variants. A bundle
-- has no stock of its own: selling one takes its items out of their stock. Nothing changes for a shop without bundles.

-- What one unit of a bundle contains today. slug is the item's stock key: `<slug>` or `<slug>:<variant id>`.
CREATE TABLE bundle_items (
  bundle_slug TEXT NOT NULL REFERENCES products (slug),
  slug TEXT NOT NULL REFERENCES stock (slug),
  quantity INTEGER NOT NULL CHECK (typeof(quantity) = 'integer' AND quantity BETWEEN 1 AND 100),
  position INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (bundle_slug, slug)
);
CREATE INDEX bundle_items_slug ON bundle_items (slug);

-- No bundle inside a bundle, whichever way round two requests save them.
CREATE TRIGGER bundle_items_no_nesting
BEFORE INSERT ON bundle_items
BEGIN
  SELECT RAISE(ABORT, 'bundle_nested')
   WHERE substr(NEW.slug, 1, instr(NEW.slug || ':', ':') - 1) = NEW.bundle_slug
      OR EXISTS (SELECT 1 FROM bundle_items WHERE substr(slug, 1, instr(slug || ':', ':') - 1) = NEW.bundle_slug)
      OR EXISTS (SELECT 1 FROM bundle_items WHERE bundle_slug = substr(NEW.slug, 1, instr(NEW.slug || ':', ':') - 1));
END;

-- What a bundle line of an order contained when it was ordered, per unit of the line. Stock is returned from these
-- rows, never from bundle_items, so editing a bundle later does not move the wrong stock.
CREATE TABLE order_line_components (
  order_id TEXT NOT NULL REFERENCES orders (id),
  line_slug TEXT NOT NULL,
  slug TEXT NOT NULL REFERENCES stock (slug),
  quantity INTEGER NOT NULL CHECK (typeof(quantity) = 'integer' AND quantity > 0),
  name TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (order_id, line_slug, slug)
);
CREATE INDEX order_line_components_slug ON order_line_components (slug);

-- The stock each order line holds: the line itself, or, for a bundle line, its recorded items. Every statement that
-- gives an order's stock back reads this.
CREATE VIEW order_line_stock AS
  SELECT l.order_id, l.slug AS line_slug, l.slug AS slug, 1 AS per_unit, l.quantity AS units
    FROM order_lines l
   WHERE NOT EXISTS (SELECT 1 FROM order_line_components c WHERE c.order_id = l.order_id AND c.line_slug = l.slug)
  UNION ALL
  SELECT l.order_id, l.slug AS line_slug, c.slug AS slug, c.quantity AS per_unit, c.quantity * l.quantity AS units
    FROM order_lines l JOIN order_line_components c ON c.order_id = l.order_id AND c.line_slug = l.slug;

-- A stock row an order's bundle line refers to is kept, like one an order line refers to.
CREATE TRIGGER order_line_components_keep_stock
BEFORE DELETE ON stock
WHEN EXISTS (SELECT 1 FROM order_line_components WHERE slug = OLD.slug)
BEGIN
  SELECT RAISE(IGNORE);
END;

-- Aborts an order whose bundle was edited between reading its items and writing the order.
CREATE TABLE bundle_guard (sentinel INTEGER PRIMARY KEY CHECK (sentinel = 0));
CREATE TRIGGER bundle_guard_abort BEFORE INSERT ON bundle_guard FOR EACH ROW WHEN NEW.sentinel <> 0
BEGIN
  SELECT RAISE(ABORT, 'bundle_changed');
END;
