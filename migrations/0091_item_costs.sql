-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- What an item costs the shop. A variant can have a cost of its own; empty: the product's. In the store currency, also
-- for a product priced in BTC.
ALTER TABLE product_variants ADD COLUMN cost_cents INTEGER CHECK (cost_cents IS NULL OR (typeof(cost_cents) = 'integer' AND cost_cents >= 0));

-- What one unit of the line cost when it was sold, so later purchases do not change the profit of earlier sales. Empty:
-- sold before this migration, or without a known cost. Reports then use today's cost (src/lib/reports.ts).
ALTER TABLE order_lines ADD COLUMN cost_cents INTEGER;

-- Written by triggers: every order is placed unpaid and becomes paid by a change of its status, whichever way it is paid
-- (also at the counter). A bundle without a cost of its own costs what is in it.
CREATE TRIGGER order_lines_cost_paid
AFTER UPDATE OF status ON orders
WHEN NEW.status = 'paid' AND OLD.status NOT IN ('paid', 'shipped')
BEGIN
  UPDATE order_lines SET cost_cents = COALESCE(
      (SELECT v.cost_cents FROM product_variants v WHERE v.product_slug = substr(order_lines.slug, 1, instr(order_lines.slug || ':', ':') - 1) AND v.id = substr(order_lines.slug, instr(order_lines.slug || ':', ':') + 1)),
      (SELECT p.cost_cents FROM products p WHERE p.slug = substr(order_lines.slug, 1, instr(order_lines.slug || ':', ':') - 1)),
      (SELECT SUM(c.quantity * COALESCE(v.cost_cents, p.cost_cents)) FROM order_line_components c
         LEFT JOIN products p ON p.slug = substr(c.slug, 1, instr(c.slug || ':', ':') - 1)
         LEFT JOIN product_variants v ON v.product_slug = p.slug AND v.id = substr(c.slug, instr(c.slug || ':', ':') + 1)
        WHERE c.order_id = order_lines.order_id AND c.line_slug = order_lines.slug
        GROUP BY c.order_id HAVING COUNT(*) = COUNT(COALESCE(v.cost_cents, p.cost_cents))))
   WHERE order_id = NEW.id AND cost_cents IS NULL;
END;
-- An item added to an order that is already paid.
CREATE TRIGGER order_lines_cost_added
AFTER INSERT ON order_lines
WHEN NEW.cost_cents IS NULL AND EXISTS (SELECT 1 FROM orders WHERE id = NEW.order_id AND status IN ('paid', 'shipped'))
BEGIN
  UPDATE order_lines SET cost_cents = COALESCE(
      (SELECT v.cost_cents FROM product_variants v WHERE v.product_slug = substr(NEW.slug, 1, instr(NEW.slug || ':', ':') - 1) AND v.id = substr(NEW.slug, instr(NEW.slug || ':', ':') + 1)),
      (SELECT p.cost_cents FROM products p WHERE p.slug = substr(NEW.slug, 1, instr(NEW.slug || ':', ':') - 1)))
   WHERE order_id = NEW.order_id AND slug = NEW.slug;
END;
-- And when it is a bundle: its items are written after its line, so the last of them makes the sum complete.
CREATE TRIGGER order_lines_cost_added_bundle
AFTER INSERT ON order_line_components
WHEN EXISTS (SELECT 1 FROM orders WHERE id = NEW.order_id AND status IN ('paid', 'shipped'))
  AND (SELECT cost_cents FROM products WHERE slug = NEW.line_slug) IS NULL
BEGIN
  UPDATE order_lines SET cost_cents = (SELECT SUM(c.quantity * COALESCE(v.cost_cents, p.cost_cents)) FROM order_line_components c
         LEFT JOIN products p ON p.slug = substr(c.slug, 1, instr(c.slug || ':', ':') - 1)
         LEFT JOIN product_variants v ON v.product_slug = p.slug AND v.id = substr(c.slug, instr(c.slug || ':', ':') + 1)
        WHERE c.order_id = NEW.order_id AND c.line_slug = NEW.line_slug
        GROUP BY c.order_id HAVING COUNT(*) = COUNT(COALESCE(v.cost_cents, p.cost_cents)))
   WHERE order_id = NEW.order_id AND slug = NEW.line_slug;
END;
