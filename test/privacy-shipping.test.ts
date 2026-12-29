// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

// Privacy shipping kit (migrations/0054): pickup rates whose address stays hidden until the order is paid,
// locker / parcel shop rates, and a per-zone phone rule that can only ask for less.
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { after, afterEach, before, beforeEach, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { b64url } from "../src/core/seal.ts";
import { seedCatalog } from "../src/core/catalog.ts";
import { placeOrder } from "../src/core/placeOrder.ts";
import { ensureStockRows, reserveOrder, StockError } from "../src/core/stock.ts";
import {
  defaultRate, loadZones, newPickupCode, normalizePickupCode, PICKUP_CODE_ALPHABET, PICKUP_CODE_LENGTH, PICKUP_CODE_RE, quoteShipping, zonePhonePolicy,
} from "../src/core/shipping.ts";
import { eidx, initPii, openRow, orderSealKeys, type OrderPii } from "../src/lib/pii.ts";
import { erasePii, getOrder, markPaid, updateMeta, closeOrder } from "../src/lib/orders.ts";
import { pickupFor, pickupRevealed } from "../src/lib/pickup.ts";
import { orderPaidEmail, pickupReadyEmail } from "../src/lib/mail.ts";
import { runRetention } from "../src/lib/retention.ts";
import { DEFAULT_SETTINGS } from "../src/lib/settings.ts";
import type { Env } from "../src/types.ts";
import { applyMigrations } from "./sql.ts";

const WHITE = "silver-bar-1oz";
// A marker that must never reach anything a buyer or a third party sees before payment.
const SECRET_ADDRESS = "17 Hidden Courtyard, Back Door";
const SECRET_NOTE = "Ring twice at the green gate";
const SEAL_PAIR = (await webcrypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as { publicKey: webcrypto.CryptoKey; privateKey: webcrypto.CryptoKey };
const SEAL_JWK = await webcrypto.subtle.exportKey("jwk", SEAL_PAIR.privateKey);
const SEAL = {
  PII_SEAL_PUBLIC_KEY: b64url(new Uint8Array(await webcrypto.subtle.exportKey("raw", SEAL_PAIR.publicKey))),
  PII_INDEX_KEY: "test-index-key-0123456789abcdefghijklmnop",
};
const PRIVATE = JSON.stringify({ kty: "OKP", crv: "X25519", x: SEAL_JWK.x, d: SEAL_JWK.d });

let mf: Miniflare;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;
const realFetch = globalThis.fetch;
let sent: { subject: string; html: string; text: string }[] = [];
const env = () => ({
  DB: db, PUBLIC_URL: "https://shop.example.com", ORDER_LINK_SECRET: "test_order_link_secret_0123456789abcdef",
  MAIL_FROM: "Shop <shop@example.com>", RESEND_API_KEY: "re_test", ...SEAL,
}) as Env;
let rates: { ship: number; pickup: number; locker: number; quiet: number; quietShip: number };

before(async () => {
  mf = newMiniflare({ modules: true, script: `export default { async fetch() { return new Response("ok"); } }`, d1Databases: { DB: "privacy-shipping" }, d1Persist: false });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  await seedCatalog(db);
  await ensureStockRows(db);
  await db.prepare("UPDATE stock SET qty = 1000 WHERE slug = ?1").bind(WHITE).run();
  await initPii({ ...SEAL, PII_SEAL_PRIVATE_KEY: PRIVATE } as Env);
  const t = Date.now();
  await db.batch([
    db.prepare("INSERT INTO cms_settings (key, value) VALUES ('shipping_zones_seeded', '1')"),
    db.prepare("INSERT INTO shipping_zones (id, name, countries, position, created_at, phone) VALUES (1, 'Germany', '[\"DE\"]', 0, ?1, '')").bind(t),
    // Austria asks for no phone, even though the store requires one.
    db.prepare("INSERT INTO shipping_zones (id, name, countries, position, created_at, phone) VALUES (2, 'Austria', '[\"AT\"]', 1, ?1, 'off')").bind(t),
    db.prepare("INSERT INTO shipping_rates (id, zone_id, name, price_cents, position, kind) VALUES (1, 1, 'Standard', 900, 0, 'ship')"),
    db.prepare(`INSERT INTO shipping_rates (id, zone_id, name, price_cents, position, kind, pickup_area, pickup_address, pickup_instructions)
      VALUES (2, 1, 'Collect in person', 0, 1, 'pickup', 'Kreuzberg, Berlin', ?1, ?2)`).bind(SECRET_ADDRESS, SECRET_NOTE),
    db.prepare("INSERT INTO shipping_rates (id, zone_id, name, price_cents, position, kind) VALUES (3, 1, 'Parcel locker', 400, 2, 'locker')"),
    db.prepare("INSERT INTO shipping_rates (id, zone_id, name, price_cents, position, kind) VALUES (4, 2, 'Locker only', 300, 0, 'locker')"),
    db.prepare("INSERT INTO shipping_rates (id, zone_id, name, price_cents, position, kind) VALUES (5, 2, 'Standard AT', 1200, 1, 'ship')"),
  ]);
  rates = { ship: 1, pickup: 2, locker: 3, quiet: 4, quietShip: 5 };
});
beforeEach(() => {
  sent = [];
  globalThis.fetch = (async (input: any, init?: any) => {
    if (String(input).startsWith("https://api.resend.com/")) { sent.push(JSON.parse(String(init.body))); return new Response("{}", { status: 200 }); }
    return realFetch(input, init);
  }) as typeof fetch;
});
afterEach(() => { globalThis.fetch = realFetch; });
after(async () => { await mf.dispose(); });

let n = 0;
type Buyer = Record<string, string | undefined>;
function request(buyer: Buyer, shippingRate?: number) {
  return new Request("http://shop.test/api/orders", {
    method: "POST",
    headers: { Origin: "http://shop.test", "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.9" },
    body: JSON.stringify({
      lines: [{ slug: WHITE, qty: 1 }], acks: { payInvoicedAmount: true, readPayPage: true }, turnstileToken: "", website: "",
      buyer: { name: "Pat Example", email: `buyer${++n}@example.com`, country: "Germany", ...buyer }, ...(shippingRate ? { shippingRate } : {}),
    }),
  });
}
const full = { address: "1 Example Street", city: "Berlin", postalCode: "10115", phone: "+49 30 0" };
async function place(buyer: Buyer, shippingRate?: number, newCode?: () => string) {
  const res = await placeOrder({ request: request(buyer, shippingRate), env: env() as never, skipTurnstile: true, ipLimitPerHour: 1000, autoInvoice: false, newPickupCode: newCode });
  const text = await res.text();
  return { status: res.status, text, body: JSON.parse(text) as { orderId?: string; field?: string; message?: string } };
}
const row = (id: string) => db.prepare("SELECT * FROM orders WHERE id = ?1").bind(id).first<Record<string, any>>();
const sealed = async (id: string) => { const r = await row(id); return r?.buyer_pii ? openRow<OrderPii>("orders", id, r.buyer_pii) : null; };

// ── Pure rules ─────────────────────────────────────────────────────────────
test("a zone can only make the phone less required, never more", () => {
  const cases: [Parameters<typeof zonePhonePolicy>[0], Parameters<typeof zonePhonePolicy>[1], string][] = [
    ["required", "", "required"], ["required", "optional", "optional"], ["required", "off", "off"],
    ["optional", "", "optional"], ["optional", "optional", "optional"], ["optional", "off", "off"],
    ["off", "", "off"], ["off", "optional", "off"], ["off", "off", "off"], ["required", null, "required"],
  ];
  for (const [store, zone, want] of cases) assert.equal(zonePhonePolicy(store, zone), want, `${store} + ${zone}`);
});

test("pickup codes: six characters from an unambiguous alphabet, uniformly drawn", () => {
  assert.equal(PICKUP_CODE_ALPHABET.length, new Set(PICKUP_CODE_ALPHABET).size);
  for (const ch of "0O1IL5S") assert.ok(!PICKUP_CODE_ALPHABET.includes(ch), ch);
  const codes = Array.from({ length: 2000 }, () => newPickupCode());
  assert.ok(codes.every((c) => c.length === PICKUP_CODE_LENGTH && PICKUP_CODE_RE.test(c)));
  assert.ok(new Set(codes).size > 1990, "random enough that a clash is rare (the database still refuses one)");
  assert.equal(normalizePickupCode(" k7q-4mx "), "K7Q4MX");
});

test("no rate picked: the cheapest that ships to an address, never a pickup or a locker", () => {
  assert.equal(defaultRate([{ id: 1, kind: "pickup" as const }, { id: 2, kind: "locker" as const }, { id: 3, kind: "ship" as const }])?.id, 3);
  assert.equal(defaultRate([{ id: 1, kind: "pickup" as const }]), null);
});

test("zones and quotes carry the pickup area, never the pickup address or instructions", async () => {
  const zones = await loadZones(db);
  const q = quoteShipping(zones, "Germany", 5000);
  assert.ok(q.ok);
  assert.deepEqual(q.rates.map((r) => [r.name, r.kind, r.area]), [["Collect in person", "pickup", "Kreuzberg, Berlin"], ["Parcel locker", "locker", ""], ["Standard", "ship", ""]]);
  const dump = JSON.stringify({ zones, q });
  assert.ok(!dump.includes(SECRET_ADDRESS) && !dump.includes(SECRET_NOTE), "nothing loaded for the checkout holds the hidden fields");
  assert.equal(zones.find((z) => z.id === 2)?.phone, "off");
});

// ── Checkout ───────────────────────────────────────────────────────────────
test("pickup: no address is collected, a code is sealed, and the response says nothing of the address", async () => {
  const r = await place({ ...full }, rates.pickup);
  assert.equal(r.status, 201, r.text);
  assert.ok(!r.text.includes(SECRET_ADDRESS));
  const o = (await row(r.body.orderId!))!;
  assert.equal(o.shipping_kind, "pickup");
  assert.equal(o.shipping_rate_id, rates.pickup);
  assert.equal(o.buyer_address, null);
  assert.match(o.pickup_code_idx, /^[0-9a-f]{64}$/);
  const p = (await sealed(o.id))!;
  assert.equal(p.address, null, "a street address sent anyway is dropped");
  assert.equal(p.city, null);
  assert.equal(p.postalCode, null);
  assert.match(p.pickupCode!, PICKUP_CODE_RE);
  assert.equal(o.pickup_code_idx, await eidx(`pickup:${p.pickupCode}`), "the index is the code's blind index");
  assert.ok(!JSON.stringify(o).includes(SECRET_ADDRESS), "the order row never holds the pickup address");
});

test("pickup: the address, instructions and code are revealed only once the order is paid", async () => {
  const r = await place({ phone: "+49 30 1" }, rates.pickup);
  const id = r.body.orderId!;
  let o = (await getOrder(db, id))!;
  for (const status of ["reserved", "awaiting_payment", "cancelled", "expired"] as const) {
    const v = (await pickupFor(db, { ...o, status }))!;
    assert.equal(pickupRevealed({ status }), false);
    assert.deepEqual(v, { area: "Kreuzberg, Berlin", revealed: false, address: null, instructions: null, code: null }, status);
  }
  o = await markPaid(env(), DEFAULT_SETTINGS, o, "", "staff@example.com");
  assert.equal(o.status, "paid");
  const v = (await pickupFor(db, o))!;
  assert.deepEqual(v, { area: "Kreuzberg, Berlin", revealed: true, address: SECRET_ADDRESS, instructions: SECRET_NOTE, code: o.pickup_code });
  const paidMail = sent.find((m) => /paid|payment/i.test(m.subject) || m.text.includes("is paid"));
  assert.ok(paidMail, JSON.stringify(sent.map((m) => m.subject)));
  assert.ok(paidMail.text.includes(SECRET_ADDRESS) && paidMail.text.includes(o.pickup_code!) && paidMail.html.includes(SECRET_NOTE), "the paid email has the address, instructions and code");
  const ready = pickupReadyEmail(DEFAULT_SETTINGS, o, v, "https://shop.example.com/account/order/x");
  assert.ok(ready.text.includes(o.pickup_code!) && ready.text.includes(SECRET_ADDRESS));
  // The rate was deleted later: the paid buyer is told to ask, nothing breaks.
  assert.equal((await pickupFor(db, { ...o, shipping_rate_id: 999 }))?.address, null);
});

test("emails sent before payment never carry the pickup details", async () => {
  const r = await place({ phone: "+49 30 1" }, rates.pickup);
  const o = (await getOrder(db, r.body.orderId!))!;
  const unpaid = await pickupFor(db, o);
  const m = orderPaidEmail(DEFAULT_SETTINGS, o, [], "https://shop.example.com/x", null, false, unpaid);
  assert.ok(!m.text.includes(SECRET_ADDRESS) && !m.html.includes(SECRET_ADDRESS) && !m.text.includes(o.pickup_code!), "an unrevealed view renders nothing");
  assert.ok(!sent.some((x) => x.text.includes(SECRET_ADDRESS) || x.html.includes(SECRET_ADDRESS)), "the order-received email does not mention it");
});

test("pickup codes are unique per order; a clash is retried with a new code", async () => {
  const codes = new Set<string>();
  for (let i = 0; i < 5; i++) {
    const r = await place({ phone: "+49 30 1" }, rates.pickup);
    assert.equal(r.status, 201);
    codes.add((await sealed(r.body.orderId!))!.pickupCode!);
  }
  assert.equal(codes.size, 5);
  const taken = [...codes][0];
  const tries = [taken, taken, "QRTUVW"];
  const r = await place({ phone: "+49 30 1" }, rates.pickup, () => tries.shift()!);
  assert.equal(r.status, 201, r.text);
  assert.equal((await sealed(r.body.orderId!))!.pickupCode, "QRTUVW", "the taken code was refused and a new one drawn");
  assert.equal(tries.length, 0);
  // reserveOrder itself refuses a code in use, and rolls the whole order back.
  const before = (await db.prepare("SELECT COUNT(*) n FROM orders").first<{ n: number }>())!.n;
  await assert.rejects(() => reserveOrder(db as never, {
    id: "EXM-20261207-0000abcd", lines: [{ slug: WHITE, quantity: 1 }], buyerName: "Pat Example", buyerEmail: "clash@example.com", buyerCountry: "Germany",
    seal: orderSealKeys(), pickupCode: "QRTUVW", shipping: { name: "Collect", quoteCents: 0, kind: "pickup", rateId: rates.pickup },
  }), (e: unknown) => e instanceof StockError && e.code === "pickup_code");
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM orders").first<{ n: number }>())!.n, before);
});

test("locker: the id replaces the street address, sealed like it", async () => {
  let r = await place({ phone: "+49 30 1" }, rates.locker);
  assert.equal(r.status, 400);
  assert.equal(r.body.field, "buyer.locker");
  r = await place({ ...full, locker: "PACK-BER-0421" }, rates.locker);
  assert.equal(r.status, 201, r.text);
  const o = (await row(r.body.orderId!))!;
  assert.equal(o.shipping_kind, "locker");
  assert.equal(o.pickup_code_idx, null);
  assert.ok(!JSON.stringify(o).includes("PACK-BER-0421"), "never stored in the clear");
  const p = (await sealed(o.id))!;
  assert.equal(p.locker, "PACK-BER-0421");
  assert.equal(p.address, null);
  assert.equal(p.pickupCode, undefined);
  assert.equal((await getOrder(db, o.id))!.buyer_locker, "PACK-BER-0421");
  // A locker id sent with a street-address rate is not kept.
  r = await place({ ...full, locker: "PACK-BER-0999" }, rates.ship);
  assert.equal((await sealed(r.body.orderId!))!.locker, undefined);
});

test("no rate picked: the order ships to the address, never becomes a pickup", async () => {
  const r = await place({ ...full });
  assert.equal(r.status, 201, r.text);
  const o = (await row(r.body.orderId!))!;
  assert.equal(o.shipping_kind, "ship");
  assert.equal(o.shipping_rate, "Standard");
  assert.equal((await sealed(o.id))!.address, "1 Example Street");
});

test("zone phone rule: Austria asks for no phone, Germany still requires one", async () => {
  let r = await place({ ...full, phone: undefined });
  assert.equal(r.status, 400);
  assert.equal(r.body.field, "buyer.phone", "the store-wide rule applies in a zone without its own");
  r = await place({ ...full, country: "Austria", phone: "+43 1 0" }, rates.quietShip);
  assert.equal(r.status, 201, r.text);
  assert.equal((await sealed(r.body.orderId!))!.phone, null, "not asked: a phone sent anyway is not kept");
  r = await place({ ...full, country: "Austria", phone: undefined }, rates.quietShip);
  assert.equal(r.status, 201, r.text);
  // A zone cannot ask for more than the store: the store does not ask, so a "follow the store" zone does not either.
  // (The checkout reads the setting from the database, like every request.)
  await db.prepare("INSERT OR REPLACE INTO cms_settings (key, value) VALUES ('phone_policy', 'off')").run();
  try {
    r = await place({ ...full, phone: "+49 30 9" });
    assert.equal(r.status, 201, r.text);
    assert.equal((await sealed(r.body.orderId!))!.phone, null);
  } finally {
    await db.prepare("DELETE FROM cms_settings WHERE key = 'phone_policy'").run();
  }
});

// ── Erasure ────────────────────────────────────────────────────────────────
test("the pickup code and the locker id are erased with the buyer's data, on the existing schedule", async () => {
  const pk = await place({ phone: "+49 30 1" }, rates.pickup);
  const lk = await place({ phone: "+49 30 1", locker: "PACK-BER-0500" }, rates.locker);
  for (const id of [pk.body.orderId!, lk.body.orderId!]) {
    let o = (await getOrder(db, id))!;
    o = await markPaid(env(), DEFAULT_SETTINGS, o, "", "staff@example.com");
    // Picked up / delivered 31 days ago: the hourly retention job erases it like any delivered order.
    const t = Date.now();
    await db.prepare("UPDATE orders SET status = 'shipped' WHERE id = ?1").bind(id).run();
    await updateMeta(db, id, { shipped_at: t - 32 * 86_400_000, delivered_at: t - 31 * 86_400_000 });
  }
  // A shop that keeps delivered orders until erased by hand: nothing goes.
  const kept = await runRetention(env(), { ...DEFAULT_SETTINGS, retain_delivered_days: 0, retain_shipped_days: 0 });
  assert.equal(kept.delivered, 0, JSON.stringify(kept));
  // A shop that keeps them 40 days: not yet.
  assert.equal((await runRetention(env(), { ...DEFAULT_SETTINGS, retain_delivered_days: 40 })).delivered, 0);
  const done = await runRetention(env(), DEFAULT_SETTINGS);
  assert.ok(done.delivered >= 2, JSON.stringify(done));
  for (const id of [pk.body.orderId!, lk.body.orderId!]) {
    const o = (await row(id))!;
    assert.equal(o.buyer_pii, null);
    assert.equal(o.pickup_code_idx, null, "the code's index goes too, so it can be reused");
    const opened = (await getOrder(db, id))!;
    assert.equal(opened.pickup_code ?? null, null);
    assert.equal(opened.buyer_locker ?? null, null);
    assert.ok(opened.pii_erased_at);
    // A pickup order keeps showing its area and status after erasure, but no code.
    if (opened.shipping_kind === "pickup") assert.equal((await pickupFor(db, opened))?.code, null);
  }
  // An unpaid pickup order that is cancelled is erased an hour later, code index included.
  const c = await place({ phone: "+49 30 1" }, rates.pickup);
  await closeOrder(env(), (await getOrder(db, c.body.orderId!))!, "cancelled", false, "test");
  await db.prepare("UPDATE orders SET updated_at = ?1 WHERE id = ?2").bind(new Date(Date.now() - 2 * 3600_000).toISOString(), c.body.orderId!).run();
  await runRetention(env(), DEFAULT_SETTINGS);
  assert.equal((await row(c.body.orderId!))!.pickup_code_idx, null);
  // And erasing by hand does the same.
  const h = await place({ phone: "+49 30 1" }, rates.pickup);
  await erasePii(db, h.body.orderId!, "test");
  assert.equal((await row(h.body.orderId!))!.pickup_code_idx, null);
});

test("answers to the shop's own questions go with the address when an order closes unpaid, and with the rest after delivery", async () => {
  await db.prepare("INSERT INTO checkout_parts (id, kind, content, conditions, created_at, updated_at) VALUES (1, 'question', '{\"place\":\"details\",\"label\":\"Gift message\",\"required\":true}', '{}', 0, 0)").run();
  const place = async () => {
    const ask = request(full, rates.ship), body = { ...((await ask.json()) as object), answers: { "1-0": "For Sam" } };
    const res = await placeOrder({ request: new Request(ask.url, { method: "POST", headers: ask.headers, body: JSON.stringify(body) }), env: env() as never, skipTurnstile: true, ipLimitPerHour: 1000, autoInvoice: false });
    const id = ((await res.json()) as { orderId: string }).orderId;
    assert.deepEqual((await sealed(id))?.answers, [{ label: "Gift message", value: "For Sam" }]);
    assert.ok(!JSON.stringify(await row(id)).includes("For Sam"), "only sealed");
    return id;
  };
  try {
    const open = await place(), sent = await place(), t = Date.now();
    await closeOrder(env(), (await getOrder(db, open))!, "cancelled", false, "test");
    await db.prepare("UPDATE orders SET updated_at = ?1 WHERE id = ?2").bind(new Date(t - 2 * 3600_000).toISOString(), open).run();
    await markPaid(env(), DEFAULT_SETTINGS, (await getOrder(db, sent))!, "", "staff@example.com");
    await db.prepare("UPDATE orders SET status = 'shipped' WHERE id = ?1").bind(sent).run();
    await updateMeta(db, sent, { shipped_at: t - 32 * 86_400_000, delivered_at: t - 31 * 86_400_000 });
    await runRetention(env(), DEFAULT_SETTINGS);
    const left = await sealed(open);
    assert.ok(left?.name && left.email, "the shop can still write to them");
    assert.equal(left.answers, undefined);
    assert.equal((await row(sent))!.buyer_pii, null);
  } finally { await db.prepare("DELETE FROM checkout_parts").run(); }
});
