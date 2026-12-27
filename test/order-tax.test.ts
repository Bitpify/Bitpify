// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** VAT per line, mixed rates, reverse charge, EU VAT numbers and the VIES answers (pure: no database). */
import assert from "node:assert/strict";
import { test } from "node:test";
import { EU_COUNTRIES, parseBuyerVat, parseEuVat, reverseBlocked } from "../src/core/euVat.ts";
import { priceExchange, priceMixedExchange } from "../src/core/exchange.ts";
import { apportion, netShipping, orderTax, singleRate, taxJson, type TaxLine, type TaxTerms, vatOnTop } from "../src/core/orderTax.ts";
import { orderVat, orderVatAdded, vatOf } from "../src/core/vat.ts";
import { askVies, VIES_URL } from "../src/lib/vies.ts";

const terms = (over: Partial<TaxTerms> = {}): TaxTerms => ({ mode: "inclusive", country: "DE", stdBps: 1900, rates: {}, reverse: false, ...over });
const line = (slug: string, cents: number, breakCents = 0): TaxLine => ({ slug, cents, breakCents });
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
/** Repeatable numbers: a failure can be looked at again. */
let seed = 7;
const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };

test("one rate: the same cents as before tax classes, in both modes", () => {
  for (let i = 0; i < 400; i++) {
    const cents = Array.from({ length: 1 + rnd(5) }, () => rnd(20_000));
    const discount = rnd(sum(cents) + 500), ship = rnd(3000), rate = [0, 550, 700, 1900, 2100, 2550][rnd(6)];
    const lines = cents.map((c, k) => line(`p${k}`, c));
    for (const mode of ["inclusive", "exclusive"] as const) {
      const old = mode === "exclusive" ? orderVatAdded(cents, discount, ship, rate) : orderVat(cents, discount, ship, rate);
      const now = orderTax(terms({ mode, stdBps: rate }), lines, discount, ship);
      assert.deepEqual([now.rateBps, now.vatCents, now.netCents], [old.rateBps, old.vatCents, old.netCents], JSON.stringify({ cents, discount, ship, rate, mode }));
      assert.equal(now.reliefCents, 0);
    }
  }
});

test("mixed rates: each line at its own, shipping split by what the goods cost", () => {
  const t = terms({ rates: { book: 700, mug: 1900 } });
  const r = orderTax(t, [line("book", 10_700), line("mug", 11_900)], 0, 2260);
  // Shipping 22.60 over 107.00 and 119.00: 10.70 and 11.90.
  assert.deepEqual(r.bands, [{ rate: 1900, net: 11_000, vat: 1900 + 190 }, { rate: 700, net: 11_000, vat: 700 + 70 }]);
  assert.equal(r.vatCents, 2860);
  assert.equal(r.netCents + r.vatCents, 10_700 + 11_900 + 2260);
  assert.deepEqual(r.lines.map((l) => [l.rateBps, l.vatCents]), [[700, 700], [1900, 1900]]);
  const added = orderTax({ ...t, mode: "exclusive" }, [line("book", 10_000), line("mug", 10_000)], 0, 1001);
  assert.deepEqual(added.bands, [{ rate: 1900, net: 10_501, vat: 1995 }, { rate: 700, net: 10_500, vat: 735 }]);
});

test("mixed rates with discounts: nothing is lost or invented, whatever the numbers", () => {
  const rates = [0, 550, 700, 1900];
  for (let i = 0; i < 600; i++) {
    const lines = Array.from({ length: 1 + rnd(5) }, (_, k) => { const c = rnd(3) ? rnd(9000) : rnd(30); return line(`p${k}`, c, rnd(2) ? rnd(c + 1) : 0); });
    const total = sum(lines.map((l) => l.cents));
    const discount = Math.min(total, sum(lines.map((l) => l.breakCents ?? 0)) + rnd(500));
    const ship = rnd(2500);
    const t = terms({ rates: Object.fromEntries(lines.map((l) => [l.slug, rates[rnd(4)]])), mode: rnd(2) ? "inclusive" : "exclusive" });
    const r = orderTax(t, lines, discount, ship);
    const goods = total - discount + ship;
    assert.equal(sum(r.bands.map((b) => b.net + b.vat)), goods + vatOnTop(t, r));
    assert.equal(sum(r.bands.map((b) => b.vat)), r.vatCents);
    assert.ok(r.bands.every((b) => b.net >= 0 && b.vat >= 0 && (b.rate > 0 || b.vat === 0)));
    assert.equal(sum(r.lines.map((l) => l.paidCents)), total - discount + (t.mode === "exclusive" ? sum(r.lines.map((l) => l.vatCents)) : 0));
  }
});

test("a price rule's saving stays on its own line when rates differ", () => {
  const t = terms({ rates: { book: 0, mug: 2000 } });
  // 10.00 off the zero-rated book does not lower the VAT on the mug...
  assert.equal(orderTax(t, [line("book", 6000, 1000), line("mug", 6000)], 1000, 0).vatCents, 1000);
  // ...while a code for the whole order is spread by value: 5.00 of it off the mug.
  assert.equal(orderTax(t, [line("book", 6000), line("mug", 6000)], 1000, 0).vatCents, vatOf(5500, 2000));
});

test("shipping: goods that cost nothing leave it at the highest rate, gift cards at the standard one", () => {
  const t = terms({ rates: { book: 700, mug: 1900 } });
  assert.equal(orderTax(t, [line("book", 1000), line("mug", 1000)], 2000, 1190).vatCents, 190);
  assert.equal(orderTax(t, [line("card", 0)], 0, 1190).vatCents, 190);
  assert.deepEqual(apportion(100, [1, 1, 1]), [34, 33, 33]);
  assert.deepEqual(apportion(5000, [3, 1]), [3750, 1250]);
  assert.deepEqual(apportion(10, [0, 0]), [0, 0]);
});

test("reverse charge, prices listed with VAT: the buyer pays exactly the price less the VAT in it", () => {
  for (let i = 0; i < 300; i++) {
    const lines = Array.from({ length: 1 + rnd(4) }, (_, k) => line(`p${k}`, rnd(12_000)));
    const t = terms({ rates: Object.fromEntries(lines.map((l) => [l.slug, [700, 1900][rnd(2)]])) });
    const discount = rnd(sum(lines.map((l) => l.cents)) + 1), ship = rnd(2000);
    const normal = orderTax(t, lines, discount, ship);
    const rc = { ...t, reverse: true };
    const net = netShipping(rc, lines, discount, ship);
    const r = orderTax(rc, lines, discount, net);
    assert.equal(r.vatCents, 0);
    assert.equal(r.rateBps, 0);
    assert.equal(r.netCents, normal.netCents, "what is left is the net amount of the same order with VAT");
    assert.equal(sum(lines.map((l) => l.cents)) - discount - r.reliefCents + net, normal.netCents);
    assert.deepEqual(r.bands, [{ rate: 0, net: normal.netCents, vat: 0 }]);
  }
});

test("reverse charge, prices listed without VAT: nothing is added and nothing comes off", () => {
  const t = terms({ mode: "exclusive", reverse: true });
  const r = orderTax(t, [line("a", 9999)], 0, 501);
  assert.deepEqual([r.vatCents, r.reliefCents, r.netCents, vatOnTop(t, r)], [0, 0, 10_500, 0]);
  assert.equal(netShipping(t, [line("a", 9999)], 0, 501), 501);
});

test("VAT off: no rates, no bands, no reverse charge", () => {
  const r = orderTax(terms({ mode: "off", reverse: false }), [line("a", 1000)], 0, 100);
  assert.deepEqual([r.vatCents, r.netCents, r.bands.length], [0, 1100, 0]);
});

test("the checkout's VAT line: as before for one rate, one per rate for several", () => {
  const one = orderTax(terms(), [line("a", 1190)], 0, 0);
  assert.deepEqual(taxJson({ ...one, added: false, reverse: false }), { rate: "19%", vatCents: 190, added: false });
  const two = orderTax(terms({ rates: { a: 700 } }), [line("a", 1070), line("b", 1190)], 0, 0);
  assert.deepEqual(taxJson({ ...two, added: false, reverse: false })?.bands, [{ rate: "19%", vatCents: 190 }, { rate: "7%", vatCents: 70 }]);
  assert.equal(taxJson({ rateBps: 0, vatCents: 0, added: false, reverse: false, reliefCents: 0, bands: null }), null);
});

test("exchanges with one rate: the general way gives what the old one gives, within two cents", () => {
  for (let i = 0; i < 300; i++) {
    const mode = rnd(2) ? "inclusive" as const : "exclusive" as const;
    const t = terms({ mode });
    const price = 100 + rnd(9000), next = 100 + rnd(9000);
    const paid = orderTax(t, [line("a", price)], 0, 0).lines[0].paidCents;
    const old = priceExchange({ bought: [{ slug: "a", quantity: 1, lineCents: price }], orderDiscountCents: 0, returned: [{ slug: "a", quantity: 1 }], soldTax: { mode, rateBps: 1900 }, tax: { mode, rateBps: 1900 }, replacementCents: [next], refundableCents: paid });
    const now = priceMixedExchange({ paidLines: [{ slug: "a", quantity: 1, paidCents: paid }], returned: [{ slug: "a", quantity: 1 }], terms: t, replacement: [line("b", next)], refundableCents: paid });
    const full = orderTax(t, [line("b", next)], 0, 0).lines[0].paidCents;
    assert.ok(now.dueCents <= Math.max(0, full - paid), "never more than the difference");
    assert.ok(Math.abs(old.dueCents - now.dueCents) <= 2 && Math.abs(now.refundCents - old.refundCents) <= 1, JSON.stringify({ price, next, mode, old, now }));
  }
});

test("exchanges under reverse charge are priced net on both sides", () => {
  const t = terms({ reverse: true });
  const paid = orderTax(t, [line("a", 11_900)], 0, 0).lines[0].paidCents;
  assert.equal(paid, 10_000);
  const base = { paidLines: [{ slug: "a", quantity: 1, paidCents: paid }], returned: [{ slug: "a", quantity: 1 }], terms: t, refundableCents: 10_000 };
  assert.deepEqual([0, 10_000, 0], (({ dueCents, creditCents, refundCents }) => [dueCents, creditCents, refundCents])(priceMixedExchange({ ...base, replacement: [line("b", 11_900)] })));
  assert.equal(priceMixedExchange({ ...base, replacement: [line("b", 23_800)] }).dueCents, 10_000);
  assert.equal(priceMixedExchange({ ...base, replacement: [line("b", 5950)] }).refundCents, 5000);
  assert.equal(priceMixedExchange({ ...base, replacement: [line("b", 23_800)], waive: true }).dueCents, 0);
  assert.equal(priceMixedExchange({ ...base, replacement: [line("b", 11_900)], refundableCents: 4000 }).dueCents, 6000, "money already refunded is not used twice");
});

test("singleRate looks only at lines that carry VAT", () => {
  assert.equal(singleRate(terms({ rates: { card: 700 } }), [line("card", 0), line("mug", 100)]), true);
  assert.equal(singleRate(terms({ rates: { book: 700 } }), [line("book", 1), line("mug", 100)]), false);
  assert.equal(singleRate(terms({ reverse: true }), [line("mug", 100)]), false);
});

// ── VAT numbers ─────────────────────────────────────────────────────────
test("EU VAT numbers: every member state, Greece as EL, and nothing from outside", () => {
  assert.equal(EU_COUNTRIES.length, 27);
  for (const [v, country] of [["ATU12345678", "AT"], ["BE0123456789", "BE"], ["DE123456789", "DE"], ["EL123456789", "GR"], ["ESX1234567X", "ES"], ["FRAB123456789", "FR"], ["IE1234567WI", "IE"], ["IE1A23456B", "IE"], ["NL123456789B01", "NL"], ["LT123456789012", "LT"], ["RO12", "RO"]]) {
    assert.equal(parseEuVat(v)?.country, country, v);
  }
  assert.equal(parseEuVat(" de 123.456-789 ")?.full, "DE123456789");
  for (const bad of ["", "DE", "DE12345678", "DE1234567890", "GR123456789", "XI123456789", "GB123456789", "CHE123456789", "EU123456789", "ATX12345678", "<b>DE123456789", "constructor"]) assert.equal(parseEuVat(bad), null, bad);
  assert.equal(parseBuyerVat("123456789", "Germany")?.full, "DE123456789");
  assert.equal(parseBuyerVat("123456789", "Greece")?.full, "EL123456789");
  assert.equal(parseBuyerVat("123456789", "Norway"), null);
  assert.equal(parseBuyerVat("12345678901", "France")?.full, "FR12345678901");
  assert.equal(parseBuyerVat("GB123456789", "France"), null, "a British number is not a French one without its prefix");
});

test("reverse charge needs every condition", () => {
  const shop = parseEuVat("DE123456789"), buyer = parseEuVat("EL987654321");
  const ok = { taxed: true, shop, buyer, buyerCountry: "Greece" };
  assert.equal(reverseBlocked(ok), null);
  assert.equal(reverseBlocked({ ...ok, taxed: false }), "off");
  assert.equal(reverseBlocked({ ...ok, buyer: null }), "no_number");
  assert.equal(reverseBlocked({ ...ok, shop: null }), "no_shop_number");
  assert.equal(reverseBlocked({ ...ok, buyerCountry: "Switzerland" }), "outside_eu");
  assert.equal(reverseBlocked({ ...ok, buyerCountry: "United Kingdom" }), "outside_eu");
  assert.equal(reverseBlocked({ ...ok, buyerCountry: "Atlantis" }), "outside_eu");
  assert.equal(reverseBlocked({ ...ok, buyerCountry: "Germany", buyer: parseEuVat("DE111111111") }), "same_country");
  assert.equal(reverseBlocked({ ...ok, buyerCountry: "France" }), "other_country");
  assert.equal(reverseBlocked({ ...ok, pickup: true }), "pickup");
});

// ── VIES ────────────────────────────────────────────────────────────────
const shop = parseEuVat("DE123456789")!, buyer = parseEuVat("EL987654321")!;
const answer = { countryCode: "EL", vatNumber: "987654321", requestDate: "2026-12-20T10:00:00.000Z", valid: true, requestIdentifier: "WAPIAAAAY0000001" };
const reply = (body: unknown, status = 200): typeof fetch => async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });

test("VIES is asked over its REST API, with the shop's own number, and nothing else is sent", async () => {
  let seen: { url: string; init: RequestInit } | null = null;
  const r = await askVies(buyer, shop, async (url, init) => { seen = { url: String(url), init: init! }; return Response.json(answer); });
  assert.deepEqual(r, { status: "valid", date: answer.requestDate, id: answer.requestIdentifier });
  assert.equal(seen!.url, VIES_URL);
  assert.equal(new URL(VIES_URL).host, "ec.europa.eu");
  assert.deepEqual(JSON.parse(String(seen!.init.body)), { countryCode: "EL", vatNumber: "987654321", requesterMemberStateCode: "DE", requesterNumber: "123456789" });
  assert.equal(seen!.init.redirect, "manual");
  assert.ok(seen!.init.signal);
});

test("only a clear yes is valid; everything unclear is unavailable", async () => {
  const ask = async (f: typeof fetch) => (await askVies(buyer, shop, f)).status;
  assert.equal(await ask(reply({ ...answer, valid: false })), "invalid");
  assert.equal(await ask(reply({ actionSucceed: false, errorWrappers: [{ error: "INVALID_INPUT" }] })), "invalid");
  assert.equal(await ask(reply({ ...answer, requestIdentifier: undefined })), "valid", "no consultation number is not a no");
  for (const [name, f] of Object.entries({
    down: reply({ actionSucceed: false, errorWrappers: [{ error: "MS_UNAVAILABLE" }] }),
    busy: reply({ actionSucceed: false, errorWrappers: [{ error: "GLOBAL_MAX_CONCURRENT_REQ" }] }),
    "error beside a yes": reply({ ...answer, actionSucceed: false }),
    "server error": reply(answer, 500),
    redirect: reply(answer, 302),
    "not JSON": reply("<html>maintenance</html>"),
    "null": reply("null"),
    "a word for yes": reply({ ...answer, valid: "true" }),
    "another number": reply({ ...answer, vatNumber: "111111111" }),
    "another country": reply({ ...answer, countryCode: "DE" }),
    huge: reply({ ...answer, name: "x".repeat(30_000) }),
    network: (async () => { throw new TypeError("network"); }) as typeof fetch,
  })) assert.equal(await ask(f), "unavailable", name);
});
