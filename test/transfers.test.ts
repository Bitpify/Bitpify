// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** Transfers between locations (lib/transfers.ts, migrations/0093): a unit is at one place or on the way, never both and never neither. */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { createOrderId, readAllStock, reserveOrder } from "../src/core/stock.ts";
import { addLocation } from "../src/lib/locations.ts";
import { required } from "../src/lib/permissions.ts";
import { addLines, createPurchase, getPurchase, markOrdered, receive as receiveGoods, saveSupplier } from "../src/lib/purchases.ts";
import { periodOf, report } from "../src/lib/reports.ts";
import { createTransfer, deleteDraft, finish, getTransfer, linesOf, listTransfers, moving, receive, saveLines, send, transferNumber, transferState } from "../src/lib/transfers.ts";
import { applyMigrations } from "./sql.ts";
import { checkStock } from "./stock-invariant.ts";

let mf: Miniflare, db: any, MAIN = 0, SHOP = 0, seq = 0;
before(async () => {
  mf = newMiniflare({ modules: true, script: `export default { async fetch() { return new Response("ok"); } }`, d1Databases: { DB: "transfers" }, d1Persist: false });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  for (const [slug, qty] of [["bar", 20], ["chip", 5], ["gone", 9]] as const) {
    await db.prepare("INSERT INTO products (slug, name, price_cents, cost_cents, status, created_at, updated_at) VALUES (?1, ?1, 5000, 1000, 'active', 0, 0)").bind(slug).run();
    await db.prepare("INSERT INTO stock (slug, qty) VALUES (?1, ?2)").bind(slug, qty).run();
  }
  for (const [name, online] of [["Main", true], ["Shop", false]] as const) assert.equal(await addLocation(db, { name, country: null, shipsTo: [], active: true, online }), null);
  [MAIN, SHOP] = (await db.prepare("SELECT id FROM stock_locations ORDER BY id").all()).results.map((r: { id: number }) => r.id);
});
after(() => mf.dispose());
const at = async (slug: string, location: number) => (await db.prepare("SELECT qty FROM stock_levels WHERE slug = ?1 AND location_id = ?2").bind(slug, location).first())?.qty ?? 0;
const draft = async (items: Record<string, number>, from = MAIN, to = SHOP) => {
  const id = await createTransfer(db, from, to);
  await saveLines(db, id, Object.entries(items).map(([slug, qty]) => ({ slug, title: slug, qty })));
  return id;
};
const take = (id: number, items: Record<string, number>, token = `t${++seq}`) => receive(db, id, { token, items: Object.entries(items).map(([slug, qty]) => ({ slug, qty })), by: "Ann", note: "" });

test("a draft changes nothing; sent, the units are nowhere on sale; received in parts, they are there", async () => {
  const id = await draft({ bar: 12, chip: 5 });
  assert.deepEqual([await at("bar", MAIN), (await linesOf(db, (await getTransfer(db, id))!))[0].there], [20, 20]);
  assert.equal(await send(db, id), null);
  assert.deepEqual([await at("bar", MAIN), await at("bar", SHOP), (await readAllStock(db)).bar, (await moving(db)).get("bar")], [8, 0, 8, 12]);
  assert.equal(await send(db, id), "Only a draft with items can be sent.");
  assert.deepEqual(await take(id, { bar: 5 }, "same"), { ok: true, units: 5, filled: 0, done: false });
  assert.match(((await take(id, { bar: 5 }, "same")) as any).error, /sent twice/);
  assert.match(((await take(id, { bar: 8 })) as any).error, /More than was sent/);
  assert.deepEqual([await at("bar", SHOP), (await moving(db)).get("bar")], [5, 7]);
  assert.ok(((await take(id, { bar: 7, chip: 5 })) as any).done);
  assert.match(((await take(id, { bar: 1 })) as any).error, /isn’t on the way/);
  assert.deepEqual([await at("bar", SHOP), await at("chip", SHOP), (await moving(db)).size, (await getTransfer(db, id))!.status], [12, 5, 0, "closed"]);
  await checkStock(db, "received");
});

test("too few to send: nothing leaves, and it says what", async () => {
  const id = await draft({ chip: 1, bar: 100 }, SHOP, MAIN);
  assert.match((await send(db, id))!, /not that many of bar/);
  assert.deepEqual([await at("chip", SHOP), await at("bar", SHOP), (await getTransfer(db, id))!.status], [5, 12, "draft"]);
  await saveLines(db, id, [{ slug: "bar", title: "bar", qty: 0 }]);
  assert.equal((await linesOf(db, { id, from_id: SHOP })).length, 1);
  assert.ok(await deleteDraft(db, id));
});

test("the rest goes back, or is lost", async () => {
  const back = await draft({ bar: 6 });
  await send(db, back); await take(back, { bar: 2 });
  assert.equal(await finish(db, back, "back"), null);
  assert.deepEqual([await at("bar", MAIN), await at("bar", SHOP), (await moving(db)).size], [6, 14, 0]);
  assert.match((await finish(db, back, "lost"))!, /isn’t on the way/);
  const lost = await draft({ bar: 6 });
  await send(db, lost); await take(lost, { bar: 5 });
  await finish(db, lost, "lost");
  assert.deepEqual([await at("bar", MAIN), await at("bar", SHOP), (await moving(db)).size], [0, 19, 0]);
  assert.equal(await deleteDraft(db, lost), false);
  const rows = (await listTransfers(db, "closed", 1, 10)).rows;
  assert.deepEqual(rows.slice(0, 2).map((t) => transferState(t.status, t).text), ["Closed, units missing", "Received, the rest went back"]);
  assert.equal(transferNumber(3), "T-0003");
  await checkStock(db, "ended");
});

test("sent twice at once, and received twice at once: once", async () => {
  await db.prepare("UPDATE stock_levels SET qty = 10 WHERE slug = 'bar' AND location_id = ?1").bind(MAIN).run();
  const id = await draft({ bar: 10 }), before = await at("bar", SHOP);
  assert.equal((await Promise.all([send(db, id), send(db, id)])).filter((x) => x === null).length, 1);
  const both = await Promise.all([take(id, { bar: 7 }), take(id, { bar: 7 })]);
  assert.equal(both.filter((x) => x.ok).length, 1);
  assert.equal(await at("bar", SHOP), before + 7);
  await finish(db, id, "back");
  assert.equal(await at("bar", MAIN), 3);
});

test("units on the way still count in the average cost and in the stock report", async () => {
  await db.prepare("UPDATE stock_levels SET qty = 0 WHERE slug = 'chip'").run();
  await db.prepare("UPDATE stock_levels SET qty = 10 WHERE slug = 'chip' AND location_id = ?1").bind(MAIN).run();
  await send(db, await draft({ chip: 10 }));
  assert.equal((await report(db, "stock", { period: periodOf({ range: "7d" }), cost: true })).rows.find((r) => r.key === "chip")!.units, 10);
  const supplier = (await saveSupplier(db, null, { name: "M", contact: "", email: "", phone: "", address: "", note: "", currency: "EUR" }))!;
  const po = await createPurchase(db, { supplierId: supplier, locationId: MAIN, currency: "EUR", rate: 1 });
  await addLines(db, po, [{ slug: "chip", title: "chip", qty: 10, unitCents: 2000, sku: "" }]);
  await markOrdered(db, po);
  await receiveGoods(db, (await getPurchase(db, po))!, { token: "po", counts: new Map([["chip", 10]]), locationId: MAIN, by: "", note: "", known: new Set(["chip"]) });
  assert.equal((await db.prepare("SELECT cost_cents AS c FROM products WHERE slug = 'chip'").first()).c, 1500);
});

test("an order can't take units that are on the way; a waiting backorder gets them on arrival", async () => {
  await db.prepare("UPDATE stock_levels SET qty = 0 WHERE slug = 'bar'").run();
  await db.prepare("UPDATE stock_levels SET qty = 4 WHERE slug = 'bar' AND location_id = ?1").bind(SHOP).run();
  const id = await draft({ bar: 4 }, SHOP, MAIN);
  await send(db, id);
  const buy = () => reserveOrder(db, { id: createOrderId(), lines: [{ slug: "bar", quantity: 1 }], buyerName: "T", buyerEmail: "t@example.com", buyerCountry: "DE" });
  await assert.rejects(buy());
  await db.prepare("UPDATE stock SET backorder_date = '2099-01-01' WHERE slug = 'bar'").run();
  await buy();
  assert.equal(((await take(id, { bar: 4 })) as any).filled, 1);
  assert.equal((await readAllStock(db)).bar, 3);
  await checkStock(db, "backorder");
});

test("only what was sent can arrive: no other item, none twice, no odd numbers", async () => {
  await db.prepare("UPDATE stock_levels SET qty = 9 WHERE slug IN ('bar', 'gone')").run();
  const id = await draft({ bar: 2 }), before = await readAllStock(db);
  await send(db, id);
  const sentStock = await readAllStock(db);
  for (const items of [[{ slug: "gone", qty: 1 }], [{ slug: "bar", qty: 1 }, { slug: "bar", qty: 1 }], [{ slug: "bar", qty: 1 }, { slug: "gone", qty: 1 }], [{ slug: "bar", qty: -1 }], [{ slug: "bar", qty: 0.5 }]]) {
    assert.match(((await receive(db, id, { token: `odd${JSON.stringify(items)}`, items, by: "Ann", note: "" })) as any).error, /not on this transfer/, JSON.stringify(items));
  }
  assert.deepEqual(await readAllStock(db), sentStock);
  assert.ok((await receive(db, id, { token: "fine", items: [{ slug: "bar", qty: 2 }], by: "Ann", note: "" })).ok);
  assert.equal(before.gone, (await readAllStock(db)).gone);
});

test("an item deleted while on the way: it can only be written off", async () => {
  const id = await draft({ gone: 3 });
  await send(db, id);
  await db.batch([db.prepare("DELETE FROM stock_levels WHERE slug = 'gone'"), db.prepare("DELETE FROM stock WHERE slug = 'gone'"), db.prepare("DELETE FROM products WHERE slug = 'gone'")]);
  assert.match(((await take(id, { gone: 3 })) as any).error, /not in the shop any more/);
  assert.match((await finish(db, id, "back"))!, /Write the rest off/);
  assert.equal(await finish(db, id, "lost"), null);
  assert.deepEqual(required("/transfers/1/send"), ["products"]);
});
