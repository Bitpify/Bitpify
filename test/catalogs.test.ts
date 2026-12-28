// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** Catalogs (core/catalogView.ts, lib/catalogs.ts): who sees which products at which prices, and that orders agree. */
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { getProduct, getProducts, loadProducts, seedCatalog, withBtcPrices } from "../src/core/catalog.ts";
import { currentCatalog, inCatalog, outsideCatalog, withCatalog, type CatalogItem, type CatalogView } from "../src/core/catalogView.ts";
import { placeOrder } from "../src/core/placeOrder.ts";
import { loadPriceRules } from "../src/core/priceRules.ts";
import { b64url } from "../src/core/seal.ts";
import { editReservedOrder, ensureStockRows } from "../src/core/stock.ts";
import { asCustomer, asStaffFor, catalogView, deleteCatalog, getCatalog, itemsOf, listCatalogs, saveCatalog, saveItems, setCompanyCatalog, targetSlugs } from "../src/lib/catalogs.ts";
import { saveCompany } from "../src/lib/companies.ts";
import { getLines, getOrder } from "../src/lib/orders.ts";
import { initPii } from "../src/lib/pii.ts";
import { applyMigrations } from "./sql.ts";

const BAR = "silver-bar-1oz", ROUND = "silver-round", SECRET = "gold-chip"; // 59.00
const PAIR = (await webcrypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as { publicKey: webcrypto.CryptoKey; privateKey: webcrypto.CryptoKey };
const JWK = await webcrypto.subtle.exportKey("jwk", PAIR.privateKey);
const SEAL = {
  PII_SEAL_PUBLIC_KEY: b64url(new Uint8Array(await webcrypto.subtle.exportKey("raw", PAIR.publicKey))), PII_INDEX_KEY: "test-index-key-0123456789abcdefghijklmnop",
  PII_SEAL_PRIVATE_KEY: JSON.stringify({ kty: "OKP", crv: "X25519", x: JWK.x, d: JWK.d }),
};
let mf: Miniflare;
let db: any;
let normal: Record<string, number>;
const NONE: CatalogItem = { price: null, unit: null, minQty: null, qtyStep: null, maxQty: null };
const make = async (over: Partial<Parameters<typeof saveCatalog>[2]> = {}, items: Record<string, Partial<CatalogItem>> = {}) => {
  const id = (await saveCatalog(db, null, { title: "Wholesale", targets: { kind: "all", ids: [] }, percent: 0, minOrderCents: 0, allowDiscounts: false, ...over }))!;
  await saveItems(db, id, new Map(Object.entries(items).map(([k, v]) => [k, { ...NONE, ...v }])));
  return { id, view: (await catalogView(db, id))! };
};
const seen = async (view: CatalogView | null) => new Map((await withCatalog(view, () => loadProducts(db, { status: "active" }))).map((p) => [p.slug, p]));

before(async () => {
  mf = newMiniflare({ modules: true, script: `export default { async fetch() { return new Response("ok"); } }`, d1Databases: { DB: "catalogs" }, d1Persist: false });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  await seedCatalog(db);
  await ensureStockRows(db);
  await initPii(SEAL as never);
  normal = Object.fromEntries((await loadProducts(db)).map((p) => [p.slug, p.priceCents]));
});
after(() => mf.dispose());
beforeEach(async () => {
  for (const t of ["price_rules", "discounts", "companies", "catalogs"]) await db.prepare(`DELETE FROM ${t}`).run();
  await db.prepare("UPDATE products SET company_only = 0, gift_card = 0, pwyw = 0, kind = 'physical', price_unit = 'fiat', min_qty = 1, qty_step = 1, max_qty = NULL").run();
  await db.prepare("UPDATE products SET company_only = 1 WHERE slug = ?1").bind(SECRET).run();
  await db.prepare("UPDATE stock SET qty = 1000").run();
});

test("a product for companies only does not exist for anyone else", async () => {
  for (const view of [null, (await make({ targets: { kind: "products", ids: [BAR] } })).view]) {
    assert.ok(!(await seen(view)).has(SECRET));
    assert.equal(await withCatalog(view, () => getProduct(db, SECRET)), null);
    assert.equal((await withCatalog(view, () => getProducts(db, [SECRET, BAR]))).size, 1);
  }
  assert.ok((await seen((await make()).view)).has(SECRET), "a catalog of all products has it");
  assert.ok((await seen((await make({ targets: { kind: "products", ids: [SECRET] } })).view)).has(SECRET));
  assert.ok(await getProduct(db, SECRET), "the back office sees it");
  assert.ok(await withCatalog(null, () => outsideCatalog(() => getProduct(db, SECRET))));
});

test("a catalog shows its products, at its prices, and the lowest price follows", async () => {
  const { view } = await make({ targets: { kind: "products", ids: [BAR, ROUND] }, percent: 25 }, { [ROUND]: { price: 1234, unit: "fiat" } });
  const shop = await seen(view);
  assert.deepEqual([...shop.keys()].sort(), [BAR, ROUND].sort());
  assert.equal(shop.get(BAR)!.priceCents, normal[BAR] - Math.floor(normal[BAR] / 4));
  assert.deepEqual([shop.get(ROUND)!.priceCents, shop.get(ROUND)!.minPriceCents, shop.get(ROUND)!.maxPriceCents], [1234, 1234, 1234]);
  assert.equal((await seen(null)).get(BAR)!.priceCents, normal[BAR], "nobody else sees it");
  assert.equal(currentCatalog(), null);
});

test("a price can be above the normal one, and the public “was” price is not shown next to it", async () => {
  await db.prepare("UPDATE products SET compare_at_cents = 9900 WHERE slug = ?1").bind(BAR).run();
  const { view } = await make({}, { [BAR]: { price: 7000, unit: "fiat" } });
  const p = (await seen(view)).get(BAR)!;
  assert.deepEqual([p.priceCents, p.compareAtCents], [7000, null]);
  assert.equal((await seen(null)).get(BAR)!.compareAtCents, 9900);
  await db.prepare("UPDATE products SET compare_at_cents = NULL WHERE slug = ?1").bind(BAR).run();
});

test("prices in BTC stay in BTC; a price from before the product changed its unit does not count", async () => {
  const { view } = await make({ percent: 10 }, { [ROUND]: { price: 5000, unit: "btc" } });
  const p = (await getProduct(db, BAR))!, r = (await getProduct(db, ROUND))!;
  Object.assign(p, { priceUnit: "btc", priceSats: 100_000, compareAtSats: 200_000 });
  Object.assign(r, { priceUnit: "btc", priceSats: 100_000 });
  await withBtcPrices(withCatalog(view, () => inCatalog([p, r])), 60_000);
  assert.deepEqual([p.priceSats, p.priceCents, p.compareAtSats, p.compareAtCents], [90_000, 5400, null, null]);
  assert.equal(r.priceSats, 5000);
  assert.equal((await seen(view)).get(ROUND)!.priceCents, normal[ROUND] - Math.floor(normal[ROUND] / 10), "in the store currency again: the percentage, not 5000");
});

test("gift cards and pay-what-you-want items keep their price", async () => {
  await db.prepare("UPDATE products SET kind = 'digital', gift_card = 1 WHERE slug = ?1").bind(BAR).run();
  await db.prepare("UPDATE products SET pwyw = 1 WHERE slug = ?1").bind(ROUND).run();
  const shop = await seen((await make({ percent: 50 }, { [BAR]: { price: 1, unit: "fiat" }, [ROUND]: { price: 1, unit: "fiat" } })).view);
  assert.deepEqual([shop.get(BAR)!.priceCents, shop.get(ROUND)!.priceCents], [normal[BAR], normal[ROUND]]);
});

test("quantities: the catalog's own, and the product's where it has none", async () => {
  await db.prepare("UPDATE products SET min_qty = 6, max_qty = 60 WHERE slug = ?1").bind(BAR).run();
  const p = (await seen((await make({}, { [BAR]: { minQty: 24, qtyStep: 12 } })).view)).get(BAR)!;
  assert.deepEqual([p.minQty, p.qtyStep, p.maxQty], [24, 12, 60]);
});

test("collections: hidden ones count, unreadable targets match nothing", async () => {
  await db.prepare("INSERT OR REPLACE INTO collections (handle, title, status, created_at, updated_at) VALUES ('trade', 'Trade', 'draft', 0, 0)").run();
  await db.prepare("INSERT OR IGNORE INTO collection_products (handle, product_slug, position) VALUES ('trade', ?1, 0)").bind(SECRET).run();
  assert.deepEqual([...(await targetSlugs(db, { kind: "collections", ids: ["trade"] }))!], [SECRET]);
  const { id } = await make();
  await db.prepare("UPDATE catalogs SET targets = 'nonsense' WHERE id = ?1").bind(id).run();
  assert.equal((await seen(await catalogView(db, id))).size, 0);
});

test("price rules: a catalog's own are for its buyers, the others only where it lets them in", async () => {
  const closed = await make(), open = await make({ allowDiscounts: true });
  const add = (title: string, catalog: number | null) => db.prepare("INSERT INTO price_rules (title, value_kind, tiers, catalog_id, created_at, updated_at) VALUES (?1, 'percent', '[{\"qty\":1,\"value\":10}]', ?2, 0, 0)").bind(title, catalog).run();
  await add("Everyone", null); await add("Trade", closed.id);
  const titles = async (view: CatalogView | null) => (await withCatalog(view, () => loadPriceRules(db))).map((r) => r.title);
  assert.deepEqual([await titles(null), await titles(closed.view), await titles(open.view)], [["Everyone"], ["Trade"], ["Everyone"]]);
  assert.deepEqual((await loadPriceRules(db)).map((r) => r.title), ["Everyone"], "nor at the counter");
});

let orders = 0;
async function place(view: CatalogView | null, lines: object[], extra: object = {}) {
  const co = view ? { id: await companyWith(view.id), name: "Acme Example", vatId: "" } : null;
  await db.prepare("INSERT OR IGNORE INTO cms_customers(id, email, password_hash, email_verified_at, created_at, updated_at) VALUES ('ann', 'ann-idx', 'x', 1, 0, 0)").run();
  const res = await withCatalog(view, () => placeOrder({
    request: new Request("http://shop.test/api/orders", {
      method: "POST", headers: { Origin: "http://shop.test", "Content-Type": "application/json" },
      body: JSON.stringify({
        lines, acks: { payInvoicedAmount: true, readPayPage: true }, turnstileToken: "", website: "", ...extra,
        buyer: { name: "Ann", email: `ann${++orders}@example.com`, country: "Portugal", address: "1 Example Street", city: "Lisbon", postalCode: "1100-001", phone: "+351000000" },
      }),
    }),
    env: { DB: db, ...SEAL, PUBLIC_URL: "https://shop.example.com", ORDER_LINK_SECRET: "test_order_link_secret_0123456789abcdef" } as never,
    skipTurnstile: true, fetchImpl: (async () => new Response("missing", { status: 404 })) as typeof fetch, autoInvoice: false, ipLimitPerHour: 1000, customer: { id: "ann", verified: true }, company: co,
  }));
  return { status: res.status, body: (await res.json()) as any };
}
const companyWith = async (catalog: number) => { const id = await saveCompany(db, null, { name: "Acme Example", vatId: "", phone: "", note: "", billingEmail: "" }); await setCompanyCatalog(db, id, catalog); return id; };

test("the order is made at the catalog's prices, and staff change it at those too", async () => {
  const { view } = await make({ targets: { kind: "products", ids: [BAR] } }, { [BAR]: { price: 4000, unit: "fiat" }, [ROUND]: { price: 2500, unit: "fiat" } });
  const r = await place(view, [{ slug: BAR, qty: 2 }]);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const o = (await getOrder(db, r.body.orderId))!;
  assert.deepEqual([o.subtotal_cents, (await getLines(db, o.id))[0].unit_price_cents], [8000, 4000]);
  // An item outside the catalog: staff may add it, at the catalog's price for it.
  await asStaffFor(db, o.company_id, () => editReservedOrder(db, o.id, [{ slug: BAR, quantity: 3 }, { slug: ROUND, quantity: 1 }]));
  assert.equal((await getOrder(db, o.id))!.subtotal_cents, 14_500);
  assert.equal((await getOrder(db, (await place(null, [{ slug: BAR, qty: 1 }])).body.orderId))!.subtotal_cents, normal[BAR]);
});

test("checkout refuses what is not in the catalog, under its minimum, on a plan, or with a code", async () => {
  await db.prepare("INSERT INTO discounts (code, title, method, type, value_kind, value, starts_at, created_at, updated_at) VALUES ('SAVE10', 'Save', 'code', 'order', 'percent', 10, 0, 0, 0)").run();
  const { view } = await make({ targets: { kind: "products", ids: [BAR] }, minOrderCents: 20_000 }, { [BAR]: { price: 5000, unit: "fiat" } });
  assert.deepEqual((await place(view, [{ slug: ROUND, qty: 9 }])).body.field, "lines.slug");
  const short = await place(view, [{ slug: BAR, qty: 3 }]);
  assert.deepEqual([short.status, short.body.field, short.body.minOrderCents], [400, "lines.total", 20_000]);
  assert.equal((await place(view, [{ slug: BAR, qty: 4, plan: 1 }])).body.field, "lines.plan");
  const code = await place(view, [{ slug: BAR, qty: 4 }], { discountCodes: ["SAVE10"] });
  assert.deepEqual([code.body.field, /company’s prices/.test(code.body.message)], ["discountCode", true]);
  assert.equal((await place(view, [{ slug: BAR, qty: 4 }])).status, 201);
  const open = await make({ allowDiscounts: true }, { [BAR]: { price: 5000, unit: "fiat" } });
  const ok = await place(open.view, [{ slug: BAR, qty: 4 }], { discountCodes: ["SAVE10"] });
  assert.equal((await getOrder(db, ok.body.orderId))!.discount_cents, 2000);
});

test("a saved cart is priced as its owner sees it", async () => {
  const { id } = await make({ percent: 50 });
  const co = await companyWith(id);
  await db.prepare("INSERT OR IGNORE INTO cms_customers(id, email, password_hash, email_verified_at, created_at, updated_at) VALUES ('ann', 'ann-idx', 'x', 1, 0, 0)").run();
  await db.prepare("INSERT INTO company_members (customer_id, company_id, created_at) VALUES ('ann', ?1, 0)").bind(co).run();
  const price = (who: string | null) => asCustomer(db, who, async () => (await getProduct(db, BAR))!.priceCents);
  assert.deepEqual([await price("ann"), await price("someone"), await price(null)], [normal[BAR] / 2, normal[BAR], normal[BAR]]);
});

test("a catalog in use is not deleted; its items and rules go with it", async () => {
  const { id } = await make({}, { [BAR]: { price: 4000, unit: "fiat" } });
  const co = await companyWith(id);
  await db.prepare("INSERT INTO price_rules (title, value_kind, tiers, catalog_id, created_at, updated_at) VALUES ('T', 'percent', '[]', ?1, 0, 0)").bind(id).run();
  assert.deepEqual((await listCatalogs(db)).map((x) => [x.companies, x.own]), [[1, 1]]);
  assert.equal(await deleteCatalog(db, id), false);
  await setCompanyCatalog(db, co, 999);
  assert.equal((await listCatalogs(db))[0].companies, 1, "an unknown catalog changes nothing");
  await setCompanyCatalog(db, co, null);
  assert.equal(await deleteCatalog(db, id), true);
  assert.deepEqual([await getCatalog(db, id), (await itemsOf(db, id)).size, (await db.prepare("SELECT COUNT(*) AS n FROM price_rules").first()).n], [null, 0, 0]);
});
