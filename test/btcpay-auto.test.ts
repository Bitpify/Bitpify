// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { after, afterEach, before, beforeEach, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { b64url } from "../src/core/seal.ts";
import { placeOrder } from "../src/core/placeOrder.ts";
import { autoInvoiceEnabled, expiryReleasePolicy, paymentPolicy } from "../src/core/paymentPolicy.ts";
import { seedCatalog } from "../src/core/catalog.ts";
import { ensureStockRows } from "../src/core/stock.ts";
import { createOrderId, reserveOrder } from "../src/core/stock.ts";
import {
  AUTO_INVOICE_MAX_ATTEMPTS,
  ensureInvoice,
  issueStaffInvoice,
  invoiceIssueToken,
  releaseInvoicesPastGrace,
  retryAutoInvoices,
} from "../src/lib/autoInvoice.ts";
import { getInvoice, isBtcpayCheckoutUrl, markInvoiceInvalid, type Invoice } from "../src/lib/btcpay.ts";
import { handleBtcpayWebhook } from "../src/lib/btcpayWebhook.ts";
import { hmacSha256Hex } from "../src/lib/crypto.ts";
import { applyInvoice, erasePii, eraseShippingDetails, getLines, getOrder } from "../src/lib/orders.ts";
import { needsAddress, reopenBlocked, reopenOrder } from "../src/lib/reopen.ts";
import { acceptUnderpayment, issueActions, refundIssue, resolveIssue } from "../src/lib/issues.ts";
import { initPii } from "../src/lib/pii.ts";
import { runRetention } from "../src/lib/retention.ts";
import { DEFAULT_RESERVED_EXPIRY_HOURS, DEFAULT_SETTINGS } from "../src/lib/settings.ts";
import type { Env } from "../src/types.ts";
import { applyMigrations } from "./sql.ts";

const WHITE = "silver-bar-1oz";
const TOPIC = "https://ntfy.example.test/shop-topic";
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

class FakeBtcpay {
  invoices = new Map<string, Invoice>();
  posts = 0;
  bodies: unknown[] = [];
  down = false;
  invalidateDown = false;
  invalidations: Array<{ id: string; url: string; body: { status?: string } }> = [];
  refunds: Array<{ invoice: string; body: Record<string, unknown> }> = [];
  fetch: typeof fetch = async (input, init) => {
    if (this.down) return new Response("unavailable", { status: 503 });
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const refundPath = url.pathname.match(/\/invoices\/([^/]+)\/refund$/);
    if (refundPath && method === "POST") {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      this.refunds.push({ invoice: decodeURIComponent(refundPath[1]!), body });
      const id = `PP${this.refunds.length}`;
      return Response.json({ id, viewLink: `http://127.0.0.1:9911/pp/${id}` });
    }
    const statusPath = url.pathname.match(/\/invoices\/([^/]+)\/status$/);
    if (statusPath && method === "POST") {
      const id = decodeURIComponent(statusPath[1]!);
      const body = JSON.parse(String(init?.body ?? "{}")) as { status?: string };
      this.invalidations.push({ id, url: url.pathname, body });
      if (this.invalidateDown) return new Response("unavailable", { status: 503 });
      const inv = this.invoices.get(id);
      if (!inv) return new Response("missing", { status: 404 });
      if (body.status !== "Invalid") return new Response("bad", { status: 400 });
      if (inv.status === "Settled" || inv.status === "Processing") return new Response("no", { status: 409 });
      inv.status = "Invalid";
      return Response.json(inv);
    }
    if (method === "POST" && url.pathname.endsWith("/invoices")) {
      this.posts++;
      const body = JSON.parse(String(init?.body ?? "{}"));
      this.bodies.push(body);
      const id = `INV${this.posts}`;
      const inv: Invoice = {
        id,
        storeId: "teststore",
        status: "New",
        additionalStatus: "None",
        amount: body.amount,
        currency: body.currency,
        checkoutLink: `http://127.0.0.1:9911/i/${id}`,
        metadata: body.metadata ?? {},
      };
      this.invoices.set(id, inv);
      return Response.json(inv);
    }
    const one = url.pathname.match(/\/invoices\/([^/]+)$/);
    if (one && method === "GET") {
      const inv = this.invoices.get(decodeURIComponent(one[1]!));
      return inv ? Response.json(inv) : new Response("missing", { status: 404 });
    }
    if (url.pathname.endsWith("/invoices") && method === "GET") {
      const orderId = url.searchParams.get("orderId");
      const rows = [...this.invoices.values()].filter((inv) => !orderId || inv.metadata?.orderId === orderId);
      return Response.json(rows);
    }
    return new Response("no", { status: 404 });
  };
}

let btc: FakeBtcpay;

function testEnv(extra: Partial<Env> = {}): Env {
  return {
    DB: db,
    PUBLIC_URL: "https://shop.example.com",
    BTCPAY_URL: "http://127.0.0.1:9911",
    BTCPAY_STORE_ID: "teststore",
    BTCPAY_API_KEY: "testkey",
    BTCPAY_WEBHOOK_SECRET: "whsec_test",
    ORDER_LINK_SECRET: "test_order_link_secret_0123456789abcdef",
    MAIL_FROM: "Shop <shop@example.com>",
    ...extra,
  } as Env;
}

async function reserve() {
  const id = createOrderId();
  await reserveOrder(db, {
    id,
    lines: [{ slug: WHITE, quantity: 1 }],
    buyerName: "Ada Lovelace",
    buyerEmail: "ada@example.com",
    buyerCountry: "Portugal",
    buyerAddress: "1 Rua Augusta",
    buyerCity: "Lisbon",
    buyerPostalCode: "1100",
    buyerPhone: "+351000000",
    buyerNote: null,
    ackPayInvoiced: true,
    ackReadPayPage: true,
    status: "reserved",
  });
  return (await getOrder(db, id))!;
}

async function qty(): Promise<number> {
  const row = await db.prepare("SELECT qty FROM stock WHERE slug = ?1").bind(WHITE).first<{ qty: number }>();
  return Number(row?.qty ?? 0);
}

async function paidEvents(orderId: string): Promise<number> {
  const row = await db.prepare("SELECT COUNT(*) AS n FROM cms_order_events WHERE order_id = ?1 AND message LIKE 'Payment confirmed%'")
    .bind(orderId).first<{ n: number }>();
  return Number(row?.n ?? 0);
}

async function signed(payload: unknown, secret = "whsec_test") {
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  const raw = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const mac = await hmacSha256Hex(secret, raw);
  return { raw, sig: `sha256=${mac}` };
}

async function postWebhook(orderId: string, invoiceId: string, sig?: string) {
  const payload = { deliveryId: `d-${invoiceId}-${Math.random()}`, type: "InvoiceSettled", storeId: "teststore", invoiceId };
  const signedBody = await signed(payload);
  return handleBtcpayWebhook({
    env: testEnv(),
    settings: DEFAULT_SETTINGS,
    raw: signedBody.raw,
    signature: sig ?? signedBody.sig,
    fetchImpl: btc.fetch,
  });
}

before(async () => {
  mf = newMiniflare({
    modules: true,
    script: `export default { async fetch() { return new Response("ok"); } }`,
    d1Databases: { DB: "btcpay-auto" },
    d1Persist: false,
  });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  await seedCatalog(db);
  await ensureStockRows(db);
  await initPii({ ...SEAL, PII_SEAL_PRIVATE_KEY: PRIVATE } as Env);
});

after(async () => {
  await mf.dispose();
});

beforeEach(async () => {
  btc = new FakeBtcpay();
  await db.batch([
    db.prepare("DELETE FROM cms_order_events"),
    db.prepare("DELETE FROM order_invoices"),
    db.prepare("DELETE FROM cms_webhook_deliveries"),
    db.prepare("DELETE FROM order_lines"),
    db.prepare("DELETE FROM cms_order_meta"),
    db.prepare("DELETE FROM orders"),
    db.prepare("DELETE FROM cms_login_attempts"),
    db.prepare("UPDATE stock SET qty = 14 WHERE slug = ?1").bind(WHITE),
  ]);
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

test("checkout invoice policy defaults on, and stock is released an hour after expiry", () => {
  assert.equal(autoInvoiceEnabled(), true);
  assert.equal(expiryReleasePolicy().release, true);
  assert.equal(expiryReleasePolicy().graceMs, 60 * 60_000);
  assert.equal(autoInvoiceEnabled({ ...paymentPolicy, autoInvoice: false }), false);
  assert.equal(expiryReleasePolicy({ ...paymentPolicy, expiryStock: "hold" }).release, false);
  assert.equal(expiryReleasePolicy({ ...paymentPolicy, expiryGraceMinutes: 0 }).graceMs, 0);
  assert.equal(isBtcpayCheckoutUrl("http://127.0.0.1:9911", "http://localhost:9911/i/INV1"), true);
  assert.equal(isBtcpayCheckoutUrl("https://btcpay.example.com", "https://btcpay.example.com/i/INV1"), true);
  assert.equal(isBtcpayCheckoutUrl("https://btcpay.example.com", "https://evil.example/i/INV1"), false);
  assert.equal(isBtcpayCheckoutUrl("https://btcpay.example.com", "javascript:alert(1)"), false);
});

test("checkout creates one BTCPay invoice and returns its checkout URL", async () => {
  const response = await placeOrder({
    request: post({ lines: [{ slug: WHITE, qty: 1 }] }),
    env: { ...SEAL, ...testEnv() },
    skipTurnstile: true,
    fetchImpl: btc.fetch,
  });
  assert.equal(response.status, 201);
  const body = await response.json() as { orderId: string; receiptToken: string; checkoutUrl?: string };
  assert.match(body.receiptToken, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(body.checkoutUrl, "http://127.0.0.1:9911/i/INV1");
  const order = await getOrder(db, body.orderId);
  assert.equal(order?.status, "awaiting_payment");
  assert.equal(order?.btcpay_invoice_id, "INV1");
  assert.equal(await qty(), 13);
  assert.equal(btc.posts, 1);
  const sent = JSON.stringify(btc.bodies);
  assert.match(sent, new RegExp(body.orderId));
  assert.equal(sent.includes("ada@"), false);
  assert.equal(sent.includes("Lovelace"), false);
  assert.equal(sent.includes("Rua"), false);
  const meta = (btc.bodies[0] as { metadata: { orderId: string; issueToken: string } }).metadata;
  assert.equal(meta.orderId, body.orderId);
  assert.match(meta.issueToken, /^[0-9a-f]{32}$/);
  assert.equal((btc.bodies[0] as { amount: string }).amount, "59.00");

  const again = await ensureInvoice(testEnv(), DEFAULT_SETTINGS, order!, { shippingCents: 0, fetchImpl: btc.fetch, author: "retry" });
  assert.equal(again.ok, true);
  assert.equal(again.ok && again.created, false);
  assert.equal(again.ok && again.invoiceId, "INV1");
  assert.equal(btc.posts, 1);
});

test("a quoted shipping amount is included, and a parallel create still posts once", async () => {
  const order = await reserve();
  const [a, b] = await Promise.all([
    ensureInvoice(testEnv(), DEFAULT_SETTINGS, order, { shippingCents: 300, fetchImpl: btc.fetch, author: "a" }),
    ensureInvoice(testEnv(), DEFAULT_SETTINGS, order, { shippingCents: 300, fetchImpl: btc.fetch, author: "b" }),
  ]);
  assert.equal(btc.posts, 1);
  const ids = [a, b].flatMap((r) => r.ok ? [r.invoiceId] : []);
  assert.equal(new Set(ids).size, 1);
  if (a.ok === false && a.pending) {
    const third = await ensureInvoice(testEnv(), DEFAULT_SETTINGS, (await getOrder(db, order.id))!, { shippingCents: 300, fetchImpl: btc.fetch });
    assert.equal(third.ok && third.invoiceId, ids[0]);
    assert.equal(btc.posts, 1);
  }
  const saved = await getOrder(db, order.id);
  assert.equal(saved?.invoice_total_cents, order.total_cents + 300);
  assert.equal((btc.bodies[0] as { amount: string }).amount, ((order.total_cents + 300) / 100).toFixed(2));
});

test("a retry adopts an invoice this shop already created and ignores any other", async () => {
  const order = await reserve();
  const token = await invoiceIssueToken(testEnv().ORDER_LINK_SECRET, order.id);
  const ours: Invoice = {
    id: "PRE", storeId: "teststore", status: "New", additionalStatus: "None",
    amount: (order.total_cents / 100).toFixed(2), currency: "EUR",
    checkoutLink: "http://127.0.0.1:9911/i/PRE",
    metadata: { orderId: order.id, issueToken: token },
  };
  btc.invoices.set("PRE", ours);
  btc.invoices.set("CHEAP", { ...ours, id: "CHEAP", amount: "0.01", checkoutLink: "http://127.0.0.1:9911/i/CHEAP" });
  btc.invoices.set("FOREIGN", { ...ours, id: "FOREIGN", metadata: { orderId: order.id }, checkoutLink: "http://127.0.0.1:9911/i/FOREIGN" });
  const result = await ensureInvoice(testEnv(), DEFAULT_SETTINGS, order, { shippingCents: 0, fetchImpl: btc.fetch, author: "retry" });
  assert.equal(result.ok && result.invoiceId, "PRE");
  assert.equal(result.ok && result.created, false);
  assert.equal(btc.posts, 0);
  assert.equal((await getOrder(db, order.id))?.btcpay_invoice_id, "PRE");
});

test("an invoice with our token but the wrong amount is not adopted", async () => {
  const order = await reserve();
  const token = await invoiceIssueToken(testEnv().ORDER_LINK_SECRET, order.id);
  btc.invoices.set("CHEAP", {
    id: "CHEAP", storeId: "teststore", status: "New", additionalStatus: "None",
    amount: "0.01", currency: "EUR", checkoutLink: "http://127.0.0.1:9911/i/CHEAP",
    metadata: { orderId: order.id, issueToken: token },
  });
  const result = await ensureInvoice(testEnv(), DEFAULT_SETTINGS, order, { shippingCents: 0, fetchImpl: btc.fetch, author: "retry" });
  assert.equal(result.ok, true);
  assert.notEqual(result.ok && result.invoiceId, "CHEAP");
  assert.equal(btc.posts, 1);
});

test("with the flag off, checkout does not call BTCPay and stays on the manual flow", async () => {
  const response = await placeOrder({
    request: post({ lines: [{ slug: WHITE, qty: 1 }], buyer: { email: "off@example.com" } }),
    env: { ...SEAL, ...testEnv() },
    skipTurnstile: true,
    fetchImpl: btc.fetch,
    autoInvoice: false,
  });
  const body = await response.json() as { orderId?: string; receiptToken?: string; checkoutUrl?: string };
  assert.equal(response.status, 201);
  assert.equal(body.checkoutUrl, undefined);
  assert.ok(body.receiptToken);
  assert.equal((await getOrder(db, body.orderId!))?.status, "reserved");
  assert.equal(btc.posts, 0);
  assert.equal(await qty(), 13);
});

test("BTCPay down keeps the reservation, alerts staff, and a later retry creates one invoice", async () => {
  btc.down = true;
  const alerts: Array<{ title: string; body: string }> = [];
  globalThis.fetch = async (_input, init) => {
    const headers = new Headers(init?.headers);
    alerts.push({ title: headers.get("Title") ?? "", body: String(init?.body ?? "") });
    return new Response("ok");
  };
  const response = await placeOrder({
    request: post({ lines: [{ slug: WHITE, qty: 1 }], buyer: { email: "down@example.com" } }),
    env: { ...SEAL, ...testEnv(), NTFY_TOPIC_URL: TOPIC },
    skipTurnstile: true,
    fetchImpl: async (input, init) => {
      const url = String(input);
      if (url.startsWith(TOPIC)) return new Response("ok");
      return btc.fetch(input, init);
    },
  });
  const body = await response.json() as { orderId: string; receiptToken: string; checkoutUrl?: string };
  assert.equal(response.status, 201);
  assert.equal(body.checkoutUrl, undefined);
  assert.ok(body.receiptToken);
  const order = await getOrder(db, body.orderId);
  assert.equal(order?.status, "reserved");
  assert.equal(order?.btcpay_invoice_id, null);
  assert.equal(await qty(), 13);
  assert.equal(btc.posts, 0);
  assert.equal(alerts.length, 1);
  assert.match(alerts[0]!.title, /Invoice failed/);
  assert.match(alerts[0]!.body, new RegExp(body.orderId));
  assert.equal(alerts[0]!.body.includes("down@"), false);
  assert.equal(alerts[0]!.body.includes("Lovelace"), false);
  const row = await db.prepare("SELECT invoice_attempts AS n, invoice_next_at AS at FROM cms_order_meta WHERE order_id = ?1")
    .bind(body.orderId).first<{ n: number; at: number }>();
  assert.equal(row?.n, 1);
  assert.ok((row?.at ?? 0) > Date.now());

  btc.down = false;
  const early = await retryAutoInvoices(testEnv(), DEFAULT_SETTINGS, { nowMs: Date.now(), fetchImpl: btc.fetch });
  assert.equal(early.attempted, 0);
  const later = await retryAutoInvoices(testEnv(), DEFAULT_SETTINGS, { nowMs: row!.at, fetchImpl: btc.fetch });
  assert.equal(later.invoiced, 1);
  assert.equal(btc.posts, 1);
  assert.equal((await getOrder(db, body.orderId))?.status, "awaiting_payment");
  assert.equal((await getOrder(db, body.orderId))?.btcpay_invoice_id, "INV1");
});

test("automatic retries stop after five attempts and alert again on the last", async () => {
  btc.down = true;
  const alerts: string[] = [];
  globalThis.fetch = async (_input, init) => {
    alerts.push(new Headers(init?.headers).get("Title") ?? "");
    return new Response("ok");
  };
  const order = await reserve();
  let nowMs = 1_700_000_000_000;
  const first = await ensureInvoice(testEnv({ NTFY_TOPIC_URL: TOPIC }), DEFAULT_SETTINGS, order, { shippingCents: 0, fetchImpl: btc.fetch, nowMs, author: "checkout" });
  assert.equal(first.ok, false);
  for (let i = 0; i < 4; i++) {
    const row = await db.prepare("SELECT invoice_next_at AS at FROM cms_order_meta WHERE order_id = ?1").bind(order.id).first<{ at: number }>();
    assert.ok(row?.at);
    const tooSoon = await retryAutoInvoices(testEnv({ NTFY_TOPIC_URL: TOPIC }), DEFAULT_SETTINGS, { nowMs: row!.at - 1, fetchImpl: btc.fetch });
    assert.equal(tooSoon.attempted, 0);
    nowMs = row!.at;
    const due = await retryAutoInvoices(testEnv({ NTFY_TOPIC_URL: TOPIC }), DEFAULT_SETTINGS, { nowMs, fetchImpl: btc.fetch });
    assert.equal(due.attempted, 1);
    assert.equal(due.invoiced, 0);
  }
  const row = await db.prepare("SELECT invoice_attempts AS n, invoice_next_at AS at FROM cms_order_meta WHERE order_id = ?1")
    .bind(order.id).first<{ n: number; at: number | null }>();
  assert.equal(row?.n, AUTO_INVOICE_MAX_ATTEMPTS);
  assert.equal(row?.at, null);
  const stopped = await retryAutoInvoices(testEnv({ NTFY_TOPIC_URL: TOPIC }), DEFAULT_SETTINGS, { nowMs: nowMs + 86_400_000, fetchImpl: btc.fetch });
  assert.equal(stopped.attempted, 0);
  assert.equal(btc.posts, 0);
  assert.equal((await getOrder(db, order.id))?.status, "reserved");
  assert.equal(await qty(), 13);
  assert.deepEqual(alerts, [
    `Invoice failed ${order.id}`,
    `Invoice failed ${order.id}`,
  ]);
});

test("orders approved by hand: a failed invoice alerts without promising a retry, and none is planned", async () => {
  const was = paymentPolicy.autoInvoice;
  paymentPolicy.autoInvoice = false;
  try {
    btc.down = true;
    const alerts: string[] = [];
    globalThis.fetch = async (_input, init) => {
      alerts.push(String(init?.body ?? ""));
      return new Response("ok");
    };
    const env = testEnv({ NTFY_TOPIC_URL: TOPIC });
    const order = await reserve();
    await assert.rejects(issueStaffInvoice(env, DEFAULT_SETTINGS, order, 4200, { email: true, author: "owner", fetchImpl: btc.fetch }), /503/);
    assert.equal(alerts.length, 1);
    assert.match(alerts[0]!, /did not create an invoice\. Nothing is retried by itself, because you approve orders by hand\. Open the order and try again in a few minutes\. The buyer has not been sent an invoice yet\./);
    assert.doesNotMatch(alerts[0]!, /scheduled|attempt 1 of/);
    const row = await db.prepare("SELECT invoice_attempts AS n, invoice_next_at AS at FROM cms_order_meta WHERE order_id = ?1").bind(order.id).first<{ n: number; at: number | null }>();
    assert.deepEqual({ ...row }, { n: 1, at: null });

    // Switching automatic invoices on later must not send this order an invoice nobody approved.
    btc.down = false;
    paymentPolicy.autoInvoice = true;
    assert.equal((await retryAutoInvoices(env, DEFAULT_SETTINGS, { nowMs: Date.now() + 86_400_000, fetchImpl: btc.fetch })).attempted, 0);
    paymentPolicy.autoInvoice = false;

    // Approving it again works.
    const sent = await issueStaffInvoice(env, DEFAULT_SETTINGS, (await getOrder(db, order.id))!, 4200, { email: false, author: "owner", fetchImpl: btc.fetch });
    assert.equal(sent.status, "awaiting_payment");
    assert.equal(btc.posts, 1);
  } finally {
    paymentPolicy.autoInvoice = was;
  }
});

test("webhook: processing then settled marks the order paid once, a duplicate does not repeat it, a bad signature is ignored", async () => {
  const order = await reserve();
  const created = await ensureInvoice(testEnv(), DEFAULT_SETTINGS, order, { shippingCents: 0, fetchImpl: btc.fetch, author: "checkout" });
  assert.equal(created.ok, true);
  const invoiceId = created.ok ? created.invoiceId : "";
  const inv = btc.invoices.get(invoiceId)!;

  const forged = await signed({ deliveryId: "forged", type: "InvoiceSettled", storeId: "teststore", invoiceId });
  const bad = await handleBtcpayWebhook({
    env: testEnv(), settings: DEFAULT_SETTINGS, raw: forged.raw, signature: "sha256=deadbeef", fetchImpl: btc.fetch,
  });
  assert.equal(bad.status, 401);
  assert.equal((await getOrder(db, order.id))?.status, "awaiting_payment");

  inv.status = "Processing";
  const processing = await postWebhook(order.id, invoiceId);
  assert.equal(processing.status, 200);
  let fresh = (await getOrder(db, order.id))!;
  assert.equal(fresh.status, "awaiting_payment");
  assert.equal(fresh.flag, "processing");
  assert.equal(await qty(), 13);

  inv.status = "New";
  const stale = await postWebhook(order.id, invoiceId);
  assert.equal(stale.status, 200);
  assert.equal((await getOrder(db, order.id))?.status, "awaiting_payment");

  inv.status = "Settled";
  const payload = { deliveryId: "same-delivery", type: "InvoiceSettled", storeId: "teststore", invoiceId };
  const body = await signed(payload);
  const first = await handleBtcpayWebhook({ env: testEnv(), settings: DEFAULT_SETTINGS, raw: body.raw, signature: body.sig, fetchImpl: btc.fetch });
  const second = await handleBtcpayWebhook({ env: testEnv(), settings: DEFAULT_SETTINGS, raw: body.raw, signature: body.sig, fetchImpl: btc.fetch });
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  fresh = (await getOrder(db, order.id))!;
  assert.equal(fresh.status, "paid");
  assert.equal(fresh.flag, "");
  assert.equal(await paidEvents(order.id), 1);
  assert.equal(await qty(), 13);

  inv.status = "Expired";
  const afterPaid = await postWebhook(order.id, invoiceId);
  assert.equal(afterPaid.status, 200);
  fresh = (await getOrder(db, order.id))!;
  assert.equal(fresh.status, "paid");
  assert.equal(await qty(), 13);
});

test("an expired invoice releases stock after the grace, once, and a later payment does not mark it paid", async () => {
  const order = await reserve();
  const created = await ensureInvoice(testEnv(), DEFAULT_SETTINGS, order, { shippingCents: 0, fetchImpl: btc.fetch, author: "checkout" });
  const invoiceId = created.ok ? created.invoiceId : "";
  const inv = btc.invoices.get(invoiceId)!;
  inv.status = "Expired";
  inv.additionalStatus = "None";
  const res = await postWebhook(order.id, invoiceId);
  assert.equal(res.status, 200);
  let fresh = (await getOrder(db, order.id))!;
  assert.equal(fresh.status, "awaiting_payment");
  assert.equal(fresh.flag, "invoice_expired");
  assert.equal(await qty(), 13);
  assert.ok((fresh.stock_release_at ?? 0) > Date.now());

  const duplicate = await postWebhook(order.id, invoiceId);
  assert.equal(duplicate.status, 200);
  fresh = (await getOrder(db, order.id))!;
  const deadline = fresh.stock_release_at!;
  assert.equal(await qty(), 13);

  assert.equal(await releaseInvoicesPastGrace(testEnv(), deadline - 1), 0);
  assert.equal(await releaseInvoicesPastGrace(testEnv(), deadline), 1);
  assert.equal(await releaseInvoicesPastGrace(testEnv(), deadline), 0);
  fresh = (await getOrder(db, order.id))!;
  assert.equal(fresh.status, "expired");
  assert.equal(await qty(), 14);

  inv.status = "Settled";
  inv.additionalStatus = "PaidLate";
  const late = await postWebhook(order.id, invoiceId);
  assert.equal(late.status, 200);
  fresh = (await getOrder(db, order.id))!;
  assert.equal(fresh.status, "expired");
  assert.equal(fresh.flag, "needs_attention");
  assert.equal(await qty(), 14);
  assert.equal(await paidEvents(order.id), 0);
});

const NO_ADDRESS = { address: "", city: "", postalCode: "", phone: "", locker: "" };
const reopen = async (id: string, address = NO_ADDRESS) => reopenOrder(testEnv(), (await getOrder(db, id))!, { author: "Staff", address });
/** The order's invoice runs out unpaid and the grace passes: the order is expired and its stock is back on sale. */
async function runOut(id: string) {
  const inv = btc.invoices.get((await getOrder(db, id))!.btcpay_invoice_id!)!;
  inv.status = "Expired";
  await postWebhook(id, inv.id);
  assert.equal(await releaseInvoicesPastGrace(testEnv(), (await getOrder(db, id))!.stock_release_at!), 1);
  assert.equal((await getOrder(db, id))!.status, "expired");
}
async function expiredOrder() {
  const o = await reserve();
  assert.equal((await ensureInvoice(testEnv(), DEFAULT_SETTINGS, o, { shippingCents: 4200, fetchImpl: btc.fetch, author: "Staff" })).ok, true);
  await runOut(o.id);
  return o.id;
}
const staffInvoice = async (id: string) => issueStaffInvoice(testEnv(), DEFAULT_SETTINGS, (await getOrder(db, id))!, 4200, { email: false, author: "Staff", fetchImpl: btc.fetch });

test("an expired order can be reopened with a new invoice, more than once, and then paid", async () => {
  const id = await expiredOrder();
  assert.equal(await qty(), 14);
  await db.prepare("UPDATE cms_order_meta SET reminder_sent_at = 1 WHERE order_id = ?1").bind(id).run();

  const opened = await reopen(id);
  assert.equal(opened.ok, true);
  assert.equal(await qty(), 13, "the stock is held again");
  assert.equal((await reopen(id)).ok, false, "a second click changes nothing");
  assert.equal(await qty(), 13);
  const second = await staffInvoice(id);
  assert.equal(second.status, "awaiting_payment");
  assert.equal(second.btcpay_invoice_id, "INV2");
  assert.equal(second.flag, "");
  assert.equal(second.stock_release_at, null);
  assert.equal(second.shipping_cents, 4200);
  const reminder = () => db.prepare("SELECT reminder_sent_at AS at FROM cms_order_meta WHERE order_id = ?1").bind(id).first<{ at: number | null }>();
  assert.equal((await reminder())?.at, null, "the new invoice gets its own reminder");

  // Unopened again: the third invoice is a new one, not the dead first one that has the same amount and token.
  await runOut(id);
  assert.equal(await qty(), 14);
  assert.equal((await reopen(id)).ok, true);
  const third = await staffInvoice(id);
  assert.equal(third.btcpay_invoice_id, "INV3");
  btc.invoices.get("INV3")!.status = "Settled";
  await postWebhook(id, "INV3");
  assert.equal((await getOrder(db, id))!.status, "paid");
  assert.equal(await paidEvents(id), 1);
  assert.equal(await qty(), 13);
});

test("a second new invoice inside the grace does not pick up the dead first one, and resets the reminder", async () => {
  const o = await reserve();
  await ensureInvoice(testEnv(), DEFAULT_SETTINGS, o, { shippingCents: 4200, fetchImpl: btc.fetch });
  for (const next of ["INV2", "INV3"]) {
    const inv = btc.invoices.get((await getOrder(db, o.id))!.btcpay_invoice_id!)!;
    inv.status = "Expired";
    await postWebhook(o.id, inv.id);
    await db.prepare("UPDATE cms_order_meta SET reminder_sent_at = 1 WHERE order_id = ?1").bind(o.id).run();
    assert.equal((await staffInvoice(o.id)).btcpay_invoice_id, next);
    assert.equal((await db.prepare("SELECT reminder_sent_at AS at FROM cms_order_meta WHERE order_id = ?1").bind(o.id).first<{ at: number | null }>())?.at, null);
  }
});

test("reopening needs the stock: when it is sold meanwhile, nothing changes", async () => {
  const id = await expiredOrder();
  await db.prepare("UPDATE stock SET qty = 0 WHERE slug = ?1").bind(WHITE).run();
  const r = await reopen(id);
  assert.equal(r.ok, false);
  assert.match(r.ok ? "" : r.error, /Not enough stock.*silver-bar-1oz/);
  assert.equal((await getOrder(db, id))!.status, "expired");
  assert.equal(await qty(), 0);
});

test("reopened but no invoice (payment app down): the order can be tried again, and closes again after the grace", async () => {
  const id = await expiredOrder();
  assert.equal((await reopen(id)).ok, true);
  btc.down = true;
  await assert.rejects(staffInvoice(id));
  const o = (await getOrder(db, id))!;
  assert.equal(o.status, "awaiting_payment");
  assert.equal(o.flag, "invoice_expired");
  assert.equal(await releaseInvoicesPastGrace(testEnv(), o.stock_release_at! - 1), 0);
  assert.equal(await releaseInvoicesPastGrace(testEnv(), o.stock_release_at!), 1);
  assert.equal((await getOrder(db, id))!.status, "expired");
  assert.equal(await qty(), 14);
});

test("reopening after the address was erased asks for it again, and it is erased again if the order closes again", async () => {
  const id = await expiredOrder();
  await eraseShippingDetails(db, id, "test", "", 30);
  let o = (await getOrder(db, id))!;
  assert.equal(needsAddress(o, await getLines(db, id)), true);
  const refused = await reopen(id);
  assert.match(refused.ok ? "" : refused.error, /Enter the shipping address/);
  assert.equal((await getOrder(db, id))!.status, "expired");

  assert.equal((await reopen(id, { ...NO_ADDRESS, address: "2 Rua Nova", city: "Porto", postalCode: "4000" })).ok, true);
  o = (await getOrder(db, id))!;
  assert.equal(o.buyer_address, "2 Rua Nova");
  assert.equal(o.buyer_email, "ada@example.com");
  assert.equal(o.shipping_erased_at, null);
  const raw = await db.prepare("SELECT buyer_address FROM orders WHERE id = ?1").bind(id).first<{ buyer_address: string | null }>();
  assert.equal(raw?.buyer_address, null, "only the sealed copy holds it");
  await eraseShippingDetails(db, id, "test");
  assert.equal((await getOrder(db, id))!.buyer_address, "2 Rua Nova", "an open order keeps its address");

  await releaseInvoicesPastGrace(testEnv(), o.stock_release_at!);
  await runRetention(testEnv(), DEFAULT_SETTINGS, Date.now() + 2 * 3600_000);
  o = (await getOrder(db, id))!;
  assert.equal(o.buyer_address, null);
  assert.ok(o.shipping_erased_at);
});

test("an order is not reopened when money arrived late, its buyer is erased, or a balance paid part of it", async () => {
  const why = async (id: string) => { const o = (await getOrder(db, id))!; return reopenBlocked(testEnv(), o, await getLines(db, id)); };
  const late = await expiredOrder();
  assert.equal(await why(late), null);
  const inv = btc.invoices.get((await getOrder(db, late))!.btcpay_invoice_id!)!;
  Object.assign(inv, { status: "Settled", additionalStatus: "PaidLate" });
  await postWebhook(late, inv.id);
  assert.match((await why(late)) ?? "", /a payment arrived/);
  assert.equal((await reopen(late)).ok, false);

  const erased = await expiredOrder();
  await erasePii(db, erased, "test");
  assert.match((await why(erased)) ?? "", /details were erased/);

  const balance = await expiredOrder();
  await db.prepare("UPDATE orders SET tender_cents = 100 WHERE id = ?1").bind(balance).run();
  assert.match((await why(balance)) ?? "", /balance/);
});

test("reopened, but the earlier invoice turns out to be paid: no second invoice, and the order becomes paid", async () => {
  const id = await expiredOrder();
  btc.invoices.get("INV1")!.status = "Settled";
  assert.equal((await reopen(id)).ok, true);
  await assert.rejects(staffInvoice(id), /previous invoice is paid/);
  assert.equal(btc.posts, 1);
  await postWebhook(id, "INV1");
  assert.equal((await getOrder(db, id))!.status, "paid");
  assert.equal(await qty(), 13);
});

test("grace 0 releases on the webhook for Expired and Invalid, and a repeat does not restore twice", async () => {
  const expired = await reserve();
  const created = await ensureInvoice(testEnv(), DEFAULT_SETTINGS, expired, { shippingCents: 0, fetchImpl: btc.fetch, author: "checkout" });
  const invoiceId = created.ok ? created.invoiceId : "";
  const inv = { ...btc.invoices.get(invoiceId)!, status: "Expired" as const, additionalStatus: "None" as const };
  await applyInvoice(testEnv(), DEFAULT_SETTINGS, (await getOrder(db, expired.id))!, inv, { release: true, graceMs: 0 });
  assert.equal((await getOrder(db, expired.id))?.status, "expired");
  assert.equal(await qty(), 14);
  await applyInvoice(testEnv(), DEFAULT_SETTINGS, (await getOrder(db, expired.id))!, inv, { release: true, graceMs: 0 });
  assert.equal(await qty(), 14);

  const invalid = await reserve();
  const second = await ensureInvoice(testEnv(), DEFAULT_SETTINGS, invalid, { shippingCents: 0, fetchImpl: btc.fetch, author: "checkout" });
  const inv2 = { ...btc.invoices.get(second.ok ? second.invoiceId : "")!, status: "Invalid" as const, additionalStatus: "None" as const };
  const before = await qty();
  await applyInvoice(testEnv(), DEFAULT_SETTINGS, (await getOrder(db, invalid.id))!, inv2, { release: true, graceMs: 0 });
  assert.equal((await getOrder(db, invalid.id))?.status, "expired");
  assert.equal(await qty(), before + 1);
});

test("unpaid reservations expire after 48 hours by default and the window is configurable", async () => {
  assert.equal(DEFAULT_SETTINGS.reserved_expiry_hours, DEFAULT_RESERVED_EXPIRY_HOURS);
  assert.ok(DEFAULT_RESERVED_EXPIRY_HOURS >= 24 && DEFAULT_RESERVED_EXPIRY_HOURS <= 48);

  const held = await qty();
  const fresh = await reserve();
  const stale = await reserve();
  const old = new Date(Date.now() - 49 * 3600_000).toISOString();
  await db.prepare("UPDATE orders SET created_at = ?1, updated_at = ?1 WHERE id = ?2").bind(old, stale.id).run();

  await runRetention(testEnv(), DEFAULT_SETTINGS);
  assert.equal((await getOrder(db, fresh.id))?.status, "reserved");
  assert.equal((await getOrder(db, stale.id))?.status, "expired");
  // Shipping details go now; the email stays 30 days so the shop can still write to the buyer.
  const closed = (await getOrder(db, stale.id))!;
  assert.notEqual(closed.buyer_email, "[erased]");
  assert.equal(closed.buyer_address, null);
  assert.equal(closed.buyer_phone, null);
  assert.ok(closed.shipping_erased_at);
  assert.equal(closed.pii_erased_at, null);
  assert.equal(await qty(), held - 1);
  await runRetention(testEnv(), DEFAULT_SETTINGS);
  assert.notEqual((await getOrder(db, stale.id))?.buyer_email, "[erased]", "a second run leaves the email alone");
  await db.prepare("UPDATE cms_order_meta SET shipping_erased_at = ?1 WHERE order_id = ?2").bind(Date.now() - 31 * 86_400_000, stale.id).run();
  await runRetention(testEnv(), DEFAULT_SETTINGS);
  assert.equal((await getOrder(db, stale.id))?.buyer_email, "[erased]", "erased 30 days after the order closed");
  assert.ok((await getOrder(db, stale.id))?.pii_erased_at);

  // A shop that sets the contact period to 0 erases the name and email with the address, as before.
  const strict = await reserve();
  await db.prepare("UPDATE orders SET created_at = ?1, updated_at = ?1 WHERE id = ?2").bind(old, strict.id).run();
  await runRetention(testEnv(), { ...DEFAULT_SETTINGS, retain_closed_contact_days: 0 });
  assert.equal((await getOrder(db, strict.id))?.buyer_email, "[erased]");

  const custom = await reserve();
  const aged = new Date(Date.now() - 30 * 3600_000).toISOString();
  await db.prepare("UPDATE orders SET created_at = ?1, updated_at = ?1 WHERE id = ?2").bind(aged, custom.id).run();
  await runRetention(testEnv(), { ...DEFAULT_SETTINGS, reserved_expiry_hours: 36 });
  assert.equal((await getOrder(db, custom.id))?.status, "reserved", "36 hours has not elapsed");
  await runRetention(testEnv(), { ...DEFAULT_SETTINGS, reserved_expiry_hours: 24 });
  assert.equal((await getOrder(db, custom.id))?.status, "expired");

  const kept = await reserve();
  await db.prepare("UPDATE orders SET created_at = ?1, updated_at = ?1 WHERE id = ?2").bind(old, kept.id).run();
  await runRetention(testEnv(), { ...DEFAULT_SETTINGS, reserved_expiry_hours: 0 });
  assert.equal((await getOrder(db, kept.id))?.status, "reserved");
});

test("replacing an invoice voids the old one first, and a void failure is retried without opening a second invoice", async () => {
  const order = await reserve();
  const created = await ensureInvoice(testEnv(), DEFAULT_SETTINGS, order, { shippingCents: 0, fetchImpl: btc.fetch, author: "checkout" });
  assert.equal(created.ok, true);
  const oldId = created.ok ? created.invoiceId : "";
  const alerts: string[] = [];
  globalThis.fetch = async (_input, init) => {
    alerts.push(new Headers(init?.headers).get("Title") ?? "");
    return new Response("ok");
  };

  btc.invalidateDown = true;
  const blocked = await ensureInvoice(testEnv({ NTFY_TOPIC_URL: TOPIC }), DEFAULT_SETTINGS, (await getOrder(db, order.id))!, {
    shippingCents: 0, fetchImpl: btc.fetch, author: "staff", replace: true,
  });
  assert.equal(blocked.ok, false);
  assert.equal(btc.posts, 1);
  assert.equal(btc.invoices.get(oldId)?.status, "New");
  assert.equal((await getOrder(db, order.id))?.btcpay_invoice_id, oldId);
  assert.equal(alerts.length, 1);
  assert.match(alerts[0] ?? "", /not voided/);
  const row = await db.prepare("SELECT invoice_invalidate_id AS id, invoice_next_at AS at FROM cms_order_meta WHERE order_id = ?1")
    .bind(order.id).first<{ id: string; at: number }>();
  assert.equal(row?.id, oldId);
  assert.ok((row?.at ?? 0) > 0);

  btc.invalidateDown = false;
  const later = await retryAutoInvoices(testEnv({ NTFY_TOPIC_URL: TOPIC }), DEFAULT_SETTINGS, { nowMs: row!.at, fetchImpl: btc.fetch });
  assert.equal(later.invoiced, 1);
  assert.equal(btc.posts, 2);
  assert.equal(btc.invalidations.at(-1)?.body.status, "Invalid");
  assert.equal(btc.invoices.get(oldId)?.status, "Invalid");
  const fresh = await getOrder(db, order.id);
  assert.equal(fresh?.status, "awaiting_payment");
  assert.notEqual(fresh?.btcpay_invoice_id, oldId);
  assert.equal(fresh?.invoice_invalidate_id, null);

  btc.invoices.get(fresh!.btcpay_invoice_id!)!.status = "Settled";
  const paid = await ensureInvoice(testEnv({ NTFY_TOPIC_URL: TOPIC }), DEFAULT_SETTINGS, fresh!, {
    shippingCents: 0, fetchImpl: btc.fetch, author: "staff", replace: true,
  });
  assert.equal(paid.ok, false);
  assert.equal(btc.posts, 2);
  assert.equal((await getOrder(db, order.id))?.btcpay_invoice_id, fresh?.btcpay_invoice_id);
});

test("store id is encoded, and a missing or different store id is ignored", async () => {
  const seen: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    seen.push(`${init?.method ?? "GET"} ${url}`);
    if (url.endsWith("/missing")) {
      return Response.json({ id: "missing", status: "Settled", additionalStatus: "None", amount: "1.00", currency: "EUR", checkoutLink: "http://127.0.0.1:9911/i/missing" });
    }
    if (url.endsWith("/foreign")) {
      return Response.json({ id: "foreign", storeId: "elsewhere", status: "Settled", additionalStatus: "None", amount: "1.00", currency: "EUR", checkoutLink: "http://127.0.0.1:9911/i/foreign" });
    }
    return Response.json({ id: "ok", storeId: "a/b c", status: "Invalid", additionalStatus: "None", amount: "1.00", currency: "EUR", checkoutLink: "http://127.0.0.1:9911/i/ok" });
  };
  const env = testEnv({ BTCPAY_STORE_ID: "a/b c" });
  assert.equal(await getInvoice(env, "missing", fetchImpl), null);
  assert.equal(await getInvoice(env, "foreign", fetchImpl), null);
  assert.equal((await getInvoice(env, "ok", fetchImpl))?.id, "ok");
  await markInvoiceInvalid(env, "ok", fetchImpl);
  assert.ok(seen.some((line) => line.includes("/stores/a%2Fb%20c/invoices/")));
  assert.ok(seen.some((line) => line.startsWith("POST ") && line.includes("/stores/a%2Fb%20c/invoices/ok/status")));

  const order = await reserve();
  const created = await ensureInvoice(testEnv(), DEFAULT_SETTINGS, order, { shippingCents: 0, fetchImpl: btc.fetch, author: "checkout" });
  const invoiceId = created.ok ? created.invoiceId : "";
  const bare = await signed({ deliveryId: "no-store", type: "InvoiceSettled", invoiceId });
  const noStore = await handleBtcpayWebhook({ env: testEnv(), settings: DEFAULT_SETTINGS, raw: bare.raw, signature: bare.sig, fetchImpl: btc.fetch });
  assert.equal(noStore.status, 200);
  assert.equal(await noStore.text(), "ignored");
  assert.equal((await getOrder(db, order.id))?.status, "awaiting_payment");
  const other = await signed({ deliveryId: "other-store", type: "InvoiceSettled", storeId: "elsewhere", invoiceId });
  const wrong = await handleBtcpayWebhook({ env: testEnv(), settings: DEFAULT_SETTINGS, raw: other.raw, signature: other.sig, fetchImpl: btc.fetch });
  assert.equal(await wrong.text(), "ignored");
  assert.equal((await getOrder(db, order.id))?.status, "awaiting_payment");
  assert.equal(await paidEvents(order.id), 0);
});

function post(body: Record<string, unknown> = {}) {
  const buyer = {
    name: "Ada Lovelace",
    email: "ada@example.com",
    country: "Portugal",
    address: "1 Rua Augusta",
    city: "Lisbon",
    postalCode: "1100-001",
    phone: "+351000000",
    ...(body.buyer as object | undefined),
  };
  return new Request("http://shop.test/api/orders", {
    method: "POST",
    headers: { Origin: "http://shop.test", "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.9" },
    body: JSON.stringify({
      lines: [{ slug: WHITE, qty: 1 }],
      acks: { payInvoicedAmount: true, readPayPage: true, makerFunding: false },
      turnstileToken: "",
      website: "",
      ...body,
      buyer,
    }),
  });
}

// ── Payment issues (Orders → Payment issues) ────────────────────────────
async function invoiced() {
  const o = await reserve();
  const created = await ensureInvoice(testEnv(), DEFAULT_SETTINGS, o, { shippingCents: 0, fetchImpl: btc.fetch, author: "checkout" });
  assert.ok(created.ok);
  return { id: o.id, inv: btc.invoices.get(created.ok ? created.invoiceId : "")! };
}

test("issues: an overpayment marks the order paid and opens an Overpaid issue once; refunding it asks BTCPay for only the extra", async () => {
  const { id, inv } = await invoiced();
  const over = { ...inv, status: "Settled" as const, additionalStatus: "PaidOver" as const };
  await applyInvoice(testEnv(), DEFAULT_SETTINGS, (await getOrder(db, id))!, over);
  let o = (await getOrder(db, id))!;
  assert.equal(o.status, "paid");
  assert.equal(o.issue, "overpaid");
  assert.equal(o.issue_resolved_at, null);
  assert.deepEqual(issueActions(o), ["refund", "resolve"]);
  const at = o.issue_at;
  await applyInvoice(testEnv(), DEFAULT_SETTINGS, o, over);
  assert.equal((await getOrder(db, id))!.issue_at, at, "a repeated webhook does not reopen or move it");

  const res = await refundIssue(testEnv(), DEFAULT_SETTINGS, o, { note: "", by: "Alex", emailBuyer: false, fetchImpl: btc.fetch });
  assert.ok(res.ok, JSON.stringify(res));
  const sent = btc.refunds.at(-1)!;
  assert.equal(sent.invoice, inv.id);
  assert.equal(sent.body.refundVariant, "OverpaidAmount");
  assert.equal(sent.body.customAmount, undefined, "BTCPay works out the overpaid amount");
  o = (await getOrder(db, id))!;
  assert.ok(o.issue_resolved_at);
  assert.match(o.issue_payout_link ?? "", /\/pp\/PP/);
  assert.deepEqual(issueActions(o), [], "nothing more to do once resolved");
  const again = await refundIssue(testEnv(), DEFAULT_SETTINGS, o, { note: "", by: "Alex", emailBuyer: false, fetchImpl: btc.fetch });
  assert.equal(again.ok, false);
  assert.equal(btc.refunds.length, 1, "a second press makes no second refund");
});

test("issues: an underpayment can be accepted once, which marks the order paid", async () => {
  const { id, inv } = await invoiced();
  await applyInvoice(testEnv(), DEFAULT_SETTINGS, (await getOrder(db, id))!, { ...inv, status: "Expired", additionalStatus: "PaidPartial" });
  let o = (await getOrder(db, id))!;
  assert.equal(o.issue, "underpaid");
  assert.equal(o.status, "awaiting_payment");
  assert.deepEqual(issueActions(o), ["accept", "refund", "resolve"]);
  const res = await acceptUnderpayment(testEnv(), DEFAULT_SETTINGS, o, "short by the fee", "Alex");
  assert.ok(res.ok);
  o = (await getOrder(db, id))!;
  assert.equal(o.status, "paid");
  assert.match(o.issue_resolution ?? "", /Underpayment accepted/);
  assert.equal((await acceptUnderpayment(testEnv(), DEFAULT_SETTINGS, o, "", "Alex")).ok, false);
  const marked = await db.prepare("SELECT COUNT(*) AS n FROM cms_order_events WHERE order_id = ?1 AND message LIKE 'Marked as paid by Alex%'").bind(id).first<{ n: number }>();
  assert.equal(Number(marked?.n), 1, "marked paid once, by the person who accepted it");
});

test("issues: refunding an underpayment refunds what was paid and cancels the order, giving the stock back", async () => {
  const { id, inv } = await invoiced();
  await applyInvoice(testEnv(), DEFAULT_SETTINGS, (await getOrder(db, id))!, { ...inv, status: "Expired", additionalStatus: "PaidPartial" });
  const before = await qty();
  const res = await refundIssue(testEnv(), DEFAULT_SETTINGS, (await getOrder(db, id))!, { note: "", by: "Alex", emailBuyer: false, fetchImpl: btc.fetch });
  assert.ok(res.ok, JSON.stringify(res));
  assert.equal(btc.refunds.at(-1)!.body.refundVariant, "RateThen");
  assert.equal((await getOrder(db, id))!.status, "cancelled");
  assert.equal(await qty(), before + 1);
});

test("issues: a payment after the order expired opens a Late issue; resolving needs a note and happens once", async () => {
  const { id, inv } = await invoiced();
  await applyInvoice(testEnv(), DEFAULT_SETTINGS, (await getOrder(db, id))!, { ...inv, status: "Expired", additionalStatus: "None" }, { release: true, graceMs: 0 });
  assert.equal((await getOrder(db, id))!.status, "expired");
  await applyInvoice(testEnv(), DEFAULT_SETTINGS, (await getOrder(db, id))!, { ...inv, status: "Settled", additionalStatus: "PaidLate" });
  let o = (await getOrder(db, id))!;
  assert.equal(o.status, "expired", "a late payment never marks a closed order paid");
  assert.equal(o.issue, "late");
  assert.equal(o.issue_invoice, inv.id);
  assert.equal((await resolveIssue(testEnv(), o, "  ", "Alex")).ok, false, "a note is required");
  assert.ok((await resolveIssue(testEnv(), o, "Shipped by hand after a stock check", "Alex")).ok);
  o = (await getOrder(db, id))!;
  assert.match(o.issue_resolution ?? "", /Resolved by hand: Shipped by hand/);
  assert.equal((await resolveIssue(testEnv(), o, "again", "Alex")).ok, false);
});
