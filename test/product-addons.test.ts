// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** Product add-ons: what is offered, what an order records and charges, who can read what was typed, and every later change. */
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { applyMigrations } from "./sql.ts";
import { addonsJson, cleanPicks, mergeLines, parseAddons, resolveLine, resolvePicks, type Addon, type LineAddons, type Picks } from "../src/core/addons.ts";
import { getProduct, seedCatalog } from "../src/core/catalog.ts";
import { orderTax } from "../src/core/orderTax.ts";
import { checkOrderAmounts } from "../src/core/pwyw.ts";
import { pickDiscounts } from "../src/core/placeOrder.ts";
import { b64url } from "../src/core/seal.ts";
import { createOrderId, editReservedOrder, ensureStockRows, reserveOrder, StockError } from "../src/core/stock.ts";
import { createSubscriptionId } from "../src/core/subscriptions.ts";
import { saveBundle } from "../src/core/bundles.ts";
import { addonLines, addonsFromForm, againAddons, lineTotal } from "../src/lib/addons.ts";
import { ensureInvoice } from "../src/lib/autoInvoice.ts";
import type { Invoice } from "../src/lib/btcpay.ts";
import { priceLines, savedLines, saveCheckout, openCheckoutPii, type CheckoutRow } from "../src/lib/checkouts.ts";
import { createExchange, quoteExchange } from "../src/lib/exchanges.ts";
import { changeView, createChange, quoteChange, type ChangeInput } from "../src/lib/orderEdits.ts";
import { applyInvoice, erasePii, eraseShippingDetails, getLines, getOrder, invoiceTotal, orderValue } from "../src/lib/orders.ts";
import { initPii, orderSealKeys, sealRow } from "../src/lib/pii.ts";
import { chargeSale, quoteSale, saleView } from "../src/lib/pos.ts";
import { runSubscriptions, withItems, type Subscription } from "../src/lib/subscriptions.ts";
import { createEndpoint, emitWebhook } from "../src/lib/webhooks.ts";
import { customsValues } from "../src/lib/parcels/customs.ts";
import { DEFAULT_SETTINGS } from "../src/lib/settings.ts";
import type { Env, Settings } from "../src/types.ts";

const BAR = "silver-bar-1oz"; // 59.00
const CHIP = "gold-chip";
const TEXT = "aaaa1111", BOX = "bbbb2222", CERT = "cccc3333", OAK = "dddd4444", NUT = "eeee5555";
const ADDONS: Addon[] = [
  { id: TEXT, kind: "text", name: "Engraving", help: "", required: false, price: 1000, max: 10, choices: [] },
  { id: BOX, kind: "choice", name: "Box", help: "", required: false, price: 0, max: 0, choices: [{ id: OAK, label: "Oak", price: 0 }, { id: NUT, label: "Walnut", price: 1500 }] },
  { id: CERT, kind: "check", name: "Certificate", help: "", required: false, price: 250, max: 0, choices: [] },
];
// With a space, which encrypted text never holds: a random "BOB" in it would look like a leak.
const anna: Picks = { [TEXT]: "ANNA K" }, bob: Picks = { [TEXT]: "BOB M", [BOX]: NUT };

const PAIR = (await webcrypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as { publicKey: webcrypto.CryptoKey; privateKey: webcrypto.CryptoKey };
const JWK = await webcrypto.subtle.exportKey("jwk", PAIR.privateKey);
const SEAL = {
  PII_SEAL_PUBLIC_KEY: b64url(new Uint8Array(await webcrypto.subtle.exportKey("raw", PAIR.publicKey))), PII_INDEX_KEY: "test-index-key-0123456789abcdefghijklmnop",
  PII_SEAL_PRIVATE_KEY: JSON.stringify({ kty: "OKP", crv: "X25519", x: JWK.x, d: JWK.d }),
};

let mf: Miniflare;
let db: any;
let invoices: Map<string, Invoice>;
let made = 0;
const app: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  if ((init?.method ?? "GET") === "POST" && url.pathname.endsWith("/invoices")) {
    const id = `INV${++made}`;
    const inv: Invoice = { id, storeId: "teststore", status: "New", additionalStatus: "None", amount: body.amount, currency: body.currency, checkoutLink: `http://127.0.0.1:9911/i/${id}`, metadata: body.metadata };
    invoices.set(id, inv);
    return Response.json(inv);
  }
  const one = url.pathname.match(/\/invoices\/([^/]+)$/);
  if (one && invoices.has(one[1])) return Response.json(invoices.get(one[1]));
  if (url.pathname.endsWith("/invoices")) return Response.json([]);
  return new Response("missing", { status: 404 });
};
const env = () => ({
  DB: db, ...SEAL, PUBLIC_URL: "https://shop.example.com", PASSWORD_PEPPER: "test-pepper-0123456789abcdefghijklmnop", BTCPAY_URL: "http://127.0.0.1:9911", BTCPAY_STORE_ID: "teststore", BTCPAY_API_KEY: "k",
  BTCPAY_WEBHOOK_SECRET: "w", ORDER_LINK_SECRET: "test_order_link_secret_0123456789abcdef", MAIL_FROM: "Shop <shop@example.com>",
}) as unknown as Env;
const S: Settings = { ...DEFAULT_SETTINGS, pos_enabled: 1, pos_country: "PT" };

const offer = (list: Addon[], slug = BAR) => db.prepare("UPDATE products SET addons = ?1 WHERE slug = ?2").bind(JSON.stringify(list), slug).run();
const with_ = (over: Partial<Addon>, id = TEXT) => ADDONS.map((a) => (a.id === id ? { ...a, ...over } : a));
const order = async (id: string) => (await getOrder(db, id))!;
const line = async (id: string, slug = BAR) => (await getLines(db, id)).find((l) => l.slug === slug)!;
const sets = async (id: string) => ((await line(id)).addons ?? []).map((a) => [a.units, a.unitCents, a.texts?.[TEXT] ?? null]);
const everything = async (table: string) => JSON.stringify((await db.prepare(`SELECT * FROM ${table}`).all()).results);

const reserve = async (quantity: number, addons: LineAddons[], over: Partial<Parameters<typeof reserveOrder>[1]> = {}) => {
  const id = createOrderId();
  await reserveOrder(db, {
    id, lines: [{ slug: BAR, quantity, addons }], buyerName: "Test Buyer", buyerEmail: "buyer@example.com", buyerCountry: "Portugal",
    shipping: { name: "Post", quoteCents: 500 }, seal: orderSealKeys(), ...over,
  });
  return id;
};
const pay = async (id: string) => {
  const r = await ensureInvoice(env(), S, await order(id), { shippingCents: 500, fetchImpl: app });
  assert.ok(r.ok, JSON.stringify(r));
  await applyInvoice(env(), S, await order(id), Object.assign(invoices.get(r.invoiceId)!, { status: "Settled" }));
  assert.equal((await order(id)).status, "paid");
};
const change = async (id: string, input: Partial<ChangeInput>) => {
  const full: ChangeInput = { quantities: [], add: [], ...input };
  const q = await quoteChange(db, await order(id), full);
  if (!q.ok) return q;
  return createChange(env(), S, await order(id), { ...full, author: "owner", notify: false, fetchImpl: app, expect: q.quote });
};

before(async () => {
  assert.ok(await initPii(SEAL as never));
  mf = newMiniflare({ modules: true, script: "export default { fetch: () => new Response() }", d1Databases: { DB: "addons" } });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  await seedCatalog(db, true);
  await ensureStockRows(db);
});
after(() => mf.dispose());
beforeEach(async () => {
  invoices = new Map();
  await db.batch([db.prepare("UPDATE stock SET qty = 20"), db.prepare("UPDATE products SET addons = '[]'")]);
  await offer(ADDONS);
});

// ── The rules ────────────────────────────────────────────────────────────
test("what is offered: anything malformed is left out, never sold wrongly", () => {
  assert.deepEqual(parseAddons(JSON.stringify(ADDONS)), ADDONS);
  for (const raw of ["", "{", "{}", "null", '["x"]', '[{"id":"zz","kind":"text","name":"A"}]', `[{"id":"${TEXT}","kind":"file","name":"A"}]`, `[{"id":"${BOX}","kind":"choice","name":"A","choices":[]}]`]) assert.deepEqual(parseAddons(raw), [], raw);
  const [a] = parseAddons(JSON.stringify([{ ...ADDONS[0], price: -5, max: 99999 }]));
  assert.deepEqual([a.price, a.max], [0, 500]);
  assert.equal(parseAddons(JSON.stringify([ADDONS[0], ADDONS[0]])).length, 1);
});

test("answers: only known shapes, in one order, and never a price", () => {
  assert.deepEqual(cleanPicks(undefined), {});
  assert.deepEqual(Object.keys(cleanPicks({ [CERT]: true, [TEXT]: "  a \n b " })!), [TEXT, CERT]);
  assert.equal(cleanPicks({ [TEXT]: "  a \n b " })![TEXT], "a b");
  assert.deepEqual(cleanPicks({ [TEXT]: " ", [CERT]: false }), {});
  for (const bad of [[], "x", { price: 5 }, { [TEXT]: 5 }, { [TEXT]: "x".repeat(1001) }, { [TEXT]: { cents: 0 } }]) assert.equal(cleanPicks(bad), null, JSON.stringify(bad));
});

test("prices come from the product; what is missing, too long or gone is refused by name", async () => {
  const p = (await getProduct(db, BAR))!;
  const r = resolvePicks(p, bob);
  assert.ok(r.ok);
  assert.equal(r.unitCents, 2500);
  assert.deepEqual(r.items.map((i) => [i.name, i.choice ?? null, i.cents, i.text ?? 0]), [["Engraving", null, 1000, 1], ["Box", "Walnut", 1500, 0]]);
  assert.deepEqual(r.texts, { [TEXT]: "BOB M" });
  const no = (picks: Picks, list = ADDONS) => { const x = resolvePicks({ ...p, addonsRaw: JSON.stringify(list) }, picks); return x.ok ? "ok" : `${x.addon} ${x.error}`; };
  assert.match(no({ [TEXT]: "ELEVEN CHAR" }), /aaaa1111 Engraving: at most 10/);
  assert.equal(no({ [TEXT]: "😀".repeat(10) }), "ok");
  assert.match(no({ [BOX]: "ffff0000" }), /no longer offered/);
  assert.match(no({ ffff0000: true }), /no longer offered/);
  assert.match(no({ [CERT]: "yes" }), /isn’t offered/);
  assert.match(no({}, with_({ required: true })), /required/);
});

test("a price in BTC becomes the store currency at the product's rate", () => {
  const r = resolvePicks({ addonsRaw: JSON.stringify([{ ...ADDONS[0], price: 10_000 }]), priceUnit: "btc", perBtc: 5_000_000_00 / 100 }, anna);
  assert.ok(r.ok);
  assert.equal(r.unitCents, Math.round((10_000 * 5_000_000) / 1e6));
});

test("a line: units without answers count, the same answers go together, no more answers than units", async () => {
  const p = (await getProduct(db, BAR))!;
  const r = resolveLine(p, 4, [{ units: 1, picks: anna }, { units: 1, picks: { ...anna } }, { units: 1, picks: bob }, { units: 1, picks: {} }]);
  assert.ok(r.ok);
  assert.deepEqual(r.addons.map((a) => a.units), [2, 1]);
  assert.equal(r.cents, 2 * 1000 + 2500);
  assert.equal(resolveLine(p, 1, [{ units: 2, picks: anna }]).ok, false);
  assert.equal(resolveLine(p, 1, [{ units: 0, picks: anna }]).ok, false);
  const strict = { ...p, addonsRaw: JSON.stringify(with_({ required: true })) };
  assert.equal(resolveLine(strict, 2, [{ units: 1, picks: anna }]).ok, false);
  assert.equal(resolveLine(strict, 1, []).ok, false);
  assert.equal(resolveLine(strict, 1, [{ units: 1, picks: anna }]).ok, true);
});

test("a cart may hold an item twice only when its answers differ", () => {
  const a = { slug: BAR, quantity: 1, picks: anna }, b = { slug: BAR, quantity: 2, picks: bob };
  const m = mergeLines([a, b, { slug: CHIP, quantity: 1, picks: {} }], () => true);
  assert.ok(!("clash" in m));
  assert.deepEqual(m.map((l) => [l.slug, l.quantity, l.addons.length]), [[BAR, 3, 2], [CHIP, 1, 1]]);
  assert.deepEqual(mergeLines([a, { ...a }], () => true), { clash: BAR });
  assert.deepEqual(mergeLines([a, b], () => false), { clash: BAR });
});

// ── An order ─────────────────────────────────────────────────────────────
test("an order records each set, charges for it, and keeps what was typed sealed", async () => {
  const id = await reserve(3, [{ units: 1, picks: anna }, { units: 1, picks: bob }]);
  const l = await line(id), o = await order(id);
  assert.deepEqual([l.line_cents, l.addon_cents, lineTotal(l), o.subtotal_cents, o.total_cents], [17700, 3500, 21200, 21200, 21200]);
  assert.deepEqual(await sets(id), [[1, 1000, "ANNA K"], [1, 2500, "BOB M"]]);
  assert.deepEqual(addonLines(l), ["1 × Engraving: ANNA K (+€10.00)", "1 × Engraving: BOB M (+€10.00), Box: Walnut (+€15.00)"]);
  for (const t of ["orders", "order_lines", "order_line_addons", "cms_order_events"]) assert.doesNotMatch(await everything(t), /ANNA K|BOB M/, t);
  assert.doesNotMatch(JSON.stringify(addonsJson(l.addons!)), /ANNA K|BOB M/);
  assert.equal(addonsJson(l.addons!)[0].items[0].has_text, true);
  // The same again: the pieces without extras too.
  assert.deepEqual(againAddons(l), [{ units: 1, picks: {} }, { units: 1, picks: anna }, { units: 1, picks: bob }]);
});

test("without the key to seal it, a typed text is refused, never stored in the open", async () => {
  await assert.rejects(reserve(1, [{ units: 1, picks: anna }], { seal: null as never }));
  assert.doesNotMatch(await everything("order_line_addons"), /ANNA K/);
});

test("a required add-on can't be left out, and an old price or a removed one is not accepted", async () => {
  await offer(with_({ required: true }));
  await assert.rejects(reserve(1, []), (e) => e instanceof StockError && e.code === "addons");
  const stock = async () => (await db.prepare("SELECT qty FROM stock WHERE slug = ?1").bind(BAR).first()).qty;
  const had = await stock();
  // The product changes between pricing and the write: nothing is reserved.
  let once = true;
  const racing = new Proxy(db, { get: (t, k) => k === "batch" ? async (s: unknown[]) => { if (once) { once = false; await offer(with_({ price: 1 })); } return t.batch(s); } : typeof t[k] === "function" ? t[k].bind(t) : t[k] });
  const id = createOrderId();
  await assert.rejects(reserveOrder(racing, { id, lines: [{ slug: BAR, quantity: 1, addons: [{ units: 1, picks: anna }] }], buyerName: "T", buyerEmail: "race@example.com", buyerCountry: "Portugal", seal: orderSealKeys() }),
    (e) => e instanceof StockError && e.code === "price_changed");
  assert.equal(once, false);
  assert.deepEqual([await stock(), await getOrder(db, id)], [had, null]);
});

test("a line that says nothing of add-ons is refused where one is required, also when it became so meanwhile", async () => {
  await offer(with_({ required: true }));
  const plain = (on: unknown) => reserveOrder(on as never, { id: createOrderId(), lines: [{ slug: BAR, quantity: 1 }], buyerName: "T", buyerEmail: "plain@example.com", buyerCountry: "Portugal", seal: orderSealKeys() });
  await assert.rejects(plain(db), (e) => e instanceof StockError && e.code === "addons");
  await offer([]);
  let once = true;
  const racing = new Proxy(db, { get: (t, k) => k === "batch" ? async (x: unknown[]) => { if (once) { once = false; await offer(with_({ required: true })); } return t.batch(x); } : typeof t[k] === "function" ? t[k].bind(t) : t[k] });
  await assert.rejects(plain(racing), (e) => e instanceof StockError && e.code === "price_changed");
  assert.equal(once, false);
  // A request made before keeps its line when staff edit it.
  await offer([]);
  const id = await reserve(1, []);
  await offer(with_({ required: true }));
  await editReservedOrder(db, id, [{ slug: BAR, quantity: 1 }], orderSealKeys());
  assert.equal((await order(id)).subtotal_cents, 5900);
});

test("a product that had add-ons before it became a gift card can be ordered", async () => {
  await db.prepare("UPDATE products SET gift_card = 1, kind = 'digital' WHERE slug = ?1").bind(BAR).run();
  const id = await reserve(1, [], { shipping: null });
  assert.equal((await order(id)).subtotal_cents, 5900);
  await db.prepare("UPDATE products SET gift_card = 0, kind = 'physical' WHERE slug = ?1").bind(BAR).run();
});

test("an order with a tip and add-ons is invoiced: its amounts add up", async () => {
  const id = await reserve(1, [{ units: 1, picks: anna }], { tip: { cents: 690, maxPct: 20 } });
  const r = await ensureInvoice(env(), S, await order(id), { shippingCents: 500, fetchImpl: app });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(Number(invoices.get(r.invoiceId)!.amount), 80.9);
  // An add-on price changed under it is still caught.
  const o = await order(id), lines = await getLines(db, id);
  assert.equal(checkOrderAmounts(o, lines), null);
  assert.match(String(checkOrderAmounts(o, [{ ...lines[0], addon_cents: 1 }])), /subtotal/);
});

test("discounts lower the product, never an add-on; VAT covers both", async () => {
  const products = [(await getProduct(db, BAR))!];
  await db.prepare("INSERT INTO discounts (method, code, title, type, value_kind, value, starts_at, created_at, updated_at) VALUES ('code', 'ALL100', 'All', 'order', 'percent', 100, 0, 0, 0)").run();
  const picked = await pickDiscounts(db, products, [{ slug: BAR, quantity: 1, addons: [{ units: 1, picks: anna }] }], ["ALL100"], null);
  assert.deepEqual([picked.subtotalCents, picked.goodsCents, picked.discountCents, picked.lineExtras], [6900, 5900, 5900, { [BAR]: 1000 }]);
  const id = await reserve(1, [{ units: 1, picks: anna }], { extraDiscounts: [{ title: "Much", amountCents: 999_999 }] });
  assert.deepEqual([(await order(id)).discount_cents, (await order(id)).total_cents], [5900, 1000]);
  await db.prepare("DELETE FROM discounts").run();
  const t = orderTax({ mode: "exclusive", country: "PT", stdBps: 2300, rates: {}, reverse: false }, [{ slug: BAR, cents: 5900, extraCents: 1000 }], 5900, 0);
  assert.equal(t.vatCents, 230);
});

test("erasing the buyer erases what was typed, on the order and in a change that is waiting", async () => {
  const id = await reserve(1, [{ units: 1, picks: anna }]);
  await pay(id);
  assert.ok((await change(id, { add: [{ slug: BAR, quantity: 1, picks: bob }] })).ok);
  assert.doesNotMatch(await everything("order_edits"), /BOB M|ANNA K/);
  assert.match(JSON.stringify((await db.prepare("SELECT lines FROM order_edits WHERE order_id = ?1").bind(id).first()).lines), /pii\\":\\"/);
  await erasePii(db, id, "owner");
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM order_line_addons WHERE order_id = ?1 AND pii IS NOT NULL").bind(id).first()).n, 0);
  assert.doesNotMatch(JSON.stringify((await db.prepare("SELECT lines FROM order_edits WHERE order_id = ?1").bind(id).first()).lines), /pii\\":\\"/);
  assert.deepEqual(addonLines(await line(id)), ["Engraving: text erased (+€10.00)"]);
  assert.equal(againAddons(await line(id)), null);
  const other = await reserve(1, [{ units: 1, picks: bob }]);
  await db.prepare("UPDATE orders SET status = 'cancelled' WHERE id = ?1").bind(other).run();
  await eraseShippingDetails(db, other, "owner");
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM order_line_addons WHERE order_id = ?1 AND pii IS NOT NULL").bind(other).first()).n, 0);
});

// ── Changing an order ────────────────────────────────────────────────────
test("editing a request: sets stay at their price, more can be added, and none is lost unasked", async () => {
  const id = await reserve(3, [{ units: 1, picks: anna }, { units: 1, picks: bob }]);
  await offer(with_({ price: 2000 }));
  const keys = orderSealKeys();
  await editReservedOrder(db, id, [{ slug: BAR, quantity: 4 }], keys);
  assert.deepEqual([await sets(id), (await order(id)).subtotal_cents], [[[1, 1000, "ANNA K"], [1, 2500, "BOB M"]], 4 * 5900 + 3500]);
  // Fewer pieces than sets: staff have to say which stay.
  await assert.rejects(editReservedOrder(db, id, [{ slug: BAR, quantity: 1 }], keys), /how many/);
  await editReservedOrder(db, id, [{ slug: BAR, quantity: 1, keep: [{ n: 1, units: 0 }, { n: 2, units: 1 }] }], keys);
  assert.deepEqual([await sets(id), (await order(id)).subtotal_cents], [[[1, 2500, "BOB M"]], 5900 + 2500]);
  // One more with a text of its own, at today's price.
  await editReservedOrder(db, id, [{ slug: BAR, quantity: 2, addons: [{ units: 1, picks: anna }] }], keys);
  assert.deepEqual([await sets(id), (await order(id)).subtotal_cents], [[[1, 2500, "BOB M"], [1, 2000, "ANNA K"]], 2 * 5900 + 4500]);
  await offer(with_({ required: true }));
  await assert.rejects(editReservedOrder(db, id, [{ slug: BAR, quantity: 3 }], keys), /filled in/);
});

test("a paid order: another engraving waits for its price, then is on the order; dropping one is owed back", async () => {
  const id = await reserve(1, [{ units: 1, picks: anna }]);
  await pay(id);
  assert.equal(invoiceTotal(await order(id)), 5900 + 1000 + 500);
  const r = await change(id, { add: [{ slug: BAR, quantity: 1, picks: bob }] });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.dueCents, 5900 + 2500);
  assert.match((await changeView(db, id))!.items[0].name, /\(Engraving, Box: Walnut\)/);
  assert.doesNotMatch(await everything("cms_order_events"), /ANNA K|BOB M/);
  assert.deepEqual(await sets(id), [[1, 1000, "ANNA K"]]);
  const inv = [...invoices.values()].at(-1)!;
  await applyInvoice(env(), S, await order(id), Object.assign(inv, { status: "Settled" }));
  assert.deepEqual(await sets(id), [[1, 1000, "ANNA K"], [1, 2500, "BOB M"]]);
  let o = await order(id);
  assert.deepEqual([(await line(id)).quantity, (await line(id)).addon_cents, orderValue(o), invoiceTotal(o)], [2, 3500, 2 * 5900 + 3500 + 500, 2 * 5900 + 3500 + 500]);
  // Same number of pieces, one without its box and text: only money moves.
  const less = await change(id, { quantities: [{ slug: BAR, quantity: 2, keep: [{ n: 1, units: 1 }, { n: 2, units: 0 }] }] });
  assert.ok(less.ok, JSON.stringify(less));
  assert.deepEqual([less.dueCents, less.owedCents, await sets(id)], [0, 2500, [[1, 1000, "ANNA K"]]]);
  o = await order(id);
  assert.equal(orderValue(o), 2 * 5900 + 1000 + 500);
  const same = await change(id, {});
  assert.ok(!same.ok && /Nothing changes/.test(same.error));
});

test("a paid order: a product new to it can come with add-ons, and its required ones are asked for", async () => {
  await offer(with_({ required: true }), CHIP);
  const id = await reserve(1, []);
  await pay(id);
  const no = await change(id, { add: [{ slug: CHIP, quantity: 1 }] });
  assert.ok(!no.ok && /Engraving/.test(no.error), JSON.stringify(no));
  const yes = await change(id, { add: [{ slug: CHIP, quantity: 1, picks: anna }] });
  assert.ok(yes.ok);
  await applyInvoice(env(), S, await order(id), Object.assign([...invoices.values()].at(-1)!, { status: "Settled" }));
  assert.equal((await line(id, CHIP)).addons![0].texts![TEXT], "ANNA K");
});

test("an exchange: the credit is the product's price, and pays for the replacement's extras too", async () => {
  const id = await reserve(1, [{ units: 1, picks: anna }]);
  await pay(id);
  await db.batch([db.prepare("UPDATE orders SET status = 'shipped' WHERE id = ?1").bind(id), db.prepare("UPDATE cms_order_meta SET shipped_at = 1, delivered_at = 1 WHERE order_id = ?1").bind(id)]);
  const req = { returned: [{ slug: BAR, quantity: 1 }], replacement: [{ slug: BAR, quantity: 1, picks: bob }] };
  const q = await quoteExchange(db, S, await order(id), req);
  assert.ok(q.ok, JSON.stringify(q));
  assert.deepEqual([q.quote.returnedCents, q.quote.goodsCents, q.quote.dueCents, q.quote.refundCents], [5900, 8400, 2500, 0]);
  const r = await createExchange(env(), S, await order(id), { ...req, reason: "other", note: "", author: "Staff", owner: true, expect: q.quote, fetchImpl: app });
  assert.ok(r.ok, JSON.stringify(r));
  const o = await order(r.orderId);
  assert.deepEqual([o.subtotal_cents, o.discount_cents, o.total_cents, await sets(o.id)], [8400, 5900, 2500, [[1, 2500, "BOB M"]]]);
  // A cheaper swap: the credit covers the extras as well.
  const q2 = await quoteExchange(db, S, await order(id), { ...req, waive: true });
  assert.ok(!q2.ok || q2.quote.dueCents === 0);
});

// ── Everywhere else an order goes ────────────────────────────────────────
test("webhooks and customs count the add-ons; no program is told what was typed", async () => {
  await createEndpoint(env(), "https://hooks.example.com/x", "order.created", "owner");
  const id = await reserve(2, [{ units: 1, picks: bob }]);
  await emitWebhook(env(), "order.created", id, { fetchImpl: async () => new Response("ok") });
  const body = JSON.parse((await db.prepare("SELECT payload FROM webhook_deliveries ORDER BY created_at DESC LIMIT 1").first()).payload);
  const l = body.data.order?.lines?.[0] ?? body.data.lines?.[0] ?? body.data.items?.[0] ?? body.data.order?.items?.[0];
  assert.equal(l.addon_cents, 2500);
  assert.deepEqual(l.addons[0].items.map((i: any) => i.name), ["Engraving", "Box"]);
  assert.doesNotMatch(JSON.stringify(body), /BOB M/);
  assert.equal(customsValues(await order(id), await getLines(db, id))[BAR], Math.floor((2 * 5900 + 2500) / 2));
});

test("a saved cart keeps the choices in the open and the text sealed, and comes back whole", async () => {
  const lines = [{ slug: BAR, quantity: 1, addons: bob }, { slug: BAR, quantity: 1, addons: anna }];
  assert.equal(await saveCheckout(env(), { token: "t".repeat(40), email: "cart@example.com", name: "C", country: "PT", lines, discountCode: "", customerId: null, at: Date.now() }), "saved");
  const row = (await db.prepare("SELECT * FROM checkouts ORDER BY updated_at DESC LIMIT 1").first()) as CheckoutRow;
  assert.doesNotMatch(JSON.stringify(row), /BOB M|ANNA K/);
  assert.match(row.lines, new RegExp(NUT));
  assert.equal(row.subtotal_cents, 2 * 5900 + 3500);
  assert.deepEqual(savedLines(row, await openCheckoutPii(row)), lines);
  // Its key is gone: the placeholder is never offered as an engraving.
  assert.deepEqual((await priceLines(db, savedLines(row, null))).lines.map((l) => l.available), [false, false]);
  await offer([ADDONS[0]]);
  assert.deepEqual((await priceLines(db, lines)).lines.map((l) => l.available), [false, true]);
});

test("the till: priced with extras, one order per tap, and another text is another sale", async () => {
  const sent = [{ slug: BAR, quantity: 1, picks: anna }, { slug: BAR, quantity: 1, picks: {} as Picks }];
  const make = (rows = sent, expectCents = 12800) => ({ lines: mergeLines(rows, () => true) as any, sent: rows, codes: [], tip: null, note: null, email: null, locationId: null, key: "ab".repeat(16), expectCents });
  const q = await quoteSale(env(), S, make());
  assert.ok(q.ok, JSON.stringify(q));
  assert.deepEqual([q.quote.lines.map((l) => l.lineCents), q.quote.dueCents], [[6900, 5900], 12800]);
  const by = { id: "a1", name: "Ann" };
  const r = await chargeSale(env(), S, make(), by, app);
  assert.ok(r.ok, JSON.stringify(r));
  const again = await chargeSale(env(), S, make(), by, app);
  assert.ok(again.ok && again.order.id === r.order.id);
  const other = await chargeSale(env(), S, make([{ ...sent[0], picks: { [TEXT]: "EVE" } }, sent[1]]), by, app);
  assert.ok(!other.ok && other.code === "already_charged");
  assert.doesNotMatch(await everything("pos_sales"), /ANNA K/);
  assert.deepEqual((await saleView(env(), r.order)).lines[0].extras, ["1 × Engraving: ANNA K (+€10.00)"]);
  await offer(with_({ required: true }));
  const bare = await quoteSale(env(), S, make([sent[1]]));
  assert.ok(!bare.ok && bare.code === "addons");
});

test("a subscription renews with its add-ons at today's price, and pauses when one is gone", async () => {
  const origin = await reserve(1, []);
  await db.prepare("INSERT OR IGNORE INTO cms_customers(id, email, password_hash, email_verified_at, created_at, updated_at) VALUES ('cu1', 'subscriber@example.com', 'x', 1, 0, 0)").run();
  const plan = (await db.prepare("INSERT INTO subscription_plans (product_slug, interval, interval_count, discount_pct, created_at) VALUES (?1, 'month', 1, 10, 0) RETURNING id").bind(BAR).first()).id;
  const make = async () => {
    const id = createSubscriptionId();
    const pii = await sealRow("subscriptions", id, { name: "Sub", address: "1 Road", city: "Lisbon", postalCode: "1000", phone: null, addons: [{ units: 1, picks: anna }] });
    await db.prepare(
      `INSERT INTO subscriptions (id, customer_id, plan_id, item_key, quantity, interval, interval_count, discount_pct, status, pii, country, cycles, next_at, origin_order_id, last_order_id, last_order_at, created_at, updated_at)
       VALUES (?1, 'cu1', ?2, ?3, 1, 'month', 1, 10, 'active', ?4, 'Portugal', 0, ?5, ?6, ?6, 1, 1, 1)`,
    ).bind(id, plan, BAR, pii, Date.now() - 1, origin).run();
    return (await db.prepare("SELECT * FROM subscriptions WHERE id = ?1").bind(id).first()) as Subscription;
  };
  await db.prepare("UPDATE orders SET status = 'paid' WHERE id = ?1").bind(origin).run();
  await offer(with_({ price: 1200 }));
  const sub = await make();
  assert.deepEqual((await withItems(env(), [sub]))[0].extras, ["Engraving: ANNA K (+€12.00)"]);
  await runSubscriptions(env(), S);
  const now = await db.prepare("SELECT status, pause_reason, last_order_id FROM subscriptions WHERE id = ?1").bind(sub.id).first();
  assert.notEqual(now.last_order_id, origin, JSON.stringify(now));
  const o = await order(now.last_order_id);
  assert.deepEqual([o.subtotal_cents, o.discount_cents, await sets(o.id)], [7100, 590, [[1, 1200, "ANNA K"]]]);

  await offer([ADDONS[1]]);
  const gone = await make();
  await runSubscriptions(env(), S);
  assert.equal((await db.prepare("SELECT status FROM subscriptions WHERE id = ?1").bind(gone.id).first()).status, "paused");
  await db.batch([db.prepare("DELETE FROM subscription_orders"), db.prepare("DELETE FROM subscriptions"), db.prepare("DELETE FROM subscription_plans")]);
});

test("an item with a required add-on can't be part of a bundle", async () => {
  await offer(with_({ required: true }), CHIP);
  const no = await saveBundle(db, BAR, [{ key: CHIP, quantity: 1 }]);
  assert.ok(!no.ok && /add-on/.test(no.error), JSON.stringify(no));
});

// ── The form on the product page ─────────────────────────────────────────
test("the form: prices and choices are read, ids stay with what they mean", () => {
  const f = {
    id_0: TEXT, name_0: "Engraving", kind_0: "text", price_0: "12.50", max_0: "15", required_0: "1", id_1: BOX, name_1: "Gift box", kind_1: "choice", choices_1: "Oak\nWalnut = 18.00\n Pine=2",
    id_2: CERT, name_2: "Certificate", kind_2: "check", remove_2: "1", id_3: "", name_3: "", kind_3: "text",
  };
  const r = addonsFromForm(f, "fiat", ADDONS);
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(r.list.map((a) => [a.id, a.name, a.price, a.max, a.required]), [[TEXT, "Engraving", 1250, 15, true], [BOX, "Gift box", 0, 0, false]]);
  assert.deepEqual(r.list[1].choices.map((c) => [c.label, c.price]), [["Oak", 0], ["Walnut", 1800], ["Pine", 200]]);
  assert.deepEqual(r.list[1].choices.slice(0, 2).map((c) => c.id), [OAK, NUT]);
  assert.deepEqual(parseAddons(JSON.stringify(r.list)), r.list);
  // Another kind of question gets another id.
  const k = addonsFromForm({ ...f, kind_0: "check" }, "fiat", ADDONS);
  assert.ok(k.ok && k.list[0].id !== TEXT);
  const error = (over: object, unit: "fiat" | "btc" = "fiat") => { const x = addonsFromForm({ ...f, ...over }, unit, ADDONS); return x.ok ? "" : x.error; };
  assert.match(error({ name_0: "" }), /tick Remove/);
  assert.match(error({ price_0: "abc" }), /enter a price/);
  assert.match(error({ max_0: "0" }), /from 1 to 500/);
  assert.match(error({ choices_1: "" }), /at least one/);
  assert.match(error({ choices_1: "Oak\noak" }), /twice/);
  assert.match(error({ choices_1: "Oak = x" }), /not a choice/);
  assert.match(error({ name_1: "engraving" }), /own name/);
});
