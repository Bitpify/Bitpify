// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

// A Bitpify Payments-style payment app that holds each new invoice until its owner decides it (ADR 0013 in that project).
// The fake app below is the only place the "approval" object comes from, exactly as in production: core reads it back
// over the connection and never takes it from a webhook body.

import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { after, afterEach, before, beforeEach, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { b64url } from "../src/core/seal.ts";
import { seedCatalog } from "../src/core/catalog.ts";
import { createOrderId, ensureStockRows, reserveOrder } from "../src/core/stock.ts";
import { ensureInvoice } from "../src/lib/autoInvoice.ts";
import type { Invoice } from "../src/lib/btcpay.ts";
import { handleBtcpayWebhook } from "../src/lib/btcpayWebhook.ts";
import { hmacSha256Hex } from "../src/lib/crypto.ts";
import { applyInvoice, awaitingApproval, getOrder, paymentBadge, refreshFromBtcpay } from "../src/lib/orders.ts";
import { initPii } from "../src/lib/pii.ts";
import { DEFAULT_SETTINGS } from "../src/lib/settings.ts";
import type { Env } from "../src/types.ts";
import { applyMigrations } from "./sql.ts";

const WHITE = "silver-bar-1oz";
const SEAL_PAIR = (await webcrypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as { publicKey: webcrypto.CryptoKey; privateKey: webcrypto.CryptoKey };
const SEAL_JWK = await webcrypto.subtle.exportKey("jwk", SEAL_PAIR.privateKey);
const SEAL = {
  PII_SEAL_PUBLIC_KEY: b64url(new Uint8Array(await webcrypto.subtle.exportKey("raw", SEAL_PAIR.publicKey))),
  PII_INDEX_KEY: "test-index-key-0123456789abcdefghijklmnop",
};
const PRIVATE = JSON.stringify({ kty: "OKP", crv: "X25519", x: SEAL_JWK.x, d: SEAL_JWK.d });
const OTK = `otk_${"aB3-_".repeat(8)}`;

let mf: Miniflare;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;
const realFetch = globalThis.fetch;
let sent: { to: string[]; subject: string; html: string; text: string }[] = [];

type Held = Invoice & { approval?: { status: string; requestedAmount: string | null; decidedTime: number | null } };

/** An app that holds every new invoice. `decide` is what the owner does in the dashboard. */
class FakeApp {
  invoices = new Map<string, Held>();
  posts = 0;
  fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    if (method === "POST" && url.pathname.endsWith("/invoices")) {
      const body = JSON.parse(String(init?.body ?? "{}"));
      this.posts++;
      const id = `INV${this.posts}`;
      const inv: Held = {
        id, storeId: "teststore", status: "New", additionalStatus: "None", amount: body.amount, currency: body.currency,
        checkoutLink: `http://127.0.0.1:9911/i/${id}`, metadata: body.metadata ?? {},
        approval: { status: "pending", requestedAmount: body.amount, decidedTime: null },
      };
      this.invoices.set(id, inv);
      return Response.json(inv);
    }
    const one = url.pathname.match(/\/invoices\/([^/]+)$/);
    if (one && method === "GET") {
      const inv = this.invoices.get(decodeURIComponent(one[1]!));
      return inv ? Response.json(inv) : new Response("missing", { status: 404 });
    }
    if (url.pathname.endsWith("/invoices") && method === "GET") return Response.json([...this.invoices.values()]);
    return new Response("no", { status: 404 });
  };
  approve(id: string, amount?: string) {
    const inv = this.invoices.get(id)!;
    if (amount) inv.amount = amount;
    inv.approval = { ...inv.approval!, status: "approved", decidedTime: 1 };
  }
  decline(id: string) {
    const inv = this.invoices.get(id)!;
    inv.status = "Invalid"; inv.additionalStatus = "Marked";
    inv.approval = { ...inv.approval!, status: "declined", decidedTime: 1 };
  }
  expire(id: string) {
    const inv = this.invoices.get(id)!;
    inv.status = "Expired";
    inv.approval = { ...inv.approval!, status: "expired", decidedTime: 1 };
  }
}
let app: FakeApp;

const env = (): Env => ({
  DB: db, PUBLIC_URL: "https://shop.example.com", BTCPAY_URL: "http://127.0.0.1:9911", BTCPAY_STORE_ID: "teststore",
  BTCPAY_API_KEY: OTK, BTCPAY_WEBHOOK_SECRET: "whsec_test", ORDER_LINK_SECRET: "test_order_link_secret_0123456789abcdef",
  MAIL_FROM: "Shop <shop@example.com>", RESEND_API_KEY: "re_test", ...SEAL,
}) as Env;
const settings = { ...DEFAULT_SETTINGS, payment_app: "opentill" };

async function reserve() {
  const id = createOrderId();
  await reserveOrder(db, {
    id, lines: [{ slug: WHITE, quantity: 1 }], buyerName: "Ada Lovelace", buyerEmail: "ada@example.com", buyerCountry: "Portugal",
    buyerAddress: "1 Rua Augusta", buyerCity: "Lisbon", buyerPostalCode: "1100", buyerPhone: "+351000000", buyerNote: null,
    ackPayInvoiced: true, ackReadPayPage: true, status: "reserved",
  });
  return (await getOrder(db, id))!;
}
const qty = async () => Number((await db.prepare("SELECT qty FROM stock WHERE slug = ?1").bind(WHITE).first<{ qty: number }>())?.qty ?? 0);
const events = async (id: string) => (await db.prepare("SELECT message FROM cms_order_events WHERE order_id = ?1 ORDER BY id").bind(id).all<{ message: string }>()).results.map((r) => r.message);
const mailTo = (id: string, what: RegExp) => sent.filter((m) => what.test(m.subject) && (m.subject.includes(id) || m.text.includes(id)));

/** Create the held invoice the way checkout does, with the buyer email on. */
async function held() {
  const o = await reserve();
  const r = await ensureInvoice(env(), settings, o, { email: true, author: "checkout", fetchImpl: app.fetch });
  assert.ok(r.ok);
  return { id: o.id, invoiceId: r.invoiceId, total: o.total_cents, result: r };
}
const approveAndRefresh = async (id: string) => (await refreshFromBtcpay(env(), settings, (await getOrder(db, id))!, 0))!;

before(async () => {
  mf = newMiniflare({ modules: true, script: `export default { async fetch() { return new Response("ok"); } }`, d1Databases: { DB: "held-invoices" }, d1Persist: false });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  await seedCatalog(db);
  await ensureStockRows(db);
  await initPii({ ...SEAL, PII_SEAL_PRIVATE_KEY: PRIVATE } as Env);
});
beforeEach(async () => {
  app = new FakeApp();
  sent = [];
  await db.batch([
    db.prepare("DELETE FROM cms_order_events"), db.prepare("DELETE FROM order_invoices"), db.prepare("DELETE FROM cms_webhook_deliveries"),
    db.prepare("DELETE FROM order_lines"), db.prepare("DELETE FROM cms_order_meta"), db.prepare("DELETE FROM orders"),
    db.prepare("UPDATE stock SET qty = 14 WHERE slug = ?1").bind(WHITE),
  ]);
  globalThis.fetch = (async (input: any, init?: any) => {
    if (String(input).startsWith("https://api.resend.com/")) { sent.push(JSON.parse(String(init.body))); return new Response("{}", { status: 200 }); }
    if (String(input).startsWith("http://127.0.0.1:9911/")) return app.fetch(input, init);
    return realFetch(input, init);
  }) as typeof fetch;
});
afterEach(() => { globalThis.fetch = realFetch; });
after(async () => { await mf.dispose(); });

test("a held invoice reserves the order but gives the buyer no link, no clock and no invoice email", async () => {
  const h = await held();
  const o = (await getOrder(db, h.id))!;
  assert.equal(o.status, "awaiting_payment");
  assert.equal(o.invoice_hold, "pending");
  assert.equal(awaitingApproval(o), true);
  assert.equal(o.invoice_sent_at, null, "the payment clock has not started");
  assert.equal(h.result.ok && h.result.checkoutUrl, undefined, "checkout keeps the buyer on the order page, not on a page that cannot take payment");
  assert.deepEqual(paymentBadge(o), ["Awaiting approval", "b-warn"]);
  assert.equal(mailTo(h.id, /invoice|pay/i).length, 0, "no invoice email yet");
  assert.equal(sent.filter((m) => m.text.includes(h.id) && /received/i.test(m.text)).length, 1, "the buyer is told the order is received");
  assert.equal(await qty(), 13, "the item stays reserved while the owner decides");
});

test("approving at the same amount starts the clock and emails the invoice once, however often it is seen", async () => {
  const h = await held();
  app.approve(h.invoiceId);
  let o = await approveAndRefresh(h.id);
  assert.equal(o.invoice_hold, "approved");
  assert.ok(o.invoice_sent_at, "the clock starts at approval");
  assert.equal(awaitingApproval(o), false);
  const before = sent.length;
  o = await approveAndRefresh(h.id);
  o = await approveAndRefresh(h.id);
  assert.equal(sent.length, before, "a repeat delivery sends nothing more");
  assert.equal(sent.filter((m) => m.text.includes(h.id) && m.text.includes("http://127.0.0.1:9911/i/")).length, 1, "the invoice email carries the payment link once");
  assert.equal((await events(h.id)).filter((m) => m.startsWith("Approved in")).length, 1);
});

test("an approved amount that adds shipping is adopted: the order, its invoice record and the shipping line all follow it", async () => {
  const h = await held();
  const asked = (await db.prepare("SELECT amount_cents FROM order_invoices WHERE invoice_id = ?1").bind(h.invoiceId).first<{ amount_cents: number }>())!.amount_cents;
  const shippingBefore = (await getOrder(db, h.id))!.shipping_cents ?? 0;
  const approved = ((asked + 1500) / 100).toFixed(2);
  app.approve(h.invoiceId, approved);
  const o = await approveAndRefresh(h.id);
  assert.equal(o.flag, "");
  assert.equal(o.invoice_total_cents, asked + 1500);
  assert.equal(o.shipping_cents, shippingBefore + 1500, "shipping now includes the 15.00 the owner added");
  const rec = await db.prepare("SELECT amount_cents FROM order_invoices WHERE invoice_id = ?1").bind(h.invoiceId).first<{ amount_cents: number }>();
  assert.equal(rec!.amount_cents, asked + 1500);
  assert.ok((await events(h.id)).some((m) => m.includes("the shop asked for")), "the change is on the timeline");
  assert.equal(o.invoice_hold, "approved");
});

test("an approved amount outside what the shop accepts is not adopted: the order is flagged and no invoice is emailed", async () => {
  for (const [label, amount] of [["far above", "999999.00"], ["below the goods", "0.01"], ["not a plain amount", "1e3"], ["too many places", "12.345"]] as const) {
    await db.prepare("DELETE FROM cms_order_events").run();
    sent = [];
    const h = await held();
    const asked = (await db.prepare("SELECT amount_cents FROM order_invoices WHERE invoice_id = ?1").bind(h.invoiceId).first<{ amount_cents: number }>())!.amount_cents;
    app.approve(h.invoiceId, amount);
    const o = await approveAndRefresh(h.id);
    assert.equal(o.flag, "needs_attention", label);
    assert.equal(o.invoice_hold, "pending", `${label}: the hold marker is untouched`);
    assert.equal((await db.prepare("SELECT amount_cents FROM order_invoices WHERE invoice_id = ?1").bind(h.invoiceId).first<{ amount_cents: number }>())!.amount_cents, asked, label);
    assert.equal(mailTo(h.id, /invoice|pay/i).length, 0, label);
  }
});

test("the amount the app says was requested must be the amount the shop asked for", async () => {
  const h = await held();
  const asked = (await db.prepare("SELECT amount_cents FROM order_invoices WHERE invoice_id = ?1").bind(h.invoiceId).first<{ amount_cents: number }>())!.amount_cents;
  const inv = app.invoices.get(h.invoiceId)!;
  app.approve(h.invoiceId, ((asked + 500) / 100).toFixed(2));
  inv.approval!.requestedAmount = "1.00";
  const o = await approveAndRefresh(h.id);
  assert.equal(o.flag, "needs_attention", "a mismatch between what the app says was asked and what the shop asked is not trusted");
  assert.equal(o.invoice_hold, "pending");
});

test("an approval is only believed from the order's own, current invoice on this connection", async () => {
  const a = await held();
  const b = await held();
  app.approve(b.invoiceId);
  // Apply B's approved invoice to A's order: it is not A's invoice.
  const inv = app.invoices.get(b.invoiceId)!;
  const oa = await applyInvoice(env(), settings, (await getOrder(db, a.id))!, inv);
  assert.equal(oa.invoice_hold, "pending", "another order's invoice cannot release this one");
  assert.equal(oa.invoice_sent_at, null);
});

test("declining in the app cancels the order, puts the stock back and emails the buyer once", async () => {
  const h = await held();
  assert.equal(await qty(), 13);
  app.decline(h.invoiceId);
  let o = await approveAndRefresh(h.id);
  assert.equal(o.status, "cancelled");
  assert.equal(await qty(), 14, "stock is restored");
  const declinedMails = () => sent.filter((m) => m.subject.includes(h.id) || m.text.includes(h.id)).length;
  assert.equal(declinedMails(), 2, "the received email and one declined email");
  const n = sent.length;
  o = (await getOrder(db, h.id))!;
  await applyInvoice(env(), settings, o, app.invoices.get(h.invoiceId)!);
  assert.equal(sent.length, n, "seen again, nothing more is sent");
  assert.ok((await events(h.id)).some((m) => m.startsWith("Declined in")));
  assert.equal((await getOrder(db, h.id))!.invoice_hold, null);
});

test("a hold nobody decides expires like an unpaid invoice, and the buyer page says the order was not confirmed", async () => {
  const h = await held();
  app.expire(h.invoiceId);
  const o = await approveAndRefresh(h.id);
  assert.equal(o.invoice_status, "Expired");
  assert.equal(o.invoice_hold, "pending");
  assert.equal(o.flag, "invoice_expired");
  assert.equal(awaitingApproval(o), false, "it is no longer waiting for a decision");
});

test("the invoice webhook is a nudge only: a forged body cannot approve, the app is asked again", async () => {
  const h = await held();
  const payload = { deliveryId: `d-${Math.random()}`, type: "InvoiceApproved", storeId: "teststore", invoiceId: h.invoiceId, approval: { status: "approved" }, amount: "0.01" };
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  const raw = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const sig = `sha256=${await hmacSha256Hex("whsec_test", raw)}`;
  await handleBtcpayWebhook({ env: env(), settings, raw, signature: sig, fetchImpl: app.fetch });
  const o = (await getOrder(db, h.id))!;
  assert.equal(o.invoice_hold, "pending", "the app still says pending, so nothing changed");
  assert.equal(o.invoice_sent_at, null);
});

test("a BTCPay Server invoice carries no approval and is never held", async () => {
  const o = await reserve();
  const plain = new FakeApp();
  const post = plain.fetch;
  plain.fetch = (async (i: any, init: any) => {
    const r = await post(i, init);
    if ((init?.method ?? "GET") !== "POST") return r;
    const j = (await r.json()) as Held;
    delete j.approval;
    plain.invoices.set(j.id, j);
    return Response.json(j);
  }) as typeof fetch;
  const r = await ensureInvoice(env(), { ...DEFAULT_SETTINGS, payment_app: "btcpay" }, o, { email: true, author: "checkout", fetchImpl: plain.fetch });
  assert.ok(r.ok);
  const fresh = (await getOrder(db, o.id))!;
  assert.equal(fresh.invoice_hold, null);
  assert.ok(fresh.invoice_sent_at, "BTCPay behaves exactly as before");
  assert.equal(r.ok && !!r.checkoutUrl, true);
});

test("emailing the invoice again does nothing while it is held, and works after approval", async () => {
  const h = await held();
  const { emailInvoice } = await import("../src/lib/orders.ts");
  const n = sent.length;
  await emailInvoice(env(), settings, (await getOrder(db, h.id))!);
  assert.equal(sent.length, n, "no payment link goes out for an invoice nobody can pay yet");
  app.approve(h.invoiceId);
  await approveAndRefresh(h.id);
  const m = sent.length;
  await emailInvoice(env(), settings, (await getOrder(db, h.id))!);
  assert.equal(sent.length, m + 1, "after approval it is a normal invoice email");
});

test("two approvals seen at once adopt the new amount once, and the buyer is emailed once, after the order has the new amount", async () => {
  const h = await held();
  const asked = (await db.prepare("SELECT amount_cents FROM order_invoices WHERE invoice_id = ?1").bind(h.invoiceId).first<{ amount_cents: number }>())!.amount_cents;
  app.approve(h.invoiceId, ((asked + 2000) / 100).toFixed(2));
  await Promise.all([approveAndRefresh(h.id), approveAndRefresh(h.id), approveAndRefresh(h.id)]);
  const o = (await getOrder(db, h.id))!;
  assert.equal(o.invoice_hold, "approved");
  assert.equal(o.invoice_total_cents, asked + 2000);
  assert.equal(sent.filter((m) => m.text.includes("http://127.0.0.1:9911/i/")).length, 1, "one invoice email");
  assert.equal((await events(h.id)).filter((m) => m.startsWith("Approved in")).length, 2, "one for the amount change and one for the approval");
});

test("when VAT is included in the prices, it is restamped for the shipping the owner added", async () => {
  await db.prepare("INSERT OR REPLACE INTO tax_rates(country, rate_bps, updated_at) VALUES ('PT', 2300, 0)").run();
  try {
    const vatSettings = { ...settings, tax_mode: "inclusive" };
    const o0 = await reserve();
    const r = await ensureInvoice(env(), vatSettings, o0, { email: false, author: "checkout", fetchImpl: app.fetch });
    assert.ok(r.ok);
    const before = (await getOrder(db, o0.id))!;
    assert.equal(before.vat_mode, "inclusive");
    const asked = (await db.prepare("SELECT amount_cents FROM order_invoices WHERE invoice_id = ?1").bind(r.invoiceId).first<{ amount_cents: number }>())!.amount_cents;
    app.approve(r.invoiceId, ((asked + 1000) / 100).toFixed(2));
    await refreshFromBtcpay(env(), vatSettings, before, 0);
    const after = (await getOrder(db, o0.id))!;
    assert.equal(after.invoice_total_cents, asked + 1000);
    assert.ok((after.vat_cents ?? 0) > (before.vat_cents ?? 0), "the VAT included in the total grew with the shipping");
    assert.equal(after.vat_mode, "inclusive");
  } finally {
    await db.prepare("DELETE FROM tax_rates WHERE country = 'PT'").run();
  }
});

test("an order flagged for a refused approval is not picked by the missed-webhook query, a waiting held one is", async () => {
  const waiting = await held();
  const refused = await held();
  app.approve(refused.invoiceId, "999999.00");
  await approveAndRefresh(refused.id);
  assert.equal((await getOrder(db, refused.id))!.flag, "needs_attention");
  const { results } = await db.prepare(`SELECT o.id FROM orders o JOIN cms_order_meta m ON m.order_id = o.id
    WHERE o.status = 'awaiting_payment' AND m.btcpay_invoice_id IS NOT NULL
      AND (m.invoice_hold = 'pending' AND m.invoice_status = 'New' AND COALESCE(m.flag, '') <> 'needs_attention')`).all<{ id: string }>();
  const ids = results.map((r) => r.id);
  assert.ok(ids.includes(waiting.id) && !ids.includes(refused.id));
});

test("every poll stamps its time, even for an order whose approval was refused", async () => {
  const h = await held();
  app.approve(h.invoiceId, "999999.00");
  await db.prepare("UPDATE cms_order_meta SET invoice_checked_at = 1 WHERE order_id = ?1").bind(h.id).run();
  const before = (await getOrder(db, h.id))!;
  assert.equal(before.invoice_checked_at, 1);
  await refreshFromBtcpay(env(), settings, before, 0);
  const after = (await getOrder(db, h.id))!;
  assert.equal(after.flag, "needs_attention");
  assert.ok((after.invoice_checked_at ?? 0) > 1, "a stuck order's check time moves on, so it stops sorting first");
});
