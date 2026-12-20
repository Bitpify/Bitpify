// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

// Exchanges in returns: the arithmetic (core/exchange.ts) and, against a real D1, that stock is held, nothing is
// returned or spent twice, and a dearer replacement only counts once paid (lib/exchanges.ts).

import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { b64url } from "../src/core/seal.ts";
import { seedCatalog } from "../src/core/catalog.ts";
import { priceExchange } from "../src/core/exchange.ts";
import { createOrderId, editReservedOrder, ensureStockRows, recordReturn, reserveOrder, StockError } from "../src/core/stock.ts";
import type { Invoice } from "../src/lib/btcpay.ts";
import { createExchange, exchangeLinks, quoteExchange, receiveExchange, type ExchangeRequest } from "../src/lib/exchanges.ts";
import { closeOrder, getOrder, refreshFromBtcpay } from "../src/lib/orders.ts";
import { initPii, orderSealKeys } from "../src/lib/pii.ts";
import { exchangedCents, issueRefund } from "../src/lib/refunds.ts";
import { DEFAULT_SETTINGS } from "../src/lib/settings.ts";
import type { Env, OrderView } from "../src/types.ts";
import { applyMigrations } from "./sql.ts";

const A = "silver-bar-1oz"; // 1000 in this test
const B = "cheap-item"; // 400
const C = "dear-item"; // 1500
const SEAL_PAIR = (await webcrypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as { publicKey: webcrypto.CryptoKey; privateKey: webcrypto.CryptoKey };
const SEAL_JWK = await webcrypto.subtle.exportKey("jwk", SEAL_PAIR.privateKey);
const SEAL = {
  PII_SEAL_PUBLIC_KEY: b64url(new Uint8Array(await webcrypto.subtle.exportKey("raw", SEAL_PAIR.publicKey))),
  PII_SEAL_PRIVATE_KEY: JSON.stringify({ kty: "OKP", crv: "X25519", x: SEAL_JWK.x, d: SEAL_JWK.d }),
  PII_INDEX_KEY: "test-index-key-0123456789abcdefghijklmnop",
};

// ── Arithmetic ───────────────────────────────────────────────────────────

const OFF = { mode: "off" as const, rateBps: 0 };
const base = {
  bought: [{ slug: "a", quantity: 2, lineCents: 2000 }, { slug: "b", quantity: 1, lineCents: 500 }],
  orderDiscountCents: 0, returned: [{ slug: "a", quantity: 1 }], soldTax: OFF, tax: OFF, replacementCents: [1000], refundableCents: 2500,
};

test("price: equal ships free, cheaper leaves the difference, dearer is charged it", () => {
  assert.deepEqual(pick(priceExchange(base)), { dueCents: 0, creditCents: 1000, refundCents: 0 });
  assert.deepEqual(pick(priceExchange({ ...base, replacementCents: [400] })), { dueCents: 0, creditCents: 400, refundCents: 600 });
  assert.deepEqual(pick(priceExchange({ ...base, replacementCents: [1500] })), { dueCents: 500, creditCents: 1000, refundCents: 0 });
});

test("price: the value is what was paid, and never more than is left of the payment", () => {
  // 10% off the order: the returned piece was paid 900.
  assert.deepEqual(pick(priceExchange({ ...base, orderDiscountCents: 250, refundableCents: 2250 })), { dueCents: 100, creditCents: 900, refundCents: 0 });
  // Already refunded all but 300: only 300 is left to use, and nothing to refund.
  assert.deepEqual(pick(priceExchange({ ...base, refundableCents: 300 })), { dueCents: 700, creditCents: 300, refundCents: 0 });
  assert.deepEqual(pick(priceExchange({ ...base, refundableCents: 0, replacementCents: [400] })), { dueCents: 400, creditCents: 0, refundCents: 0 });
  // Waived: nothing to pay, and only what was paid is used up.
  assert.deepEqual(pick(priceExchange({ ...base, orderDiscountCents: 250, refundableCents: 2250, waive: true })), { dueCents: 0, creditCents: 900, refundCents: 0 });
});

test("price: VAT added on top stays equal for an equal swap and applies to the difference", () => {
  const vat = { mode: "exclusive" as const, rateBps: 2000 };
  const t = { ...base, soldTax: vat, tax: vat, refundableCents: 3000 };
  assert.deepEqual(pick(priceExchange(t)), { dueCents: 0, creditCents: 1200, refundCents: 0 });
  assert.deepEqual(pick(priceExchange({ ...t, replacementCents: [1500] })), { dueCents: 600, creditCents: 1200, refundCents: 0 });
  assert.deepEqual(pick(priceExchange({ ...t, replacementCents: [400] })), { dueCents: 0, creditCents: 480, refundCents: 720 });
});

const pick = (m: { dueCents: number; creditCents: number; refundCents: number }) => ({ dueCents: m.dueCents, creditCents: m.creditCents, refundCents: m.refundCents });

// ── Against the database ─────────────────────────────────────────────────

let mf: Miniflare;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;
const realFetch = globalThis.fetch;
let sent: { subject: string; text: string }[] = [];
const invoices = new Map<string, Invoice>();
let posts = 0;
const appFetch = (async (input: unknown, init?: RequestInit) => {
  const url = new URL(String(input));
  const method = init?.method ?? "GET";
  if (url.hostname === "api.resend.com") { sent.push(JSON.parse(String(init?.body))); return Response.json({ id: "mail" }); }
  if (method === "POST" && url.pathname.endsWith("/invoices")) {
    const body = JSON.parse(String(init?.body));
    const id = `INV${++posts}`;
    const inv = { id, storeId: "teststore", status: "New", additionalStatus: "None", amount: body.amount, currency: body.currency, checkoutLink: `http://127.0.0.1:9911/i/${id}`, metadata: body.metadata } as Invoice;
    invoices.set(id, inv);
    return Response.json(inv);
  }
  const one = url.pathname.match(/\/invoices\/([^/]+)$/);
  if (one) return invoices.has(one[1]!) ? Response.json(invoices.get(one[1]!)) : new Response("missing", { status: 404 });
  if (url.pathname.endsWith("/invoices")) return Response.json([...invoices.values()]);
  if (url.pathname.includes("pull-payments") || url.pathname.endsWith("/refund")) return Response.json({ id: "PP1", viewLink: "http://127.0.0.1:9911/pull-payments/PP1" });
  return new Response("no", { status: 404 });
}) as typeof fetch;

const env = () => ({
  DB: db, PUBLIC_URL: "https://shop.example.com", BTCPAY_URL: "http://127.0.0.1:9911", BTCPAY_STORE_ID: "teststore",
  BTCPAY_API_KEY: "k".repeat(40), BTCPAY_PAYMENT_METHODS: "BTC-CHAIN", BTCPAY_WEBHOOK_SECRET: "whsec_test",
  ORDER_LINK_SECRET: "test_order_link_secret_0123456789abcdef", MAIL_FROM: "Shop <shop@example.com>", RESEND_API_KEY: "re_test", ...SEAL,
}) as unknown as Env;
const s = { ...DEFAULT_SETTINGS };

before(async () => {
  mf = newMiniflare({ modules: true, script: `export default { async fetch() { return new Response("ok"); } }`, d1Databases: { DB: "exchange" }, d1Persist: false });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  await seedCatalog(db);
  for (const [slug, cents] of [[B, 400], [C, 1500]] as const) {
    await db.prepare("INSERT INTO products (slug, name, price_cents, status, created_at, updated_at) VALUES (?1, ?1, ?2, 'active', 0, 0)").bind(slug, cents).run();
  }
  await db.prepare("UPDATE products SET price_cents = 1000, status = 'active' WHERE slug = ?1").bind(A).run();
  await ensureStockRows(db);
  assert.ok(await initPii(env()));
  globalThis.fetch = appFetch;
});
after(async () => { globalThis.fetch = realFetch; await mf.dispose(); });
beforeEach(async () => { sent = []; await db.prepare("UPDATE stock SET qty = 20").run(); });

const qty = async (slug: string) => (await db.prepare("SELECT qty FROM stock WHERE slug = ?1").bind(slug).first<{ qty: number }>())!.qty;
const count = async (sql: string, ...v: unknown[]) => (await db.prepare(sql).bind(...v).first<{ n: number }>())!.n;

/** A shipped order of two A (2000), paid through an invoice. */
async function shipped(): Promise<OrderView> {
  const id = createOrderId();
  await reserveOrder(db, {
    id, lines: [{ slug: A, quantity: 2 }], buyerName: "Ada Lovelace", buyerEmail: "ada@example.com", buyerCountry: "Portugal",
    buyerAddress: "1 Rua Augusta", buyerCity: "Lisbon", buyerPostalCode: "1100", seal: orderSealKeys(),
  });
  await db.batch([
    db.prepare("UPDATE orders SET status = 'shipped' WHERE id = ?1").bind(id),
    db.prepare("INSERT INTO cms_order_meta (order_id, source, shipping_cents, invoice_total_cents, btcpay_invoice_id, updated_at) VALUES (?1, 'web', 0, 2000, 'ORIG-' || ?1, 0)").bind(id),
  ]);
  return (await getOrder(db, id))!;
}
async function exchange(o: OrderView, req: ExchangeRequest) {
  const q = await quoteExchange(db, s, o, req);
  assert.ok(q.ok, q.ok ? "" : q.error);
  return createExchange(env(), s, o, { ...req, reason: "other", note: "", author: "Staff", owner: true, expect: q.quote, fetchImpl: appFetch });
}
const oneFor = (slug: string, quantity = 1): ExchangeRequest => ({ returned: [{ slug: A, quantity: 1 }], replacement: [{ slug, quantity }] });
const refund = (o: OrderView, cents: number) => issueRefund(env(), s, o, { cents, note: "", by: "Staff", emailBuyer: false, fetchImpl: appFetch });

test("equal value: stock is held, the replacement is paid and free, and that money can't be refunded too", async () => {
  const o = await shipped();
  const before = await qty(A);
  const r = await exchange(o, oneFor(A));
  assert.ok(r.ok, r.ok ? "" : r.error);
  const n = (await getOrder(db, r.orderId))!;
  assert.equal(n.status, "paid");
  assert.equal(n.total_cents, 0);
  assert.equal(n.shipping_cents, 0);
  assert.equal(n.buyer_email, "ada@example.com");
  assert.equal(n.btcpay_invoice_id ?? null, null);
  assert.equal(await qty(A), before - 1);
  assert.deepEqual(await exchangeLinks(db, o.id), { replaces: null, replacedBy: [r.orderId] });
  assert.ok(sent.some((m) => m.subject.includes(o.id)));
  assert.equal(await exchangedCents(db, o.id), 1000);
  assert.equal((await refund(o, 1001)).ok, false, "only the other piece is left");
  assert.equal((await refund(o, 1000)).ok, true);
  // A replacement can't be exchanged or edited.
  await db.prepare("UPDATE orders SET status = 'shipped' WHERE id = ?1").bind(r.orderId).run();
  const again = await quoteExchange(db, s, (await getOrder(db, r.orderId))!, oneFor(A));
  assert.equal(again.ok, false);
});

test("cheaper: ships free and leaves exactly the difference to refund", async () => {
  const o = await shipped();
  const r = await exchange(o, oneFor(B));
  assert.ok(r.ok, r.ok ? "" : r.error);
  assert.equal(r.quote.refundCents, 600);
  assert.equal((await getOrder(db, r.orderId))!.status, "paid");
  assert.equal((await refund(o, 1601)).ok, false);
  assert.equal((await refund(o, 1600)).ok, true);
});

test("dearer: invoiced for the difference; it ships only once paid, and expiring unpaid undoes the exchange", async () => {
  const o = await shipped();
  const before = await qty(C);
  const r = await exchange(o, oneFor(C));
  assert.ok(r.ok, r.ok ? "" : r.error);
  assert.equal(r.invoiced, true);
  let n = (await getOrder(db, r.orderId))!;
  assert.equal(n.status, "awaiting_payment");
  assert.equal(invoices.get(n.btcpay_invoice_id!)!.amount, "5.00");
  assert.equal(await qty(C), before - 1);
  await assert.rejects(editReservedOrder(db, r.orderId, [{ slug: C, quantity: 1 }]), StockError);
  invoices.get(n.btcpay_invoice_id!)!.status = "Settled";
  n = await refreshFromBtcpay(env(), s, n, 0);
  assert.equal(n.status, "paid");

  const o2 = await shipped();
  const r2 = await exchange(o2, oneFor(C));
  assert.ok(r2.ok);
  const held = await qty(C);
  await closeOrder(env(), (await getOrder(db, r2.orderId))!, "expired", false, "test");
  assert.equal(await qty(C), held + 1);
  assert.equal(await exchangedCents(db, o2.id), 0);
  assert.deepEqual((await exchangeLinks(db, o2.id)).replacedBy, []);
  assert.equal(await receiveExchange(db, o2.id, (await db.prepare("SELECT id FROM order_returns WHERE order_id = ?1").bind(o2.id).first<{ id: number }>())!.id, true), false);
  // The pieces are free again: both can be exchanged now.
  const r3 = await exchange(o2, { returned: [{ slug: A, quantity: 2 }], replacement: [{ slug: A, quantity: 2 }] });
  assert.ok(r3.ok, r3.ok ? "" : r3.error);
});

test("no piece is used twice, stock never oversells, and a changed preview creates nothing", async () => {
  const o = await shipped();
  const q = await quoteExchange(db, s, o, oneFor(A));
  assert.ok(q.ok);
  const input = { ...oneFor(A), reason: "other" as const, note: "", author: "Staff", owner: true, expect: q.quote };
  // A double submit: one exchange.
  const both = await Promise.all([createExchange(env(), s, o, input), createExchange(env(), s, o, input)]);
  assert.equal(both.filter((r) => r.ok).length, 1);
  assert.equal(await count("SELECT COUNT(*) AS n FROM order_returns WHERE order_id = ?1", o.id), 1);
  // One piece is left: a plain return and an exchange at once can't both take it.
  const q2 = await quoteExchange(db, s, o, oneFor(A));
  assert.ok(q2.ok);
  const race = await Promise.allSettled([
    createExchange(env(), s, o, { ...input, expect: q2.quote }),
    recordReturn(db, o.id, { lines: [{ slug: A, quantity: 1 }], reason: "other", note: "", restock: false, refundCents: 0, author: "Staff" }),
  ]);
  const won = race.filter((r) => r.status === "fulfilled" && (r.value as { ok?: boolean }).ok !== false).length;
  assert.equal(won, 1);
  assert.equal((await quoteExchange(db, s, o, oneFor(A))).ok, false);

  // Out of stock: nothing is written at all.
  const o2 = await shipped();
  await db.prepare("UPDATE stock SET qty = 0 WHERE slug = ?1").bind(B).run();
  const orders = await count("SELECT COUNT(*) AS n FROM orders");
  const r = await exchange(o2, oneFor(B));
  assert.equal(r.ok, false);
  assert.match(!r.ok ? r.error : "", /Not enough stock/);
  assert.equal(await count("SELECT COUNT(*) AS n FROM orders"), orders);
  assert.equal(await count("SELECT COUNT(*) AS n FROM order_returns WHERE order_id = ?1", o2.id), 0);

  // A refund between the preview and the confirm: the figures no longer hold.
  const q3 = await quoteExchange(db, s, o2, oneFor(A));
  assert.ok(q3.ok);
  assert.equal((await refund(o2, 1500)).ok, true);
  const stale = await createExchange(env(), s, o2, { ...input, expect: q3.quote });
  assert.equal(stale.ok, false);
});

test("staff can't confirm an exchange with nothing to pay; a dearer one they can", async () => {
  for (const slug of [A, B]) {
    const o = await shipped();
    const before = await qty(slug);
    const q = await quoteExchange(db, s, o, oneFor(slug));
    assert.ok(q.ok);
    const r = await createExchange(env(), s, o, { ...oneFor(slug), reason: "other", note: "", author: "Staff", expect: q.quote });
    assert.equal(r.ok, false);
    assert.match(!r.ok ? r.error : "", /Only the owner/);
    assert.equal(await qty(slug), before);
    assert.equal(await count("SELECT COUNT(*) AS n FROM order_returns WHERE order_id = ?1", o.id), 0);
  }
  const o = await shipped();
  const q = await quoteExchange(db, s, o, oneFor(C));
  assert.ok(q.ok);
  assert.ok((await createExchange(env(), s, o, { ...oneFor(C), reason: "other", note: "", author: "Staff", expect: q.quote, fetchImpl: appFetch })).ok);
});

test("returned items are restocked once, on receipt", async () => {
  const o = await shipped();
  const r = await exchange(o, oneFor(B));
  assert.ok(r.ok);
  const row = (await db.prepare("SELECT id FROM order_returns WHERE order_id = ?1").bind(o.id).first<{ id: number }>())!;
  const before = await qty(A);
  const got = await Promise.all([receiveExchange(db, o.id, row.id, true), receiveExchange(db, o.id, row.id, true)]);
  assert.equal(got.filter(Boolean).length, 1);
  assert.equal(await qty(A), before + 1);
});

test("a price rule's saving stays on its own line when an item comes back", async () => {
  const id = createOrderId();
  await reserveOrder(db, {
    id, lines: [{ slug: A, quantity: 2 }, { slug: B, quantity: 1 }], buyerName: "Ada Lovelace", buyerEmail: "ada@example.com", buyerCountry: "Portugal",
    buyerAddress: "1 Rua Augusta", buyerCity: "Lisbon", buyerPostalCode: "1100", seal: orderSealKeys(),
    extraDiscounts: [{ title: "Bulk", amountCents: 400 }], lineBreaks: { [A]: 400 },
  });
  await db.batch([
    db.prepare("UPDATE orders SET status = 'shipped' WHERE id = ?1").bind(id),
    db.prepare("INSERT INTO cms_order_meta (order_id, source, shipping_cents, invoice_total_cents, btcpay_invoice_id, updated_at) VALUES (?1, 'web', 0, 2000, 'ORIG-' || ?1, 0)").bind(id),
  ]);
  const q = await quoteExchange(db, s, (await getOrder(db, id))!, oneFor(B));
  assert.ok(q.ok, q.ok ? "" : q.error);
  // Each A was paid 800 (1000 less 200); shared over all lines it would read 833.
  assert.equal(q.quote.returnedCents, 800);
});
