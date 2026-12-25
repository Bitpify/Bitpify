// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Product bundles (core/bundles.ts) against a real D1: the items' stock is taken and given back together, also when a
 * bundle and one of its items are bought at once, and always as the order recorded them.
 */
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { getProduct, loadProducts, seedCatalog } from "../src/core/catalog.ts";
import { bundleGuard, saveBundle } from "../src/core/bundles.ts";
import { exportCsv, planImport } from "../src/core/productCsv.ts";
import { b64url } from "../src/core/seal.ts";
import { createOrderId, editReservedOrder, ensureStockRows, readAllStock, recordReturn, reopenExpiredOrder, reserveOrder, restoreOrder, StockError } from "../src/core/stock.ts";
import { ensureInvoice } from "../src/lib/autoInvoice.ts";
import type { Invoice } from "../src/lib/btcpay.ts";
import { createExchange, quoteExchange, receiveExchange } from "../src/lib/exchanges.ts";
import { applyChangeInvoice, createChange, pendingChange, quoteChange, cancelChange, type ChangeInput } from "../src/lib/orderEdits.ts";
import { applyInvoice, closeOrder, getLines, getOrder } from "../src/lib/orders.ts";
import { initPii } from "../src/lib/pii.ts";
import { DEFAULT_SETTINGS } from "../src/lib/settings.ts";
import type { Env, Settings } from "../src/types.ts";
import { applyMigrations } from "./sql.ts";

const BAR = "silver-bar-1oz"; // 59.00
const CHIP = "gold-chip";
const ROUND = "silver-round";
const SET = "starter-set"; // 2 bars and 1 chip
const PAIR = (await webcrypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as { publicKey: webcrypto.CryptoKey; privateKey: webcrypto.CryptoKey };
const JWK = await webcrypto.subtle.exportKey("jwk", PAIR.privateKey);
const SEAL = { PII_SEAL_PUBLIC_KEY: b64url(new Uint8Array(await webcrypto.subtle.exportKey("raw", PAIR.publicKey))), PII_INDEX_KEY: "test-index-key-0123456789abcdefghijklmnop" };

let mf: Miniflare;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;
let invoices: Map<string, Invoice>;
let failInvoices = false;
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

const stocks = async () => [await stockOf(BAR), await stockOf(CHIP), await stockOf(SET)];
const items = (bar: number, chip: number) => [{ key: BAR, quantity: bar }, { key: CHIP, quantity: chip }];
const buyer = { buyerName: "Test Buyer", buyerEmail: "buyer@example.com", buyerCountry: "Portugal" };
const buy = (lines: { slug: string; quantity: number }[], id = createOrderId(), target: unknown = db) => reserveOrder(target as never, { id, lines, ...buyer });
const save = (slug: string, list: { key: string; quantity: number }[]) => saveBundle(db as never, slug, list);

before(async () => {
  await initPii({ ...SEAL, PII_SEAL_PRIVATE_KEY: JSON.stringify({ kty: "OKP", crv: "X25519", x: JWK.x, d: JWK.d }) } as never);
  mf = newMiniflare({ modules: true, script: "export default { fetch: () => new Response() }", d1Databases: { DB: "bundles" } });
  db = await mf.getD1Database("DB");
  await applyMigrations(db as never);
  await seedCatalog(db as never);
  await db.prepare("INSERT INTO products (slug, name, price_cents, status, created_at, updated_at) VALUES (?1, 'Starter set', 30000, 'active', 0, 0)").bind(SET).run();
});
after(async () => { await mf.dispose(); });

beforeEach(async () => {
  invoices = new Map();
  failInvoices = false;
  await db.prepare("DELETE FROM bundle_items").run();
  await db.prepare("UPDATE products SET status = 'active', kind = 'physical', pwyw = 0, preorder_note = ''").run();
  await ensureStockRows(db as never);
  await db.prepare("UPDATE stock SET qty = 10").run();
  assert.ok((await save(SET, items(2, 1))).ok);
});

test("a bundle has no stock of its own: what is available is what its items allow", async () => {
  assert.equal(await stockOf(SET), 0, "becoming a bundle gives up its own count");
  assert.equal((await readAllStock(db as never))[SET], 5);
  await db.prepare("UPDATE stock SET qty = 3 WHERE slug = ?1").bind(BAR).run();
  assert.equal((await readAllStock(db as never))[SET], 1);
  await db.prepare("UPDATE products SET status = 'archived' WHERE slug = ?1").bind(CHIP).run();
  assert.equal((await readAllStock(db as never))[SET], 0);
  assert.equal((await getProduct(db as never, SET))!.bundle!.sellable, false);
  await assert.rejects(buy([{ slug: SET, quantity: 1 }]), (e: StockError) => e.code === "unavailable" && e.slug === SET);
});

test("complicating combinations are refused, both as a bundle and as an item", async () => {
  const refused = async (slug: string, list: { key: string; quantity: number }[], why: RegExp) => {
    const r = await save(slug, list);
    assert.ok(!r.ok && why.test(r.error), JSON.stringify(r));
  };
  await refused(ROUND, [{ key: SET, quantity: 1 }], /bundle/);
  await refused(CHIP, [{ key: ROUND, quantity: 1 }], /part of/);
  await refused(SET, [{ key: SET, quantity: 1 }], /itself|bundle/);
  await refused(SET, [{ key: "nothing", quantity: 1 }], /Unknown item/);
  await refused(SET, [{ key: BAR, quantity: 0 }], /whole number/);
  for (const [column, value, why] of [["kind", "'digital'", /digital/], ["pwyw", "1", /pay what you want/], ["preorder_note", "'March'", /pre-order/], ["status", "'archived'", /archived/]] as const) {
    await db.prepare(`UPDATE products SET ${column} = ${value} WHERE slug = ?1`).bind(ROUND).run();
    await refused(SET, [{ key: ROUND, quantity: 1 }], why);
    await db.prepare("UPDATE products SET status = 'active', kind = 'physical', pwyw = 0, preorder_note = '' WHERE slug = ?1").bind(ROUND).run();
  }
  await db.prepare("UPDATE products SET kind = 'digital' WHERE slug = ?1").bind(ROUND).run();
  await refused(ROUND, [{ key: BAR, quantity: 1 }], /digital/);
  // Nesting is stopped by the database too, whatever wrote the row.
  await assert.rejects(db.prepare("INSERT INTO bundle_items (bundle_slug, slug, quantity) VALUES (?1, ?2, 1)").bind(ROUND, SET).run(), /bundle_nested/);
  // The refused saves left the bundle as it was.
  assert.equal((await readAllStock(db as never))[SET], 5);
});

test("an order takes the items' stock, records them, and cancelling gives them back once", async () => {
  const r = await buy([{ slug: SET, quantity: 2 }, { slug: BAR, quantity: 1 }]);
  assert.deepEqual(await stocks(), [5, 8, 0]);
  const set = (await getLines(db as never, r.id)).find((l) => l.slug === SET)!;
  assert.deepEqual(set.components!.map((c) => [c.slug, c.quantity]), [[BAR, 2], [CHIP, 1]]);
  assert.equal(set.line_cents, 60000, "the bundle's own price");
  assert.deepEqual(await restoreOrder(db as never, r.id, "cancelled"), { restored: true });
  assert.deepEqual(await restoreOrder(db as never, r.id, "expired"), { restored: false });
  assert.deepEqual(await stocks(), [10, 10, 0]);
});

test("reopening an expired order takes the items' stock again, or nothing", async () => {
  const r = await buy([{ slug: SET, quantity: 2 }, { slug: BAR, quantity: 1 }]);
  await restoreOrder(db as never, r.id, "expired");
  await reopenExpiredOrder(db as never, r.id, { releaseAt: null });
  assert.deepEqual(await stocks(), [5, 8, 0]);
  await assert.rejects(reopenExpiredOrder(db as never, r.id, { releaseAt: null }), /not expired any more/);
  await restoreOrder(db as never, r.id, "expired");
  await db.prepare("UPDATE stock SET qty = 1 WHERE slug = ?1").bind(CHIP).run();
  await assert.rejects(reopenExpiredOrder(db as never, r.id, { releaseAt: null }), (e: unknown) => e instanceof StockError && e.code === "unavailable");
  assert.deepEqual(await stocks(), [10, 1, 0]);
});

test("one short item stops the whole order and names the bundle's line", async () => {
  const recorded = async () => (await db.prepare("SELECT COUNT(*) AS n FROM order_line_components").first<{ n: number }>())!.n;
  const before = await recorded();
  await db.prepare("UPDATE stock SET qty = 0 WHERE slug = ?1").bind(CHIP).run();
  await assert.rejects(buy([{ slug: ROUND, quantity: 1 }, { slug: SET, quantity: 1 }]), (e: StockError) => e.code === "unavailable" && e.slug === SET);
  assert.deepEqual(await stocks(), [10, 0, 0]);
  assert.equal(await stockOf(ROUND), 10);
  assert.equal(await recorded(), before);
});

test("a bundle and its item bought at once never oversell", async () => {
  for (let round = 0; round < 3; round++) {
    await db.prepare("UPDATE stock SET qty = 7 WHERE slug = ?1").bind(BAR).run();
    await db.prepare("UPDATE stock SET qty = 10 WHERE slug = ?1").bind(CHIP).run();
    const wanted = Array.from({ length: 16 }, (_, i) => (i % 2 ? BAR : SET));
    const results = await Promise.allSettled(wanted.map((slug) => buy([{ slug, quantity: 1 }])));
    const got = (slug: string) => results.filter((r, i) => r.status === "fulfilled" && wanted[i] === slug).length;
    for (const r of results) if (r.status === "rejected") assert.equal((r.reason as StockError).code, "unavailable");
    assert.equal(await stockOf(BAR), 7 - 2 * got(SET) - got(BAR));
    assert.equal(await stockOf(CHIP), 10 - got(SET));
    assert.ok((await stockOf(BAR)) >= 0 && (await stockOf(BAR)) < 2);
  }
});

test("editing a bundle later never moves the wrong stock", async () => {
  const r = await buy([{ slug: SET, quantity: 2 }]);
  assert.ok((await save(SET, [{ key: ROUND, quantity: 4 }])).ok);
  await restoreOrder(db as never, r.id, "cancelled");
  assert.deepEqual([await stockOf(BAR), await stockOf(CHIP), await stockOf(ROUND)], [10, 10, 10]);
});

test("a bundle edited while the order is written rolls the order back", async () => {
  const meanwhile = new Proxy(db, {
    get(target, prop) {
      if (prop === "batch") return async (list: never[]) => { await db.prepare("UPDATE bundle_items SET quantity = 3 WHERE slug = ?1").bind(BAR).run(); return target.batch(list); };
      const value = Reflect.get(target, prop);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  await assert.rejects(buy([{ slug: SET, quantity: 1 }], createOrderId(), meanwhile), (e: StockError) => e.code === "price_changed");
  assert.deepEqual(await stocks(), [10, 10, 0]);
  await db.batch([bundleGuard(db as never, SET, [{ slug: BAR, quantity: 3, name: "" }, { slug: CHIP, quantity: 1, name: "" }])] as never);
});

test("an unpublished item can't be bundled, and one unpublished later stops the bundle", async () => {
  await db.prepare("UPDATE products SET status = 'draft' WHERE slug = ?1").bind(ROUND).run();
  const refused = await save(SET, [{ key: ROUND, quantity: 1 }]);
  assert.ok(!refused.ok && /is a draft/.test(refused.error), JSON.stringify(refused));
  await db.prepare("UPDATE products SET status = 'draft' WHERE slug = ?1").bind(CHIP).run();
  assert.equal((await readAllStock(db as never))[SET], 0);
  await assert.rejects(buy([{ slug: SET, quantity: 1 }]), (e: StockError) => e.code === "unavailable");
});

test("saving a bundle reports the own stock it set to 0", async () => {
  await db.prepare("UPDATE stock SET qty = 4 WHERE slug = ?1").bind(SET).run();
  assert.deepEqual(await save(SET, items(2, 1)), { ok: true, droppedStock: 4 });
});

test("more of a paid order's bundle line is refused once the bundle changed", async () => {
  const o = await paidSet(1);
  const raise: ChangeInput = { quantities: [{ slug: SET, quantity: 2 }], add: [] };
  assert.ok((await quoteChange(db as never, await order(o.id), raise)).ok);
  await db.prepare("UPDATE products SET status = 'archived' WHERE slug = ?1").bind(CHIP).run();
  const unfit = await quoteChange(db as never, await order(o.id), raise);
  assert.ok(!unfit.ok && /can’t be sold/.test(unfit.error), JSON.stringify(unfit));
  await db.prepare("UPDATE products SET status = 'active' WHERE slug = ?1").bind(CHIP).run();
  assert.ok((await save(SET, [{ key: ROUND, quantity: 1 }])).ok);
  const changed = await quoteChange(db as never, await order(o.id), raise);
  assert.ok(!changed.ok && /has changed/.test(changed.error), JSON.stringify(changed));
});

test("staff editing an order request keeps a kept bundle line's items, and new lines take today's", async () => {
  const r = await buy([{ slug: SET, quantity: 1 }]);
  assert.ok((await save(SET, [{ key: ROUND, quantity: 1 }])).ok);
  // More of it would mean items the bundle no longer holds: refused, and nothing moves.
  await assert.rejects(editReservedOrder(db as never, r.id, [{ slug: SET, quantity: 3 }]), (e: StockError) => e.code === "unavailable" && e.slug === SET);
  await editReservedOrder(db as never, r.id, [{ slug: SET, quantity: 1 }, { slug: ROUND, quantity: 1 }]);
  assert.deepEqual([await stockOf(BAR), await stockOf(CHIP), await stockOf(ROUND)], [8, 9, 9]);
  // Taken off and put back: it is a new line, with today's items.
  await editReservedOrder(db as never, r.id, [{ slug: ROUND, quantity: 1 }]);
  await editReservedOrder(db as never, r.id, [{ slug: SET, quantity: 2 }]);
  assert.deepEqual([await stockOf(BAR), await stockOf(CHIP), await stockOf(ROUND)], [10, 10, 8]);
  await restoreOrder(db as never, r.id, "cancelled");
  assert.equal(await stockOf(ROUND), 10);
});

/** A paid order of bundles. */
async function paidSet(qty = 2) {
  const id = createOrderId();
  await reserveOrder(db as never, { id, lines: [{ slug: SET, quantity: qty }], ...buyer, shipping: { name: "Post", quoteCents: 500 } });
  const r = await ensureInvoice(env(), S, await order(id), { shippingCents: 500, fetchImpl: btc });
  assert.ok(r.ok, JSON.stringify(r));
  const inv = invoices.get(r.invoiceId)!;
  inv.status = "Settled";
  await applyInvoice(env(), S, await order(id), inv);
  return order(id);
}

test("returns and cancelling a paid order put a bundle back as its items", async () => {
  const o = await paidSet(3);
  await save(SET, [{ key: ROUND, quantity: 1 }]);
  await recordReturn(db as never, o.id, { lines: [{ slug: SET, quantity: 1 }], reason: "other", note: "", restock: true, refundCents: 0, author: "owner" });
  assert.deepEqual([await stockOf(BAR), await stockOf(CHIP), await stockOf(ROUND)], [6, 8, 10]);
  const other = await paidSet(2);
  await closeOrder(env(), await order(other.id), "cancelled", true, "owner");
  assert.deepEqual([await stockOf(BAR), await stockOf(CHIP), await stockOf(ROUND)], [6, 8, 10]);
});

test("a changed paid order holds the items, applies them, and dropping the change gives them back", async () => {
  const o = await paidSet(1);
  const ask = async (input: Partial<ChangeInput>) => {
    const full: ChangeInput = { quantities: [], add: [], ...input };
    const q = await quoteChange(db as never, await order(o.id), full);
    assert.ok(q.ok, JSON.stringify(q));
    const r = await createChange(env(), S, await order(o.id), { ...full, author: "owner", notify: false, fetchImpl: btc, expect: { dueCents: q.quote.dueCents, owedCents: q.quote.owedCents, valueCents: q.quote.valueCents, seen: q.quote.seen } });
    assert.ok(r.ok, JSON.stringify(r));
  };
  // One more set and a bar, waiting for the difference: 2 + 1 bars and 1 chip are held.
  await ask({ quantities: [{ slug: SET, quantity: 2 }], add: [{ slug: BAR, quantity: 1 }] });
  assert.deepEqual(await stocks(), [5, 8, 0]);
  assert.deepEqual(await cancelChange(env(), S, o.id, "owner", btc), { ok: true });
  assert.deepEqual(await stocks(), [8, 9, 0]);
  // The same held stock comes back when the invoice for the difference expires unpaid.
  await ask({ quantities: [{ slug: SET, quantity: 2 }], add: [{ slug: BAR, quantity: 1 }] });
  const inv = lastInvoice();
  inv.status = "Expired";
  await applyChangeInvoice(env(), S, (await pendingChange(db as never, o.id))!, inv);
  assert.equal(await pendingChange(db as never, o.id), null);
  assert.deepEqual(await stocks(), [8, 9, 0]);
  // Down to a single bar: applies at once and the set's items go back.
  await ask({ quantities: [{ slug: SET, quantity: 0 }], add: [{ slug: BAR, quantity: 1 }] });
  assert.deepEqual(await stocks(), [9, 10, 0]);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM order_line_components WHERE order_id = ?1").bind(o.id).first<{ n: number }>())!.n, 0);
  // And back to a set, added as a new line.
  await ask({ quantities: [{ slug: BAR, quantity: 0 }], add: [{ slug: SET, quantity: 1 }] });
  const pending = await pendingChange(db as never, o.id);
  if (pending) {
    const inv = invoices.get(pending.invoice_id!)!;
    inv.status = "Settled";
    await applyInvoice(env(), S, await order(o.id), inv);
  }
  assert.deepEqual(await stocks(), [8, 9, 0]);
  assert.equal((await getLines(db as never, o.id))[0]!.components!.length, 2);
});

test("an exchange takes a bundle's items and puts a returned bundle's items back", async () => {
  const o = await paidSet(1);
  await db.prepare("UPDATE orders SET status = 'shipped' WHERE id = ?1").bind(o.id).run();
  const input = { returned: [{ slug: SET, quantity: 1 }], replacement: [{ slug: SET, quantity: 1 }] };
  const q = await quoteExchange(db as never, S, await order(o.id), input);
  assert.ok(q.ok, JSON.stringify(q));
  const r = await createExchange(env(), S, await order(o.id), { ...input, reason: "damaged", note: "", author: "owner", owner: true, expect: { dueCents: q.quote.dueCents, creditCents: q.quote.creditCents, seen: q.quote.seen } });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(await stocks(), [6, 8, 0]);
  const back = (await db.prepare("SELECT id FROM order_returns WHERE order_id = ?1").bind(o.id).first<{ id: number }>())!;
  assert.equal(await receiveExchange(db as never, o.id, back.id, true), true);
  assert.equal(await receiveExchange(db as never, o.id, back.id, true), false);
  assert.deepEqual(await stocks(), [8, 9, 0]);
});

test("an item's stock row stays while an order records it", async () => {
  const r = await buy([{ slug: SET, quantity: 1 }]);
  await save(SET, []);
  await db.prepare("DELETE FROM stock WHERE slug = ?1").bind(CHIP).run();
  assert.equal(await stockOf(CHIP), 9);
  await restoreOrder(db as never, r.id, "cancelled");
  assert.equal(await stockOf(CHIP), 10);
});

test("the product file leaves a bundle's quantity empty and refuses to break a bundle", async () => {
  const products = await loadProducts(db as never);
  const csv = exportCsv(products, await readAllStock(db as never));
  const existing = new Map(products.map((p) => [p.slug, p]));
  const plan = planImport(csv, existing, () => true);
  assert.deepEqual(plan.errors, []);
  assert.equal(plan.products.find((p) => p.slug === SET)!.qty, null);
  const bad = (text: string) => planImport(text, existing, () => true).errors.map((e) => e.message).join(" ");
  assert.match(bad(`handle,kind\n${SET},digital\n`), /is a bundle/);
  assert.match(bad(`handle,preorder_note\n${BAR},March\n`), /part of a bundle/);
  assert.match(bad(`handle,option1_name,option1_value\n${CHIP},Finish,Proof\n`), /part of a bundle/);
  assert.match(planImport(`handle,quantity\n${SET},4\n`, existing, () => true).warnings.join(" "), /no stock of its own/);
});
