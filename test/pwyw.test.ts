// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { applyMigrations } from "./sql.ts";
import { chosenPrice, getProduct, rowToProduct, withBtcPrices } from "../src/core/catalog.ts";
import {
  checkAmount, checkOrderAmounts, hasChosenAmounts, parseTipChoice, parseTipPercents, priceTip, PWYW_HARD_MAX, termsOf, tipCap, tipSettings, validateTerms,
} from "../src/core/pwyw.ts";
import { parseOrderPayload } from "../src/core/placeOrder.ts";
import { createOrderId, editReservedOrder, reserveOrder, StockError } from "../src/core/stock.ts";
import { INTERRUPTED_REFUND_MS, isInterruptedRefund, issueRefund, listRefunds, releaseInterruptedRefund } from "../src/lib/refunds.ts";
import { DEFAULT_SETTINGS } from "../src/lib/settings.ts";
import type { Env, OrderView } from "../src/types.ts";

type D1 = Awaited<ReturnType<Miniflare["getD1Database"]>>;

// ── Pure rules ───────────────────────────────────────────────────────────

const FIAT = { unit: "fiat" as const, min: 500, suggested: 1500, max: 10_000 };

test("a chosen amount is a whole number inside the product's bounds, never rounded or clamped", () => {
  for (const ok of [500, 501, 1500, 10_000]) assert.deepEqual(checkAmount(FIAT, ok), { ok: true, amount: ok }, String(ok));
  for (const bad of [499, 0, -1, -500, 10_001, 12.5, 500.5, NaN, Infinity, -Infinity, "500", null, undefined, {}, [500], 2 ** 53]) {
    assert.equal(checkAmount(FIAT, bad).ok, false, String(bad));
  }
  assert.match(String((checkAmount(FIAT, 499) as { error: string }).error), /below the minimum/);
  assert.match(String((checkAmount(FIAT, 10_001) as { error: string }).error), /above the highest/);
});

test("product terms: price is the minimum, at least 1; a bad maximum or suggestion falls back safely", () => {
  assert.equal(termsOf({ pwyw: 0, price_cents: 500 }), null);
  assert.deepEqual(termsOf({ pwyw: 1, price_cents: 500, pwyw_suggested: 1500, pwyw_max: 10_000 }), FIAT);
  // A minimum of 0 (say, from a CSV import) still costs at least 1 minor unit.
  assert.equal(termsOf({ pwyw: 1, price_cents: 0 })!.min, 1);
  // A maximum below the minimum or past the ceiling is ignored: the built-in ceiling applies.
  assert.equal(termsOf({ pwyw: 1, price_cents: 500, pwyw_max: 100 })!.max, PWYW_HARD_MAX.fiat);
  assert.equal(termsOf({ pwyw: 1, price_cents: 500, pwyw_max: PWYW_HARD_MAX.fiat + 1 })!.max, PWYW_HARD_MAX.fiat);
  // A suggestion outside the bounds is dropped.
  assert.equal(termsOf({ pwyw: 1, price_cents: 500, pwyw_suggested: 100 })!.suggested, null);
  assert.equal(termsOf({ pwyw: 1, price_cents: 50_000, price_unit: "btc" })!.unit, "btc");
});

test("admin: a minimum of 0 is refused, and suggestion and maximum must fit", () => {
  assert.equal(validateTerms("fiat", 0, null, null).ok, false);
  assert.match(String((validateTerms("fiat", 0, null, null) as { error: string }).error), /above 0/);
  assert.equal(validateTerms("fiat", null, null, null).ok, false);
  assert.equal(validateTerms("fiat", 500, 400, null).ok, false);
  assert.equal(validateTerms("fiat", 500, 2000, 1000).ok, false);
  assert.equal(validateTerms("fiat", 500, null, 400).ok, false);
  assert.equal(validateTerms("btc", 1, null, PWYW_HARD_MAX.btc + 1).ok, false);
  assert.deepEqual(validateTerms("fiat", 500, 1500, 10_000), { ok: true, terms: FIAT });
  assert.deepEqual(validateTerms("btc", 10_000, null, null), { ok: true, terms: { unit: "btc", min: 10_000, suggested: null, max: PWYW_HARD_MAX.btc } });
});

test("checkout payload: an amount must be a whole, non-negative number; a tip must be one known shape", () => {
  const base = {
    website: "", buyer: { name: "Ada", email: "ada@example.com", country: "Portugal" },
    acks: { payInvoicedAmount: true, readPayPage: true }, lines: [{ slug: "tip-jar", qty: 1, amount: 700 }],
  };
  const ok = parseOrderPayload(base);
  assert.ok(!("error" in ok) && ok.lines[0].amount === 700 && ok.tip === null);
  for (const amount of [7.5, -1, "700", true, 1e300]) {
    const r = parseOrderPayload({ ...base, lines: [{ slug: "tip-jar", qty: 1, amount }] });
    assert.deepEqual(r, { error: "invalid", field: "lines.amount", slug: "tip-jar" }, String(amount));
  }
  assert.deepEqual(parseTipChoice({ percent: 10 }), { percent: 10 });
  assert.deepEqual(parseTipChoice({ cents: 250 }), { cents: 250 });
  assert.equal(parseTipChoice(null), null);
  for (const bad of [{ percent: 10, cents: 1 }, { percent: "10" }, { cents: 2.5 }, { amount: 1 }, [1], 5, "10%"]) assert.equal(parseTipChoice(bad), "invalid", JSON.stringify(bad));
  const r = parseOrderPayload({ ...base, tip: { cents: 1.5 } });
  assert.deepEqual(r, { error: "invalid", field: "tip" });
});

test("tips: offered percentages only, rounded down, a custom amount up to the cap, nothing when off", () => {
  assert.deepEqual(parseTipPercents("15, 5,10, 10, 0, 101, x, 20"), [5, 10, 15]);
  const off = tipSettings({});
  assert.equal(off.enabled, false);
  assert.equal(priceTip(off, 10_000, null).ok, true);
  assert.equal(priceTip(off, 10_000, { percent: 10 }).ok, false);
  const t = tipSettings({ tips_enabled: 1, tip_percents: "5,10,15", tip_custom: 1, tip_max_percent: 20 });
  assert.deepEqual(t, { enabled: true, percents: [5, 10, 15], custom: true, maxPercent: 20 });
  assert.deepEqual(priceTip(t, 3333, { percent: 10 }), { ok: true, cents: 333 });
  assert.equal(priceTip(t, 3333, { percent: 12 }).ok, false);
  assert.deepEqual(priceTip(t, 10_000, { cents: 2000 }), { ok: true, cents: 2000 });
  assert.equal(priceTip(t, 10_000, { cents: 2001 }).ok, false);
  assert.equal(priceTip(t, 10_000, { cents: -1 }).ok, false);
  assert.equal(tipCap(-5, 20), 0);
  // Percentages above the cap are never offered; no custom amount means only the percentages.
  assert.deepEqual(tipSettings({ tips_enabled: 1, tip_percents: "5,30", tip_custom: 0, tip_max_percent: 20 }).percents, [5]);
  assert.equal(priceTip(tipSettings({ tips_enabled: 1, tip_percents: "5", tip_custom: 0, tip_max_percent: 20 }), 10_000, { cents: 100 }).ok, false);
  // Turned on with nothing to offer reads as off.
  assert.equal(tipSettings({ tips_enabled: 1, tip_percents: "", tip_custom: 0 }).enabled, false);
});

test("before an invoice: stored amounts that no longer add up are caught", () => {
  const order = { subtotal_cents: 2400, discount_cents: 0, total_cents: 2640, tip_cents: 240, tip_max_pct: 25 };
  const lines = [
    { slug: "tip-jar", quantity: 2, unit_price_cents: 700, line_cents: 1400, chosen_amount: 700, chosen_unit: "fiat", chosen_min: 500, chosen_max: 10_000 },
    { slug: "silver-bar-1oz", quantity: 1, unit_price_cents: 1000, line_cents: 1000 },
  ];
  assert.equal(hasChosenAmounts(order, lines), true);
  assert.equal(checkOrderAmounts(order, lines), null);
  const bad = (o: object, l: object[] = lines) => checkOrderAmounts({ ...order, ...o }, l as typeof lines);
  const line0 = (x: object) => [{ ...lines[0], ...x }, lines[1]];
  assert.match(String(bad({}, line0({ chosen_amount: 400, unit_price_cents: 400, line_cents: 800 }))), /outside its bounds/);
  assert.match(String(bad({}, line0({ unit_price_cents: 600, line_cents: 1200 }))), /not the chosen amount/);
  assert.match(String(bad({}, line0({ line_cents: 1300 }))), /line total/);
  assert.match(String(bad({}, line0({ chosen_max: PWYW_HARD_MAX.fiat + 1 }))), /bad bounds/);
  assert.match(String(bad({}, line0({ chosen_unit: "eur" }))), /unknown unit/);
  assert.match(String(bad({ tip_cents: 700, total_cents: 3100 })), /above its cap/);
  assert.match(String(bad({ tip_max_pct: null })), /without a cap/);
  assert.match(String(bad({ total_cents: 2641 })), /total/);
  assert.match(String(bad({ subtotal_cents: 2500 })), /subtotal/);
  // A BTC line is not compared to cents (it was converted at the rate), but its bounds still hold.
  const btc = [{ slug: "zine", quantity: 1, unit_price_cents: 900, line_cents: 900, chosen_amount: 1000, chosen_unit: "btc", chosen_min: 1000, chosen_max: 100_000 }];
  assert.equal(checkOrderAmounts({ subtotal_cents: 900, discount_cents: 0, total_cents: 900, tip_cents: 0, tip_max_pct: null }, btc), null);
  // A fixed-price order with no tip is not held to these rules at all.
  assert.equal(hasChosenAmounts({ subtotal_cents: 1000, discount_cents: 0, total_cents: 1000, tip_cents: 0, tip_max_pct: null }, [lines[1]]), false);
});

test("BTC-priced: the chosen sats convert at the product's rate and must be worth at least one minor unit", async () => {
  const p = rowToProduct({ slug: "zine", name: "Zine", price_cents: 10_000, price_unit: "btc", pwyw: 1, pwyw_suggested: 50_000, pwyw_max: null, description: "", status: "active", sort_key: 0, mintage: null, weight_g: null, specs: "[]", images: "[]", created_at: 0, updated_at: 0 });
  await withBtcPrices([p], 90_000);
  const r = chosenPrice(p, "zine", 50_000);
  assert.deepEqual(r, { ok: true, unitCents: 4500, chosen: { amount: 50_000, unit: "btc", min: 10_000, max: PWYW_HARD_MAX.btc } });
  assert.equal(chosenPrice(p, "zine", 9_999).ok, false);
  // 1 sat is below the minimum here, and a product with a 1-sat minimum still can't sell for 0 cents.
  const tiny = rowToProduct({ slug: "dust", name: "Dust", price_cents: 1, price_unit: "btc", pwyw: 1, description: "", status: "active", sort_key: 0, mintage: null, weight_g: null, specs: "[]", images: "[]", created_at: 0, updated_at: 0 });
  await withBtcPrices([tiny], 90_000);
  assert.match(String((chosenPrice(tiny, "dust", 1) as { error: string }).error), /too small/);
  // No rate: can't be bought at all.
  const norate = rowToProduct({ slug: "zine", name: "Zine", price_cents: 10_000, price_unit: "btc", pwyw: 1, description: "", status: "active", sort_key: 0, mintage: null, weight_g: null, specs: "[]", images: "[]", created_at: 0, updated_at: 0 });
  await withBtcPrices([norate], null);
  assert.equal(chosenPrice(norate, "zine", 50_000).ok, false);
  // A fixed-price product never takes an amount.
  const fixed = rowToProduct({ slug: "bar", name: "Bar", price_cents: 1000, description: "", status: "active", sort_key: 0, mintage: null, weight_g: null, specs: "[]", images: "[]", created_at: 0, updated_at: 0 });
  assert.match(String((chosenPrice(fixed, "bar", 1000) as { error: string }).error), /fixed price/);
});

// ── Against D1 ─────────────────────────────────────────────────────────

let mf: Miniflare;
let db: D1;
const buyer = { buyerName: "Ada Lovelace", buyerEmail: "ada@example.com", buyerCountry: "Portugal" };

async function product(slug: string, cols: { price: number; unit?: "fiat" | "btc"; pwyw?: 0 | 1; suggested?: number | null; max?: number | null; stock?: number }) {
  const t = Date.now();
  await db.batch([
    db.prepare(`INSERT INTO products (slug, name, price_cents, description, status, sort_key, specs, images, created_at, updated_at, price_unit, pwyw, pwyw_suggested, pwyw_max)
                VALUES (?1, ?1, ?2, '', 'active', 0, '[]', '[]', ?3, ?3, ?4, ?5, ?6, ?7)`)
      .bind(slug, cols.price, t, cols.unit ?? "fiat", cols.pwyw ?? 1, cols.suggested ?? null, cols.max ?? null),
    db.prepare("INSERT INTO stock (slug, qty) VALUES (?1, ?2)").bind(slug, cols.stock ?? 50),
  ]);
}
const line = (id: string) => db.prepare("SELECT * FROM order_lines WHERE order_id = ?1").bind(id).first<Record<string, number | string | null>>();
const orderRow = (id: string) => db.prepare("SELECT * FROM orders WHERE id = ?1").bind(id).first<Record<string, number | string | null>>();
const qty = async (slug: string) => (await db.prepare("SELECT qty FROM stock WHERE slug = ?1").bind(slug).first<{ qty: number }>())!.qty;

async function refused(p: Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(p, (e: unknown) => e instanceof StockError && e.code === code);
}

before(async () => {
  mf = newMiniflare({ modules: true, script: `export default { async fetch() { return new Response("ok"); } }`, d1Databases: { DB: "pwyw-unit" }, d1Persist: false });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  await product("tip-jar", { price: 500, suggested: 1500, max: 10_000 });
  await product("fixed-bar", { price: 1000, pwyw: 0 });
});

after(async () => { await mf.dispose(); });

test("reserving: at the minimum and above it the line is priced at the buyer's amount and recorded", async () => {
  const atMin = createOrderId();
  const r = await reserveOrder(db, { id: atMin, ...buyer, lines: [{ slug: "tip-jar", quantity: 2, amount: 500 }] });
  assert.equal(r.totalCents, 1000);
  assert.deepEqual(await line(atMin), { ...(await line(atMin)), unit_price_cents: 500, line_cents: 1000, chosen_amount: 500, chosen_unit: "fiat", chosen_min: 500, chosen_max: 10_000 });
  const above = createOrderId();
  await reserveOrder(db, { id: above, ...buyer, lines: [{ slug: "tip-jar", quantity: 1, amount: 4321 }] });
  assert.equal((await orderRow(above))!.total_cents, 4321);
  assert.equal((await line(above))!.chosen_amount, 4321);
});

test("reserving: below the minimum, above the maximum, a fraction, or an amount on a fixed price is refused and holds nothing", async () => {
  const before = await qty("tip-jar");
  for (const amount of [499, 10_001, 12.5, NaN, -500]) {
    await refused(reserveOrder(db, { id: createOrderId(), ...buyer, lines: [{ slug: "tip-jar", quantity: 1, amount }] }), "amount");
  }
  await refused(reserveOrder(db, { id: createOrderId(), ...buyer, lines: [{ slug: "fixed-bar", quantity: 1, amount: 1 }] }), "amount");
  assert.equal(await qty("tip-jar"), before);
  // Staff orders send no amount: the line is priced at the minimum, not recorded as chosen.
  const staff = createOrderId();
  await reserveOrder(db, { id: staff, ...buyer, lines: [{ slug: "tip-jar", quantity: 1 }] });
  assert.equal((await line(staff))!.unit_price_cents, 500);
  assert.equal((await line(staff))!.chosen_amount, null);
});

test("race: terms changed between the price check and the insert roll the whole order back", async () => {
  await product("race-jar", { price: 500, stock: 10 });
  // The product is read, then staff raise the minimum, then the reservation batch runs.
  const racing = new Proxy(db, {
    get(inner, prop, receiver) {
      if (prop === "batch") {
        return async (stmts: unknown[]) => {
          await inner.prepare("UPDATE products SET price_cents = 900 WHERE slug = 'race-jar'").run();
          return inner.batch(stmts as Parameters<D1["batch"]>[0]);
        };
      }
      const v = Reflect.get(inner, prop, receiver);
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(inner) : v;
    },
  }) as D1;
  const id = createOrderId();
  await refused(reserveOrder(racing, { id, ...buyer, lines: [{ slug: "race-jar", quantity: 1, amount: 600 }] }), "price_changed");
  assert.equal(await orderRow(id), null);
  assert.equal(await qty("race-jar"), 10);
  // Turning pay what you want off meanwhile is caught the same way.
  await db.prepare("UPDATE products SET price_cents = 500 WHERE slug = 'race-jar'").run();
  const off = new Proxy(db, {
    get(inner, prop, receiver) {
      if (prop === "batch") return async (stmts: unknown[]) => { await inner.prepare("UPDATE products SET pwyw = 0 WHERE slug = 'race-jar'").run(); return inner.batch(stmts as Parameters<D1["batch"]>[0]); };
      const v = Reflect.get(inner, prop, receiver);
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(inner) : v;
    },
  }) as D1;
  await refused(reserveOrder(off, { id: createOrderId(), ...buyer, lines: [{ slug: "race-jar", quantity: 1, amount: 600 }] }), "price_changed");
  assert.equal(await qty("race-jar"), 10);
});

test("concurrent checkouts at different amounts each keep their own price and stock holds", async () => {
  await product("drop-jar", { price: 100, stock: 3 });
  const amounts = [100, 250, 999, 5000, 101, 777];
  const results = await Promise.allSettled(amounts.map((amount) => reserveOrder(db, { id: createOrderId(), ...buyer, buyerEmail: `b${amount}@example.com`, lines: [{ slug: "drop-jar", quantity: 1, amount }] })));
  const won = results.filter((r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof reserveOrder>>> => r.status === "fulfilled");
  assert.equal(won.length, 3);
  assert.equal(await qty("drop-jar"), 0);
  for (const w of won) {
    const l = await line(w.value.id);
    assert.equal(l!.unit_price_cents, l!.chosen_amount);
    assert.ok(amounts.includes(Number(l!.chosen_amount)));
  }
});

test("tip: added to the total, checked against its cap, kept within the cap when staff edit the order", async () => {
  const id = createOrderId();
  const r = await reserveOrder(db, { id, ...buyer, lines: [{ slug: "tip-jar", quantity: 2, amount: 1000 }], tip: { cents: 500, maxPct: 25 } });
  assert.equal(r.totalCents, 2500);
  const o = await orderRow(id);
  assert.deepEqual([o!.subtotal_cents, o!.total_cents, o!.tip_cents, o!.tip_max_pct], [2000, 2500, 500, 25]);
  await refused(reserveOrder(db, { id: createOrderId(), ...buyer, lines: [{ slug: "tip-jar", quantity: 1, amount: 1000 }], tip: { cents: 251, maxPct: 25 } }), "amount");
  await refused(reserveOrder(db, { id: createOrderId(), ...buyer, lines: [{ slug: "tip-jar", quantity: 1, amount: 1000 }], tip: { cents: -1, maxPct: 25 } }), "amount");
  // Staff cut the order to one item: the buyer's price stays, the tip is capped at 25% of 1000.
  const edited = await editReservedOrder(db, id, [{ slug: "tip-jar", quantity: 1 }]);
  assert.equal(edited.totalCents, 1250);
  const after = await orderRow(id);
  assert.deepEqual([after!.subtotal_cents, after!.tip_cents, after!.total_cents], [1000, 250, 1250]);
  const l = await line(id);
  assert.deepEqual([l!.unit_price_cents, l!.chosen_amount, l!.chosen_min], [1000, 1000, 500]);
  const lines = (await db.prepare("SELECT * FROM order_lines WHERE order_id = ?1").bind(id).all()).results as never[];
  assert.equal(checkOrderAmounts(after as never, lines), null);
});

test("BTC-priced pay what you want: sats are recorded, the line is priced at the shop rate", async () => {
  await product("btc-zine", { price: 10_000, unit: "btc", suggested: 50_000 });
  // The shop rate comes from the Cache API (lib/btcRate.ts); give it one.
  const g = globalThis as { caches?: unknown };
  const prev = g.caches;
  const cached = () => new Response(JSON.stringify({ perBtc: 90_000, fetchedAt: new Date().toISOString(), cachedAt: Date.now() }));
  g.caches = { default: { match: async () => cached(), put: async () => undefined } };
  try {
    const p = await getProduct(db, "btc-zine");
    assert.deepEqual(p!.pwyw, { unit: "btc", min: 10_000, suggested: 50_000, max: PWYW_HARD_MAX.btc });
    const id = createOrderId();
    await reserveOrder(db, { id, ...buyer, lines: [{ slug: "btc-zine", quantity: 2, amount: 50_000 }] });
    const l = await line(id);
    assert.deepEqual([l!.chosen_amount, l!.chosen_unit, l!.unit_price_cents, l!.line_cents], [50_000, "btc", 4500, 9000]);
    await refused(reserveOrder(db, { id: createOrderId(), ...buyer, lines: [{ slug: "btc-zine", quantity: 1, amount: 9_999 }] }), "amount");
    // A different unit in the guard (switched to the store currency meanwhile) rolls back too.
    const switched = new Proxy(db, {
      get(inner, prop, receiver) {
        if (prop === "batch") return async (stmts: unknown[]) => { await inner.prepare("UPDATE products SET price_unit = 'fiat' WHERE slug = 'btc-zine'").run(); return inner.batch(stmts as Parameters<D1["batch"]>[0]); };
        const v = Reflect.get(inner, prop, receiver);
        return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(inner) : v;
      },
    }) as D1;
    await refused(reserveOrder(switched, { id: createOrderId(), ...buyer, lines: [{ slug: "btc-zine", quantity: 1, amount: 50_000 }] }), "price_changed");
  } finally {
    g.caches = prev;
  }
});

test("refunds: two at once can never add up to more than the order was invoiced", async () => {
  const id = createOrderId();
  await reserveOrder(db, { id, ...buyer, lines: [{ slug: "tip-jar", quantity: 1, amount: 6000 }], tip: { cents: 1000, maxPct: 25 } });
  await db.prepare("UPDATE orders SET status = 'paid' WHERE id = ?1").bind(id).run();
  const o = { id, status: "paid", btcpay_invoice_id: "INV-PWYW", total_cents: 7000, shipping_cents: 0, invoice_total_cents: 7000, buyer_email: "ada@example.com" } as unknown as OrderView;
  const env = { DB: db, BTCPAY_URL: "https://pay.example.com", BTCPAY_STORE_ID: "store1", BTCPAY_API_KEY: "k".repeat(40), BTCPAY_PAYMENT_METHODS: "BTC-CHAIN" } as unknown as Env;
  let pulls = 0;
  const fetchImpl = (async () => {
    pulls++;
    await new Promise((r) => setTimeout(r, 20));
    return new Response(JSON.stringify({ id: `PP${pulls}`, viewLink: `https://pay.example.com/pull-payments/PP${pulls}` }), { status: 200 });
  }) as typeof fetch;
  const opts = { cents: 4000, note: "", by: "Staff", emailBuyer: false, fetchImpl };
  const both = await Promise.all([issueRefund(env, DEFAULT_SETTINGS, o, opts), issueRefund(env, DEFAULT_SETTINGS, o, opts), issueRefund(env, DEFAULT_SETTINGS, o, opts)]);
  assert.equal(both.filter((r) => r.ok).length, 1);
  assert.equal(pulls, 1, "BTCPay is asked only for the refund that fits");
  const sum = (await db.prepare("SELECT COALESCE(SUM(amount_cents), 0) AS n FROM order_refunds WHERE order_id = ?1").bind(id).first<{ n: number }>())!.n;
  assert.equal(sum, 4000);
  // The rest, and not a cent more.
  assert.equal((await issueRefund(env, DEFAULT_SETTINGS, o, { ...opts, cents: 3001 })).ok, false);
  assert.equal((await issueRefund(env, DEFAULT_SETTINGS, o, { ...opts, cents: 3000 })).ok, true);
  // A refusal (4xx) leaves no claim behind; an ambiguous failure (5xx, dropped connection) keeps it counted.
  const id2 = createOrderId();
  await reserveOrder(db, { id: id2, ...buyer, lines: [{ slug: "tip-jar", quantity: 1, amount: 1000 }] });
  const o2 = { ...o, id: id2, total_cents: 1000, invoice_total_cents: 1000 } as OrderView;
  const claims = async () => (await db.prepare("SELECT COUNT(*) AS n FROM order_refunds WHERE order_id = ?1").bind(id2).first<{ n: number }>())!.n;
  const refused = (async () => new Response("nope", { status: 422 })) as typeof fetch;
  assert.equal((await issueRefund(env, DEFAULT_SETTINGS, o2, { ...opts, cents: 1000, fetchImpl: refused })).ok, false);
  assert.equal(await claims(), 0, "a 4xx refusal drops the claim");
  const dropped = (async () => { throw new TypeError("network connection lost"); }) as typeof fetch;
  const lost = await issueRefund(env, DEFAULT_SETTINGS, o2, { ...opts, cents: 600, fetchImpl: dropped });
  assert.equal(lost.ok, false);
  assert.match(!lost.ok ? lost.error : "", /stays counted/);
  assert.equal(await claims(), 1, "a lost answer keeps the claim");
  const serverError = (async () => new Response("bad gateway", { status: 502 })) as typeof fetch;
  assert.equal((await issueRefund(env, DEFAULT_SETTINGS, o2, { ...opts, cents: 400, fetchImpl: serverError })).ok, false);
  assert.equal(await claims(), 2, "a 5xx keeps the claim too");
  assert.equal((await issueRefund(env, DEFAULT_SETTINGS, o2, { ...opts, cents: 1, fetchImpl })).ok, false, "nothing is left to refund until the owner checks");
});

test("refunds: an interrupted claim keeps counting until the owner releases it, and only it can be released", async () => {
  const id = createOrderId();
  await reserveOrder(db, { id, ...buyer, lines: [{ slug: "tip-jar", quantity: 1, amount: 2000 }] });
  const now = Date.now();
  const ins = (ppId: string, at: number) => db.prepare(
    "INSERT INTO order_refunds (order_id, amount_cents, currency, pull_payment_id, view_link, note, created_by, created_at) VALUES (?1, 500, 'EUR', ?2, '', '', 'Staff', ?3) RETURNING id",
  ).bind(id, ppId, at).first<{ id: number }>();
  const old = (await ins("", now - INTERRUPTED_REFUND_MS - 1))!.id;
  const fresh = (await ins("", now - 1000))!.id;
  const done = (await ins("PP-DONE", now - INTERRUPTED_REFUND_MS - 1))!.id;
  const rows = await listRefunds(db, id);
  assert.deepEqual(rows.map((r) => isInterruptedRefund(r, now)), [true, false, false], "only the old claim with no pull payment is interrupted");
  assert.equal(await releaseInterruptedRefund(db, id, fresh, now), false, "a claim still waiting for BTCPay is kept");
  assert.equal(await releaseInterruptedRefund(db, id, done, now), false, "a recorded refund is never released");
  assert.equal(await releaseInterruptedRefund(db, "EXM-20260101-00000000", old, now), false, "the order must match");
  assert.equal(await releaseInterruptedRefund(db, id, old, now), true);
  assert.equal(await releaseInterruptedRefund(db, id, old, now), false, "released once");
  assert.deepEqual((await listRefunds(db, id)).map((r) => r.id), [fresh, done]);
});
