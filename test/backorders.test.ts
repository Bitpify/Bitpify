// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { getProduct, loadProducts, seedCatalog } from "../src/core/catalog.ts";
import { isShipDate, readBackorderDates, today } from "../src/core/backorders.ts";
import { saveBundle } from "../src/core/bundles.ts";
import { applyPlan, exportCsv, planImport } from "../src/core/productCsv.ts";
import { productFeed } from "../src/core/productFeed.ts";
import { createOrderId, editReservedOrder, ensureStockRows, readShopStock, readStock, recordReturn, restockOrder, reopenExpiredOrder, reserveOrder, restoreOrder, StockError, type ReserveOrderInput } from "../src/core/stock.ts";
import { fillBackorders } from "../src/lib/backorders.ts";
import { applyMigrations } from "./sql.ts";

// Products from the example store.config.ts.
const WHITE = "silver-bar-1oz";
const RED = "gold-chip";
const SOON = "2099-03-31";
const LATER = "2099-06-30";

let mf: Miniflare;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;

before(async () => {
  mf = newMiniflare({ modules: true, script: `export default { async fetch() { return new Response("ok"); } }`, d1Databases: { DB: "backorders" }, d1Persist: false });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  await seedCatalog(db);
  await ensureStockRows(db);
});

beforeEach(async () => {
  for (const table of ["backorder_fills", "order_line_components", "bundle_items", "cms_order_events", "order_returns", "order_lines", "cms_order_meta", "orders"]) await db.prepare(`DELETE FROM ${table}`).run();
  await db.prepare("UPDATE stock SET backorder_date = NULL, qty = 0").run();
  await db.prepare("UPDATE products SET kind = 'physical'").run();
});

after(async () => {
  await mf.dispose();
});

const set = (slug: string, qty: number, date: string | null = null) => db.prepare("UPDATE stock SET qty = ?2, backorder_date = ?3 WHERE slug = ?1").bind(slug, qty, date).run();
const qty = (slug: string) => readStock(db, slug);
const line = (id: string, slug = WHITE) =>
  db.prepare("SELECT quantity, backorder_qty, backorder_owed, backorder_date FROM order_lines WHERE order_id = ?1 AND slug = ?2").bind(id, slug)
    .first<{ quantity: number; backorder_qty: number; backorder_owed: number; backorder_date: string | null }>();
const order = (lines: ReserveOrderInput["lines"], extra: Partial<ReserveOrderInput> = {}) =>
  reserveOrder(db, { id: createOrderId(), lines, buyerName: "Ada Lovelace", buyerEmail: "ada@example.com", buyerCountry: "Portugal", ...extra });
const refused = (code: string) => (e: unknown) => e instanceof StockError && e.code === code;

test("ship dates are real calendar dates", () => {
  assert.ok(isShipDate("2028-02-29"));
  for (const bad of ["2027-02-29", "2027-13-01", "27-01-01", "2027-01-01x", ""]) assert.equal(isShipDate(bad), false, bad);
});

test("without a ship date, or once it has passed, an item still sells only from stock", async () => {
  await set(WHITE, 1);
  await assert.rejects(order([{ slug: WHITE, quantity: 2 }]), refused("unavailable"));
  await set(WHITE, 1, "2020-01-01");
  await assert.rejects(order([{ slug: WHITE, quantity: 2 }]), refused("unavailable"));
  assert.equal(await qty(WHITE), 1);
  assert.deepEqual((await readShopStock(db, await loadProducts(db))).backorder, {});
});

test("a date of today still counts; a digital product never backorders", async () => {
  await set(WHITE, 0, today());
  const a = await order([{ slug: WHITE, quantity: 1 }]);
  assert.equal((await line(a.id))!.backorder_owed, 1);
  await db.prepare("UPDATE products SET kind = 'digital' WHERE slug = ?1").bind(RED).run();
  await set(RED, 0, SOON);
  await assert.rejects(order([{ slug: RED, quantity: 1 }]), refused("unavailable"));
  assert.equal((await readShopStock(db, await loadProducts(db))).backorder[RED], undefined);
});

test("an order takes what stock there is, records the rest, and restore gives back only what it took", async () => {
  await set(WHITE, 2, SOON);
  const a = await order([{ slug: WHITE, quantity: 5 }]);
  assert.equal(await qty(WHITE), 0);
  assert.deepEqual(await line(a.id), { quantity: 5, backorder_qty: 3, backorder_owed: 3, backorder_date: SOON });
  assert.equal((await restoreOrder(db, a.id, "cancelled")).restored, true);
  assert.equal(await qty(WHITE), 2);
  assert.equal((await restoreOrder(db, a.id, "cancelled")).restored, false);
  assert.equal(await qty(WHITE), 2);

  // Expired and reopened: the units that were taken are taken again, the backordered ones stay owed.
  const c = await order([{ slug: WHITE, quantity: 5 }]);
  await restoreOrder(db, c.id, "expired");
  assert.equal(await qty(WHITE), 2);
  await reopenExpiredOrder(db, c.id, { releaseAt: null });
  assert.equal(await qty(WHITE), 0);
  assert.equal((await line(c.id))!.backorder_owed, 3);
  await restoreOrder(db, c.id, "expired");
  assert.equal(await qty(WHITE), 2);

  // Fully from stock: nothing recorded.
  const b = await order([{ slug: WHITE, quantity: 2 }]);
  assert.deepEqual(await line(b.id), { quantity: 2, backorder_qty: 0, backorder_owed: 0, backorder_date: null });
});

test("a checkout is refused when it would backorder a line the buyer did not see as such", async () => {
  await set(WHITE, 0, SOON);
  for (const seenBackorders of [{}, { [WHITE]: LATER }] as Record<string, string>[]) {
    await assert.rejects(order([{ slug: WHITE, quantity: 1 }], { seenBackorders }), (e: unknown) => e instanceof StockError && e.code === "backorder" && e.slug === WHITE);
  }
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM orders").first<{ n: number }>())!.n, 0);
  await order([{ slug: WHITE, quantity: 1 }], { seenBackorders: { [WHITE]: SOON } });
  // Shown as backordered but stock came back meanwhile: an ordinary order.
  await set(WHITE, 4, SOON);
  const c = await order([{ slug: WHITE, quantity: 1 }], { seenBackorders: {} });
  assert.equal((await line(c.id))!.backorder_qty, 0);
});

test("race: concurrent orders share the stock once, and the rest are backordered", async () => {
  await set(WHITE, 3, SOON);
  await set(RED, 3);
  const made = await Promise.all(Array.from({ length: 10 }, () => order([{ slug: WHITE, quantity: 1 }])));
  const lines = await Promise.all(made.map((o) => line(o.id)));
  assert.equal(lines.reduce((n, l) => n + l!.quantity - l!.backorder_owed, 0), 3, "exactly the stock was taken");
  assert.equal(await qty(WHITE), 0);
  // The item without the setting keeps its guard in the same orders: 3 succeed, the rest roll back whole.
  const both = await Promise.allSettled(Array.from({ length: 10 }, () => order([{ slug: WHITE, quantity: 1 }, { slug: RED, quantity: 1 }])));
  assert.equal(both.filter((r) => r.status === "fulfilled").length, 3);
  assert.equal(await qty(RED), 0);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM order_lines WHERE slug = ?1").bind(WHITE).first<{ n: number }>())!.n, 13);
});

test("race: new stock fills waiting lines once, paid orders first, and never goes below 0", async () => {
  await set(WHITE, 0, SOON);
  const unpaid = await order([{ slug: WHITE, quantity: 3 }]);
  const paid = await order([{ slug: WHITE, quantity: 3 }]);
  await db.prepare("UPDATE orders SET status = 'paid' WHERE id = ?1").bind(paid.id).run();
  await set(WHITE, 4, SOON);
  const moved = await Promise.all([fillBackorders(db), fillBackorders(db), fillBackorders(db)]);
  assert.equal(moved.reduce((a, b) => a + b, 0), 4);
  assert.equal(await qty(WHITE), 0);
  assert.deepEqual(await line(paid.id), { quantity: 3, backorder_qty: 3, backorder_owed: 0, backorder_date: SOON });
  assert.equal((await line(unpaid.id))!.backorder_owed, 2);
  // A cancelled order gives back what was set aside for it, and that goes to the next in line.
  await restoreOrder(db, unpaid.id, "cancelled");
  assert.equal(await qty(WHITE), 1);
  assert.equal(await fillBackorders(db), 0, "nobody is waiting");
});

test("editing an order request keeps its promise, and a setting turned off can't add to it", async () => {
  await set(WHITE, 1, SOON);
  const a = await order([{ slug: WHITE, quantity: 3 }]);
  await set(WHITE, 0, LATER);
  await editReservedOrder(db, a.id, [{ slug: WHITE, quantity: 3 }]);
  assert.deepEqual(await line(a.id), { quantity: 3, backorder_qty: 2, backorder_owed: 2, backorder_date: SOON });
  // More units are promised no earlier than the date the shop gives now.
  await editReservedOrder(db, a.id, [{ slug: WHITE, quantity: 5 }]);
  assert.deepEqual(await line(a.id), { quantity: 5, backorder_qty: 4, backorder_owed: 4, backorder_date: LATER });
  await set(WHITE, 0, null);
  await assert.rejects(editReservedOrder(db, a.id, [{ slug: WHITE, quantity: 6 }]), refused("unavailable"));
  await editReservedOrder(db, a.id, [{ slug: WHITE, quantity: 4 }]);
  assert.equal((await line(a.id))!.backorder_owed, 3);
  assert.equal(await qty(WHITE), 0);
  await restoreOrder(db, a.id, "cancelled");
  assert.equal(await qty(WHITE), 1);
});

test("returning unshipped units of a paid order cancels what still waits before it restocks", async () => {
  await set(WHITE, 2, SOON);
  const a = await order([{ slug: WHITE, quantity: 5 }]);
  await db.prepare("UPDATE orders SET status = 'paid' WHERE id = ?1").bind(a.id).run();
  const back = (quantity: number) => recordReturn(db, a.id, { lines: [{ slug: WHITE, quantity }], reason: "changed_mind", note: "", restock: true, refundCents: 0, author: "t" });
  await back(2);
  assert.equal(await qty(WHITE), 0, "those two were never in stock");
  await back(2);
  assert.equal(await qty(WHITE), 1, "one more still waited, one had been taken");
  await set(WHITE, 5, SOON);
  assert.equal(await fillBackorders(db), 0);
});

test("cancelling a paid order gives back only what no return has dealt with yet", async () => {
  const back = (id: string, slug: string, quantity: number, restock = true) => recordReturn(db, id, { lines: [{ slug, quantity }], reason: "changed_mind", note: "", restock, refundCents: 0, author: "t" });
  await set(RED, 10, null);
  const a = await order([{ slug: RED, quantity: 4 }]);
  await db.prepare("UPDATE orders SET status = 'paid' WHERE id = ?1").bind(a.id).run();
  await back(a.id, RED, 2);
  await back(a.id, RED, 1, false);
  assert.equal(await qty(RED), 8);
  await restockOrder(db, a.id, "t").run();
  assert.equal(await qty(RED), 9, "one was still out; the one left out of stock stays out");
  // Partly backordered: 2 taken, 3 waiting. Returning 4 cancels the 3 and restocks 1; the last one comes back now.
  await set(WHITE, 2, SOON);
  const b = await order([{ slug: WHITE, quantity: 5 }]);
  await db.prepare("UPDATE orders SET status = 'paid' WHERE id = ?1").bind(b.id).run();
  await back(b.id, WHITE, 4);
  await restockOrder(db, b.id, "t").run();
  assert.equal(await qty(WHITE), 2);
});

test("the product feed marks a sold-out item on backorder, with its date", async () => {
  await set(WHITE, 0, SOON);
  const p = (await getProduct(db, WHITE))!;
  const stock = await readShopStock(db, [p]);
  const xml = productFeed({ products: [{ ...p, image: "/x.png", images: ["/x.png"] }], stock: stock.bySlug, backorder: stock.backorder, shopUrl: "https://shop.example.com", currency: "EUR", storeName: "Example", storeDescription: "" });
  assert.match(xml, /<g:availability>backorder<\/g:availability>/);
  assert.match(xml, /<g:availability_date>2099-03-31T00:00:00Z<\/g:availability_date>/);
});

test("a bundle never backorders: it sells only what its items have, whatever they allow on their own", async () => {
  await db.prepare("INSERT OR IGNORE INTO products (slug, name, price_cents, status, created_at, updated_at) VALUES ('kit', 'Kit', 1000, 'active', 0, 0)").run();
  await ensureStockRows(db);
  assert.equal((await saveBundle(db, "kit", [{ key: WHITE, quantity: 1 }])).ok, true);
  // Even with a date left on its own stock row (set before it became a bundle).
  await set("kit", 0, SOON);
  await set(WHITE, 0, SOON);
  await assert.rejects(order([{ slug: "kit", quantity: 1 }]), StockError);
  assert.equal((await readShopStock(db, await loadProducts(db))).backorder.kit, undefined);
  assert.equal((await readBackorderDates(db)).kit, undefined);
  // Shop pages still read a bundle's stock from its items.
  await set(WHITE, 4, SOON);
  assert.equal((await readShopStock(db, await loadProducts(db))).bySlug.kit, 4);

  // One in stock, wanted both on its own and inside the bundle: the line of its own takes it, the bundle gets nothing.
  await set(WHITE, 1, SOON);
  await assert.rejects(order([{ slug: "kit", quantity: 1 }, { slug: WHITE, quantity: 1 }], { seenBackorders: {} }), StockError);
  assert.equal(await qty(WHITE), 1);

  await set(WHITE, 2, SOON);
  const a = await order([{ slug: "kit", quantity: 1 }, { slug: WHITE, quantity: 1 }]);
  assert.equal(await qty(WHITE), 0);
  assert.equal((await line(a.id, "kit"))!.backorder_qty, 0);
  await restoreOrder(db, a.id, "cancelled");
  assert.equal(await qty(WHITE), 2);

  // A backordered line of the item gives back only what it took, with no bundle in the way.
  const b = await order([{ slug: WHITE, quantity: 3 }]);
  await assert.rejects(order([{ slug: "kit", quantity: 1 }]), StockError);
  await restoreOrder(db, b.id, "cancelled");
  assert.equal(await qty(WHITE), 2);
});

test("stock that is freed or added goes to waiting orders in the same batch: a checkout can't get in between", async () => {
  await set(WHITE, 2, SOON);
  const holder = await order([{ slug: WHITE, quantity: 2 }]);
  const older = await order([{ slug: WHITE, quantity: 1 }]);
  const paid = await order([{ slug: WHITE, quantity: 2 }]);
  await db.prepare("UPDATE orders SET status = 'paid' WHERE id = ?1").bind(paid.id).run();
  // Cancelling frees 2 units: both go to the paid order before the older unpaid one, and none is left to buy.
  await restoreOrder(db, holder.id, "cancelled");
  assert.equal((await line(paid.id))!.backorder_owed, 0);
  assert.equal((await line(older.id))!.backorder_owed, 1);
  assert.equal(await qty(WHITE), 0);
  const events = await db.prepare("SELECT message FROM cms_order_events WHERE order_id = ?1").bind(paid.id).all<{ message: string }>();
  assert.match(events.results[0].message, /^2 backordered unit/);
});

test("the catch-up job writes nothing for closed orders that still record units as owed", async () => {
  await set(WHITE, 0, SOON);
  const a = await order([{ slug: WHITE, quantity: 2 }]);
  await restoreOrder(db, a.id, "cancelled");
  await set(WHITE, 3, SOON);
  let batches = 0;
  const counting = { prepare: (q: string) => db.prepare(q), batch: (x: Parameters<typeof db.batch>[0]) => { batches++; return db.batch(x); } };
  assert.equal(await fillBackorders(counting as never), 0);
  assert.equal(batches, 0);
});

test("a CSV import sets and clears the ship date without reporting a stock conflict", async () => {
  await set(WHITE, 4);
  const existing = new Map((await loadProducts(db)).map((p) => [p.slug, p]));
  const plan = planImport(`handle,backorder_date\n${WHITE},${SOON}\n`, existing, () => true);
  assert.deepEqual(plan.errors, []);
  const done = await applyPlan(db, plan, existing, { [WHITE]: 4 });
  assert.deepEqual([done.failed, done.stockConflicts], [[], []]);
  assert.equal((await readBackorderDates(db))[WHITE], SOON);
  assert.ok(exportCsv(await loadProducts(db), { [WHITE]: 4 }, { backorder: await readBackorderDates(db) }).includes(SOON));
});
