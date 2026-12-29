// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

// Point of sale (src/lib/pos.ts, src/lib/posPaid.ts, src/core/pos.ts): real migrations and a fake payment app.

import { mergeLines } from "../src/core/addons.ts";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { after, afterEach, before, beforeEach, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { b64url } from "../src/core/seal.ts";
import { seedCatalog } from "../src/core/catalog.ts";
import { FILE_PAYMENT, paymentPolicy } from "../src/core/paymentPolicy.ts";
import { counterBlock, hasPayment, parseSale, payTarget, saleState, type Sale } from "../src/core/pos.ts";
import { createOrderId, editReservedOrder, ensureStockRows, reserveOrder, StockError } from "../src/core/stock.ts";
import { retryAutoInvoices, releaseInvoicesPastGrace } from "../src/lib/autoInvoice.ts";
import { sealBacklog } from "../src/lib/backlog.ts";
import type { Invoice } from "../src/lib/btcpay.ts";
import { handleBtcpayWebhook } from "../src/lib/btcpayWebhook.ts";
import { hmacSha256Hex } from "../src/lib/crypto.ts";
import { acceptUnderpayment } from "../src/lib/issues.ts";
import { sendOrderEmails } from "../src/lib/orderEmails.ts";
import { fulfillmentBadge, getOrder, refreshFromBtcpay } from "../src/lib/orders.ts";
import { visibleNav } from "../src/lib/adminNav.ts";
import { allowed, PERMISSIONS, required } from "../src/lib/permissions.ts";
import { initPii } from "../src/lib/pii.ts";
import { cancelSale, chargeSale, listSales, loadSale, payView, quoteSale, retrySale, saleView, type Charged } from "../src/lib/pos.ts";
import { runPos } from "../src/lib/posPaid.ts";
import { lookupExchange, returnOfSale } from "../src/lib/posExchange.ts";
import { listReturnRows, receiveExchange } from "../src/lib/exchanges.ts";
import { addLocation } from "../src/lib/locations.ts";
import { vatRows } from "../src/lib/taxView.ts";
import { PEOPLE } from "../src/lib/people.ts";
import { reopenBlocked } from "../src/lib/reopen.ts";
import { runRetention } from "../src/lib/retention.ts";
import { sendReviewRequests } from "../src/lib/reviews.ts";
import { DEFAULT_SETTINGS } from "../src/lib/settings.ts";
import type { Env, OrderView } from "../src/types.ts";
import { readStockAt } from "../src/core/bundles.ts";
import { applyMigrations } from "./sql.ts";

const BAR = "silver-bar-1oz"; // 59.00
const ROUND = "silver-round"; // 39.00
const HOUR = 3600_000;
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
let sent: { to: string[]; subject: string; text: string }[] = [];

/** The payment app. `payments` is what arrived on an invoice; voiding never tells whether money came. */
class FakeApp {
  invoices = new Map<string, Invoice & { payments: { id: string; status: string; value: string }[] }>();
  created = 0;
  down = false;
  /** Runs once, just before an invoice is voided: the customer pays at that very moment. */
  onVoid: (() => void) | null = null;
  fetch: typeof fetch = async (input, init) => {
    if (this.down) throw new TypeError("connection refused");
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (method === "POST" && url.pathname.endsWith("/invoices")) {
      await new Promise((r) => setTimeout(r, 15));
      const id = `INV${++this.created}`;
      this.invoices.set(id, { id, storeId: "teststore", status: "New", additionalStatus: "None", amount: body.amount, currency: body.currency, checkoutLink: `http://127.0.0.1:9911/i/${id}`, metadata: body.metadata, payments: [] });
      return Response.json(this.invoices.get(id));
    }
    const m = url.pathname.match(/\/invoices\/([^/]+)(\/[a-z-]+)?$/);
    if (m) {
      const inv = this.invoices.get(m[1]!);
      if (!inv) return new Response("missing", { status: 404 });
      if (m[2] === "/payment-methods") {
        const paid = inv.payments.reduce((n, p) => n + Number(p.value), 0);
        return Response.json([
          { paymentMethodId: "BTC-LN", destination: "lnbc1exampleexample", paymentLink: "lightning:lnbc1exampleexample", due: "0.001", payments: [] },
          { paymentMethodId: "BTC-CHAIN", destination: "bcrt1qexampleexampleexample", paymentLink: `bitcoin:bcrt1qexampleexampleexample?amount=${(0.001 - paid).toFixed(8)}`, due: (0.001 - paid).toFixed(8), payments: inv.payments },
        ]);
      }
      if (m[2] === "/status") {
        const f = this.onVoid; this.onVoid = null; f?.();
        if (inv.status === "Settled" || inv.status === "Processing") return new Response("paid", { status: 409 });
        inv.status = "Invalid"; inv.additionalStatus = "Marked";
      }
      return Response.json(inv);
    }
    if (url.pathname.endsWith("/invoices")) return Response.json([...this.invoices.values()].filter((i) => i.metadata?.orderId === url.searchParams.get("orderId")));
    return new Response("no", { status: 404 });
  };
  set(id: string, status: Invoice["status"], additionalStatus: Invoice["additionalStatus"] = "None") { Object.assign(this.invoices.get(id)!, { status, additionalStatus }); }
  pay(id: string, value = "0.00100000") { this.invoices.get(id)!.payments.push({ id: `${"ab".repeat(32)}-0`, status: "Settled", value }); }
}
let app: FakeApp;

const env = (over: Partial<Env> = {}): Env => ({
  DB: db, PUBLIC_URL: "https://shop.example.com", BTCPAY_URL: "http://127.0.0.1:9911", BTCPAY_STORE_ID: "teststore",
  BTCPAY_API_KEY: "testkey", BTCPAY_WEBHOOK_SECRET: "whsec_test", ORDER_LINK_SECRET: "test_order_link_secret_0123456789abcdef",
  MAIL_FROM: "Shop <shop@example.com>", RESEND_API_KEY: "re_test", ...SEAL, ...over,
}) as Env;
const S = { ...DEFAULT_SETTINGS, pos_enabled: 1, pos_country: "DE", tax_mode: "off" };
const ANN = { id: "a1", name: "Ann" };
const BEN = { id: "a2", name: "Ben" };

let seq = 0;
const newKey = () => (++seq).toString(16).padStart(32, "0");
type Over = Partial<Omit<Sale, "lines" | "sent">> & { lines?: { slug: string; quantity: number }[]; sent?: Sale["sent"] };
const sale = ({ lines = [{ slug: BAR, quantity: 1 }], sent, ...over }: Over = {}): Sale => {
  const rows = sent ?? lines.map((l) => ({ ...l, picks: {} }));
  const merged = mergeLines(rows, () => true);
  if ("clash" in merged) throw new Error("clash");
  return { lines: merged, sent: rows, codes: [], tip: null, note: null, email: null, locationId: null, key: newKey(), expectCents: 5900, ...over };
};
const charge = async (over: Over = {}, s = S, by = ANN): Promise<OrderView> => {
  const r = await chargeSale(env(), s, sale(over), by);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal((r as Charged).problem, null);
  return (r as Charged).order;
};
const qty = async (slug = BAR) => Number((await db.prepare("SELECT qty FROM stock WHERE slug = ?1").bind(slug).first<{ qty: number }>())!.qty);
const count = async (sql: string) => Number((await db.prepare(sql).first<{ n: number }>())!.n);
const orders = () => count("SELECT COUNT(*) AS n FROM orders");
const row = (id: string) => db.prepare("SELECT * FROM orders WHERE id = ?1").bind(id).first<any>();
const fresh = async (id: string) => (await getOrder(db, id))!;
const sync = async (id: string, s = S) => refreshFromBtcpay(env(), s, await fresh(id), 0);
const buyerMail = () => sent.filter((m) => !/^owner@/.test(m.to[0]!));
const hook = async (invoiceId: string, type = "InvoiceReceivedPayment") => {
  const bytes = new TextEncoder().encode(JSON.stringify({ deliveryId: `d${++seq}`, type, storeId: "teststore", invoiceId }));
  const raw = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  return handleBtcpayWebhook({ env: env(), settings: S, raw, signature: `sha256=${await hmacSha256Hex("whsec_test", raw)}` });
};

before(async () => {
  mf = newMiniflare({ modules: true, script: `export default { async fetch() { return new Response("ok"); } }`, d1Databases: { DB: "pos" }, d1Persist: false });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  await seedCatalog(db, true);
  await ensureStockRows(db);
  await initPii({ ...SEAL, PII_SEAL_PRIVATE_KEY: PRIVATE } as Env);
});
beforeEach(async () => {
  app = new FakeApp();
  sent = [];
  paymentPolicy.autoInvoice = true;
  for (const t of ["order_returns", "order_refunds", "pos_sales", "discount_redemptions", "discounts", "tax_rates", "review_requests", "cms_order_events", "order_invoices", "cms_webhook_deliveries", "order_lines", "cms_order_meta", "orders"]) {
    await db.prepare(`DELETE FROM ${t}`).run();
  }
  await db.prepare("UPDATE stock SET qty = 5, backorder_date = NULL").run();
  await db.prepare("UPDATE products SET kind = 'physical', gift_card = 0, preorder_note = '', pwyw = 0, status = 'active', price_cents = CASE slug WHEN ?1 THEN 5900 WHEN ?2 THEN 3900 ELSE price_cents END").bind(BAR, ROUND).run();
  globalThis.fetch = (async (input: any, init?: any) => {
    if (String(input).startsWith("https://api.resend.com/")) { sent.push(JSON.parse(String(init.body))); return new Response("{}", { status: 200 }); }
    if (String(input).startsWith("http://127.0.0.1:9911/")) return app.fetch(input, init);
    return realFetch(input, init);
  }) as typeof fetch;
});
afterEach(() => { globalThis.fetch = realFetch; paymentPolicy.autoInvoice = FILE_PAYMENT.autoInvoice; });
after(async () => { await mf.dispose(); });

// ── What the till may send ───────────────────────────────────────────────
test("the till can send no price, no unknown field and no malformed amount", () => {
  const ok = { lines: [{ slug: BAR, qty: 1 }], key: "0".repeat(32), expect: 5900 };
  assert.equal(parseSale(ok, true).ok, true);
  for (const bad of [
    { ...ok, lines: [{ slug: BAR, qty: 1, price: 1 }] }, { ...ok, lines: [{ slug: BAR, qty: 1, amount: 1 }] }, { ...ok, discount: 500 }, { ...ok, total: 1 },
    { ...ok, lines: [{ slug: BAR, qty: 0 }] }, { ...ok, lines: [{ slug: BAR, qty: -1 }] }, { ...ok, lines: [{ slug: BAR, qty: 1.5 }] }, { ...ok, lines: [] },
    { ...ok, lines: [{ slug: BAR, qty: 1 }, { slug: BAR, qty: 1 }] }, { ...ok, key: "short" }, { ...ok, key: undefined }, { ...ok, expect: "5900" },
    { ...ok, tip: { cents: 1.5 } }, { ...ok, email: "not an email" }, { ...ok, codes: ["a b!"] }, null, [],
  ]) assert.equal(parseSale(bad, true).ok, false, JSON.stringify(bad));
});

test("what can't be handed over is not sold at the counter, with the reason", async () => {
  const p = { status: "active", kind: "physical", giftCard: false, preorderNote: "", pwyw: null, unpriced: false, bundle: null } as any;
  assert.equal(counterBlock(p), null);
  for (const x of [{ status: "draft" }, { giftCard: true, kind: "digital" }, { kind: "digital" }, { preorderNote: "Ships in March" }, { pwyw: {} }, { unpriced: true }, { bundle: { sellable: false } }]) assert.ok(counterBlock({ ...p, ...x }), JSON.stringify(x));
  await db.prepare("UPDATE products SET kind = 'digital' WHERE slug = ?1").bind(BAR).run();
  const r = await chargeSale(env(), S, sale(), ANN);
  assert.ok(!r.ok && r.code === "not_sellable" && /downloads/.test(r.error));
  assert.equal(await orders(), 0);
});

// ── Charging ─────────────────────────────────────────────────────────────
test("a walk-in sale: an ordinary order, invoiced at once even when the shop approves by hand, with no buyer made up", async () => {
  paymentPolicy.autoInvoice = false;
  const o = await charge({ note: "blue box" });
  assert.equal(o.status, "awaiting_payment");
  assert.equal(o.channel, "pos");
  assert.equal(o.invoice_total_cents, 5900);
  assert.equal(await qty(), 4);
  const r = await row(o.id);
  assert.equal(r.buyer_name, "[sealed]");
  assert.equal(r.buyer_email, "[sealed]");
  assert.equal(r.buyer_email_idx, null, "walk-in customers share no index");
  assert.equal(r.buyer_note, null, "the note is only stored sealed");
  assert.deepEqual([o.buyer_name, o.buyer_email, o.buyer_note, o.buyer_country], ["", "", "blue box", "Germany"]);
  assert.equal(buyerMail().length, 0);
  assert.equal(app.created, 1);
});

test("two taps on Charge make one order and one invoice, together or one after the other", async () => {
  const one = sale();
  const twice = await Promise.all([chargeSale(env(), S, one, ANN), chargeSale(env(), S, one, ANN), chargeSale(env(), S, one, ANN)]);
  const ids = new Set(twice.map((r) => { assert.ok(r.ok, JSON.stringify(r)); return (r as Charged).order.id; }));
  assert.equal(ids.size, 1);
  const again = await chargeSale(env(), S, one, ANN);
  assert.ok(again.ok && ids.has(again.order.id));
  assert.equal(await orders(), 1);
  assert.equal(app.created, 1);
  assert.equal(await qty(), 4);
});

test("a double tap for the last piece is one sale, not one sale and one 'sold out'", async () => {
  await db.prepare("UPDATE stock SET qty = 1 WHERE slug = ?1").bind(BAR).run();
  const one = sale();
  const [a, b] = await Promise.all([chargeSale(env(), S, one, ANN), chargeSale(env(), S, one, ANN)]);
  assert.ok(a.ok && b.ok && a.order.id === b.order.id, JSON.stringify([a.ok, b.ok]));
  assert.equal(await qty(), 0);
});

test("a used key with another cart, or from another cashier, never returns the first sale as if it were this one", async () => {
  const one = sale();
  assert.ok((await chargeSale(env(), S, one, ANN)).ok);
  for (const [x, by] of [[{ ...one, lines: [{ slug: BAR, quantity: 2 }] }, ANN], [{ ...one, email: "ada@example.com" }, ANN], [one, BEN]] as [Sale, typeof ANN][]) {
    const r = await chargeSale(env(), S, x, by);
    assert.ok(!r.ok && r.code === "already_charged");
  }
  assert.equal(await orders(), 1);
});

test("the total the cashier was shown must be the shop's: a changed price makes no order", async () => {
  for (const expectCents of [1, 0, 5899]) {
    const r = await chargeSale(env(), S, sale({ expectCents }), ANN);
    assert.ok(!r.ok && r.code === "price_changed");
  }
  await db.prepare("UPDATE products SET price_cents = 6900 WHERE slug = ?1").bind(BAR).run();
  const r = await chargeSale(env(), S, sale(), ANN);
  assert.ok(!r.ok && r.code === "price_changed");
  assert.equal(await orders(), 0);
  assert.equal(await qty(), 5);
});

test("the last piece: the counter and the online store can't both sell it", async () => {
  await db.prepare("UPDATE stock SET qty = 1 WHERE slug = ?1").bind(BAR).run();
  const web = () => reserveOrder(db, { id: createOrderId(), lines: [{ slug: BAR, quantity: 1 }], buyerName: "Ada", buyerEmail: "ada@example.com", buyerCountry: "Portugal", status: "reserved" })
    .then(() => true, (e) => { assert.ok(e instanceof StockError && e.code === "unavailable"); return false; });
  const [till, online] = await Promise.all([chargeSale(env(), S, sale(), ANN), web()]);
  assert.equal(Number(till.ok) + Number(online), 1);
  if (!till.ok) assert.equal(till.code, "out_of_stock");
  assert.equal(await qty(), 0);
  assert.equal(await orders(), 1);
});

test("an item on backorder is not sold beyond what is there", async () => {
  await db.prepare("UPDATE stock SET qty = 1, backorder_date = '2099-01-01' WHERE slug = ?1").bind(BAR).run();
  const r = await chargeSale(env(), S, sale({ lines: [{ slug: BAR, quantity: 2 }], expectCents: 11800 }), ANN);
  assert.ok(!r.ok && r.code === "out_of_stock", JSON.stringify(r));
  assert.equal(await orders(), 0);
  assert.equal(await qty(), 1);
});

test("VAT follows the counter's country, in both price modes, and falls back to the shop's default country", async () => {
  await db.prepare("INSERT INTO tax_rates(country, rate_bps, updated_at) VALUES ('DE', 1900, 0), ('US', 500, 0)").run();
  const inc = await charge({ email: "ada@example.com" }, { ...S, tax_mode: "inclusive" });
  assert.deepEqual([inc.vat_rate_bps, inc.vat_cents, inc.invoice_total_cents, inc.vat_mode], [1900, 942, 5900, "inclusive"]);
  const exc = await charge({ expectCents: 5900 + 1121 }, { ...S, tax_mode: "exclusive" });
  assert.deepEqual([exc.vat_cents, exc.invoice_total_cents], [1121, 7021]);
  // store.config.ts names the shop's default country (US), so an empty setting uses that.
  const q = await quoteSale(env(), { ...S, pos_country: "", tax_mode: "inclusive" }, sale());
  assert.ok(q.ok);
  assert.deepEqual(q.quote.vat.map((v) => v.label), ["Includes 5% VAT"]);
});

test("discounts come from the shop: codes work, once-per-customer ones need an email, shipping ones are explained", async () => {
  const add = (id: number, code: string, type: string, value: number, once = 0) => db.prepare(
    `INSERT INTO discounts (id, method, code, title, type, value_kind, value, active, starts_at, once_per_customer, created_at, updated_at) VALUES (?1, 'code', ?2, ?2, ?3, 'percent', ?4, 1, 0, ?5, 0, 0)`,
  ).bind(id, code, type, value, once).run();
  await add(1, "TENOFF", "order", 10); await add(2, "ONCE", "order", 50, 1); await add(3, "SHIPIT", "shipping", 0);
  const o = await charge({ codes: ["TENOFF"], expectCents: 5310 });
  assert.equal(o.discount_cents, 590);
  assert.equal(await count("SELECT COUNT(*) AS n FROM discount_redemptions"), 1);
  for (const [codes, why] of [[["ONCE"], /email/], [["SHIPIT"], /shipping/], [["NOPE"], /valid/]] as const) {
    const r = await chargeSale(env(), S, sale({ codes: [...codes] }), ANN);
    assert.ok(!r.ok && r.code === "code" && why.test(r.error), JSON.stringify(r));
  }
  await charge({ codes: ["ONCE"], email: "ada@example.com", expectCents: 2950 });
  const second = await chargeSale(env(), S, sale({ codes: ["ONCE"], email: "ADA@example.com", expectCents: 2950 }), ANN);
  assert.ok(!second.ok && second.code === "code");
  // The reservation refuses it too, whoever calls it.
  await assert.rejects(reserveOrder(db, {
    id: createOrderId(), channel: "pos", lines: [{ slug: BAR, quantity: 1 }], buyerName: "", buyerEmail: "", buyerCountry: "Germany",
    seal: { sealer: {} as any, indexer: async () => "" }, discounts: [{ id: 2, amountCents: 1, freeShipping: false, title: "x", usageLimit: null, oncePerCustomer: true }],
  }), (e) => e instanceof StockError && e.code === "discount");
});

test("a tip follows the shop's tip settings, and a sale of nothing is refused", async () => {
  const no = await chargeSale(env(), S, sale({ tip: { percent: 10 }, expectCents: 6490 }), ANN);
  assert.ok(!no.ok && no.code === "tip");
  const o = await charge({ tip: { percent: 10 }, expectCents: 6490 }, { ...S, tips_enabled: 1 });
  assert.deepEqual([o.tip_cents, o.invoice_total_cents], [590, 6490]);
  await db.prepare("UPDATE products SET price_cents = 0 WHERE slug = ?1").bind(BAR).run();
  const free = await chargeSale(env(), S, sale({ expectCents: 0 }), ANN);
  assert.ok(!free.ok && free.code === "nothing_due");
});

test("only a counter sale may have no buyer: an online order without an email is still refused", async () => {
  await assert.rejects(reserveOrder(db, { id: createOrderId(), lines: [{ slug: BAR, quantity: 1 }], buyerName: "Ada", buyerEmail: "", buyerCountry: "Germany" }), StockError);
  await assert.rejects(reserveOrder(db, { id: createOrderId(), channel: "pos", lines: [{ slug: BAR, quantity: 1 }], buyerName: "", buyerEmail: "", buyerCountry: "Germany" }), /customer-data keys/);
});

// ── Payment states ───────────────────────────────────────────────────────
test("waiting, seen, paid: the till says paid only when the order is, and paid hands it over once, without a shipping email", async () => {
  const o = await charge({ email: "ada@example.com" });
  const inv = o.btcpay_invoice_id!;
  const at = async () => (await saleView(env(), await fresh(o.id)));
  let v = await at();
  assert.equal(v.state, "waiting");
  assert.ok(v.expiresAt! > Date.now() && v.canCancel && !v.receipt);
  const pay = await payView(env(), await fresh(o.id));
  assert.equal(pay.btc, "0.00100000");
  assert.match(decodeURIComponent(pay.qr!), /^data:image\/svg\+xml,<svg/);
  assert.ok(pay.pageQr);

  app.set(inv, "Processing"); await sync(o.id);
  v = await at();
  assert.equal(v.state, "seen");
  assert.match(v.title, /not confirmed/);
  assert.deepEqual([v.canCancel, v.receipt, v.expiresAt, v.payKey], [false, false, null, null]);
  assert.equal((await fresh(o.id)).status, "awaiting_payment");

  app.set(inv, "Settled");
  await Promise.all([sync(o.id), hook(inv, "InvoiceSettled"), hook(inv, "InvoiceSettled")]);
  const done = await fresh(o.id);
  assert.equal(done.status, "shipped");
  assert.ok(done.delivered_at && done.paid_at);
  assert.deepEqual(fulfillmentBadge(done), ["Handed over", "b-ok"]);
  assert.equal((await at()).state, "paid");
  assert.equal(buyerMail().length, 1);
  assert.match(buyerMail()[0]!.subject, /receipt/i);
  assert.equal(await count(`SELECT COUNT(*) AS n FROM cms_order_events WHERE message LIKE 'Paid at the counter%'`), 1);
});

test("part paid, then underpaid: never paid, not cancellable by a cashier, and in Payment issues for the owner", async () => {
  const o = await charge();
  const inv = o.btcpay_invoice_id!;
  app.pay(inv, "0.00040000"); app.set(inv, "New", "PaidPartial"); await sync(o.id);
  const v = await saleView(env(), await fresh(o.id));
  assert.equal(v.state, "part_paid");
  assert.equal((await payView(env(), await fresh(o.id))).btc, "0.00060000", "the code asks for the rest");
  const no = await cancelSale(env(), S, await fresh(o.id), ANN);
  assert.ok(!no.ok && no.code === "part_paid");
  app.set(inv, "Expired", "PaidPartial"); await sync(o.id);
  const u = await fresh(o.id);
  assert.equal(saleState(u), "underpaid");
  assert.equal(u.issue, "underpaid");
  assert.equal(await qty(), 4, "the goods stay held while the owner decides");
  for (const r of [await cancelSale(env(), S, u, ANN), await retrySale(env(), S, u, ANN)]) assert.equal(r.ok, false);
  // The owner accepting it is the shop's rule; only then is it paid.
  assert.ok((await acceptUnderpayment(env(), S, u, "", "Owner")).ok);
  assert.equal(saleState(await fresh(o.id)), "paid");
});

test("expired: a new code voids nothing twice and works, or the items go back after the grace period", async () => {
  const a = await charge();
  app.set(a.btcpay_invoice_id!, "Expired"); await sync(a.id);
  let v = await saleView(env(), await fresh(a.id));
  assert.deepEqual([v.state, v.canRetry, v.canCancel, v.expiresAt], ["expired", true, true, null]);
  const r = await retrySale(env(), S, await fresh(a.id), ANN);
  assert.ok(r.ok);
  assert.notEqual(r.order.btcpay_invoice_id, a.btcpay_invoice_id);
  assert.equal(saleState(await fresh(a.id)), "waiting");
  app.set(r.order.btcpay_invoice_id!, "Expired"); await sync(a.id);
  await releaseInvoicesPastGrace(env(), Date.now() + 2 * HOUR);
  const gone = await fresh(a.id);
  assert.equal(gone.status, "expired");
  assert.equal(await qty(), 5);
  v = await saleView(env(), gone);
  assert.deepEqual([v.state, v.canRetry, v.canCancel], ["expired", false, false]);
  assert.match((await reopenBlocked(env(), gone, [])) ?? "", /till/);
});

test("the payment app is down: the sale stands without a code, and trying again finishes the same sale", async () => {
  app.down = true;
  const one = sale();
  const r = await chargeSale(env(), S, one, ANN);
  assert.ok(r.ok && r.problem && r.order.status === "reserved");
  const v = await saleView(env(), r.order);
  assert.deepEqual([v.state, v.canRetry, v.canCancel], ["no_invoice", true, true]);
  assert.equal((await retrySale(env(), S, r.order, ANN)).ok, false);
  app.down = false;
  const again = await retrySale(env(), S, await fresh(r.order.id), ANN);
  assert.ok(again.ok && again.order.id === r.order.id && again.order.btcpay_invoice_id);
  assert.equal(await orders(), 1);
  // The automatic retry of a counter sale emails nobody, even with an address on it.
  app.down = true;
  const b = await chargeSale(env(), S, sale({ email: "ada@example.com" }), ANN);
  assert.ok(b.ok);
  app.down = false;
  const out = await retryAutoInvoices(env(), S, { nowMs: Date.now() + 2 * 60_000 });
  assert.equal(out.invoiced, 1);
  assert.equal(buyerMail().length, 0);
});

test("money on a code that a new one replaced is reported by the webhook, the job or a cancel, once, and never counts as paid", async () => {
  for (const how of ["webhook", "job", "cancel"] as const) {
    const a = await charge();
    const old = a.btcpay_invoice_id!;
    app.set(old, "Expired"); await sync(a.id);
    assert.ok((await retrySale(env(), S, await fresh(a.id), ANN)).ok);
    app.pay(old);
    if (how === "webhook") await hook(old);
    if (how === "job") await runPos(env(), S, Date.now() + 60_000, app.fetch);
    if (how === "cancel") { const r = await cancelSale(env(), S, await fresh(a.id), ANN); assert.ok(!r.ok && r.code === "attention"); }
    const o = await fresh(a.id);
    assert.deepEqual([o.status, o.issue, o.issue_invoice, o.flag, saleState(o)], ["awaiting_payment", "late", old, "needs_attention", "attention"], how);
    await hook(old);
    await runPos(env(), S, Date.now() + HOUR, app.fetch);
    assert.equal(await count(`SELECT COUNT(*) AS n FROM cms_order_events WHERE order_id = '${a.id}' AND message LIKE 'Payment issue%'`), 1, how);
  }
  // The new code was paid as well: paid once, and the first payment is one to refund.
  const b = await charge();
  const first = b.btcpay_invoice_id!;
  app.set(first, "Expired"); await sync(b.id);
  const r = await retrySale(env(), S, await fresh(b.id), ANN);
  assert.ok(r.ok);
  app.set(r.order.btcpay_invoice_id!, "Settled"); await sync(b.id);
  app.pay(first); await hook(first);
  const o = await fresh(b.id);
  assert.deepEqual([o.status, o.issue, o.issue_invoice], ["shipped", "double", first]);
});

test("a counter sale can't be edited like an online order", async () => {
  app.down = true;
  const r = await chargeSale(env(), S, sale(), ANN);
  assert.ok(r.ok && r.order.status === "reserved");
  await assert.rejects(editReservedOrder(db, r.order.id, [{ slug: BAR, quantity: 2 }]), /counter sale/);
  assert.equal(await qty(), 4);
});

// ── Cancelling ───────────────────────────────────────────────────────────
test("cancelling an unpaid sale returns the stock once and voids the invoice", async () => {
  const o = await charge();
  const [a, b] = await Promise.all([cancelSale(env(), S, o, ANN), cancelSale(env(), S, o, BEN)]);
  assert.ok(a.ok && b.ok);
  assert.equal((await fresh(o.id)).status, "cancelled");
  assert.equal(await qty(), 5);
  assert.equal(app.invoices.get(o.btcpay_invoice_id!)!.status, "Invalid");
  assert.equal((await fresh(o.id)).issue, "");
});

test("a payment the shop has not heard of yet stops the cancel, and an app that doesn't answer does too", async () => {
  const o = await charge();
  app.set(o.btcpay_invoice_id!, "Processing");
  const seen = await cancelSale(env(), S, o, ANN);
  assert.ok(!seen.ok && seen.code === "seen");
  app.down = true;
  const down = await cancelSale(env(), S, await fresh(o.id), ANN);
  assert.ok(!down.ok && down.code === "app_unreachable");
  app.down = false;
  app.set(o.btcpay_invoice_id!, "Settled");
  const paid = await cancelSale(env(), S, await fresh(o.id), ANN);
  assert.ok(!paid.ok && paid.code === "paid");
  assert.equal((await fresh(o.id)).status, "shipped");
  assert.equal(await qty(), 4);
});

test("cancel against pay: whichever wins, the stock and the money are accounted for", async () => {
  // Paid in the app between the question and the void: cancelled, and the money is an issue at once.
  const o = await charge();
  app.onVoid = () => { app.pay(o.btcpay_invoice_id!); app.set(o.btcpay_invoice_id!, "Settled"); };
  const r = await cancelSale(env(), S, o, ANN);
  assert.ok(r.ok && r.order.status === "cancelled");
  assert.equal(r.order.issue, "late");
  assert.equal(saleState(r.order), "late");
  assert.equal(await qty(), 5);
  assert.equal(r.order.paid_at, null, "never marked paid");

  // Settled webhook and cancel at the same moment.
  const p = await charge();
  app.set(p.btcpay_invoice_id!, "New");
  const race = cancelSale(env(), S, p, ANN);
  app.set(p.btcpay_invoice_id!, "Settled");
  await Promise.all([race, hook(p.btcpay_invoice_id!, "InvoiceSettled")]);
  const end = await fresh(p.id);
  if (end.status === "shipped") assert.equal(await qty(), 4);
  else { assert.equal(end.status, "cancelled"); assert.equal(end.issue, "late"); assert.equal(await qty(), 5); }
});

test("a payment sent to an already voided invoice reaches Payment issues, by webhook or by the job", async () => {
  const a = await charge();
  await cancelSale(env(), S, a, ANN);
  app.pay(a.btcpay_invoice_id!); // the app keeps the invoice Invalid
  await hook(a.btcpay_invoice_id!);
  assert.equal((await fresh(a.id)).issue, "late");
  assert.equal((await fresh(a.id)).status, "cancelled");

  const b = await charge();
  await cancelSale(env(), S, b, ANN);
  assert.equal((await runPos(env(), S)).checked, 1);
  assert.equal((await fresh(b.id)).issue, "");
  app.pay(b.btcpay_invoice_id!);
  assert.equal((await runPos(env(), S)).checked, 0, "at most every ten minutes");
  await runPos(env(), S, Date.now() + 11 * 60_000);
  assert.equal((await fresh(b.id)).issue, "late");
  const n = sent.length;
  await hook(b.btcpay_invoice_id!);
  assert.equal(sent.length, n, "reported once");
});

test("an invoice that could not be voided is voided later by the job", async () => {
  const o = await charge();
  app.onVoid = () => { throw new TypeError("connection reset"); };
  const r = await cancelSale(env(), S, o, ANN);
  assert.ok(r.ok && r.order.status === "cancelled");
  assert.equal(app.invoices.get(o.btcpay_invoice_id!)!.status, "New");
  await runPos(env(), S);
  assert.equal(app.invoices.get(o.btcpay_invoice_id!)!.status, "Invalid");
});

// ── Orders without an email, through every job that writes to buyers ──────
test("no job writes to a walk-in customer or groups them, and retention erases the sale like any other", async () => {
  const s = { ...S, reviews_enabled: 1, review_request_days: 1 };
  const a = await charge({ note: "for the window" }, s);
  const b = await charge({}, s);
  const c = await charge({ email: "ada@example.com" }, s);
  for (const o of [a, b, c]) assert.equal(o.status, "awaiting_payment");
  // Reminders (also for the one with an email: that address is for the receipt).
  await db.prepare("UPDATE orders SET invoice_sent_at = ?1").bind(new Date(Date.now() - 4 * HOUR).toISOString()).run();
  assert.deepEqual(await sendOrderEmails(env(), s, Date.now()), { received: 0, reminded: 0 });
  await db.prepare("UPDATE orders SET invoice_sent_at = ?1").bind(new Date().toISOString()).run();
  for (const o of [a, b]) { app.set(o.btcpay_invoice_id!, "Settled"); await sync(o.id, s); }
  app.set(c.btcpay_invoice_id!, "Settled"); await sync(c.id, s);
  assert.equal(buyerMail().length, 1, "only the receipt that was asked for");
  // Review requests.
  assert.deepEqual(await sendReviewRequests(env(), s, Date.now() + 2 * 24 * HOUR), { sent: 0, skipped: 0, failed: 0 });
  // The sealing job leaves them alone, so they never get an index.
  await sealBacklog(env());
  assert.equal(await count("SELECT COUNT(*) AS n FROM orders WHERE buyer_email_idx IS NULL"), 2);
  assert.equal((await db.prepare(PEOPLE).all()).results.length, 1, "the customers list has the one with an email");
  // Closed: the note goes with the shipping details, an hour later.
  const d = await charge({ note: "call me" }, s);
  await cancelSale(env(), s, d, ANN);
  await runRetention(env(), s, Date.now() + 2 * HOUR);
  const closed = await row(d.id);
  assert.deepEqual([closed.buyer_pii, closed.buyer_email], [null, "[erased]"]);
  // Handed over: after the shop's retention period.
  await runRetention(env(), s, Date.now() + 40 * 24 * HOUR);
  for (const o of [a, b, c]) assert.equal((await row(o.id)).buyer_pii, null);
  assert.equal(buyerMail().length, 1);
});

test("a handover interrupted after the payment is finished by the job", async () => {
  const o = await charge();
  await db.batch([db.prepare("UPDATE orders SET status = 'paid' WHERE id = ?1").bind(o.id), db.prepare("UPDATE cms_order_meta SET paid_at = ?2 WHERE order_id = ?1").bind(o.id, Date.now() - 5 * 60_000)]);
  assert.equal((await runPos(env(), S)).handedOver, 1);
  assert.equal((await fresh(o.id)).status, "shipped");
  assert.equal((await runPos(env(), S)).handedOver, 0);
});

// ── Who sees what ────────────────────────────────────────────────────────
test("a cashier's permission opens the till and nothing else; nobody else gets the till by accident", () => {
  const cashier = { role: "staff" as const, permissions: "pos" };
  for (const p of ["/pos", "/pos/catalog.json", "/pos/sales", "/pos/sales/EXM-20260101-00000000", "/pos/sales/x/receipt"]) assert.equal(allowed(cashier, p), true, p);
  for (const p of ["/pos/quote", "/pos/charge", "/pos/sales/x/cancel", "/pos/sales/x/retry"]) assert.equal(allowed(cashier, p, "POST"), true, p);
  for (const p of ["/orders", "/orders/EXM-1", "/orders/issues", "/orders/export.csv", "/customers", "/products", "/stock", "/discounts", "/analytics", "/settings/pos", "/settings/general", "/settings/checkout", "/settings/staff/add", "/posx"]) {
    for (const m of ["GET", "POST"]) assert.equal(allowed(cashier, p, m), false, `${m} ${p}`);
  }
  const rest = { role: "staff" as const, permissions: PERMISSIONS.map(([p]) => p).filter((p) => p !== "pos").join(",") };
  for (const p of ["/pos", "/pos/charge"]) assert.equal(allowed(rest, p, "POST"), false);
  assert.equal(required("/settings/pos"), "owner");
  const menu = (pos_enabled: number) => visibleNav(cashier, "home", { gift_cards: 0, pos_enabled }).map((n) => n.key);
  assert.deepEqual([menu(1), menu(0)], [["home", "pos"], ["home"]]);
});

test("the till lists open sales and today's counter sales, never an online order or an older sale, and shows no buyer", async () => {
  const web = createOrderId();
  await reserveOrder(db, { id: web, lines: [{ slug: ROUND, quantity: 1 }], buyerName: "Ada", buyerEmail: "ada@example.com", buyerCountry: "Portugal", status: "reserved" });
  const open = await charge({ email: "ada@example.com", note: "secret note" });
  const old = await charge();
  app.set(old.btcpay_invoice_id!, "Settled"); await sync(old.id);
  const threeDaysAgo = Date.now() - 72 * HOUR;
  await db.batch([
    db.prepare("UPDATE pos_sales SET created_at = ?1").bind(threeDaysAgo),
    db.prepare("UPDATE cms_order_meta SET paid_at = ?1 WHERE paid_at IS NOT NULL").bind(threeDaysAgo),
  ]);
  assert.deepEqual((await listSales(env(), S)).map((x) => x.id), [open.id]);
  assert.equal(await loadSale(db, web), null);
  assert.equal(await loadSale(db, old.id), null);
  assert.equal(await loadSale(db, "x' OR 1=1"), null);
  const v = JSON.stringify(await saleView(env(), (await loadSale(db, open.id))!));
  assert.doesNotMatch(v, /ada@|"ada|secret/i);
});

test("a suspended store, or one without a payment app, charges nothing", async () => {
  for (const e of [env({ STORE_SUSPENDED: "1" }), env({ BTCPAY_API_KEY: "" })]) assert.equal((await chargeSale(e, S, sale(), ANN)).ok, false);
  assert.equal(await orders(), 0);
});

// ── Reading the payment app ──────────────────────────────────────────────
test("the payment code is the app's own link only when it is for the same address and amount", () => {
  const m = (over: object) => [{ paymentMethodId: "BTC-CHAIN", destination: "bc1qexampleexampleexample", due: "0.001", paymentLink: "bitcoin:bc1qexampleexampleexample?amount=0.001", ...over }];
  const plain = { uri: "bitcoin:bc1qexampleexampleexample?amount=0.001", btc: "0.001" };
  assert.deepEqual(payTarget(m({})), plain);
  assert.equal(payTarget(m({ paymentLink: "bitcoin:bc1qexampleexampleexample?amount=0.001&pj=https://pay.example.com/x" }))!.uri.includes("pj="), true);
  for (const paymentLink of ["bitcoin:bc1qotherotherotherother?amount=0.001", "bitcoin:bc1qexampleexampleexample?amount=1", "https://evil.example.com/?amount=0.001", null, `bitcoin:bc1qexampleexampleexample?amount=0.001&lightning=${"a".repeat(400)}`]) assert.deepEqual(payTarget(m({ paymentLink })), plain, String(paymentLink));
  for (const x of [m({ due: "0" }), m({ due: "-0.1" }), m({ destination: "x\"><b" }), m({ paymentMethodId: "BTC-LN" }), m({ paymentMethodId: "LTC-CHAIN" }), null, {}, [null]]) assert.equal(payTarget(x), null, JSON.stringify(x));
  assert.equal(hasPayment([{ payments: [{ status: "Invalid" }] }, { payments: [] }]), false);
  assert.equal(hasPayment([{ payments: [{ status: "Processing" }] }]), true);
});

// ── With tax classes and stock locations. Last: locations can't be removed again. ────────────────────────────────────
test("a product with a reduced rate is sold at it, and the till, the invoice and the stored order agree", async () => {
  await db.prepare("INSERT INTO tax_rates(country, rate_bps, updated_at) VALUES ('DE', 1900, 0)").run();
  await db.prepare("INSERT INTO tax_classes (id, name, fallback_bps, created_at) VALUES ('red', 'Reduced', NULL, 1)").run();
  await db.prepare("INSERT INTO tax_class_rates (class_id, country, rate_bps, updated_at) VALUES ('red', 'DE', 700, 0)").run();
  await db.prepare("UPDATE products SET tax_class = 'red' WHERE slug = ?1").bind(ROUND).run();
  const lines = [{ slug: BAR, quantity: 1 }, { slug: ROUND, quantity: 1 }];
  const s = { ...S, tax_mode: "exclusive" };
  const q = await quoteSale(env(), s, sale({ lines }));
  assert.ok(q.ok);
  assert.deepEqual(q.quote.vat, [{ label: "VAT 19%", cents: 1121 }, { label: "VAT 7%", cents: 273 }]);
  assert.equal(q.quote.dueCents, 5900 + 3900 + 1121 + 273);
  const o = await charge({ lines, expectCents: q.quote.dueCents }, s);
  assert.deepEqual([o.vat_cents, o.invoice_total_cents], [1394, q.quote.dueCents]);
  assert.equal(Number(app.invoices.get(o.btcpay_invoice_id!)!.amount), q.quote.dueCents / 100);
  app.set(o.btcpay_invoice_id!, "Settled"); await sync(o.id);
  // What the printed receipt lists (routes/admin/pos.tsx Receipt).
  assert.deepEqual(vatRows(await fresh(o.id)).map((v) => [/19%|7%/.exec(v.label)?.[0], v.cents]), [["19%", 1121], ["7%", 273]]);
  await db.prepare("UPDATE products SET tax_class = NULL WHERE slug = ?1").bind(ROUND).run();
});

test("with locations: a sale takes from the one it is made at, even if it doesn't sell online, and gives back there", async () => {
  const at = async (id: number, slug = BAR) => (await readStockAt(db as never, id))[slug] ?? 0;
  await db.prepare("INSERT INTO stock_locations (id, name, country, active, online, position, created_at) VALUES (1, 'Warehouse', 'DE', 1, 1, 0, 0)").run();
  await db.prepare("INSERT INTO stock_locations (id, name, country, ships_to, active, online, position, created_at) VALUES (2, 'Market stall', 'FR', 'US', 1, 0, 1, 0), (3, 'Closed', 'DE', '', 0, 0, 2, 0)").run();
  await db.prepare("INSERT INTO stock_levels (slug, location_id, qty) VALUES (?1, 2, 2)").bind(BAR).run();
  await db.prepare("INSERT INTO tax_rates(country, rate_bps, updated_at) VALUES ('DE', 1900, 0), ('FR', 2000, 0)").run();
  const s = { ...S, tax_mode: "inclusive" };
  for (const locationId of [null, 3, 99]) {
    const r = await chargeSale(env(), s, sale({ locationId }), ANN);
    assert.ok(!r.ok && r.code === "location", String(locationId));
  }
  assert.deepEqual([await at(1), await at(2), await qty()], [5, 2, 5]);
  const o = await charge({ locationId: 2 }, s);
  assert.deepEqual([o.vat_rate_bps, o.buyer_country], [2000, "France"], "the stall's own country decides the VAT");
  assert.deepEqual([await at(1), await at(2), await qty()], [5, 1, 5], "online stock is untouched");
  // Two tills at the stall, one unit: one of them gets it, though the warehouse has plenty.
  const both = await Promise.all([chargeSale(env(), s, sale({ locationId: 2 }), ANN), chargeSale(env(), s, sale({ locationId: 2 }), BEN)]);
  assert.deepEqual(both.map((r) => (r.ok ? "ok" : r.code)).sort(), ["ok", "out_of_stock"]);
  assert.equal(await at(2), 0);
  const won = both.find((r) => r.ok) as Charged;
  assert.ok((await cancelSale(env(), s, await fresh(won.order.id), ANN)).ok);
  assert.ok((await cancelSale(env(), s, await fresh(o.id), ANN)).ok);
  assert.deepEqual([await at(1), await at(2), await qty()], [5, 2, 5]);
});

// ── Exchanges (lib/posExchange.ts) ───────────────────────────────────────
const X = { ...S, pos_exchange_days: 30 };
/** The tests above leave locations behind. */
const oneCount = async () => {
  for (const t of ["stock_levels", "stock_moves", "stock_locations"]) await db.prepare(`DELETE FROM ${t}`).run().catch(() => null);
  await db.prepare("UPDATE stock SET qty = 5").run();
};
/** A counter sale that is paid and handed over. */
const sold = async (over: Over = {}, s = X) => {
  const o = await charge(over, s);
  app.set(o.btcpay_invoice_id!, "Settled");
  assert.equal((await sync(o.id, s)).status, "shipped");
  return fresh(o.id);
};
const bring = (o: OrderView, slug = BAR, quantity = 1, over = {}) => ({ orderId: o.id, lines: [{ slug, quantity }], reason: "changed_mind" as const, restock: true, ...over });

test("exchange: dearer items are paid for with what the customer gave for the old ones", async () => {
  await oneCount();
  const old = await sold({ lines: [{ slug: ROUND, quantity: 2 }], expectCents: 7800, email: "kit@example.com" });
  assert.deepEqual([await qty(ROUND), await qty()], [3, 5]);
  const x = sale({ exchange: bring(old, ROUND), expectCents: 2000 });
  const q = await quoteSale(env(), X, x);
  assert.ok(q.ok);
  assert.deepEqual([q.quote.dueCents, q.quote.exchange], [2000, { items: [{ name: "Silver Round", quantity: 1 }].map((l) => ({ ...l, name: q.quote.exchange!.items[0].name })), creditCents: 3900, refundCents: 0 }]);
  const two = await Promise.all([chargeSale(env(), X, x, ANN), chargeSale(env(), X, x, ANN)]) as Charged[];
  assert.ok(two.every((r) => r.ok && r.order.id === two[0].order.id), "two taps, one exchange");
  const o = await fresh(two[0].order.id), open = await saleView(env(), o);
  assert.deepEqual([o.total_cents, o.discount_cents, o.status, o.buyer_email, open.state, open.back!.order], [2000, 3900, "awaiting_payment", "kit@example.com", "waiting", old.id]);
  assert.match(open.back!.text, /aside/);
  // Not paid yet: nothing came back, but the piece can't be used twice.
  assert.equal(await qty(ROUND), 3);
  assert.equal((await lookupExchange(db, X, old.id, false) as any).lines[0].left, 1);
  app.set(o.btcpay_invoice_id!, "Settled");
  await sync(o.id, X);
  assert.deepEqual([(await fresh(o.id)).status, await qty(ROUND), await qty()], ["shipped", 4, 4]);
  const [back] = await listReturnRows(db, old.id);
  assert.deepEqual([back.restocked, back.received_at !== null, back.exchange_order_id], [1, true, o.id]);
  assert.match((await saleView(env(), await fresh(o.id))).back!.text, /Keep/);
  await runPos(env(), X, Date.now() + 120_000);
  assert.equal(await qty(ROUND), 4, "once");
  // The new sale is itself an exchange, and the old one has one piece left.
  assert.match((await lookupExchange(db, X, o.id, true) as any).error, /itself a replacement/);
  assert.match((await quoteSale(env(), X, sale({ exchange: bring(old, ROUND, 2) })) as any).error, /at most 1/);
});

test("exchange: an even one needs no payment app and is done at once; a cheaper one leaves money for the customer", async () => {
  await oneCount();
  const old = await sold({ lines: [{ slug: BAR, quantity: 2 }], expectCents: 11800 });
  app.down = true;
  const even = await chargeSale(env({ BTCPAY_URL: "", BTCPAY_API_KEY: "" }), X, sale({ exchange: bring(old), expectCents: 0 }), ANN) as Charged;
  assert.ok(even.ok, JSON.stringify(even));
  assert.deepEqual([even.order.status, even.order.total_cents, even.order.btcpay_invoice_id ?? null, await qty()], ["shipped", 0, null, 3]);
  const x = sale({ lines: [{ slug: ROUND, quantity: 1 }], exchange: bring(old, BAR, 1, { restock: false }), expectCents: 0 });
  const cheap = await chargeSale(env(), X, x, ANN) as Charged;
  assert.ok(cheap.ok, JSON.stringify(cheap));
  const v = await saleView(env(), cheap.order);
  assert.deepEqual([v.state, v.back!.left, v.receipt, await qty(), await qty(ROUND)], ["paid", "€20.00", true, 3, 4], "damaged: not back in stock");
  assert.equal((await returnOfSale(db, cheap.order.id))!.refundCents, 2000);
  assert.equal(await count("SELECT COUNT(*) AS n FROM order_returns"), 2);
  // Sent again: the same exchange. All of it came back now.
  assert.equal((await chargeSale(env(), X, x, ANN) as Charged).order.id, cheap.order.id);
  assert.match((await lookupExchange(db, X, old.id, false) as any).error, /Nothing of this order/);
});

test("exchange: an even one that was interrupted is finished by the job, with its receipt and events, once", async () => {
  await oneCount();
  const old = await sold({ email: "kit@example.com" });
  await db.prepare("INSERT INTO auto_rules (name, enabled, event, conditions, actions, created_at) VALUES ('Paid', 1, 'order.paid', '{}', '{}', 0)").run();
  const queued = () => count("SELECT COUNT(*) AS n FROM rule_events");
  sent = [];
  const x = sale({ exchange: bring(old), expectCents: 0 });
  const { order } = await chargeSale(env(), X, x, ANN) as Charged;
  assert.deepEqual([order.status, buyerMail().length, await queued()], ["shipped", 1, 1]);
  assert.equal(await receiveExchange(db, old.id, (await listReturnRows(db, old.id))[0].id, true), false, "received with the sale, never by hand");
  // As it is when the Worker stops right after the sale was written.
  const stop = async () => {
    await db.prepare("UPDATE orders SET status = 'paid' WHERE id = ?1").bind(order.id).run();
    await db.prepare("UPDATE order_returns SET received_at = NULL, restocked = 0 WHERE exchange_order_id = ?1").bind(order.id).run();
    await db.prepare("DELETE FROM rule_events").run(); sent = [];
  };
  await stop();
  assert.equal(await receiveExchange(db, old.id, (await listReturnRows(db, old.id))[0].id, true), false, "nor before it");
  await runPos(env(), X, Date.now() + 120_000); await runPos(env(), X, Date.now() + 240_000);
  assert.deepEqual([(await fresh(order.id)).status, buyerMail().length, await queued()], ["shipped", 1, 1]);
  await stop();
  await Promise.all([chargeSale(env(), X, x, ANN), chargeSale(env(), X, x, ANN)]);
  assert.deepEqual([(await fresh(order.id)).status, buyerMail().length, await queued()], ["shipped", 1, 1], "or by a second tap");
  await db.prepare("DELETE FROM auto_rules").run();
});

test("exchange: cancelled or run out, everything is as it was", async () => {
  await oneCount();
  const old = await sold({ lines: [{ slug: ROUND, quantity: 1 }], expectCents: 3900 });
  const r = await chargeSale(env(), X, sale({ exchange: bring(old, ROUND), expectCents: 2000 }), ANN) as Charged;
  assert.match((await quoteSale(env(), X, sale({ exchange: bring(old, ROUND) })) as any).error, /at most 0/, "in use");
  assert.ok((await cancelSale(env(), X, r.order, ANN)).ok);
  assert.match((await saleView(env(), await fresh(r.order.id))).back!.text, /give the returned items back/);
  assert.deepEqual([await qty(ROUND), await qty()], [4, 5]);
  assert.equal((await lookupExchange(db, X, old.id, false) as any).lines[0].left, 1);
});

test("exchange: only what the shop allows, and nothing about the buyer", async () => {
  await oneCount();
  const old = await sold({ email: "kit@example.com" });
  const look = async (o = X, id = old.id, orders = false) => lookupExchange(db, o, id, orders) as any;
  assert.match((await look(S as any)).error, /turned off/);
  assert.match((await quoteSale(env(), S, sale({ exchange: bring(old) })) as any).error, /turned off/);
  assert.equal((await look(X, old.id.toUpperCase())).id, old.id);
  assert.ok(!/kit@example/.test(JSON.stringify(await look())));
  assert.match((await look(X, "EXM-20990101-aaaaaaaa")).error, /No order/);
  await db.prepare("UPDATE cms_order_meta SET delivered_at = ?2 WHERE order_id = ?1").bind(old.id, Date.now() - 31 * 86400_000).run();
  assert.match((await look()).error, /more than 30 days/);
  assert.match((await quoteSale(env(), X, sale({ exchange: bring(old) }), { orders: false }) as any).error, /more than 30 days/);
  assert.ok((await look(X, old.id, true)).ok && (await quoteSale(env(), X, sale({ exchange: bring(old) }), { orders: true })).ok, "staff who can open Orders");
  await db.prepare("UPDATE cms_order_meta SET delivered_at = ?2 WHERE order_id = ?1").bind(old.id, Date.now()).run();
  // Refunded: its money can't be used again.
  await db.prepare("INSERT INTO order_refunds (order_id, amount_cents, currency, created_at) VALUES (?1, 5900, 'EUR', 0)").bind(old.id).run();
  assert.match((await quoteSale(env(), X, sale({ exchange: bring(old) })) as any).error, /already refunded/);
  const unpaid = await charge({ lines: [{ slug: ROUND, quantity: 1 }], expectCents: 3900 }, X);
  assert.match((await look(X, unpaid.id)).error, /has shipped/);
  for (const bad of [{ order: old.id }, { order: "x", lines: [{ slug: BAR, qty: 1 }], reason: "other", restock: true }, { order: old.id, lines: [{ slug: BAR, qty: 1, price: 1 }], reason: "other", restock: true }, { order: old.id, lines: [{ slug: BAR, qty: 1 }], reason: "constructor", restock: true }]) {
    assert.equal(parseSale({ lines: [{ slug: BAR, qty: 1 }], exchange: bad }, false).ok, false);
  }
  assert.equal(parseSale({ lines: [{ slug: BAR, qty: 1 }], tip: { percent: 5 }, exchange: { order: old.id, lines: [{ slug: BAR, qty: 1 }], reason: "other", restock: true } }, false).ok, false, "no tip");
});

test("exchange: VAT on top, a discount code and the credit together", async () => {
  await oneCount();
  await db.prepare("INSERT INTO tax_rates(country, rate_bps, updated_at) VALUES ('DE', 1900, 0)").run();
  const s = { ...X, tax_mode: "exclusive" };
  const old = await sold({ lines: [{ slug: ROUND, quantity: 1 }], expectCents: 4641 }, s);
  await db.prepare("INSERT INTO discounts (id, method, code, title, type, value_kind, value, active, starts_at, once_per_customer, created_at, updated_at) VALUES (9, 'code', 'TEN', 'TEN', 'order', 'percent', 10, 1, 0, 0, 0, 0)").run();
  const x = sale({ codes: ["TEN"], exchange: bring(old, ROUND) }), q = await quoteSale(env(), s, x);
  assert.ok(q.ok, JSON.stringify(q));
  // 59.00 less 10 percent is 53.10, with VAT 63.19; the customer paid 46.41.
  assert.equal(q.quote.dueCents, 6319 - 4641);
  const r = await chargeSale(env(), s, { ...x, expectCents: q.quote.dueCents }, ANN) as Charged;
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(app.invoices.get(r.order.btcpay_invoice_id!)!.amount, "16.78");
});

// Last: a shop with locations stays one.
test("exchange: the items go back in stock where the new sale is", async () => {
  await oneCount();
  await db.prepare("UPDATE stock SET qty = 5").run();
  const old = await sold({ lines: [{ slug: ROUND, quantity: 1 }], expectCents: 3900 });
  for (const name of ["Main", "Stall"]) assert.equal(await addLocation(db as any, { name, country: "DE", shipsTo: [], active: true, online: name === "Main" }), null);
  const stall = Number((await db.prepare("SELECT id FROM stock_locations WHERE name = 'Stall'").first<{ id: number }>())!.id);
  await db.prepare("INSERT INTO stock_moves (slug, location_id, units) VALUES (?1, ?2, 2)").bind(BAR, stall).run();
  const r = await chargeSale(env(), X, sale({ locationId: stall, exchange: bring(old, ROUND), expectCents: 2000 }), ANN) as Charged;
  assert.ok(r.ok, JSON.stringify(r));
  app.set(r.order.btcpay_invoice_id!, "Settled");
  await sync(r.order.id, X);
  const at = await readStockAt(db as any, stall);
  assert.deepEqual([at[ROUND], at[BAR]], [1, 1]);
});
