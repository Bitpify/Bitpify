// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** Store credit: the ledger, holding it at checkout, giving it back, invoicing the rest, and refunds to it. */
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { seedCatalog } from "../src/core/catalog.ts";
import { adjustBalance, balanceOf, closeStatements, creditAccount, MIN_BITCOIN_REMAINDER_CENTS, planTender, releaseExcessStatements } from "../src/core/ledger.ts";
import { placeOrder } from "../src/core/placeOrder.ts";
import { b64url } from "../src/core/seal.ts";
import { createOrderId, editReservedOrder, ensureStockRows, reserveOrder, restoreOrder } from "../src/core/stock.ts";
import { ensureInvoice } from "../src/lib/autoInvoice.ts";
import type { Invoice } from "../src/lib/btcpay.ts";
import { bitcoinDue, closeOrder, getOrder, invoiceTotal, markPaid } from "../src/lib/orders.ts";
import { initPii } from "../src/lib/pii.ts";
import { issueCreditRefund, issueRefund, listRefunds, refundLeft } from "../src/lib/refunds.ts";
import { DEFAULT_SETTINGS } from "../src/lib/settings.ts";
import type { Env, Settings } from "../src/types.ts";
import { applyMigrations } from "./sql.ts";

const WHITE = "silver-bar-1oz"; // 59.00
const PAIR = (await webcrypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as { publicKey: webcrypto.CryptoKey; privateKey: webcrypto.CryptoKey };
const JWK = await webcrypto.subtle.exportKey("jwk", PAIR.privateKey);
const SEAL = { PII_SEAL_PUBLIC_KEY: b64url(new Uint8Array(await webcrypto.subtle.exportKey("raw", PAIR.publicKey))), PII_INDEX_KEY: "test-index-key-0123456789abcdefghijklmnop" };
const ON: Settings = { ...DEFAULT_SETTINGS, store_credit: 1 };

let mf: Miniflare;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;
let invoices: Map<string, Invoice>;
let refunds: Array<Record<string, unknown>>;
let customers = 0;

const btc: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  const method = init?.method ?? "GET";
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  if (/\/refund$/.test(url.pathname)) { refunds.push(body); return Response.json({ id: `PP${refunds.length}`, viewLink: "http://127.0.0.1:9911/pp/1" }); }
  if (method === "POST" && url.pathname.endsWith("/invoices")) {
    const id = `INV${invoices.size + 1}`;
    const inv: Invoice = { id, storeId: "teststore", status: "New", additionalStatus: "None", amount: body.amount, currency: body.currency, checkoutLink: `http://127.0.0.1:9911/i/${id}`, metadata: body.metadata };
    invoices.set(id, inv);
    return Response.json(inv);
  }
  if (url.pathname.endsWith("/invoices")) return Response.json([]);
  return new Response("missing", { status: 404 });
};

const env = () => ({
  DB: db, ...SEAL, PUBLIC_URL: "https://shop.example.com", BTCPAY_URL: "http://127.0.0.1:9911", BTCPAY_STORE_ID: "teststore", BTCPAY_API_KEY: "k",
  BTCPAY_WEBHOOK_SECRET: "w", ORDER_LINK_SECRET: "test_order_link_secret_0123456789abcdef", MAIL_FROM: "Shop <shop@example.com>",
}) as unknown as Env;

/** A customer with a verified email and, optionally, some credit. */
async function customer(cents = 0): Promise<string> {
  const id = `cu${++customers}`;
  await db.prepare("INSERT INTO cms_customers(id, email, password_hash, email_verified_at, created_at, updated_at) VALUES (?1, ?2, 'x', 1, 0, 0)").bind(id, `${id}-idx`).run();
  // One manual entry adds at most 500.00, so a larger balance takes several.
  for (let left = cents; left > 0; left -= 50_000) assert.equal(await adjustBalance(db as never, { account: creditAccount(id), currency: "EUR", cents: Math.min(left, 50_000), note: "test", by: "owner" }), "ok");
  return id;
}
const balance = (id: string) => balanceOf(db as never, creditAccount(id), "EUR");

async function reserve(customerId: string | null, extraDueCents = 0, qty = 1) {
  const id = createOrderId();
  await reserveOrder(db as never, {
    id, lines: [{ slug: WHITE, quantity: qty }], buyerName: "Test Buyer", buyerEmail: "buyer@example.com", buyerCountry: "Portugal",
    tender: customerId ? { accounts: [creditAccount(customerId)], extraDueCents } : null,
  });
  return (await getOrder(db as never, id))!;
}

const request = (body: Record<string, unknown>) => new Request("http://shop.test/api/orders", {
  method: "POST",
  headers: { Origin: "http://shop.test", "Content-Type": "application/json" },
  body: JSON.stringify({
    lines: [{ slug: WHITE, qty: 1 }], acks: { payInvoicedAmount: true, readPayPage: true }, turnstileToken: "", website: "",
    buyer: { name: "Test Buyer", email: "buyer@example.com", country: "Portugal", address: "1 Example Street", city: "Lisbon", postalCode: "1100-001", phone: "+351000000" },
    ...body,
  }),
});
const place = (body: Record<string, unknown>, cu: { id: string; verified: boolean } | null) => placeOrder({ request: request(body), env: env() as never, skipTurnstile: true, fetchImpl: btc, customer: cu });

before(async () => {
  mf = newMiniflare({ modules: true, script: `export default { async fetch() { return new Response("ok"); } }`, d1Databases: { DB: "store-credit" }, d1Persist: false });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  await seedCatalog(db as never);
  await ensureStockRows(db as never);
  await initPii({ ...SEAL, PII_SEAL_PRIVATE_KEY: JSON.stringify({ kty: "OKP", crv: "X25519", x: JWK.x, d: JWK.d }) } as unknown as Env);
  await db.prepare("INSERT INTO cms_settings(key, value) VALUES ('store_credit', '1')").run();
});
after(async () => { await mf.dispose(); });
beforeEach(async () => {
  invoices = new Map();
  refunds = [];
  await db.batch([db.prepare("DELETE FROM cms_order_events"), db.prepare("DELETE FROM order_invoices"), db.prepare("DELETE FROM order_refunds"), db.prepare("DELETE FROM order_lines"), db.prepare("DELETE FROM cms_order_meta"), db.prepare("DELETE FROM orders"), db.prepare("DELETE FROM cms_login_attempts"), db.prepare("UPDATE stock SET qty = 100 WHERE slug = ?1").bind(WHITE)]);
});

test("one manual entry adds at most 500.00; removing can take more", async () => {
  const account = creditAccount("cap");
  const entry = (cents: number) => adjustBalance(db as never, { account, currency: "EUR", cents, note: "n", by: "owner" });
  assert.equal(await entry(50_001), "invalid");
  assert.equal(await entry(50_000), "ok");
  assert.equal(await entry(50_000), "ok");
  assert.equal(await entry(-100_000), "ok");
});

test("planTender takes everything that is due, or leaves a remainder that can be paid on chain", () => {
  const one = (cents: number) => [{ account: "a", cents }];
  assert.deepEqual(planTender(one(10_000), 5900), [{ account: "a", cents: 5900 }]);
  assert.deepEqual(planTender(one(1000), 5900), [{ account: "a", cents: 1000 }]);
  assert.deepEqual(planTender(one(5899), 5900), [{ account: "a", cents: 5900 - MIN_BITCOIN_REMAINDER_CENTS }]);
  assert.deepEqual(planTender(one(50), 60), []);
  assert.deepEqual(planTender(one(0), 5900), []);
  assert.deepEqual(planTender([{ account: "a", cents: 300 }, { account: "b", cents: 9000 }], 5900), [{ account: "a", cents: 300 }, { account: "b", cents: 5600 }]);
});

test("the ledger refuses to go below zero, and its entries can't be changed or removed", async () => {
  const cu = await customer(500);
  const account = creditAccount(cu);
  assert.equal(await adjustBalance(db as never, { account, currency: "EUR", cents: -501, note: "n", by: "owner" }), "insufficient");
  assert.equal(await adjustBalance(db as never, { account, currency: "EUR", cents: 0, note: "n", by: "owner" }), "invalid");
  assert.equal(await adjustBalance(db as never, { account, currency: "EUR", cents: 1.5, note: "n", by: "owner" }), "invalid");
  assert.equal(await adjustBalance(db as never, { account, currency: "EUR", cents: 100, note: "n", by: "owner", onceKey: "form-1" }), "ok");
  assert.equal(await adjustBalance(db as never, { account, currency: "EUR", cents: 100, note: "n", by: "owner", onceKey: "form-1" }), "repeat");
  assert.equal(await balance(cu), 600);
  await assert.rejects(db.prepare("UPDATE ledger_entries SET amount_cents = 9999 WHERE account = ?1").bind(account).run(), /ledger_append_only/);
  await assert.rejects(db.prepare("DELETE FROM ledger_entries WHERE account = ?1").bind(account).run(), /ledger_append_only/);
  await db.batch(closeStatements(db as never, account, 1));
  assert.equal(await balance(cu), 0);
  const notes = await db.prepare("SELECT COUNT(*) AS n FROM ledger_entries WHERE account = ?1 AND note <> ''").bind(account).first<{ n: number }>();
  assert.equal(notes?.n, 0);
});

test("two orders at once never spend the same credit", async () => {
  const cu = await customer(5900);
  const results = await Promise.allSettled([reserve(cu), reserve(cu), reserve(cu)]);
  const held = results.flatMap((r) => (r.status === "fulfilled" ? [r.value.tender_cents ?? 0] : []));
  assert.equal(held.reduce((n, x) => n + x, 0), 5900);
  assert.ok(await balance(cu) === 0);
});

test("cancelling or expiring an unpaid order gives the credit back once; a paid order keeps it, also when cancelled", async () => {
  const cu = await customer(2000);
  const a = await reserve(cu);
  assert.equal(a.tender_cents, 2000);
  assert.equal(await balance(cu), 0);
  assert.equal((await restoreOrder(db as never, a.id, "expired")).restored, true);
  assert.equal((await restoreOrder(db as never, a.id, "cancelled")).restored, false);
  assert.equal(await balance(cu), 2000);

  const b = await reserve(cu);
  const paid = await markPaid(env(), ON, b, "", "owner");
  await closeOrder(env(), paid, "cancelled", true, "owner");
  assert.equal((await restoreOrder(db as never, b.id, "cancelled")).restored, false);
  assert.equal(await balance(cu), 0);
});

test("checkout invoices only the remainder, and re-invoicing keeps to it", async () => {
  const cu = await customer(2000);
  const res = await place({ useCredit: true }, { id: cu, verified: true });
  assert.equal(res.status, 201);
  const { orderId } = await res.json() as { orderId: string };
  const o = (await getOrder(db as never, orderId))!;
  assert.equal(o.tender_cents, 2000);
  assert.equal(o.total_cents, 5900);
  const inv = invoices.get(o.btcpay_invoice_id!)!;
  const due = invoiceTotal(o) - 2000;
  assert.equal(inv.amount, (due / 100).toFixed(2));
  assert.equal(o.invoice_total_cents, due);
  assert.equal(bitcoinDue(o), due);
  // What payments are matched against is the remainder, recorded per invoice.
  const rec = await db.prepare("SELECT amount_cents FROM order_invoices WHERE invoice_id = ?1").bind(inv.id).first<{ amount_cents: number }>();
  assert.equal(rec?.amount_cents, due);
  const again = await ensureInvoice(env(), ON, o, { shippingCents: (o.shipping_cents ?? 0) + 500, replace: false, fetchImpl: btc });
  assert.equal(again.ok && again.invoiceId, inv.id);
  assert.equal(await balance(cu), 0);
});

test("credit that covers everything pays the order with no invoice", async () => {
  const cu = await customer(100_000);
  const res = await place({ useCredit: true }, { id: cu, verified: true });
  const body = await res.json() as { orderId: string; checkoutUrl?: string };
  const o = (await getOrder(db as never, body.orderId))!;
  assert.equal(o.status, "paid");
  assert.equal(invoices.size, 0);
  assert.equal(o.invoice_total_cents, 0);
  assert.equal(o.tender_cents, invoiceTotal(o));
  assert.equal(await balance(cu), 100_000 - invoiceTotal(o));
  assert.match(body.checkoutUrl ?? "", /\/account\/order\/.+\?t=/);
  const events = await db.prepare("SELECT message FROM cms_order_events WHERE order_id = ?1").bind(o.id).all<{ message: string }>();
  assert.ok(events.results.some((e) => e.message.startsWith("Paid in full from the balance")));
});

test("credit is only for the signed-in, verified customer who asks, while the feature is on", async () => {
  const cu = await customer(2000);
  assert.equal((await place({ useCredit: true }, null)).status, 409);
  assert.equal((await place({ useCredit: true }, { id: cu, verified: false })).status, 409);
  await db.prepare("UPDATE cms_settings SET value = '0' WHERE key = 'store_credit'").run();
  assert.equal((await place({ useCredit: true }, { id: cu, verified: true })).status, 409);
  await db.prepare("UPDATE cms_settings SET value = '1' WHERE key = 'store_credit'").run();
  // Not asked for: nothing is taken, whatever else the browser sends.
  const res = await place({ tenderCents: 2000 }, { id: cu, verified: true });
  const { orderId } = await res.json() as { orderId: string };
  assert.equal((await getOrder(db as never, orderId))!.tender_cents, 0);
  assert.equal(await balance(cu), 2000);
});

test("an order paid partly from a balance can't be edited", async () => {
  const cu = await customer(1000);
  const o = await reserve(cu);
  await assert.rejects(editReservedOrder(db as never, o.id, [{ slug: WHITE, quantity: 2 }]), /paid from a balance/);
  assert.equal((await getOrder(db as never, o.id))!.total_cents, o.total_cents);
});

test("refunds never exceed what was paid, and the balance part never goes back in bitcoin", async () => {
  const cu = await customer(2000);
  const res = await place({ useCredit: true }, { id: cu, verified: true });
  const { orderId } = await res.json() as { orderId: string };
  await db.prepare("UPDATE cms_order_meta SET customer_id = ?2 WHERE order_id = ?1").bind(orderId, cu).run();
  let o = await markPaid(env(), ON, (await getOrder(db as never, orderId))!);
  const total = invoiceTotal(o), inBitcoin = bitcoinDue(o);

  const tooMuch = await issueRefund(env(), ON, o, { cents: inBitcoin + 1, note: "", by: "owner", emailBuyer: false, fetchImpl: btc });
  assert.equal(tooMuch.ok, false);
  assert.equal(refunds.length, 0);
  assert.equal((await issueRefund(env(), ON, o, { cents: inBitcoin, note: "", by: "owner", emailBuyer: false, fetchImpl: btc })).ok, true);
  assert.equal((await issueRefund(env(), ON, o, { cents: 1, note: "", by: "owner", emailBuyer: false, fetchImpl: btc })).ok, false);

  o = (await getOrder(db as never, orderId))!;
  assert.deepEqual(refundLeft(o, await listRefunds(db as never, orderId)), { total: total - inBitcoin, bitcoin: 0, credit: total - inBitcoin, card: 0 });
  const both = await Promise.all([1, 2].map(() => issueCreditRefund(env(), ON, o, { cents: total - inBitcoin, note: "", by: "owner", emailBuyer: false })));
  assert.equal(both.filter((r) => r.ok).length, 1);
  assert.equal(await balance(cu), total - inBitcoin);
  assert.equal((await issueCreditRefund(env(), ON, o, { cents: 1, note: "", by: "owner", emailBuyer: false })).ok, false);
});

test("a whole bitcoin order can be refunded to store credit, and then not in bitcoin as well", async () => {
  const cu = await customer();
  const res = await place({}, { id: cu, verified: true });
  const { orderId } = await res.json() as { orderId: string };
  await db.prepare("UPDATE cms_order_meta SET customer_id = ?2 WHERE order_id = ?1").bind(orderId, cu).run();
  const o = await markPaid(env(), ON, (await getOrder(db as never, orderId))!);
  const total = invoiceTotal(o);
  assert.equal((await issueCreditRefund(env(), DEFAULT_SETTINGS, o, { cents: total, note: "", by: "owner", emailBuyer: false })).ok, false, "off: nothing to credit");
  assert.equal((await issueCreditRefund(env(), ON, o, { cents: total, note: "", by: "owner", emailBuyer: false })).ok, true);
  assert.equal(await balance(cu), total);
  assert.equal((await issueRefund(env(), ON, o, { cents: 1, note: "", by: "owner", emailBuyer: false, fetchImpl: btc })).ok, false);
  assert.equal(refunds.length, 0);
});

test("credit released in part and then the order cancelled: the rest comes back too, once", async () => {
  const cu = await customer(4000);
  const o = await reserve(cu);
  assert.equal(await balance(cu), 0);
  await db.batch(await releaseExcessStatements(db as never, o.id, 3000, Date.now()) as never);
  assert.equal(await balance(cu), 1000);
  await restoreOrder(db as never, o.id, "cancelled");
  await restoreOrder(db as never, o.id, "cancelled");
  assert.equal(await balance(cu), 4000);
});

test("after an exchange, the bitcoin refund limit shrinks by what the exchange used", async () => {
  const cu = await customer(2000);
  const o = await reserve(cu);
  assert.equal((await ensureInvoice(env(), ON, o, { fetchImpl: btc })).ok, true);
  const paid = await markPaid(env(), ON, (await getOrder(db as never, o.id))!);
  // 59.00: 20.00 from credit, 39.00 in bitcoin. An exchange used 30.00 of it.
  await db.prepare("INSERT INTO order_returns (order_id, lines, reason, note, restocked, refund_cents, author, created_at, exchange_order_id, credit_cents) VALUES (?1, '[]', 'other', '', 0, 0, 'owner', 0, 'gone', 3000)").bind(o.id).run();
  const left = refundLeft(paid, [], undefined, 3000);
  assert.deepEqual([left.total, left.bitcoin], [2900, 900]);
  assert.equal((await issueRefund(env(), ON, paid, { cents: 901, note: "", by: "owner", emailBuyer: false, fetchImpl: btc })).ok, false);
  assert.equal((await issueRefund(env(), ON, paid, { cents: 900, note: "", by: "owner", emailBuyer: false, fetchImpl: btc })).ok, true);
  assert.equal((await issueRefund(env(), ON, paid, { cents: 1, note: "", by: "owner", emailBuyer: false, fetchImpl: btc })).ok, false);
});
