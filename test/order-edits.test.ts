// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** Changing the items of a paid order: what applies at once, the invoice for a difference, and what stays refused. */
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { seedCatalog } from "../src/core/catalog.ts";
import { adjustBalance, creditAccount } from "../src/core/ledger.ts";
import { keptDiscount, orderTotals, stockMoves } from "../src/core/orderEdit.ts";
import { b64url } from "../src/core/seal.ts";
import { createOrderId, ensureStockRows, reserveOrder } from "../src/core/stock.ts";
import { loadTaxRates, orderVatForCountry, taxMode } from "../src/core/vat.ts";
import { ensureInvoice } from "../src/lib/autoInvoice.ts";
import type { Invoice } from "../src/lib/btcpay.ts";
import { cancelChange, changeBlocked, createChange, owedCents, pendingChange, quoteChange, refreshChange, type ChangeInput } from "../src/lib/orderEdits.ts";
import { applyInvoice, bitcoinDue, closeOrder, getLines, getOrder, invoiceTotal, orderValue } from "../src/lib/orders.ts";
import { initPii } from "../src/lib/pii.ts";
import { allowed } from "../src/lib/permissions.ts";
import { issueRefund, listRefunds, refundLeft } from "../src/lib/refunds.ts";
import { DEFAULT_SETTINGS } from "../src/lib/settings.ts";
import type { Env, Settings } from "../src/types.ts";
import { applyMigrations } from "./sql.ts";

const WHITE = "silver-bar-1oz"; // 59.00
const CHIP = "gold-chip";
const PAIR = (await webcrypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as { publicKey: webcrypto.CryptoKey; privateKey: webcrypto.CryptoKey };
const JWK = await webcrypto.subtle.exportKey("jwk", PAIR.privateKey);
const SEAL = { PII_SEAL_PUBLIC_KEY: b64url(new Uint8Array(await webcrypto.subtle.exportKey("raw", PAIR.publicKey))), PII_INDEX_KEY: "test-index-key-0123456789abcdefghijklmnop" };

let mf: Miniflare;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;
let invoices: Map<string, Invoice>;
let failInvoices = false;
let chipPrice = 0;
// Invoice ids stay unique across tests: the database does not reset between them.
let made = 0;
const lastInvoice = () => [...invoices.values()].at(-1)!;

const btc: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  const method = init?.method ?? "GET";
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  if (/\/refund$/.test(url.pathname)) return Response.json({ id: "PP1", viewLink: "http://127.0.0.1:9911/pp/1" });
  const status = url.pathname.match(/\/invoices\/([^/]+)\/status$/);
  if (status) { const inv = invoices.get(status[1])!; inv.status = "Invalid"; return Response.json(inv); }
  if (method === "POST" && url.pathname.endsWith("/invoices")) {
    if (failInvoices) return new Response("down", { status: 500 });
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
  DB: db, ...SEAL, PUBLIC_URL: "https://shop.example.com", BTCPAY_URL: "http://127.0.0.1:9911", BTCPAY_STORE_ID: "teststore", BTCPAY_API_KEY: "k",
  BTCPAY_WEBHOOK_SECRET: "w", ORDER_LINK_SECRET: "test_order_link_secret_0123456789abcdef", MAIL_FROM: "Shop <shop@example.com>",
}) as unknown as Env;

const S: Settings = { ...DEFAULT_SETTINGS };
const stockOf = async (slug: string) => (await db.prepare("SELECT qty FROM stock WHERE slug = ?1").bind(slug).first<{ qty: number }>())!.qty;
const order = async (id: string) => (await getOrder(db as never, id))!;
const linesOf = async (id: string) => Object.fromEntries((await getLines(db as never, id)).map((l) => [l.slug, l.quantity]));

/** A paid order: reserved, invoiced and settled the way checkout does it. */
async function paid(opts: { qty?: number; settings?: Settings; discount?: number; credit?: number } = {}) {
  const settings = opts.settings ?? S;
  const id = createOrderId();
  let account: string | null = null;
  if (opts.credit) {
    await db.prepare("INSERT OR IGNORE INTO cms_customers(id, email, password_hash, email_verified_at, created_at, updated_at) VALUES ('cu1', 'cu1-idx', 'x', 1, 0, 0)").run();
    account = creditAccount("cu1");
    assert.equal(await adjustBalance(db as never, { account, currency: "EUR", cents: opts.credit, note: "t", by: "owner" }), "ok");
  }
  const mode = taxMode(settings);
  const qty = opts.qty ?? 2;
  const vat = orderVatForCountry(await loadTaxRates(db as never), mode, "Portugal", [5900 * qty], opts.discount ?? 0, 500);
  await reserveOrder(db as never, {
    id, lines: [{ slug: WHITE, quantity: qty }], buyerName: "Test Buyer", buyerEmail: "buyer@example.com", buyerCountry: "Portugal",
    tender: account ? { accounts: [account], extraDueCents: 500 } : null,
    shipping: { name: "Post", quoteCents: 500 },
    extraDiscounts: opts.discount ? [{ title: "Ten off", amountCents: opts.discount }] : [],
    vat, vatMode: mode === "off" ? null : mode,
  });
  const r = await ensureInvoice(env(), settings, await order(id), { shippingCents: 500, fetchImpl: btc });
  assert.ok(r.ok, JSON.stringify(r));
  const inv = invoices.get(r.invoiceId)!;
  inv.status = "Settled";
  await applyInvoice(env(), settings, await order(id), inv);
  assert.equal((await order(id)).status, "paid");
  return order(id);
}

/** Preview, then confirm with what the preview showed. */
async function change(id: string, input: Partial<ChangeInput>) {
  const full: ChangeInput = { quantities: [], add: [], ...input };
  const q = await quoteChange(db as never, await order(id), full);
  if (!q.ok) return q;
  return createChange(env(), S, await order(id), {
    ...full, author: "owner", notify: true, fetchImpl: btc,
    expect: { dueCents: q.quote.dueCents, owedCents: q.quote.owedCents, valueCents: q.quote.valueCents, seen: q.quote.seen },
  });
}
const settle = async (id: string, over: Partial<Invoice> = {}) => {
  const edit = (await db.prepare("SELECT invoice_id FROM order_edits WHERE order_id = ?1 ORDER BY rowid DESC LIMIT 1").bind(id).first<{ invoice_id: string }>())!;
  const inv = Object.assign(invoices.get(edit.invoice_id)!, { status: "Settled", ...over });
  await applyInvoice(env(), S, await order(id), inv);
  return inv;
};

before(async () => {
  await initPii({ ...SEAL, PII_SEAL_PRIVATE_KEY: b64url(new Uint8Array(Buffer.from(JSON.stringify(JWK)))) } as never).catch(() => false);
  mf = newMiniflare({ modules: true, script: "export default { fetch: () => new Response() }", d1Databases: { DB: "order-edits" } });
  db = await mf.getD1Database("DB");
  await applyMigrations(db as never);
});
after(async () => { await mf.dispose(); });

beforeEach(async () => {
  invoices = new Map();
  failInvoices = false;
  await seedCatalog(db as never).catch(() => undefined);
  await ensureStockRows(db as never);
  await db.prepare("UPDATE stock SET qty = 10").run();
  chipPrice = (await db.prepare("SELECT price_cents AS c FROM products WHERE slug = ?1").bind(CHIP).first<{ c: number }>())!.c;
});

test("the arithmetic: kept lines keep their share of the discount, shipping stays, VAT follows the order's mode", () => {
  const before_ = [{ slug: "a", quantity: 2, unit_price_cents: 1000 }, { slug: "b", quantity: 1, unit_price_cents: 2000 }];
  const after_ = [{ slug: "a", quantity: 1, unit_price_cents: 1000 }, { slug: "c", quantity: 1, unit_price_cents: 500 }];
  assert.equal(keptDiscount(before_, after_, 400), 100);
  assert.deepEqual(stockMoves(before_, after_), { added: [{ slug: "c", quantity: 1 }], removed: [{ slug: "a", quantity: 1 }, { slug: "b", quantity: 1 }] });
  const inc = orderTotals([1000, 500], 100, { shippingCents: 300, tipCents: 50, vatMode: "inclusive", rateBps: 2000 });
  assert.equal(inc.valueCents, 1400 + 50 + 300);
  const exc = orderTotals([1000, 500], 100, { shippingCents: 300, tipCents: 50, vatMode: "exclusive", rateBps: 2000 });
  assert.equal(exc.valueCents, 1400 + 50 + 300 + exc.vatCents);
  assert.equal(exc.vatCents, 340);
});

test("removing items applies at once: stock back, the difference owed, never more refunded than paid", async () => {
  const o = await paid();
  assert.equal(invoiceTotal(o), 12300);
  assert.equal(await stockOf(WHITE), 8);
  const r = await change(o.id, { quantities: [{ slug: WHITE, quantity: 1 }] });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual([r.dueCents, r.owedCents], [0, 5900]);
  const n = await order(o.id);
  assert.equal(n.status, "paid");
  assert.deepEqual(await linesOf(o.id), { [WHITE]: 1 });
  assert.equal(await stockOf(WHITE), 9);
  assert.deepEqual([n.subtotal_cents, n.total_cents, invoiceTotal(n), orderValue(n), owedCents(n, 0)], [5900, 5900, 12300, 6400, 5900]);
  assert.equal(refundLeft(n, []).total, 12300);
  const refund = await issueRefund(env(), S, n, { cents: 5900, note: "", by: "owner", emailBuyer: false, fetchImpl: btc });
  assert.ok(refund.ok, JSON.stringify(refund));
  assert.equal(owedCents(await order(o.id), 5900), 0);
  assert.equal((await issueRefund(env(), S, n, { cents: 6500, note: "", by: "owner", emailBuyer: false, fetchImpl: btc })).ok, false);
  assert.match((await changeBlocked(db as never, await order(o.id)))!, /refund is recorded/);
});

test("adding items: stock held, the order unchanged and unshippable until the difference is paid, then applied once", async () => {
  const o = await paid({ qty: 1 });
  const r = await change(o.id, { add: [{ slug: CHIP, quantity: 2 }] });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.dueCents, chipPrice * 2);
  assert.deepEqual(await linesOf(o.id), { [WHITE]: 1 });
  assert.equal(await stockOf(CHIP), 8);
  assert.equal(invoiceTotal(await order(o.id)), 6400);
  assert.equal(lastInvoice().amount, (chipPrice * 2 / 100).toFixed(2));

  // Nothing moves the order meanwhile, whichever path tries.
  await assert.rejects(db.prepare("UPDATE orders SET status = 'shipped' WHERE id = ?1").bind(o.id).run(), /order_change_pending/);
  await assert.rejects(db.prepare("INSERT INTO order_shipments (order_id, carrier, tracking_number, shipped_at) VALUES (?1, 'other', 'X1', 1)").bind(o.id).run(), /order_change_pending/);
  await assert.rejects(db.prepare("INSERT INTO order_refunds (order_id, amount_cents, currency, created_at) VALUES (?1, 1, 'EUR', 1)").bind(o.id).run(), /order_change_pending/);
  assert.equal(await closeOrder(env(), await order(o.id), "cancelled", true, "owner"), false);
  const refund = await issueRefund(env(), S, await order(o.id), { cents: 100, note: "", by: "owner", emailBuyer: false, fetchImpl: btc });
  assert.equal(refund.ok, false);
  assert.match((await changeBlocked(db as never, await order(o.id)))!, /already waiting/);

  const inv = await settle(o.id);
  await applyInvoice(env(), S, await order(o.id), inv); // a second delivery
  const n = await order(o.id);
  assert.deepEqual(await linesOf(o.id), { [WHITE]: 1, [CHIP]: 2 });
  assert.equal(await stockOf(CHIP), 8);
  assert.equal(invoiceTotal(n), 6400 + chipPrice * 2);
  assert.equal(orderValue(n), invoiceTotal(n));
  assert.equal(bitcoinDue(n), invoiceTotal(n));
  assert.equal(n.flag, "");
  assert.equal(await pendingChange(db as never, o.id), null);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM order_edits WHERE order_id = ?1 AND status = 'applied'").bind(o.id).first<{ n: number }>())!.n, 1);
});

test("a confirm sent twice changes the order once", async () => {
  const o = await paid();
  const q = await quoteChange(db as never, o, { quantities: [{ slug: WHITE, quantity: 1 }], add: [{ slug: CHIP, quantity: 3 }] });
  assert.ok(q.ok);
  const send = () => createChange(env(), S, o, {
    quantities: [{ slug: WHITE, quantity: 1 }], add: [{ slug: CHIP, quantity: 3 }], author: "owner", notify: false, fetchImpl: btc,
    expect: { dueCents: q.quote.dueCents, owedCents: q.quote.owedCents, valueCents: q.quote.valueCents, seen: q.quote.seen },
  });
  const both = await Promise.all([send(), send()]);
  assert.equal(both.filter((r) => r.ok).length, 1, JSON.stringify(both));
  assert.equal(await stockOf(CHIP), 7);
  assert.equal(await stockOf(WHITE), 8); // the removed unit stays with the order until the difference is paid
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM order_edits WHERE order_id = ?1").bind(o.id).first<{ n: number }>())!.n, 1);
});

test("an invoice that runs out drops the change; money arriving later is a payment issue, not a change", async () => {
  const o = await paid();
  assert.ok((await change(o.id, { add: [{ slug: CHIP, quantity: 1 }] })).ok);
  const inv = await settle(o.id, { status: "Expired" });
  assert.equal(await pendingChange(db as never, o.id), null);
  assert.equal(await stockOf(CHIP), 10);
  assert.deepEqual(await linesOf(o.id), { [WHITE]: 2 });
  await applyInvoice(env(), S, await order(o.id), { ...inv, status: "Settled", additionalStatus: "PaidLate" });
  const n = await order(o.id);
  assert.deepEqual(await linesOf(o.id), { [WHITE]: 2 });
  assert.deepEqual([n.status, n.flag, n.issue, n.issue_invoice, invoiceTotal(n)], ["paid", "needs_attention", "late", inv.id, 12300]);
});

test("an underpaid difference drops the change and raises the money", async () => {
  const o = await paid();
  assert.ok((await change(o.id, { add: [{ slug: CHIP, quantity: 1 }] })).ok);
  await settle(o.id, { status: "Expired", additionalStatus: "PaidPartial" });
  assert.equal(await stockOf(CHIP), 10);
  assert.equal((await order(o.id)).issue, "late");
});

test("the owner cancels a waiting change, but not once a payment is on its way", async () => {
  const o = await paid();
  assert.ok((await change(o.id, { add: [{ slug: CHIP, quantity: 1 }] })).ok);
  const c = await cancelChange(env(), S, o.id, "owner", btc);
  assert.ok(c.ok, JSON.stringify(c));
  assert.equal(lastInvoice().status, "Invalid");
  assert.equal(await stockOf(CHIP), 10);
  assert.equal((await cancelChange(env(), S, o.id, "owner", btc)).ok, false);

  assert.ok((await change(o.id, { add: [{ slug: CHIP, quantity: 1 }] })).ok);
  const second = lastInvoice();
  second.status = "Processing";
  assert.equal((await cancelChange(env(), S, o.id, "owner", btc)).ok, false);
  assert.ok(await pendingChange(db as never, o.id));
  // A missed webhook: the cron path reads it back.
  second.status = "Settled";
  await refreshChange(env(), S, o.id, 0, btc);
  assert.deepEqual(await linesOf(o.id), { [WHITE]: 2, [CHIP]: 1 });
});

test("no invoice, or another amount on it, changes nothing", async () => {
  const o = await paid();
  failInvoices = true;
  assert.equal((await change(o.id, { add: [{ slug: CHIP, quantity: 1 }] })).ok, false);
  assert.equal(await stockOf(CHIP), 10);
  assert.equal(await pendingChange(db as never, o.id), null);
  failInvoices = false;
  assert.ok((await change(o.id, { add: [{ slug: CHIP, quantity: 1 }] })).ok);
  await settle(o.id, { amount: "0.01" });
  assert.ok(await pendingChange(db as never, o.id));
  assert.deepEqual(await linesOf(o.id), { [WHITE]: 2 });
});

test("VAT added on top: removing takes off what was paid for the item", async () => {
  await db.prepare("INSERT OR REPLACE INTO tax_rates (country, rate_bps, updated_at) VALUES ('PT', 2300, 0)").run();
  const settings: Settings = { ...S, tax_mode: "exclusive" };
  const o = await paid({ settings });
  const before = invoiceTotal(o);
  const r = await change(o.id, { quantities: [{ slug: WHITE, quantity: 1 }] });
  assert.ok(r.ok, JSON.stringify(r));
  const n = await order(o.id);
  assert.equal(orderValue(n), 5900 + 500 + (n.vat_cents ?? 0));
  assert.equal(owedCents(n, 0), before - orderValue(n));
  await db.prepare("DELETE FROM tax_rates").run();
});

test("an order with a discount can't be changed: it doesn't say which line the discount came off", async () => {
  const o = await paid({ discount: 1000 });
  const r = await change(o.id, { quantities: [{ slug: WHITE, quantity: 1 }] });
  assert.equal(r.ok, false);
  assert.match(!r.ok ? r.error : "", /has a discount/);
  assert.deepEqual(await linesOf(o.id), { [WHITE]: 2 });
});

test("a balance-and-bitcoin order: refunds stay within the bitcoin part, the difference grows it", async () => {
  const o = await paid({ credit: 2000 });
  assert.deepEqual([invoiceTotal(o), o.tender_cents, bitcoinDue(o)], [12300, 2000, 10300]);
  assert.ok((await change(o.id, { add: [{ slug: CHIP, quantity: 1 }] })).ok);
  await settle(o.id);
  let n = await order(o.id);
  assert.deepEqual([invoiceTotal(n), n.tender_cents, bitcoinDue(n)], [12300 + chipPrice, 2000, 10300 + chipPrice]);
  assert.ok((await change(o.id, { quantities: [{ slug: WHITE, quantity: 0 }] })).ok);
  n = await order(o.id);
  assert.equal(owedCents(n, 0), 11800);
  const left = refundLeft(n, await listRefunds(db as never, o.id));
  assert.equal(left.bitcoin, 10300 + chipPrice);
  assert.equal(left.total, 12300 + chipPrice);
});

test("what it refuses", async () => {
  const o = await paid();
  const q = async (input: Partial<ChangeInput>) => {
    const r = await quoteChange(db as never, await order(o.id), { quantities: [], add: [], ...input });
    assert.equal(r.ok, false);
    return (r as { error: string }).error;
  };
  assert.match(await q({}), /Nothing changes/);
  assert.match(await q({ quantities: [{ slug: WHITE, quantity: 0 }] }), /at least one item/);
  assert.match(await q({ quantities: [{ slug: WHITE, quantity: -1 }] }), /whole numbers/);
  assert.match(await q({ quantities: [{ slug: WHITE, quantity: 1.5 }] }), /whole numbers/);
  assert.match(await q({ add: [{ slug: WHITE, quantity: 1 }] }), /already on the order/);
  assert.match(await q({ add: [{ slug: CHIP, quantity: 11 }] }), /Not enough stock/);
  await db.prepare("UPDATE orders SET status = 'shipped' WHERE id = ?1").bind(o.id).run();
  assert.match(await q({}), /not shipped/);
  await db.prepare("UPDATE orders SET status = 'paid' WHERE id = ?1").bind(o.id).run();
  await db.prepare("UPDATE cms_order_meta SET invoice_total_cents = NULL WHERE order_id = ?1").bind(o.id).run();
  assert.match(await q({}), /without an invoice/);
  await db.prepare("UPDATE cms_order_meta SET invoice_total_cents = 12300 WHERE order_id = ?1").bind(o.id).run();
  await db.prepare("INSERT INTO order_returns (order_id, lines, reason, note, restocked, refund_cents, author, created_at) VALUES (?1, '[]', 'other', '', 0, 0, 'x', 1)").bind(o.id).run();
  assert.match(await q({}), /return is recorded/);
});

test("changing a paid order is the owner's, whatever areas staff have", () => {
  const staff = { role: "staff", permissions: "orders" } as never;
  assert.equal(allowed(staff, "/orders/BP-1/change", "GET"), false);
  assert.equal(allowed(staff, "/orders/BP-1/change", "POST"), false);
  assert.equal(allowed(staff, "/orders/BP-1/change/cancel", "POST"), false);
  assert.equal(allowed({ role: "owner", permissions: "" } as never, "/orders/BP-1/change", "POST"), true);
});

test("a dearer change whose invoice has no usable payment page is dropped, not left waiting", async () => {
  const o = await paid();
  const away: typeof fetch = async (input, init) => {
    const res = await btc(input, init);
    if (init?.method !== "POST" || !String(input).endsWith("/invoices")) return res;
    return Response.json({ ...((await res.json()) as Invoice), checkoutLink: "https://elsewhere.example.com/i/1" });
  };
  const input: ChangeInput = { quantities: [{ slug: WHITE, quantity: 3 }], add: [] };
  const q = await quoteChange(db as never, o, input);
  assert.ok(q.ok);
  const r = await createChange(env(), S, o, { ...input, author: "owner", notify: true, fetchImpl: away, expect: { dueCents: q.quote.dueCents, owedCents: q.quote.owedCents, valueCents: q.quote.valueCents, seen: q.quote.seen } });
  assert.equal(r.ok, false);
  assert.match(!r.ok ? r.error : "", /payment page/);
  assert.equal(await pendingChange(db as never, o.id), null);
  assert.equal(await stockOf(WHITE), 8);
});

test("an expired invoice drops the change even when its amount no longer matches", async () => {
  const o = await paid();
  assert.ok((await change(o.id, { quantities: [{ slug: WHITE, quantity: 3 }] })).ok);
  await settle(o.id, { status: "Expired", amount: "0.01" });
  assert.equal(await pendingChange(db as never, o.id), null);
  assert.equal(await stockOf(WHITE), 8);
});

test("a payment arriving when the paid total moved since the change was made is flagged, not applied", async () => {
  const o = await paid();
  assert.ok((await change(o.id, { quantities: [{ slug: WHITE, quantity: 3 }] })).ok);
  await db.prepare("UPDATE cms_order_meta SET invoice_total_cents = invoice_total_cents - 100 WHERE order_id = ?1").bind(o.id).run();
  await settle(o.id);
  assert.deepEqual(await linesOf(o.id), { [WHITE]: 2 });
  assert.equal(await pendingChange(db as never, o.id), null);
  assert.equal(await stockOf(WHITE), 8);
  assert.equal((await order(o.id)).issue, "late");
});

test("an overpayment reported after the change applied is raised", async () => {
  const o = await paid();
  assert.ok((await change(o.id, { quantities: [{ slug: WHITE, quantity: 3 }] })).ok);
  await settle(o.id);
  assert.equal((await order(o.id)).issue ?? "", "");
  await settle(o.id, { additionalStatus: "PaidOver" });
  assert.equal((await order(o.id)).issue, "overpaid");
});

test("a change made on another payment connection is still stamped, so it can't crowd out the others", async () => {
  const o = await paid();
  assert.ok((await change(o.id, { quantities: [{ slug: WHITE, quantity: 3 }] })).ok);
  await db.prepare("UPDATE order_edits SET connection = 'other', invoice_checked_at = NULL WHERE order_id = ?1").bind(o.id).run();
  await refreshChange(env(), S, o.id, 0, btc);
  const row = await db.prepare("SELECT invoice_checked_at FROM order_edits WHERE order_id = ?1").bind(o.id).first<{ invoice_checked_at: number | null }>();
  assert.ok(row?.invoice_checked_at);
});

test("a settled payment for another amount never applies, and the owner can still drop the change", async () => {
  const o = await paid();
  assert.ok((await change(o.id, { quantities: [{ slug: WHITE, quantity: 3 }] })).ok);
  await settle(o.id, { amount: "0.01" });
  assert.ok(await pendingChange(db as never, o.id));
  const r = await cancelChange(env(), S, o.id, "owner", btc);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(await pendingChange(db as never, o.id), null);
  assert.equal(await stockOf(WHITE), 8);
  assert.equal((await order(o.id)).issue, "late");
});

test("the first invoice, delivered again after a dearer change applied, raises nothing", async () => {
  const o = await paid();
  const first = invoices.get(o.btcpay_invoice_id!)!;
  assert.ok((await change(o.id, { quantities: [{ slug: WHITE, quantity: 3 }] })).ok);
  await settle(o.id);
  for (const additionalStatus of ["None", "PaidOver"] as const) await applyInvoice(env(), S, await order(o.id), { ...first, status: "Settled", additionalStatus });
  const n = await order(o.id);
  assert.deepEqual([n.status, n.issue ?? "", n.flag], ["paid", "", ""]);
});
