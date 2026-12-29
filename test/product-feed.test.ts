// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

// The product feed (core/productFeed.ts). What the route refuses (off, password, suspension) is checked in test/run.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Product } from "../src/core/catalog.ts";
import { feedId, gtin, productFeed, xmlText, type FeedInput } from "../src/core/productFeed.ts";

const SHOP = "https://shop.example.com";
const product = (slug: string, over: Partial<Product> = {}): Product => ({
  slug, name: slug, priceCents: 5900, description: "A **fine** thing.", status: "active", sortKey: 0, mintage: null, weightG: null, specs: [], images: ["/site/a.webp"], image: "/site/a.webp",
  tags: [], productType: "", seoTitle: "", seoDescription: "", preorderNote: "", depositPct: 0, minQty: 1, qtyStep: 1, maxQty: null, companyOnly: false, vendor: "", compareAtCents: null, costCents: null, barcode: "", options: [], variants: [], minPriceCents: 5900, maxPriceCents: 5900, createdAt: 0, updatedAt: 0, priceUnit: "fiat", unpriced: false, priceSats: null, compareAtSats: null, kind: "physical", downloadDays: 30, downloadLimit: 5, licenseKeys: false, pwyw: null, perBtc: null, ...over,
});
const feed = (products: Product[], stock: FeedInput["stock"] = {}) =>
  productFeed({ products, stock, shopUrl: SHOP, currency: "EUR", storeName: "Example <Mint>", storeDescription: "Coins & bars" });
const ids = (xml: string) => [...xml.matchAll(/<g:id>([^<]*)<\/g:id>/g)].map((m) => m[1]);

test("an item has absolute links, a price in the store currency and real availability", () => {
  const xml = feed([product("silver-bar", { name: "Silver Bar", vendor: "Example", productType: "Bar", images: ["/site/a.webp", "media:products/silver-bar/0123456789abcdef.webp"] })], { "silver-bar": 3 });
  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<rss version="2\.0" xmlns:g="/);
  for (const part of [
    "<g:id>silver-bar</g:id>", "<title>Silver Bar</title>", "<description>A fine thing.</description>",
    `<link>${SHOP}/shop/silver-bar</link>`, `<g:image_link>${SHOP}/site/a.webp</g:image_link>`,
    `<g:additional_image_link>${SHOP}/media/products/silver-bar/0123456789abcdef.webp</g:additional_image_link>`,
    "<g:availability>in_stock</g:availability>", "<g:price>59.00 EUR</g:price>", "<g:brand>Example</g:brand>", "<g:product_type>Bar</g:product_type>",
  ]) assert.ok(xml.includes(part), part);
  assert.ok(!xml.includes("sale_price") && !xml.includes("item_group_id"));
});

test("sold out, no stock row and pre-order are said as they are; a struck-through price makes a sale price", () => {
  const xml = feed([
    product("gone"), product("unknown"), product("early", { preorderNote: "Ships in March" }),
    product("early-gone", { preorderNote: "Ships in March" }), product("cheap", { priceCents: 4000, compareAtCents: 5000 }),
  ], { gone: 0, early: 5, "early-gone": 0, cheap: 1 });
  assert.deepEqual([...xml.matchAll(/<g:availability>([a-z_]+)</g)].map((m) => m[1]), ["out_of_stock", "out_of_stock", "preorder", "out_of_stock", "in_stock"]);
  assert.match(xml, /<g:price>50\.00 EUR<\/g:price>\n {6}<g:sale_price>40\.00 EUR<\/g:sale_price>/);
});

test("drafts, archived, pictureless, unpriced, pay-what-you-want and gift card products are left out", () => {
  const xml = feed([
    product("ok"), product("draft", { status: "draft" }), product("old", { status: "archived" }), product("bare", { images: [], image: null }),
    product("no-rate", { priceUnit: "btc", unpriced: true, priceCents: 0 }), product("jar", { pwyw: { unit: "fiat", min: 100, suggested: null, max: 1000 } }),
    product("card", { kind: "digital", giftCard: true }),
  ]);
  assert.deepEqual(ids(xml), ["ok"]);
});

test("each variant is its own item, grouped, linking to itself", () => {
  const v = (id: string, options: string[], priceCents: number, barcode = "") => ({ id, key: `shirt:${id}`, options, title: options.join(" / "), priceCents, compareAtCents: null, priceSats: null, compareAtSats: null, costCents: null, sku: "INTERNAL-1", barcode, image: null });
  const xml = feed([product("shirt", { options: [{ name: "Colour", values: ["Blue"] }, { name: "Size", values: ["S", "M"] }], variants: [v("aaaaaaa1", ["Blue", "S"], 2000, "4006381333931"), v("aaaaaaa2", ["Blue", "M"], 2200, "12345")] })], { "shirt:aaaaaaa1": 1 });
  assert.deepEqual(ids(xml), ["shirt:aaaaaaa1", "shirt:aaaaaaa2"]);
  assert.ok(xml.includes(`<link>${SHOP}/shop/shirt?variant=aaaaaaa2</link>`) && xml.includes("<title>shirt - Blue / M</title>"));
  assert.ok(xml.includes("<g:item_group_id>shirt</g:item_group_id>") && xml.includes("<g:color>Blue</g:color>") && xml.includes("<g:size>M</g:size>"));
  assert.equal([...xml.matchAll(/<g:gtin>/g)].length, 1, "only a real GTIN");
  assert.ok(!xml.includes("INTERNAL-1"), "SKUs can be internal codes");
});

test("text is escaped for XML and characters XML cannot hold are removed", () => {
  assert.equal(xmlText(`a<b>&"c"'d'\u0000\u000b￿\uD800e`), "a&lt;b&gt;&amp;&quot;c&quot;&apos;d&apos;e");
  assert.equal(xmlText("ok \u{1F600}\n"), "ok \u{1F600}\n");
  const xml = feed([product("x", { name: `</title><g:price>1 "&`, vendor: "<b>" })]);
  assert.ok(xml.includes("<title>&lt;/title&gt;&lt;g:price&gt;1 &quot;&amp;</title>"));
  assert.ok(xml.includes("<title>Example &lt;Mint&gt;</title>") && xml.includes("<description>Coins &amp; bars</description>") && !xml.includes("<b>"));
});

test("long ids are shortened without colliding, and GTIN check digits are checked", () => {
  const a = `${"a".repeat(70)}-one`, b = `${"a".repeat(70)}-two`;
  assert.ok(feedId(a).length <= 50 && feedId(a) !== feedId(b));
  assert.equal(feedId("short"), "short");
  assert.equal(gtin("4006381333931"), "4006381333931");
  assert.equal(gtin("4006381333932"), null);
  assert.equal(gtin("ABC"), null);
});

test("off, password protected and suspended answer without reading the catalog", async () => {
  const { Hono } = await import("hono");
  const { default: route } = await import("../src/routes/productFeed.ts");
  const ask = (settings: object, env: object = {}) => {
    const app = new Hono<any>();
    app.use("*", async (c, next) => { c.set("settings", settings); await next(); });
    app.route("/", route);
    // No database in env: reading anything would throw.
    return app.request("/product-feed.xml", {}, env);
  };
  assert.equal((await ask({ product_feed: 0, storefront_lock: 0 })).status, 404);
  assert.equal((await ask({ product_feed: 1, storefront_lock: 1 })).status, 404);
  for (const on of [0, 1]) {
    const res = await ask({ product_feed: on, storefront_lock: 0 }, { STORE_SUSPENDED: "1" });
    assert.equal(res.status, 503);
    assert.equal(res.headers.get("cache-control"), "no-store");
  }
});
