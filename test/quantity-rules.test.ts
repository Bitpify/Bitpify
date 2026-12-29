// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** Quantity rules (core/quantityRules.ts): the numbers, what checkout refuses, and what the shop shows as in stock. */
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { getProduct, loadProducts, seedCatalog } from "../src/core/catalog.ts";
import { LIMITS } from "../src/core/orderLimits.ts";
import { packedOf } from "../src/core/packedVariants.ts";
import { placeOrder } from "../src/core/placeOrder.ts";
import { applyPlan, exportCsv, planImport } from "../src/core/productCsv.ts";
import { productFeed } from "../src/core/productFeed.ts";
import { fitQuantity, fitsRule, hasQuantityRule, NO_RULE, quantityError, quantityRule, settingError } from "../src/core/quantityRules.ts";
import { b64url } from "../src/core/seal.ts";
import { productLd } from "../src/core/seo.ts";
import { createOrderId, ensureStockRows, readAllStock, readShopStock, reserveOrder } from "../src/core/stock.ts";
import { initPii, orderSealKeys } from "../src/lib/pii.ts";
import { applyMigrations } from "./sql.ts";

const SLUG = "silver-bar-1oz";
const PAIR = (await webcrypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as { publicKey: webcrypto.CryptoKey; privateKey: webcrypto.CryptoKey };
const JWK = await webcrypto.subtle.exportKey("jwk", PAIR.privateKey);
const SEAL = { PII_SEAL_PRIVATE_KEY: JSON.stringify({ kty: "OKP", crv: "X25519", x: JWK.x, d: JWK.d }), PII_SEAL_PUBLIC_KEY: b64url(new Uint8Array(await webcrypto.subtle.exportKey("raw", PAIR.publicKey))), PII_INDEX_KEY: "test-index-key-0123456789abcdefghijklmnop" };
let mf: Miniflare;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;
let orders = 0;
const env = () => ({ DB: db, ...SEAL, PUBLIC_URL: "https://shop.example.com", ORDER_LINK_SECRET: "test_order_link_secret_0123456789abcdef" }) as never;

const set = (min: number, step: number, max: number | null) => db.prepare("UPDATE products SET min_qty = ?2, qty_step = ?3, max_qty = ?4 WHERE slug = ?1").bind(SLUG, min, step, max).run();
const stock = (qty: number, backorder: string | null = null) => db.prepare("UPDATE stock SET qty = ?2, backorder_date = ?3 WHERE slug = ?1").bind(SLUG, qty, backorder).run();

async function place(lines: object[]) {
  const res = await placeOrder({
    request: new Request("http://shop.test/api/orders", {
      method: "POST",
      headers: { Origin: "http://shop.test", "Content-Type": "application/json" },
      body: JSON.stringify({
        lines, acks: { payInvoicedAmount: true, readPayPage: true }, turnstileToken: "", website: "",
        buyer: { name: "Test Buyer", email: `buyer${++orders}@example.com`, country: "Portugal", address: "1 Example Street", city: "Lisbon", postalCode: "1100-001", phone: "+351000000" },
      }),
    }),
    env: env(), skipTurnstile: true, fetchImpl: (async () => new Response("missing", { status: 404 })) as typeof fetch, customer: null, autoInvoice: false, ipLimitPerHour: 1000,
  });
  return { status: res.status, body: (await res.json()) as any };
}

before(async () => {
  mf = newMiniflare({ modules: true, script: `export default { async fetch() { return new Response("ok"); } }`, d1Databases: { DB: "quantity-rules" }, d1Persist: false });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  await seedCatalog(db as never);
  await ensureStockRows(db as never);
  await initPii(SEAL as never);
});
after(() => mf.dispose());
beforeEach(async () => {
  await set(1, 1, null);
  await stock(1000);
});

test("a rule in numbers: every bound is a multiple of the case size", () => {
  assert.deepEqual(quantityRule(NO_RULE), { min: 1, step: 1, max: LIMITS.maxPerPiece });
  assert.deepEqual(quantityRule({ minQty: 1, qtyStep: 12, maxQty: null }), { min: 12, step: 12, max: 12 }, "a case above the shop's limit can still be ordered once");
  assert.deepEqual(quantityRule({ minQty: 4, qtyStep: 2, maxQty: null }), { min: 4, step: 2, max: 10 });
  assert.deepEqual(quantityRule({ minQty: 1, qtyStep: 4, maxQty: null }), { min: 4, step: 4, max: 8 }, "the shop's limit of 10 holds two cases of 4");
  assert.deepEqual(quantityRule({ minQty: 24, qtyStep: 12, maxQty: 600 }), { min: 24, step: 12, max: 600 });
  assert.equal(quantityRule({ minQty: 1, qtyStep: 1, maxQty: 5000, giftCard: true }).max, 200, "one code is made per gift card");
  assert.ok(!hasQuantityRule(NO_RULE) && hasQuantityRule({ ...NO_RULE, maxQty: 50 }));
});

test("license keys turned on after a large minimum: the item can still be bought", () => {
  const r = quantityRule({ minQty: 300, qtyStep: 12, maxQty: null, licenseKeys: true });
  assert.deepEqual(r, { min: 192, step: 12, max: 192 });
  assert.deepEqual(quantityRule({ minQty: 500, qtyStep: 500, maxQty: null, giftCard: true }), { min: 200, step: 200, max: 200 });
});

test("fitting a quantity: up to the next case, down to what is left", () => {
  const r = { min: 24, step: 12, max: 120 };
  assert.deepEqual([1, 24, 25, 500].map((n) => fitQuantity(r, n)), [24, 24, 36, 120]);
  assert.deepEqual([fitQuantity(r, 60, 40), fitQuantity(r, 60, 23), fitQuantity(r, 60, 0)], [36, 0, 0]);
  assert.deepEqual([12, 24, 30, 132].map((n) => fitsRule(r, n)), [false, true, false, false]);
  assert.equal(quantityError(r, 13), "This item is sold in cases of 12. The smallest order is 24.");
  assert.equal(quantityError(r, 12), "The smallest order of this item is 24.");
  assert.equal(quantityError(r, 132), "You can order at most 120 of this item.");
});

test("settings that can't work are refused", () => {
  assert.equal(settingError({ minQty: 24, qtyStep: 12, maxQty: 120 }, {}), null);
  assert.equal(settingError(NO_RULE, {}), null);
  assert.match(settingError({ minQty: 10, qtyStep: 12, maxQty: null }, {})!, /multiple of the case size/);
  assert.match(settingError({ minQty: 1, qtyStep: 12, maxQty: 50 }, {})!, /maximum quantity must be a multiple/);
  assert.match(settingError({ minQty: 24, qtyStep: 12, maxQty: 12 }, {})!, /below the smallest order/);
  for (const bad of [0, -1, 1.5, NaN, 10_001]) {
    assert.ok(settingError({ minQty: bad, qtyStep: 1, maxQty: null }, {}) && settingError({ minQty: 1, qtyStep: bad, maxQty: null }, {}) && settingError({ minQty: 1, qtyStep: 1, maxQty: bad }, {}), String(bad));
  }
  assert.match(settingError({ minQty: 1, qtyStep: 1, maxQty: 500 }, { licenseKeys: true })!, /from 1 to 200/);
});

test("checkout refuses what the rule doesn't allow, says why, and holds no stock", async () => {
  await set(24, 12, 120);
  for (const qty of [1, 12, 25, 132]) {
    const r = await place([{ slug: SLUG, qty }]);
    assert.equal(r.status, 400, String(qty));
    assert.deepEqual([r.body.field, r.body.slug, r.body.rule], ["lines.qty", SLUG, { min: 24, step: 12, max: 120 }]);
    assert.ok(r.body.message);
  }
  assert.equal((await readAllStock(db as never))[SLUG], 1000);
  assert.equal((await place([{ slug: SLUG, qty: 36 }])).status, 201);
  assert.equal((await readAllStock(db as never))[SLUG], 964);
});

test("without a rule the shop's own limit holds, and a product's maximum can go past it", async () => {
  assert.equal((await place([{ slug: SLUG, qty: LIMITS.maxPerPiece }])).status, 201);
  assert.equal((await place([{ slug: SLUG, qty: LIMITS.maxPerPiece + 1 }])).status, 400);
  await set(1, 1, 500);
  assert.equal((await place([{ slug: SLUG, qty: 500 }])).status, 201, "more than the 200 a line could hold before");
  assert.equal((await place([{ slug: SLUG, qty: 501 }])).status, 400);
  assert.equal((await place([{ slug: SLUG, qty: 10_001 }])).status, 400);
});

test("lines of the same item with other add-ons count together", async () => {
  await set(6, 6, 60);
  await db.prepare("UPDATE products SET addons = ?2 WHERE slug = ?1").bind(SLUG, JSON.stringify([{ id: "aaaa1111", kind: "check", name: "Gift box", help: "", required: false, price: 300, max: 0, choices: [] }])).run();
  const box = "aaaa1111";
  try {
    assert.equal((await place([{ slug: SLUG, qty: 4 }, { slug: SLUG, qty: 2, addons: { [box]: true } }])).status, 201);
    assert.equal((await place([{ slug: SLUG, qty: 4 }, { slug: SLUG, qty: 1, addons: { [box]: true } }])).status, 400);
  } finally {
    await db.prepare("UPDATE products SET addons = '[]' WHERE slug = ?1").bind(SLUG).run();
  }
});

test("staff orders may be for any quantity", async () => {
  await set(24, 12, 120);
  await reserveOrder(db as never, { id: createOrderId(), lines: [{ slug: SLUG, quantity: 5 }], buyerName: "Test Buyer", buyerEmail: "staff@example.com", buyerCountry: "Portugal", status: "reserved", seal: orderSealKeys() } as never);
  assert.equal((await readAllStock(db as never))[SLUG], 995);
});

test("fewer left than the smallest order reads as sold out, unless the item takes backorders", async () => {
  await set(24, 12, 120);
  const shop = async () => (await readShopStock(db as never, await loadProducts(db as never))).bySlug[SLUG];
  await stock(24);
  assert.equal(await shop(), 24);
  await stock(23);
  assert.equal(await shop(), 0);
  await stock(23, "2099-01-01");
  assert.equal(await shop(), 23);
});

test("packed page data, structured data and the product feed carry the rule", async () => {
  const plain = (await getProduct(db as never, SLUG))!;
  assert.equal(packedOf([plain], {}, {}).packed![SLUG].rule, undefined, "nothing is added for a product without a rule");
  await set(24, 12, 120);
  const p = (await getProduct(db as never, SLUG))!;
  assert.deepEqual(packedOf([p], {}, {}).packed![SLUG].rule, { min: 24, step: 12, max: 120 });
  const o = { url: "u", currency: "EUR", inStock: true, description: "d" };
  assert.deepEqual((productLd(p, o) as any).offers.eligibleQuantity, { "@type": "QuantitativeValue", minValue: 24 });
  assert.equal((productLd(plain, o) as any).offers.eligibleQuantity, undefined);
  const feed = (x: typeof p) => productFeed({ products: [{ ...x, image: "/images/a.webp", images: ["/images/a.webp"], compareAtCents: 7000 }], stock: { [SLUG]: 100 }, shopUrl: "https://shop.example.com", currency: "EUR", storeName: "S", storeDescription: "" });
  assert.ok(feed(plain).includes("<g:sale_price>59.00 EUR<"));
  assert.ok(feed(p).includes("<g:price>1680.00 EUR<") && feed(p).includes("<g:sale_price>1416.00 EUR<") && feed(p).includes("× 24</title>"), "priced as the smallest order");
});

test("the product CSV imports, exports, checks and leaves alone", async () => {
  const run = async (csv: string) => {
    const existing = new Map((await loadProducts(db as never)).map((p) => [p.slug, p]));
    const plan = planImport(csv, existing, () => true);
    await applyPlan(db as never, plan, existing, await readAllStock(db as never));
    return plan;
  };
  const rule = async (slug: string) => { const p = (await getProduct(db as never, slug))!; return [p.minQty, p.qtyStep, p.maxQty]; };
  await run("handle,title,price,min_quantity,case_size,max_quantity\r\ncase-bar,Case bar,5.00,24,12,240\r\nany-bar,Any bar,5.00,,,\r\n");
  assert.deepEqual([await rule("case-bar"), await rule("any-bar")], [[24, 12, 240], [1, 1, null]]);
  assert.ok(exportCsv(await loadProducts(db as never), await readAllStock(db as never)).split("\r\n").some((l) => l.startsWith("case-bar,") && l.endsWith(",24,12,240,,")));
  await run("handle,title\r\ncase-bar,Renamed\r\n");
  assert.deepEqual(await rule("case-bar"), [24, 12, 240], "absent columns change nothing");
  await run("handle,max_quantity\r\ncase-bar,\r\n");
  assert.deepEqual(await rule("case-bar"), [24, 12, null], "an empty cell clears that one");
  const bad = await run("handle,case_size\r\ncase-bar,7\r\n");
  assert.ok(bad.errors.some((e) => /multiple of the case size/.test(e.message)), JSON.stringify(bad.errors));
  assert.deepEqual(await rule("case-bar"), [24, 12, null]);
});
