// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** Import duties and taxes (core/duties.ts): the arithmetic, and that checkout, edits and invoices agree on it. */
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { getProducts, seedCatalog } from "../src/core/catalog.ts";
import { deleteDutyRule, dutyOf, dutyOnDelivery, dutyTermsFor, hsRate, hsRatesText, loadDutyRules, netsOf, orderDutyTerms, parseHsRates, saveDutyRule, type DutyRule, type DutyTerms } from "../src/core/duties.ts";
import { invoiceTax, orderTax, taxStatements, type TaxTerms } from "../src/core/orderTax.ts";
import { placeOrder } from "../src/core/placeOrder.ts";
import { checkOrderAmounts } from "../src/core/pwyw.ts";
import { b64url } from "../src/core/seal.ts";
import { editReservedOrder, ensureStockRows } from "../src/core/stock.ts";
import { getLines, getOrder } from "../src/lib/orders.ts";
import { redutyForCountry } from "../src/lib/orderTax.ts";
import { initPii } from "../src/lib/pii.ts";
import { DEFAULT_SETTINGS } from "../src/lib/settings.ts";
import { loadTaxReport } from "../src/lib/taxReport.ts";
import { vatRows } from "../src/lib/taxView.ts";
import { applyMigrations } from "./sql.ts";

const BAR = "silver-bar-1oz", CHIP = "gold-chip";
const PAIR = (await webcrypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as { publicKey: webcrypto.CryptoKey; privateKey: webcrypto.CryptoKey };
const JWK = await webcrypto.subtle.exportKey("jwk", PAIR.privateKey);
const SEAL = {
  PII_SEAL_PUBLIC_KEY: b64url(new Uint8Array(await webcrypto.subtle.exportKey("raw", PAIR.publicKey))), PII_INDEX_KEY: "test-index-key-0123456789abcdefghijklmnop",
  PII_SEAL_PRIVATE_KEY: JSON.stringify({ kty: "OKP", crv: "X25519", x: JWK.x, d: JWK.d }),
};
const UK: DutyRule = { country: "GB", mode: "collect", dutyBps: 500, dutyFromCents: 0, onShipping: false, taxBps: 2000, taxFromCents: 0, hs: [] };
const terms = (over: Partial<DutyTerms> = {}): DutyTerms => ({ ...UK, rates: { a: 500, b: 250 }, ...over });
const nets = (a: number, b = 0, shippingCents = 0) => ({ lines: [{ slug: "a", cents: a }, { slug: "b:x", cents: b }], shippingCents });

let mf: Miniflare, db: any, price: Record<string, number>;
before(async () => {
  mf = newMiniflare({ modules: true, script: `export default { async fetch() { return new Response("ok"); } }`, d1Databases: { DB: "duties" }, d1Persist: false });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  await seedCatalog(db);
  await ensureStockRows(db);
  await initPii(SEAL as never);
  price = Object.fromEntries([...(await getProducts(db, [BAR, CHIP]))].map(([k, p]) => [k, p.priceCents]));
});
after(() => mf.dispose());
beforeEach(async () => {
  for (const t of ["duty_rules", "tax_rates"]) await db.prepare(`DELETE FROM ${t}`).run();
  await db.prepare("DELETE FROM cms_settings WHERE key = 'tax_mode'").run();
  await db.prepare("UPDATE products SET hs_code = NULL, kind = 'physical', gift_card = 0").run();
  await db.prepare("UPDATE stock SET qty = 1000").run();
});

test("duty per product, then import tax on goods, shipping and duty together", () => {
  assert.deepEqual(dutyOf(terms(), nets(10_000, 4_000, 1_000)), { dutyCents: 600, taxCents: 3_120, cents: 3_720 });
  assert.deepEqual(dutyOf(terms({ onShipping: true }), nets(10_000, 4_000, 1_400)), { dutyCents: 660, taxCents: 3_212, cents: 3_872 }, "shipping at the average rate of the goods");
  assert.equal(dutyOf(terms({ mode: "notice" }), nets(10_000)).cents, 0);
  assert.equal(dutyOf(null, nets(10_000)).cents, 0);
});

test("each threshold counts on its own, and the exact amount is not above it", () => {
  const t = terms({ dutyFromCents: 13_500, taxFromCents: 5_000 });
  assert.deepEqual(dutyOf(t, nets(13_500)), { dutyCents: 0, taxCents: 2_700, cents: 2_700 });
  assert.deepEqual(dutyOf(t, nets(13_501)), { dutyCents: 675, taxCents: 2_835, cents: 3_510 });
  assert.equal(dutyOf(t, nets(5_000)).cents, 0);
});

test("what does not cross a border counts for nothing", () => {
  assert.equal(dutyOf(terms({ rates: { a: 500 } }), nets(0, 9_000, 500)).cents, 0);
  assert.deepEqual(dutyOf(terms({ rates: { a: 500 } }), nets(1_000, 9_000)), dutyOf(terms(), nets(1_000)));
});

test("an HS code has the rate of its longest beginning", () => {
  const r = { dutyBps: 500, hs: [["71", 100], ["7118", 0], ["711810", 300]] as DutyRule["hs"] };
  assert.deepEqual(["", "6109", "7114", "711890", "71181000"].map((x) => hsRate(r, x)), [500, 500, 100, 0, 300]);
});

test("typed HS rates: read, written back, or the wrong line is named", () => {
  const list = parseHsRates("7114 2.5\n71.18.10  0%\n\n6109: 12,5");
  assert.deepEqual(list, [["7114", 250], ["711810", 0], ["6109", 1250]]);
  assert.deepEqual(parseHsRates(hsRatesText(list as DutyRule["hs"])), list);
  for (const bad of ["silver 2", "7114", "7 2", "7114 301", "7114 -1", "7114 2\n7114 3"]) assert.equal(typeof parseHsRates(bad), "string", bad);
});

test("the value is without the shop's VAT, in every way of charging it", () => {
  const lines = [{ slug: "a", cents: 11_900 }], base = { country: "GB", stdBps: 1900, rates: {}, reverse: false };
  const value = (t: TaxTerms) => netsOf(t, orderTax(t, lines, 0, 1_190));
  assert.deepEqual(value({ ...base, mode: "inclusive" }), { lines: [{ slug: "a", cents: 10_000 }], shippingCents: 1_000 });
  assert.deepEqual(value({ ...base, mode: "exclusive" }), { lines: [{ slug: "a", cents: 11_900 }], shippingCents: 1_190 });
  assert.deepEqual(value({ ...base, mode: "off" }), { lines: [{ slug: "a", cents: 11_900 }], shippingCents: 1_190 });
  assert.deepEqual(value({ ...base, mode: "inclusive", reverse: true }).lines, [{ slug: "a", cents: 10_000 }]);
});

test("rules: saved, changed and removed; downloads and gift cards are left out of the terms", async () => {
  await saveDutyRule(db, { ...UK, hs: [["7114", 250]] });
  await db.prepare("UPDATE products SET hs_code = '71141100' WHERE slug = ?1").bind(BAR).run();
  assert.deepEqual((await dutyTermsFor(db, "United Kingdom", [BAR, CHIP]))!.rates, { [BAR]: 250, [CHIP]: 500 });
  assert.equal(await dutyTermsFor(db, "Germany", [BAR]), null);
  await db.prepare("UPDATE products SET kind = 'digital' WHERE slug = ?1").bind(BAR).run();
  assert.equal(await dutyTermsFor(db, "GB", [BAR]), null);
  assert.deepEqual((await dutyTermsFor(db, "GB", [BAR, CHIP]))!.rates, { [CHIP]: 500 });
  await saveDutyRule(db, { ...UK, mode: "notice" });
  assert.deepEqual((await loadDutyRules(db)).map((x) => [x.country, x.mode]), [["GB", "notice"]]);
  await deleteDutyRule(db, "GB");
  assert.equal((await loadDutyRules(db)).length, 0);
});

let n = 0;
async function buy(over: Record<string, unknown> = {}, country = "United Kingdom") {
  const res = await placeOrder({
    request: new Request("http://shop.test/api/orders", {
      method: "POST", headers: { Origin: "http://shop.test", "Content-Type": "application/json" },
      body: JSON.stringify({
        lines: [{ slug: BAR, qty: 2 }], acks: { payInvoicedAmount: true, readPayPage: true }, turnstileToken: "", website: "",
        buyer: { name: "Ann", email: `ann${++n}@example.com`, country, address: "1 Example Street", city: "London", postalCode: "E1 6AN", phone: "+440000000" }, ...over,
      }),
    }),
    env: { DB: db, ...SEAL, PUBLIC_URL: "https://shop.example.com", ORDER_LINK_SECRET: "test_order_link_secret_0123456789abcdef" } as never,
    skipTurnstile: true, fetchImpl: (async () => new Response("missing", { status: 404 })) as typeof fetch, autoInvoice: false, ipLimitPerHour: 1000,
  });
  const body = (await res.json()) as any;
  return { status: res.status, body, order: body.orderId ? (await getOrder(db, body.orderId))! : null };
}
const due = (goods: number, ship = 0) => { const d = Math.round(goods * 0.05); return d + Math.round((goods + ship + d) * 0.2); };

test("checkout collects what it showed, or asks the buyer to look again", async () => {
  await saveDutyRule(db, UK);
  const goods = price[BAR] * 2;
  for (const duty of [undefined, 0, due(goods) - 1]) {
    const r = await buy({ duty });
    assert.deepEqual([r.status, r.body.error, r.body.dutyCents], [409, "duty_changed", due(goods)]);
  }
  assert.equal((await buy({ duty: "5" })).status, 400);
  const { order: o } = await buy({ duty: due(goods) });
  assert.deepEqual([o!.duty_cents, o!.total_cents, o!.subtotal_cents], [due(goods), goods + due(goods), goods]);
  assert.equal(checkOrderAmounts(o!, await getLines(db, o!.id)), null);
  assert.equal(dutyOnDelivery(o!), false);
  assert.equal((await buy({ duty: due(goods) }, "Germany")).body.error, "duty_changed", "nothing is due there");
});

test("on delivery: nothing is collected, and the order says so", async () => {
  await saveDutyRule(db, { ...UK, mode: "notice" });
  const { order: o } = await buy();
  assert.deepEqual([o!.duty_cents, o!.total_cents, dutyOnDelivery(o!)], [0, price[BAR] * 2, true]);
});

test("an order that is changed keeps its own rates, for new products too", async () => {
  await saveDutyRule(db, { ...UK, hs: [["7118", 1000]] });
  await db.prepare("UPDATE products SET hs_code = '711810' WHERE slug = ?1").bind(CHIP).run();
  const { order: o } = await buy({ duty: due(price[BAR] * 2) });
  await saveDutyRule(db, { ...UK, dutyBps: 9_000 });
  await editReservedOrder(db, o!.id, [{ slug: BAR, quantity: 1 }, { slug: CHIP, quantity: 1 }]);
  const after = (await getOrder(db, o!.id))!, duty = Math.round(price[BAR] * 0.05) + Math.round(price[CHIP] * 0.1);
  assert.equal(after.duty_cents, duty + Math.round((price[BAR] + price[CHIP] + duty) * 0.2));
  assert.equal(after.total_cents, price[BAR] + price[CHIP] + after.duty_cents!);
  assert.deepEqual(Object.keys((await orderDutyTerms(db, after.duty_terms, []))!.rates).sort(), [BAR, CHIP].sort());
});

test("the invoice counts the shipping it asks for, once, however often it is made", async () => {
  await saveDutyRule(db, UK);
  const goods = price[BAR] * 2, { order: o } = await buy({ duty: due(goods) }), lines = await getLines(db, o!.id);
  for (let i = 0; i < 2; i++) {
    const now = (await getOrder(db, o!.id))!, r = await invoiceTax(db, "off", now, lines, 1_000);
    assert.equal(r.totalCents, goods + due(goods, 1_000));
    await db.batch(taxStatements(db, o!.id, r.terms, r.tax, true));
    const saved = (await getOrder(db, o!.id))!;
    assert.deepEqual([saved.total_cents, saved.duty_cents], [goods + due(goods, 1_000), due(goods, 1_000)]);
  }
});

test("another delivery country: its duties, while nothing is invoiced", async () => {
  await saveDutyRule(db, UK);
  const goods = price[BAR] * 2, { order: o } = await buy({ duty: due(goods) });
  const move = async (to: string, was: string) => { await db.prepare("UPDATE orders SET buyer_country = ?2 WHERE id = ?1").bind(o!.id, to).run(); return redutyForCountry(db, DEFAULT_SETTINGS, o!.id, was); };
  assert.match((await move("Germany", "United Kingdom"))!, /now €0\.00/);
  let now = (await getOrder(db, o!.id))!;
  assert.deepEqual([now.total_cents, now.duty_cents, now.duty_terms], [goods, 0, null]);
  assert.equal(await move("France", "Germany"), null);
  await move("United Kingdom", "France");
  now = (await getOrder(db, o!.id))!;
  assert.deepEqual([now.total_cents, now.duty_cents], [goods + due(goods), due(goods)]);
  await db.prepare("UPDATE orders SET status = 'awaiting_payment' WHERE id = ?1").bind(o!.id).run();
  assert.match((await move("Germany", "United Kingdom"))!, /stay as they were/);
  assert.equal((await getOrder(db, o!.id))!.duty_cents, due(goods));
});

test("another delivery country while an invoice is being made: the total stays", async () => {
  await saveDutyRule(db, UK);
  const { order: o } = await buy({ duty: due(price[BAR] * 2) });
  await db.prepare("INSERT INTO cms_order_meta (order_id, source, updated_at, invoice_claim, invoice_claim_at) VALUES (?1, 'web', 1, 'x', ?2) ON CONFLICT(order_id) DO UPDATE SET invoice_claim = 'x', invoice_claim_at = ?2").bind(o!.id, Date.now()).run();
  await db.prepare("UPDATE orders SET buyer_country = 'United States' WHERE id = ?1").bind(o!.id).run();
  assert.match((await redutyForCountry(db, DEFAULT_SETTINGS, o!.id, "United Kingdom"))!, /stay as they were/);
  const now = (await getOrder(db, o!.id))!;
  assert.deepEqual([now.total_cents, now.duty_cents, now.duty_terms], [o!.total_cents, o!.duty_cents, o!.duty_terms]);
  assert.ok(o!.duty_cents! > 0);
});

test("a product address that is also a name JavaScript knows", () => {
  assert.equal(dutyOf(terms(), { lines: [{ slug: "constructor", cents: 100 }], shippingCents: 0 }).cents, 0);
});

test("duties are no part of the VAT, on the order page and in the report", async () => {
  await saveDutyRule(db, UK);
  await db.prepare("INSERT INTO tax_rates (country, rate_bps, updated_at) VALUES ('GB', 2000, 0)").run();
  await db.prepare("INSERT INTO cms_settings (key, value) VALUES ('tax_mode', 'inclusive')").run();
  const gross = price[BAR] * 2, vat = Math.round(price[BAR] * 2 - (price[BAR] * 2) / 1.2), r = await buy({ duty: due(gross - vat) });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const rows = vatRows(r.order!);
  assert.deepEqual(rows.map((x) => [x.label, x.cents]), [["Goods and shipping excl. VAT", gross - vat], ["VAT included (20%)", vat]]);
  await db.prepare("UPDATE orders SET status = 'cancelled' WHERE id <> ?1").bind(r.order!.id).run();
  await db.prepare("UPDATE orders SET status = 'paid' WHERE id = ?1").bind(r.order!.id).run();
  const report = await loadTaxReport(db, { from: "2020-01-01", to: "2100-01-01", fromMs: 0, toMs: 4e12 } as never);
  assert.equal(report.lines.reduce((s, l) => s + l.netCents + l.vatCents, 0), gross);
});
