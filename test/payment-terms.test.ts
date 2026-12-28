// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

// Payment terms (core/terms.ts, lib/terms.ts): a company's order ships before it is paid. Who may, how much at once, and
// that the money is counted once, on the day it arrives.

import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { applyMigrations } from "./sql.ts";
import { seedCatalog, type Product } from "../src/core/catalog.ts";
import { awaitsBalance, balanceCents, onTerms } from "../src/core/deposits.ts";
import { placeOrder } from "../src/core/placeOrder.ts";
import { b64url } from "../src/core/seal.ts";
import { createOrderId, ensureStockRows, reserveOrder, StockError } from "../src/core/stock.ts";
import { cleanPo, dueDate, owedBy, owedByAll, termsItems, termsOffer } from "../src/core/terms.ts";
import { fromTzInput, toTzInput } from "../src/core/time.ts";
import { SHOP_TZ } from "../src/core/store.ts";
import { ensureInvoice } from "../src/lib/autoInvoice.ts";
import { applyBalanceInvoice, balanceInvoice, balanceInvoices, markBalancePaid, payBalance, runBalances } from "../src/lib/balances.ts";
import type { Invoice } from "../src/lib/btcpay.ts";
import { getCompany, saveCompany, saveCompanyTerms } from "../src/lib/companies.ts";
import { exchangeBlocked } from "../src/lib/exchanges.ts";
import { changeBlocked } from "../src/lib/orderEdits.ts";
import { closeOrder, fulfillmentBadge, getLines, getOrder, invoiceTotal, markPaid, paymentBadge } from "../src/lib/orders.ts";
import { initPii, orderSealKeys } from "../src/lib/pii.ts";
import { pickupRevealed } from "../src/lib/pickup.ts";
import { issueRefund, listRefunds, refundLeft } from "../src/lib/refunds.ts";
import { runRetention } from "../src/lib/retention.ts";
import { loadTaxReport, taxReportCsv } from "../src/lib/taxReport.ts";
import { acceptOnTerms, moveDueDate, runTerms, takeOff, termsBlocked } from "../src/lib/terms.ts";
import { DEFAULT_SETTINGS } from "../src/lib/settings.ts";
import { createEndpoint } from "../src/lib/webhooks.ts";
import type { Env, OrderView, Settings } from "../src/types.ts";

const BAR = "silver-bar-1oz"; // 59.00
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
  .filter((x) => x.payload.includes(id)).map((x) => ({ event: x.event, order: JSON.parse(x.payload).data.order }));
const company = async (terms: { days?: number | null; limit?: number | null; pause?: boolean } = {}) => {
  const id = await saveCompany(db, null, { name: "Acme Example GmbH", vatId: "", phone: "", note: "", billingEmail: "accounts@example.com" });
  await saveCompanyTerms(db, id, { termsDays: terms.days === undefined ? 30 : terms.days, creditLimitCents: terms.limit ?? null, termsPause: terms.pause ?? true });
  return id;
};
/** 59.00 and 5.00 shipping. */
const reserve = async (companyId: string | null, over: Partial<Parameters<typeof reserveOrder>[1]> = {}) => {
  const id = createOrderId();
  await reserveOrder(db, {
    id, lines: [{ slug: BAR, quantity: 1 }], buyerName: "Test Buyer", buyerEmail: `b${++made}@example.com`, buyerCountry: "Portugal",
    shipping: { name: "Post", quoteCents: 500 }, seal: orderSealKeys(), companyId, ...over,
  });
  return id;
};
const accepted = async (companyId: string, over: { days?: number; at?: number } = {}, more: Partial<Parameters<typeof reserveOrder>[1]> = {}) => {
  const id = await reserve(companyId, more);
  const r = await acceptOnTerms(env(), S, await order(id), { days: over.days ?? 30, at: over.at });
  assert.ok(r.ok, JSON.stringify(r));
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
const ship = (id: string) => db.prepare("UPDATE orders SET status = 'shipped' WHERE id = ?1").bind(id).run();

before(async () => {
  assert.ok(await initPii(SEAL as never));
  mf = newMiniflare({ modules: true, script: "export default { fetch: () => new Response() }", d1Databases: { DB: "terms" } });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  await seedCatalog(db, true);
  await ensureStockRows(db);
});
after(() => mf.dispose());
beforeEach(async () => {
  invoices = new Map(); refunds = []; posts = 0; down = false; slow = 0; hold = false;
  await db.batch([db.prepare("UPDATE stock SET qty = 500"), db.prepare("UPDATE products SET preorder_note = '', deposit_pct = 0"), db.prepare("DELETE FROM webhook_deliveries")]);
});

// ── The rules ────────────────────────────────────────────────────────────
test("due means until that day is over, in the shop's time zone, whatever the clock does", () => {
  for (const day of ["2026-01-10", "2026-03-01", "2026-03-28", "2026-10-20", "2026-12-20"]) {
    const due = dueDate(fromTzInput(`${day}T15:30`, SHOP_TZ)!, 10);
    const want = new Date(Date.parse(`${day}T00:00:00Z`) + 10 * DAY).toISOString().slice(0, 10);
    assert.equal(toTzInput(due, SHOP_TZ), `${want}T23:59`, day);
  }
});

test("an order number is short and plain", () => {
  assert.equal(cleanPo("  PO-2026/17   a "), "PO-2026/17 a");
  assert.equal(cleanPo("Замовлення №5".replace("№", "#")), "Замовлення #5");
  assert.deepEqual([cleanPo(""), cleanPo(null), cleanPo("  ")], [null, null, null]);
  for (const v of ["<b>x</b>", "x".repeat(41), "a\"b", 5, ["x"]]) assert.equal(cleanPo(v), "bad", String(v));
});

test("only goods that ship can be paid later; a limit counts what waits; an overdue order pauses it", () => {
  const P = (over: Partial<Product>) => ({ slug: "a", kind: "physical", giftCard: false, ...over }) as Product;
  assert.equal(termsItems([P({})], [{ slug: "a:v1" }]), true);
  assert.equal(termsItems([P({ kind: "digital" })], [{ slug: "a" }]), false);
  assert.equal(termsItems([P({ giftCard: true })], [{ slug: "a" }]), false);
  assert.equal(termsItems([P({})], [{ slug: "a", plan: 1 }]), false);
  assert.equal(termsItems([], [{ slug: "a" }]), false);
  const t = { termsDays: 30, creditLimitCents: 10000, termsPause: true }, none = { cents: 0, orders: 0, lateCents: 0, lateOrders: 0, waitingCents: 0 };
  assert.equal(termsOffer({ ...t, termsDays: null }, none, 1, true), null);
  assert.deepEqual(termsOffer(t, none, 10000, true), { ok: true, days: 30 });
  assert.deepEqual(termsOffer(t, { ...none, cents: 4000, waitingCents: 1000 }, 5001, true), { ok: false, days: 30, why: "limit", leftCents: 5000 });
  assert.deepEqual(termsOffer(t, { ...none, lateOrders: 1 }, 1, true), { ok: false, days: 30, why: "late" });
  assert.deepEqual(termsOffer({ ...t, termsPause: false }, { ...none, lateOrders: 1 }, 1, true), { ok: true, days: 30 });
  assert.deepEqual(termsOffer(t, none, 1, false), { ok: false, days: 30, why: "items" });
});

// ── Accepting ────────────────────────────────────────────────────────────
test("accepted: it ships unpaid, is due, is no sale yet, and both the buyer and the company's address are told", async () => {
  const co = await company(), at = Date.now();
  const id = await accepted(co, { at }, { poNumber: "PO-7" });
  const o = await order(id);
  assert.deepEqual([o.status, o.balance_open, o.terms_days, o.po_number, o.balance_due_at, balanceCents(o), invoiceTotal(o)], ["paid", 1, 30, "PO-7", dueDate(at, 30), 6400, 6400]);
  assert.deepEqual([onTerms(o), awaitsBalance(o), o.paid_at], [true, false, null]);
  assert.deepEqual([paymentBadge(o)[0], fulfillmentBadge(o)![0], pickupRevealed(o)], ["Payment due", "Unfulfilled", true]);
  assert.equal(paymentBadge({ ...o, balance_due_at: 1 })[0], "Overdue");
  const said = await events(id);
  assert.ok(said.some((m) => m.includes("on payment terms")) && said.some((m) => /buyer/.test(m)) && said.some((m) => /address for invoices/.test(m)), said.join("\n"));
  await ship(id);
  assert.equal((await order(id)).status, "shipped");
  assert.equal(paymentBadge(await order(id))[0], "Payment due");
  assert.deepEqual(await owedBy(db, co), { cents: 6400, orders: 1, lateCents: 0, lateOrders: 0, waitingCents: 0 });
  assert.deepEqual((await owedByAll(db)).get(co), { cents: 6400, lateCents: 0 });
  assert.equal((await owedBy(db, co, at + 32 * DAY)).lateCents, 6400);
});

test("a deposit still holds the goods back: the database lets only payment terms ship unpaid", async () => {
  await db.prepare("UPDATE products SET preorder_note = 'May', deposit_pct = 30 WHERE slug = ?1").bind(BAR).run();
  const id = await reserve(null, { deposit: { pcts: { [BAR]: 30 } } });
  await db.prepare("UPDATE orders SET status = 'paid' WHERE id = ?1").bind(id).run();
  await assert.rejects(ship(id), /balance_open/);
});

test("who can't be: no company, an invoice already out, a download; and only once", async () => {
  const co = await company();
  assert.match((await acceptOnTerms(env(), S, await order(await reserve(null)), { days: 30 }) as { error: string }).error, /for companies/);
  const id = await reserve(co);
  for (const days of [0, 366, 1.5, NaN]) assert.equal((await acceptOnTerms(env(), S, await order(id), { days })).ok, false, String(days));
  const stale = await order(id);
  const both = await Promise.all([acceptOnTerms(env(), S, stale, { days: 30 }), acceptOnTerms(env(), S, stale, { days: 10 })]);
  assert.deepEqual(both.map((x) => x.ok).sort(), [false, true]);
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM order_balances WHERE order_id = ?1").bind(id).first()).n, 1);
  const invoiced = await reserve(co, { termsDays: 30 });
  assert.ok((await ensureInvoice(env(), S, await order(invoiced), { shippingCents: 500, fetchImpl: app })).ok);
  assert.equal((await order(invoiced)).terms_days, null, "an invoice to pay now takes the place of the terms");
  assert.equal((await acceptOnTerms(env(), S, { ...(await order(invoiced)), status: "reserved", btcpay_invoice_id: null } as OrderView, { days: 30 })).ok, false);
  const lines = await getLines(db, id);
  assert.match((await termsBlocked(db, await order(await reserve(co)), [{ ...lines[0], digital: true }]))!, /delivered on payment/);
});

test("an order accepted on terms never gets an invoice of the other kind", async () => {
  const co = await company(), id = await reserve(co), stale = await order(id);
  assert.ok((await acceptOnTerms(env(), S, stale, { days: 30 })).ok);
  assert.equal((await ensureInvoice(env(), S, stale, { shippingCents: 500, fetchImpl: app })).ok, false);
  assert.equal(posts, 0);
});

// ── The limit ────────────────────────────────────────────────────────────
test("the limit holds when checkouts race, and an order waiting for the shop counts", async () => {
  const co = await company({ limit: 13000 });
  const all = await Promise.allSettled([1, 2, 3, 4].map(() => reserve(co, { termsDays: 30 })));
  assert.equal(all.filter((x) => x.status === "fulfilled").length, 2, "2 of 64.00 fit in 130.00");
  for (const x of all) if (x.status === "rejected") assert.ok(x.reason instanceof StockError && x.reason.code === "terms", String(x.reason));
  assert.equal((await owedBy(db, co)).waitingCents, 12800);
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM orders WHERE company_id = ?1").bind(co).first()).n, 2, "a refused one leaves nothing behind");
});

test("terms that changed, or an overdue order, refuse it; paying makes room again", async () => {
  const co = await company({ days: 30, limit: 7000 });
  await assert.rejects(reserve(co, { termsDays: 60 }), (e: StockError) => e.code === "terms");
  const old = await accepted(co, { at: Date.now() - 40 * DAY });
  await saveCompanyTerms(db, co, { termsDays: 30, creditLimitCents: 20000, termsPause: true });
  await assert.rejects(reserve(co, { termsDays: 30 }), (e: StockError) => e.code === "terms");
  await saveCompanyTerms(db, co, { termsDays: 30, creditLimitCents: 20000, termsPause: false });
  await reserve(co, { termsDays: 30 });
  await saveCompanyTerms(db, co, { termsDays: 30, creditLimitCents: 13000, termsPause: true });
  assert.ok((await markBalancePaid(env(), S, await order(old), "Owner", app)).ok);
  await reserve(co, { termsDays: 30 });
});

// ── Paying ───────────────────────────────────────────────────────────────
test("paid after it shipped: a sale once, on the day the money came, whatever arrives twice", async () => {
  const co = await company(), id = await accepted(co);
  await ship(id);
  const inv = await open(id);
  assert.deepEqual([inv.amount_cents, invoices.get(inv.invoice_id)!.amount], [6400, "64.00"]);
  assert.equal((await open(id)).invoice_id, inv.invoice_id, "the open one again, not a second");
  await arrive(inv.invoice_id, "Processing");
  assert.deepEqual(await payBalance(env(), S, await order(id), app), { ok: false, why: "processing" });
  await arrive(inv.invoice_id, "Settled");
  await arrive(inv.invoice_id, "Settled");
  const o = await order(id);
  assert.deepEqual([o.status, o.balance_open, o.invoice_total_cents, o.balance_invoice_id, o.issue ?? ""], ["shipped", 0, 6400, inv.invoice_id, ""]);
  assert.ok(o.paid_at);
  assert.deepEqual([paymentBadge(o)[0], balanceCents(o), (await owedBy(db, co)).cents], ["Paid", 0, 0]);
  assert.deepEqual(await payBalance(env(), S, o, app), { ok: false, why: "nothing" });
  assert.equal((await events(id)).filter((m) => m.startsWith("The payment of")).length, 1);
  const r = await issueRefund(env(), S, o, { cents: 1000, note: "", by: "Owner", emailBuyer: false, fetchImpl: app });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(await exchangeBlocked(db, await order(id)), null, "once paid, its items can be exchanged");
  assert.equal(refunds[0].invoice, inv.invoice_id, "refunded from the invoice that paid it");
});

test("a payment the payment app never told us about is found, also after the order shipped", async () => {
  const co = await company(), id = await accepted(co);
  await ship(id);
  const inv = await open(id);
  invoices.get(inv.invoice_id)!.status = "Settled";
  const r = await runBalances(env(), S, Date.now() + 10 * 60_000, app);
  assert.ok(r.checked >= 1);
  assert.deepEqual([(await order(id)).balance_open, (await order(id)).status], [0, "shipped"]);
});

test("nothing is refunded, exchanged or changed on an order that is not paid", async () => {
  const co = await company(), id = await accepted(co);
  await ship(id);
  const o = await order(id);
  assert.match((await issueRefund(env(), S, { ...o, btcpay_invoice_id: "X" } as OrderView, { cents: 100, note: "", by: "O", emailBuyer: false, fetchImpl: app }) as { error: string }).error, /not paid yet/);
  assert.match((await exchangeBlocked(db, o))!, /payment terms/);
  assert.match((await changeBlocked(db, { ...o, status: "paid" } as OrderView))!, /payment terms/);
});

test("cancelled before it ships: its stock goes back and it owes nothing; money that still comes is flagged", async () => {
  const co = await company(), id = await accepted(co), inv = await open(id);
  assert.equal(await closeOrder(env(), await order(id), "cancelled", true, "Owner"), false, "not with an open invoice");
  await arrive(inv.invoice_id, "Expired");
  assert.equal(await closeOrder(env(), await order(id), "cancelled", true, "Owner"), true);
  const o = await order(id);
  assert.deepEqual([o.status, balanceCents(o), (await owedBy(db, co)).cents, onTerms(o)], ["cancelled", 0, 0, false]);
  assert.ok((await events(id)).some((m) => m.includes("Nothing was paid yet")));
  await arrive(inv.invoice_id, "Settled", "PaidLate");
  assert.equal((await order(id)).issue, "late");
});

test("marked as paid now instead: the terms are gone", async () => {
  const co = await company(), id = await reserve(co, { termsDays: 30 });
  await markPaid(env(), S, await order(id), "", "Owner");
  const o = await order(id);
  assert.deepEqual([o.status, o.balance_open, o.terms_days, onTerms(o)], ["paid", 0, null, false]);
});

// ── Taking something off ─────────────────────────────────────────────────
test("taken off: the invoice that was open is voided, the new amount is asked, and the books add up", async () => {
  const co = await company(), id = await accepted(co);
  await ship(id);
  const first = await open(id);
  const less = (cents: number | null) => order(id).then((o) => takeOff(env(), S, o, { cents, note: "One came back", author: "Owner", email: true, fetchImpl: app }));
  for (const bad of [0, -5, 6401, null, 6350]) assert.equal((await less(bad)).ok, false, String(bad));
  assert.ok((await less(2000)).ok);
  assert.equal(invoices.get(first.invoice_id)!.status, "Invalid");
  assert.deepEqual([balanceCents(await order(id)), (await owedBy(db, co)).cents], [4400, 4400]);
  const second = await open(id);
  assert.equal(second.amount_cents, 4400);
  await arrive(second.invoice_id, "Settled");
  const o = await order(id), rows = await listRefunds(db, id);
  assert.deepEqual([o.invoice_total_cents, rows.map((r) => [r.amount_cents, r.method])], [6400, [[2000, "owed"]]]);
  assert.deepEqual([refundLeft(o, rows).total, refundLeft(o, rows).bitcoin], [4400, 4400], "never more than what came in");
});

test("an invoice made while something is taken off is not kept", async () => {
  const co = await company(), id = await accepted(co), before = await order(id);
  slow = 60;
  const paying = payBalance(env(), S, before, app);
  await new Promise((r) => setTimeout(r, 20));
  assert.ok((await takeOff(env(), S, before, { cents: 1000, note: "", author: "O", email: false, fetchImpl: app })).ok);
  assert.equal((await paying).ok, false);
  assert.equal([...invoices.values()].filter((x) => x.status === "New").length, 0);
});

test("an invoice opened just after the old one was voided stops the change: it is for the old amount", async () => {
  const co = await company(), id = await accepted(co), before = await order(id);
  await open(id);
  // The buyer opens a new one while the shop is asking the payment app to void the first.
  const sneaky: typeof fetch = async (input, init) => {
    const res = await app(input, init);
    if (String(input).endsWith("/status")) await db.prepare("INSERT INTO order_balance_invoices (invoice_id, order_id, amount_cents, currency, connection, checkout_link, status, additional, created_at) VALUES ('NEW1', ?1, 6400, 'EUR', 'x', 'x', 'New', 'None', 1)").bind(id).run();
    return res;
  };
  const r = await takeOff(env(), S, before, { cents: 1000, note: "", author: "O", email: false, fetchImpl: sneaky });
  assert.equal(r.ok, false);
  assert.equal((await order(id)).owed_less_cents, 0);
});

test("accepting is all or nothing: without its VAT nothing changes", async () => {
  const co = await company(), id = await reserve(co);
  await db.prepare("CREATE TRIGGER boom BEFORE UPDATE OF vat_bands ON orders BEGIN SELECT RAISE(ABORT, 'boom'); END").run();
  try { await assert.rejects(acceptOnTerms(env(), S, await order(id), { days: 30 }), /boom/); } finally { await db.prepare("DROP TRIGGER boom").run(); }
  const o = await order(id);
  assert.deepEqual([o.status, o.balance_open, o.balance_due_at], ["reserved", 0, null]);
});

test("all of it taken off: settled, with nothing left to refund", async () => {
  const co = await company(), id = await accepted(co);
  assert.ok((await takeOff(env(), S, await order(id), { cents: 6400, note: "", author: "Owner", email: true, fetchImpl: app })).ok);
  const o = await order(id), rows = await listRefunds(db, id);
  assert.deepEqual([o.balance_open, o.invoice_total_cents, refundLeft(o, rows).total, (await owedBy(db, co)).orders], [0, 6400, 0, 0]);
});

// ── Dates ────────────────────────────────────────────────────────────────
test("one reminder before, one when it is late, one a week and one a month later; moving the date starts again", async () => {
  const co = await company(), at = Date.now(), id = await accepted(co, { at });
  const due = (await order(id)).balance_due_at!;
  const run = async (t: number) => { await runBalances(env(), S, t, app); await runTerms(env(), S, t); return (await db.prepare("SELECT reminded r FROM order_balances WHERE order_id = ?1").bind(id).first()).r; };
  const mails = async () => (await events(id)).filter((m) => /emailed to the buyer|email to the buyer/.test(m)).length;
  const start = await mails();
  assert.equal(await run(due - 4 * DAY), 0);
  assert.equal(await run(due - 2 * DAY), 1);
  assert.equal(await run(due - 1 * DAY), 1);
  assert.equal(await run(due), 1, "the day itself is not late");
  assert.equal(await run(due + 1), 2);
  assert.equal(await run(due + 6 * DAY), 2);
  assert.equal(await run(due + 8 * DAY), 3);
  assert.equal(await run(due + 31 * DAY), 4);
  assert.equal(await run(due + 90 * DAY), 4);
  assert.equal(await mails() - start, 4);
  assert.ok((await moveDueDate(env(), S, await order(id), { days: 20, author: "Owner", email: false, at })).ok);
  assert.equal(await run(at), 0);
  assert.equal((await order(id)).balance_due_at, dueDate(at, 20));
  // Down for months: only the latest notice.
  assert.equal(await run(dueDate(at, 20) + 60 * DAY), 4);
  assert.equal(await mails() - start, 5);
});

test("no reminder on the day it is accepted, and none while a payment is on its way", async () => {
  const co = await company(), at = Date.now(), id = await accepted(co, { at, days: 2 });
  const reminded = async () => (await db.prepare("SELECT reminded r FROM order_balances WHERE order_id = ?1").bind(id).first()).r;
  await runTerms(env(), S, at + 60_000);
  assert.equal(await reminded(), 0);
  const inv = await open(id);
  await arrive(inv.invoice_id, "Processing");
  await runTerms(env(), S, at + 5 * DAY);
  assert.equal(await reminded(), 0);
});

test("the buyer's details are kept until it is paid", async () => {
  const co = await company(), id = await accepted(co, {}, { poNumber: "PO 1" }), long = Date.now() + 400 * DAY;
  await ship(id);
  await db.prepare("UPDATE cms_order_meta SET shipped_at = 1, delivered_at = 1 WHERE order_id = ?1").bind(id).run();
  await runRetention(env(), S, long);
  assert.equal((await order(id)).pii_erased_at, null);
  assert.ok((await markBalancePaid(env(), S, await order(id), "Owner", app)).ok);
  await runRetention(env(), S, long);
  assert.ok((await order(id)).pii_erased_at);
  assert.equal((await order(id)).po_number, null);
});

test("the VAT report lists it apart until the day it is paid", async () => {
  const co = await company(), day = (ms: number) => toTzInput(ms, SHOP_TZ).slice(0, 10);
  const jan = { from: "2024-01-01", to: "2024-01-31", fromMs: Date.parse("2024-01-01T00:00:00Z"), toMs: Date.parse("2024-02-01T00:00:00Z") };
  const today = { from: day(Date.now()), to: day(Date.now()), fromMs: Date.now() - DAY, toMs: Date.now() + DAY };
  const id = await accepted(co, { at: Date.parse("2024-01-10T12:00:00Z") });
  assert.deepEqual((await loadTaxReport(db, jan)).onTerms.map((l) => [l.orders, l.cents]), [[1, 6400]]);
  assert.match(taxReportCsv(await loadTaxReport(db, jan)), /Payment terms \(not included\).*64\.00/);
  const before = (await loadTaxReport(db, today)).lines.reduce((n, l) => n + l.orders, 0);
  assert.ok((await markBalancePaid(env(), S, await order(id), "Owner", app)).ok);
  assert.equal((await loadTaxReport(db, today)).lines.reduce((n, l) => n + l.orders, 0), before + 1);
  assert.deepEqual((await loadTaxReport(db, jan)).onTerms.map((l) => [l.orders, l.cents]), [[1, 6400]], "January still lists it: it was not paid in January");
});

// ── Checkout ─────────────────────────────────────────────────────────────
const checkout = async (co: string, body: Record<string, unknown> = {}, opts: { auto?: boolean; line?: Record<string, unknown> } = {}) => {
  const c = (await getCompany(db, co))!, cu = `cu${++made}`;
  await db.prepare("INSERT INTO cms_customers(id, email, password_hash, email_verified_at, created_at, updated_at) VALUES (?1, ?1, 'x', 1, 0, 0)").bind(cu).run();
  const res = await placeOrder({
    request: new Request("https://shop.example.com/api/cms/orders", { method: "POST", headers: { origin: "https://shop.example.com", "content-type": "application/json" }, body: JSON.stringify({
      website: "", lines: [{ slug: BAR, qty: 1, ...opts.line }], acks: { payInvoicedAmount: true, readPayPage: true },
      buyer: { name: "Test Buyer", email: `${cu}@example.com`, country: "Portugal", address: "Rua Exemplo 1", city: "Porto", postalCode: "4000-001", phone: "+351 900 000 000" }, ...body,
    }) }),
    env: env() as never, skipTurnstile: true, ipLimitPerHour: 1000, fetchImpl: app, autoInvoice: opts.auto ?? true, customer: { id: cu, verified: true }, company: c,
  });
  return { status: res.status, body: await res.json() as Record<string, any> };
};

test("checkout: accepted at once, or waiting for a shop that approves by hand; never with other terms", async () => {
  const co = await company();
  const r = await checkout(co, { payLater: 30, poNumber: "PO 9" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.ok(String(r.body.checkoutUrl).startsWith("https://shop.example.com/account/order/"), "to the order page, not a payment page");
  const o = await order(r.body.orderId);
  assert.deepEqual([o.status, o.terms_days, o.po_number, onTerms(o), posts], ["paid", 30, "PO 9", true, 0]);
  const hand = await checkout(co, { payLater: 30 }, { auto: false });
  const w = await order(hand.body.orderId);
  assert.deepEqual([w.status, w.terms_days, w.balance_open, hand.body.checkoutUrl], ["reserved", 30, 0, undefined]);
  assert.equal((await owedBy(db, co)).waitingCents > 0, true);
  assert.deepEqual([(await checkout(co, { payLater: 60 })).status, (await checkout(co, { payLater: 60 })).body.error], [409, "terms_changed"]);
  assert.equal((await checkout(await company({ days: null }), { payLater: 30 })).status, 409);
  assert.equal((await checkout(co, { payLater: 0 })).status, 400);
  assert.equal((await checkout(co, { poNumber: "<x>" })).body.field, "poNumber");
  const now = await checkout(co, { poNumber: "PO 10" });
  assert.deepEqual([(await order(now.body.orderId)).status, (await order(now.body.orderId)).po_number, (await order(now.body.orderId)).terms_days], ["awaiting_payment", "PO 10", null]);
});

test("checkout: when it can't be accepted by itself, it waits for the shop and the buyer is told it arrived", async () => {
  const co = await company();
  await db.prepare("CREATE TRIGGER boom BEFORE INSERT ON order_balances BEGIN SELECT RAISE(ABORT, 'boom'); END").run();
  const r = await checkout(co, { payLater: 30 }).finally(() => db.prepare("DROP TRIGGER boom").run());
  const o = await order(r.body.orderId);
  assert.deepEqual([r.status, r.body.checkoutUrl, o.status, o.terms_days], [201, undefined, "reserved", 30]);
  assert.ok((await events(o.id)).some((m) => m.startsWith("Order-received email")), (await events(o.id)).join(" | "));
  assert.ok((await acceptOnTerms(env(), S, o, { days: 30 })).ok, "staff can still accept it");
});

test("checkout: above the limit it is refused, and nothing is reserved", async () => {
  const co = await company({ limit: 5000 }), stock = async () => (await db.prepare("SELECT qty FROM stock WHERE slug = ?1").bind(BAR).first()).qty, before = await stock();
  const r = await checkout(co, { payLater: 30 });
  assert.deepEqual([r.status, r.body.error, await stock()], [409, "terms_changed", before]);
});

test("programs see that it is not paid: order.on_terms first, order.paid when the money is there", async () => {
  const co = await company();
  await createEndpoint(env(), "https://hooks.example.com/orders", "order.created,order.on_terms,order.paid", "owner");
  const id = (await checkout(co, { payLater: 30, poNumber: "PO 1" })).body.orderId, owes = balanceCents(await order(id));
  assert.ok((await markBalancePaid(env(), S, await order(id), "Owner", app)).ok);
  const q = await queued(id);
  assert.deepEqual(q.map((x) => x.event), ["order.created", "order.on_terms", "order.paid"]);
  const { status, terms_days, balance_due_cents, po_number, due_at } = q[1].order;
  assert.deepEqual([status, terms_days, balance_due_cents, po_number], ["paid", 30, owes, "PO 1"]);
  assert.ok(owes > 0 && Date.parse(due_at) > Date.now());
  assert.equal(q[2].order.balance_due_cents, 0);
});
