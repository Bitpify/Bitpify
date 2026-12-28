// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Stock in several locations (core/locations.ts, migrations/0073) against a real D1. The failures to avoid: selling a
 * unit twice, losing one, making one, and selling one that can't reach the buyer.
 */
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { loadProducts, seedCatalog } from "../src/core/catalog.ts";
import { readStockFor, saveBundle } from "../src/core/bundles.ts";
import { leftText, lineStockText, loadLocations, orderStockAt } from "../src/core/locations.ts";
import { placeOrder } from "../src/core/placeOrder.ts";
import { applyPlan, exportCsv, planImport } from "../src/core/productCsv.ts";
import { b64url } from "../src/core/seal.ts";
import { createOrderId, editReservedOrder, ensureStockRows, readAllStock, recordReturn, reopenExpiredOrder, reserveOrder, restoreOrder, StockError, type ReserveOrderInput } from "../src/core/stock.ts";
import { ensureInvoice } from "../src/lib/autoInvoice.ts";
import { fillBackorders } from "../src/lib/backorders.ts";
import type { Invoice } from "../src/lib/btcpay.ts";
import { createExchange, quoteExchange, receiveExchange } from "../src/lib/exchanges.ts";
import { addLocation, levelEdits, moveStock, reorderLocation, setLevel, updateLocation, type LocationInput } from "../src/lib/locations.ts";
import { applyChangeInvoice, cancelChange, createChange, pendingChange, quoteChange, type ChangeInput } from "../src/lib/orderEdits.ts";
import { applyInvoice, closeOrder, getLines, getOrder } from "../src/lib/orders.ts";
import { required } from "../src/lib/permissions.ts";
import { initPii } from "../src/lib/pii.ts";
import { DEFAULT_SETTINGS } from "../src/lib/settings.ts";
import type { Env, Settings } from "../src/types.ts";
import { applyMigrations } from "./sql.ts";
import { checkStock } from "./stock-invariant.ts";
import { D1_WORKER, remoteD1 } from "./remote-d1.ts";

const BAR = "silver-bar-1oz";
const CHIP = "gold-chip";
const ROUND = "silver-round";
const SET = "starter-set"; // 2 bars and 1 chip
const PAIR = (await webcrypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as { publicKey: webcrypto.CryptoKey; privateKey: webcrypto.CryptoKey };
const JWK = await webcrypto.subtle.exportKey("jwk", PAIR.privateKey);
const SEAL = { PII_SEAL_PUBLIC_KEY: b64url(new Uint8Array(await webcrypto.subtle.exportKey("raw", PAIR.publicKey))), PII_INDEX_KEY: "test-index-key-0123456789abcdefghijklmnop" };

let mf: Miniflare;
let raw: ReturnType<typeof remoteD1>;
let db: never;
let invoices: Map<string, Invoice>;
let made = 0;

const btc: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  const method = init?.method ?? "GET";
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  const status = url.pathname.match(/\/invoices\/([^/]+)\/status$/);
  if (status) { const inv = invoices.get(status[1])!; inv.status = "Invalid"; return Response.json(inv); }
  if (method === "POST" && url.pathname.endsWith("/invoices")) {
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
  DB: raw, ...SEAL, PUBLIC_URL: "https://shop.example.com", BTCPAY_URL: "http://127.0.0.1:9911", BTCPAY_STORE_ID: "teststore", BTCPAY_API_KEY: "k",
  BTCPAY_WEBHOOK_SECRET: "w", ORDER_LINK_SECRET: "test_order_link_secret_0123456789abcdef", MAIL_FROM: "Shop <shop@example.com>",
}) as unknown as Env;
const S: Settings = { ...DEFAULT_SETTINGS };

const stockOf = async (slug: string) => (await raw.prepare("SELECT qty FROM stock WHERE slug = ?1").bind(slug).first<{ qty: number }>())!.qty;
const level = async (slug: string, at: number) => (await raw.prepare("SELECT qty FROM stock_levels WHERE slug = ?1 AND location_id = ?2").bind(slug, at).first<{ qty: number }>())?.qty ?? 0;
const levels = async (slug: string) => [await level(slug, KYIV), await level(slug, WARSAW), await level(slug, SHOP)];
const held = async (id: string) => (await orderStockAt(db, id)).map((x) => `${x.slug}@${x.name}*${x.qty}`);
const order = async (id: string) => (await getOrder(db, id))!;
const buy = (lines: { slug: string; quantity: number }[], more: Partial<ReserveOrderInput> = {}) =>
  reserveOrder(db, { id: createOrderId(), lines, buyerName: "Test Buyer", buyerEmail: "buyer@example.com", buyerCountry: "Portugal", ...more });
const place = (over: Partial<LocationInput>): LocationInput => ({ name: "Kyiv", country: "UA", shipsTo: [], active: true, online: true, ...over });
/** An order paid through its invoice, so its items can be changed. */
async function paid(lines: { slug: string; quantity: number }[]): Promise<string> {
  const { id } = await buy(lines);
  const r = await ensureInvoice(env(), S, await order(id), { shippingCents: 500, author: "test", fetchImpl: btc });
  assert.ok(r.ok, JSON.stringify(r));
  const inv = [...invoices.values()].at(-1)!;
  inv.status = "Settled";
  await applyInvoice(env(), S, await order(id), inv);
  assert.equal((await order(id)).status, "paid");
  return id;
}
async function change(id: string, input: ChangeInput) {
  const q = await quoteChange(db, await order(id), input);
  if (!q.ok) return q;
  const { dueCents, owedCents, valueCents, seen } = q.quote;
  return createChange(env(), S, await order(id), { ...input, author: "test", expect: { dueCents, owedCents, valueCents, seen }, notify: false, fetchImpl: btc });
}

let KYIV = 0, WARSAW = 0, SHOP = 0;

before(async () => {
  await initPii({ ...SEAL, PII_SEAL_PRIVATE_KEY: JSON.stringify({ kty: "OKP", crv: "X25519", x: JWK.x, d: JWK.d }) } as never);
  mf = newMiniflare({ modules: true, script: D1_WORKER, d1Databases: { DB: "locations" } });
  raw = remoteD1(mf);
  db = raw as never;
  await applyMigrations(db);
  await seedCatalog(db);
  await raw.prepare("INSERT INTO products (slug, name, price_cents, status, created_at, updated_at) VALUES (?1, 'Starter set', 30000, 'active', 0, 0)").bind(SET).run();
});
after(async () => { await mf.dispose(); });

/** Kyiv first and ships everywhere, Warsaw ships to PL and DE, Shop doesn't sell online. All stock starts in Kyiv: 10 of each. */
beforeEach(async () => {
  invoices = new Map();
  for (const t of ["order_stock", "backorder_fills", "order_shipment_items", "order_shipments", "order_returns", "order_refunds", "order_edits", "order_invoices", "order_line_components", "order_lines", "cms_order_events", "cms_order_meta", "orders", "stock_levels", "stock_locations", "bundle_items", "cms_login_attempts"]) await raw.prepare(`DELETE FROM ${t}`).run();
  await raw.prepare("UPDATE products SET status = 'active', kind = 'physical'").run();
  await ensureStockRows(db);
  await raw.prepare("UPDATE stock SET qty = 10, backorder_date = NULL").run();
  assert.ok((await saveBundle(db, SET, [{ key: BAR, quantity: 2 }, { key: CHIP, quantity: 1 }])).ok);
  assert.equal(await addLocation(db, place({})), null);
  assert.equal(await addLocation(db, place({ name: "Warsaw", country: "PL", shipsTo: ["DE", "PL"] })), null);
  assert.equal(await addLocation(db, place({ name: "Shop", online: false })), null);
  [KYIV, WARSAW, SHOP] = (await loadLocations(db)).map((l) => l.id);
});
const stockAt = (slug: string, k: number, w: number, s = 0) => raw.batch([
  raw.prepare("INSERT INTO stock_levels (slug, location_id, qty) VALUES (?1, ?2, ?3) ON CONFLICT DO UPDATE SET qty = excluded.qty").bind(slug, KYIV, k),
  raw.prepare("INSERT INTO stock_levels (slug, location_id, qty) VALUES (?1, ?2, ?3) ON CONFLICT DO UPDATE SET qty = excluded.qty").bind(slug, WARSAW, w),
  raw.prepare("INSERT INTO stock_levels (slug, location_id, qty) VALUES (?1, ?2, ?3) ON CONFLICT DO UPDATE SET qty = excluded.qty").bind(slug, SHOP, s),
]);

// ── Locations ────────────────────────────────────────────────────────────
test("with no locations nothing is recorded and stock is one count; the first location takes it all over", async () => {
  await raw.batch([raw.prepare("DELETE FROM stock_levels"), raw.prepare("DELETE FROM stock_locations"), raw.prepare("UPDATE stock SET qty = 10 WHERE slug <> ?1").bind(SET)]);
  assert.deepEqual(await loadLocations(db), []);
  const before = await buy([{ slug: BAR, quantity: 3 }]);
  assert.equal(await stockOf(BAR), 7);
  for (const t of ["stock_levels", "order_stock", "stock_order"]) assert.equal((await raw.prepare(`SELECT COUNT(*) AS n FROM ${t}`).first<{ n: number }>())!.n, 0, t);
  assert.deepEqual(await orderStockAt(db, before.id), []);
  // Refused while it would leave the online store with nowhere to sell from.
  assert.match((await addLocation(db, place({ online: false })))!, /sell online/);
  assert.deepEqual(await loadLocations(db), []);
  assert.equal(await addLocation(db, place({})), null);
  const [first] = await loadLocations(db);
  assert.deepEqual({ ...first, id: 0 }, { id: 0, name: "Kyiv", country: "UA", active: true, online: true, shipsTo: [] });
  assert.equal(await level(BAR, first.id), 7);
  assert.equal(await stockOf(BAR), 7);
  // Units taken before there were locations come back to the first one.
  await restoreOrder(db, before.id, "cancelled");
  assert.equal(await level(BAR, first.id), 10);
  assert.equal(await stockOf(BAR), 10);
});

test("only active locations that sell online count for the store, and the last one can't be turned off", async () => {
  await stockAt(BAR, 4, 3, 5);
  assert.equal(await stockOf(BAR), 7);
  assert.equal((await readAllStock(db))[SET], 3, "a bundle follows its items");
  assert.equal(await updateLocation(db, WARSAW, place({ name: "Warsaw", active: false })), null);
  assert.equal(await stockOf(BAR), 4);
  assert.equal(await updateLocation(db, SHOP, place({ name: "Shop", online: true })), null);
  assert.equal(await stockOf(BAR), 9);
  assert.equal(await updateLocation(db, SHOP, place({ name: "Shop", online: false })), null);
  assert.match((await updateLocation(db, KYIV, place({ active: false })))!, /At least one/);
  assert.match((await updateLocation(db, KYIV, place({ online: false })))!, /At least one/);
  assert.equal((await loadLocations(db))[0].active, true);
  assert.deepEqual(await levels(BAR), [4, 3, 5], "no unit moved");
  await checkStock(db);
});

test("the admin path needs the store settings permission, moving stock the products one", () => {
  assert.deepEqual(required("/settings/locations"), ["settings"]);
  assert.deepEqual(required("/settings/locations/3/move"), ["settings"]);
  assert.equal(required("/settings/locationsx"), "owner");
  assert.deepEqual(required("/stock/move"), ["products"]);
});

test("counts and moves: conditional, and all or nothing", async () => {
  assert.ok(await moveStock(db, BAR, KYIV, WARSAW, 6));
  assert.deepEqual(await levels(BAR), [4, 6, 0]);
  assert.equal(await stockOf(BAR), 10);
  assert.equal(await moveStock(db, BAR, KYIV, WARSAW, 5), null, "more than it holds");
  assert.deepEqual(await levels(BAR), [4, 6, 0]);
  assert.ok(await moveStock(db, BAR, WARSAW, SHOP, 6));
  assert.equal(await stockOf(BAR), 4, "units moved to the shop leave the online count");
  await assert.rejects(moveStock(db, BAR, KYIV, KYIV, 1));
  await assert.rejects(moveStock(db, BAR, KYIV, WARSAW, -1));
  await assert.rejects(moveStock(db, BAR, KYIV, 999, 1), /FOREIGN KEY/);
  assert.deepEqual(await levels(BAR), [4, 0, 6]);
  // Two moves of the same units: one wins.
  const both = await Promise.all([moveStock(db, BAR, SHOP, KYIV, 4), moveStock(db, BAR, SHOP, WARSAW, 4)]);
  assert.equal(both.filter(Boolean).length, 1);
  assert.equal((await levels(BAR)).reduce((a, b) => a + b), 10);
  // A count is only set while it is the one the page showed.
  await stockAt(BAR, 4, 0);
  await buy([{ slug: BAR, quantity: 1 }]);
  assert.equal((await setLevel(db, BAR, KYIV, 9, 4).run()).meta.changes, 0);
  assert.equal(await level(BAR, KYIV), 3);
  assert.ok((await setLevel(db, BAR, KYIV, 9, 3).run()).meta.changes);
  assert.equal(await stockOf(BAR), 9);
  // Also for a location that never held the item: 0 is what was shown.
  await raw.prepare("DELETE FROM stock_levels WHERE slug = ?1 AND location_id = ?2").bind(CHIP, WARSAW).run();
  assert.equal((await setLevel(db, CHIP, WARSAW, 5, 2).run()).meta.changes, 0);
  assert.ok((await setLevel(db, CHIP, WARSAW, 5, 0).run()).meta.changes);
  assert.equal(await stockOf(CHIP), 15);
  await checkStock(db);
});

test("the inventory form: only changed, valid counts of known items and locations are written", () => {
  const known = new Set([BAR, "ring:0a1b2c3d"]);
  const f = (form: Record<string, unknown>) => levelEdits(form, [{ id: 1 }, { id: 2 }], known);
  assert.deepEqual(f({ [`lv_1_${BAR}`]: "5", [`was_lv_1_${BAR}`]: "4", "lv_2_ring:0a1b2c3d": "0", "was_lv_2_ring:0a1b2c3d": "3" }),
    [{ slug: BAR, locationId: 1, was: 4, qty: 5 }, { slug: "ring:0a1b2c3d", locationId: 2, was: 3, qty: 0 }]);
  for (const [qty, was] of [["4", "4"], ["-1", "4"], ["1.5", "4"], ["100001", "4"], ["", "4"], ["5", ""], ["5", undefined]]) assert.deepEqual(f({ [`lv_1_${BAR}`]: qty, [`was_lv_1_${BAR}`]: was }), [], `${qty}/${was}`);
  assert.deepEqual(f({ [`lv_9_${BAR}`]: "5", [`was_lv_9_${BAR}`]: "4", lv_1_other: "5", was_lv_1_other: "4" }), []);
});

// ── Taking stock ─────────────────────────────────────────────────────────
test("an order ships from one location when one holds all of it, else it is split from the top", async () => {
  await stockAt(BAR, 2, 5);
  await stockAt(CHIP, 9, 5);
  const one = await buy([{ slug: BAR, quantity: 3 }, { slug: CHIP, quantity: 1 }], { buyerCountry: "Germany" });
  assert.deepEqual(await held(one.id), [`${CHIP}@Warsaw*1`, `${BAR}@Warsaw*3`], "Warsaw has it all, though Kyiv comes first");
  const two = await buy([{ slug: BAR, quantity: 2 }, { slug: CHIP, quantity: 1 }], { buyerCountry: "DE" });
  assert.deepEqual(await held(two.id), [`${CHIP}@Kyiv*1`, `${BAR}@Kyiv*2`]);
  await stockAt(BAR, 2, 5);
  const split = await buy([{ slug: BAR, quantity: 6 }], { buyerCountry: "Germany" });
  assert.deepEqual(await held(split.id), [`${BAR}@Kyiv*2`, `${BAR}@Warsaw*4`]);
  await reorderLocation(db, WARSAW, true);
  await restoreOrder(db, split.id, "cancelled");
  assert.deepEqual((await levels(BAR)).slice(0, 2), [2, 5], "back where they came from");
  const again = await buy([{ slug: BAR, quantity: 6 }], { buyerCountry: "Germany" });
  assert.deepEqual(await held(again.id), [`${BAR}@Warsaw*5`, `${BAR}@Kyiv*1`]);
  assert.equal(lineStockText({ slug: BAR }, await orderStockAt(db, again.id)), "Warsaw × 5, Kyiv × 1");
  assert.equal(lineStockText({ slug: CHIP }, await orderStockAt(db, again.id)), null);
  await checkStock(db);
});

test("a buyer is only sold stock that ships to their country", async () => {
  await stockAt(BAR, 2, 5);
  const before = await checkStock(db);
  await assert.rejects(buy([{ slug: BAR, quantity: 3 }]), (e: StockError) => e.code === "unreachable" && e.slug === BAR && /Portugal/.test(e.message));
  await assert.rejects(buy([{ slug: BAR, quantity: 8 }], { buyerCountry: "Germany" }), (e: StockError) => e.code === "unavailable");
  await assert.rejects(buy([{ slug: SET, quantity: 2 }]), (e: StockError) => e.code === "unreachable" && e.slug === SET, "a bundle is named, not its item");
  // A country nobody can place only gets stock that ships everywhere.
  await assert.rejects(buy([{ slug: BAR, quantity: 3 }], { buyerCountry: "Atlantis" }), (e: StockError) => e.code === "unreachable");
  assert.deepEqual(await checkStock(db), before, "refused orders took nothing");
  assert.equal((await raw.prepare("SELECT COUNT(*) AS n FROM orders").first<{ n: number }>())!.n, 0);
  assert.deepEqual(await held((await buy([{ slug: BAR, quantity: 2 }])).id), [`${BAR}@Kyiv*2`]);
  // Pickup and digital items don't ship.
  const pickup = await buy([{ slug: BAR, quantity: 1 }], { shipping: { name: "Pickup", quoteCents: 0, kind: "pickup" } });
  assert.deepEqual(await held(pickup.id), [`${BAR}@Warsaw*1`]);
  await raw.prepare("UPDATE products SET kind = 'digital' WHERE slug = ?1").bind(ROUND).run();
  await stockAt(ROUND, 0, 4);
  assert.deepEqual(await held((await buy([{ slug: ROUND, quantity: 1 }])).id), [`${ROUND}@Warsaw*1`]);
  await checkStock(db);
});

test("the checkout says why: in stock, but not for that country", async () => {
  await stockAt(BAR, 1, 5);
  const send = (country: string, qty: number, backorder?: string) => placeOrder({
    request: new Request("http://shop.test/api/orders", {
      method: "POST", headers: { Origin: "http://shop.test", "Content-Type": "application/json" },
      body: JSON.stringify({
        lines: [{ slug: BAR, qty, ...(backorder ? { backorder } : {}) }], website: "", turnstileToken: "t",
        buyer: { name: "Test Buyer", email: "buyer@example.com", country, address: "1 Main St", city: "Town", postalCode: "10000", phone: "+10000000000" },
        acks: { payInvoicedAmount: true, readPayPage: true, optional: false },
      }),
    }),
    env: env() as never, skipTurnstile: true, autoInvoice: false, fetchImpl: btc,
  });
  const no = await send("Portugal", 3);
  assert.equal(no.status, 409);
  assert.deepEqual(await no.json(), { error: "not_shippable", slug: BAR });
  assert.deepEqual(await (await send("Germany", 7)).json(), { error: "out_of_stock", slug: BAR });
  // On backorder: the buyer is told what is in stock for them, sees the date, and can order.
  await raw.prepare("UPDATE stock SET backorder_date = '2099-01-31' WHERE slug = ?1").bind(BAR).run();
  assert.deepEqual(await (await send("Portugal", 3)).json(), { error: "backorder_changed", slug: BAR, stock: 1, backorder: "2099-01-31" });
  assert.equal((await send("Portugal", 3, "2099-01-31")).status, 201);
  assert.deepEqual(await levels(BAR), [0, 5, 0]);
  await checkStock(db);
});

test("an order sold at one location takes from there only, also when it doesn't sell online", async () => {
  await stockAt(BAR, 4, 0, 5);
  const pos = await buy([{ slug: BAR, quantity: 3 }], { locationId: SHOP });
  assert.deepEqual(await levels(BAR), [4, 0, 2]);
  assert.equal(await stockOf(BAR), 4, "the online count is untouched");
  await assert.rejects(buy([{ slug: BAR, quantity: 3 }], { locationId: SHOP }), (e: StockError) => e.code === "unavailable");
  await assert.rejects(buy([{ slug: BAR, quantity: 1 }], { locationId: 999 }), (e: StockError) => e.code === "invalid");
  // From an online location the online count goes down too. The buyer is there: where it ships to doesn't matter.
  await stockAt(CHIP, 1, 3);
  await buy([{ slug: CHIP, quantity: 2 }], { locationId: WARSAW });
  assert.deepEqual([await levels(CHIP), await stockOf(CHIP)], [[1, 1, 0], 2]);
  // Never on backorder: it is handed over now.
  await raw.prepare("UPDATE stock SET backorder_date = '2099-01-31' WHERE slug = ?1").bind(BAR).run();
  await assert.rejects(buy([{ slug: BAR, quantity: 3 }], { locationId: SHOP }), (e: StockError) => e.code === "unavailable");
  // A bundle takes its items there. Editing, expiring and reopening stay at that location.
  await stockAt(CHIP, 1, 1, 1);
  const set = await buy([{ slug: SET, quantity: 1 }], { locationId: SHOP });
  assert.deepEqual([await level(BAR, SHOP), await level(CHIP, SHOP)], [0, 0]);
  await restoreOrder(db, set.id, "cancelled");
  await editReservedOrder(db, pos.id, [{ slug: BAR, quantity: 5 }]);
  assert.deepEqual(await levels(BAR), [4, 0, 0]);
  await assert.rejects(editReservedOrder(db, pos.id, [{ slug: BAR, quantity: 6 }]), (e: StockError) => e.code === "unavailable");
  await restoreOrder(db, pos.id, "expired");
  assert.deepEqual(await levels(BAR), [4, 0, 5]);
  await reopenExpiredOrder(db, pos.id, { releaseAt: null });
  assert.deepEqual(await levels(BAR), [4, 0, 0]);
  await checkStock(db);
});

test("the location was closed while the sale was sent: nothing is taken", async () => {
  await stockAt(BAR, 4, 0, 5);
  // Turned off between reserveOrder's check and its batch.
  const target = new Proxy(raw, { get: (t, k) => k === "batch" ? async (s: never) => { await t.prepare("UPDATE stock_locations SET active = 0 WHERE id = ?1").bind(SHOP).run(); return t.batch(s); } : (t[k as never] as unknown as () => unknown).bind(t) });
  await assert.rejects(reserveOrder(target as never, { id: createOrderId(), lines: [{ slug: BAR, quantity: 1 }], buyerName: "A", buyerEmail: "a@example.com", buyerCountry: "PT", locationId: SHOP }), (e: StockError) => e.code === "unavailable");
  assert.deepEqual(await levels(BAR), [4, 0, 5]);
});

// ── Giving it back ───────────────────────────────────────────────────────
test("an edit or a reopening says why: in stock, but not for that country", async () => {
  await stockAt(BAR, 3, 5);
  await stockAt(CHIP, 9, 0);
  const { id } = await buy([{ slug: BAR, quantity: 2 }]); // Portugal: only Kyiv ships there
  const before = await checkStock(db);
  const no = (lines: { slug: string; quantity: number }[]) => editReservedOrder(db, id, lines).then(() => assert.fail("must be refused"), (e: StockError) => e);
  const far = await no([{ slug: BAR, quantity: 4 }]);
  assert.equal(far.code, "unreachable");
  assert.equal(far.slug, BAR);
  assert.match(far.message, /ships to Portugal has enough of silver-bar-1oz/);
  assert.equal((await no([{ slug: BAR, quantity: 9 }])).code, "unavailable", "short everywhere, its own 2 included");
  const set = await no([{ slug: SET, quantity: 2 }]);
  assert.deepEqual([set.code, set.slug], ["unreachable", SET], "a bundle is named, not its item");
  assert.deepEqual(await checkStock(db), before, "refused edits moved nothing");
  // Another line waits on backorder, on purpose: the one that was refused is named.
  await stockAt(ROUND, 0, 9);
  await stockAt(CHIP, 1, 9);
  await raw.prepare("UPDATE stock SET backorder_date = '2099-01-31' WHERE slug = ?1").bind(ROUND).run();
  const mixed = await no([{ slug: ROUND, quantity: 3 }, { slug: CHIP, quantity: 4 }]);
  assert.deepEqual([mixed.code, mixed.slug], ["unreachable", CHIP]);
  await stockAt(CHIP, 9, 0);
  await editReservedOrder(db, id, [{ slug: BAR, quantity: 3 }]); // what it holds counts

  // What the edit page shows for this order.
  const near = (await readStockFor(db, id))!;
  assert.deepEqual([near[BAR] ?? 0, near[CHIP], near[SET]], [0, 9, 0]);
  assert.equal(leftText(await stockOf(BAR), near[BAR] ?? 0), "0 more for this buyer, 5 elsewhere");
  assert.equal(leftText(9, near[CHIP]), "9 more in stock");
  assert.equal(leftText(4, null), "4 more in stock");

  // Expired, and Kyiv's units are sold meanwhile.
  await restoreOrder(db, id, "expired");
  await raw.prepare("UPDATE orders SET status = 'expired' WHERE id = ?1").bind(id).run();
  await stockAt(BAR, 1, 5);
  await assert.rejects(reopenExpiredOrder(db, id, { releaseAt: null }), (e: StockError) => e.code === "unreachable" && /Portugal/.test(e.message));
  await stockAt(BAR, 1, 1);
  await assert.rejects(reopenExpiredOrder(db, id, { releaseAt: null }), (e: StockError) => e.code === "unavailable");
  // Pickup doesn't ship, so nothing is out of reach.
  await stockAt(BAR, 0, 5);
  const pickup = await buy([{ slug: BAR, quantity: 1 }], { shipping: { name: "Pickup", quoteCents: 0, kind: "pickup" } });
  assert.equal((await readStockFor(db, pickup.id))![BAR], 4);
  await checkStock(db);
});

test("without locations an edit is simply short of stock", async () => {
  for (const t of ["stock_levels", "stock_locations"]) await raw.prepare(`DELETE FROM ${t}`).run();
  await raw.prepare("UPDATE stock SET qty = 2").run();
  const { id } = await buy([{ slug: BAR, quantity: 1 }]);
  assert.equal(await readStockFor(db, id), null);
  await assert.rejects(editReservedOrder(db, id, [{ slug: BAR, quantity: 3 }]), (e: StockError) => e.code === "unavailable");
});

test("cancel, expiry, edit, reopen and return give units back to where they came from, once", async () => {
  await stockAt(BAR, 2, 5);
  const { id } = await buy([{ slug: BAR, quantity: 4 }], { buyerCountry: "Germany" });
  assert.deepEqual(await levels(BAR), [2, 1, 0]);
  await editReservedOrder(db, id, [{ slug: BAR, quantity: 7 }]);
  assert.deepEqual(await levels(BAR), [0, 0, 0]);
  await editReservedOrder(db, id, [{ slug: BAR, quantity: 1 }]);
  assert.deepEqual(await levels(BAR), [1, 5, 0]);
  await editReservedOrder(db, id, [{ slug: BAR, quantity: 6 }]);
  assert.deepEqual(await levels(BAR), [0, 1, 0]);
  assert.deepEqual((await Promise.all([restoreOrder(db, id, "expired"), restoreOrder(db, id, "cancelled")])).filter((r) => r.restored).length, 1);
  assert.deepEqual(await levels(BAR), [2, 5, 0]);
  await reopenExpiredOrder(db, id, { releaseAt: null }).catch(() => raw.prepare("UPDATE orders SET status = 'expired' WHERE id = ?1").bind(id).run().then(() => reopenExpiredOrder(db, id, { releaseAt: null })));
  assert.deepEqual(await levels(BAR), [0, 1, 0]);
  // The location was turned off meanwhile: its units still go back there, and stay off sale.
  await updateLocation(db, WARSAW, place({ name: "Warsaw", active: false }));
  await raw.prepare("UPDATE orders SET status = 'shipped' WHERE id = ?1").bind(id).run();
  await recordReturn(db, id, { lines: [{ slug: BAR, quantity: 5 }], reason: "other", note: "", restock: true, refundCents: 0, author: "t" });
  assert.deepEqual(await levels(BAR), [1, 5, 0]);
  assert.equal(await stockOf(BAR), 1);
  await recordReturn(db, id, { lines: [{ slug: BAR, quantity: 1 }], reason: "other", note: "", restock: false, refundCents: 0, author: "t" });
  assert.deepEqual(await levels(BAR), [1, 5, 0], "not restocked");
  await checkStock(db);
});

test("paid orders: cancelled with restock, and a bundle returned as its items", async () => {
  await stockAt(BAR, 1, 9);
  const { id } = await buy([{ slug: SET, quantity: 2 }, { slug: BAR, quantity: 1 }], { buyerCountry: "PL" });
  const before = await held(id);
  await raw.prepare("UPDATE orders SET status = 'shipped' WHERE id = ?1").bind(id).run();
  await recordReturn(db, id, { lines: [{ slug: SET, quantity: 1 }], reason: "other", note: "", restock: true, refundCents: 0, author: "t" });
  assert.equal(await stockOf(BAR), 7);
  await checkStock(db);
  const other = await buy([{ slug: SET, quantity: 1 }], { buyerCountry: "PL" });
  await raw.prepare("UPDATE orders SET status = 'paid' WHERE id = ?1").bind(other.id).run();
  assert.equal(await closeOrder(env(), await order(other.id), "cancelled", true, "t"), true);
  assert.deepEqual(await held(other.id), []);
  assert.ok(before.length);
  await checkStock(db);
});

test("a paid order's change takes and gives back at the right locations", async () => {
  await stockAt(BAR, 3, 0);
  await stockAt(CHIP, 2, 0);
  const id = await paid([{ slug: BAR, quantity: 3 }]);
  // More of it: held while the difference is unpaid, then dropped.
  await stockAt(BAR, 1, 4);
  assert.match(((await change(id, { quantities: [{ slug: BAR, quantity: 5 }], add: [] })) as { error: string }).error, /Not enough stock.*can go to this buyer/, "Warsaw doesn't ship to Portugal");
  assert.ok((await change(id, { quantities: [{ slug: BAR, quantity: 4 }], add: [{ slug: CHIP, quantity: 1 }] })).ok);
  assert.deepEqual([await levels(BAR), await level(CHIP, KYIV)], [[0, 4, 0], 1]);
  await checkStock(db, "waiting");
  assert.ok((await cancelChange(env(), S, id, "test", btc)).ok);
  assert.deepEqual([await levels(BAR), await level(CHIP, KYIV)], [[1, 4, 0], 2]);
  await checkStock(db, "dropped");
  // Paid: the order keeps them.
  assert.ok((await change(id, { quantities: [{ slug: BAR, quantity: 4 }], add: [] })).ok);
  const edit = (await pendingChange(db, id))!;
  const inv = invoices.get(edit.invoice_id!)!;
  inv.status = "Settled";
  await Promise.all([applyChangeInvoice(env(), S, edit, inv), applyChangeInvoice(env(), S, edit, inv)]);
  assert.equal((await getLines(db, id))[0].quantity, 4);
  assert.deepEqual(await held(id), [`${BAR}@Kyiv*4`]);
  await checkStock(db, "applied");
  // Less of it, at once.
  assert.ok((await change(id, { quantities: [{ slug: BAR, quantity: 1 }], add: [] })).ok);
  assert.deepEqual(await levels(BAR), [3, 4, 0]);
  await checkStock(db, "reduced");
});

test("a change drops back to the location it took from, not where the rest of the order is", async () => {
  const id = await paid([{ slug: BAR, quantity: 3 }]);
  assert.deepEqual(await held(id), [`${BAR}@Kyiv*3`]);
  await stockAt(BAR, 0, 5);
  await updateLocation(db, WARSAW, place({ name: "Warsaw" }));
  assert.ok((await change(id, { quantities: [{ slug: BAR, quantity: 5 }], add: [] })).ok);
  assert.deepEqual(await levels(BAR), [0, 3, 0]);
  assert.ok((await cancelChange(env(), S, id, "test", btc)).ok);
  assert.deepEqual(await levels(BAR), [0, 5, 0]);
  await checkStock(db);
});

test("an exchange ships from a location that reaches the buyer, and the returned items go back to theirs", async () => {
  await stockAt(BAR, 4, 0);
  const id = await paid([{ slug: BAR, quantity: 2 }]);
  await raw.prepare("UPDATE orders SET status = 'shipped' WHERE id = ?1").bind(id).run();
  await stockAt(CHIP, 0, 5);
  const input = { returned: [{ slug: BAR, quantity: 1 }], replacement: [{ slug: CHIP, quantity: 1 }], waive: true };
  const run = async () => {
    const q = await quoteExchange(db, S, await order(id), input);
    assert.ok(q.ok, JSON.stringify(q));
    return createExchange(env(), S, await order(id), { ...input, reason: "other", note: "", author: "t", owner: true, expect: { dueCents: q.quote.dueCents, creditCents: q.quote.creditCents, seen: q.quote.seen }, fetchImpl: btc });
  };
  const no = await run();
  assert.ok(!no.ok && /ships to/.test(no.error), JSON.stringify(no));
  await stockAt(CHIP, 1, 5);
  assert.ok((await run()).ok);
  assert.deepEqual(await levels(CHIP), [0, 5, 0]);
  const ret = (await raw.prepare("SELECT id FROM order_returns WHERE order_id = ?1").bind(id).first<{ id: number }>())!.id;
  const got = await Promise.all([receiveExchange(db, id, ret, true), receiveExchange(db, id, ret, true)]);
  assert.deepEqual(got.filter(Boolean).length, 1);
  assert.deepEqual(await levels(BAR), [3, 0, 0]);
  await checkStock(db);
});

// ── Backorders ───────────────────────────────────────────────────────────
test("a waiting order is only filled from stock that reaches its buyer, and doesn't hold up the ones behind it", async () => {
  await stockAt(BAR, 0, 0);
  await raw.prepare("UPDATE stock SET backorder_date = '2099-01-31' WHERE slug = ?1").bind(BAR).run();
  const pt = await buy([{ slug: BAR, quantity: 4 }], { buyerCountry: "Portugal" });
  const de = await buy([{ slug: BAR, quantity: 2 }], { buyerCountry: "Germany" });
  const owed = async (id: string) => (await raw.prepare("SELECT backorder_owed AS n FROM order_lines WHERE order_id = ?1").bind(id).first<{ n: number }>())!.n;
  await raw.batch([setLevel(db, BAR, WARSAW, 3, 0)] as never);
  assert.equal(await fillBackorders(db), 2);
  assert.deepEqual([await owed(pt.id), await owed(de.id)], [4, 0]);
  assert.deepEqual(await held(de.id), [`${BAR}@Warsaw*2`]);
  const version = () => raw.prepare("SELECT value FROM cms_settings WHERE key = 'html_cache_version'").first();
  const v = await version();
  assert.equal(await fillBackorders(db), 0, "nothing left that can be filled");
  assert.deepEqual(await version(), v, "so cached pages stay");
  // Moving a unit to where it can ship from fills the one that waited.
  assert.deepEqual(await moveStock(db, BAR, WARSAW, KYIV, 1), { filled: 1 });
  assert.deepEqual([await owed(pt.id), await held(pt.id)], [3, [`${BAR}@Kyiv*1`]]);
  await checkStock(db);
  // Turned off, nothing it still owes is given back.
  await restoreOrder(db, pt.id, "cancelled");
  assert.deepEqual(await levels(BAR), [1, 0, 0]);
  await checkStock(db);
});

test("no backorder for a country no location ships to: that stock could never come", async () => {
  await raw.prepare("UPDATE stock SET backorder_date = '2099-01-31' WHERE slug = ?1").bind(BAR).run();
  await updateLocation(db, KYIV, place({ shipsTo: ["UA"] }));
  await assert.rejects(buy([{ slug: BAR, quantity: 1 }]), (e: StockError) => e.code === "unreachable");
  assert.ok(await buy([{ slug: BAR, quantity: 12 }], { buyerCountry: "UA" }));
  await checkStock(db);
});

test("an order from before locations knows its country once they are set up", async () => {
  await raw.prepare("UPDATE stock SET backorder_date = '2099-01-31' WHERE slug = ?1").bind(BAR).run();
  const { id } = await buy([{ slug: BAR, quantity: 12 }], { buyerCountry: "Germany" });
  await raw.prepare("UPDATE orders SET ship_country = NULL").run();
  await updateLocation(db, WARSAW, place({ name: "Warsaw", shipsTo: ["DE"] }));
  assert.equal((await raw.prepare("SELECT ship_country AS c FROM orders").first<{ c: string }>())!.c, "DE");
  await raw.batch([setLevel(db, BAR, WARSAW, 5, 0)] as never);
  assert.equal(await fillBackorders(db), 2);
  assert.deepEqual(await held(id), [`${BAR}@Kyiv*10`, `${BAR}@Warsaw*2`]);
});

// ── Other writers of stock.qty ───────────────────────────────────────────
test("CSV import, removed variants and new bundles keep both counts in step", async () => {
  await stockAt(BAR, 4, 3, 2);
  const products = await loadProducts(db);
  const existing = new Map(products.map((p) => [p.slug, p]));
  const csv = `handle,title,price,quantity\n${BAR},,,5\nnew-thing,New thing,10.00,8\n`;
  const plan = planImport(csv, existing as never, () => true);
  assert.deepEqual(plan.errors, []);
  const res = await applyPlan(db, plan, existing as never, await readAllStock(db));
  assert.deepEqual([res.failed, res.stockConflicts], [[], []]);
  assert.deepEqual(await levels(BAR), [2, 3, 2], "less: taken from the top");
  assert.equal(await level("new-thing", KYIV), 8, "a new item starts at the first location");
  await raw.prepare("UPDATE stock SET qty = 9 WHERE slug = ?1").bind(BAR).run();
  assert.deepEqual(await levels(BAR), [6, 3, 2], "more: put at the first");
  assert.ok(exportCsv(await loadProducts(db), await readAllStock(db)).includes("new-thing"));
  await checkStock(db);
  assert.ok((await saveBundle(db, "new-thing", [{ key: ROUND, quantity: 1 }])).ok);
  assert.equal((await raw.prepare("SELECT SUM(qty) AS n FROM stock_levels WHERE slug = 'new-thing'").first<{ n: number }>())!.n, 0);
  await raw.batch([raw.prepare("DELETE FROM bundle_items WHERE bundle_slug = 'new-thing'"), raw.prepare("DELETE FROM stock WHERE slug = 'new-thing'"), raw.prepare("DELETE FROM products WHERE slug = 'new-thing'")]);
  assert.equal((await raw.prepare("SELECT COUNT(*) AS n FROM stock_levels WHERE slug = 'new-thing'").first<{ n: number }>())!.n, 0);
  await checkStock(db);
});

test("guards: the database itself refuses a level below zero", async () => {
  await assert.rejects(raw.prepare("UPDATE stock_levels SET qty = -1 WHERE slug = ?1").bind(BAR).run(), /CHECK/);
  await assert.rejects(raw.prepare("INSERT INTO stock_moves (slug, location_id, units) VALUES (?1, ?2, -11)").bind(BAR, KYIV).run(), /out_of_stock/);
  await assert.rejects(raw.prepare("UPDATE stock SET qty = -1 WHERE slug = ?1").bind(BAR).run(), /CHECK/);
  await checkStock(db);
});

// ── Races ────────────────────────────────────────────────────────────────
test("race: concurrent checkouts across locations sell each unit once", async () => {
  await stockAt(BAR, 3, 4, 2);
  await stockAt(CHIP, 9, 9);
  const before = await checkStock(db);
  const tries = Array.from({ length: 24 }, (_, i) => buy(i % 5 === 4 ? [{ slug: SET, quantity: 1 }] : [{ slug: BAR, quantity: 1 + (i % 2) }], {
    buyerCountry: i % 3 ? "Germany" : "Portugal", ...(i % 6 === 5 ? { locationId: SHOP } : {}),
  }).then((o) => o.id, (e: StockError) => { assert.ok(["unavailable", "unreachable"].includes(e.code), e.message); return null; }));
  const ids = (await Promise.all(tries)).filter(Boolean) as string[];
  assert.ok(ids.length > 3 && ids.length < 24);
  assert.deepEqual(await checkStock(db), before);
  // No Portuguese order holds a unit from Warsaw.
  assert.equal((await raw.prepare("SELECT COUNT(*) AS n FROM order_stock t JOIN orders o ON o.id = t.order_id WHERE o.ship_country = 'PT' AND t.location_id = ?1").bind(WARSAW).first<{ n: number }>())!.n, 0);
  await Promise.all(ids.flatMap((id) => [restoreOrder(db, id, "cancelled"), restoreOrder(db, id, "expired")]));
  assert.deepEqual(await levels(BAR), [3, 4, 2], "every unit is back where it was");
  assert.deepEqual(await checkStock(db), before);
});

test("race: checkouts, moves, counts and a location turned off at once", async () => {
  await stockAt(BAR, 6, 6, 6);
  const before = await checkStock(db);
  await Promise.all([
    ...Array.from({ length: 8 }, (_, i) => buy([{ slug: BAR, quantity: 2 }], { buyerCountry: i % 2 ? "DE" : "PT" }).catch((e: StockError) => assert.ok(e instanceof StockError))),
    moveStock(db, BAR, KYIV, WARSAW, 3), moveStock(db, BAR, SHOP, KYIV, 4), moveStock(db, BAR, WARSAW, SHOP, 5),
    updateLocation(db, WARSAW, place({ name: "Warsaw", shipsTo: ["DE"], active: false })),
    updateLocation(db, SHOP, place({ name: "Shop", online: true })),
  ]);
  assert.deepEqual(await checkStock(db), before);
});

// ── Everything, in a random order ────────────────────────────────────────
/** A small seeded generator, so a failure can be repeated: STOCK_SEED=<n>, and STOCK_STEPS=<n> for a longer run. */
function dice(seed: number) {
  let s = seed >>> 0;
  const next = () => { s = (s + 0x6d2b79f5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { int: (n: number) => Math.floor(next() * n), pick: <T>(a: readonly T[]): T => a[Math.floor(next() * a.length)] };
}

for (const seed of process.env.STOCK_SEED ? [Number(process.env.STOCK_SEED)] : [1, 2, 3]) test(`any sequence of operations keeps every unit accounted for (seed ${seed})`, async () => {
  const d = dice(seed);
  const ITEMS = [BAR, CHIP, ROUND];
  await stockAt(BAR, 6, 5, 4);
  await stockAt(CHIP, 3, 8, 2);
  await stockAt(ROUND, 5, 0, 5);
  await raw.prepare("UPDATE stock SET backorder_date = '2099-01-31' WHERE slug = ?1").bind(ROUND).run();
  let { total } = await checkStock(db, "start");
  const orders = async (where: string) => (await raw.prepare(`SELECT id FROM orders WHERE ${where} ORDER BY rowid`).all<{ id: string }>()).results.map((x) => x.id);
  const refused = (e: unknown) => { if (!(e instanceof StockError)) throw e; };
  const lines = () => {
    const keys = [...ITEMS, SET].filter(() => d.int(2));
    return (keys.length ? keys : [BAR]).map((slug) => ({ slug, quantity: 1 + d.int(3) }));
  };
  const buyOne = () => {
    const at = d.pick([null, null, null, null, KYIV, SHOP]);
    return buy(lines(), { buyerCountry: d.pick(["Germany", "Portugal", "Ukraine"]), ...(at ? { locationId: at } : d.int(5) ? {} : { shipping: { name: "Pickup", quoteCents: 0, kind: "pickup" as const } }) });
  };
  const ops: Record<string, () => Promise<unknown>> = {
    buy: () => buyOne().catch(refused),
    rush: () => Promise.all(Array.from({ length: 4 }, () => buyOne().catch(refused))),
    close: async () => { const id = d.pick(await orders("status = 'reserved'")); if (id) await Promise.all([restoreOrder(db, id, d.pick(["cancelled", "expired"] as const)), restoreOrder(db, id, "expired")]); },
    edit: async () => { const id = d.pick(await orders("status = 'reserved'")); if (id) await editReservedOrder(db, id, lines()).catch(refused); },
    reopen: async () => { const id = d.pick(await orders("status = 'expired'")); if (id) await reopenExpiredOrder(db, id, { releaseAt: null }).then(() => raw.prepare("UPDATE orders SET status = 'reserved' WHERE id = ?1").bind(id).run()).catch(refused); },
    pay: async () => { const id = d.pick(await orders("status = 'reserved'")); if (id) await raw.prepare("UPDATE orders SET status = 'paid' WHERE id = ?1").bind(id).run(); },
    invoiced: async () => { await paid([{ slug: d.pick([BAR, CHIP]), quantity: 1 + d.int(3) }]).catch(refused); },
    change: async () => {
      const id = d.pick(await orders("status = 'paid' AND id IN (SELECT order_id FROM cms_order_meta WHERE invoice_total_cents IS NOT NULL)"));
      if (!id) return;
      const l = await getLines(db, id);
      await change(id, { quantities: [{ slug: l[0].slug, quantity: 1 + d.int(4) }], add: l.length < 2 && d.int(2) ? [{ slug: d.pick([BAR, CHIP, SET].filter((k) => k !== l[0].slug)), quantity: 1 }] : [] });
    },
    settle: async () => {
      const e = await raw.prepare("SELECT order_id FROM order_edits WHERE status = 'pending' LIMIT 1").first<{ order_id: string }>();
      const edit = e && await pendingChange(db, e.order_id);
      if (!edit) return;
      if (d.int(2)) { await cancelChange(env(), S, edit.order_id, "t", btc); return; }
      const inv = invoices.get(edit.invoice_id!)!; inv.status = "Settled";
      await applyChangeInvoice(env(), S, edit, inv);
    },
    ship: async () => { const id = d.pick(await orders("status = 'paid' AND id NOT IN (SELECT order_id FROM order_edits WHERE status = 'pending') AND id NOT IN (SELECT order_id FROM order_lines WHERE backorder_owed > 0)")); if (id) await raw.prepare("UPDATE orders SET status = 'shipped' WHERE id = ?1").bind(id).run(); },
    cancelPaid: async () => { const id = d.pick(await orders("status = 'paid' AND id NOT IN (SELECT order_id FROM order_returns)")); if (id) await closeOrder(env(), await order(id), "cancelled", true, "t"); },
    giveBack: async () => {
      const id = d.pick(await orders("status IN ('paid', 'shipped') AND id NOT IN (SELECT order_id FROM order_edits WHERE status = 'pending')"));
      if (!id) return;
      const l = d.pick(await getLines(db, id));
      await recordReturn(db, id, { lines: [{ slug: l.slug, quantity: 1 + d.int(l.quantity) }], reason: "other", note: "", restock: !!d.int(4), refundCents: 0, author: "t" }).catch(refused);
    },
    move: () => { const [a, b] = d.pick([[KYIV, WARSAW], [WARSAW, SHOP], [SHOP, KYIV], [WARSAW, KYIV]]); return moveStock(db, d.pick(ITEMS), a, b, 1 + d.int(3)); },
    count: async () => {
      const slug = d.pick(ITEMS), at = d.pick([KYIV, WARSAW, SHOP]), was = await level(slug, at), to = d.int(8);
      await raw.batch([setLevel(db, slug, at, to, was) as never]);
      total += to - was;
    },
    total: async () => {
      // As the CSV import and the API do: the online count, changed as one number.
      const slug = d.pick(ITEMS), was = await stockOf(slug), to = d.int(12);
      await raw.prepare("UPDATE stock SET qty = ?2 WHERE slug = ?1 AND qty = ?3").bind(slug, to, was).run();
      total += to - was;
    },
    location: async () => {
      const l = d.pick(await loadLocations(db));
      await updateLocation(db, l.id, { ...l, active: !!d.int(4), online: l.id === SHOP ? !d.int(4) : !!d.int(4), shipsTo: d.pick([[], ["DE", "PL"], ["UA"], l.shipsTo]) });
    },
    order: async () => reorderLocation(db, d.pick([KYIV, WARSAW, SHOP]), !!d.int(2)),
    fill: () => fillBackorders(db),
  };
  const names = [...Object.keys(ops), "buy", "buy", "rush", "edit", "invoiced", "change", "settle", "close"];
  const first = Object.keys(ops);
  for (let i = 0; i < Number(process.env.STOCK_STEPS ?? 160); i++) {
    // Each operation once, in a random order, then whatever comes.
    const op = first.length ? first.splice(d.int(first.length), 1)[0] : d.pick(names);
    await ops[op]();
    const now = await checkStock(db, `seed ${seed}, step ${i}, ${op}`);
    assert.equal(now.total, total, `seed ${seed}, step ${i}, ${op}: no unit lost or made`);
  }
  // Close everything still open: what is left with orders is what was sold.
  for (const id of await orders("status = 'reserved'")) await restoreOrder(db, id, "cancelled");
  assert.equal((await checkStock(db, "end")).total, total);
});
