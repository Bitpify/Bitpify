// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

// Pre-order deposits (core/deposits.ts, lib/balances.ts): part now, the rest before anything ships. Money is counted
// once whatever arrives twice, and an order is a sale only when all of it is paid.

import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { applyMigrations } from "./sql.ts";
import { getProduct, loadProducts, seedCatalog, type Product } from "../src/core/catalog.ts";
import { awaitsBalance, balanceCents, depositCents, depositPcts, fullValue } from "../src/core/deposits.ts";
import { adjustBalance, balanceOf, creditAccount } from "../src/core/ledger.ts";
import { placeOrder } from "../src/core/placeOrder.ts";
import { applyPlan, exportCsv, planImport } from "../src/core/productCsv.ts";
import { b64url } from "../src/core/seal.ts";
import { createOrderId, editReservedOrder, ensureStockRows, readAllStock, reserveOrder, StockError } from "../src/core/stock.ts";
import { ensureInvoice } from "../src/lib/autoInvoice.ts";
import { applyBalanceInvoice, askForBalance, balanceInvoice, balanceInvoices, markBalancePaid, payBalance, refreshBalance, runBalances, stopBalance } from "../src/lib/balances.ts";
import type { Invoice } from "../src/lib/btcpay.ts";
import { handleBtcpayWebhook } from "../src/lib/btcpayWebhook.ts";
import { hmacSha256Hex } from "../src/lib/crypto.ts";
import { changeBlocked } from "../src/lib/orderEdits.ts";
import { applyInvoice, closeOrder, fulfillmentBadge, getOrder, invoiceTotal, markPaid, orderValue, paymentBadge } from "../src/lib/orders.ts";
import { initPii, orderSealKeys } from "../src/lib/pii.ts";
import { pickupRevealed } from "../src/lib/pickup.ts";
import { issueRefund } from "../src/lib/refunds.ts";
import { loadTaxReport, taxReportCsv, type Period } from "../src/lib/taxReport.ts";
import { DEFAULT_SETTINGS } from "../src/lib/settings.ts";
import { createEndpoint } from "../src/lib/webhooks.ts";
import type { Env, Settings } from "../src/types.ts";

const BAR = "silver-bar-1oz"; // 59.00
const CHIP = "gold-chip";
const DAY = 86400_000;

const PAIR = (await webcrypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as { publicKey: webcrypto.CryptoKey; privateKey: webcrypto.CryptoKey };
const JWK = await webcrypto.subtle.exportKey("jwk", PAIR.privateKey);
const SEAL = {
  PII_SEAL_PUBLIC_KEY: b64url(new Uint8Array(await webcrypto.subtle.exportKey("raw", PAIR.publicKey))), PII_INDEX_KEY: "test-index-key-0123456789abcdefghijklmnop",
  PII_SEAL_PRIVATE_KEY: JSON.stringify({ kty: "OKP", crv: "X25519", x: JWK.x, d: JWK.d }),
};

let mf: Miniflare;
let db: any;
let invoices: Map<string, Invoice>;
let made = 0, posts = 0, down = false, slow = 0;
let hold = false;
let refunds: { invoice: string; body: Record<string, unknown> }[] = [];
const app: typeof fetch = async (input, init) => {
  if (down) return new Response("down", { status: 503 });
  const url = new URL(String(input)), post = (init?.method ?? "GET") === "POST";
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  if (post && url.pathname.endsWith("/invoices")) {
    posts++;
    if (slow) await new Promise((r) => setTimeout(r, slow));
    const id = `INV${++made}`;
    const inv = { id, storeId: "teststore", status: "New", additionalStatus: "None", amount: body.amount, currency: body.currency, checkoutLink: `http://127.0.0.1:9911/i/${id}`, metadata: body.metadata, ...(hold ? { approval: { status: "pending" } } : {}) } as Invoice;
    invoices.set(id, inv);
    return Response.json(inv);
  }
  const refund = url.pathname.match(/\/invoices\/([^/]+)\/refund$/);
  if (refund) { refunds.push({ invoice: refund[1], body }); return Response.json({ id: `PP${refunds.length}`, viewLink: `http://127.0.0.1:9911/pp/${refunds.length}` }); }
  const status = url.pathname.match(/\/invoices\/([^/]+)\/status$/);
  if (status) {
    const inv = invoices.get(status[1])!;
    if (inv.status !== "New") return new Response("no", { status: 409 });
    inv.status = "Invalid";
    return Response.json(inv);
  }
  const one = url.pathname.match(/\/invoices\/([^/]+)$/);
  if (one && invoices.has(one[1])) return Response.json(invoices.get(one[1]));
  if (url.pathname.endsWith("/invoices")) return Response.json([]);
  return new Response("missing", { status: 404 });
};
const env = (over: Partial<Env> = {}) => ({
  DB: db, ...SEAL, PUBLIC_URL: "https://shop.example.com", PASSWORD_PEPPER: "test-pepper-0123456789abcdefghijklmnop", BTCPAY_URL: "http://127.0.0.1:9911", BTCPAY_STORE_ID: "teststore", BTCPAY_API_KEY: "k",
  BTCPAY_WEBHOOK_SECRET: "w", ORDER_LINK_SECRET: "test_order_link_secret_0123456789abcdef", MAIL_FROM: "Shop <shop@example.com>", ...over,
}) as unknown as Env;
const S: Settings = { ...DEFAULT_SETTINGS };

const order = async (id: string) => (await getOrder(db, id))!;
const events = async (id: string) => ((await db.prepare("SELECT message FROM cms_order_events WHERE order_id = ?1 ORDER BY id").bind(id).all()).results as { message: string }[]).map((e) => e.message);
const queued = async (id: string) => ((await db.prepare("SELECT event, payload FROM webhook_deliveries ORDER BY rowid").all()).results as { event: string; payload: string }[])
  .filter((x) => x.payload.includes(id)).map((x) => ({ event: x.event, data: JSON.parse(x.payload).data }));
const reserve = async (over: Partial<Parameters<typeof reserveOrder>[1]> = {}) => {
  const id = createOrderId();
  await reserveOrder(db, {
    id, lines: [{ slug: BAR, quantity: 1 }], buyerName: "Test Buyer", buyerEmail: "buyer@example.com", buyerCountry: "Portugal",
    shipping: { name: "Post", quoteCents: 500 }, seal: orderSealKeys(), deposit: { pcts: { [BAR]: 30 } }, ...over,
  });
  return id;
};
const invoiceFor = async (id: string) => {
  const r = await ensureInvoice(env(), S, await order(id), { shippingCents: 500, fetchImpl: app });
  assert.ok(r.ok, JSON.stringify(r));
  return invoices.get(r.invoiceId)!;
};
/** An order whose deposit (17.70 of 59.00) is paid: 41.30 and 5.00 shipping are left. */
const deposited = async (over: Partial<Parameters<typeof reserveOrder>[1]> = {}) => {
  const id = await reserve(over);
  const inv = await invoiceFor(id);
  await applyInvoice(env(), S, await order(id), Object.assign(inv, { status: "Settled" }));
  return id;
};
const open = async (id: string) => {
  const r = await payBalance(env(), S, await order(id), app);
  assert.ok(r.ok, JSON.stringify(r));
  return (await balanceInvoices(db, id))[0];
};
const arrive = async (invoiceId: string, status: string, additionalStatus = "None") => {
  Object.assign(invoices.get(invoiceId)!, { status, additionalStatus });
  await applyBalanceInvoice(env(), S, (await balanceInvoice(db, invoiceId))!, invoices.get(invoiceId)!, app);
};

before(async () => {
  assert.ok(await initPii(SEAL as never));
  mf = newMiniflare({ modules: true, script: "export default { fetch: () => new Response() }", d1Databases: { DB: "deposits" } });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  await seedCatalog(db, true);
  await ensureStockRows(db);
});
after(() => mf.dispose());
beforeEach(async () => {
  invoices = new Map(); refunds = []; posts = 0; down = false; slow = 0; hold = false;
  await db.batch([db.prepare("UPDATE stock SET qty = 50"), db.prepare("UPDATE products SET preorder_note = '', deposit_pct = 0"),
    db.prepare("UPDATE products SET preorder_note = 'Ships in May', deposit_pct = 30 WHERE slug = ?1").bind(BAR)]);
});

// ── The rules ────────────────────────────────────────────────────────────
const P = (over: Partial<Product>) => ({ slug: "a", kind: "physical", giftCard: false, preorderNote: "May", depositPct: 30, ...over }) as Product;

test("a deposit needs a pre-order that ships; one item paid on delivery of a file makes it all due at once", () => {
  assert.deepEqual(depositPcts([P({})], [{ slug: "a:v1" }]), { "a:v1": 30 });
  assert.deepEqual(depositPcts([P({}), P({ slug: "b", preorderNote: "", depositPct: 50 })], [{ slug: "a" }, { slug: "b" }]), { a: 30 });
  assert.equal(depositPcts([P({ preorderNote: "" })], [{ slug: "a" }]), null);
  assert.equal(depositPcts([P({ depositPct: 0 })], [{ slug: "a" }]), null);
  assert.equal(depositPcts([P({})], [{ slug: "a", plan: 3 }]), null);
  for (const b of [{ kind: "digital" as const }, { giftCard: true }]) assert.equal(depositPcts([P({}), P({ slug: "b", ...b })], [{ slug: "a" }, { slug: "b" }]), null);
  assert.equal(depositPcts([], [{ slug: "gone" }]), null);
});

test("the deposit is a share of the pre-order and all of the rest, and neither part is dust", () => {
  assert.equal(depositCents([{ slug: "a", paidCents: 5900 }], { a: 30 }), 1770);
  assert.equal(depositCents([{ slug: "a", paidCents: 5900 }, { slug: "b", paidCents: 2000 }], { a: 30 }), 3770);
  const odd = depositCents([{ slug: "a", paidCents: 3333 }], { a: 33 })!;
  assert.ok(Number.isInteger(odd) && Math.abs(odd - 1099.89) <= 1);
  assert.equal(depositCents([{ slug: "a", paidCents: 300 }], { a: 30 }), null);
  assert.equal(depositCents([{ slug: "a", paidCents: 300 }], { a: 90 }), null);
});

// ── Placing it ───────────────────────────────────────────────────────────
test("the database works the deposit out itself, and refuses one the buyer did not see", async () => {
  const id = await reserve({ deposit: { pcts: { [BAR]: 30 }, expectCents: 1770 } });
  const o = await order(id);
  assert.deepEqual([o.deposit_cents, o.balance_open, fullValue(o)], [1770, 1, 6400]);
  const before = (await db.prepare("SELECT qty FROM stock WHERE slug = ?1").bind(BAR).first()).qty;
  await assert.rejects(reserve({ deposit: { pcts: { [BAR]: 30 }, expectCents: 1000 } }), (e) => e instanceof StockError && e.code === "deposit");
  assert.equal((await db.prepare("SELECT qty FROM stock WHERE slug = ?1").bind(BAR).first()).qty, before);
});

test("a discount lowers the deposit too, and a tip and shipping wait for the rest", async () => {
  const id = await reserve({ extraDiscounts: [{ title: "Ten", amountCents: 1000 }], tip: { cents: 400, maxPct: 20 } });
  const o = await order(id);
  assert.equal(o.deposit_cents, 1470);
  assert.equal(balanceCents(o), 4900 - 1470 + 400 + 500);
});

test("checkout: the browser sends what it showed; a stale amount or a product without deposit is asked again", async () => {
  const place = async (deposit: unknown, lines: object[] = [{ slug: BAR, qty: 1 }]) => {
    const request = new Request("http://shop.test/api/orders", {
      method: "POST", headers: { Origin: "http://shop.test", "Content-Type": "application/json" },
      body: JSON.stringify({
        website: "", turnstileToken: "", acks: { payInvoicedAmount: true, readPayPage: true }, lines, ...(deposit === undefined ? {} : { deposit }),
        buyer: { name: "Test Buyer", email: `b${++made}@example.com`, country: "Portugal", address: "1 Main St", city: "Lisbon", postalCode: "1100", phone: "+351000000" },
      }),
    });
    const r = await placeOrder({ request, env: env() as never, skipTurnstile: true, fetchImpl: app, customer: null });
    return { status: r.status, body: await r.json() as { error?: string; field?: string; orderId?: string; id?: string } };
  };
  assert.deepEqual([(await place(1769)).status, (await place(1769)).body.error], [409, "deposit_changed"]);
  assert.equal((await place("1770")).body.field, "deposit");
  assert.equal((await place(5900, [{ slug: CHIP, qty: 1 }])).body.error, "deposit_changed");
  const ok = await place(1770);
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal((await order((ok.body.orderId ?? ok.body.id)!)).deposit_cents, 1770);
  // Everything now is always possible.
  const all = await place(undefined);
  assert.deepEqual([all.status, (await order((all.body.orderId ?? all.body.id)!)).deposit_cents], [201, null]);
});

test("editing a request moves its deposit; without the pre-order there is none", async () => {
  const id = await reserve();
  await editReservedOrder(db, id, [{ slug: BAR, quantity: 2 }], orderSealKeys());
  assert.equal((await order(id)).deposit_cents, 3540);
  // The percentage is the one it was sold with, whatever the product says now.
  await db.prepare("UPDATE products SET deposit_pct = 60 WHERE slug = ?1").bind(BAR).run();
  await editReservedOrder(db, id, [{ slug: BAR, quantity: 1 }], orderSealKeys());
  assert.equal((await order(id)).deposit_cents, 1770);
  await editReservedOrder(db, id, [{ slug: CHIP, quantity: 1 }], orderSealKeys());
  const o = await order(id);
  assert.deepEqual([o.deposit_cents, o.balance_open], [null, 0]);
});

// ── The deposit is paid ──────────────────────────────────────────────────
test("the deposit's invoice is for the deposit; once paid nothing is a sale yet, and nothing ships", async () => {
  const id = await reserve();
  const inv = await invoiceFor(id);
  assert.equal(Number(inv.amount), 17.7);
  await applyInvoice(env(), S, await order(id), Object.assign(inv, { status: "Settled" }));
  await applyInvoice(env(), S, await order(id), inv);
  const o = await order(id);
  assert.deepEqual([o.status, o.balance_open, o.paid_at, !!o.deposit_paid_at], ["paid", 1, null, true]);
  assert.deepEqual([invoiceTotal(o), orderValue(o), balanceCents(o), awaitsBalance(o)], [1770, 6400, 4630, true]);
  assert.deepEqual([paymentBadge(o)[0], fulfillmentBadge(o)![0], pickupRevealed(o)], ["Deposit paid", "Balance due", false]);
  assert.equal((await events(id)).filter((m) => m.startsWith("Deposit: Payment confirmed")).length, 1);
  await assert.rejects(db.prepare("UPDATE orders SET status = 'shipped' WHERE id = ?1").bind(id).run(), /balance_open/);
  await assert.rejects(db.prepare("INSERT INTO order_shipments (order_id, carrier, tracking_number, shipped_at) VALUES (?1, 'other', 'X1', 1)").bind(id).run(), /balance_open/);
  assert.match(String(await changeBlocked(db, o)), /deposit/);
});

test("store credit pays towards the deposit, and can cover all of it", async () => {
  await db.prepare("INSERT INTO cms_customers(id, email, password_hash, email_verified_at, created_at, updated_at) VALUES ('cu1', 'cu1-idx', 'x', 1, 0, 0)").run();
  assert.equal(await adjustBalance(db, { account: creditAccount("cu1"), cents: 5000, currency: "EUR", note: "t", by: "owner" }), "ok");
  const id = await reserve({ tender: { accounts: [creditAccount("cu1")], extraDueCents: 500 } });
  assert.equal((await order(id)).tender_cents, 1770);
  assert.equal(await balanceOf(db, creditAccount("cu1"), "EUR"), 3230);
  const r = await ensureInvoice(env(), S, await order(id), { shippingCents: 500, fetchImpl: app });
  assert.equal(posts, 0, JSON.stringify(r));
  const o = await order(id);
  assert.deepEqual([o.status, o.balance_open, balanceCents(o)], ["paid", 1, 4630]);
  const x = await open(id);
  assert.equal(x.amount_cents, 4630);
  await arrive(x.invoice_id, "Settled");
  const done = await order(id);
  assert.deepEqual([done.balance_open, invoiceTotal(done), done.invoice_total_cents], [0, 6400, 4630]);
});

// ── The rest ─────────────────────────────────────────────────────────────
test("the rest is paid once: the order is a sale then, and only then", async () => {
  const id = await deposited();
  const x = await open(id);
  assert.deepEqual([x.amount_cents, Number(invoices.get(x.invoice_id)!.amount)], [4630, 46.3]);
  await arrive(x.invoice_id, "Processing");
  assert.equal((await order(id)).balance_open, 1);
  assert.deepEqual(await payBalance(env(), S, await order(id), app), { ok: false, why: "processing" });
  await arrive(x.invoice_id, "Settled");
  await arrive(x.invoice_id, "Settled");
  const o = await order(id);
  assert.deepEqual([o.balance_open, invoiceTotal(o), orderValue(o), !!o.paid_at, balanceCents(o)], [0, 6400, 6400, true, 0]);
  assert.equal((await events(id)).filter((m) => /^The rest of .* is paid/.test(m)).length, 1);
  assert.deepEqual([paymentBadge(o)[0], fulfillmentBadge(o)![0]], ["Paid", "Unfulfilled"]);
  assert.deepEqual(await payBalance(env(), S, o, app), { ok: false, why: "nothing" });
  await db.prepare("UPDATE orders SET status = 'shipped' WHERE id = ?1").bind(id).run();
});

test("the rest is recorded whole even when the order's payment row is missing", async () => {
  const id = await deposited();
  const x = await open(id);
  await db.prepare("DELETE FROM cms_order_meta WHERE order_id = ?1").bind(id).run();
  await arrive(x.invoice_id, "Settled");
  await arrive(x.invoice_id, "Settled");
  const o = await order(id);
  assert.deepEqual([o.balance_open, invoiceTotal(o), !!o.paid_at, o.issue], [0, 6400, true, ""]);
});

test("two settlements at the same moment count once", async () => {
  const id = await deposited();
  const x = await open(id);
  Object.assign(invoices.get(x.invoice_id)!, { status: "Settled" });
  await Promise.all([1, 2, 3].map(() => applyBalanceInvoice(env(), S, x, invoices.get(x.invoice_id)!, app)));
  const o = await order(id);
  assert.deepEqual([invoiceTotal(o), o.issue], [6400, ""]);
  assert.equal((await events(id)).filter((m) => /^The rest of .* is paid/.test(m)).length, 1);
});

test("the webhook finds the order by the invoice for the rest, and believes only the payment app", async () => {
  const id = await deposited();
  const x = await open(id);
  const deliver = async () => {
    const raw = new TextEncoder().encode(JSON.stringify({ storeId: "teststore", invoiceId: x.invoice_id, type: "InvoiceSettled", deliveryId: `d${Math.random()}` }));
    return handleBtcpayWebhook({ env: env(), settings: S, raw: raw.buffer as ArrayBuffer, signature: `sha256=${await hmacSha256Hex("w", raw as never)}`, fetchImpl: app });
  };
  assert.equal((await deliver()).status, 200);
  assert.equal((await order(id)).balance_open, 1);
  invoices.get(x.invoice_id)!.status = "Settled";
  assert.equal((await deliver()).status, 200);
  assert.equal((await order(id)).balance_open, 0);
});

test("two clicks make one invoice; the open one is used again, a run out one is replaced", async () => {
  const id = await deposited();
  posts = 0; slow = 60;
  const both = await Promise.all([payBalance(env(), S, await order(id), app), payBalance(env(), S, await order(id), app)]);
  assert.equal(posts, 1);
  assert.deepEqual(both.map((r) => (r.ok ? "ok" : r.why)).sort(), ["busy", "ok"]);
  slow = 0;
  const again = await payBalance(env(), S, await order(id), app);
  assert.ok(again.ok && posts === 1);
  const first = (await balanceInvoices(db, id))[0].invoice_id;
  Object.assign(invoices.get(first)!, { status: "Expired" });
  const next = await payBalance(env(), S, await order(id), app);
  assert.ok(next.ok);
  assert.equal(Number(posts), 2);
  // Money that arrives on both: the second is the owner's to give back.
  const second = (await balanceInvoices(db, id)).find((x) => x.invoice_id !== first)!.invoice_id;
  await arrive(second, "Settled");
  await arrive(first, "Settled", "PaidLate");
  const o = await order(id);
  assert.deepEqual([invoiceTotal(o), o.issue, o.issue_invoice], [6400, "double", first]);
});

test("a late payment on an invoice that ran out still pays the rest", async () => {
  const id = await deposited();
  const x = await open(id);
  await arrive(x.invoice_id, "Expired");
  assert.equal((await order(id)).balance_open, 1);
  await arrive(x.invoice_id, "Settled", "PaidLate");
  assert.equal((await order(id)).balance_open, 0);
});

test("too little, another amount, or an invoice of another connection never counts", async () => {
  const id = await deposited();
  const x = await open(id);
  await arrive(x.invoice_id, "Expired", "PaidPartial");
  let o = await order(id);
  assert.deepEqual([o.balance_open, o.issue], [1, "underpaid"]);
  const y = await open(id);
  Object.assign(invoices.get(y.invoice_id)!, { amount: "1.00", status: "Settled" });
  await applyBalanceInvoice(env(), S, (await balanceInvoice(db, y.invoice_id))!, invoices.get(y.invoice_id)!, app);
  o = await order(id);
  assert.deepEqual([o.balance_open, o.issue], [1, "unknown_invoice"]);
  Object.assign(invoices.get(y.invoice_id)!, { amount: "46.30" });
  await applyBalanceInvoice(env({ BTCPAY_STORE_ID: "other" } as never), S, (await balanceInvoice(db, y.invoice_id))!, invoices.get(y.invoice_id)!, app);
  assert.equal((await order(id)).balance_open, 1);
});

test("paid too much: the order is paid, and the extra is flagged", async () => {
  const id = await deposited();
  const x = await open(id);
  await arrive(x.invoice_id, "Settled", "PaidOver");
  const o = await order(id);
  assert.deepEqual([o.balance_open, invoiceTotal(o), o.issue, o.issue_invoice], [0, 6400, "overpaid", x.invoice_id]);
});

test("the payment app holds the invoice: the buyer waits, and gets the link when the owner approves it", async () => {
  const id = await deposited();
  hold = true;
  assert.deepEqual(await payBalance(env(), S, await order(id), app), { ok: false, why: "held" });
  assert.deepEqual(await payBalance(env(), S, await order(id), app), { ok: false, why: "held" });
  const x = (await balanceInvoices(db, id))[0];
  assert.equal(x.hold, "pending");
  Object.assign(invoices.get(x.invoice_id)!, { approval: { status: "approved" } });
  const r = await payBalance(env(), S, await order(id), app);
  assert.ok(r.ok && r.url === x.checkout_link);
  assert.equal((await balanceInvoices(db, id))[0].hold, "approved");
});

test("the payment app is down: nothing is made up, and the next try works", async () => {
  const id = await deposited();
  down = true;
  assert.deepEqual(await payBalance(env(), S, await order(id), app), { ok: false, why: "app" });
  assert.equal((await stopBalance(env(), S, await order(id), app)).ok, true);
  down = false;
  const x = await open(id);
  down = true;
  assert.equal((await stopBalance(env(), S, await order(id), app)).ok, false);
  assert.equal((await markBalancePaid(env(), S, await order(id), "owner", app)).ok, false);
  await refreshBalance(env(), S, id, 0, app);
  assert.equal((await balanceInvoice(db, x.invoice_id))!.status, "New");
});

// ── Staff ────────────────────────────────────────────────────────────────
test("asked for, reminded once, then the owner hears it is late; the order is never cancelled by itself", async () => {
  const id = await deposited(), t0 = Date.now();
  assert.equal((await askForBalance(env(), S, await order(id), { days: 0, author: "owner" })).ok, false);
  assert.equal((await askForBalance(env({ BTCPAY_API_KEY: "" } as never), S, await order(id), { days: 14, author: "owner" })).ok, false);
  assert.equal((await askForBalance(env(), S, await order(id), { days: 14, author: "owner", at: t0 })).ok, true);
  const o = await order(id);
  assert.deepEqual([o.balance_requested_at, o.balance_due_at], [t0, t0 + 14 * DAY]);
  const said = async (t: number) => { await runBalances(env(), S, t, app); const r = await db.prepare("SELECT reminded FROM order_balances WHERE order_id = ?1").bind(id).first(); return r.reminded; };
  assert.equal(await said(t0 + 10 * DAY), 0);
  assert.equal(await said(t0 + 11 * DAY + 1), 1);
  assert.equal(await said(t0 + 12 * DAY), 1);
  assert.equal(await said(t0 + 14 * DAY + 1), 2);
  await said(t0 + 20 * DAY);
  assert.equal((await events(id)).filter((m) => m.includes("was due")).length, 1);
  assert.equal((await events(id)).filter((m) => m.startsWith("Reminder to pay the rest")).length, 1);
  assert.equal((await order(id)).status, "paid");
  // Asking again starts over.
  await askForBalance(env(), S, await order(id), { days: 7, author: "owner", at: t0 + 21 * DAY });
  assert.equal((await db.prepare("SELECT reminded FROM order_balances WHERE order_id = ?1").bind(id).first()).reminded, 0);
});

test("a payment on its way holds the reminder back without losing it", async () => {
  const id = await deposited(), t0 = Date.now();
  await askForBalance(env(), S, await order(id), { days: 14, author: "owner", at: t0 });
  const x = await open(id);
  await arrive(x.invoice_id, "Processing");
  const said = async (t: number) => { await runBalances(env(), S, t, app); return (await db.prepare("SELECT reminded FROM order_balances WHERE order_id = ?1").bind(id).first()).reminded; };
  assert.equal(await said(t0 + 12 * DAY), 0);
  await arrive(x.invoice_id, "Invalid");
  assert.equal(await said(t0 + 12 * DAY + 60_000), 1);
});

test("the job finds a payment whose webhook was missed", async () => {
  const id = await deposited();
  const x = await open(id);
  invoices.get(x.invoice_id)!.status = "Settled";
  await runBalances(env(), S, Date.now() + 5 * 60_000 + DAY, app);
  assert.equal((await order(id)).balance_open, 0);
});

test("marked as paid by hand: the open invoice is voided first, and a payment on its way stops it", async () => {
  const id = await deposited();
  const x = await open(id);
  assert.equal((await markBalancePaid(env(), S, await order(id), "owner", app)).ok, true);
  assert.equal(invoices.get(x.invoice_id)!.status, "Invalid");
  const o = await order(id);
  assert.deepEqual([o.balance_open, invoiceTotal(o)], [0, 6400]);
  assert.equal((await markBalancePaid(env(), S, o, "owner", app)).ok, false);
  const other = await deposited(), y = await open(other);
  invoices.get(y.invoice_id)!.status = "Processing";
  assert.equal((await markBalancePaid(env(), S, await order(other), "owner", app)).ok, false);
  assert.equal((await order(other)).balance_open, 1);
});

test("a deposit marked as paid by hand leaves the rest open", async () => {
  const id = await reserve();
  await markPaid(env(), S, await order(id), "cash", "owner");
  const o = await order(id);
  assert.deepEqual([o.status, o.balance_open, o.paid_at, balanceCents(o)], ["paid", 1, null, 5900 + 500 - 1770]);
  const x = await open(id);
  await arrive(x.invoice_id, "Settled");
  const done = await order(id);
  assert.deepEqual([done.balance_open, invoiceTotal(done)], [0, 6400]);
});

test("cancelled: the deposit is refundable then, never more than it, and a late rest is flagged", async () => {
  const id = await deposited();
  const x = await open(id);
  const early = await issueRefund(env(), S, await order(id), { cents: null, note: "", by: "owner", emailBuyer: false, fetchImpl: app });
  assert.ok(!early.ok && /cancel the order first/.test(early.error));
  // An invoice that can still be paid stops a plain close; staff void it first (routes/admin/orders.tsx).
  assert.equal(await closeOrder(env(), await order(id), "cancelled", true, "owner"), false);
  assert.equal((await stopBalance(env(), S, await order(id), app)).ok, true);
  const qty = (await db.prepare("SELECT qty FROM stock WHERE slug = ?1").bind(BAR).first()).qty;
  assert.ok(await closeOrder(env(), await order(id), "cancelled", true, "owner"));
  assert.equal((await db.prepare("SELECT qty FROM stock WHERE slug = ?1").bind(BAR).first()).qty, qty + 1);
  const o = await order(id);
  assert.equal((await issueRefund(env(), S, o, { cents: 1771, note: "", by: "owner", emailBuyer: false, fetchImpl: app })).ok, false);
  const r = await issueRefund(env(), S, o, { cents: 1770, note: "", by: "owner", emailBuyer: false, fetchImpl: app });
  assert.ok(r.ok && r.cents === 1770, JSON.stringify(r));
  assert.equal((await issueRefund(env(), S, await order(id), { cents: 1, note: "", by: "owner", emailBuyer: false, fetchImpl: app })).ok, false);
  await arrive(x.invoice_id, "Settled", "PaidLate");
  const late = await order(id);
  assert.deepEqual([late.status, late.balance_open, late.issue, late.issue_invoice], ["cancelled", 1, "late", x.invoice_id]);
  assert.equal(invoiceTotal(late), 1770);
  assert.equal((await payBalance(env(), S, late, app)).ok, false);
});

test("an order that was never paid runs out like any other", async () => {
  const id = await reserve();
  const inv = await invoiceFor(id);
  await applyInvoice(env(), S, await order(id), Object.assign(inv, { status: "Expired" }), { release: true, graceMs: 0 } as never);
  const o = await order(id);
  assert.ok(o.status === "expired" || o.flag === "invoice_expired");
  assert.equal(o.deposit_paid_at, null);
  assert.deepEqual(await payBalance(env(), S, o, app), { ok: false, why: "nothing" });
});

// ── What programs and files say ──────────────────────────────────────────
test("webhooks: the deposit is its own event, and order.paid comes with the rest", async () => {
  await db.prepare("DELETE FROM webhook_deliveries").run();
  await createEndpoint(env(), "https://hooks.example.com/b", "order.deposit_paid,order.paid", "owner");
  const id = await deposited();
  let sent = await queued(id);
  assert.deepEqual(sent.map((x) => x.event), ["order.deposit_paid"]);
  assert.match(JSON.stringify(sent[0].data), /"deposit_cents":1770/);
  assert.match(JSON.stringify(sent[0].data), /"balance_due_cents":4630/);
  assert.doesNotMatch(JSON.stringify(sent), /buyer@example\.com|Test Buyer/);
  await arrive((await open(id)).invoice_id, "Settled");
  sent = await queued(id);
  assert.deepEqual(sent.map((x) => x.event), ["order.deposit_paid", "order.paid"]);
  assert.match(JSON.stringify(sent[1].data), /"balance_due_cents":0/);
});

test("the VAT report counts the order when all of it is paid, and lists a deposit received apart until then", async () => {
  const at = Date.UTC(2031, 2, 10), month = (m: number): Period => ({ from: `2031-0${m}-01`, to: `2031-0${m}-28`, fromMs: Date.UTC(2031, m - 1, 1), toMs: Date.UTC(2031, m, 1) });
  const id = await deposited();
  await db.prepare("UPDATE order_balances SET deposit_paid_at = ?2 WHERE order_id = ?1").bind(id, at).run();
  let rep = await loadTaxReport(db, month(3));
  assert.deepEqual([rep.lines.length, rep.deposits], [0, [{ country: "PT", currency: "EUR", orders: 1, cents: 1770 }]]);
  assert.match(taxReportCsv(rep), /Deposits \(not included\),.*,1,,,17\.70/);
  await arrive((await open(id)).invoice_id, "Settled");
  await db.prepare("UPDATE cms_order_meta SET paid_at = ?2 WHERE order_id = ?1").bind(id, Date.UTC(2031, 4, 2)).run();
  // March still shows it: the deposit came then. May has the order, and no deposit of its own.
  assert.equal((await loadTaxReport(db, month(3))).deposits.length, 1);
  rep = await loadTaxReport(db, month(5));
  assert.deepEqual([rep.lines.length, rep.lines[0].netCents + rep.lines[0].vatCents, rep.deposits.length], [1, 6400, 0]);
  await db.prepare("UPDATE cms_order_meta SET paid_at = ?2 WHERE order_id = ?1").bind(id, at + DAY).run();
  assert.equal((await loadTaxReport(db, month(3))).deposits.length, 0);
});

test("the products file carries the percentage, and refuses one that makes no sense", async () => {
  const at = async () => new Map((await loadProducts(db)).map((p) => [p.slug, p]));
  const csv = exportCsv(await loadProducts(db), await readAllStock(db));
  const rows = csv.split("\r\n");
  assert.ok(rows[0].endsWith(",deposit_percent,min_quantity,case_size,max_quantity,company_only,variant_cost") && rows.some((x) => x.startsWith(BAR) && x.endsWith(",30,,,,,")));
  const run = async (text: string) => { const old = await at(); const plan = planImport(text, old, () => true); if (!plan.errors.length) await applyPlan(db, plan, old, await readAllStock(db)); return plan.errors.map((e) => e.message); };
  assert.deepEqual(await run(`handle,deposit_percent\r\n${BAR},45\r\n`), []);
  assert.equal((await getProduct(db, BAR))!.depositPct, 45);
  for (const bad of ["100", "-1", "12.5", "x"]) assert.match((await run(`handle,deposit_percent\r\n${BAR},${bad}\r\n`))[0], /whole number from 1 to 99/);
  assert.match((await run(`handle,deposit_percent\r\n${CHIP},30\r\n`))[0], /preorder_note/);
  assert.match((await run("handle,title,price,kind,preorder_note,deposit_percent\r\nfile,File,5,digital,May,30\r\n"))[0], /ship/);
  assert.deepEqual(await run(`handle,deposit_percent\r\n${BAR},\r\n`), []);
  assert.equal((await getProduct(db, BAR))!.depositPct, 0);
});
