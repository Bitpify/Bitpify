// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** Purchase orders (lib/purchases.ts, migrations/0091 and 0092): stock and cost join exactly once, and a sale keeps the cost it was made at. */
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { averageCost, landedCosts, poNumber, purchaseState } from "../src/core/purchasing.ts";
import { getProduct, loadProducts } from "../src/core/catalog.ts";
import { applyPlan, exportCsv, planImport } from "../src/core/productCsv.ts";
import { createOrderId, readAllStock, reserveOrder } from "../src/core/stock.ts";
import { addLocation } from "../src/lib/locations.ts";
import { purchaseOrderEmail } from "../src/lib/mail.ts";
import { required } from "../src/lib/permissions.ts";
import { addLines, archiveSupplier, claimEmail, closePurchase, createPurchase, deleteDraft, deleteSupplier, getPurchase, incoming, lastBought, linesOf, listPurchases, markOrdered, receiptsOf, receive, releaseEmail, reopenPurchase, saveLines, savePurchase, saveSupplier, type Purchase } from "../src/lib/purchases.ts";
import { periodOf, report } from "../src/lib/reports.ts";
import { DEFAULT_SETTINGS } from "../src/lib/settings.ts";
import { applyMigrations } from "./sql.ts";

const TEE = "tee:aaaaaaa1", LONG = "tee:aaaaaaa2";
let mf: Miniflare, db: any, supplier: number, seq = 0;
const known = new Set(["bar", "chip", TEE, LONG]);
before(async () => {
  mf = newMiniflare({ modules: true, script: `export default { async fetch() { return new Response("ok"); } }`, d1Databases: { DB: "purchases" }, d1Persist: false });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  supplier = (await saveSupplier(db, null, { name: "Example Mint", contact: "", email: "mint@example.com", phone: "", address: "", note: "", currency: "USD" }))!;
});
after(() => mf.dispose());
beforeEach(async () => {
  for (const t of ["cms_order_events", "order_tags", "purchase_receipt_lines", "purchase_receipts", "purchase_lines", "purchase_orders", "backorder_fills", "cms_order_meta", "order_line_components", "order_stock", "order_lines", "orders", "stock_levels", "stock", "product_variants", "bundle_items", "products"]) await db.prepare(`DELETE FROM ${t}`).run();
  const product = (slug: string, cost: number | null, options = "[]") => db.prepare("INSERT INTO products (slug, name, price_cents, status, cost_cents, options, created_at, updated_at) VALUES (?1, ?1, 5000, 'active', ?2, ?3, 0, 0)").bind(slug, cost, options).run();
  await product("bar", 1000); await product("chip", null); await product("tee", 800, JSON.stringify([{ name: "Size", values: ["S", "XL"] }]));
  for (const [id, v] of [["aaaaaaa1", "S"], ["aaaaaaa2", "XL"]]) await db.prepare("INSERT INTO product_variants (product_slug, id, option1, price_cents) VALUES ('tee', ?1, ?2, 5000)").bind(id, v).run();
  for (const [s, n] of [["bar", 10], ["chip", 0], [TEE, 4], [LONG, 0]]) await db.prepare("INSERT INTO stock (slug, qty) VALUES (?1, ?2)").bind(s, n).run();
});
const line = (slug: string, qty: number, unitCents: number | null) => ({ slug, title: slug, qty, unitCents, sku: "" });
async function ordered(lines: ReturnType<typeof line>[], over: Partial<Purchase> = {}): Promise<Purchase> {
  const id = await createPurchase(db, { supplierId: supplier, locationId: null, currency: "USD", rate: 0.5 });
  await addLines(db, id, lines);
  const p = (await getPurchase(db, id))!;
  assert.ok(await savePurchase(db, id, { ...p, ...over }));
  assert.ok(await markOrdered(db, id));
  return (await getPurchase(db, id))!;
}
const take = (p: Purchase, counts: Record<string, number>, token = `t${++seq}`, locationId: number | null = null) => receive(db, p, { token, counts: new Map(Object.entries(counts)), locationId, by: "Ann", note: "", known });
const costOf = async (key: string) => { const [slug, id] = key.split(":"), p = (await getProduct(db, slug))!; return id ? p.variants.find((v) => v.id === id)!.costCents : p.costCents; };
const buy = (lines: { slug: string; quantity: number }[]) => reserveOrder(db, { id: createOrderId(), lines, buyerName: "Test Buyer", buyerEmail: "buyer@example.com", buyerCountry: "DE" });
const pay = async (id: string) => {
  await db.prepare("INSERT OR IGNORE INTO cms_order_meta (order_id, source, paid_at, updated_at) VALUES (?1, 'web', ?2, ?2)").bind(id, Date.now()).run();
  await db.prepare("UPDATE orders SET status = 'paid' WHERE id = ?1").bind(id).run();
};

test("what a unit costs: price at the rate, and a share of freight and customs by value", () => {
  const c = landedCosts([{ slug: "a", qty: 10, unitCents: 2000 }, { slug: "b", qty: 5, unitCents: 1000 }, { slug: "c", qty: 3, unitCents: null }], { rate: 0.5, freightCents: 5000, otherCents: 2500 });
  // 5,000 to share over 25,000 of value: a fifth of each price.
  assert.deepEqual([...c], [["a", 1400], ["b", 700], ["c", null]]);
  assert.deepEqual([...landedCosts([{ slug: "gift", qty: 4, unitCents: 0 }], { rate: 1, freightCents: 200, otherCents: 0 })], [["gift", 50]], "free goods share by units");
  assert.deepEqual([averageCost(10, 1000, 10, 2000), averageCost(0, 1000, 5, 700), averageCost(3, null, 5, 700)], [1500, 700, 700]);
  assert.equal(poNumber(7), "PO-0007");
  assert.deepEqual([["ordered", 0], ["ordered", 1], ["closed", 2], ["closed", 1]].map(([s, received]) => purchaseState(s as never, { qty: 2, received: received as number }).text), ["Ordered", "Partly received", "Received", "Closed, not all received"]);
});

test("receiving in two parts: stock, average cost per item and variant, and the order closes itself", async () => {
  const p = await ordered([line("bar", 10, 4000), line(TEE, 6, 1600), line("chip", 2, null)]);
  assert.deepEqual([...(await incoming(db))].sort(), [["bar", 10], ["chip", 2], [TEE, 6]].sort());
  const first = await take(p, { bar: 5, [TEE]: 6 });
  assert.deepEqual(first, { ok: true, units: 11, filled: 0, closed: false });
  // bar: 10 at 10.00 and 5 at 20.00. Tee S: 4 at the product's 8.00 and 6 at 8.00; XL keeps following the product.
  assert.deepEqual([await costOf("bar"), await costOf(TEE), await costOf(LONG)], [1333, 800, null]);
  const second = await take(p, { bar: 5, chip: 2 });
  assert.ok(second.ok && second.closed);
  assert.equal(await costOf("bar"), averageCost(15, 1333, 5, 2000));
  assert.equal(await costOf("chip"), null, "no price, so its cost stays unknown");
  assert.deepEqual([(await readAllStock(db)).bar, (await readAllStock(db)).chip, (await readAllStock(db))[TEE]], [20, 2, 10]);
  assert.equal((await getPurchase(db, p.id))!.status, "closed");
  assert.equal((await incoming(db)).size, 0);
  const [late, early] = await receiptsOf(db, p.id);
  assert.deepEqual([early.lines.length, late.by, late.lines.find((l) => l.slug === "bar")!.cost_cents], [2, "Ann", 2000]);
});

test("the same form sent twice, a closed order or an item that is gone: nothing changes", async () => {
  const p = await ordered([line("bar", 10, 2000)]);
  assert.ok((await take(p, { bar: 2 }, "same")).ok);
  assert.match(((await take(p, { bar: 2 }, "same")) as any).error, /sent twice/);
  assert.match(((await take(p, { bar: 0 })) as any).error, /how many/);
  assert.match(((await receive(db, p, { token: "x", counts: new Map([["bar", 1]]), locationId: null, by: "", note: "", known: new Set() })) as any).error, /not in the shop any more/);
  assert.equal(await closePurchase(db, p.id), "closed");
  assert.match(((await take(p, { bar: 1 })) as any).error, /isn’t waiting/);
  assert.equal((await readAllStock(db)).bar, 12);
  assert.equal(await savePurchase(db, p.id, p), false);
  assert.ok(await reopenPurchase(db, p.id));
  assert.ok((await take(p, { bar: 9 })).ok, "more than was ordered may come");
  assert.equal((await linesOf(db, p.id))[0].received, 11);
  // Two people at once with different forms: both count.
  const q = await ordered([line("chip", 10, 100)]);
  await Promise.all([take(q, { chip: 3 }), take(q, { chip: 4 })]);
  assert.equal((await readAllStock(db)).chip, 7);
});

test("units held for unpaid orders count in the average; a paid order keeps the cost it was sold at", async () => {
  const early = await buy([{ slug: "bar", quantity: 4 }]);
  await pay(early.id);
  await buy([{ slug: "bar", quantity: 6 }]);
  assert.equal((await readAllStock(db)).bar, 0);
  await take(await ordered([line("bar", 6, 4000)]), { bar: 6 });
  assert.equal(await costOf("bar"), 1500, "6 held at 10.00 and 6 that came at 20.00");
  const late = await buy([{ slug: "bar", quantity: 1 }]);
  await pay(late.id);
  const cost = async (id: string) => (await db.prepare("SELECT cost_cents AS c FROM order_lines WHERE order_id = ?1").bind(id).first()).c;
  assert.deepEqual([await cost(early.id), await cost(late.id)], [1000, 1500]);
  const table = await report(db, "product", { period: periodOf({ range: "7d" }), cost: true });
  const bar = table.rows.find((r) => r.key === "bar")!;
  assert.deepEqual([bar.units, bar.cost, bar.profit], [5, 5500, 19500]);
  // Without the stamp (sold before the update): today's cost.
  await db.prepare("UPDATE order_lines SET cost_cents = NULL WHERE order_id = ?1").bind(early.id).run();
  assert.equal((await report(db, "product", { period: periodOf({ range: "7d" }), cost: true })).rows.find((r) => r.key === "bar")!.cost, 7500);
});

test("a bundle without a cost of its own costs what is in it", async () => {
  await db.prepare("INSERT INTO products (slug, name, price_cents, status, created_at, updated_at) VALUES ('set', 'Set', 9000, 'active', 0, 0)").run();
  await db.prepare("INSERT INTO stock (slug, qty) VALUES ('set', 5)").run();
  const o = await buy([{ slug: "set", quantity: 1 }]);
  await db.batch([db.prepare("INSERT INTO order_line_components (order_id, line_slug, slug, quantity, name) VALUES (?1, 'set', 'bar', 2, 'Bar'), (?1, 'set', ?2, 1, 'Tee')").bind(o.id, TEE)]);
  await pay(o.id);
  const costs = async (id: string) => (await db.prepare("SELECT cost_cents AS c FROM order_lines WHERE order_id = ?1 AND slug = 'set'").bind(id).first()).c;
  assert.equal(await costs(o.id), 2 * 1000 + 800);
  // Added to an order that is already paid: the line first, then what is in it.
  const later = await buy([{ slug: "bar", quantity: 1 }]);
  await pay(later.id);
  await db.prepare("INSERT INTO order_lines (order_id, slug, quantity, unit_price_cents, line_cents) VALUES (?1, 'set', 1, 9000, 9000)").bind(later.id).run();
  assert.equal(await costs(later.id), null);
  await db.batch([db.prepare("INSERT INTO order_line_components (order_id, line_slug, slug, quantity, name) VALUES (?1, 'set', 'bar', 2, 'Bar'), (?1, 'set', ?2, 1, 'Tee')").bind(later.id, TEE)]);
  assert.equal(await costs(later.id), 2 * 1000 + 800);
});

test("receiving an order that was changed meanwhile does nothing", async () => {
  const p = await ordered([line("chip", 5, 1000), line("bar", 1, 1000)]), before = await readAllStock(db);
  await savePurchase(db, p.id, { ...p, rate: 0.6 });
  assert.match(((await take(p, { chip: 5 })) as any).error, /just changed/);
  // An item changed between reading the lines and saving.
  const now = (await getPurchase(db, p.id))!;
  const slow = new Proxy(db, { get: (d, k) => (k === "batch" ? async (s: any) => { await saveLines(db, p.id, [{ slug: "bar", qty: 0, unitCents: null, sku: "" }]); return d.batch(s); } : typeof d[k] === "function" ? d[k].bind(d) : d[k]) });
  assert.match(((await receive(slow, now, { token: "race", counts: new Map([["bar", 1]]), locationId: null, by: "Ann", note: "", known })) as any).error, /just changed/);
  const after = await readAllStock(db);
  assert.deepEqual([after.chip, after.bar], [before.chip, before.bar]);
  assert.ok((await take((await getPurchase(db, p.id))!, { chip: 5 })).ok);
  await closePurchase(db, p.id);
  assert.equal(await saveLines(db, p.id, []), false, "closed");
});

test("one order is emailed once in ten minutes, and thirty in an hour", async () => {
  const a = await ordered([line("bar", 1, 1)]), b = await ordered([line("bar", 1, 1)]);
  const t = Date.now();
  assert.deepEqual((await Promise.all([claimEmail(db, a.id, t), claimEmail(db, a.id, t)])).sort(), [false, true], "two taps");
  await releaseEmail(db, a.id, t, null);
  assert.ok(await claimEmail(db, a.id, t), "one that failed can be sent again at once");
  assert.deepEqual([await claimEmail(db, a.id, t + 1000), await claimEmail(db, a.id, t + 700_000)], [false, true]);
  for (let i = 0; i < 29; i++) assert.ok(await claimEmail(db, (await ordered([line("bar", 1, 1)])).id, t + 700_000));
  assert.deepEqual([await claimEmail(db, b.id, t + 700_000), await claimEmail(db, b.id, t + 4_400_000)], [false, true]);
  await db.prepare("UPDATE purchase_orders SET status = 'closed' WHERE status = 'ordered'").run();
});

test("waiting backorders get what came first", async () => {
  await db.prepare("UPDATE stock SET backorder_date = '2099-01-01' WHERE slug = 'chip'").run();
  const o = await reserveOrder(db, { id: createOrderId(), lines: [{ slug: "chip", quantity: 3 }], buyerName: "Test Buyer", buyerEmail: "buyer@example.com", buyerCountry: "DE" });
  await pay(o.id);
  const res = await take(await ordered([line("chip", 5, 1000)]), { chip: 5 });
  assert.equal((res as any).filled, 3);
  assert.equal((await readAllStock(db)).chip, 2);
});

test("lines: quantities never fall below what came, 0 takes one off, the last price is remembered", async () => {
  const p = await ordered([line("bar", 10, 4000), line("chip", 5, 100)]);
  await take(p, { bar: 4 });
  await saveLines(db, p.id, [{ slug: "bar", qty: 1, unitCents: 3000, sku: "B-1" }, { slug: "chip", qty: 0, unitCents: null, sku: "" }]);
  assert.deepEqual(await linesOf(db, p.id), [{ slug: "bar", title: "bar", supplier_sku: "B-1", qty: 4, unit_cents: 3000, received: 4 }]);
  assert.deepEqual((await lastBought(db, supplier, "USD")).get("bar"), { slug: "bar", qty: 4, unitCents: 3000, sku: "B-1" });
  assert.equal((await lastBought(db, supplier, "EUR")).get("bar")!.unitCents, null, "a price in another currency is not copied");
  assert.equal(await addLines(db, p.id, [line("bar", 1, 1), line("chip", 1, 1)]), 1);
  assert.equal((await listPurchases(db, { status: "open", supplier }, 1, 10)).rows[0].received, 4);
});

test("a draft: no rate or no items, no order; a supplier with orders is only archived", async () => {
  const id = await createPurchase(db, { supplierId: supplier, locationId: null, currency: "UAH", rate: null });
  assert.equal(await markOrdered(db, id), false);
  await addLines(db, id, [line("bar", 1, 100)]);
  assert.equal(await markOrdered(db, id), false, "the rate is missing");
  assert.equal(await deleteSupplier(db, supplier), false);
  await archiveSupplier(db, supplier, true); await archiveSupplier(db, supplier, false);
  assert.ok(await deleteDraft(db, id));
  assert.equal(await closePurchase(db, (await ordered([line("bar", 1, 100)])).id), "cancelled");
  assert.deepEqual(required("/purchases/1/receive"), ["products", "cost"]);
});

test("the email says what is ordered, escaped, and nothing for staff", () => {
  const m = purchaseOrderEmail({ ...DEFAULT_SETTINGS, store_name: "Example" }, { number: "PO-0001", lines: [{ title: "<b>Bar</b>", sku: "B-1", qty: 2, unit: "$10.00", total: "$20.00" }], total: "$20.00", message: "Hi & thanks", deliverTo: "1 Example Street", expected: "", reference: "" });
  assert.match(m.html, /&lt;b&gt;Bar&lt;\/b&gt;/);
  assert.match(m.text, /2 × <b>Bar<\/b> \(B-1\) at \$10\.00 = \$20\.00/);
});

// Last: a shop with locations stays one.
test("with locations: goods go to the one picked, also one that does not sell online", async () => {
  const add = (name: string, online: boolean) => addLocation(db, { name, country: null, shipsTo: [], active: true, online });
  assert.equal(await add("Main", true), null); assert.equal(await add("Store room", false), null);
  const room = (await db.prepare("SELECT id FROM stock_locations WHERE name = 'Store room'").first()).id;
  const p = await ordered([line("bar", 10, 4000)]);
  await take(p, { bar: 10 }, undefined, room);
  assert.equal((await readAllStock(db)).bar, 10, "not on sale there");
  assert.equal((await db.prepare("SELECT qty FROM stock_levels WHERE slug = 'bar' AND location_id = ?1").bind(room).first()).qty, 10);
  assert.equal(await costOf("bar"), 1500);
  await take(await ordered([line("bar", 20, 6000)]), { bar: 20 }, undefined, room);
  assert.equal(await costOf("bar"), 2250, "units at every location count: 20 at 15.00 and 20 at 30.00");
});

test("the product file: variant_cost is a variant's own cost, and absent it leaves the costs alone", async () => {
  const csv = async (cost = true) => exportCsv(await loadProducts(db), await readAllStock(db), { cost });
  await db.prepare("UPDATE product_variants SET cost_cents = 950 WHERE id = 'aaaaaaa2'").run();
  const file = await csv(), rows = file.split("\r\n").filter((l) => l.startsWith("tee,"));
  assert.deepEqual(rows.map((l) => l.split(",").pop()), ["", "9.50"]);
  assert.ok(!(await csv(false)).includes("9.50"), "not for staff who may not see costs");
  const load = async (text: string) => { const plan = planImport(text, new Map((await loadProducts(db)).map((p) => [p.slug, p])), () => true); assert.deepEqual(plan.errors, []); await applyPlan(db, plan, new Map((await loadProducts(db)).map((p) => [p.slug, p])), await readAllStock(db)); };
  await load(file.replaceAll("9.50", "11.25"));
  assert.deepEqual([await costOf(TEE), await costOf(LONG)], [null, 1125]);
  await load(await csv(false));
  assert.equal(await costOf(LONG), 1125, "a file exported without costs doesn't clear them");
  await load("handle,option1_name,option1_value,price\ntee,Size,S,50\ntee,Size,XL,50\n");
  assert.equal(await costOf(LONG), 1125);
  assert.match(planImport(file.replaceAll("9.50", "cheap"), new Map((await loadProducts(db)).map((p) => [p.slug, p])), () => true).errors[0].message, /not a cost/);
});
