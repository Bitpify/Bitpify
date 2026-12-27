-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Stock in several locations (src/core/locations.ts). A shop with no locations keeps its one count per item, stock.qty,
-- and every trigger below does nothing.
--
-- With locations, stock_levels holds the split and stock.qty stays what the online store can sell:
--
--     stock.qty = the sum of an item's levels at active locations that sell online
--
-- The triggers keep that true whichever side a statement writes, in the same transaction:
--   * a write to stock.qty (checkout, returns, CSV, API, ...) is spread over the locations: stock_take, stock_give;
--   * a write to stock_levels (inventory page, moves, point of sale) is added up into stock.qty.
-- changes() counts only the rows a statement changed itself, not what its triggers did, so the guards that read it
-- (stock_write_guard and the like) work as before. D1's meta.changes does count trigger changes.
-- No CASE inside a trigger: some tools that split a migration into statements take its last word for the trigger's.

CREATE TABLE stock_locations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  -- ISO code of the country it is in.
  country TEXT CHECK (country IS NULL OR length(country) = 2),
  -- ISO codes it can ship to, comma separated. Empty: everywhere.
  ships_to TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  online INTEGER NOT NULL DEFAULT 1 CHECK (online IN (0, 1)),
  -- Orders ship from the lowest position first.
  position INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE stock_levels (
  slug TEXT NOT NULL REFERENCES stock (slug) ON DELETE CASCADE,
  location_id INTEGER NOT NULL REFERENCES stock_locations (id),
  qty INTEGER NOT NULL CHECK (typeof(qty) = 'integer' AND qty >= 0),
  PRIMARY KEY (slug, location_id)
);
CREATE INDEX stock_levels_location ON stock_levels (location_id);

-- The units each order holds, by the location they were taken from, newest row last. Per stock key, not per line: the
-- same item on its own and inside a bundle is one pile to pick. Giving units back shrinks the newest rows first.
-- Units taken before the first location was set up have no row here; they go back to the first location.
CREATE TABLE order_stock (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id TEXT NOT NULL REFERENCES orders (id),
  slug TEXT NOT NULL,
  location_id INTEGER NOT NULL REFERENCES stock_locations (id),
  qty INTEGER NOT NULL CHECK (typeof(qty) = 'integer' AND qty > 0)
);
CREATE INDEX order_stock_order ON order_stock (order_id, slug);

-- The one location an order is sold from (point of sale). NULL: any that can ship it.
ALTER TABLE orders ADD COLUMN stock_location_id INTEGER;
-- buyer_country as an ISO code, to match ships_to: buyer_country is kept as it was typed.
ALTER TABLE orders ADD COLUMN ship_country TEXT;

-- Whose units the statements that follow in the same batch move. Set and removed inside one batch (src/core/stock.ts
-- forOrder), so no other request ever sees a row here. No row: nobody's, a plain correction of the count.
CREATE TABLE stock_order (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  order_id TEXT NOT NULL,
  -- Taken from first, whatever its position.
  prefer INTEGER,
  -- 1: removed by the first take.
  once INTEGER NOT NULL DEFAULT 0
);

-- The locations an order may take stock from. reaches: it ships to the buyer (a pickup or an order sold at one location needs no shipping).
CREATE VIEW order_locations AS
  SELECT o.id AS order_id, loc.id AS location_id, loc.position AS position,
         (o.stock_location_id IS NOT NULL OR o.shipping_kind = 'pickup' OR loc.ships_to = ''
           OR instr(',' || loc.ships_to || ',', ',' || COALESCE(o.ship_country, '?') || ',') > 0) AS reaches
    FROM orders o JOIN stock_locations loc
      ON loc.active = 1 AND ((o.stock_location_id IS NULL AND loc.online = 1) OR loc.id = o.stock_location_id);

-- The units an order may take, by item and location. A digital item needs no shipping.
CREATE VIEW order_sources AS
  SELECT x.order_id, v.slug, x.location_id, x.position, v.qty
    FROM order_locations x JOIN stock_levels v ON v.location_id = x.location_id
   WHERE v.qty > 0 AND (x.reaches OR EXISTS (SELECT 1 FROM products p
     WHERE p.slug = substr(v.slug, 1, instr(v.slug || ':', ':') - 1) AND p.kind = 'digital'));

-- One movement of units at a location: insert a row here to make it. units < 0 takes them (for order_id, if given),
-- units > 0 puts them back (off the order_stock row take_id, if given). Nothing is stored in this view.
CREATE VIEW stock_moves AS
  SELECT NULL AS order_id, NULL AS take_id, NULL AS slug, NULL AS location_id, NULL AS units WHERE 0;
CREATE TRIGGER stock_moves_apply
INSTEAD OF INSERT ON stock_moves
BEGIN
  SELECT RAISE(ABORT, 'out_of_stock:' || NEW.slug)
   WHERE NEW.units < 0 AND COALESCE((SELECT qty FROM stock_levels WHERE slug = NEW.slug AND location_id = NEW.location_id), 0) + NEW.units < 0;
  INSERT INTO order_stock (order_id, slug, location_id, qty)
    SELECT NEW.order_id, NEW.slug, NEW.location_id, -NEW.units WHERE NEW.units < 0 AND NEW.order_id IS NOT NULL;
  DELETE FROM order_stock WHERE id = NEW.take_id AND qty = NEW.units;
  UPDATE order_stock SET qty = qty - NEW.units WHERE id = NEW.take_id;
  INSERT INTO stock_levels (slug, location_id, qty)
    SELECT NEW.slug, NEW.location_id, 0 WHERE NOT EXISTS (SELECT 1 FROM stock_levels WHERE slug = NEW.slug AND location_id = NEW.location_id);
  UPDATE stock_levels SET qty = qty + NEW.units WHERE slug = NEW.slug AND location_id = NEW.location_id;
END;

-- stock.qty went below what the locations hold: take the difference from them. For an order, only from the locations it
-- may use (order_sources): what they can't cover aborts the batch, like any short stock.
CREATE TRIGGER stock_take
AFTER UPDATE OF qty ON stock
WHEN EXISTS (SELECT 1 FROM stock_locations)
 AND NEW.qty < (SELECT COALESCE(SUM(v.qty), 0) FROM stock_levels v JOIN stock_locations l ON l.id = v.location_id WHERE v.slug = NEW.slug AND l.active = 1 AND l.online = 1)
BEGIN
  INSERT INTO stock_moves (order_id, take_id, slug, location_id, units)
    SELECT order_id, NULL, NEW.slug, location_id, -MIN(qty, need - ahead)
      FROM (SELECT c.order_id, v.location_id, v.qty,
                   (SELECT SUM(a.qty) FROM stock_levels a JOIN stock_locations b ON b.id = a.location_id WHERE a.slug = NEW.slug AND b.active = 1 AND b.online = 1) - NEW.qty AS need,
                   SUM(v.qty) OVER (ORDER BY COALESCE(v.location_id = c.prefer, 0) DESC, l.position, l.id ROWS UNBOUNDED PRECEDING) - v.qty AS ahead
              FROM stock_levels v JOIN stock_locations l ON l.id = v.location_id LEFT JOIN stock_order c ON c.id = 1
             WHERE v.slug = NEW.slug AND v.qty > 0
               AND ((c.order_id IS NULL AND l.active = 1 AND l.online = 1)
                 OR EXISTS (SELECT 1 FROM order_sources s WHERE s.order_id = c.order_id AND s.slug = NEW.slug AND s.location_id = v.location_id)))
     WHERE ahead < need;
  SELECT RAISE(ABORT, 'out_of_stock:' || NEW.slug)
   WHERE NEW.qty <> (SELECT COALESCE(SUM(v.qty), 0) FROM stock_levels v JOIN stock_locations l ON l.id = v.location_id WHERE v.slug = NEW.slug AND l.active = 1 AND l.online = 1);
  DELETE FROM stock_order WHERE once = 1;
END;

-- stock.qty went above it: units come in. An order's go back to where they were taken from; the rest, and any plain
-- increase, to the first location that sells online. (Units that go back to a location that doesn't sell online leave
-- stock.qty as it was: stock_levels_* below set it.)
CREATE TRIGGER stock_give
AFTER UPDATE OF qty ON stock
WHEN EXISTS (SELECT 1 FROM stock_locations)
 AND NEW.qty > (SELECT COALESCE(SUM(v.qty), 0) FROM stock_levels v JOIN stock_locations l ON l.id = v.location_id WHERE v.slug = NEW.slug AND l.active = 1 AND l.online = 1)
BEGIN
  INSERT INTO stock_moves (order_id, take_id, slug, location_id, units)
    SELECT NULL, id, NEW.slug, location_id, MIN(qty, back - ahead)
      FROM (SELECT t.id, t.location_id, t.qty,
                   NEW.qty - (SELECT COALESCE(SUM(a.qty), 0) FROM stock_levels a JOIN stock_locations b ON b.id = a.location_id WHERE a.slug = NEW.slug AND b.active = 1 AND b.online = 1) AS back,
                   SUM(t.qty) OVER (ORDER BY t.id DESC ROWS UNBOUNDED PRECEDING) - t.qty AS ahead
              FROM order_stock t JOIN stock_order c ON c.id = 1 AND t.order_id = c.order_id WHERE t.slug = NEW.slug)
     WHERE ahead < back
    UNION ALL
    SELECT NULL, NULL, NEW.slug, (SELECT id FROM stock_locations WHERE active = 1 AND online = 1 ORDER BY position, id LIMIT 1), rest
      FROM (SELECT NEW.qty - (SELECT COALESCE(SUM(a.qty), 0) FROM stock_levels a JOIN stock_locations b ON b.id = a.location_id WHERE a.slug = NEW.slug AND b.active = 1 AND b.online = 1)
                 - (SELECT COALESCE(SUM(t.qty), 0) FROM order_stock t JOIN stock_order c ON c.id = 1 AND t.order_id = c.order_id WHERE t.slug = NEW.slug) AS rest)
     WHERE rest > 0;
END;

-- A new item made with stock (CSV import).
CREATE TRIGGER stock_new
AFTER INSERT ON stock
WHEN NEW.qty > 0 AND EXISTS (SELECT 1 FROM stock_locations)
BEGIN
  INSERT INTO stock_levels (slug, location_id, qty)
    SELECT NEW.slug, id, NEW.qty FROM stock_locations WHERE active = 1 AND online = 1 ORDER BY position, id LIMIT 1;
END;

-- A level changed: stock.qty is the sum again.
CREATE TRIGGER stock_levels_insert
AFTER INSERT ON stock_levels
BEGIN
  UPDATE stock SET qty = (SELECT COALESCE(SUM(v.qty), 0) FROM stock_levels v JOIN stock_locations l ON l.id = v.location_id WHERE v.slug = NEW.slug AND l.active = 1 AND l.online = 1),
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
   WHERE slug = NEW.slug
     AND qty <> (SELECT COALESCE(SUM(v.qty), 0) FROM stock_levels v JOIN stock_locations l ON l.id = v.location_id WHERE v.slug = NEW.slug AND l.active = 1 AND l.online = 1);
END;
CREATE TRIGGER stock_levels_update
AFTER UPDATE OF qty ON stock_levels
BEGIN
  UPDATE stock SET qty = (SELECT COALESCE(SUM(v.qty), 0) FROM stock_levels v JOIN stock_locations l ON l.id = v.location_id WHERE v.slug = NEW.slug AND l.active = 1 AND l.online = 1),
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
   WHERE slug = NEW.slug
     AND qty <> (SELECT COALESCE(SUM(v.qty), 0) FROM stock_levels v JOIN stock_locations l ON l.id = v.location_id WHERE v.slug = NEW.slug AND l.active = 1 AND l.online = 1);
END;

-- The first location takes over all the stock there is. There is always an active location that sells online, so units
-- that come in have somewhere to go.
CREATE TRIGGER stock_locations_insert
AFTER INSERT ON stock_locations
BEGIN
  SELECT RAISE(ABORT, 'no_online_location') WHERE NOT EXISTS (SELECT 1 FROM stock_locations WHERE active = 1 AND online = 1);
  INSERT INTO stock_levels (slug, location_id, qty)
    SELECT slug, NEW.id, qty FROM stock WHERE qty > 0 AND (SELECT COUNT(*) FROM stock_locations) = 1;
END;
CREATE TRIGGER stock_locations_update
AFTER UPDATE OF active, online ON stock_locations
WHEN NEW.active <> OLD.active OR NEW.online <> OLD.online
BEGIN
  SELECT RAISE(ABORT, 'no_online_location') WHERE NOT EXISTS (SELECT 1 FROM stock_locations WHERE active = 1 AND online = 1);
  UPDATE stock SET qty = (SELECT COALESCE(SUM(v.qty), 0) FROM stock_levels v JOIN stock_locations l ON l.id = v.location_id WHERE v.slug = stock.slug AND l.active = 1 AND l.online = 1),
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
   WHERE slug IN (SELECT slug FROM stock_levels WHERE location_id = NEW.id AND qty > 0);
END;

-- New stock set aside for a waiting order (backorder_fills, 0069): recorded for that order, from the location that
-- already holds most of it when it can.
CREATE TRIGGER backorder_fills_order
BEFORE INSERT ON backorder_fills
WHEN EXISTS (SELECT 1 FROM stock_locations)
BEGIN
  DELETE FROM stock_order;
  INSERT INTO stock_order (id, order_id, prefer, once)
    SELECT 1, NEW.order_id, (SELECT location_id FROM order_stock WHERE order_id = NEW.order_id GROUP BY location_id ORDER BY SUM(qty) DESC, location_id LIMIT 1), 1;
END;
