// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** Products that go on sale by themselves: hidden until the time, on sale from it, written down once, never by an old date. */
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { applyMigrations } from "./sql.ts";
import { getProduct, getProducts, loadProducts, publishDueProducts, seedCatalog, type Product } from "../src/core/catalog.ts";
import { applyPlan, exportCsv, planImport } from "../src/core/productCsv.ts";
import { MAX_SCHEDULE_MS, onSaleSql, publishAtFor, scheduleError } from "../src/core/schedule.ts";
import { ensureStockRows, readAllStock } from "../src/core/stock.ts";
import { fromTzInput, toTzInput } from "../src/core/time.ts";

const BAR = "silver-bar-1oz";
const HOUR = 3600_000;
let mf: Miniflare;
let db: any;
before(async () => {
  mf = newMiniflare({ modules: true, script: "export default {fetch(){return new Response()}}", d1Databases: ["DB"] });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  await seedCatalog(db, true);
  await ensureStockRows(db);
});
after(() => mf.dispose());
const set = (status: string, at: number | null) => db.prepare("UPDATE products SET status = ?1, publish_at = ?2 WHERE slug = ?3").bind(status, at, BAR).run();
const row = () => db.prepare("SELECT status, publish_at, updated_at FROM products WHERE slug = ?1").bind(BAR).first();
const onSale = async () => (await loadProducts(db, { status: "active" })).some((p) => p.slug === BAR);
const inSql = async () => !!(await db.prepare(`SELECT 1 FROM products p WHERE p.slug = ?1 AND ${onSaleSql("p")}`).bind(BAR).first());
const log = async () => (await db.prepare("SELECT admin, what FROM cms_activity ORDER BY id").all()).results;
beforeEach(async () => { await set("active", null); await db.prepare("DELETE FROM cms_activity").run(); });

test("hidden before the time, on sale from it, everywhere a product is read", async () => {
  await set("draft", Date.now() + HOUR);
  assert.equal(await onSale(), false);
  assert.equal(await inSql(), false);
  let p = (await getProduct(db, BAR))!;
  assert.deepEqual([p.status, p.publishAt! > Date.now()], ["draft", true]);
  assert.ok((await loadProducts(db, { status: "draft" })).some((x) => x.slug === BAR));

  // The time has come and no job has run: the shop sells it all the same.
  await set("draft", Date.now() - 1);
  assert.equal(await onSale(), true);
  assert.equal(await inSql(), true);
  p = (await getProducts(db, [BAR])).get(BAR)!;
  assert.deepEqual([p.status, p.publishAt], ["active", null]);
  assert.equal((await loadProducts(db, { status: "draft" })).some((x) => x.slug === BAR), false);
});

test("a plain draft and an archived product never go live, whatever the date column says", async () => {
  await set("draft", null);
  assert.deepEqual([await onSale(), await inSql()], [false, false]);
  await set("archived", Date.now() - HOUR);
  assert.deepEqual([await onSale(), await inSql(), (await publishDueProducts(db)).length], [false, false, 0]);
  assert.equal((await getProduct(db, BAR))!.publishAt, null);
});

test("the job writes it down once, logs it, and drops cached pages; nothing to do changes nothing", async () => {
  const version = async () => (await db.prepare("SELECT value FROM cms_settings WHERE key = 'html_cache_version'").first())?.value;
  await set("draft", Date.now() + HOUR);
  const v0 = await version();
  assert.deepEqual(await publishDueProducts(db), []);
  assert.equal(await version(), v0);
  await set("draft", Date.now() - 1000);
  assert.deepEqual((await Promise.all([publishDueProducts(db), publishDueProducts(db)])).flat(), [BAR]);
  assert.deepEqual(await log(), [{ admin: "Schedule", what: `product went live: ${BAR}` }]);
  assert.notEqual(await version(), v0);
  assert.deepEqual({ ...(await row()), updated_at: 0 }, { status: "active", publish_at: null, updated_at: 0 });
  assert.deepEqual(await publishDueProducts(db), []);
});

test("more products than one batch go live together", async () => {
  const at = Date.now() - 5;
  await db.batch(Array.from({ length: 60 }, (_, i) => db.prepare("INSERT INTO products (slug, name, price_cents, status, publish_at, created_at, updated_at) VALUES (?1, 'X', 100, 'draft', ?2, 0, 0)").bind(`many-${i}`, at)));
  assert.equal((await publishDueProducts(db)).length, 60);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM cms_activity").first()).n, 60);
  await db.prepare("DELETE FROM products WHERE slug LIKE 'many-%'").run();
});

test("which date a new status keeps: only a draft waits, and an old date never comes back", () => {
  const at = Date.now() + HOUR;
  const waiting = { status: "draft", publishAt: at } as Product;
  assert.equal(publishAtFor("draft", undefined, waiting), at);
  assert.equal(publishAtFor("draft", null, waiting), null);
  assert.equal(publishAtFor("active", at, waiting), null);
  assert.equal(publishAtFor("archived", undefined, waiting), null);
  assert.equal(publishAtFor("draft", undefined, { status: "active", publishAt: null } as Product), null);
  assert.match(scheduleError(Date.now() - 1)!, /future/);
  assert.match(scheduleError(Date.now() + MAX_SCHEDULE_MS + HOUR)!, /five years/);
  assert.equal(scheduleError(at), null);
});

test("CSV: the time goes out and comes back in the shop's time zone; a wrong one is refused", async () => {
  const tz = "Europe/Kyiv";
  const at = Math.floor((Date.now() + 48 * HOUR) / 60_000) * 60_000;
  await set("draft", at);
  const existing = async () => new Map((await loadProducts(db)).map((p) => [p.slug, p]));
  const plan = async (text: string) => planImport(text, await existing(), () => true, [], (v) => fromTzInput(v, tz));
  const csv = exportCsv(await loadProducts(db), await readAllStock(db), { time: (ms) => toTzInput(ms, tz) });
  assert.ok(csv.includes(toTzInput(at, tz)));
  const back = await plan(csv);
  assert.deepEqual(back.errors, []);
  assert.equal(back.products.find((p) => p.slug === BAR)!.publishAt, at);

  const errors = async (text: string) => (await plan(text)).errors.map((e) => e.message).join(" ");
  assert.match(await errors(`handle,publish_at\n${BAR},tomorrow\n`), /date and time/);
  assert.match(await errors(`handle,publish_at\n${BAR},2020-01-01T09:00\n`), /future/);
  assert.match(await errors(`handle,status,publish_at\n${BAR},active,${toTzInput(at, tz)}\n`), /is for a draft/);

  const apply = async (text: string) => { const p = await plan(text); assert.deepEqual(p.errors, []); return applyPlan(db, p, await existing(), await readAllStock(db)); };
  // A file without the column leaves the date; an empty cell or another status takes it away.
  await apply(`handle,title\n${BAR},Bar\n`);
  assert.equal((await row()).publish_at, at);
  await apply(`handle,status\n${BAR},archived\n`);
  assert.deepEqual([(await row()).status, (await row()).publish_at], ["archived", null]);
  await apply(`handle,status,publish_at\n${BAR},draft,${toTzInput(at, tz)}\n`);
  assert.equal((await row()).publish_at, at);
  await apply(`handle,publish_at\n${BAR},\n`);
  assert.deepEqual([(await row()).status, (await row()).publish_at], ["draft", null]);
  await apply(`handle,title,price,status,publish_at\nnew-drop,New drop,5.00,,${toTzInput(at, tz)}\n`);
  assert.equal((await getProduct(db, "new-drop"))!.publishAt, at);
  await db.prepare("DELETE FROM products WHERE slug = 'new-drop'").run();
});
