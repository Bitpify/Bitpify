// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import { createHmac, webcrypto } from "node:crypto";
import { after, before, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { b64url } from "../src/core/seal.ts";
import { seedCatalog } from "../src/core/catalog.ts";
import { createOrderId, ensureStockRows, reserveOrder } from "../src/core/stock.ts";
import { checkWebhookUrl, MAX_ATTEMPTS, WEBHOOK_EVENT_NAMES, parseEvents, retryDelay, signWebhook, wantsEvent } from "../src/core/webhooks.ts";
import { createEndpoint, deliverDueWebhooks, emitEvent, emitWebhook, sendTestWebhook } from "../src/lib/webhooks.ts";
import { getOrder, raiseIssue } from "../src/lib/orders.ts";
import { initPii } from "../src/lib/pii.ts";
import type { Env } from "../src/types.ts";
import { applyMigrations } from "./sql.ts";

test("only public https addresses are accepted", () => {
  assert.equal(checkWebhookUrl("https://hooks.example.com/bitpify"), null);
  for (const bad of ["http://hooks.example.com/x", "https://localhost/x", "https://127.0.0.1/x", "https://10.0.0.5/x", "https://[::1]/x", "https://printer.local/x", "https://user:pw@hooks.example.com/x", "https://hooks.example.com:8443/x", "https://intranet/x", "nonsense"]) {
    assert.notEqual(checkWebhookUrl(bad), null, bad);
  }
});

test("events: none or all ticked means everything; unknown names are dropped", () => {
  assert.equal(parseEvents(undefined), "*");
  assert.equal(parseEvents(["order.paid", "nope"]), "order.paid");
  assert.equal(parseEvents(["order.paid", "order.shipped"]), "order.paid,order.shipped");
  assert.ok(wantsEvent("*", "order.paid") && wantsEvent("order.paid,order.shipped", "order.shipped") && !wantsEvent("order.paid", "order.shipped"));
});

test("the signature is the hex HMAC-SHA256 of 't.body'", async () => {
  const sig = await signWebhook("whsec_x", 1700000000, '{"a":1}');
  assert.equal(sig, `t=1700000000,v1=${createHmac("sha256", "whsec_x").update('1700000000.{"a":1}').digest("hex")}`);
});

test("retries back off and stop after the last attempt", () => {
  assert.equal(retryDelay(1), 60_000);
  assert.equal(retryDelay(5), 12 * 3600_000);
  assert.equal(retryDelay(MAX_ATTEMPTS), null);
  assert.equal(retryDelay(0), null);
});

const SEAL_PAIR = (await webcrypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as { publicKey: webcrypto.CryptoKey; privateKey: webcrypto.CryptoKey };
const SEAL_JWK = await webcrypto.subtle.exportKey("jwk", SEAL_PAIR.privateKey);
const SEAL = {
  PII_SEAL_PUBLIC_KEY: b64url(new Uint8Array(await webcrypto.subtle.exportKey("raw", SEAL_PAIR.publicKey))),
  PII_INDEX_KEY: "test-index-key-0123456789abcdefghijklmnop",
};
const PRIVATE = JSON.stringify({ kty: "OKP", crv: "X25519", x: SEAL_JWK.x, d: SEAL_JWK.d });
let mf: Miniflare;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;
const PEPPER = "test-pepper-0123456789abcdefghijklmnop";
const env = () => ({ DB: db, PASSWORD_PEPPER: PEPPER }) as unknown as Env;
type Call = { url: string; headers: Record<string, string>; body: string; redirect?: string };
let calls: Call[] = [];
let answer: () => Response | Promise<Response> = () => new Response("ok", { status: 200 });
const fake = (async (url: any, init: any) => { calls.push({ url: String(url), headers: init.headers, body: init.body, redirect: init.redirect }); return answer(); }) as typeof fetch;

before(async () => {
  mf = newMiniflare({ modules: true, script: `export default { async fetch() { return new Response("ok"); } }`, d1Databases: { DB: "webhooks" }, d1Persist: false });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  await seedCatalog(db);
  await ensureStockRows(db);
  await db.prepare("UPDATE stock SET qty = 1000").run();
  await initPii({ ...SEAL, PII_SEAL_PRIVATE_KEY: PRIVATE } as Env);
});
after(async () => { await mf.dispose(); });

async function order() {
  const id = createOrderId();
  await reserveOrder(db, { id, lines: [{ slug: "silver-bar-1oz", quantity: 2 }], buyerName: "Ada Lovelace", buyerEmail: "ada@example.com", buyerCountry: "Portugal", buyerAddress: "1 Rua Augusta", buyerCity: "Lisbon", buyerPostalCode: "1100", buyerPhone: "+351000000", buyerNote: "secret note", ackPayInvoiced: true, ackReadPayPage: true, status: "reserved" });
  return id;
}
const reset = async () => { calls = []; answer = () => new Response("ok", { status: 200 }); await db.prepare("DELETE FROM webhook_deliveries").run(); await db.prepare("DELETE FROM webhook_endpoints").run(); };

test("an event is signed, delivered once, carries no buyer data, and is not followed through redirects", async () => {
  await reset();
  const ep = await createEndpoint(env(), "https://hooks.example.com/a", "*", "owner@example.com");
  const id = await order();
  await emitWebhook(env(), "order.paid", id);
  assert.equal(calls.length, 0, "without a waitUntil the cron delivers");
  assert.equal(await deliverDueWebhooks(env(), Date.now(), fake), 1);
  assert.equal(await deliverDueWebhooks(env(), Date.now(), fake), 0, "nothing is sent twice");
  assert.equal(calls.length, 1);
  const c = calls[0];
  assert.equal(c.url, "https://hooks.example.com/a");
  assert.equal(c.redirect, "manual");
  assert.equal(c.headers["bitpify-event"], "order.paid");
  const [t, v1] = c.headers["bitpify-signature"].split(",");
  assert.equal(v1, `v1=${createHmac("sha256", ep.secret).update(`${t.slice(2)}.${c.body}`).digest("hex")}`);
  const body = JSON.parse(c.body);
  assert.equal(body.type, "order.paid");
  assert.deepEqual(body.data.order.items, [{ sku: "silver-bar-1oz", quantity: 2, unit_price_cents: body.data.order.items[0].unit_price_cents }]);
  for (const secret of ["Ada", "Lovelace", "ada@example.com", "Rua Augusta", "+351", "secret note", "Lisbon"]) assert.ok(!c.body.includes(secret), `no ${secret} in the payload`);
  const row = await db.prepare("SELECT status, attempts FROM webhook_deliveries").first<{ status: string; attempts: number }>();
  assert.deepEqual([row!.status, row!.attempts], ["ok", 1]);
});

test("the stored secret is sealed, and only endpoints that want the event get it", async () => {
  await reset();
  const a = await createEndpoint(env(), "https://hooks.example.com/a", "order.shipped", "o");
  await createEndpoint(env(), "https://hooks.example.com/b", "*", "o");
  const stored = await db.prepare("SELECT secret FROM webhook_endpoints WHERE id = ?1").bind(a.id).first<{ secret: string }>();
  assert.ok(!stored!.secret.includes(a.secret) && a.secret.startsWith("whsec_"));
  const id = await order();
  await emitWebhook(env(), "order.paid", id);
  await deliverDueWebhooks(env(), Date.now(), fake);
  assert.deepEqual(calls.map((c) => c.url), ["https://hooks.example.com/b"]);
});

test("a failing receiver is retried with backoff, then marked failed", async () => {
  await reset();
  await createEndpoint(env(), "https://hooks.example.com/a", "*", "o");
  answer = () => new Response("nope", { status: 500 });
  await emitWebhook(env(), "order.created", await order());
  let t = Date.now();
  await deliverDueWebhooks(env(), t, fake);
  let row = await db.prepare("SELECT status, attempts, next_at, last_code FROM webhook_deliveries").first<any>();
  assert.deepEqual([row.status, row.attempts, row.last_code], ["pending", 1, 500]);
  assert.ok(row.next_at >= t + 60_000 - 1000 && row.next_at <= t + 60_000 + 1000);
  assert.equal(await deliverDueWebhooks(env(), t + 30_000, fake), 0, "not before the delay");
  for (let i = 0; i < MAX_ATTEMPTS - 1; i++) { t += 13 * 3600_000; await deliverDueWebhooks(env(), t, fake); }
  row = await db.prepare("SELECT status, attempts FROM webhook_deliveries").first<any>();
  assert.deepEqual([row.status, row.attempts], ["failed", MAX_ATTEMPTS]);
  assert.equal(calls.length, MAX_ATTEMPTS);
});

test("a switched-off or removed endpoint fails its queued deliveries instead of sending", async () => {
  await reset();
  const ep = await createEndpoint(env(), "https://hooks.example.com/a", "*", "o");
  await emitWebhook(env(), "order.paid", await order());
  await db.prepare("UPDATE webhook_endpoints SET enabled = 0 WHERE id = ?1").bind(ep.id).run();
  await deliverDueWebhooks(env(), Date.now(), fake);
  assert.equal(calls.length, 0);
  assert.equal((await db.prepare("SELECT status FROM webhook_deliveries").first<any>()).status, "failed");
  await emitWebhook(env(), "order.paid", await order());
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM webhook_deliveries").first<any>()).n, 1, "a disabled endpoint gets nothing new");
});

test("an immediate attempt happens when a waitUntil is available", async () => {
  await reset();
  await createEndpoint(env(), "https://hooks.example.com/a", "*", "o");
  const pending: Promise<unknown>[] = [];
  await emitWebhook(env(), "order.refunded", await order(), { ctx: { waitUntil: (p) => { pending.push(p); } }, extra: { refund: { amount_cents: 500, currency: "EUR" } }, fetchImpl: fake });
  await Promise.all(pending);
  assert.equal(calls.length, 1);
  assert.equal(JSON.parse(calls[0].body).data.refund.amount_cents, 500);
});

test("a test ping reports the receiver's answer, and old deliveries are pruned", async () => {
  await reset();
  const ep = await createEndpoint(env(), "https://hooks.example.com/a", "*", "o");
  assert.deepEqual(await sendTestWebhook(env(), ep.id, fake), { ok: true, code: 200, error: "" });
  answer = () => new Response("", { status: 410 });
  assert.equal((await sendTestWebhook(env(), ep.id, fake))!.ok, false);
  assert.equal(await sendTestWebhook(env(), "missing", fake), null);
  await db.prepare("UPDATE webhook_deliveries SET created_at = 1").run();
  await deliverDueWebhooks(env(), Date.now(), fake);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM webhook_deliveries").first<any>()).n, 0);
});

test("an endpoint that opted in gets the buyer's email, signed, and the email is never stored", async () => {
  await reset();
  const plain = await createEndpoint(env(), "https://hooks.example.com/plain", "*", "o");
  const withBuyer = await createEndpoint(env(), "https://hooks.example.com/buyer", "*", "o", { includeBuyer: true });
  const id = await order();
  await emitWebhook(env(), "order.paid", id);
  assert.equal(await deliverDueWebhooks(env(), Date.now(), fake), 2);
  const plainCall = calls.find((c) => c.url.endsWith("/plain"))!;
  const buyerCall = calls.find((c) => c.url.endsWith("/buyer"))!;
  assert.equal(JSON.parse(plainCall.body).data.buyer, undefined, "off by default");
  assert.ok(!plainCall.body.includes("ada@example.com"));
  const body = JSON.parse(buyerCall.body);
  assert.deepEqual(body.data.buyer, { email: "ada@example.com" });
  assert.equal(body.data.order.id, id);
  for (const secret of ["Ada", "Lovelace", "Rua Augusta", "+351", "secret note", "Lisbon"]) assert.ok(!buyerCall.body.includes(secret), `no ${secret} in the payload`);
  const [t, v1] = buyerCall.headers["bitpify-signature"].split(",");
  assert.equal(v1, `v1=${createHmac("sha256", withBuyer.secret).update(`${t.slice(2)}.${buyerCall.body}`).digest("hex")}`, "the signature covers the email too");
  assert.ok(plain.secret !== withBuyer.secret);
  const stored = await db.prepare("SELECT payload FROM webhook_deliveries").all<{ payload: string }>();
  assert.equal(stored.results.length, 2);
  for (const r of stored.results) assert.ok(!r.payload.includes("ada@example.com") && !r.payload.includes('"buyer"'), "the stored delivery holds no buyer data");
});

test("after the buyer's details are erased the event still goes out, with a null email", async () => {
  await reset();
  await createEndpoint(env(), "https://hooks.example.com/buyer", "*", "o", { includeBuyer: true });
  const id = await order();
  await emitWebhook(env(), "order.shipped", id);
  await db.prepare("UPDATE orders SET buyer_email = '[erased]', buyer_pii = NULL WHERE id = ?1").bind(id).run();
  await deliverDueWebhooks(env(), Date.now(), fake);
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(calls[0].body).data.buyer, { email: null });
});

test("a retry rebuilds the body and signs it again, and a test ping never carries a buyer", async () => {
  await reset();
  const ep = await createEndpoint(env(), "https://hooks.example.com/buyer", "*", "o", { includeBuyer: true });
  const id = await order();
  await emitWebhook(env(), "order.paid", id);
  answer = () => new Response("nope", { status: 500 });
  await deliverDueWebhooks(env(), Date.now(), fake);
  answer = () => new Response("ok", { status: 200 });
  await deliverDueWebhooks(env(), Date.now() + 2 * 60_000, fake);
  assert.equal(calls.length, 2);
  assert.deepEqual(JSON.parse(calls[1].body).data.buyer, { email: "ada@example.com" });
  await sendTestWebhook(env(), ep.id, fake);
  assert.equal(JSON.parse(calls[2].body).data.buyer, undefined);
});

test("the new events are known, and can be picked one by one", () => {
  for (const e of ["payment_issue.opened", "subscription.started", "subscription.cancelled", "review.submitted"]) assert.ok(WEBHOOK_EVENT_NAMES.includes(e as never), e);
  assert.equal(parseEvents(["review.submitted"]), "review.submitted");
  assert.ok(wantsEvent("review.submitted", "review.submitted") && !wantsEvent("review.submitted", "order.paid"));
});

test("an event that is not about an order is queued only for endpoints that want it, and never gets the buyer's email", async () => {
  await reset();
  await createEndpoint(env(), "https://hooks.example.com/all", "*", "o", { includeBuyer: true });
  await createEndpoint(env(), "https://hooks.example.com/orders", "order.paid", "o");
  await emitEvent(env(), "review.submitted", { review: { id: "r1", product: "silver-bar-1oz", rating: 5, verified: true, updated: false } });
  assert.equal(await deliverDueWebhooks(env(), Date.now(), fake), 1);
  assert.deepEqual(calls.map((c) => c.url), ["https://hooks.example.com/all"]);
  const body = JSON.parse(calls[0].body);
  assert.equal(body.type, "review.submitted");
  assert.deepEqual(body.data, { review: { id: "r1", product: "silver-bar-1oz", rating: 5, verified: true, updated: false } });
  assert.equal(calls[0].headers["bitpify-event"], "review.submitted");
  assert.ok(!calls[0].body.includes("buyer"), "an opted-in endpoint still gets no email on a non-order event");
});

test("a payment issue queues payment_issue.opened once, with the kind and the order's usual fields", async () => {
  await reset();
  await createEndpoint(env(), "https://hooks.example.com/a", "payment_issue.opened", "o");
  const id = await order();
  const o = (await getOrder(db, id))!;
  await raiseIssue(env(), o, "late", "INV1");
  await raiseIssue(env(), (await getOrder(db, id))!, "late", "INV1"); // the same issue again: recorded once
  assert.equal(await deliverDueWebhooks(env(), Date.now(), fake), 1);
  const body = JSON.parse(calls[0].body);
  assert.equal(body.type, "payment_issue.opened");
  assert.deepEqual(body.data.issue, { kind: "late" });
  assert.equal(body.data.order.id, id);
  for (const secret of ["Ada", "Lovelace", "ada@example.com", "Rua Augusta", "Lisbon", "INV1"]) assert.ok(!calls[0].body.includes(secret), `no ${secret} in the payload`);
});
