// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { after, afterEach, before, beforeEach, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { b64url } from "../src/core/seal.ts";
import { seedCatalog } from "../src/core/catalog.ts";
import { placeOrder } from "../src/core/placeOrder.ts";
import { paymentPolicy } from "../src/core/paymentPolicy.ts";
import { TEMPLATES, TEMPLATE_KEYS } from "../src/core/emailTemplates.ts";
import { ensureStockRows } from "../src/core/stock.ts";
import { checkoutOpen } from "../src/lib/autoInvoice.ts";
import { orderDeclinedEmail } from "../src/lib/mail.ts";
import { sendOrderEmails } from "../src/lib/orderEmails.ts";
import { declineOrder, getLines, getOrder, updateMeta } from "../src/lib/orders.ts";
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

let mf: Miniflare;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;
const realFetch = globalThis.fetch;
let sent: { to: string[]; subject: string; html: string; text: string }[] = [];
const wasAuto = paymentPolicy.autoInvoice;

/** No BTCPay variables on purpose: this is a shop that has not connected a payment app. */
const env = () => ({
  DB: db, PUBLIC_URL: "https://shop.example.com", ORDER_LINK_SECRET: "test_order_link_secret_0123456789abcdef",
  MAIL_FROM: "Shop <shop@example.com>", RESEND_API_KEY: "re_test", ...SEAL,
}) as Env;

before(async () => {
  mf = newMiniflare({ modules: true, script: `export default { async fetch() { return new Response("ok"); } }`, d1Databases: { DB: "order-approval" }, d1Persist: false });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  await seedCatalog(db);
  await ensureStockRows(db);
  await db.prepare("UPDATE stock SET qty = 1000 WHERE slug = ?1").bind(WHITE).run();
  await initPii({ ...SEAL, PII_SEAL_PRIVATE_KEY: PRIVATE } as Env);
});
beforeEach(() => {
  sent = [];
  globalThis.fetch = (async (input: any, init?: any) => {
    if (String(input).startsWith("https://api.resend.com/")) { sent.push(JSON.parse(String(init.body))); return new Response("{}", { status: 200 }); }
    return realFetch(input, init);
  }) as typeof fetch;
});
afterEach(() => { globalThis.fetch = realFetch; paymentPolicy.autoInvoice = wasAuto; });
after(async () => { await mf.dispose(); });

const qty = async () => Number((await db.prepare("SELECT qty FROM stock WHERE slug = ?1").bind(WHITE).first<{ qty: number }>())?.qty ?? 0);
const events = async (id: string) => (await db.prepare("SELECT message FROM cms_order_events WHERE order_id = ?1 ORDER BY id").bind(id).all<{ message: string }>()).results.map((r) => r.message);

function checkout(email = "ada@example.com") {
  return new Request("http://shop.test/api/orders", {
    method: "POST",
    headers: { Origin: "http://shop.test", "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.9" },
    body: JSON.stringify({
      lines: [{ slug: WHITE, qty: 1 }],
      acks: { payInvoicedAmount: true, readPayPage: true, makerFunding: false },
      turnstileToken: "", website: "",
      buyer: { name: "Ada Lovelace", email, country: "Portugal", address: "1 Rua Augusta", city: "Lisbon", postalCode: "1100-001", phone: "+351000000" },
    }),
  });
}
const place = async (autoInvoice: boolean | undefined, email?: string) => {
  const res = await placeOrder({ request: checkout(email), env: env() as never, skipTurnstile: true, ipLimitPerHour: 1000, autoInvoice });
  return { status: res.status, body: await res.json() as { orderId?: string } };
};

test("checkout is open without a payment app only when staff approve orders by hand", () => {
  const bare = { DB: db, PUBLIC_URL: "https://shop.example.com", ORDER_LINK_SECRET: "x".repeat(40) } as Env;
  paymentPolicy.autoInvoice = true;
  assert.equal(checkoutOpen(bare), false, "the invoice at checkout needs BTCPay");
  paymentPolicy.autoInvoice = false;
  assert.equal(checkoutOpen(bare), true);
  assert.equal(checkoutOpen({ ...bare, ORDER_LINK_SECRET: "" } as Env), false, "the buyer's order link still needs its secret");
  assert.equal(checkoutOpen({ ...bare, PUBLIC_URL: "" } as Env), false);
  assert.equal(checkoutOpen({ ...bare, DB: undefined } as unknown as Env), false);
});

test("by hand: the buyer is emailed at once, the order stays reserved, and the 10-minute job does not repeat it", async () => {
  const before = await qty();
  const { status, body } = await place(false);
  assert.equal(status, 201);
  const id = body.orderId!;
  assert.equal((await getOrder(db, id))?.status, "reserved");
  assert.equal(await qty(), before - 1);
  const mail = sent.filter((m) => m.subject.includes(id));
  assert.equal(mail.length, 1);
  assert.match(mail[0].subject, /We received your order/);
  assert.deepEqual(mail[0].to, ["ada@example.com"]);
  assert.ok((await events(id)).some((e) => /Order-received email sent/.test(e)));

  // Even an order that is old enough for the 10-minute path is not sent a second time.
  await db.prepare("UPDATE orders SET created_at = ?1 WHERE id = ?2").bind(new Date(Date.now() - 3600_000).toISOString(), id).run();
  sent = [];
  await sendOrderEmails(env(), DEFAULT_SETTINGS, Date.now());
  assert.equal(sent.filter((m) => m.subject.includes(id)).length, 0);
});

test("by hand: a mail provider that is down does not fail the order, and the failure is on its timeline", async () => {
  globalThis.fetch = (async (input: any, init?: any) => String(input).startsWith("https://api.resend.com/") ? new Response("nope", { status: 500 }) : realFetch(input, init)) as typeof fetch;
  const { status, body } = await place(false, "down@example.com");
  assert.equal(status, 201);
  assert.ok((await events(body.orderId!)).some((e) => /Order-received email failed/.test(e)));
  assert.equal((await getOrder(db, body.orderId!))?.status, "reserved");
});

test("with the invoice at checkout (the default) no immediate received email is sent", async () => {
  const { status, body } = await place(true, "auto@example.com");
  assert.equal(status, 201);
  assert.equal(sent.filter((m) => m.subject.includes(body.orderId!)).length, 0, "BTCPay is not connected, so the invoice step does nothing, and the job sends the note later");
  assert.equal((await db.prepare("SELECT received_email_at FROM cms_order_meta WHERE order_id = ?1").bind(body.orderId!).first<{ received_email_at: number | null }>())?.received_email_at ?? null, null);
});

test("declining cancels the order, restores stock and emails the buyer once, with the note escaped", async () => {
  const { body } = await place(false, "decline@example.com");
  const id = body.orderId!;
  const stockBefore = await qty();
  sent = [];
  const o = (await getOrder(db, id))!;
  assert.equal(await declineOrder(env(), DEFAULT_SETTINGS, o, "Out of <b>stock</b> in your country", "Staff"), true);
  assert.equal((await getOrder(db, id))?.status, "cancelled");
  assert.equal(await qty(), stockBefore + 1);
  assert.equal(sent.length, 1);
  assert.match(sent[0].subject, /About your order/);
  assert.deepEqual(sent[0].to, ["decline@example.com"]);
  assert.ok(sent[0].html.includes("Out of &lt;b&gt;stock&lt;/b&gt; in your country"), "the note is escaped");
  assert.ok(!sent[0].html.includes("<b>stock</b>"));
  assert.ok(sent[0].text.includes("Nothing was charged"));
  const log = await events(id);
  assert.ok(log.some((e) => /Order declined by Staff: Out of <b>stock<\/b>/.test(e)));
  assert.ok(log.some((e) => /Order-declined email sent/.test(e)));

  // A second click, or a stale page, changes nothing and sends nothing.
  sent = [];
  assert.equal(await declineOrder(env(), DEFAULT_SETTINGS, (await getOrder(db, id))!, "", "Staff"), false);
  assert.equal(sent.length, 0);
  assert.equal(await qty(), stockBefore + 1);
});

test("an order that already has an invoice, or was paid, cannot be declined", async () => {
  const a = await place(false, "inv@example.com");
  const b = await place(false, "paid@example.com");
  await db.prepare("UPDATE orders SET status = 'awaiting_payment' WHERE id = ?1").bind(a.body.orderId!).run();
  await updateMeta(db, a.body.orderId!, { btcpay_invoice_id: "INV1", checkout_link: "https://pay.example.com/i/INV1" });
  await db.prepare("UPDATE orders SET status = 'paid' WHERE id = ?1").bind(b.body.orderId!).run();
  sent = [];
  assert.equal(await declineOrder(env(), DEFAULT_SETTINGS, (await getOrder(db, a.body.orderId!))!, "", "Staff"), false);
  assert.equal(await declineOrder(env(), DEFAULT_SETTINGS, (await getOrder(db, b.body.orderId!))!, "", "Staff"), false);
  assert.equal((await getOrder(db, a.body.orderId!))?.status, "awaiting_payment");
  assert.equal((await getOrder(db, b.body.orderId!))?.status, "paid");
  assert.equal(sent.length, 0);
});

test("the declined email follows the shop's own wording, and no note means no note line", async () => {
  const { body } = await place(false, "words@example.com");
  const o = (await getOrder(db, body.orderId!))!;
  const lines = await getLines(db, o.id);
  const plain = orderDeclinedEmail(DEFAULT_SETTINGS, o, lines, "  ");
  assert.ok(!plain.html.includes("Note from the shop"));
  assert.ok(!plain.text.includes("Note from the shop"));
  const own = orderDeclinedEmail({ ...DEFAULT_SETTINGS, email_templates: JSON.stringify({ declined: { subject: "Order {order}: not accepted", body: "Sorry, not this time." } }) }, o, lines, "");
  assert.equal(own.subject, `Order ${o.id}: not accepted`);
  assert.ok(own.html.includes("Sorry, not this time."));
});

test("the declined template is listed with the others, so the owner can reword it", () => {
  assert.ok(TEMPLATE_KEYS.includes("declined"));
  assert.match(TEMPLATES.declined.subject, /\{order\}/);
  assert.ok(Object.keys(TEMPLATES.declined.vars).includes("order"));
});
