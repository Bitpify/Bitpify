// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** Markets in the database (lib/markets.ts, lib/fx.ts): rates, who gets which, and that orders and renewals agree. */
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { getProducts, loadProducts, seedCatalog } from "../src/core/catalog.ts";
import { moneyOfOrder, shownOf, withMarket } from "../src/core/market.ts";
import { placeOrder } from "../src/core/placeOrder.ts";
import { b64url } from "../src/core/seal.ts";
import { ensureStockRows } from "../src/core/stock.ts";
import { pricedFor, saveCheckout } from "../src/lib/checkouts.ts";
import { FX_MAX_AGE_DAYS, fxQuery, fxRate, parseRates, refreshFx } from "../src/lib/fx.ts";
import { invoiceEmail } from "../src/lib/mail.ts";
import { choose, deleteMarket, getMarket, inCountry, inOrderMarket, liveMarkets, listMarkets, marketAlternates, marketFor, saveMarket, savePrices, siteAt, viewOf, type Market } from "../src/lib/markets.ts";
import { getLines, getOrder } from "../src/lib/orders.ts";
import { eidx, initPii, sealCustomer } from "../src/lib/pii.ts";
import { DEFAULT_SETTINGS } from "../src/lib/settings.ts";
import { runSubscriptions } from "../src/lib/subscriptions.ts";
import { applyMigrations } from "./sql.ts";

const BAR = "silver-bar-1oz";
const PAIR = (await webcrypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as { publicKey: webcrypto.CryptoKey; privateKey: webcrypto.CryptoKey };
const JWK = await webcrypto.subtle.exportKey("jwk", PAIR.privateKey);
const SEAL = {
  PII_SEAL_PUBLIC_KEY: b64url(new Uint8Array(await webcrypto.subtle.exportKey("raw", PAIR.publicKey))), PII_INDEX_KEY: "test-index-key-0123456789abcdefghijklmnop",
  PII_SEAL_PRIVATE_KEY: JSON.stringify({ kty: "OKP", crv: "X25519", x: JWK.x, d: JWK.d }),
};
const DAY = 86400_000, NOW = Date.now(), iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const XML = (usd: string, day = iso(NOW - DAY)) => `<gesmes:Envelope><Cube><Cube time='${day}'><Cube currency='USD' rate='${usd}'/><Cube currency='JPY' rate='173.21'/></Cube></Cube></gesmes:Envelope>`;
const serve = (body: string, status = 200) => (async () => new Response(body, { status })) as unknown as typeof fetch;
const US: Omit<Market, "id"> = { name: "US", countries: ["US"], currency: "USD", ownRate: null, percent: 0, rounding: "", active: true, domain: null, lang: "" };

let mf: Miniflare, db: any, normal = 0;
const env = () => ({ DB: db, ...SEAL, PUBLIC_URL: "https://shop.example.com", ORDER_LINK_SECRET: "test_order_link_secret_0123456789abcdef" }) as never;
before(async () => {
  mf = newMiniflare({ modules: true, script: `export default { async fetch() { return new Response("ok"); } }`, d1Databases: { DB: "markets" }, d1Persist: false });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  await seedCatalog(db);
  await ensureStockRows(db);
  await initPii(SEAL as never);
  normal = (await getProducts(db, [BAR])).get(BAR)!.priceCents;
  await db.prepare("INSERT INTO cms_customers(id, email, password_hash, email_verified_at, created_at, updated_at, pii) VALUES ('ann', ?1, 'x', 1, 0, 0, ?2)")
    .bind(await eidx("ann@example.com"), await sealCustomer("ann", { email: "ann@example.com", first_name: "Ann", last_name: "", phone: "" })).run();
});
after(() => mf.dispose());
beforeEach(async () => {
  for (const t of ["market_items", "markets", "fx_rates"]) await db.prepare(`DELETE FROM ${t}`).run();
  await db.prepare("UPDATE stock SET qty = 1000").run();
  await refreshFx(db, NOW, serve(XML("1.0695")));
});

test("the bank's file: read as published, and nothing else is taken for it", () => {
  const r = parseRates(XML("1.0695", "2026-12-24"))!;
  assert.deepEqual([r.day, r.perEur.USD, r.perEur.EUR], ["2026-12-24", 1.0695, 1]);
  assert.equal(parseRates("<html>Service unavailable</html>"), null);
  assert.equal(parseRates("<Cube time='2026-12-24'></Cube>"), null);
  assert.equal(parseRates("<Cube time='2026-12-24'><Cube currency='USD' rate='0'/></Cube>"), null);
});

test("rates: asked again after a few hours, an answer that fails or is older changes nothing", async () => {
  const usd = async () => (await db.prepare("SELECT per_eur AS r FROM fx_rates WHERE currency = 'USD'").first()).r;
  await refreshFx(db, NOW + 60_000, serve(XML("9")));
  assert.equal(await usd(), 1.0695, "asked a minute ago");
  const later = NOW + 4 * 3600_000;
  assert.equal(await refreshFx(db, later, serve("down", 503)), false);
  assert.equal(await refreshFx(db, later, (async () => { throw new Error("offline"); }) as never), false);
  await refreshFx(db, later, serve(XML("8", "2020-01-01")));
  assert.equal(await usd(), 1.0695, "an older file");
  await refreshFx(db, later + 4 * 3600_000, serve(XML("1.1")));
  assert.equal(await usd(), 1.1);
  assert.equal(await refreshFx(db, later + 8 * 3600_000, serve(XML("1.2", iso(NOW + 30 * DAY)))), false, "a day that has not come yet");
  assert.equal(await refreshFx(db, later + 8 * 3600_000, serve(XML("1.2") + " ".repeat(100_000))), false, "a file far too large");
  await refreshFx(db, later + 8 * 3600_000, serve(XML("110", iso(NOW))));
  assert.equal(await usd(), 1.1, "a hundred times the last one is a mistake");
  await refreshFx(db, NOW + 20 * DAY, serve(XML("110", iso(NOW + 20 * DAY))));
  assert.equal(await usd(), 110, "unless the last one is long gone");
});

test("a rate that is too old, or is not there, is no rate", async () => {
  const rows = (await fxQuery(db).all()).results as never;
  assert.equal(fxRate(rows, "USD", NOW)!.rate, 1.0695);
  assert.equal(fxRate(rows, "EUR", NOW)!.rate, 1);
  assert.equal(fxRate(rows, "UAH", NOW), null);
  assert.equal(fxRate(rows, "USD", NOW + (FX_MAX_AGE_DAYS + 1) * DAY), null);
  await saveMarket(db, null, { ...US, percent: 10, rounding: "99" });
  const old = await viewOf(db, choose(await liveMarkets(db), "US", NOW + 30 * DAY));
  assert.deepEqual([old!.currency, old!.rate, old!.rounding, old!.percent], ["EUR", 1, "", 10], "the store currency, with the market's price change");
});

test("a country gets its own market, else the one for everywhere else, else the shop's prices", async () => {
  await saveMarket(db, null, US);
  let live = await liveMarkets(db);
  assert.equal(marketFor(live.all, "US")!.name, "US");
  for (const x of ["DE", "*", "", null]) assert.equal(marketFor(live.all, x), null);
  await saveMarket(db, null, { ...US, name: "Rest", countries: ["*"], currency: "JPY" });
  await saveMarket(db, null, { ...US, name: "Off", countries: ["FR"], active: false });
  live = await liveMarkets(db);
  for (const x of ["DE", "FR", "*", null]) assert.equal(marketFor(live.all, x)!.name, "Rest");
});

test("the shop asks for markets only while one is active", async () => {
  const on = async () => (await db.prepare("SELECT value FROM cms_settings WHERE key = 'markets_on'").first())?.value;
  const id = (await saveMarket(db, null, { ...US, active: false }))!;
  assert.equal(await on(), "0");
  await saveMarket(db, id, US);
  assert.equal(await on(), "1");
  await savePrices(db, (await getMarket(db, id))!, new Map([[BAR, 4900], ["no-such-product", 100]]));
  assert.deepEqual((await listMarkets(db)).map((m) => m.own), [1]);
  await deleteMarket(db, id);
  assert.equal(await on(), "0");
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM market_items").first()).n, 0);
});

test("a price typed in another currency stops counting when the market changes it, and counts again if it goes back", async () => {
  const id = (await saveMarket(db, null, US))!, price = async () => withMarket(await viewOf(db, choose(await liveMarkets(db), "US")), async () => (await getProducts(db, [BAR])).get(BAR)!.priceCents);
  await savePrices(db, (await getMarket(db, id))!, new Map([[BAR, 5000]]));
  assert.equal(await price(), Math.round(5000 / 1.0695));
  await saveMarket(db, id, { ...US, currency: "EUR" });
  assert.equal(await price(), normal);
  await saveMarket(db, id, US);
  assert.equal(await price(), Math.round(5000 / 1.0695));
});

let n = 0;
async function buy(over: Record<string, unknown> = {}, country = "United States") {
  const res = await placeOrder({
    request: new Request("http://shop.test/api/orders", {
      method: "POST", headers: { Origin: "http://shop.test", "Content-Type": "application/json" },
      body: JSON.stringify({
        lines: [{ slug: BAR, qty: 3 }], acks: { payInvoicedAmount: true, readPayPage: true }, turnstileToken: "", website: "",
        buyer: { name: "Ann", email: `ann${++n}@example.com`, country, address: "1 Example Street", city: "Springfield", postalCode: "10001", phone: "+15550100" }, ...over,
      }),
    }),
    env: env(), skipTurnstile: true, fetchImpl: (async () => new Response("missing", { status: 404 })) as typeof fetch, autoInvoice: false, ipLimitPerHour: 1000,
    customer: { id: "ann", verified: true }, markets: await liveMarkets(db),
  });
  const body = (await res.json()) as any;
  return { status: res.status, body, order: body.orderId ? (await getOrder(db, body.orderId))! : null };
}

test("an order is priced by its delivery country, whatever the page showed, and keeps what the buyer saw", async () => {
  const id = (await saveMarket(db, null, US))!, market = { id, rate: 1.0695, currency: "USD" };
  await savePrices(db, (await getMarket(db, id))!, new Map([[BAR, 5009]]));
  for (const over of [{}, { market: null }, { market: { ...market, rate: 1.07 } }, { market: { ...market, id: id + 1 } }]) assert.equal((await buy(over)).body.error, "market_changed");
  assert.equal((await buy({ market }, "Germany")).body.error, "market_changed", "the cheaper country's prices, delivered elsewhere");
  assert.equal((await buy({ market: 7 })).status, 400);
  const { order: o, status } = await buy({ market });
  assert.equal(status, 201);
  const unit = Math.round(5009 / 1.0695), m = moneyOfOrder(o!)!;
  assert.deepEqual([o!.currency, o!.total_cents, o!.market_id, o!.buyer_currency, o!.buyer_rate], ["EUR", unit * 3, id, "USD", 1.0695]);
  assert.deepEqual([shownOf(m, unit), shownOf(m, unit * 3)], [5009, 15027]);
  assert.notEqual(Math.round(unit * 3 * 1.0695), 15027, "which the rate alone would not give");
  // The email says the same, and what is billed.
  const mail = invoiceEmail(DEFAULT_SETTINGS, { ...o!, shipping_cents: 0 }, await getLines(db, o!.id), "https://pay.example.com/i", "https://shop.example.com/o");
  assert.match(mail.html, /US\$150\.27/);
  assert.match(mail.html, new RegExp(`Billed as €${((unit * 3) / 100).toFixed(2).replace(".", "\\.")}`));
  // Changed later: an item added to it costs what that market charges, at the order's own rate.
  await db.prepare("UPDATE fx_rates SET per_eur = 2 WHERE currency = 'USD'").run();
  assert.equal((await inOrderMarket(db, o!, () => getProducts(db, [BAR]))).get(BAR)!.priceCents, unit);
  await deleteMarket(db, id);
  assert.equal((await inOrderMarket(db, o!, () => getProducts(db, [BAR]))).get(BAR)!.priceCents, Math.round(Math.round(normal * 1.0695) / 1.0695), "a market deleted since: the shop's price, at the order's rate");
});

test("an order from a country without a market is as it always was", async () => {
  await saveMarket(db, null, US);
  const { order: o } = await buy({}, "Germany");
  assert.deepEqual([o!.total_cents, o!.market_id, o!.buyer_currency, o!.buyer_shown], [normal * 3, null, null, null]);
});

test("a market in the store currency changes prices only", async () => {
  const id = (await saveMarket(db, null, { ...US, currency: "EUR", percent: 20 }))!;
  const { order: o } = await buy({ market: { id, rate: 1, currency: "EUR" } });
  assert.deepEqual([o!.total_cents, o!.market_id, o!.buyer_currency], [Math.round(normal * 1.2) * 3, id, null]);
});

test("a renewal costs what its delivery country pays that day", async () => {
  const id = (await saveMarket(db, null, US))!, m = (await getMarket(db, id))!;
  await savePrices(db, m, new Map([[BAR, 5001]]));
  const plan = (await db.prepare("INSERT INTO subscription_plans (product_slug, interval, interval_count, discount_pct, created_at) VALUES (?1, 'month', 1, 0, 0) RETURNING id").bind(BAR).first()).id;
  const { order: first, body } = await buy({ lines: [{ slug: BAR, qty: 1, plan }], market: { id, rate: 1.0695, currency: "USD" } });
  assert.ok(first, JSON.stringify(body));
  await db.prepare("UPDATE orders SET status = 'paid' WHERE id = ?1").bind(first!.id).run();
  await db.prepare("UPDATE subscriptions SET status = 'active', next_at = 1").run();
  await runSubscriptions(env(), DEFAULT_SETTINGS);
  const row = await db.prepare("SELECT last_order_id AS id, pause_reason AS why FROM subscriptions").first();
  assert.notEqual(row.id, first!.id, row.why);
  const next = (await getOrder(db, row.id))!;
  assert.deepEqual([next.total_cents, next.buyer_currency, next.market_id], [Math.round(5001 / 1.0695), "USD", id]);
});

test("a saved cart is priced for the country that was typed, and says which currency to show", async () => {
  const id = (await saveMarket(db, null, US))!;
  await savePrices(db, (await getMarket(db, id))!, new Map([[BAR, 5001]]));
  await saveCheckout(env(), { token: "t".repeat(32), email: "sam@example.com", name: "Sam", country: "United States", lines: [{ slug: BAR, quantity: 2 }], discountCode: "", customerId: null, at: NOW });
  const x = await db.prepare("SELECT * FROM checkouts").first(), r = await pricedFor(db, x, null);
  assert.equal(r.subtotalCents, Math.round(5001 / 1.0695) * 2);
  assert.equal(shownOf(r.money!, r.subtotalCents), 10002);
  const plain = await pricedFor(db, { ...x, country: "Germany" }, null);
  assert.deepEqual([plain.subtotalCents, plain.money], [normal * 2, null]);
});

test("the back office always sees the shop's own prices", async () => {
  await saveMarket(db, null, { ...US, percent: 50 });
  assert.equal((await loadProducts(db)).find((p) => p.slug === BAR)!.priceCents, normal);
  assert.equal((await inCountry(db, "United States", () => loadProducts(db))).find((p) => p.slug === BAR)!.priceCents, Math.round(Math.round(normal * 1.5 * 1.0695) / 1.0695));
});

test("a market's address: its language without a prefix, and links to each version of a page", async () => {
  const s = { ...DEFAULT_SETTINGS, default_language: "en", languages: "fr,de" };
  await saveMarket(db, null, { ...US, name: "FR", countries: ["FR", "BE"], domain: "shop.example.fr", lang: "fr" });
  await saveMarket(db, null, US);
  const live = await liveMarkets(db), own = siteAt(live, "www.example.com", s), fr = siteAt(live, "Shop.Example.fr", s);
  assert.deepEqual([own.home, own.def, own.others], [null, "en", ["fr", "de"]]);
  assert.deepEqual([fr.base, fr.home!.name, fr.def, fr.others], ["https://shop.example.fr", "FR", "fr", ["en", "de"]]);
  assert.deepEqual(marketAlternates(live, "/shop/x", s).map((a) => `${a.lang} ${a.href}`), [
    "fr-FR https://shop.example.fr/shop/x", "fr-BE https://shop.example.fr/shop/x", "en-FR https://shop.example.fr/en/shop/x", "en-BE https://shop.example.fr/en/shop/x",
    "de-FR https://shop.example.fr/de/shop/x", "de-BE https://shop.example.fr/de/shop/x",
  ]);
  assert.equal(siteAt(live, "shop.example.fr", { ...s, languages: "de" }).def, "en", "its language is off: the shop's");
  await assert.rejects(saveMarket(db, null, { ...US, name: "Two", countries: ["LU"], domain: "shop.example.fr" }), /UNIQUE/);
});
