// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import { test } from "node:test";
import { htmlToMarkdown } from "../src/core/htmlToMarkdown.ts";
import { renderMarkdown } from "../src/core/markdown.ts";
import { MAX_VARIANTS, type Product } from "../src/core/catalog.ts";
import {
  autoMapping, detectKind, detectSeparator, mapOldPath, normalizeMoney, planProduct, planRedirects, readCustomers, readProducts, readRedirects, readTable, toSlug,
  type Table,
} from "../src/core/shopImport.ts";
import { safeImageUrl } from "../src/lib/importImages.ts";

const table = (text: string) => { const t = readTable(text); assert.ok(!("error" in t), JSON.stringify(t)); return t as Table; };
const none = new Map<string, Product>();
const off = { update: false, publish: false, setStock: false };
const plan = (csv: string, choices = off) => {
  const t = table(csv);
  const map = autoMapping("products", t.header);
  return readProducts(t, map).map((s) => planProduct(s, map, none, {}, choices));
};

const OLD = "Handle,Title,Body (HTML),Vendor,Tags,Published,Status,Option1 Name,Option1 Value,Option2 Name,Option2 Value,Variant SKU,Variant Grams,Variant Price,Variant Compare At Price,Variant Inventory Tracker,Variant Inventory Qty,Image Src,Image Position,SEO Title";

test("a BOM, the older column names, a product over several rows and quoted newlines", () => {
  const csv = `﻿${OLD}\r\nshirt,Shirt,"<p>Soft <b>cotton</b>.</p>\n<ul><li>One</li></ul>",Acme,"Summer, New",true,active,Size,S,Color,Red,SH-S,200,19.00,25.00,shopify,3,https://img.example.com/1.jpg,1,Buy\r\nshirt,,,,,,,,M,,Red,SH-M,200,21.50,10.00,shopify,-2,https://img.example.com/2.jpg,2,\r\nshirt,,,,,,,,,,,,,,,,,https://img.example.com/3.jpg,3,\r\n`;
  assert.equal(detectKind(table(csv).header), "products");
  const [item] = plan(csv);
  assert.equal(item.action, "create", item.reason);
  const p = item.plan!.products[0];
  assert.equal(p.status, "draft", "drafts unless the owner says otherwise");
  assert.equal(p.description, "Soft **cotton**.\n\n- One");
  assert.deepEqual(p.options, [{ name: "Size", values: ["S", "M"] }, { name: "Color", values: ["Red"] }]);
  assert.deepEqual(p.variants!.map((v) => [v.sku, v.priceCents, v.compareAtCents, v.qty]), [["SH-S", 1900, 2500, 3], ["SH-M", 2150, null, 0]]);
  assert.equal(p.weightG, 200);
  assert.deepEqual(p.tags, ["summer", "new"]);
  assert.deepEqual(item.images.map((i) => i.url.slice(-5)), ["1.jpg", "2.jpg", "3.jpg"]);
  assert.equal(plan(csv, { ...off, publish: true })[0].plan!.products[0].status, "active");
});

test("the newer column names, semicolons, decimal commas and a product without options", () => {
  const csv = 'Title;URL handle;Description;Price;Inventory tracker;Inventory quantity;Option1 name;Option1 value;Status;Product image URL;SKU\nMug;mug;"Line one\nline two";12,50;shopify;7;Title;Default Title;Draft;http://img.example.com/a.png;M1\n';
  assert.equal(detectSeparator(csv), ";");
  assert.equal(detectKind(table(csv).header), "products");
  const [item] = plan(csv);
  const p = item.plan!.products[0];
  assert.deepEqual([p.slug, p.priceCents, p.qty, p.options, p.variants, p.description], ["mug", 1250, 7, null, null, "Line one\nline two"]);
  assert.equal(item.images.length, 0);
  assert.ok(item.notes.some((n) => n.includes("https://")));
  assert.ok(item.notes.some((n) => n.includes("SKU")));
});

test("bad rows are skipped with a reason and the good ones go on", () => {
  const many = Array.from({ length: MAX_VARIANTS + 1 }, (_, i) => `big,${i === 0 ? "Big,Size" : ","},v${i},1.00`);
  const csv = ["Handle,Title,Option1 Name,Option1 Value,Variant Price", "ok,Fine,,,3.00", "bad-price,Bad,,,abc", "no-price,None,,,", "gift,Card,,,1.00", ...many].join("\n");
  const by = Object.fromEntries(plan(csv).map((i) => [i.slug, i]));
  assert.equal(by.ok.action, "create");
  assert.match(by["bad-price"].reason, /not a price/);
  assert.match(by["no-price"].reason, /needs a price/);
  assert.match(by.big.reason, new RegExp(`At most ${MAX_VARIANTS} variants|20 values`));
  const gift = plan("Handle,Title,Variant Price,Gift Card\ng,Card,5.00,true\n")[0];
  assert.match(gift.reason, /Gift cards/);
});

test("handles become safe URL names; two that collide are reported", () => {
  assert.equal(toSlug("Crème_Brûlée!"), "creme-brulee");
  assert.equal(toSlug("cart"), "cart-item");
  assert.equal(toSlug("日本"), "");
  const items = plan("Handle,Title,Variant Price\na_b,One,1\na-b,Two,2\n日本,Three,3\n");
  assert.deepEqual(items.map((i) => i.action), ["create", "skip", "skip"]);
});

test("money in other notations", () => {
  assert.deepEqual(["1,234.50", "1.234,50", "€ 12,5", "7", "1,234,567"].map(normalizeMoney), ["1234.50", "1234.50", "12.5", "7", "1234567"]);
  assert.equal(normalizeMoney("1.234"), "1.234", "unclear: left for the planner to refuse");
});

test("HTML with scripts and hostile markup renders as inert text", () => {
  const bad = `<p onclick="x()">Hi<script>alert(1)</script><style>p{}</style><iframe src=//evil.example></iframe><img src=x onerror=alert(2)> <a href="javascript:alert(3)">js</a> <a href="https://example.com/a">ok</a> &lt;script&gt;alert(4)&lt;/script&gt;</p><!-- <script>5</script> -->`;
  const c = htmlToMarkdown(bad);
  assert.equal(c.droppedImages, 1);
  assert.ok(c.droppedActive);
  const html = renderMarkdown(c.markdown);
  assert.doesNotMatch(html, /<script|<iframe|<img|onerror|onclick|javascript:|<style/i);
  assert.match(html, /&lt;script&gt;alert\(4\)/);
  assert.match(html, /href="https:\/\/example.com\/a"/);
  // Unclosed quotes and tags end the text instead of looping.
  const t0 = Date.now();
  htmlToMarkdown('<a href="'.repeat(20_000));
  htmlToMarkdown("<".repeat(100_000));
  htmlToMarkdown("<li><blockquote>".repeat(5000));
  assert.ok(Date.now() - t0 < 3000);
});

test("customers: only an explicit yes is consent; bad and repeated emails are reported", () => {
  const t = table("First Name,Last Name,Email,Accepts Email Marketing,Default Address Address1,Default Address City,Default Address Province Code,Default Address Country Code,Default Address Zip,Phone,Tags,Note\nAda,Lovelace,Ada@Example.com,yes,1 Road,Leeds,,GB,'LS1,'+44 1,vip,hi\nBo,,bo@example.com,no,,,,,,,,\nCy,,cy@example.com,,,,,,,,,\nDee,,ada@example.com,yes,,,,,,,,\nEve,,nope,yes,,,,,,,,\nFay,,,yes,,,,,,,,\n");
  assert.equal(detectKind(t.header), "customers");
  const list = readCustomers(t, autoMapping("customers", t.header));
  assert.deepEqual(list.map((c) => [c.consent, !!c.problem]), [[true, false], [false, false], [false, false], [true, true], [true, true], [true, true]]);
  assert.deepEqual(list[0].address, { name: "Ada Lovelace", phone: "+44 1", country: "GB", city: "Leeds", address: "1 Road", postal_code: "LS1" });
  assert.equal(list[1].address, null);
});

test("redirects: loops, existing ones, live pages and other hosts are refused", () => {
  const t = table("Redirect from,Redirect to\n/products/a,/products/b\n/x,/y\n/y,/x\n/shop/live,/x\n/old,https://evil.example/\n/o2,//evil.example\n/o3,/\\evil.example\n/admin/x,/y\n/kept,/elsewhere\n/back,/kept2\nhttps://old.example.com/pages/about?x=1,https://shop.example.com/pages/company\n/p,javascript:alert(1)\n/collections/c/products/d,/collections/c\n");
  assert.equal(detectKind(t.header), "redirects");
  const items = planRedirects(readRedirects(t, autoMapping("redirects", t.header), "shop.example.com"), new Map([["/kept", "/shop/z"], ["/kept2", "/back"]]), (p) => p === "/shop/live", 100);
  assert.deepEqual(items.map((i) => i.action), ["create", "create", "skip", "skip", "skip", "skip", "skip", "skip", "skip", "skip", "create", "skip", "create"]);
  assert.equal(items[0].to, "/shop/b");
  assert.match(items[2].reason, /circle/);
  assert.match(items[9].reason, /circle/);
  assert.deepEqual([items[10].from, items[10].to], ["/pages/about", "/pages/company"]);
  assert.equal(mapOldPath("/products/Foo%20Bar/"), "/shop/foo-bar");
  assert.match(planRedirects([{ line: 2, from: "/a", to: "/b" }], new Map([["/z", "/y"]]), () => false, 1)[0].reason, /at most/);
});

test("image addresses that could reach something private are refused", () => {
  for (const u of [
    "http://img.example.com/a.png", "https://127.0.0.1/a", "https://2130706433/a", "https://0x7f.1/a", "https://[::1]/a", "https://[fd00::1]/a", "https://localhost/a", "https://localhost./a",
    "https://metadata.google.internal/a", "https://printer.local/a", "https://intranet/a", "https://a.home.arpa/a", "https://user:pw@example.com/a", "https://example.com:8443/a", "data:image/png;base64,AA", "file:///etc/passwd", "nonsense",
  ]) assert.ok("error" in safeImageUrl(u), u);
  assert.ok("url" in safeImageUrl("https://cdn.example.com/a.png?v=2"));
});

test("files that are too big, empty or unterminated are refused", () => {
  assert.ok("error" in readTable(""));
  assert.ok("error" in readTable("a,b\n"));
  assert.ok("error" in readTable('a,b\n"x,1\n'));
  assert.ok("error" in readTable("a\n" + "x".repeat(3_000_001)));
});
