// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** The admin API on orders: what a program can change, what it is refused, and the buyer of one order. */
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import { Hono } from "hono";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { applyMigrations } from "./sql.ts";
import { seedCatalog } from "../src/core/catalog.ts";
import { b64url } from "../src/core/seal.ts";
import { addShipment, listShipments } from "../src/core/shipments.ts";
import { createOrderId, ensureStockRows, reserveOrder } from "../src/core/stock.ts";
import { API_BASE, createToken } from "../src/lib/apiTokens.ts";
import { setLocalRateSource } from "../src/lib/btcRate.ts";
import { eraseShippingDetails, getOrder } from "../src/lib/orders.ts";
import { markDelivered } from "../src/lib/fulfillment.ts";
import { initPii, orderSealKeys, sealOrderPii } from "../src/lib/pii.ts";
import { loadSettings } from "../src/lib/settings.ts";
import adminApi, { API_BUYERS_PER_DAY } from "../src/routes/adminApi.ts";
import type { Env } from "../src/types.ts";

const BAR = "silver-bar-1oz";
let mf: Miniflare, db: any, other = "";
const app = new Hono<any>();
app.use("*", async (c, next) => { c.set("settings", await loadSettings(c.env.DB)); await next(); });
app.route(API_BASE, adminApi);

before(async () => {
  mf = newMiniflare({ modules: true, script: "export default {fetch(){return new Response()}}", d1Databases: ["DB"] });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  await seedCatalog(db);
  await ensureStockRows(db);
  const pair = (await webcrypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as { publicKey: webcrypto.CryptoKey; privateKey: webcrypto.CryptoKey };
  const jwk = await webcrypto.subtle.exportKey("jwk", pair.privateKey);
  await initPii({ PII_SEAL_PUBLIC_KEY: b64url(new Uint8Array(await webcrypto.subtle.exportKey("raw", pair.publicKey))), PII_INDEX_KEY: "test-index-key-0123456789abcdefghijklmnop", PII_SEAL_PRIVATE_KEY: JSON.stringify({ kty: "OKP", crv: "X25519", x: jwk.x, d: jwk.d }) } as unknown as Env);
  setLocalRateSource("http://127.0.0.1:9/");
  await db.prepare("INSERT INTO cms_admins (id, email, password_hash, role, created_at) VALUES ('own', 'own@example.com', 'x', 'owner', 0)").run();
  await db.prepare("INSERT INTO cms_settings (key, value) VALUES ('api_enabled', '1') ON CONFLICT (key) DO UPDATE SET value = '1'").run();
  other = (await db.prepare("SELECT slug FROM products WHERE slug <> ?1 AND kind = 'physical' AND status = 'active' AND options = '[]' LIMIT 1").bind(BAR).first()).slug;
});
after(async () => { setLocalRateSource(null); await mf.dispose(); });
beforeEach(async () => { await db.batch(["api_tokens", "api_token_log", "cms_login_attempts", "cms_activity", "cms_pii_access"].map((t) => db.prepare(`DELETE FROM ${t}`))); await db.prepare("UPDATE stock SET qty = 50").run(); });

const one = async (sql: string, ...a: unknown[]) => (await db.prepare(sql).bind(...a).first()) as any;
const token = async (...scopes: string[]) => { const r = await createToken(db, { name: `t${Math.random()}`, scopes, days: 30, by: "own" }); assert.ok(r.ok); return r.token; };
async function call(method: string, path: string, t: string, body?: unknown) {
  const res = await app.request(`https://shop.example.com${API_BASE}${path}`, { method, headers: { authorization: `Bearer ${t}`, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) }, { DB: db });
  return { status: res.status, body: (await res.json()) as any };
}
async function order(status = "paid", more: Record<string, unknown> = {}) {
  const id = createOrderId();
  await reserveOrder(db, {
    id, lines: [{ slug: BAR, quantity: 2 }, { slug: other, quantity: 1 }], buyerName: "Ann Example", buyerEmail: "ann@example.com", buyerCountry: "Portugal", buyerAddress: "1 Example Street",
    buyerCity: "Lisbon", buyerPostalCode: "1000-001", buyerPhone: "+351 000 000 000", buyerNote: "Ring twice", seal: orderSealKeys(),
  });
  const sets = { status, ...more };
  await db.prepare(`UPDATE orders SET ${Object.keys(sets).map((k, i) => `${k} = ?${i + 2}`).join(", ")} WHERE id = ?1`).bind(id, ...Object.values(sets)).run();
  await db.prepare("INSERT OR IGNORE INTO cms_order_meta (order_id, source, updated_at) VALUES (?1, 'web', 1)").bind(id).run();
  return id;
}
const statusOf = async (id: string) => (await one("SELECT status FROM orders WHERE id = ?1", id)).status;

test("a program ships an order in two parcels; the same parcel sent again is refused", async () => {
  const t = await token("orders:write"), id = await order(), url = `/orders/${id}/parcels`;
  let r = await call("POST", url, t, { carrier: "dhl", tracking_number: " AB 1 ", items: [{ key: BAR, quantity: 1 }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.order.status, r.body.order.parcels.length, r.body.order.parcels[0].items], ["paid", 1, [{ key: BAR, quantity: 1 }]]);
  assert.ok(!JSON.stringify(r.body).includes("AB1"), "no tracking number in the answer: it says where the buyer lives");
  r = await call("POST", url, t, { carrier: "dhl", tracking_number: "AB1", items: [{ key: BAR, quantity: 1 }] });
  assert.equal(r.status, 409);
  assert.match(r.body.message, /on the order already/);
  assert.equal((await call("POST", url, t, { tracking_number: "AB2", items: [{ key: BAR, quantity: 2 }] })).status, 409, "more than what is left");
  r = await call("POST", url, t, { tracking_number: "AB3" });
  assert.deepEqual([r.status, r.body.order.status, r.body.order.parcels.length], [200, "shipped", 2]);
  assert.ok(r.body.order.shipped_at);
  assert.equal((await call("POST", url, t, { tracking_number: "AB4" })).status, 409, "nothing left");
  assert.equal((await one("SELECT tracking_number t FROM cms_order_meta WHERE order_id = ?1", id)).t, "AB3");
  assert.match((await one("SELECT message m FROM cms_order_events WHERE order_id = ?1 AND kind = 'fulfillment' ORDER BY id DESC LIMIT 1", id)).m, /^Shipped with .*AB3/);
  r = await call("POST", `/orders/${id}/delivered`, t);
  assert.ok(r.status === 200 && r.body.order.delivered_at);
  assert.equal((await call("POST", `/orders/${id}/delivered`, t)).status, 200, "twice is once");
});

test("two parcels at the same time never hold more than was ordered, and the last one marks the order shipped", async () => {
  const id = await order(), slugs = [BAR, other], add = (tracking: string, parcel: { slug: string; quantity: number }[]) => addShipment(db, { orderId: id, carrier: "other", tracking, at: 1, by: "x", parcel, slugs });
  // Both were planned while nothing was shipped yet.
  const both = await Promise.all([add("P1", [{ slug: BAR, quantity: 2 }]), add("P2", [{ slug: BAR, quantity: 2 }])]);
  assert.deepEqual(both.map((x) => !!x).sort(), [false, true]);
  assert.equal((await listShipments(db, id)).length, 1, "nothing of the refused one is left");
  assert.equal(await statusOf(id), "paid");
  assert.equal((await add("P3", [{ slug: other, quantity: 1 }]))?.completes, true);
  assert.equal(await statusOf(id), "shipped");
  assert.equal(await add("P4", [{ slug: other, quantity: 1 }]), null, "a shipped order takes no parcel");
});

test("orders that may not leave yet are refused, as in the admin", async () => {
  const t = await token("orders:write"), ship = (id: string) => call("POST", `/orders/${id}/parcels`, t, { tracking_number: "X1" });
  for (const status of ["reserved", "awaiting_payment", "cancelled"]) assert.equal((await ship(await order(status))).status, 409, status);
  const waiting = await ship(await order("paid", { deposit_cents: 100, balance_open: 1 }));
  assert.equal(waiting.status, 409, "the rest of a deposit is not paid");
  const pickup = await order("paid", { shipping_kind: "pickup" });
  assert.equal((await ship(pickup)).status, 409);
  assert.equal((await call("POST", `/orders/${pickup}/out-for-delivery`, t, {})).status, 409);
  const ready = await call("POST", `/orders/${pickup}/ready-for-pickup`, t, { notify: false });
  assert.deepEqual([ready.status, ready.body.order.status], [200, "shipped"]);
  assert.equal((await call("POST", `/orders/${pickup}/ready-for-pickup`, t, {})).status, 409);
  const local = await order("paid", { local_delivery: "" });
  assert.equal((await call("POST", `/orders/${local}/out-for-delivery`, t)).body.order?.status, "shipped");
});

test("cancelling needs the status that was read, and says what happens to the stock", async () => {
  const t = await token("orders:write"), qty = async () => (await one("SELECT qty FROM stock WHERE slug = ?1", BAR)).qty;
  const id = await order("paid"), left = await qty(), url = `/orders/${id}/cancel`;
  assert.equal((await call("POST", url, t, {})).status, 400);
  assert.equal((await call("POST", url, t, { expected_status: "paid" })).status, 400, "restock is asked for");
  const stale = await call("POST", url, t, { expected_status: "awaiting_payment" });
  assert.deepEqual([stale.status, stale.body.status], [409, "paid"], "it was paid meanwhile");
  assert.equal(await statusOf(id), "paid");
  const r = await call("POST", url, t, { expected_status: "paid", restock: true });
  assert.deepEqual([r.status, r.body.order.status, await qty()], [200, "cancelled", left + 2]);
  const open = await order("reserved"), before = await qty();
  assert.equal((await call("POST", `/orders/${open}/cancel`, t, { expected_status: "reserved" })).status, 200);
  assert.equal(await qty(), before + 2, "an unpaid order always gives its stock back");
});

test("tags and notes", async () => {
  const t = await token("orders:write"), id = await order();
  let r = await call("POST", `/orders/${id}/tags`, t, { add: ["Gift", "call back"], remove: ["nothing"] });
  assert.deepEqual(r.body.order.tags, ["call back", "gift"]);
  r = await call("POST", `/orders/${id}/tags`, t, { remove: ["gift"] });
  assert.deepEqual(r.body.order.tags, ["call back"]);
  for (const b of [{}, { add: [] }, { add: ["!!"] }, { add: "gift" }, { add: [1] }, { add: Array(11).fill("a") }]) assert.equal((await call("POST", `/orders/${id}/tags`, t, b)).status, 400, JSON.stringify(b));
  assert.equal((await call("POST", `/orders/${id}/tags`, t, { add: Array.from({ length: 10 }, (_, i) => `a${i}`) })).status, 200);
  assert.equal((await call("POST", `/orders/${id}/tags`, t, { add: Array.from({ length: 10 }, (_, i) => `b${i}`) })).status, 409, "20 at most");
  await call("POST", `/orders/${id}/tags`, t, { add: ["z"] });
  const full = await one("SELECT COUNT(*) n FROM order_tags WHERE order_id = ?1", id);
  assert.equal((await call("POST", `/orders/${id}/tags`, t, { add: Array.from({ length: 10 }, (_, i) => `c${i}`), remove: ["a0"] })).status, 409);
  assert.equal((await one("SELECT COUNT(*) n FROM order_tags WHERE order_id = ?1", id)).n, full.n, "a refused request removes nothing either");
  assert.equal((await call("GET", "/orders?tag=Call%20Back", t)).body.orders.length, 1);
  assert.equal((await call("GET", "/orders?tag=gift", t)).body.orders.length, 0);
  assert.equal((await call("POST", `/orders/${id}/notes`, t, { text: "Packed by <b>robot</b>" })).status, 200);
  const e = await one("SELECT message, author FROM cms_order_events WHERE order_id = ?1 AND kind = 'comment'", id);
  assert.equal(e.message, "Packed by <b>robot</b>");
  assert.match(e.author, /^API “t0/);
  assert.equal((await call("POST", `/orders/${id}/notes`, t, { text: " " })).status, 400);
});

test("wrong requests change nothing", async () => {
  const t = await token("orders:write"), id = await order();
  for (const b of [{}, { tracking_number: "" }, { tracking_number: "x".repeat(41) }, { tracking_number: "<a>" }, { tracking_number: "A", carrier: "nobody" }, { tracking_number: "A", notify: "yes" }, { tracking_number: "A", items: [] }, { tracking_number: "A", items: [{ key: "nope", quantity: 1 }] },
    { tracking_number: "A", items: [{ key: BAR, quantity: 0 }] }, { tracking_number: "A", items: [{ key: BAR, quantity: 1 }, { key: BAR, quantity: 1 }] }, { tracking_number: "A", weight: 1 }]) assert.equal((await call("POST", `/orders/${id}/parcels`, t, b)).status, 400, JSON.stringify(b));
  assert.equal((await call("POST", "/orders/nope/parcels", t, { tracking_number: "A" })).status, 404);
  assert.equal((await listShipments(db, id)).length, 0);
  assert.equal((await one("SELECT COUNT(*) n FROM cms_activity")).n, 0);
  for (const x of ["yesterday", "2027-99-99T99:99:99Z"]) assert.equal((await call("GET", `/orders?created_after=${x}`, t)).status, 400);
  assert.equal((await call("GET", `/orders?created_after=${new Date(Date.now() + 60_000).toISOString()}`, t)).body.orders.length, 0);
});

test("a change is logged first or not made", async () => {
  const t = await token("orders:write"), id = await order();
  await db.prepare("CREATE TRIGGER no_log BEFORE INSERT ON api_token_log BEGIN SELECT RAISE(ABORT, 'log down'); END").run();
  try { assert.equal((await call("POST", `/orders/${id}/parcels`, t, { tracking_number: "A" })).status, 500); } finally { await db.prepare("DROP TRIGGER no_log").run(); }
  assert.equal(await statusOf(id), "paid");
  await call("POST", `/orders/${id}/parcels`, t, { tracking_number: "SECRETNUMBER" });
  const l = await one("SELECT status, change FROM api_token_log ORDER BY id DESC LIMIT 1");
  assert.deepEqual([l.status, l.change], [200, `order ${id}: shipped, 3 items with other`]);
  assert.equal((await one("SELECT what FROM cms_activity ORDER BY id DESC LIMIT 1")).what, l.change);
});

test("answers at checkout: your own token reads all, an app only those to its own questions", async () => {
  const id = createOrderId(), t = await token("buyers:read"), answers = [{ label: "Gift message", value: "For Sam" }, { label: "Insure it", value: "Yes", tick: true as const, app: "app1", ext: "insure" }, { label: "Call me", value: "No", tick: true as const, app: "app2", ext: "insure" }];
  await reserveOrder(db, { id, lines: [{ slug: BAR, quantity: 1 }], buyerName: "Ann Example", buyerEmail: "ann@example.com", buyerCountry: "Portugal", answers, seal: orderSealKeys() });
  const read = async () => (await call("GET", `/orders/${id}/buyer`, t)).body.buyer.answers;
  assert.deepEqual((await read()).map((a: any) => [a.question, a.answer, a.mine]), [["Gift message", "For Sam", false], ["Insure it", true, false], ["Call me", false, false]]);
  await db.prepare("INSERT INTO apps (id, handle, manifest_url, manifest, secret, status, created_by, created_at, updated_at, renew_at) VALUES ('app1', 'ins', 'https://app.example.com/a.json', '{}', 'x', 'on', 'own', 1, 1, 1)").run();
  await db.prepare("UPDATE api_tokens SET app_id = 'app1'").run();
  assert.deepEqual(await read(), [{ id: "insure", mine: true, question: "Insure it", answer: true }]);
  await db.prepare("DELETE FROM api_tokens").run();
  await db.prepare("DELETE FROM apps").run();
});

test("the buyer of an order: its own scope, one at a time, in the access log, with a daily limit", async () => {
  const id = await order(), t = await token("buyers:read");
  assert.equal((await call("GET", `/orders/${id}/buyer`, await token("orders:write"))).status, 403);
  assert.equal((await call("GET", `/orders/${id}`, t)).status, 403, "and it opens nothing else");
  const r = await call("GET", `/orders/${id}/buyer`, t);
  assert.deepEqual(r.body.buyer, { name: "Ann Example", email: "ann@example.com", phone: "+351 000 000 000", company: null, vat_id: null, note: "Ring twice", answers: [], address: { street: "1 Example Street", city: "Lisbon", postal_code: "1000-001", country: "Portugal" }, locker: null });
  const log = await one("SELECT admin, action, subject FROM cms_pii_access");
  assert.deepEqual([log.action, log.subject], ["Read a buyer through the API", id]);
  assert.match(log.admin, /^API token “t0/);
  assert.ok(!(await one("SELECT GROUP_CONCAT(path || COALESCE(change, '')) x FROM api_token_log")).x.includes("Ann"));

  await db.prepare("CREATE TRIGGER no_log BEFORE INSERT ON cms_pii_access BEGIN SELECT RAISE(ABORT, 'log down'); END").run();
  try { const x = await call("GET", `/orders/${id}/buyer`, t); assert.ok(x.status === 500 && !JSON.stringify(x.body).includes("Ann"), "no log, no buyer"); } finally { await db.prepare("DROP TRIGGER no_log").run(); }

  await db.prepare("UPDATE cms_order_meta SET pii_erased_at = 5 WHERE order_id = ?1").bind(id).run();
  assert.equal((await call("GET", `/orders/${id}/buyer`, t)).body.buyer, null);
  const tid = (await one("SELECT id FROM api_tokens WHERE scopes = 'buyers:read'")).id;
  await db.prepare("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?1) INSERT INTO cms_login_attempts (key, at) SELECT ?2, ?3 FROM n").bind(API_BUYERS_PER_DAY, `api:buyers:${tid}`, Date.now()).run();
  assert.equal((await call("GET", `/orders/${await order()}/buyer`, t)).status, 429);
});

test("refunds are read, never made", async () => {
  const t = await token("orders:write"), id = await order();
  await db.prepare("INSERT INTO order_refunds (order_id, amount_cents, currency, pull_payment_id, view_link, note, created_by, created_at) VALUES (?1, 500, 'EUR', 'pp', 'https://pay.example/claim/secret', 'to Ann', 'own', 5)").bind(id).run();
  const r = await call("GET", `/orders/${id}`, t);
  assert.deepEqual([r.body.order.refunded_cents, r.body.order.refunds], [500, [{ amount_cents: 500, method: "bitcoin", created_at: new Date(5).toISOString() }]]);
  assert.ok(!JSON.stringify(r.body).includes("claim"), "the claim link is money");
  assert.equal((await call("POST", `/orders/${id}/refund`, t, { amount_cents: 1 })).status, 404);
  assert.equal((await call("POST", `/orders/${id}/refunds`, t, { amount_cents: 1 })).status, 404);
});

test("delivered: the first of two at once counts, and not on an order that moved on", async () => {
  const id = await order("shipped"), o = (await getOrder(db, id))!, env = { DB: db } as Env;
  assert.deepEqual(await Promise.all([markDelivered(env, o, "a"), markDelivered(env, o, "b")]), [{ ok: true }, { ok: true }]);
  assert.equal((await one("SELECT COUNT(*) n FROM cms_order_events WHERE order_id = ?1 AND message = 'Marked as delivered'", id)).n, 1);
  const gone = await order("shipped"), seen = (await getOrder(db, gone))!;
  await db.prepare("UPDATE orders SET status = 'cancelled' WHERE id = ?1").bind(gone).run();
  assert.equal((await markDelivered(env, seen, "a")).ok, false);
  assert.equal((await one("SELECT delivered_at d FROM cms_order_meta WHERE order_id = ?1", gone)).d, null);
});

test("answers from checkout go with the address when an unpaid order closes; name and email stay a while", async () => {
  const id = await order("cancelled");
  const { pii } = await sealOrderPii(id, { name: "Ann Example", email: "ann@example.com", address: "1 Example Street", city: "Lisbon", postalCode: "1000-001", phone: null, note: null, answers: [{ label: "Gift message", value: "For Kim" }] });
  await db.prepare("UPDATE orders SET buyer_pii = ?2 WHERE id = ?1").bind(id, pii).run();
  assert.equal((await getOrder(db, id))!.buyer_answers?.length, 1);
  await eraseShippingDetails(db, id, "system");
  const o = (await getOrder(db, id))!;
  assert.deepEqual([o.buyer_answers, o.buyer_address, o.buyer_name, o.buyer_email], [null, null, "Ann Example", "ann@example.com"]);
});
