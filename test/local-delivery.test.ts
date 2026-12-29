// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** Local delivery (core/localDelivery.ts, lib/localDelivery.ts, migrations/0094): who may have it, when, and never more orders than a time holds. */
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { after, before, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { seedCatalog } from "../src/core/catalog.ts";
import { inArea, openTimes, parseCodes, parseTime, parseWindows, timeText, windowText, type LocalRule } from "../src/core/localDelivery.ts";
import { placeOrder } from "../src/core/placeOrder.ts";
import { b64url } from "../src/core/seal.ts";
import { loadZones, LOCAL_ASK, LOCAL_FAR, quoteShipping } from "../src/core/shipping.ts";
import { ensureStockRows } from "../src/core/stock.ts";
import { takenTimes, withLocalRates } from "../src/lib/localDelivery.ts";
import { fulfillmentBadge, getOrder } from "../src/lib/orders.ts";
import { orderReceivedEmail } from "../src/lib/mail.ts";
import { initPii } from "../src/lib/pii.ts";
import { DEFAULT_SETTINGS } from "../src/lib/settings.ts";
import { applyMigrations } from "./sql.ts";

const codes = (t: string) => { const r = parseCodes(t); assert.ok(r.ok, !r.ok ? r.error : ""); return r.codes; };
const windows = (t: string) => { const r = parseWindows(t); assert.ok(r.ok, !r.ok ? r.error : ""); return r.windows; };

test("postal codes: one, all that begin with it, or a range; spaces and dashes don't matter", () => {
  const c = codes("10115\n12*, SW1A 1AA; 20000 to 20005\n00-950, 10115");
  assert.deepEqual(c, ["10115", "12*", "SW1A1AA", "20000 to 20005", "00950"]);
  for (const yes of ["10115", "12043", " sw1a1aa ", "20003", "00-950", "00950"]) assert.ok(inArea(c, yes), yes);
  for (const no of ["10116", "11200", "SW1A 1AB", "20006", "2000", "200031", ""]) assert.ok(!inArea(c, no), no);
  for (const bad of ["*", "10 € 5", "20005 to 20000", "1 to 200", "ab*c", "10115-10119", "10115 - 10119"]) assert.ok(!parseCodes(bad).ok, bad);
});

test("delivery times: read, written back, or the wrong line is named", () => {
  const w = windows("Mon-Fri 17:00-20:00\nSat, Sun 10-14 max 5\ndaily 8:30 to 9:00");
  assert.deepEqual(w, [{ days: [1, 2, 3, 4, 5], from: "17:00", to: "20:00", max: null }, { days: [6, 7], from: "10:00", to: "14:00", max: 5 }, { days: [1, 2, 3, 4, 5, 6, 7], from: "08:30", to: "09:00", max: null }]);
  assert.deepEqual(w.map(windowText), ["Mon-Fri 17:00-20:00", "Sat, Sun 10:00-14:00 max 5", "Every day 08:30-09:00"]);
  assert.deepEqual(windows(w.map(windowText).join("\n")), w);
  assert.deepEqual(windows("Fri - Mon 9-10")[0].days, [1, 5, 6, 7]);
  for (const bad of ["Mon 20:00-17:00", "Funday 9-10", "Mon", "Mon 25-26", "Mon 9-10 max 0", "Mon 9-10\nMon-Tue 9-10"]) assert.ok(!parseWindows(bad).ok, bad);
});

test("open times: with the notice, not too far ahead, not on closed days, and only with a place left", () => {
  // Thursday 31 December 2026, 15:00 in Kyiv.
  const now = Date.UTC(2026, 11, 31, 13), rule: LocalRule = { codes: [], windows: windows("Mon-Fri 17:00-20:00 max 2\nSat 10-12"), noticeHours: 3, daysAhead: 5, closed: ["2027-01-01"] };
  const at = (r: Partial<LocalRule> = {}, taken = new Map<string, number>()) => openTimes({ ...rule, ...r }, taken, now, "Europe/Kyiv").map((t) => `${t.on} ${t.from}`);
  assert.deepEqual(at(), ["2027-01-02 10:00", "2027-01-04 17:00", "2027-01-05 17:00"], "today is 2 hours away");
  assert.deepEqual(at({ noticeHours: 2, closed: [] })[0], "2026-12-31 17:00");
  assert.deepEqual(at({}, new Map([["2027-01-04 17:00-20:00", 2], ["2027-01-05 17:00-20:00", 1]])), ["2027-01-02 10:00", "2027-01-05 17:00"]);
  assert.deepEqual([parseTime(null), parseTime({ on: "2027-13-99", from: "10:00", to: "11:00" }), parseTime("x"), parseTime({ on: "2027-01-02", from: "99:99", to: "12:60" }), parseTime({ on: "2027-01-02", from: "10:00", to: "12:00" })], [null, "bad", "bad", "bad", { on: "2027-01-02", from: "10:00", to: "12:00" }]);
  assert.equal(timeText({ local_delivery: "2027-01-02 10:00-12:00" }, "de"), "Samstag, 2. Januar, 10:00–12:00");
});

const BAR = "silver-bar-1oz";
const PAIR = (await webcrypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as { publicKey: webcrypto.CryptoKey; privateKey: webcrypto.CryptoKey };
const JWK = await webcrypto.subtle.exportKey("jwk", PAIR.privateKey);
const SEAL = { PII_SEAL_PUBLIC_KEY: b64url(new Uint8Array(await webcrypto.subtle.exportKey("raw", PAIR.publicKey))), PII_INDEX_KEY: "test-index-key-0123456789abcdefghijklmnop", PII_SEAL_PRIVATE_KEY: JSON.stringify({ kty: "OKP", crv: "X25519", x: JWK.x, d: JWK.d }) };
let mf: Miniflare, db: any, n = 0, LOCAL = 0, POST = 0;
before(async () => {
  mf = newMiniflare({ modules: true, script: `export default { async fetch() { return new Response("ok"); } }`, d1Databases: { DB: "local" }, d1Persist: false });
  db = await mf.getD1Database("DB");
  await applyMigrations(db); await seedCatalog(db); await ensureStockRows(db); await initPii(SEAL as never);
  await db.prepare("UPDATE stock SET qty = 100").run();
  await db.prepare("INSERT INTO shipping_zones (id, name, countries, position, created_at) VALUES (1, 'DE', '[\"DE\"]', 0, 0)").run();
  await db.prepare("INSERT INTO cms_settings (key, value) VALUES ('shipping_zones_seeded', '1')").run();
  LOCAL = (await db.prepare("INSERT INTO shipping_rates (zone_id, name, price_cents, position, local_codes, local_windows, local_notice_h) VALUES (1, 'By bike', 300, 0, '101*', ?1, 0) RETURNING id").bind(JSON.stringify(windows("daily 00:01-24:00 max 2"))).first()).id;
  POST = (await db.prepare("INSERT INTO shipping_rates (zone_id, name, price_cents, position) VALUES (1, 'Parcel', 900, 1) RETURNING id").first()).id;
});
after(() => mf.dispose());
const quote = async (postalCode: string, more = 0) => quoteShipping(await withLocalRates(db, await loadZones(db), { country: "Germany", postalCode }, Date.now() + more), "Germany", 5000);
async function buy(over: Record<string, unknown> = {}, postalCode = "10115") {
  const res = await placeOrder({
    request: new Request("http://shop.test/api/orders", { method: "POST", headers: { Origin: "http://shop.test", "Content-Type": "application/json" }, body: JSON.stringify({
      lines: [{ slug: BAR, qty: 1 }], acks: { payInvoicedAmount: true, readPayPage: true }, turnstileToken: "", website: "",
      buyer: { name: "Ann", email: `ann${++n}@example.com`, country: "Germany", address: "1 Example Street", city: "Berlin", postalCode, phone: "+490000000" }, ...over }) }),
    env: { DB: db, ...SEAL, PUBLIC_URL: "https://shop.example.com", ORDER_LINK_SECRET: "test_order_link_secret_0123456789abcdef" } as never, skipTurnstile: true, autoInvoice: false, ipLimitPerHour: 1000,
    fetchImpl: (async () => new Response("missing", { status: 404 })) as typeof fetch,
  });
  const body = (await res.json()) as any;
  return { status: res.status, body, o: body.orderId ? (await getOrder(db, body.orderId))! : null };
}

test("only buyers at these postal codes are offered it; everyone else sees the other rates", async () => {
  const near = await quote("10115"), far = await quote("80331"), none = await quote("");
  assert.ok(near.ok && far.ok && none.ok);
  assert.deepEqual(near.rates.map((r) => [r.name, !!r.local]), [["By bike", true], ["Parcel", false]]);
  assert.deepEqual([far.rates.map((r) => r.name), none.rates.map((r) => r.name)], [["Parcel"], ["Parcel"]]);
  assert.deepEqual((quoteShipping(await loadZones(db), "Germany", 5000) as any).rates.map((r: any) => r.name), ["Parcel"], "code that doesn't ask never gets it");
  await db.prepare("UPDATE shipping_rates SET min_subtotal_cents = 999999 WHERE id = ?1").bind(POST).run();
  assert.equal((await quote("") as any).error, LOCAL_ASK);
  assert.match((await quote("80331") as any).error, /No shipping option fits this order/, "the parcel exists, but not for this order");
  assert.equal((quoteShipping(await withLocalRates(db, (await loadZones(db)).map((z) => ({ ...z, rates: z.rates.filter((r) => r.local) })), { country: "Germany", postalCode: "80331" }), "Germany", 5000) as any).error, LOCAL_FAR);
  await db.prepare("UPDATE shipping_rates SET min_subtotal_cents = NULL WHERE id = ?1").bind(POST).run();
});

test("checkout: a time is needed, has to be open, and holds as many orders as it should", async () => {
  const times = ((await quote("10115")) as any).rates[0].local, t = times[3], at = { shippingRate: LOCAL, delivery: t };
  assert.equal((await buy({ shippingRate: LOCAL }, "80331")).body.field, "shippingRate", "outside the area");
  assert.equal((await buy({ shippingRate: LOCAL })).body.field, "delivery");
  assert.equal((await buy({ shippingRate: LOCAL, delivery: { ...t, from: "09:00" } })).body.error, "delivery_changed");
  assert.equal((await buy({ shippingRate: LOCAL, delivery: { on: "x" } })).body.field, "delivery");
  const first = await buy(at);
  assert.deepEqual([first.status, first.o!.local_delivery, first.o!.shipping_kind, first.o!.buyer_city], [201, `${t.on} 00:01-24:00`, "ship", "Berlin"]);
  // Three at once for the last place.
  const rest = await Promise.all([buy(at), buy(at), buy(at)]);
  assert.deepEqual(rest.map((x) => x.status).sort(), [201, 409, 409]);
  for (const x of rest.filter((x) => x.status === 409)) assert.ok(x.body.error === "delivery_changed" && x.body.times.length > 0 && !x.body.times.some((y: any) => y.on === t.on), "with the times left");
  assert.equal((await takenTimes(db, LOCAL, t.on)).get(`${t.on} 00:01-24:00`), 2);
  assert.ok(!((await quote("10115")) as any).rates[0].local.some((x: any) => x.on === t.on));
  // A cancelled order gives its place back; staff may still put a third order there.
  await db.prepare("UPDATE orders SET status = 'cancelled' WHERE id = ?1").bind(first.o!.id).run();
  assert.equal((await buy(at)).status, 201);
  const other = await buy({ shippingRate: LOCAL, delivery: times[4] });
  await db.prepare("UPDATE orders SET local_delivery = ?2 WHERE id = ?1").bind(other.o!.id, `${t.on} 00:01-24:00`).run();
  assert.equal((await takenTimes(db, LOCAL, t.on)).get(`${t.on} 00:01-24:00`), 3);
  const plain = await buy({ shippingRate: POST, delivery: t });
  assert.equal(plain.o!.local_delivery, null, "a time is kept only for the shop's own delivery");
  assert.equal((await buy()).o!.shipping_rate, "Parcel", "never picked for a buyer who picked nothing");
});

test("what the buyer and staff read", async () => {
  const t = ((await quote("10115")) as any).rates[0].local[8], { o } = await buy({ shippingRate: LOCAL, delivery: t });
  assert.match(orderReceivedEmail(DEFAULT_SETTINGS, o!, [], "https://shop.example.com").html, /Delivery time:<\/b> .*00:01–24:00/);
  assert.deepEqual([fulfillmentBadge({ ...o!, status: "shipped" } as never)![0], fulfillmentBadge({ ...o!, status: "shipped", delivered_at: 1 } as never)![0]], ["Out for delivery", "Delivered"]);
});
