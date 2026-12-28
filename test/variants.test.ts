// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { runInNewContext } from "node:vm";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { applyMigrations } from "./sql.ts";
import { getProduct, getProducts, loadProducts, MAX_VARIANTS, type ProductOption } from "../src/core/catalog.ts";
import { COMPACT_ABOVE, packedOf } from "../src/core/packedVariants.ts";
import { applyPlan, exportCsv, planImport } from "../src/core/productCsv.ts";
import { createOrderId, readAllStock, reserveOrder } from "../src/core/stock.ts";
import { comboCount, filterVariants, optionStatements, planOptions, skuFrom, stockSet, variantUpdate } from "../src/core/variants.ts";

let mf: Miniflare;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;
const values = (p: string, n: number) => Array.from({ length: n }, (_, i) => `${p}${i + 1}`);
const OPTIONS: ProductOption[] = [{ name: "Size", values: values("S", 10) }, { name: "Color", values: values("C", 10) }, { name: "Finish", values: values("F", 5) }];
const insert = (slug: string) => db.prepare("INSERT INTO products (slug, name, price_cents, status, created_at, updated_at) VALUES (?1, ?1, 1000, 'active', 0, 0)").bind(slug).run();
const save = async (slug: string, options: ProductOption[]) => {
  const p = (await getProduct(db, slug))!;
  const plan = planOptions(options, p.variants);
  await db.batch(optionStatements(db, slug, options, plan, p.priceCents));
  return plan;
};

before(async () => {
  mf = newMiniflare({ modules: true, script: `export default { async fetch() { return new Response("ok"); } }`, d1Databases: { DB: "variants-unit" }, d1Persist: false });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  await insert("big");
});
after(async () => { await mf.dispose(); });

test(`a product at the limit of ${MAX_VARIANTS}: create, edit, buy one, remove some`, async () => {
  assert.equal(MAX_VARIANTS, 500);
  assert.equal(comboCount(OPTIONS), 500);
  assert.throws(() => planOptions([{ name: "a", values: values("a", 100) }, { name: "b", values: values("b", 100) }, { name: "c", values: values("c", 100) }], []), RangeError);
  assert.equal((await save("big", OPTIONS)).add.length, 500);
  let p = (await getProduct(db, "big"))!;
  assert.equal(p.variants.length, 500);
  assert.deepEqual(p.variants[0].options, ["S1", "C1", "F1"]);
  assert.equal(Object.keys(await readAllStock(db)).filter((k) => k.startsWith("big:")).length, 500);

  await db.batch([variantUpdate(db, "big", p.variants.map((v, i) => ({ id: v.id, priceCents: 1000 + i, compareAtCents: i ? null : 5000, sku: `SKU-${i}`, barcode: "", image: null, costCents: i === 1 ? 700 : null })))]);
  const counts = p.variants.map((v) => ({ slug: v.key, qty: 7, was: 0 }));
  // One count moved since the form was shown: it stays, the others are written.
  await db.prepare("UPDATE stock SET qty = 3 WHERE slug = ?1").bind(counts[1].slug).run();
  assert.equal((await stockSet(db, counts).all()).results.length, 499);
  p = (await getProduct(db, "big"))!;
  assert.deepEqual([p.variants[499].priceCents, p.variants[499].sku, p.variants[0].compareAtCents, p.minPriceCents, p.maxPriceCents], [1499, "SKU-499", 5000, 1000, 1499]);

  const bought = p.variants[250];
  const order = await reserveOrder(db, { id: createOrderId(), lines: [{ slug: bought.key, quantity: 2 }], buyerName: "Test Buyer", buyerEmail: "buyer@example.com", buyerCountry: "DE" });
  assert.equal(order.totalCents, 2 * bought.priceCents);
  assert.equal((await readAllStock(db))[bought.key], 5);
  assert.equal(filterVariants(p.variants, "s3 c1 f5").length, 2, "S3 with C1 and C10");
  assert.equal(filterVariants(p.variants, "sku-250")[0].id, bought.id);
  assert.equal(skuFrom("bar-{1}-{3}-{n}", ["Big one", "x", "f/5"], 7), "bar-BIGONE-F5-007");

  // Dropping a finish removes its variants; a kept one keeps its id, and an ordered one keeps its stock row.
  const fewer = [OPTIONS[0], OPTIONS[1], { name: "Finish", values: OPTIONS[2].values.filter((v) => v !== bought.options[2]) }];
  const plan = await save("big", fewer);
  assert.deepEqual([plan.keep.length, plan.add.length, plan.remove.length], [400, 0, 100]);
  const stock = await readAllStock(db);
  assert.equal(stock[bought.key], 0, "kept for the order, with nothing to sell");
  assert.equal(Object.keys(stock).filter((k) => k.startsWith("big:")).length, 401);
  await save("big", OPTIONS);
});

test("export and import again at the limit", async () => {
  const all = new Map((await loadProducts(db)).map((p) => [p.slug, p]));
  const stock = await readAllStock(db);
  const csv = exportCsv([all.get("big")!], stock);
  const plan = planImport(csv.replace(/,1001\.00|,10\.01,/g, ",12.34,"), all, () => false);
  assert.deepEqual(plan.errors, []);
  assert.equal(plan.products[0].variants!.length, 500);
  assert.equal(plan.removedVariants, 0);
  const res = await applyPlan(db, plan, all, stock);
  assert.deepEqual([res.updated, res.failed, res.stockConflicts], [1, [], []]);
  const after = (await getProduct(db, "big"))!;
  assert.deepEqual(after.variants.map((v) => v.id).sort(), all.get("big")!.variants.map((v) => v.id).sort(), "same variants");
  // As a new product in an empty shop: every row becomes a variant.
  const fresh = planImport(csv.replaceAll("\nbig,", "\ncopy,"), new Map(), () => false);
  assert.deepEqual([fresh.errors, fresh.products[0].variants!.length], [[], 500]);
  assert.equal((await applyPlan(db, fresh, new Map(), {})).created, 1);
  assert.equal((await getProduct(db, "copy"))!.variants.length, 500);
  const over = planImport(csv + "big,,,,,,,1.00,,1,,,,,Size,S11,Color,C1,Finish,F1\r\n", all, () => false);
  assert.match(over.errors[0].message, /At most 500 variants/);
});

test("more than 100 products with options load: the slugs travel as one parameter", async () => {
  for (let i = 0; i < 105; i++) {
    await insert(`p${i}`);
    await save(`p${i}`, [{ name: "Size", values: ["S", "M"] }]);
  }
  assert.ok((await loadProducts(db)).filter((p) => p.variants.length).length >= 105);
  assert.equal((await getProducts(db, Array.from({ length: 105 }, (_, i) => `p${i}`))).size, 105);
});

test("a long product's variants are packed for the page, and shop.js unpacks the same items", async () => {
  const p = (await getProduct(db, "big"))!;
  assert.ok(p.variants.length > COMPACT_ABOVE);
  p.preorderNote = "March";
  p.variants[1].priceSats = 5000;
  const stock = { [p.variants[0].key]: 4 };
  const backorder = { [p.variants[2].key]: "2027-03-01" };
  const { packed } = packedOf([p], stock, backorder);
  const js = readFileSync("public/js/shop.js", "utf8");
  const source = js.slice(js.indexOf("  function unpack(d)"), js.indexOf("  unpack(DATA);"));
  const data = runInNewContext(`${source}; unpack(input)`, { input: JSON.parse(JSON.stringify({ packed, products: {} })) });
  const items = JSON.parse(JSON.stringify(data.products));
  assert.equal(Object.keys(items).length, 500);
  assert.deepEqual(items[p.variants[0].key], { name: "big", variant: "S1 / C1 / F1", options: ["S1", "C1", "F1"], product: "big", priceCents: p.variants[0].priceCents, image: "", stock: 4, ...(p.variants[0].compareAtCents ? { wasCents: p.variants[0].compareAtCents } : {}), preorder: "March" });
  assert.equal(items[p.variants[1].key].priceSats, 5000);
  assert.deepEqual([items[p.variants[2].key].backorder, items[p.variants[2].key].stock], ["2027-03-01", null]);
  assert.ok(JSON.stringify(packed).length < 500 * 45, "about 30 bytes a variant");
});
