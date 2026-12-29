// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { applyMigrations } from "./sql.ts";
import { applyPlan, csvLine, exportCsv, parseCsv, planImport, MAX_CSV_ROWS } from "../src/core/productCsv.ts";
import { loadProducts, getProduct, MAX_VARIANTS, type Product } from "../src/core/catalog.ts";
import { readAllStock } from "../src/core/stock.ts";

const none = () => false;
const empty = new Map<string, Product>();
const H = "handle,title,status,description,type,tags,specs,price,sku,quantity,weight_g,mintage,position,images,option1_name,option1_value,option2_name,option2_value\r\n";

test("CSV text: quotes, doubled quotes, embedded newlines, CRLF/LF/BOM, empty cells", () => {
  assert.deepEqual(parseCsv('a,b,c\r\n1,"x, y",3\n"he said ""hi""","line1\nline2",\n'), [["a", "b", "c"], ["1", "x, y", "3"], ['he said "hi"', "line1\nline2", ""]]);
  assert.deepEqual(parseCsv("﻿a,b\r\n\r\n,\r\n"), [["a", "b"], ["", ""]]);
  assert.deepEqual(parseCsv('"",x'), [["", "x"]]);
  assert.throws(() => parseCsv('a,"never closed'), /never closed/);
});

test("export guards formulas; import undoes the guard", () => {
  assert.equal(csvLine(["=1+1", "-5 off", "plain", 'q"uote']), `'=1+1,'-5 off,plain,"q""uote"`);
  const plan = planImport(H + `bar,Bar,,"'- first bullet",,,,10.00,,,,,,,,,,\r\n`, empty, none);
  assert.deepEqual(plan.errors, []);
  assert.equal(plan.products[0].description, "- first bullet");
});

test("a new simple product: defaults, parsing and normalisation", () => {
  const plan = planImport(H + `Silver-Bar,  Silver   bar ,active,"Line 1\n\nLine 2",Bar,"Silver, 1 OZ, silver","Metal: Silver\nWeight: 31 g",€59.5,,12,31,21,3,/images/a.png|/images/a.png,,,,\r\n`, empty, none);
  assert.deepEqual(plan.errors, []);
  const p = plan.products[0];
  assert.deepEqual([p.slug, p.name, p.status, p.priceCents, p.qty, p.weightG, p.mintage, p.sortKey], ["silver-bar", "Silver bar", "active", 5950, 12, 31, 21, 3]);
  assert.deepEqual(p.tags, ["silver", "1 oz"]);
  assert.deepEqual(p.specs, [{ label: "Metal", value: "Silver" }, { label: "Weight", value: "31 g" }]);
  assert.deepEqual(p.images, ["/images/a.png"]);
  assert.equal(p.description, "Line 1\n\nLine 2");
  assert.equal(plan.created, 1);
  const draft = planImport(H + `x,X,,,,,,1.00,,,,,,,,,,\r\n`, empty, none);
  assert.equal(draft.products[0].status, "draft", "new products start as drafts");
});

test("every problem is reported with its line, and nothing is planned from a bad file", () => {
  const plan = planImport(H
    + `ok-one,Fine,,,,,,5.00,,,,,,,,,,\r\n`
    + `Bad Handle!,Title,,,,,,5.00,,,,,,,,,,\r\n`
    + `no-title,,,,,,,5.00,,,,,,,,,,\r\n`
    + `bad-price,T,,,,,,five,,,,,,,,,,\r\n`
    + `bad-status,T,live,,,,,5.00,,,,,,,,,,\r\n`
    + `bad-qty,T,,,,,,5.00,,-3,,,,,,,,\r\n`
    + `bad-mint,T,,,,,,5.00,,,,0,,,,,,\r\n`
    + `bad-spec,T,,,,,"no colon here",5.00,,,,,,,,,,\r\n`
    + `bad-img,T,,,,,,5.00,,,,,,https://evil.example/a.png,,,,\r\n`
    + `bad-img2,T,,,,,,5.00,,,,,,/../etc/passwd,,,,\r\n`
    + `cart,Reserved,,,,,,5.00,,,,,,,,,,\r\n`, empty, none);
  const byLine = new Map(plan.errors.map((e) => [e.line, e.message]));
  assert.deepEqual([...byLine.keys()].sort((a, b) => a - b), [3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  assert.match(byLine.get(3)!, /not a valid handle/);
  assert.match(byLine.get(4)!, /needs a title/);
  assert.match(byLine.get(5)!, /not a price/);
  assert.match(byLine.get(6)!, /Status must be/);
  assert.match(byLine.get(7)!, /Quantity/);
  assert.match(byLine.get(8)!, /Edition size/);
  assert.match(byLine.get(9)!, /Specs/);
  assert.match(byLine.get(10)!, /not downloaded|site path/);
  assert.match(byLine.get(11)!, /site path/);
  assert.match(byLine.get(12)!, /not a valid handle/, "a reserved URL name");
});

test("uploaded photos must exist; other media refs and remote URLs never pass", () => {
  const ref = "media:products/silver-bar/0123456789abcdef.jpg";
  const row = (img: string) => H + `silver-bar,T,,,,,,5.00,,,,,,"${img}",,,,\r\n`;
  assert.deepEqual(planImport(row(ref), empty, (r) => r === ref).errors, []);
  assert.equal(planImport(row(ref), empty, none).errors.length, 1);
  assert.equal(planImport(row("media:../../secret"), empty, () => true).errors.length, 1);
  assert.equal(planImport(row("javascript:alert(1)"), empty, () => true).errors.length, 1);
  assert.equal(planImport(row(Array.from({ length: 13 }, (_, i) => `/i/${i}.png`).join("|")), empty, none).errors.length, 1);
});

test("variants: option values, prices, duplicates and limits", () => {
  const ok = planImport(H + `chip,Chip,,,,,,25.00,P,5,,,,,Finish,Proof,Size,1 oz\r\nchip,,,,,,,28.00,M,8,,,,,Finish,Matte,Size,1 oz\r\nchip,,,,,,,,H,0,,,,,Finish,Proof,Size,2 oz\r\n`, empty, none);
  assert.deepEqual(ok.errors, []);
  const p = ok.products[0];
  assert.deepEqual(p.options, [{ name: "Finish", values: ["Proof", "Matte"] }, { name: "Size", values: ["1 oz", "2 oz"] }]);
  assert.deepEqual(p.variants!.map((v) => [v.options.join("/"), v.priceCents, v.sku, v.qty]), [["Proof/1 oz", 2500, "P", 5], ["Matte/1 oz", 2800, "M", 8], ["Proof/2 oz", 2500, "H", 0]]);
  const rowOf = (o: Record<string, string>) => H.trim().split(",").map((c) => o[c] ?? "").join(",") + "\r\n";
  const dup = planImport(H + rowOf({ handle: "c", title: "C", price: "1.00", option1_name: "Finish", option1_value: "A" }) + rowOf({ handle: "c", price: "1.00", option1_name: "Finish", option1_value: "a" }), empty, none);
  assert.match(dup.errors[0].message, /appears twice/);
  const missing = planImport(H + `c,C,,,,,,1.00,,,,,,,Finish,A,Size,1\r\nc,,,,,,,1.00,,,,,,,Finish,B,Size,\r\n`, empty, none);
  assert.match(missing.errors[0].message, /value for each option/);
  const flat = planImport(H + `c,C,,,,,,1.00,,,,,,,,,,\r\nc,,,,,,,2.00,,,,,,,,,,\r\n`, empty, none);
  assert.match(flat.errors[0].message, /more than one row/);
  const bigRows = (n: number, value: (i: number) => [string, string]) => H + Array.from({ length: n }, (_, i) => `big,${i ? "" : "Big"},,,,,,1.00,,,,,,,N,${value(i)[0]},M,${value(i)[1]}`).join("\r\n") + "\r\n";
  const many = planImport(bigRows(MAX_VARIANTS + 1, (i) => [`v${i % 100}`, `w${Math.floor(i / 100)}`]), empty, none);
  assert.ok(many.errors.some((e) => e.message.includes(`At most ${MAX_VARIANTS} variants`)));
  const long = planImport(bigRows(101, (i) => [`v${i}`, "w"]), empty, none);
  assert.ok(long.errors.some((e) => /At most 100 values per option/.test(e.message)));
});

test("file-level limits and a missing handle column", () => {
  assert.match(planImport("title,price\r\nx,1\r\n", empty, none).errors[0].message, /handle/);
  assert.match(planImport("", empty, none).errors[0].message, /empty/);
  assert.match(planImport("handle,title,price\r\n", empty, none).errors[0].message, /no product rows/);
  const tooMany = "handle,title,price\r\n" + Array.from({ length: MAX_CSV_ROWS + 1 }, (_, i) => `p${i},T,1.00`).join("\r\n");
  assert.match(planImport(tooMany, empty, none).errors[0].message, /At most 2000 rows/);
  assert.match(planImport("handle,title,price\r\n" + "x".repeat(1_100_000), empty, none).errors[0].message, /larger than/);
  assert.deepEqual(planImport("handle,title,price,colour\r\na,A,1.00,red\r\n", empty, none).warnings, ["Ignored columns: colour."]);
});

// ── Against a real in-memory database ──
let mf: Miniflare;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;
before(async () => {
  mf = newMiniflare({ modules: true, script: `export default { async fetch() { return new Response("ok"); } }`, d1Databases: { DB: "csv-unit" }, d1Persist: false });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
});
after(async () => { await mf.dispose(); });

async function run(csv: string) {
  const existing = new Map((await loadProducts(db)).map((p) => [p.slug, p]));
  const plan = planImport(csv, existing, none);
  assert.deepEqual(plan.errors, [], JSON.stringify(plan.errors));
  return applyPlan(db, plan, existing, await readAllStock(db));
}

test("import creates products, variants and stock; export then re-import changes nothing", async () => {
  const res = await run(H
    + `bar,Bar,active,"Desc, with comma",Bar,"silver",Metal: Silver,59.00,,10,31,21,2,,,,,\r\n`
    + `chip,Chip,active,Chips,Chip,,,25.00,P,5,,,1,,Finish,Proof,,\r\n`
    + `chip,,,,,,,28.00,M,8,,,,,Finish,Matte,,\r\n`);
  assert.deepEqual([res.created, res.updated, res.failed, res.stockConflicts], [2, 0, [], []]);
  const chip = (await getProduct(db, "chip"))!;
  assert.deepEqual(chip.variants.map((v) => [v.title, v.priceCents, v.sku]), [["Proof", 2500, "P"], ["Matte", 2800, "M"]]);
  assert.equal(chip.status, "active");
  const stock = await readAllStock(db);
  assert.equal(stock.bar, 10);
  assert.deepEqual(chip.variants.map((v) => stock[v.key]), [5, 8]);

  const csv = exportCsv(await loadProducts(db), stock);
  const before = JSON.stringify(await loadProducts(db));
  const again = await run(csv);
  assert.deepEqual([again.created, again.updated, again.failed, again.stockConflicts], [0, 2, [], []]);
  assert.equal(JSON.stringify(await loadProducts(db)).replace(/"updatedAt":\d+/g, ""), before.replace(/"updatedAt":\d+/g, ""), "a round trip keeps variant ids and every field");
  assert.deepEqual(await readAllStock(db), stock);
});

test("updates touch only the columns in the file; empty title and price keep their values", async () => {
  await run("handle,description\r\nbar,New words\r\n");
  let bar = (await getProduct(db, "bar"))!;
  assert.deepEqual([bar.description, bar.name, bar.priceCents, bar.status, bar.weightG], ["New words", "Bar", 5900, "active", 31]);
  await run("handle,title,price,weight_g,tags\r\nbar,,,,\r\n");
  bar = (await getProduct(db, "bar"))!;
  assert.deepEqual([bar.name, bar.priceCents, bar.weightG, bar.tags], ["Bar", 5900, null, []], "present empty cells clear optional fields, not title or price");
});

test("variants missing from the file are removed, others keep their id and stock", async () => {
  const before = (await getProduct(db, "chip"))!;
  const keepId = before.variants.find((v) => v.title === "Proof")!.id;
  const plan = planImport(H + `chip,Chip,,,,,,25.00,P2,9,,,,,Finish,Proof,,\r\n`, new Map([["chip", before]]), none);
  assert.equal(plan.removedVariants, 1);
  await applyPlan(db, plan, new Map([["chip", before]]), await readAllStock(db));
  const after = (await getProduct(db, "chip"))!;
  assert.deepEqual(after.variants.map((v) => [v.id, v.sku]), [[keepId, "P2"]]);
  const stock = await readAllStock(db);
  assert.equal(stock[`chip:${keepId}`], 9);
  assert.equal(Object.keys(stock).filter((k) => k.startsWith("chip:")).length, 1, "the removed variant's stock row is gone");
});

test("a quantity changed by a checkout after the plan is not overwritten", async () => {
  const existing = new Map((await loadProducts(db)).map((p) => [p.slug, p]));
  const plan = planImport("handle,quantity\r\nbar,50\r\n", existing, none);
  const seen = await readAllStock(db);
  await db.prepare("UPDATE stock SET qty = qty - 1 WHERE slug = 'bar'").run(); // a checkout reserves one
  const res = await applyPlan(db, plan, existing, seen);
  assert.deepEqual(res.stockConflicts, ["bar"]);
  assert.equal((await readAllStock(db)).bar, 9, "the buyer's reservation stands");
});

test("a handle that already exists as an order-referenced variant keeps a zero stock row", async () => {
  const chip = (await getProduct(db, "chip"))!;
  const v = chip.variants[0];
  await db.prepare("INSERT INTO orders(id, status, currency, total_cents, buyer_name, buyer_email, buyer_country) VALUES ('EXM-20261121-2a2b0001', 'paid', 'EUR', 100, 'B', 'b@example.com', 'UA')").run();
  await db.prepare("INSERT INTO order_lines(order_id, slug, quantity, unit_price_cents, line_cents) VALUES ('EXM-20261121-2a2b0001', ?, 1, 100, 100)").bind(v.key).run();
  const plan = planImport(H + `chip,Chip,,,,,,25.00,N,1,,,,,Finish,Other,,\r\n`, new Map([["chip", chip]]), none);
  await applyPlan(db, plan, new Map([["chip", chip]]), await readAllStock(db));
  assert.equal((await readAllStock(db))[v.key], 0, "kept for the order, emptied");
});

test("edition_size is the column name and the old mintage name still imports", () => {
  const head = (name: string) => `handle,title,status,price,quantity,${name}\r\n`;
  for (const name of ["edition_size", "mintage"]) {
    const plan = planImport(head(name) + "limited-print,Limited print,active,20,5,250\r\n", empty, none);
    assert.deepEqual(plan.errors, [], name);
    assert.equal(plan.products[0].mintage, 250, name);
    assert.equal(plan.warnings.length, 0, `${name} is not reported as an ignored column`);
  }
  assert.ok(exportCsv([], {}).split("\r\n")[0].split(",").includes("edition_size"));
});

test("seo_title and seo_description import, export and round-trip; absent columns leave them alone", async () => {
  await run("handle,title,price,seo_title,seo_description\r\nseo-bar,Seo bar,5.00,  Great   bar ,\"A bar, for search.\"\r\n");
  let p = (await getProduct(db, "seo-bar"))!;
  assert.deepEqual([p.seoTitle, p.seoDescription], ["Great bar", "A bar, for search."]);
  const csv = exportCsv(await loadProducts(db), await readAllStock(db));
  assert.ok(csv.split("\r\n")[0].endsWith("preorder_note,vendor,compare_at_price,cost_per_item,barcode,kind,publish_at,deposit_percent,min_quantity,case_size,max_quantity,company_only,variant_cost"));
  assert.ok(csv.includes("Great bar") && csv.includes("A bar, for search."));
  await run("handle,description\r\nseo-bar,Only the description\r\n");
  p = (await getProduct(db, "seo-bar"))!;
  assert.deepEqual([p.seoTitle, p.seoDescription, p.description], ["Great bar", "A bar, for search.", "Only the description"]);
  await run("handle,seo_title\r\nseo-bar,\r\n");
  assert.equal((await getProduct(db, "seo-bar"))!.seoTitle, "", "an empty cell clears it");
  const long = planImport(`handle,title,price,seo_title\r\nx,X,1.00,${"a".repeat(200)}\r\n`, empty, none);
  assert.equal(long.products[0].seoTitle!.length, 70);
});

test("preorder_note imports, exports and clears", async () => {
  await run("handle,title,price,preorder_note\r\npre-bar,Pre bar,5.00,  Ships   in May \r\n");
  assert.equal((await getProduct(db, "pre-bar"))!.preorderNote, "Ships in May");
  const csv = exportCsv(await loadProducts(db), await readAllStock(db));
  assert.ok(csv.split("\r\n")[0].endsWith("vendor,compare_at_price,cost_per_item,barcode,kind,publish_at,deposit_percent,min_quantity,case_size,max_quantity,company_only,variant_cost") && csv.includes("Ships in May"));
  await run("handle,preorder_note\r\npre-bar,\r\n");
  assert.equal((await getProduct(db, "pre-bar"))!.preorderNote, "");
});

test("vendor imports, exports and clears", async () => {
  await run("handle,title,price,vendor\r\nven-bar,Ven bar,5.00,  Example   Mint \r\n");
  assert.equal((await getProduct(db, "ven-bar"))!.vendor, "Example Mint");
  const csv = exportCsv(await loadProducts(db), await readAllStock(db));
  assert.ok(csv.split("\r\n")[0].includes("vendor") && csv.includes("Example Mint"));
  await run("handle,title\r\nven-bar,Ven bar renamed\r\n");
  assert.equal((await getProduct(db, "ven-bar"))!.vendor, "Example Mint", "an absent column leaves it alone");
  await run("handle,vendor\r\nven-bar,\r\n");
  assert.equal((await getProduct(db, "ven-bar"))!.vendor, "");
});

test("compare-at price, cost and barcode import, export and validate", async () => {
  await run("handle,title,price,compare_at_price,cost_per_item,barcode\r\nprice-bar,Price bar,80.00,100.00,60.00,4006-381 333931\r\n");
  let p = (await getProduct(db, "price-bar"))!;
  assert.equal(p.compareAtCents, 10000);
  assert.equal(p.costCents, 6000);
  assert.equal(p.barcode, "4006381333931");
  const csv = await exportCsv(await loadProducts(db), await readAllStock(db));
  assert.ok(csv.includes("100.00") && csv.includes("60.00") && csv.includes("4006381333931"));
  await run("handle,title,price\r\nprice-bar,Price bar,80.00\r\n");
  p = (await getProduct(db, "price-bar"))!;
  assert.equal(p.compareAtCents, 10000, "absent columns leave the values alone");
  await run("handle,compare_at_price,cost_per_item,barcode\r\nprice-bar,,,\r\n");
  p = (await getProduct(db, "price-bar"))!;
  assert.deepEqual([p.compareAtCents, p.costCents, p.barcode], [null, null, ""]);
  const plan = planImport("handle,title,price,compare_at_price\r\nbad-bar,Bad,80.00,70.00\r\n", empty, none);
  assert.ok(plan.errors.some((e) => /higher than the price/.test(e.message)));
});

test("kind imports, exports and validates (digital products)", async () => {
  await run("handle,title,price,kind\r\ndl-book,Download book,5.00,Digital\r\n");
  assert.equal((await getProduct(db, "dl-book"))!.kind, "digital");
  const csv = exportCsv(await loadProducts(db), await readAllStock(db));
  assert.ok(csv.split("\r\n").some((l) => l.startsWith("dl-book,") && l.endsWith(",digital,,,,,,,")));
  await run("handle,title\r\ndl-book,Download book 2\r\n");
  assert.equal((await getProduct(db, "dl-book"))!.kind, "digital", "an absent column leaves it alone");
  await run("handle,kind\r\ndl-book,\r\n");
  assert.equal((await getProduct(db, "dl-book"))!.kind, "physical", "an empty cell is physical");
  const bad = planImport("handle,title,price,kind\r\nx,X,1.00,ebook\r\n", empty, none);
  assert.match(bad.errors.map((e) => e.message).join(" "), /physical or digital/);
});
