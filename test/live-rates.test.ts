// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

// Live carrier prices at checkout (lib/parcels/rates.ts): one price in preview and order, a fallback for every failure,
// and an order only at the price the buyer saw. The shop in this file sells in UAH.
import assert from "node:assert/strict";
import { register } from "node:module";
import { webcrypto } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import type { Miniflare } from "miniflare";
import type { Env } from "../src/types.ts";
import type { CarrierSettings } from "../src/lib/parcels/settings.ts";
import type { LiveQuestion } from "../src/lib/parcels/rates.ts";
import { newMiniflare } from "./miniflare.ts";
import { applyMigrations } from "./sql.ts";

register("./fixtures/uah-hook.mjs", import.meta.url);
const { b64url } = await import("../src/core/seal.ts");
const { CURRENCY, getProducts, seedCatalog } = await import("../src/core/catalog.ts");
const { placeOrder } = await import("../src/core/placeOrder.ts");
const { ensureStockRows } = await import("../src/core/stock.ts");
const { defaultRate, loadZones, quoteShipping } = await import("../src/core/shipping.ts");
const { initPii } = await import("../src/lib/pii.ts");
const { CARRIER_DEFAULTS, parseCarrierSettings } = await import("../src/lib/parcels/settings.ts");
const { markedUp, parcelOf, withLiveRates } = await import("../src/lib/parcels/rates.ts");

const ITEM = "silver-bar-1oz";
const REF = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const pair = (await webcrypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as { publicKey: webcrypto.CryptoKey; privateKey: webcrypto.CryptoKey };
const jwk = await webcrypto.subtle.exportKey("jwk", pair.privateKey);
const SEAL = { PII_SEAL_PUBLIC_KEY: b64url(new Uint8Array(await webcrypto.subtle.exportKey("raw", pair.publicKey))), PII_INDEX_KEY: "test-index-key-0123456789abcdefghijklmnop" };

const settings: CarrierSettings = {
  ...CARRIER_DEFAULTS,
  novaPoshta: { ...CARRIER_DEFAULTS.novaPoshta, enabled: true, city: "Київ", branch: "1", phone: "0500000000", cityRef: REF(1), branchRef: REF(2), senderRef: REF(3), contactRef: REF(4) },
  inpost: { ...CARRIER_DEFAULTS.inpost, enabled: true, organization: "77", company: "Example Shop", email: "shop@example.com", phone: "500600700", street: "Przykładowa", building: "1", city: "Warszawa", postalCode: "00-001", quoteLocker: "KRA010" },
};

let mf: Miniflare;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;
let calls: { url: string; body: any }[] = [];
let price: unknown = "90";
let mode: "ok" | "hang" | "down" | "html" | "refuse" = "ok";
const answer = (data: unknown, success = true) => Response.json({ success, data, errors: success ? [] : ["City is incorrect"] });
const carrier = (async (input: any, init?: any) => {
  const body = JSON.parse(String(init?.body ?? "{}"));
  calls.push({ url: String(input), body });
  if (mode === "hang") return new Promise(() => {});
  if (mode === "down") return new Response("oops", { status: 502 });
  if (mode === "html") return new Response("<html>", { status: 200 });
  if (mode === "refuse") return answer([], false);
  if (body.calledMethod === "searchSettlements") {
    const one = (name: string, area: string, n: number) => ({ MainDescription: name, Area: area, Region: "", SettlementTypeCode: "м.", DeliveryCity: REF(n), Present: `м. ${name}, ${area}` });
    const all = [one("Львів", "Львівська", 10), one("Одеса", "Одеська", 11), one("Миколаївка", "Одеська", 12), one("Миколаївка", "Сумська", 13)];
    return answer([{ TotalCount: all.length, Addresses: all }]);
  }
  if (body.calledMethod === "getDocumentPrice") return answer([{ AssessedCost: "300", Cost: price }]);
  return new Response("no", { status: 500 });
}) as typeof fetch;
const asks = () => calls.filter((c) => c.body.calledMethod === "getDocumentPrice");
const env = () => ({ DB: db, NP_API_KEY: "a".repeat(32), INPOST_TOKEN: "t".repeat(40), ...SEAL }) as unknown as Env;

before(async () => {
  mf = newMiniflare({ modules: true, script: `export default { async fetch() { return new Response("ok"); } }`, d1Databases: { DB: "live-rates" }, d1Persist: false });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  await seedCatalog(db);
  await ensureStockRows(db);
  await initPii({ ...SEAL, PII_SEAL_PRIVATE_KEY: JSON.stringify({ kty: "OKP", crv: "X25519", x: jwk.x, d: jwk.d }) } as Env);
  await db.batch([
    db.prepare("UPDATE stock SET qty = 1000"),
    db.prepare("INSERT INTO cms_settings (key, value) VALUES ('shipping_zones_seeded', '1')"),
    db.prepare("INSERT INTO shipping_zones (id, name, countries, position, created_at) VALUES (1, 'Ukraine', '[\"UA\"]', 0, 1), (2, 'Poland', '[\"PL\"]', 1, 1)"),
    db.prepare("INSERT INTO shipping_rates (id, zone_id, name, price_cents, position, live_carrier, live_service, live_markup_bps, live_markup_cents) VALUES (1, 1, 'Nova Poshta', 15000, 0, 'nova_poshta', 'address', 1000, 500)"),
    db.prepare("INSERT INTO shipping_rates (id, zone_id, name, price_cents, position) VALUES (2, 1, 'Fixed', 20000, 1)"),
    db.prepare("INSERT INTO shipping_rates (id, zone_id, name, price_cents, position, kind, live_carrier, live_service) VALUES (3, 2, 'InPost locker', 9900, 0, 'locker', 'inpost', 'locker')"),
  ]);
});
beforeEach(async () => { calls = []; mode = "ok"; price = "90"; await db.batch([db.prepare("DELETE FROM carrier_quotes"), db.prepare("DELETE FROM discounts"), db.prepare("INSERT OR REPLACE INTO cms_settings (key, value) VALUES ('carrier_settings', ?1)").bind(JSON.stringify(settings))]); });
after(async () => { await mf.dispose(); });

const ask = async (over: Partial<LiveQuestion> = {}) => {
  const products = [...(await getProducts(db as never, [ITEM])).values()];
  const zones = await withLiveRates({ db: db as never, env: env(), zones: await loadZones(db as never), settings: JSON.stringify(settings), country: "Ukraine", city: "Львів", products, lines: [{ slug: ITEM, quantity: 1 }], fetchImpl: carrier, timeoutMs: 80, ...over });
  return zones.flatMap((z) => z.rates).find((r) => r.id === 1)!.priceCents;
};

// 90.00 + 10% + 5.00
const LIVE = 10400, FALLBACK = 15000;

test("this file's shop sells in UAH", () => assert.equal(CURRENCY, "UAH"));

test("the carrier's price with the shop's extra, from its documented request, holding nothing about the buyer but the city", async () => {
  assert.equal(await ask(), LIVE);
  assert.equal(calls.length, 2);
  assert.ok(calls.every((c) => c.url === "https://api.novaposhta.ua/v2.0/json/"));
  const p = asks()[0].body.methodProperties;
  assert.deepEqual([p.CitySender, p.CityRecipient, p.ServiceType, p.CargoType, p.SeatsAmount], [REF(1), REF(10), "WarehouseDoors", "Cargo", "1"]);
  assert.match(p.Weight, /^\d+(\.\d+)?$/);
  assert.equal(markedUp(9000, { markupBps: 0, markupCents: 0 }), 9000);
});

test("a second question is answered from the kept price; other cities and weights ask again; nothing readable is kept", async () => {
  await ask(); price = "999";
  assert.equal(await ask({ city: " м. львів " }), LIVE, "the same city, written another way");
  assert.equal(asks().length, 1);
  await ask({ city: "Одеса" });
  await ask({ lines: [{ slug: ITEM, quantity: 200 }] });
  assert.equal(asks().length, 3);
  const { results } = await db.prepare("SELECT * FROM carrier_quotes").all<{ key: string }>();
  assert.ok(results.length === 3 && results.every((r) => /^[0-9a-f]{64}$/.test(r.key)));
});

test("concurrent buyers get one and the same price", async () => {
  let n = 0;
  const moving = (async (i: any, init: any) => { const r = await carrier(i, init); if (JSON.parse(init.body).calledMethod === "getDocumentPrice") price = String(100 + ++n); return r; }) as typeof fetch;
  const got = await Promise.all(Array.from({ length: 5 }, () => ask({ fetchImpl: moving })));
  assert.equal(new Set(got).size, 1);
});

for (const m of ["hang", "down", "html", "refuse"] as const) {
  test(`no price (${m}): the rate's own price, quickly, and the carrier is left alone for a while`, async () => {
    mode = m;
    const t = Date.now();
    assert.equal(await ask(), FALLBACK);
    assert.ok(Date.now() - t < 2000);
    const n = calls.length;
    mode = "ok";
    assert.equal(await ask(), FALLBACK, "still the price just shown");
    assert.equal(calls.length, n);
    await db.prepare("UPDATE carrier_quotes SET expires_at = 1").run();
    assert.equal(await ask(), LIVE);
  });
}

test("nonsense prices are not used", async () => {
  for (const bad of ["0", "-5", "abc", null, "", "99999999999", { a: 1 }]) {
    await db.prepare("DELETE FROM carrier_quotes").run();
    price = bad;
    assert.equal(await ask(), FALLBACK, JSON.stringify(bad));
  }
});

test("not asked at all: other currency, other country, carrier off, no key, no city, a place that isn't clear, no budget", async () => {
  assert.equal(await ask({ currency: "EUR" }), FALLBACK);
  assert.equal(await ask({ city: "" }), FALLBACK);
  assert.equal(await ask({ settings: "" }), FALLBACK);
  assert.equal(await ask({ settings: JSON.stringify({ ...settings, novaPoshta: { ...settings.novaPoshta, enabled: false } }) }), FALLBACK);
  assert.equal(await ask({ env: { ...env(), NP_API_KEY: "" } as Env }), FALLBACK);
  assert.equal(await ask({ mayAsk: async () => false }), FALLBACK);
  assert.equal(calls.length, 0);
  assert.equal(await ask({ city: "Миколаївка" }), FALLBACK, "two places share the name");
  assert.equal(asks().length, 0);
});

test("a shop without live rates makes no call and no query", async () => {
  const zones = [{ id: 9, name: "All", countries: ["*"], position: 0, phone: "" as const, rates: [] }];
  assert.equal(await withLiveRates({ db: null as never, env: env(), zones, settings: "", country: "Ukraine", city: "Львів", products: [], lines: [], fetchImpl: carrier }), zones);
});

test("InPost: the price question holds the shop's own details, never the buyer's; a zloty price needs a zloty shop", async () => {
  const seen: any[] = [];
  const ip = (async (u: any, init: any) => { seen.push({ url: String(u), auth: init.headers.authorization, body: JSON.parse(init.body) }); return Response.json([{ id: "QUOTE", calculated_charge_amount: "16.99" }]); }) as typeof fetch;
  const q = { db: db as never, env: env(), zones: await loadZones(db as never), settings: JSON.stringify(settings), country: "Poland", city: "Secretville", products: [...(await getProducts(db as never, [ITEM])).values()], lines: [{ slug: ITEM, quantity: 1 }], fetchImpl: ip };
  const of = (z: Awaited<ReturnType<typeof withLiveRates>>) => z[1].rates[0].priceCents;
  assert.equal(of(await withLiveRates(q)), 9900);
  assert.equal(seen.length, 0);
  assert.equal(of(await withLiveRates({ ...q, currency: "PLN" })), 1699);
  assert.equal(seen[0].url, "https://api-shipx-pl.easypack24.net/v1/organizations/77/shipments/calculate");
  const s = seen[0].body.shipments[0];
  assert.deepEqual([s.service, s.custom_attributes.target_point, s.receiver.email, s.parcels.dimensions.unit, s.parcels.weight.unit], ["inpost_locker_standard", "KRA010", "shop@example.com", "mm", "kg"]);
  assert.ok(!JSON.stringify(seen).includes("Secretville"));
});

test("products without a weight count as the shop's default; damaged settings turn everything off", async () => {
  const [p] = [...(await getProducts(db as never, [ITEM])).values()];
  const line = [{ slug: ITEM, quantity: 3 }];
  assert.equal(parcelOf([{ ...p, weightG: null }], line, settings).weightG, 1500);
  assert.equal(parcelOf([{ ...p, weightG: 33 }], line, settings).weightG, 100);
  assert.deepEqual(parcelOf([{ ...p, kind: "digital" }], line, settings), { weightG: 100, valueCents: 0 });
  assert.equal(parseCarrierSettings("{not json").novaPoshta.enabled, false);
  assert.equal(parseCarrierSettings('{"novaPoshta":{"enabled":"yes","phone":5}}').novaPoshta.enabled, false);
});

// ── Checkout ───────────────────────────────────────────────────────────────
let n = 0;
async function order(over: Record<string, unknown> = {}, fetchImpl: typeof fetch = carrier) {
  const res = await placeOrder({
    request: new Request("http://shop.test/api/orders", {
      method: "POST", headers: { Origin: "http://shop.test", "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.9" },
      body: JSON.stringify({
        lines: [{ slug: ITEM, qty: 1 }], acks: { payInvoicedAmount: true, readPayPage: true }, turnstileToken: "", website: "", shippingRate: 1,
        buyer: { name: "Pat Example", email: `live${++n}@example.com`, country: "Ukraine", address: "Example 1", city: "Львів", postalCode: "79000", phone: "0500000001" }, ...over,
      }),
    }),
    env: env() as never, skipTurnstile: true, ipLimitPerHour: 1000, autoInvoice: false, fetchImpl,
  });
  return { status: res.status, body: (await res.json()) as any };
}
const quoted = async (id: string) => (await db.prepare("SELECT shipping_quote_cents AS c, shipping_rate AS r FROM orders WHERE id = ?1").bind(id).first<{ c: number; r: string }>())!;
const orders = async () => (await db.prepare("SELECT COUNT(*) AS n FROM orders").first<{ n: number }>())!.n;

test("the order is taken at the price the buyer saw", async () => {
  const r = await order({ shippingCents: LIVE });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.deepEqual(await quoted(r.body.orderId), { c: LIVE, r: "Nova Poshta" });
});

test("a price made up in the browser, or none, is refused with the real one, and no order or stock is taken", async () => {
  const [count, stock] = [await orders(), await db.prepare("SELECT qty FROM stock WHERE slug = ?1").bind(ITEM).first()];
  for (const shippingCents of [1, 0, -5, "10400", 10400.5, undefined]) {
    const r = await order({ shippingCents });
    assert.equal(r.status, 409, String(shippingCents));
    assert.deepEqual([r.body.error, r.body.shippingCents], ["shipping_changed", LIVE]);
  }
  assert.equal(await orders(), count);
  assert.deepEqual(await db.prepare("SELECT qty FROM stock WHERE slug = ?1").bind(ITEM).first(), stock);
});

test("the carrier's price moved after the page was shown: told, then taken at the new price", async () => {
  await ask({ timeoutMs: undefined });
  await db.prepare("UPDATE carrier_quotes SET expires_at = 1").run();
  price = "120";
  const r = await order({ shippingCents: LIVE });
  assert.deepEqual([r.status, r.body.shippingCents], [409, 13700]);
  const again = await order({ shippingCents: r.body.shippingCents });
  assert.equal((await quoted(again.body.orderId)).c, 13700);
});

test("carrier down at checkout: the fallback price, agreed to the same way", async () => {
  mode = "down";
  assert.equal((await order({ shippingCents: LIVE })).body.shippingCents, FALLBACK);
  assert.equal((await quoted((await order({ shippingCents: FALLBACK })).body.orderId)).c, FALLBACK);
});

test("a fixed rate next to it ignores a price from the browser, as before", async () => {
  assert.equal((await quoted((await order({ shippingRate: 2, shippingCents: 1 })).body.orderId)).c, 20000);
  assert.equal((await quoted((await order({ shippingRate: 2 })).body.orderId)).c, 20000);
});

test("free shipping makes a live rate 0", async () => {
  await db.prepare("INSERT INTO discounts (method, title, type, starts_at, created_at, updated_at) VALUES ('automatic', 'Free delivery', 'free_shipping', 1, 1, 1)").run();
  assert.equal((await order({ shippingCents: LIVE })).body.shippingCents, 0);
  assert.equal((await quoted((await order({ shippingCents: 0 })).body.orderId)).c, 0);
});

test("code that never asks the carrier (renewals, staff orders) gets the shop's own price for the rate", async () => {
  const q = quoteShipping(await loadZones(db as never), "Ukraine", 5000);
  assert.ok(q.ok);
  assert.deepEqual([defaultRate(q.rates)!.priceCents, defaultRate(q.rates)!.live, q.rates.find((r) => r.id === 2)!.live], [FALLBACK, true, undefined]);
  assert.equal(calls.length, 0);
});
