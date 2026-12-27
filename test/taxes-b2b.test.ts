// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** Business buyers and tax classes on real orders: checkout, invoice, edits, exchanges, erase, documents, report. */
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { seedCatalog } from "../src/core/catalog.ts";
import { adjustBalance, balanceOf, creditAccount } from "../src/core/ledger.ts";
import { readOrderSummary } from "../src/core/orderSummary.ts";
import { netShipping, orderTax, stampedTerms, taxLinesOf, taxTermsFor } from "../src/core/orderTax.ts";
import { placeOrder } from "../src/core/placeOrder.ts";
import { b64url } from "../src/core/seal.ts";
import { createOrderId, editReservedOrder, ensureStockRows, reserveOrder } from "../src/core/stock.ts";
import { ensureInvoice } from "../src/lib/autoInvoice.ts";
import type { Invoice } from "../src/lib/btcpay.ts";
import { createExchange, quoteExchange } from "../src/lib/exchanges.ts";
import { invoiceEmail } from "../src/lib/mail.ts";
import { countryLock, retaxForCountry } from "../src/lib/orderTax.ts";
import { createChange, quoteChange } from "../src/lib/orderEdits.ts";
import { applyInvoice, erasePii, eraseShippingDetails, getLines, getOrder, invoiceTotal, orderValue } from "../src/lib/orders.ts";
import { reopenBlocked } from "../src/lib/reopen.ts";
import { initPii, orderSealKeys, sealCustomer } from "../src/lib/pii.ts";
import { allowed } from "../src/lib/permissions.ts";
import { DEFAULT_SETTINGS, loadSettings } from "../src/lib/settings.ts";
import { runSubscriptions } from "../src/lib/subscriptions.ts";
import { loadTaxReport, parsePeriod, taxReportCsv } from "../src/lib/taxReport.ts";
import { reverseNote, vatRows } from "../src/lib/taxView.ts";
import { VIES_PER_IP_HOUR } from "../src/lib/vies.ts";
import { setProductTaxClass } from "../src/lib/taxClasses.ts";
import { quoteTax } from "../src/lib/taxQuote.ts";
import type { Env, OrderView, Settings } from "../src/types.ts";
import { applyMigrations } from "./sql.ts";

const MUG = "silver-bar-1oz"; // 59.00
const BOOK = "test-book"; // 10.70
const PAIR = (await webcrypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as { publicKey: webcrypto.CryptoKey; privateKey: webcrypto.CryptoKey };
const JWK = await webcrypto.subtle.exportKey("jwk", PAIR.privateKey);
const SEAL = {
  PII_SEAL_PUBLIC_KEY: b64url(new Uint8Array(await webcrypto.subtle.exportKey("raw", PAIR.publicKey))), PII_INDEX_KEY: "test-index-key-0123456789abcdefghijklmnop",
  PII_SEAL_PRIVATE_KEY: JSON.stringify({ kty: "OKP", crv: "X25519", x: JWK.x, d: JWK.d }),
};
const COMPANY = "Example Trading GmbH", VAT = "FRAB123456789", SHOP_VAT = "DE123456789";

let mf: Miniflare;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;
let invoices = new Map<string, Invoice>();
let made = 0, buyers = 0;
/** What VIES says next, and how often it was asked. */
let vies: "valid" | "invalid" | "down" | "timeout" = "valid";
let asked = 0;

const net: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  if (url.host === "ec.europa.eu") {
    asked++;
    const b = JSON.parse(String(init!.body));
    if (vies === "timeout") throw new DOMException("timeout", "TimeoutError");
    if (vies === "down") return Response.json({ actionSucceed: false, errorWrappers: [{ error: "MS_UNAVAILABLE" }] });
    return Response.json({ countryCode: b.countryCode, vatNumber: b.vatNumber, requestDate: "2026-12-20T10:00:00Z", valid: vies === "valid", requestIdentifier: `ID-${asked}` });
  }
  if (init?.method === "POST" && url.pathname.endsWith("/invoices")) {
    const body = JSON.parse(String(init.body)), id = `INV${++made}`;
    const inv: Invoice = { id, storeId: "teststore", status: "New", additionalStatus: "None", amount: body.amount, currency: body.currency, checkoutLink: `http://127.0.0.1:9911/i/${id}`, metadata: body.metadata };
    invoices.set(id, inv);
    return Response.json(inv);
  }
  const status = url.pathname.match(/\/invoices\/([^/]+)\/status$/);
  if (status) { const inv = invoices.get(status[1])!; inv.status = "Invalid"; return Response.json(inv); }
  const one = url.pathname.match(/\/invoices\/([^/]+)$/);
  if (one && invoices.has(one[1])) return Response.json(invoices.get(one[1]));
  if (url.pathname.endsWith("/invoices")) return Response.json([]);
  return new Response("missing", { status: 404 });
};
const env = () => ({
  DB: db, ...SEAL, PUBLIC_URL: "https://shop.example.com", BTCPAY_URL: "http://127.0.0.1:9911", BTCPAY_STORE_ID: "teststore", BTCPAY_API_KEY: "k",
  BTCPAY_WEBHOOK_SECRET: "w", ORDER_LINK_SECRET: "test_order_link_secret_0123456789abcdef",
}) as unknown as Env;

const set = async (s: Partial<Record<keyof Settings, string>>) => {
  for (const [k, v] of Object.entries(s)) await db.prepare("INSERT INTO cms_settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = ?2").bind(k, v).run();
};
const settings = () => loadSettings(db as never);
const one = async (sql: string, ...v: unknown[]) => (await db.prepare(sql).bind(...v).first()) as any;
const order = async (id: string) => (await getOrder(db as never, id))!;

type Buy = { lines?: { slug: string; qty: number }[]; country?: string; business?: unknown; ip?: string; autoInvoice?: boolean; customer?: { id: string; verified: boolean }; extra?: object };
async function send(b: Buy = {}) {
  return placeOrder({
    request: new Request("http://shop.test/api/orders", {
      method: "POST", headers: { Origin: "http://shop.test", "Content-Type": "application/json", "cf-connecting-ip": b.ip ?? "192.0.2.1" },
      body: JSON.stringify({
        lines: b.lines ?? [{ slug: MUG, qty: 1 }], acks: { payInvoicedAmount: true, readPayPage: true }, turnstileToken: "", website: "",
        buyer: { name: "Test Buyer", email: `b${++buyers}@example.com`, country: b.country ?? "France", address: "1 Example Street", city: "Paris", postalCode: "75001", phone: "+330000000" },
        ...("business" in b ? { business: b.business } : { business: { company: COMPANY, vatId: VAT } }), ...b.extra,
      }),
    }),
    env: env(), skipTurnstile: true, fetchImpl: net, autoInvoice: b.autoInvoice ?? true, ipLimitPerHour: 1000, customer: b.customer ?? null,
  });
}
async function buy(b: Buy = {}) {
  const res = await send(b);
  assert.equal(res.status, 201, await res.clone().text());
  const { orderId } = (await res.json()) as { orderId: string };
  return order(orderId);
}
async function pay(o: OrderView) {
  const inv = invoices.get(o.btcpay_invoice_id!)!;
  inv.status = "Settled";
  await applyInvoice(env(), await settings(), o, inv);
  return order(o.id);
}
const invoiced = (o: OrderView) => Number(invoices.get(o.btcpay_invoice_id!)!.amount);

const realFetch = globalThis.fetch;
before(async () => {
  mf = newMiniflare({ modules: true, script: "export default { fetch: () => new Response() }", d1Databases: { DB: "taxes-b2b" }, d1Persist: false });
  db = await mf.getD1Database("DB");
  await applyMigrations(db as never);
  await seedCatalog(db as never);
  await db.prepare("INSERT INTO products (slug, name, price_cents, status, created_at, updated_at) VALUES (?1, 'Book', 1070, 'active', 0, 0)").bind(BOOK).run();
  await db.prepare("INSERT INTO tax_classes (id, name, fallback_bps, created_at) VALUES ('red', 'Reduced', NULL, 1), ('zero', 'Zero', 0, 2)").run();
  await db.prepare("INSERT INTO tax_class_rates (class_id, country, rate_bps, updated_at) VALUES ('red', 'FR', 550, 0), ('red', 'DE', 700, 0)").run();
  await db.prepare("INSERT OR REPLACE INTO shipping_zones (id, name, countries, position, created_at) VALUES (1, 'All', '[\"*\"]', 0, 0)").run();
  await db.prepare("INSERT INTO shipping_rates (id, zone_id, name, price_cents, position, kind) VALUES (1, 1, 'Post', 1200, 0, 'ship'), (2, 1, 'Collect', 0, 1, 'pickup')").run();
  await ensureStockRows(db as never);
  assert.ok(await initPii(env()));
  globalThis.fetch = net;
});
after(async () => { globalThis.fetch = realFetch; await mf.dispose(); });
beforeEach(async () => {
  vies = "valid"; asked = 0; invoices = new Map();
  await db.batch([
    db.prepare("DELETE FROM vies_checks"), db.prepare("DELETE FROM cms_login_attempts"), db.prepare("DELETE FROM cms_settings"), db.prepare("DELETE FROM tax_rates"),
    db.prepare("DELETE FROM price_rules"), db.prepare("UPDATE stock SET qty = 500"), db.prepare("UPDATE products SET tax_class = NULL"),
    db.prepare("UPDATE products SET status = 'active' WHERE slug IN (?1, ?2)").bind(MUG, BOOK),
    db.prepare("INSERT INTO tax_rates (country, rate_bps, updated_at) VALUES ('DE', 1900, 0), ('FR', 2000, 0), ('IT', 2200, 0), ('GR', 2400, 0), ('CH', 810, 0)"),
  ]);
  await set({ tax_mode: "inclusive", tax_business: "1", tax_vat_number: SHOP_VAT });
});

/** VAT as an ordinary buyer pays it: 59.00 + 12.00 with 20% inside. */
const withVat = (o: OrderView) => {
  assert.equal(o.vat_reverse, 0);
  assert.equal(o.vat_relief_cents, 0);
  assert.equal(o.vat_rate_bps, 2000);
  assert.equal(o.vat_cents, 983 + 200);
  assert.equal(o.total_cents, 5900);
  if (o.btcpay_invoice_id) assert.equal(invoiced(o), 71);
};

// ── Checkout ────────────────────────────────────────────────────────────
test("everything is off by default", () => {
  assert.equal(DEFAULT_SETTINGS.tax_business, 0);
  assert.equal(DEFAULT_SETTINGS.tax_vat_number, "");
});

test("a confirmed business in another EU country pays the net price, and the order keeps the evidence", async () => {
  const o = await buy();
  // 59.00 less 9.83 and 12.00 less 2.00.
  assert.equal(o.vat_reverse, 1);
  assert.equal(o.vat_relief_cents, 983);
  assert.equal(o.total_cents, 4917);
  assert.equal(o.shipping_cents, 1000);
  assert.deepEqual([o.vat_cents, o.vat_rate_bps, o.vat_mode, o.vat_country], [0, 0, "inclusive", "FR"]);
  assert.equal(invoiced(o), 59.17);
  assert.equal(invoiceTotal(o), 5917);
  const check = JSON.parse(o.vat_check!);
  assert.deepEqual([check.status, check.date, check.id, check.requester], ["valid", "2026-12-20T10:00:00Z", "ID-1", SHOP_VAT]);
  // Company and number are readable only through the seal.
  assert.deepEqual([o.buyer_company, o.buyer_vat_id], [COMPANY, VAT]);
  const raw = JSON.stringify([await one("SELECT * FROM orders WHERE id = ?1", o.id), (await db.prepare("SELECT * FROM vies_checks").all()).results, (await db.prepare("SELECT * FROM cms_order_events").all()).results, (await db.prepare("SELECT * FROM cms_webhook_deliveries").all()).results, (await db.prepare("SELECT * FROM cms_activity").all()).results]);
  assert.ok(!raw.includes("AB123456789") && !raw.includes(COMPANY));
  // The line keeps the rate it was priced with.
  assert.deepEqual((await getLines(db as never, o.id)).map((l) => [l.vat_rate_bps, l.vat_cents]), [[2000, 983]]);
});

test("prices without VAT: nothing is added for a confirmed business, and 20% for anyone else", async () => {
  await set({ tax_mode: "exclusive" });
  const b2b = await buy();
  assert.deepEqual([b2b.total_cents, b2b.vat_cents, b2b.vat_relief_cents, invoiced(b2b)], [5900, 0, 0, 71]);
  const b2c = await buy({ business: null });
  assert.deepEqual([b2c.vat_reverse, b2c.vat_cents, invoiced(b2c)], [0, 1420, 85.2]);
});

test("VAT stays: VIES says no, is down, times out, or the number is another country's", async () => {
  for (const [state, why] of [["invalid", "invalid"], ["down", "unavailable"], ["timeout", "unavailable"]] as const) {
    vies = state;
    await db.prepare("DELETE FROM vies_checks").run();
    const o = await buy();
    withVat(o);
    assert.equal(JSON.parse(o.vat_check!).status, why);
    assert.equal(o.buyer_vat_id, VAT, "the number is still on the order");
  }
  vies = "valid"; asked = 0;
  withVat(await buy({ business: { company: COMPANY, vatId: "IT12345678901" } }));
  assert.equal(asked, 0, "a number that cannot help is not looked up");
});

test("VAT stays: no shop number, own country, outside the EU, collected in person, no number, feature off", async () => {
  withVat(await buy({ extra: { shippingRate: 1 }, business: { company: COMPANY } }));
  const collected = await buy({ extra: { shippingRate: 2 } });
  assert.deepEqual([collected.vat_reverse, collected.vat_cents], [0, 983]);
  const home = await buy({ country: "Germany", business: { company: COMPANY, vatId: "DE999999999" } });
  assert.deepEqual([home.vat_reverse, home.vat_rate_bps], [0, 1900]);
  const swiss = await buy({ country: "Switzerland", business: { company: COMPANY, vatId: "CHE-123.456.789 MWST" } });
  assert.deepEqual([swiss.vat_reverse, swiss.vat_rate_bps], [0, 810]);
  await set({ tax_vat_number: "" });
  withVat(await buy());
  await set({ tax_vat_number: "not a number" });
  withVat(await buy());
  await set({ tax_vat_number: SHOP_VAT, tax_business: "0" });
  const off = await buy();
  withVat(off);
  assert.equal(off.buyer_company, null, "nothing is kept that the shop did not ask for");
  assert.equal(asked, 0);
});

test("forged fields change nothing: only the server's own check takes VAT off", async () => {
  vies = "invalid";
  const forged = {
    reverse: undefined, vat_reverse: 1, valid: true, check: { status: "valid" }, taxTerms: { reverse: true }, company: COMPANY, vatId: VAT,
  };
  withVat(await buy({ business: forged, extra: { vat: { rateBps: 0 }, vatReverse: true, taxTerms: { reverse: true }, totalCents: 1 } }));
  for (const [bad, field] of [["yes", "business"], [[], "business"], [{ vatId: VAT }, "business.company"], [{ company: "x\u0000y" }, "business.company"], [{ company: COMPANY, vatId: "FR1" }, "business.vatId"], [{ company: COMPANY, vatId: "GB123456789" }, "business.vatId"], [{ company: COMPANY, vatId: 5 }, "business.vatId"]] as const) {
    const res = await send({ business: bad });
    assert.equal(res.status, 400, JSON.stringify(bad));
    assert.equal(((await res.json()) as any).field, field);
  }
});

test("a page that promised no VAT is told first; sending again then goes through with VAT", async () => {
  vies = "down";
  const before = (await one("SELECT COUNT(*) AS n FROM orders")).n;
  const res = await send({ business: { company: COMPANY, vatId: VAT, reverse: true } });
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), { error: "vat_changed", why: "unavailable" });
  assert.equal((await one("SELECT COUNT(*) AS n FROM orders")).n, before);
  withVat(await buy({ business: { company: COMPANY, vatId: VAT, reverse: false } }));
  // The country was changed after the number was checked: the page may still say no VAT, the order never does.
  vies = "valid";
  await db.prepare("DELETE FROM vies_checks").run();
  await buy();
  const moved = await send({ country: "Italy", business: { company: COMPANY, vatId: VAT, reverse: true } });
  assert.deepEqual([moved.status, ((await moved.json()) as any).why], [409, "other_country"]);
  assert.equal((await buy({ country: "Italy" })).vat_rate_bps, 2200);
  await set({ tax_business: "0" });
  assert.equal((await send({ business: { company: COMPANY, vatId: VAT, reverse: true } })).status, 409, "turned off meanwhile");
});

test("Greece: an EL number for a delivery to Greece", async () => {
  const o = await buy({ country: "Greece", business: { company: COMPANY, vatId: "EL123456789" } });
  assert.deepEqual([o.vat_reverse, o.vat_country, o.buyer_vat_id], [1, "GR", "EL123456789"]);
  assert.equal(o.total_cents, 5900 - o.vat_relief_cents!);
});

test("lookups are cached for a while and limited per address", async () => {
  await buy();
  await buy();
  assert.equal(asked, 1);
  await db.prepare("UPDATE vies_checks SET checked_at = checked_at - 3600001").run();
  await buy();
  assert.equal(asked, 2, "asked again after an hour");
  vies = "down";
  for (let i = 0; i < VIES_PER_IP_HOUR + 5; i++) await buy({ autoInvoice: false, business: { company: COMPANY, vatId: `FR${String(i).padStart(2, "0")}987654321` } });
  assert.equal(asked, VIES_PER_IP_HOUR, "two of the hour's lookups were used before");
  vies = "valid";
  withVat(await buy({ autoInvoice: false, business: { company: COMPANY, vatId: "FRZZ987654321" } }).then((o) => ({ ...o, btcpay_invoice_id: null })));
  assert.equal((await buy({ autoInvoice: false, ip: "192.0.2.2", business: { company: COMPANY, vatId: "FRZZ987654321" } })).vat_reverse, 1, "another address is not affected");
});

const quote = async (vatId: string | null, over: { country?: string; selected?: number } = {}) => quoteTax(db as never, orderSealKeys().indexer, await settings(), {
  country: over.country ?? "France", ip: "192.0.2.9", vatId, lineCents: [5900], lineSlugs: [MUG], lineBreaks: {}, discountCents: 0,
  rates: [{ id: 1, name: "Post", priceCents: 1200, kind: "ship", area: "" }, { id: 2, name: "Collect", priceCents: 0, kind: "pickup", area: "" }], selected: over.selected ?? 1,
}, net);
test("the totals shown before ordering are the totals of the order", async () => {
  const p = await quote(VAT);
  assert.deepEqual([p.shippingCents, p.rates[0].priceCents, p.reliefCents, p.addedCents, p.business!.status], [1000, 1000, 983, 0, "reverse"]);
  assert.deepEqual(p.tax, { rate: "0%", vatCents: 0, added: false, reverse: true, reliefCents: 983 });
  assert.equal(invoiced(await buy()), (5900 - p.reliefCents + p.shippingCents!) / 100);
  assert.equal(asked, 1, "the order used the answer the page got");
  const plain = await quote(null);
  assert.deepEqual([plain.tax, plain.shippingCents, plain.business], [{ rate: "20%", vatCents: 1183, added: false }, 1200, null]);
  assert.equal((await quote("FR1")).business!.status, "format");
  assert.equal((await quote(VAT, { country: "Italy" })).business!.status, "other_country");
  assert.equal((await quote(VAT, { selected: 2 })).business!.status, "pickup");
  await set({ tax_business: "0" });
  assert.equal((await quote(VAT)).tax!.vatCents, 1183);
});

// ── After the order ─────────────────────────────────────────────────────
test("the invoice keeps reverse charge whatever changed since: rates, mode, VIES, the shop's number", async () => {
  const o = await buy({ autoInvoice: false });
  await set({ tax_mode: "exclusive", tax_vat_number: "", tax_business: "0" });
  await db.prepare("UPDATE tax_rates SET rate_bps = 2500").run();
  vies = "invalid";
  const r = await ensureInvoice(env(), await settings(), o, { shippingCents: 700, fetchImpl: net });
  assert.ok(r.ok);
  const n = await order(o.id);
  assert.deepEqual([n.vat_reverse, n.vat_cents, n.total_cents, n.vat_relief_cents, invoiced(n)], [1, 0, 4917, 983, 56.17]);
  // And one with VAT keeps its VAT.
  await set({ tax_mode: "inclusive" });
  await db.prepare("UPDATE tax_rates SET rate_bps = 2000 WHERE country = 'FR'").run();
  const c = await buy({ autoInvoice: false, business: null });
  await set({ tax_mode: "off" });
  assert.ok((await ensureInvoice(env(), await settings(), c, { fetchImpl: net })).ok);
  withVat(await order(c.id));
});

test("a new invoice for the same order costs the same", async () => {
  const o = await buy();
  await db.prepare("UPDATE cms_order_meta SET flag = 'invoice_expired' WHERE order_id = ?1").bind(o.id).run();
  assert.ok((await ensureInvoice(env(), await settings(), await order(o.id), { fetchImpl: net, replace: true })).ok);
  const n = await order(o.id);
  assert.notEqual(n.btcpay_invoice_id, o.btcpay_invoice_id);
  assert.deepEqual([invoiced(n), n.total_cents, n.vat_relief_cents], [59.17, 4917, 983]);
});

test("a new delivery country puts VAT back before the invoice, and is refused after it", async () => {
  const o = await buy({ autoInvoice: false });
  await db.prepare("UPDATE orders SET buyer_country = 'Italy' WHERE id = ?1").bind(o.id).run();
  assert.match((await retaxForCountry(db as never, await settings(), o.id))!, /VAT is charged/);
  const n = await order(o.id);
  assert.deepEqual([n.vat_reverse, n.vat_relief_cents, n.total_cents, n.vat_rate_bps, n.shipping_quote_cents], [0, 0, 5900, 2200, 1200], "the listed prices, shipping too");
  assert.equal(n.vat_cents, 5900 - Math.round(5900 / 1.22) + 1200 - Math.round(1200 / 1.22));
  assert.equal(await retaxForCountry(db as never, await settings(), o.id), null, "once");
  // Even if that step was missed, the invoice sees the new country.
  const p = await buy({ autoInvoice: false });
  await db.prepare("UPDATE orders SET buyer_country = 'Italy' WHERE id = ?1").bind(p.id).run();
  await ensureInvoice(env(), await settings(), await order(p.id), { fetchImpl: net });
  const q = await order(p.id);
  assert.deepEqual([q.vat_reverse, q.total_cents, q.vat_rate_bps], [0, 5900, 2200]);
  const out = await buy();
  assert.match(countryLock(out, "Italy")!, /country can’t change/);
  await db.prepare("UPDATE orders SET buyer_country = 'Italy' WHERE id = ?1").bind(out.id).run();
  assert.match((await retaxForCountry(db as never, await settings(), out.id))!, /Cancel this order/, "both at once: staff are told");
  assert.equal(countryLock(out, "FR"), null);
  assert.equal(countryLock(await buy({ business: null }), "Italy"), null);
});

test("a new delivery country with goods at two rates puts back the listed shipping price", async () => {
  await db.prepare("INSERT OR IGNORE INTO tax_classes (id, name, fallback_bps, created_at) VALUES ('low', 'Low', NULL, 1)").run();
  await db.prepare("INSERT OR REPLACE INTO tax_class_rates (class_id, country, rate_bps, updated_at) VALUES ('low', 'FR', 550, 0), ('low', 'IT', 400, 0)").run();
  await setProductTaxClass(db as never, BOOK, "low");
  try {
    const o = await buy({ autoInvoice: false });
    await editReservedOrder(db as never, o.id, [{ slug: MUG, quantity: 1 }, { slug: BOOK, quantity: 3 }]);
    const before = await order(o.id);
    const lines = await getLines(db as never, o.id);
    const net = netShipping(stampedTerms(before, lines)!, taxLinesOf(lines), 0, 1200);
    assert.ok(net > 1000 && net < 1138, "between all at 20% and all at 5.5%");
    await db.prepare("UPDATE orders SET buyer_country = 'Italy', shipping_quote_cents = ?2 WHERE id = ?1").bind(o.id, net).run();
    await retaxForCountry(db as never, await settings(), o.id);
    const n = await order(o.id);
    assert.ok(n.shipping_quote_cents === 1200 || n.shipping_quote_cents === 1199, "what was listed; a cent less when both round to the same net price");
    assert.deepEqual([n.total_cents, n.vat_reverse], [5900 + 3 * 1070, 0]);
  } finally { await setProductTaxClass(db as never, BOOK, ""); }
});

test("editing a request: added and removed items stay at the order's terms", async () => {
  const o = await buy({ autoInvoice: false });
  const r = await editReservedOrder(db as never, o.id, [{ slug: MUG, quantity: 2 }, { slug: BOOK, quantity: 1 }]);
  const n = await order(o.id);
  const off = (11_800 - Math.round(11_800 / 1.2)) + (1070 - Math.round(1070 / 1.2));
  assert.deepEqual([n.vat_reverse, n.vat_cents, n.vat_relief_cents, n.total_cents, r.totalCents], [1, 0, off, 12_870 - off, 12_870 - off]);
  await ensureInvoice(env(), await settings(), n, { fetchImpl: net });
  assert.equal(invoiced(await order(o.id)), (12_870 - off + 1000) / 100);
});

test("an invoice held for approval: shipping added there is added without VAT", async () => {
  const o = await buy();
  const inv = Object.assign(invoices.get(o.btcpay_invoice_id!)!, { amount: "64.17", approval: { status: "approved", requestedAmount: "59.17" } });
  await db.prepare("UPDATE cms_order_meta SET invoice_hold = 'pending' WHERE order_id = ?1").bind(o.id).run();
  await applyInvoice(env(), await settings(), await order(o.id), inv);
  const n = await order(o.id);
  assert.deepEqual([n.invoice_total_cents, n.shipping_cents, n.total_cents, n.vat_reverse, n.vat_cents, JSON.parse(n.vat_bands!)[0].net], [6417, 1500, 4917, 1, 0, 6417]);
});

test("a tip comes on top of the net price, and the invoice accepts the order's amounts", async () => {
  await set({ tips_enabled: "1" });
  const o = await buy({ extra: { tip: { percent: 10 } } });
  assert.deepEqual([o.tip_cents, o.total_cents, o.vat_reverse, invoiced(o)], [590, 4917 + 590, 1, 65.07]);
});

test("store credit covers the net price: the order is paid and still says reverse charge", async () => {
  await set({ store_credit: "1" });
  await db.prepare("INSERT OR IGNORE INTO cms_customers (id, email, password_hash, email_verified_at, created_at, updated_at) VALUES ('cr1', 'cr1-idx', 'x', 1, 0, 0)").run();
  await adjustBalance(db as never, { account: creditAccount("cr1"), currency: "EUR", cents: 6000, note: "t", by: "owner" });
  const o = await buy({ customer: { id: "cr1", verified: true }, extra: { useCredit: true } });
  assert.deepEqual([o.status, o.tender_cents, o.vat_reverse, o.total_cents, invoiceTotal(o)], ["paid", 5917, 1, 4917, 5917]);
  assert.equal(await balanceOf(db as never, creditAccount("cr1"), "EUR"), 83);
});

async function change(id: string, quantities: { slug: string; quantity: number }[], add: { slug: string; quantity: number }[] = []) {
  const s = await settings(), full = { quantities, add };
  const q = await quoteChange(db as never, await order(id), full);
  assert.ok(q.ok, q.ok ? "" : q.error);
  const r = await createChange(env(), s, await order(id), { ...full, author: "owner", notify: false, fetchImpl: net, expect: q.quote });
  assert.ok(r.ok, r.ok ? "" : r.error);
  return q.quote;
}
test("changing a paid order under reverse charge: the difference is net both ways", async () => {
  const o = await pay(await buy({ lines: [{ slug: MUG, qty: 2 }] }));
  const one1 = 11_800 - Math.round(11_800 / 1.2);
  assert.equal(o.total_cents, 11_800 - one1);
  const less = await change(o.id, [{ slug: MUG, quantity: 1 }]);
  const n = await order(o.id);
  assert.deepEqual([n.vat_reverse, n.vat_cents, n.total_cents, orderValue(n)], [1, 0, 4917, 5917]);
  assert.equal(less.owedCents, 11_800 - one1 - 4917);
  // More, waiting for payment: the split is applied with it.
  const p = await pay(await buy());
  await db.prepare("UPDATE products SET tax_class = 'red' WHERE slug = ?1").bind(BOOK).run();
  const more = await change(p.id, [], [{ slug: BOOK, quantity: 1 }]);
  assert.equal(more.dueCents, Math.round(1070 / 1.055), "the added book at its own rate, without VAT");
  const edit = await one("SELECT invoice_id FROM order_edits WHERE order_id = ?1 AND status = 'pending'", p.id);
  const inv = Object.assign(invoices.get(edit.invoice_id)!, { status: "Settled" });
  await applyInvoice(env(), await settings(), await order(p.id), inv);
  const q = await order(p.id);
  assert.deepEqual([q.vat_reverse, q.vat_cents, q.total_cents, orderValue(q)], [1, 0, 4917 + 1014, 5917 + 1014]);
  assert.deepEqual(Object.fromEntries((await getLines(db as never, p.id)).map((l) => [l.slug, l.vat_rate_bps])), { [MUG]: 2000, [BOOK]: 550 });
});

const ship = async (o: OrderView) => { await db.prepare("UPDATE orders SET status = 'shipped' WHERE id = ?1").bind(o.id).run(); return order(o.id); };
test("an exchange of an order without VAT is without VAT too", async () => {
  const o = await ship(await pay(await buy()));
  const s = await settings();
  const same = { returned: [{ slug: MUG, quantity: 1 }], replacement: [{ slug: MUG, quantity: 1 }] };
  const q = await quoteExchange(db as never, s, o, same);
  assert.ok(q.ok);
  assert.deepEqual([q.quote.returnedCents, q.quote.dueCents, q.quote.creditCents, q.quote.refundCents], [4917, 0, 4917, 0]);
  const dear = { returned: [{ slug: MUG, quantity: 1 }], replacement: [{ slug: MUG, quantity: 2 }] };
  const d = await quoteExchange(db as never, s, o, dear);
  assert.ok(d.ok);
  assert.equal(d.quote.dueCents, 9833 - 4917);
  const r = await createExchange(env(), s, o, { ...dear, reason: "other", note: "", author: "Staff", owner: true, expect: d.quote, fetchImpl: net });
  assert.ok(r.ok, r.ok ? "" : r.error);
  const n = await order(r.orderId);
  assert.deepEqual([n.vat_reverse, n.vat_cents, n.total_cents, invoiced(n)], [1, 0, 4916, 49.16]);
  assert.deepEqual([n.buyer_company, n.buyer_vat_id, JSON.parse(n.vat_check!).id], [COMPANY, VAT, JSON.parse(o.vat_check!).id]);
});

test("a subscription renewal checks the number again", async () => {
  await db.prepare("INSERT OR IGNORE INTO cms_customers (id, email, pii, password_hash, email_verified_at, created_at, updated_at) VALUES ('sub1', 'sub1-idx', ?1, 'x', 1, 0, 0)")
    .bind(await sealCustomer("sub1", { email: "sub1@example.com", first_name: "Sub", last_name: "Buyer", phone: "" })).run();
  await db.prepare("INSERT OR IGNORE INTO subscription_plans (id, product_slug, interval, interval_count, discount_pct, active, created_at) VALUES (77, ?1, 'month', 1, 0, 1, 0)").bind(MUG).run();
  const first = await buy({ lines: [{ slug: MUG, qty: 1, plan: 77 } as never], customer: { id: "sub1", verified: true } });
  assert.equal(first.vat_reverse, 1);
  const renew = async () => {
    await db.prepare("DELETE FROM vies_checks").run();
    await db.prepare("UPDATE orders SET status = 'paid' WHERE id IN (SELECT last_order_id FROM subscriptions WHERE origin_order_id = ?1)").bind(first.id).run();
    await db.prepare("UPDATE subscriptions SET status = 'active', next_at = 1 WHERE origin_order_id = ?1").bind(first.id).run();
    await runSubscriptions(env(), await settings());
    const id = (await one("SELECT last_order_id AS id FROM subscriptions WHERE origin_order_id = ?1", first.id)).id;
    assert.notEqual(id, first.id);
    return order(id);
  };
  const ok = await renew();
  assert.deepEqual([ok.vat_reverse, ok.total_cents, ok.shipping_cents, ok.buyer_vat_id], [1, 4917, 1000, VAT]);
  vies = "down";
  const down = await renew();
  assert.deepEqual([down.vat_reverse, down.vat_cents, invoiceTotal(down)], [0, 1183, 7100]);
});

// ── Tax classes ─────────────────────────────────────────────────────────
test("tax classes: rate per country, the standard rate where none is set, and a zero class", async () => {
  assert.equal(await setProductTaxClass(db as never, BOOK, "red"), true);
  assert.equal(await setProductTaxClass(db as never, MUG, "gone"), false);
  const rate = async (country: string) => (await taxTermsFor(db as never, { mode: "inclusive", country, slugs: [BOOK, MUG] })).rates;
  assert.deepEqual(await rate("France"), { [BOOK]: 550, [MUG]: 2000 });
  assert.deepEqual(await rate("Italy"), { [BOOK]: 2200, [MUG]: 2200 }, "no reduced rate set: standard, never none");
  assert.deepEqual(await rate("Norway"), { [BOOK]: 0, [MUG]: 0 });
  await db.prepare("UPDATE products SET tax_class = 'deleted-class' WHERE slug = ?1").bind(BOOK).run();
  assert.deepEqual(await rate("France"), { [BOOK]: 2000, [MUG]: 2000 }, "a class that is gone: standard");
  await setProductTaxClass(db as never, BOOK, "zero");
  assert.deepEqual(await rate("Italy"), { [BOOK]: 0, [MUG]: 2200 });
  const o = await buy({ business: null, lines: [{ slug: BOOK, qty: 1 }] });
  assert.deepEqual([o.vat_cents, o.vat_mode, o.vat_std_bps], [0, "inclusive", 2000]);
  assert.deepEqual(vatRows(o).at(-1), { label: "VAT included (0%)", cents: 0 });
});

test("an order with two rates: per line, on the receipt, and unchanged by the invoice", async () => {
  await setProductTaxClass(db as never, BOOK, "red");
  const o = await buy({ business: null, lines: [{ slug: MUG, qty: 1 }, { slug: BOOK, qty: 2 }] });
  const lines = await getLines(db as never, o.id);
  assert.deepEqual(lines.map((l) => [l.slug, l.vat_rate_bps, l.vat_cents]), [[MUG, 2000, 983], [BOOK, 550, 2140 - Math.round(2140 / 1.055)]]);
  const bands = JSON.parse(o.vat_bands!);
  assert.deepEqual(bands.map((b: any) => b.rate), [2000, 550]);
  assert.equal(bands.reduce((n: number, b: any) => n + b.net + b.vat, 0), 5900 + 2140 + 1200);
  assert.equal(bands.reduce((n: number, b: any) => n + b.vat, 0), o.vat_cents);
  assert.equal(invoiced(o), 92.4);
  const rows = vatRows(o);
  assert.equal(rows.length, 3);
  assert.match(rows[1].label, /^VAT included \(20%\), net /);
  assert.equal(rows[0].cents, 9240 - o.vat_cents!);
  // What is stored is what the stored terms give.
  assert.equal(orderTax(stampedTerms(o, lines)!, taxLinesOf(lines), 0, 1200).vatCents, o.vat_cents);
  // The class changes after the sale: the order does not.
  await setProductTaxClass(db as never, BOOK, "");
  await db.prepare("UPDATE cms_order_meta SET flag = 'invoice_expired' WHERE order_id = ?1").bind(o.id).run();
  await ensureInvoice(env(), await settings(), await order(o.id), { fetchImpl: net, replace: true });
  assert.equal((await order(o.id)).vat_bands, o.vat_bands);
});

test("mixed rates: an exchange values each item at what was paid for it", async () => {
  await set({ tax_mode: "exclusive" });
  await setProductTaxClass(db as never, BOOK, "red");
  const o = await ship(await pay(await buy({ business: null, lines: [{ slug: MUG, qty: 1 }, { slug: BOOK, qty: 1 }] })));
  const q = await quoteExchange(db as never, await settings(), o, { returned: [{ slug: BOOK, quantity: 1 }], replacement: [{ slug: BOOK, quantity: 1 }] });
  assert.ok(q.ok);
  assert.deepEqual([q.quote.returnedCents, q.quote.dueCents, q.quote.refundCents], [1129, 0, 0]);
  const m = await quoteExchange(db as never, await settings(), o, { returned: [{ slug: MUG, quantity: 1 }], replacement: [{ slug: BOOK, quantity: 1 }] });
  assert.ok(m.ok);
  assert.deepEqual([m.quote.returnedCents, m.quote.dueCents, m.quote.refundCents], [7080, 0, 7080 - 1129]);
});

// ── Orders from before ──────────────────────────────────────────────────
test("an order from before this is shown, invoiced and counted as before", async () => {
  const id = createOrderId();
  await reserveOrder(db as never, {
    id, lines: [{ slug: MUG, quantity: 1 }], buyerName: "Old Buyer", buyerEmail: "old@example.com", buyerCountry: "France", seal: orderSealKeys(),
    shipping: { name: "Post", quoteCents: 1200 }, vat: { rateBps: 2000, vatCents: 1183, netCents: 5917 }, vatMode: "inclusive",
  });
  const o = await order(id);
  assert.deepEqual([o.vat_country, o.vat_bands, o.vat_reverse, o.vat_relief_cents], [null, null, 0, 0]);
  await db.prepare("INSERT INTO cms_order_meta (order_id, source, shipping_cents, invoice_total_cents, paid_at, updated_at) VALUES (?1, 'web', 1200, 7100, ?2, 0)").bind(id, Date.UTC(2020, 0, 15)).run();
  await db.prepare("UPDATE orders SET status = 'paid' WHERE id = ?1").bind(id).run();
  assert.deepEqual(vatRows(await order(id)), [{ label: "Net excl. VAT", cents: 5917 }, { label: "VAT included (20%)", cents: 1183 }]);
  const rep = await loadTaxReport(db as never, parsePeriod("2020-01-01", "2020-01-31"));
  assert.deepEqual(rep.lines, [{ country: "FR", currency: "EUR", rateBps: 2000, reverse: false, orders: 1, netCents: 5917, vatCents: 1183 }]);
});

// ── Documents ───────────────────────────────────────────────────────────
test("receipts say reverse charge, with the buyer's number, and totals add up", async () => {
  const o = await buy();
  assert.deepEqual(vatRows(o), [{ label: "VAT taken off (reverse charge)", cents: 983, minus: true }, { label: "VAT (reverse charge)", cents: 0 }]);
  assert.match(reverseNote(o), /Reverse charge/);
  const mail = invoiceEmail(await settings(), o, await getLines(db as never, o.id), "https://pay.example.com", "https://shop.example.com/order");
  for (const text of ["Reverse charge", COMPANY, VAT, "59.17"]) assert.ok(mail.html.includes(text), text);
  const b2c = await buy({ business: null });
  const plain = invoiceEmail(await settings(), b2c, await getLines(db as never, b2c.id), "https://pay.example.com", "https://shop.example.com/order");
  assert.ok(plain.html.includes("Includes 20% VAT") && !plain.html.includes("Reverse charge"));
  // The order summary (token page) shows the amounts and never the company.
  const token = "receipt-token-0123456789", { sha256Hex } = await import("../src/core/receipt.ts");
  await db.prepare("UPDATE orders SET receipt_sha256 = ?2 WHERE id = ?1").bind(o.id, await sha256Hex(token)).run();
  const body = await (await readOrderSummary(db as never, o.id, token)).text();
  assert.equal(JSON.parse(body).tax.reverse, true);
  assert.ok(!body.includes(COMPANY) && !body.includes(VAT));
});

test("an email about an order with VAT added on top shows the amount the buyer pays", async () => {
  await set({ tax_mode: "exclusive" });
  const o = await buy({ business: null });
  const mail = invoiceEmail(await settings(), o, await getLines(db as never, o.id), "https://pay.example.com", "https://shop.example.com/order");
  assert.ok(mail.html.includes("85.20"));
});

// ── Erase ───────────────────────────────────────────────────────────────
test("company and VAT number are erased with the buyer's details; the amounts and the consultation number stay", async () => {
  const o = await pay(await buy());
  await db.prepare("UPDATE cms_order_meta SET paid_at = ?2 WHERE order_id = ?1").bind(o.id, Date.UTC(2021, 4, 10, 12)).run();
  const period = parsePeriod("2021-05-01", "2021-05-31");
  let rep = await loadTaxReport(db as never, period);
  assert.deepEqual([rep.reverse[0].vatId, rep.reverse[0].company, rep.reverse[0].netCents], [VAT, COMPANY, 5917]);
  await erasePii(db as never, o.id, "owner", "by hand");
  const n = await order(o.id);
  assert.deepEqual([n.buyer_pii, n.buyer_company ?? null, n.buyer_vat_id ?? null], [null, null, null]);
  rep = await loadTaxReport(db as never, period);
  assert.deepEqual([rep.reverse[0].vatId, rep.reverse[0].erased, rep.reverse[0].check!.id], ["", true, JSON.parse(o.vat_check!).id]);
  assert.deepEqual(rep.lines, [{ country: "FR", currency: "EUR", rateBps: 0, reverse: true, orders: 1, netCents: 5917, vatCents: 0 }]);
  assert.match(taxReportCsv(rep), /Reverse charge order,2021-05-01,2021-05-31,FR,0,EUR,1,59\.17,0\.00,59\.17,\S+,2021-05-10,erased,,/);
  // An order that closed unpaid loses them with the address, and then can't come back without VAT.
  const c = await buy();
  await db.prepare("UPDATE orders SET status = 'expired' WHERE id = ?1").bind(c.id).run();
  await eraseShippingDetails(db as never, c.id, "retention", "", 30);
  const gone = await order(c.id);
  assert.deepEqual([gone.buyer_company, gone.buyer_vat_id, gone.buyer_name], [null, null, "Test Buyer"]);
  assert.match((await reopenBlocked(env(), gone, await getLines(db as never, c.id)))!, /VAT number was erased/);
});

// ── Report ──────────────────────────────────────────────────────────────
test("the report adds up per country and rate, and lists refunds without taking them off", async () => {
  await setProductTaxClass(db as never, BOOK, "red");
  const at = Date.UTC(2022, 2, 5, 12), when = (id: string, ms = at) => db.prepare("UPDATE cms_order_meta SET paid_at = ?2 WHERE order_id = ?1").bind(id, ms).run();
  const a = await pay(await buy({ business: null, lines: [{ slug: MUG, qty: 1 }, { slug: BOOK, qty: 1 }] }));
  const b = await pay(await buy({ business: null, country: "FR" }));
  const c = await pay(await buy({ business: { company: "=HYPERLINK(\"x\")", vatId: VAT } }));
  const unpaid = await buy({ business: null });
  const later = await pay(await buy({ business: null }));
  await when(a.id); await when(b.id); await when(c.id); await when(unpaid.id); await when(later.id, Date.UTC(2022, 3, 1, 0));
  await db.prepare("INSERT INTO order_refunds (order_id, amount_cents, currency, created_at) VALUES (?1, 500, 'EUR', ?2)").bind(b.id, at).run();
  const rep = await loadTaxReport(db as never, parsePeriod("2022-03-01", "2022-03-31"));
  const total = (f: (l: (typeof rep.lines)[number]) => number) => rep.lines.reduce((n, l) => n + f(l), 0);
  assert.deepEqual(rep.lines.map((l) => [l.country, l.rateBps, l.reverse, l.orders]), [["FR", 2000, false, 2], ["FR", 550, false, 1], ["FR", 0, true, 1]]);
  assert.equal(total((l) => l.vatCents), a.vat_cents! + b.vat_cents!);
  assert.equal(total((l) => l.netCents + l.vatCents), invoiceTotal(a) + invoiceTotal(b) + invoiceTotal(c));
  assert.deepEqual(rep.refunds, [{ country: "FR", currency: "EUR", refunds: 1, cents: 500 }]);
  const csv = taxReportCsv(rep);
  assert.ok(csv.includes(`"'=HYPERLINK(""x"")"`), "a company name can't become a spreadsheet formula");
  assert.ok(csv.includes("Refunds (not deducted)"));
});

test("periods: whole days in the shop's time zone; anything unreadable is this month", () => {
  const now = Date.UTC(2026, 11, 27, 12);
  assert.deepEqual((({ from, to }) => [from, to])(parsePeriod("2026-02-01", "2026-02-28", now)), ["2026-02-01", "2026-02-28"]);
  for (const [a, b] of [["", ""], ["2026-13-01", "2026-12-31"], ["2026-02-30", "2026-03-01"], ["2026-03-01", "2026-02-01"], ["x' OR 1=1", "2026-01-01"], [undefined, undefined]]) {
    assert.deepEqual((({ from, to }) => [from, to])(parsePeriod(a, b, now)), ["2026-12-01", "2026-12-27"], String(a));
  }
});

test("who can open what: the report needs Orders too, its export the export permission, the rules only the owner", () => {
  const staff = (permissions: string) => ({ role: "staff" as const, permissions });
  const at = "/settings/taxes";
  assert.equal(allowed(staff("settings"), `${at}/report`), false);
  assert.equal(allowed(staff("settings,orders"), `${at}/report`), true);
  assert.equal(allowed(staff("settings,orders"), `${at}/report.csv`), false);
  assert.equal(allowed(staff("settings,export"), `${at}/report.csv`), false);
  assert.equal(allowed(staff("settings,orders,export"), `${at}/report.csv`), true);
  for (const p of ["business", "classes", "classes/red/rate", "classes/red/delete"]) {
    assert.equal(allowed(staff("settings,orders,export,products"), `${at}/${p}`, "POST"), false, p);
    assert.equal(allowed({ role: "owner", permissions: "" }, `${at}/${p}`, "POST"), true, p);
  }
  assert.equal(allowed(staff("products"), "/products/x/tax-class", "POST"), true);
  assert.equal(allowed(staff("orders"), "/products/x/tax-class", "POST"), false);
});

test("a rate that can be priced by a carrier: a business agrees to the delivery price without VAT that its page showed", async () => {
  await set({ tax_mode: "inclusive", tax_business: "1", tax_vat_number: SHOP_VAT });
  await db.prepare("UPDATE shipping_rates SET live_carrier = 'nova_poshta', live_service = 'address' WHERE id = 1").run();
  const at = (shippingCents: number, business: object | null) => send({ business, extra: { shippingRate: 1, shippingCents } });
  const refused = await at(1200, { company: COMPANY, vatId: VAT });
  assert.equal(refused.status, 409);
  const body = (await refused.json()) as { error: string; shippingCents: number };
  assert.deepEqual([body.error, body.shippingCents], ["shipping_changed", 1000]);
  assert.equal((await at(1000, { company: COMPANY, vatId: VAT, reverse: true })).status, 201);
  assert.equal((await at(1000, null)).status, 409, "a private buyer can't take the price without VAT");
  assert.equal((await at(1200, null)).status, 201);
});
