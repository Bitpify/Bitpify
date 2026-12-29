// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { applyMigrations } from "./sql.ts";
import { analyticsReport, RANGES } from "../src/lib/analytics.ts";
import { PRESETS, periodOf, report, reportCsv, REPORTS, sortRows, totals } from "../src/lib/reports.ts";
import { duePeriod, sendScheduledReport, setReportFrequency } from "../src/lib/reportEmail.ts";
import { allowed, required } from "../src/lib/permissions.ts";
import type { Env, Settings } from "../src/types.ts";

/** Wednesday 16 December 2026, noon UTC. */
const NOW = Date.UTC(2026, 11, 16, 12);
let mf: Miniflare;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;
let n = 0;

type Order = { day: string; status?: string; total: number; ship?: number; tip?: number; country?: string; email?: string | null; source?: string; channel?: string; discount?: { title: string; code?: string; cents: number }; vat?: [number, string]; lines?: [string, number, number, boolean?][] };
async function order(o: Order) {
  const id = `TT-${o.day.replaceAll("-", "")}-${(++n).toString(16).padStart(8, "0")}`;
  const iso = `${o.day}T10:00:00.000Z`;
  await db.prepare(`INSERT INTO orders (id, status, currency, total_cents, tip_cents, buyer_name, buyer_email, buyer_country, buyer_email_idx, discount_cents, discount_title, discount_lines, vat_cents, vat_mode, channel, created_at, updated_at)
      VALUES (?1, ?2, 'EUR', ?3, ?4, '[sealed]', '[sealed]', ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?13)`)
    .bind(id, o.status ?? "paid", o.total, o.tip ?? 0, o.country ?? "DE", o.email === undefined ? `idx-${n}` : o.email,
      o.discount?.cents ?? 0, o.discount?.title ?? null, o.discount ? JSON.stringify([{ title: o.discount.title, code: o.discount.code ?? null, amountCents: o.discount.cents }]) : null,
      o.vat?.[0] ?? null, o.vat?.[1] ?? null, o.channel ?? null, iso).run();
  await db.prepare("INSERT INTO cms_order_meta (order_id, source, shipping_cents, paid_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4)").bind(id, o.source ?? "web", o.ship ?? null, Date.parse(iso)).run();
  for (const [slug, qty, unit, gift] of o.lines ?? []) {
    await db.prepare("INSERT OR IGNORE INTO stock (slug, qty) VALUES (?1, 10)").bind(slug).run();
    await db.prepare("INSERT INTO order_lines (order_id, slug, quantity, unit_price_cents, line_cents, gift_card) VALUES (?1, ?2, ?3, ?4, ?5, ?6)").bind(id, slug, qty, unit, qty * unit, gift ? 1 : 0).run();
  }
  return id;
}

before(async () => {
  mf = newMiniflare({ modules: true, script: `export default { async fetch() { return new Response("ok"); } }`, d1Databases: { DB: "reports-unit" }, d1Persist: false });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  const product = (slug: string, name: string, cost: number | null) => db.prepare("INSERT INTO products (slug, name, price_cents, status, cost_cents, created_at, updated_at) VALUES (?1, ?2, 1000, 'active', ?3, 0, 0)").bind(slug, name, cost).run();
  await product("bar", "=HYPERLINK(\"https://example.com\")", 400);
  await product("chip", "Chip", null);
  await db.prepare("INSERT INTO stock (slug, qty) VALUES ('bar', 30), ('chip', 5), ('card', 100)").run();
  // This week and before: two buyers, one of whom bought before the period.
  await order({ day: "2026-10-01", total: 1000, email: "idx-old", lines: [["bar", 1, 1000]] });
  const refunded = await order({ day: "2026-12-10", total: 2150, ship: 500, tip: 150, email: "idx-old", discount: { title: "Ten off", code: "TEN", cents: 100 }, vat: [300, "inclusive"], lines: [["bar", 2, 1000]] });
  await order({ day: "2026-12-12", total: 5000, ship: 0, country: "FR", email: "idx-new", source: "admin", vat: [950, "exclusive"], lines: [["chip", 3, 1000], ["card", 1, 2000, true]] });
  await order({ day: "2026-12-16", status: "shipped", total: 1000, channel: "pos", email: null, lines: [["chip", 1, 1000]] });
  await order({ day: "2026-12-16", status: "cancelled", total: 9999 });
  await order({ day: "2026-12-05", total: 700 });
  await db.prepare("INSERT INTO order_refunds (order_id, amount_cents, currency, created_at) VALUES (?1, 250, 'EUR', ?2)").bind(refunded, Date.UTC(2026, 11, 15, 9)).run();
});
after(async () => { await mf.dispose(); });

const q = (range: string, extra: Record<string, string> = {}) => periodOf({ range, ...extra }, NOW);

test("periods: presets, custom dates and the period before", () => {
  assert.deepEqual(q("7d"), { preset: "7d", from: "2026-12-10", to: "2026-12-16", prevFrom: "2026-12-03", prevTo: "2026-12-09", days: 7 });
  assert.equal(q("month").from, "2026-12-01");
  assert.deepEqual([q("last-month").from, q("last-month").to], ["2026-11-01", "2026-11-30"]);
  assert.deepEqual([q("custom", { from: "2026-12-12", to: "2026-12-10" }).from, q("custom", { from: "2026-12-12", to: "2026-12-10" }).days], ["2026-12-10", 3]);
  assert.equal(q("custom", { from: "2026-02-30", to: "2026-12-10" }).preset, "30d", "a date that does not exist is not taken");
  assert.equal(q("custom", { from: "2000-01-01", to: "2026-12-10" }).days, 1830);
  assert.equal(q("nonsense").preset, "30d");
});

test("Sales is the Analytics page's figure for every preset the two share", async () => {
  for (const r of RANGES) {
    const [a, t] = await Promise.all([analyticsReport(db, r.id, NOW), totals(db, periodOf({ range: r.id }, NOW), NOW)]);
    assert.equal(t.sales, a.totals.sales, r.id);
    assert.equal(t.orders, a.totals.paid, r.id);
    assert.equal(t.goods + t.shipping + t.tips, t.sales, r.id);
  }
  assert.ok(PRESETS.length > RANGES.length);
});

test("sales over time: gift cards and added VAT left out, refunds apart, days filled, compared by day", async () => {
  const t = await totals(db, q("7d"), NOW);
  assert.deepEqual(t, { orders: 3, sales: 2150 + 500 + 3000 + 1000, goods: 2000 + 3000 + 1000, shipping: 500, tips: 150, duties: 0, discounts: 100, vatInside: 300, vatAdded: 950, refunds: 250 });
  const table = await report(db, "time", { period: q("7d"), now: NOW });
  assert.equal(table.rows.length, 7);
  assert.equal(table.rows.reduce((s, x) => s + Number(x.sales), 0), t.sales);
  // 12 December against 5 December, seven days earlier.
  assert.equal(table.rows.find((x) => x.period === "2026-12-12")!.prevSales, 700);
  const weeks = await report(db, "time", { period: q("30d"), by: "week", now: NOW });
  assert.equal(weeks.rows.reduce((s, x) => s + Number(x.orders), 0), 4);
});

test("by product and variant: line sales, profit only with the cost permission", async () => {
  const plain = await report(db, "product", { period: q("7d"), now: NOW });
  assert.ok(!plain.columns.some((c) => ["cost", "profit", "margin"].includes(c.key)));
  assert.ok(plain.rows.every((r) => !("profit" in r) && !("cost" in r)), "no cost figure reaches a table without the permission");
  const full = await report(db, "product", { period: q("7d"), cost: true, now: NOW });
  const bar = full.rows.find((r) => r.key === "bar")!;
  assert.deepEqual([bar.units, bar.sales, bar.cost, bar.profit, bar.margin], [2, 2000, 800, 1200, 60]);
  assert.equal(full.rows.find((r) => r.key === "chip")!.profit, null, "no cost set");
  assert.ok(!full.rows.some((r) => r.key === "card"), "gift card sales are not product sales");
  assert.equal((await report(db, "variant", { period: q("7d"), now: NOW })).rows.length, 2);
});

test("by country, channel, discount and buyer", async () => {
  const rows = async (id: "country" | "channel" | "discount" | "buyers") => (await report(db, id, { period: q("7d"), now: NOW })).rows;
  assert.deepEqual((await rows("country")).map((r) => [r.key, r.orders]).sort(), [["DE", 2], ["FR", 1]]);
  assert.deepEqual((await rows("channel")).map((r) => [r.name, r.sales]).sort(), [["Online store", 2650], ["Point of sale", 1000], ["Staff order", 3000]]);
  await db.prepare("UPDATE orders SET channel = 'storefront' WHERE channel = 'pos'").run();
  assert.ok((await rows("channel")).some((r) => r.name === "Own shop front" && r.sales === 1000), "sent by a shop front of the owner's own");
  await db.prepare("UPDATE orders SET channel = 'pos' WHERE channel = 'storefront'").run();
  const [d] = await rows("discount");
  assert.deepEqual([d.name, d.code, d.orders, d.amount, d.sales], ["Ten off", "TEN", 1, 100, 2650]);
  const buyers = await rows("buyers");
  assert.deepEqual(buyers.map((r) => [r.key, r.buyers, r.sales]).sort(), [["new", 1, 3000], ["returning", 1, 2650], ["unknown", 0, 1000]]);
  assert.ok(!JSON.stringify(buyers).includes("idx-"), "the index never leaves the query");
});

test("stock: units, value and days of cover", async () => {
  const table = await report(db, "stock", { period: q("7d"), cost: true, now: NOW });
  const by = new Map(table.rows.map((r) => [r.key, r]));
  assert.deepEqual([by.get("bar")!.units, by.get("bar")!.value, by.get("bar")!.atCost, by.get("bar")!.sold, by.get("bar")!.cover], [30, 30000, 12000, 2, 105]);
  assert.equal(by.get("chip")!.atCost, null);
  assert.equal((await report(db, "stock", { period: q("today"), now: NOW })).rows.find((r) => r.key === "bar")!.cover, null, "nothing sold: no days of cover");
  assert.ok(!(await report(db, "stock", { period: q("7d"), now: NOW })).columns.some((c) => c.key === "atCost"));
});

test("sorting takes only a column of the table; CSV guards formulas and keeps figures as numbers", async () => {
  const table = await report(db, "product", { period: q("7d"), cost: true, sort: "units", dir: "asc", now: NOW });
  assert.deepEqual(table.rows.map((r) => r.units), [2, 4]);
  assert.equal(sortRows(table, "__proto__; DROP TABLE orders", "sideways").sort, "units");
  const csv = reportCsv(table);
  assert.match(csv, /"'=HYPERLINK\(""https:\/\/example\.com""\)"/);
  assert.match(csv, /,20\.00,8\.00,12\.00,60,/);
  assert.ok(!/(^|,)=/m.test(csv));
  for (const r of REPORTS) reportCsv(await report(db, r.id, { period: q("12m"), now: NOW }));
});

test("reports sit behind the analytics permission; only the owner turns the email on", () => {
  const staff = (permissions: string) => ({ role: "staff" as const, permissions });
  assert.deepEqual(required("/analytics/reports"), ["analytics"]);
  assert.deepEqual(required("/analytics/reports/export.csv"), ["analytics"]);
  assert.equal(allowed(staff("orders,products"), "/analytics/reports"), false);
  assert.equal(required("/analytics/reports/email"), "owner");
  assert.equal(allowed(staff("analytics"), "/analytics/reports/email", "POST"), false);
});

test("the report email: off by default, last full period, once per period per owner, retried after a failure", async () => {
  await db.prepare(`INSERT INTO cms_admins (id, email, password_hash, role, created_at) VALUES ('o1', 'one@example.com', 'x', 'owner', 1), ('o2', 'two@example.com', 'x', 'owner', 2), ('s1', 'staff@example.com', 'x', 'staff', 3)`).run();
  const env = { DB: db, RESEND_API_KEY: "test", PUBLIC_URL: "https://shop.example.com" } as unknown as Env;
  const settings = { store_name: "Example" } as Settings;
  const sent: { to: string; subject: string; text: string; idempotencyKey?: string }[] = [];
  let broken: string[] = [];
  const send = (async (_env: Env, m: any) => { if (broken.includes(m.to)) return { ok: false, error: "resend 500: no" }; sent.push(m); return { ok: true }; }) as any;
  assert.deepEqual(await sendScheduledReport(env, settings, NOW, send), { sent: 0, failed: 0 });
  assert.equal(sent.length, 0, "off until turned on");

  assert.deepEqual([duePeriod("weekly", NOW).period.from, duePeriod("weekly", NOW).period.to], ["2026-12-07", "2026-12-13"]);
  assert.deepEqual([duePeriod("weekly", Date.UTC(2026, 11, 13, 12)).period.to, duePeriod("monthly", NOW).id], ["2026-12-06", "monthly:2026-11-01"]);

  await setReportFrequency(db, "weekly");
  broken = ["two@example.com"];
  // Two cron runs at once, and one owner's send fails.
  await Promise.all([sendScheduledReport(env, settings, NOW, send), sendScheduledReport(env, settings, NOW, send)]);
  assert.deepEqual(sent.map((m) => m.to), ["one@example.com"]);
  assert.match(sent[0].text, /Sales: €56\.50/);
  assert.ok(sent[0].idempotencyKey);
  assert.ok(!sent[0].text.includes("idx-"));
  broken = [];
  await sendScheduledReport(env, settings, NOW + 60_000, send);
  assert.equal(sent.length, 1, "a failed send waits an hour");
  await sendScheduledReport(env, settings, NOW + 3600_001, send);
  assert.deepEqual(sent.map((m) => m.to), ["one@example.com", "two@example.com"]);
  await sendScheduledReport(env, settings, NOW + 3 * 3600_000, send);
  assert.equal(sent.length, 2, "once per period");
  // The next week is a new period; a send that never works stops after five tries.
  broken = ["one@example.com", "two@example.com"];
  let tries = 0;
  for (let h = 0; h < 8; h++) tries += (await sendScheduledReport(env, settings, NOW + 7 * 86400_000 + h * 3700_000, send)).failed;
  assert.equal(tries, 10);
});
