// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { applyMigrations } from "./sql.ts";
import { DIMS, FIGURES, FILTERS, readSpec, STARTS, withoutCost, type Spec } from "../src/core/reportSpec.ts";
import { build, deleteSaved, filterOptions, filterText, getSaved, listSaved, saveReport, setEmail } from "../src/lib/reportBuilder.ts";
import { sendScheduledReport } from "../src/lib/reportEmail.ts";
import { periodOf, report, reportCsv, totals } from "../src/lib/reports.ts";
import { allowed, required } from "../src/lib/permissions.ts";

/** Wednesday 16 December 2026, noon UTC. */
const NOW = Date.UTC(2026, 11, 16, 12);
let mf: Miniflare, db: any, n = 0;
type O = { day: string; hour?: number; total: number; ship?: number; country?: string; email?: string | null; channel?: string; rate?: string; company?: boolean; tags?: string[]; status?: string; discount?: number; lines?: [string, number, number, (number | null)?][] };
async function order(o: O) {
  const id = `TT-${o.day.replaceAll("-", "")}-${(++n).toString(16).padStart(8, "0")}`, iso = `${o.day}T${String(o.hour ?? 10).padStart(2, "0")}:00:00.000Z`;
  await db.prepare(`INSERT INTO orders (id, status, currency, total_cents, buyer_name, buyer_email, buyer_country, buyer_email_idx, discount_cents, channel, shipping_rate, company_id, created_at, updated_at)
    VALUES (?1, ?2, 'EUR', ?3, '[sealed]', '[sealed]', ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)`).bind(id, o.status ?? "paid", o.total, o.country ?? "Germany", o.email === undefined ? `idx-${n}` : o.email, o.discount ?? 0, o.channel ?? null, o.rate ?? null, o.company ? "co_1" : null, iso).run();
  await db.prepare("INSERT INTO cms_order_meta (order_id, shipping_cents, paid_at, updated_at) VALUES (?1, ?2, ?3, ?3)").bind(id, o.ship ?? 0, Date.parse(iso)).run();
  for (const [slug, qty, unit, cost] of o.lines ?? []) await db.prepare("INSERT INTO order_lines (order_id, slug, quantity, unit_price_cents, line_cents, cost_cents, variant_title) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)").bind(id, slug, qty, unit, qty * unit, cost ?? null, slug.includes(":") ? "Large" : null).run();
  for (const t of o.tags ?? []) await db.prepare("INSERT INTO order_tags (order_id, tag) VALUES (?1, ?2)").bind(id, t).run();
  return id;
}
before(async () => {
  mf = newMiniflare({ modules: true, script: `export default { async fetch() { return new Response("ok"); } }`, d1Databases: { DB: "builder-unit" }, d1Persist: false });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  const product = (slug: string, name: string, type: string, vendor: string, tags: string[], options = "[]") => db.prepare("INSERT INTO products (slug, name, price_cents, status, cost_cents, product_type, vendor, tags, options, created_at, updated_at) VALUES (?1, ?2, 1000, 'active', NULL, ?3, ?4, ?5, ?6, 0, 0)").bind(slug, name, type, vendor, JSON.stringify(tags), options).run();
  await product("bar", "=1+1", "Metal", "Acme, Inc", ["silver", "gift"]);
  await product("chip", "Chip", "", "", []);
  await product("tee", "Tee", "Wear", "Acme, Inc", ["gift"], JSON.stringify([{ name: "Size", values: ["Large"] }]));
  await db.prepare("INSERT INTO product_variants (product_slug, id, position, option1, price_cents, sku) VALUES ('tee', 'aaaaaaa1', 0, 'Large', 1000, 'T-L')").run();
  await db.prepare("INSERT OR IGNORE INTO stock (slug, qty) VALUES ('bar', 9), ('chip', 9), ('tee:aaaaaaa1', 9)").run();
  await db.prepare("INSERT INTO collections (handle, title, kind, rules, match, sort, status, created_at, updated_at) VALUES ('gifts', 'Gifts', 'automated', ?1, 'all', 'title', 'active', 0, 0)").bind(JSON.stringify([{ field: "tag", op: "equals", value: "gift" }])).run();
  await db.prepare("INSERT INTO collections (handle, title, kind, rules, match, sort, status, created_at, updated_at) VALUES ('silver', 'Silver', 'automated', ?1, 'all', 'title', 'active', 0, 0)").bind(JSON.stringify([{ field: "tag", op: "equals", value: "silver" }])).run();
  await db.prepare("INSERT INTO companies (id, name, created_at, updated_at) VALUES ('co_1', 'Example Ltd', 0, 0)").run().catch(() => {});
  await order({ day: "2026-10-01", total: 1000, email: "idx-a", lines: [["bar", 1, 1000, 400]] });
  await order({ day: "2026-11-02", total: 3000, country: "France", lines: [["bar", 3, 1000, 400]] });
  const big = await order({ day: "2026-12-07", hour: 9, total: 4000, ship: 500, email: "idx-a", rate: "Post", tags: ["vip", "gift"], lines: [["bar", 2, 1000, 500], ["tee:aaaaaaa1", 2, 1000, 300]] });
  await order({ day: "2026-12-14", hour: 9, total: 1000, country: "France", rate: "Post", company: true, tags: ["vip"], lines: [["chip", 1, 1000]] });
  await order({ day: "2026-12-15", hour: 20, total: 2000, email: null, channel: "pos", discount: 100, lines: [["bar", 2, 1000, 500]] });
  await order({ day: "2026-12-15", status: "cancelled", total: 9999, lines: [["bar", 9, 1000]] });
  await db.prepare("INSERT INTO order_refunds (order_id, amount_cents, currency, created_at) VALUES (?1, 700, 'EUR', ?2)").bind(big, NOW).run();
});
after(async () => { await mf.dispose(); });

const P = (range = "30d") => periodOf({ range }, NOW);
const S = (s: Partial<Record<keyof Spec, unknown>>) => readSpec({ source: "orders", by: [], figures: ["orders", "sales"], ...s });
const run = (s: Partial<Record<keyof Spec, unknown>>, range = "30d", cost = true) => build(db, S(s), { period: P(range), cost, now: NOW });
const rows = async (s: Partial<Record<keyof Spec, unknown>>, range?: string) => { const b = await run(s, range); return b.table.rows.map((r) => b.table.columns.map((c) => r[c.key])); };

test("the totals are those of the ready-made reports", async () => {
  const p = P("90d"), b = await run({ figures: ["orders", "sales", "shipping", "goods", "discounts", "aov"] }, "90d"), t = await totals(db, p, NOW);
  assert.deepEqual(b.totals, { orders: t.orders, sales: t.sales, goods: t.goods, shipping: t.shipping, discounts: t.discounts, aov: Math.round(t.sales / t.orders) });
  assert.equal(b.table.rows.length, 1);
  const mine = await run({ source: "items", by: ["product"], figures: ["units", "orders", "lineSales", "cost", "profit", "margin"] }, "90d"), theirs = await report(db, "product", { period: p, cost: true, now: NOW });
  const pick = (r: any, s: string) => [r.name ?? r.product, r.units, r.orders, r[s], r.cost, r.profit, r.margin];
  assert.deepEqual(mine.table.rows.map((r) => pick(r, "lineSales")).sort(), theirs.rows.map((r) => pick(r, "sales")).sort());
});

test("rows: times without a gap, weekdays, hours, countries, buyers", async () => {
  assert.deepEqual(await rows({ by: ["month"] }, "90d"), [["2026-09", 0, 0], ["2026-10", 1, 1000], ["2026-11", 1, 3000], ["2026-12", 3, 7500]]);
  assert.deepEqual((await rows({ by: ["week"] }, "month")).map((r) => r[0]), ["2026-11-30", "2026-12-07", "2026-12-14"]);
  assert.deepEqual(await rows({ by: ["quarter"] }, "90d"), [["2026-Q3", 0, 0], ["2026-Q4", 5, 11500]]);
  assert.deepEqual(await rows({ by: ["weekday"], figures: ["orders"] }), [["Monday", 2], ["Tuesday", 1]]);
  assert.deepEqual(await rows({ by: ["hour"], figures: ["orders"] }), [["09:00", 2], ["20:00", 1]]);
  assert.deepEqual(await rows({ by: ["country"] }), [["Germany", 2, 6500], ["France", 1, 1000]]);
  assert.deepEqual(await rows({ by: ["buyer"], figures: ["orders"] }, "90d"), [["First order", 3], ["No email on record", 1], ["Repeat order", 1]]);
  assert.deepEqual(await rows({ by: ["business"], figures: ["orders"] }), [["No company account", 2], ["Company account", 1]]);
  assert.deepEqual(await rows({ by: ["month", "country"], figures: ["sales"] }, "90d"), [["2026-10", "Germany", 1000], ["2026-11", "France", 3000], ["2026-12", "Germany", 6500], ["2026-12", "France", 1000]]);
});

test("tags and collections: rows can overlap, the total never counts twice", async () => {
  const t = await run({ by: ["tag"], figures: ["orders", "sales"] });
  assert.deepEqual(t.table.rows.map((r) => [r.tag, r.orders]), [["vip", 2], ["gift", 1], ["None", 1]]);
  assert.equal(t.totals.orders, 3);
  const c = await run({ source: "items", by: ["collection"], figures: ["units", "lineSales"] });
  assert.deepEqual(c.table.rows.map((r) => [r.collection, r.units]), [["Gifts", 6], ["Silver", 4], ["None", 1]]);
  assert.equal(c.totals.units, 7);
  // Filtered by a tag, an order's other tags are no rows.
  assert.deepEqual(await rows({ by: ["tag"], figures: ["orders"], filters: { tag: { values: ["vip"] } } }), [["vip", 2]]);
});

test("filters: any of, none of, none at all, amounts, and products of an order", async () => {
  const orders = async (filters: Spec["filters"], more = {}) => (await run({ filters, ...more }, "90d")).totals.orders;
  assert.equal(await orders({ country: { values: ["France", "Spain"] } }), 2);
  assert.equal(await orders({ country: { not: true, values: ["France"] } }), 3);
  assert.equal(await orders({ delivery: { values: [""] } }), 3);
  assert.equal(await orders({ tag: { not: true, values: ["vip"] } }), 3);
  assert.equal(await orders({ tag: { values: [""] } }), 3);
  assert.equal(await orders({ product: { values: ["tee"] } }), 1);
  assert.equal(await orders({ product: { not: true, values: ["bar"] } }), 1);
  assert.equal(await orders({ vendor: { values: ["Acme, Inc"] } }), 4);
  assert.equal(await orders({ type: { values: [""] } }), 1);
  assert.equal(await orders({ ptag: { values: ["gift"] }, country: { values: ["France"] } }), 1);
  assert.equal(await orders({ collection: { values: ["silver"] } }), 4);
  assert.equal(await orders({ collection: { values: [""] } }), 1);
  assert.equal(await orders({}, { min: 2000, max: 3000 }), 2);
  const items = await run({ source: "items", figures: ["units"], filters: { collection: { values: ["gifts"] }, product: { not: true, values: ["bar"] } } });
  assert.equal(items.totals.units, 2);
  assert.deepEqual(await filterText(db, S({ filters: { product: { values: ["tee", "chip"] }, country: { not: true, values: ["France"] } }, min: 500 }), (n) => String(n)), ["Country is not France", "Product is Tee or Chip", "Order total at least 500"]);
});

test("what someone types is a value, never SQL", async () => {
  const evil = "x') OR 1=1 --";
  assert.equal((await run({ filters: Object.fromEntries(FILTERS.map((f) => [f, { values: [evil] }])) }, "90d")).totals.orders, 0);
  const s = readSpec({ source: "orders; DROP TABLE orders", by: ["o.id", "__proto__", "constructor", "country"], figures: ["constructor", "sales"], filters: { id: { values: ["1"] }, constructor: { values: ["1"] } }, sort: "1; DROP", period: "x", top: -1 });
  assert.deepEqual(s, { source: "orders", by: ["country"], figures: ["sales"], filters: {}, period: "30d" });
  for (const bad of [null, 5, "x", [], { by: "day", figures: 7, filters: { country: null, tag: { values: "x" } } }]) assert.deepEqual(readSpec(bad).figures, ["sales"]);
});

test("every grouping, figure and filter runs, for orders and items", async () => {
  for (const source of ["orders", "items"] as const) for (const a of Object.keys(DIMS)) {
    const b = await run({ source, by: [a, "product"], figures: Object.keys(FIGURES), filters: Object.fromEntries(FILTERS.map((f) => [f, { not: true, values: ["zz"] }])), compare: true, sort: a, min: 0, max: 1e9 }, "90d");
    assert.ok(b.table.rows.length || source === "orders", `${source} ${a}`);
    assert.ok(reportCsv(b.table).length > 5);
  }
  for (const x of Object.values(STARTS)) { assert.deepEqual(readSpec(JSON.parse(JSON.stringify(x.spec))), x.spec, x.name); await build(db, x.spec, { period: P(), cost: true, now: NOW }); }
});

test("sorting, the first rows, the period before, refunds and units", async () => {
  assert.deepEqual((await rows({ by: ["country"], sort: "sales", dir: "asc" })).map((r) => r[0]), ["France", "Germany"]);
  assert.equal((await rows({ source: "items", by: ["product"], figures: ["units"], top: 1 })).length, 1);
  const b = await run({ by: ["country"], figures: ["sales"], compare: true });
  assert.deepEqual(b.table.rows.map((r) => [r.country, r.before, r.change]), [["Germany", 0, null], ["France", 3000, -66.7]]);
  assert.equal((await run({ by: ["day"], figures: ["sales"], compare: true })).table.columns.length, 2, "not for times");
  assert.deepEqual((await run({ figures: ["sales", "refunds", "net", "units", "perOrder", "buyers"] })).totals, { buyers: 2, units: 7, sales: 7500, refunds: 700, net: 6800, perOrder: 2.3 });
  const v = await run({ source: "items", by: ["variant", "sku"], figures: ["units", "avgPrice"], filters: { product: { values: ["tee"] } } });
  assert.deepEqual([v.table.rows[0]!.variant, v.table.rows[0]!.sku, v.totals.avgPrice], ["Tee — Large", "T-L", 1000]);
  assert.match(reportCsv((await run({ source: "items", by: ["product"], figures: ["units"] })).table), /^Product,Units\r\n'=1\+1,4\r\n/);
});

test("a day of its own for five years at most", async () => {
  const p = periodOf({ range: "custom", from: "2000-01-01", to: "2099-12-31" }, NOW), b = await build(db, S({ by: ["day"], figures: ["orders"] }), { period: p, cost: false, now: NOW });
  assert.deepEqual([p.days, b.table.rows.length], [1830, 1830]);
  // Long periods end with their last days, in the ready-made report too.
  const long = periodOf({ range: "custom", from: "2023-01-01", to: "2026-12-16" }, NOW), sales = (await totals(db, long, NOW)).sales, sum = (t: { rows: any[] }) => t.rows.reduce((k, r) => k + Number(r.sales), 0);
  assert.ok(sales > 0);
  assert.equal(sum(await report(db, "time", { period: long, by: "month", now: NOW })), sales);
  assert.equal(sum((await build(db, S({ by: ["month"], figures: ["sales"] }), { period: long, cost: false, now: NOW })).table), sales);
});

test("without the cost permission there is no cost figure, however it is asked for", async () => {
  const spec = S({ source: "items", by: ["product"], figures: ["units", "cost", "profit", "margin"], sort: "profit" }), b = await build(db, spec, { period: P(), cost: false, now: NOW });
  assert.deepEqual(b.table.columns.map((c) => c.key), ["product", "units"]);
  assert.deepEqual(Object.keys(b.totals), ["units"]);
  assert.deepEqual(withoutCost(S({ source: "items", figures: ["cost"] })).figures, ["lineSales"]);
});

test("the choices of the filters, and who may do what", async () => {
  const o = await filterOptions(db);
  assert.deepEqual(o.country, [{ value: "France", label: "France" }, { value: "Germany", label: "Germany" }]);
  assert.deepEqual(o.vendor, [{ value: "Acme, Inc", label: "Acme, Inc" }, { value: "", label: "None" }]);
  assert.deepEqual(o.ptag.map((x) => x.label), ["gift", "silver", "None"]);
  assert.equal(required("/analytics/reports/custom/3/email"), "owner");
  const staff = { role: "staff" as const, permissions: "analytics" };
  assert.ok(allowed(staff as never, "/analytics/reports/custom/new", "POST"));
  assert.ok(!allowed(staff as never, "/analytics/reports/custom/3/email", "POST"));
  assert.ok(!allowed({ role: "staff", permissions: "orders" } as never, "/analytics/reports/custom", "GET"));
});

test("saved, changed, emailed once per week, deleted", async () => {
  await db.prepare("INSERT INTO cms_admins (id, email, name, password_hash, role, created_at) VALUES ('own', 'owner@example.com', 'Owner', 'x', 'owner', 0), ('st', 'staff@example.com', 'Staff', 'x', 'staff', 0)").run();
  const id = (await saveReport(db, null, "Metal\nby <country>", S({ source: "items", by: ["country"], figures: ["units", "profit"], filters: { type: { values: ["Metal"] } } }), "Owner"))!;
  assert.deepEqual((await listSaved(db)).map((x) => [x.name, x.email, x.spec.by]), [["Metal\nby <country>", "", ["country"]]]);
  assert.equal(await saveReport(db, 999, "Gone", S({}), "Owner"), null);
  const sent: any[] = [], env = { DB: db, RESEND_API_KEY: "x", PUBLIC_URL: "https://example.com/" } as never, send = async (_e: unknown, m: any) => { sent.push(m); return { ok: true }; }, go = (at = NOW) => sendScheduledReport(env, { store_name: "Shop" } as never, at, send as never);
  assert.deepEqual(await go(), { sent: 0, failed: 0 });
  await setEmail(db, id, "weekly");
  assert.deepEqual(await go(), { sent: 1, failed: 0 });
  assert.deepEqual(await go(NOW + 600_000), { sent: 0, failed: 0 });
  assert.equal(sent[0].to, "owner@example.com");
  assert.doesNotMatch(sent[0].subject, /\n/);
  assert.match(sent[0].text, /Units: 2\b[\s\S]*Profit: €10\.00[\s\S]*Germany \| 2 \| €10\.00[\s\S]*custom\/\d+\?range=custom&from=2026-12-07&to=2026-12-13/);
  assert.match(sent[0].html, /&lt;country&gt;/);
  assert.deepEqual(await go(NOW + 7 * 86400_000), { sent: 1, failed: 0 });
  // A report that can't be made waits an hour and gives up after five times; the others still go out.
  const next = NOW + 14 * 86400_000, bad = { ...(env as object), DB: { prepare: (sql: string) => { if (/FROM orders o/.test(sql)) throw new Error("no"); return db.prepare(sql); }, batch: db.batch.bind(db) } } as never;
  const tries = [];
  for (let h = 0; h < 8; h++) { tries.push((await sendScheduledReport(bad, { store_name: "Shop" } as never, next + h * 3600_000, send as never)).failed); await sendScheduledReport(bad, { store_name: "Shop" } as never, next + h * 3600_000 + 60_000, send as never); }
  assert.deepEqual([tries, sent.length], [[1, 1, 1, 1, 1, 0, 0, 0], 2]);
  await db.prepare("UPDATE custom_reports SET spec = '{broken' WHERE id = ?1").bind(id).run();
  assert.deepEqual((await getSaved(db, id))!.spec, readSpec(null));
  await deleteSaved(db, id);
  assert.equal(await getSaved(db, id), null);
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM report_sends").first()).n, 0);
});
