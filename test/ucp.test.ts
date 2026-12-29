// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

// UCP catalog (core/ucp.ts): every response is checked against the spec's own JSON Schemas, pinned in
// test/fixtures/ucp/<version> (copied unchanged from the UCP repository at that tag).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import type { Product } from "../src/core/catalog.ts";
import { getProduct, lookup, MAX_LOOKUP_IDS, profile, search, UCP_VERSION, type Catalog } from "../src/core/ucp.ts";

const DIR = join("test/fixtures/ucp", UCP_VERSION);
const ajv = new (Ajv2020 as any)({ strict: false, allErrors: true });
(addFormats as any)(ajv);
const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : p.endsWith(".json") ? [p] : []; });
for (const f of walk(DIR)) ajv.addSchema(JSON.parse(readFileSync(f, "utf8")));
const valid = (ref: string, data: unknown) => {
  const v = ajv.getSchema(`https://ucp.dev/schemas/${ref}`);
  assert.ok(v, `schema ${ref}`);
  assert.ok(v(data), `${ref}: ${JSON.stringify(v.errors?.slice(0, 3))}`);
};

const SHOP = "https://shop.example.com";
const product = (slug: string, over: Partial<Product> = {}): Product => ({
  slug, name: slug.replace(/-/g, " "), priceCents: 1000, description: "A **fine** thing.", status: "active", sortKey: 0, mintage: null, weightG: null, specs: [], images: [], image: null,
  tags: [], productType: "", seoTitle: "", seoDescription: "", preorderNote: "", depositPct: 0, minQty: 1, qtyStep: 1, maxQty: null, companyOnly: false, vendor: "", compareAtCents: null, costCents: null, barcode: "", options: [], variants: [], minPriceCents: 1000, maxPriceCents: 1000, createdAt: 0, updatedAt: 0, priceUnit: "fiat", unpriced: false, priceSats: null, compareAtSats: null, kind: "physical", downloadDays: 30, downloadLimit: 5, licenseKeys: false, pwyw: null, perBtc: null, ...over,
});
const v = (id: string, options: string[], priceCents: number, sku = "") => ({ id, key: `shirt:${id}`, options, title: options.join(" / "), priceCents, compareAtCents: null, priceSats: null, compareAtSats: null, costCents: null, sku, barcode: "", image: null });
const shirt = product("shirt", {
  productType: "Shirt", tags: ["cotton"], images: ["/site/shirt.webp"], image: "/site/shirt.webp", rating: { avg: 4.25, count: 8 },
  options: [{ name: "Color", values: ["Blue", "Green"] }, { name: "Size", values: ["S", "M", "L"] }],
  variants: [v("aaaaaaa1", ["Blue", "S"], 2000, "SH-BS"), v("aaaaaaa2", ["Blue", "M"], 2000), v("aaaaaaa3", ["Green", "S"], 2200), v("aaaaaaa4", ["Green", "M"], 2200)],
  minPriceCents: 2000, maxPriceCents: 2200,
});
const bar = product("silver-bar", { name: "Silver Bar", priceCents: 5900, compareAtCents: 6500, minPriceCents: 5900, maxPriceCents: 5900, productType: "Bar" });
const draft = product("secret-draft", { name: "Silver Secret", status: "draft" });
const unpriced = product("btc-only", { name: "Silver BTC", priceUnit: "btc", unpriced: true, priceCents: 0 });
const pwyw = product("silver-tip-jar", { name: "Silver Tip Jar", pwyw: { unit: "fiat", min: 100, suggested: 500, max: 10000 } });
const cat: Catalog = {
  products: [shirt, bar, draft, unpriced, pwyw], shopUrl: SHOP, currency: "EUR",
  stock: { shirt: 5, "shirt:aaaaaaa1": 0, "shirt:aaaaaaa2": 3, "shirt:aaaaaaa3": 2, "shirt:aaaaaaa4": 0, "silver-bar": 10, "secret-draft": 5, "btc-only": 5 },
};

test("the profile is a valid business profile advertising only catalog search and lookup", () => {
  const p = profile(SHOP);
  valid("profile.json", p);
  valid("ucp.json#/$defs/business_schema", p.ucp);
  assert.deepEqual(Object.keys(p.ucp.capabilities).sort(), ["dev.ucp.shopping.catalog.lookup", "dev.ucp.shopping.catalog.search"]);
  assert.deepEqual(p.ucp.payment_handlers, {});
  assert.equal(p.ucp.services["dev.ucp.shopping"][0].endpoint, `${SHOP}/ucp`);
});

test("search finds active products only, in minor units of the store currency", () => {
  const r: any = search({ query: "silver" }, cat);
  valid("shopping/catalog_search.json#/$defs/search_response", r);
  assert.deepEqual(r.products.map((p: any) => p.id), ["silver-bar"], "no draft, no BTC product without a rate, no pay what you want");
  const p = r.products[0];
  assert.deepEqual(p.price_range.min, { amount: 5900, currency: "EUR" });
  assert.deepEqual(p.variants[0].list_price, { amount: 6500, currency: "EUR" });
  assert.equal(p.url, `${SHOP}/shop/silver-bar`);
  assert.equal(p.description.plain, "A fine thing.");
  assert.equal(r.pagination.has_next_page, false);
});

test("search: one featured variant per product, the first one that can be bought", () => {
  const r: any = search({ query: "shirt" }, cat);
  valid("shopping/catalog_search.json#/$defs/search_response", r);
  assert.equal(r.products[0].variants.length, 1);
  assert.equal(r.products[0].variants[0].id, "shirt:aaaaaaa2", "Blue/S is sold out");
  assert.deepEqual(r.products[0].rating, { value: 4.3, scale_min: 1, scale_max: 5, count: 8 });
  assert.deepEqual(r.products[0].media, [{ type: "image", url: `${SHOP}/site/shirt.webp` }]);
});

test("search: filters, browse, pagination and bad input", () => {
  let r: any = search({ filters: { categories: ["bar"] } }, cat);
  assert.deepEqual(r.products.map((p: any) => p.id), ["silver-bar"], "browse by category");
  r = search({ filters: { price: { min: 2100, max: 2300 } } }, cat);
  valid("shopping/catalog_search.json#/$defs/search_response", r);
  assert.deepEqual(r.products.map((p: any) => p.id), ["shirt"]);
  assert.equal(r.products[0].variants[0].price.amount, 2200, "the featured variant is inside the price filter");
  r = search({ filters: { price: { max: 100 } }, context: { currency: "USD" } }, cat);
  assert.equal(r.messages?.[0]?.code, "filter_ignored", "a price in another currency is ignored and said so");
  r = search({ filters: { categories: ["shirt", "bar"] }, pagination: { limit: 1 } }, cat);
  valid("shopping/catalog_search.json#/$defs/search_response", r);
  assert.equal(r.products.length, 1);
  assert.equal(r.pagination.has_next_page, true);
  const next: any = search({ filters: { categories: ["shirt", "bar"] }, pagination: { limit: 1, cursor: r.pagination.cursor } }, cat);
  assert.notEqual(next.products[0].id, r.products[0].id);
  assert.equal(next.pagination.has_next_page, false);
  for (const bad of [{}, { query: "" }, { query: 5 }, { filters: [] }, { query: "x", pagination: { limit: 0 } }, { query: "x", pagination: { cursor: "zzz" } }, { filters: { price: { min: 1.5 } } }, null, []])
    assert.ok("bad" in (search(bad, cat) as object), JSON.stringify(bad));
});

test("lookup: product id, variant id and SKU, deduplicated, with inputs on every variant", () => {
  const r: any = lookup({ ids: ["shirt", "shirt:aaaaaaa3", "shirt:aaaaaaa1", "shirt", "silver-bar", "secret-draft", "SH-BS", "nope"] }, cat);
  valid("shopping/catalog_lookup.json#/$defs/lookup_response", r);
  assert.deepEqual(r.products.map((p: any) => p.id), ["shirt", "silver-bar"], "each product once; no draft");
  const ids = r.products[0].variants.map((x: any) => x.id);
  assert.deepEqual(ids, ["shirt:aaaaaaa2", "shirt:aaaaaaa3", "shirt:aaaaaaa1"]);
  assert.deepEqual(r.products[0].variants[0].inputs, [{ id: "shirt", match: "featured" }]);
  assert.deepEqual(r.products[0].variants[1].inputs, [{ id: "shirt:aaaaaaa3", match: "exact" }]);
  assert.deepEqual(r.products[0].variants[2].inputs, [{ id: "shirt:aaaaaaa1", match: "exact" }]);
  assert.deepEqual(r.messages.map((m: any) => m.content), ["secret-draft", "SH-BS", "nope"], "not found, as info; SKUs are not matched");
  assert.ok(!JSON.stringify(r.products).includes("SH-BS"), "and never shown");
  assert.ok(r.messages.every((m: any) => m.type === "info" && m.code === "not_found"));
});

test("lookup by product id under a price filter features a variant inside the range", () => {
  const r: any = lookup({ ids: ["shirt"], filters: { price: { min: 2100 } } }, cat);
  valid("shopping/catalog_lookup.json#/$defs/lookup_response", r);
  assert.deepEqual(r.products[0].variants.map((x: any) => x.id), ["shirt:aaaaaaa3"]);
});

test("lookup: limits and bad input", () => {
  assert.ok("tooLarge" in (lookup({ ids: Array.from({ length: MAX_LOOKUP_IDS + 1 }, (_, i) => `x${i}`) }, cat) as object));
  for (const bad of [{}, { ids: [] }, { ids: "shirt" }, { ids: [1] }]) assert.ok("bad" in (lookup(bad, cat) as object), JSON.stringify(bad));
  const none: any = lookup({ ids: ["nope"] }, cat);
  valid("shopping/catalog_lookup.json#/$defs/lookup_response", none);
  assert.deepEqual(none.products, []);
});

test("product: full detail with effective selections and availability signals", () => {
  let r: any = getProduct({ id: "shirt" }, cat);
  valid("shopping/catalog_lookup.json#/$defs/get_product_response", r);
  assert.deepEqual(r.product.selected, [{ name: "Color", label: "Blue" }, { name: "Size", label: "M" }], "the featured variant's options");
  assert.equal(r.product.variants[0].id, "shirt:aaaaaaa2");

  r = getProduct({ id: "shirt", selected: [{ name: "Color", label: "Green" }] }, cat);
  valid("shopping/catalog_lookup.json#/$defs/get_product_response", r);
  assert.deepEqual(r.product.selected, [{ name: "Color", label: "Green" }]);
  assert.deepEqual(r.product.variants.map((x: any) => x.id), ["shirt:aaaaaaa3", "shirt:aaaaaaa4"], "Green variants, the buyable one first");
  const size = r.product.options.find((o: any) => o.name === "Size").values;
  assert.deepEqual(size, [{ label: "S", exists: true, available: true }, { label: "M", exists: true, available: false }, { label: "L", exists: false, available: false }]);

  r = getProduct({ id: "shirt", selected: [{ name: "Color", label: "Blue" }, { name: "Size", label: "L" }], preferences: ["Color", "Size"] }, cat);
  assert.deepEqual(r.product.selected, [{ name: "Color", label: "Blue" }], "no Blue/L: Size is relaxed first");
  r = getProduct({ id: "shirt", selected: [{ name: "Color", label: "Blue" }, { name: "Size", label: "L" }], preferences: ["Size", "Color"] }, cat);
  assert.deepEqual(r.product.selected, [], "no L at all: both relaxed, Color first, then Size");

  r = getProduct({ id: "shirt:aaaaaaa4" }, cat);
  valid("shopping/catalog_lookup.json#/$defs/get_product_response", r);
  assert.equal(r.product.variants[0].id, "shirt:aaaaaaa4", "a variant id puts that variant first, even sold out");

  r = getProduct({ id: "silver-bar" }, cat);
  valid("shopping/catalog_lookup.json#/$defs/get_product_response", r);
  assert.equal(r.product.selected, undefined);
});

test("product: not found is a business error (HTTP 200 body), drafts included", () => {
  for (const id of ["nope", "secret-draft", "btc-only", "silver-tip-jar"]) {
    const r: any = getProduct({ id }, cat);
    valid("common/types/error_response.json", r);
    assert.equal(r.ucp.status, "error");
    assert.equal(r.messages[0].code, "not_found");
    assert.equal(r.messages[0].severity, "unrecoverable");
  }
  for (const bad of [{}, { id: "" }, { id: "shirt", selected: "Blue" }, { id: "shirt", preferences: [1] }]) assert.ok("bad" in (getProduct(bad, cat) as object), JSON.stringify(bad));
});

test("route: suspended → 503, off or locked → 404, before any database work", async () => {
  const { Hono } = await import("hono");
  const { default: ucp } = await import("../src/routes/ucp.ts");
  const app = (settings: object) => { const a = new Hono<any>(); a.use("*", async (c, next) => { c.set("settings", settings); await next(); }); a.route("/", ucp); return a; };
  const on = { ucp_catalog: 1, storefront_lock: 0 };
  const post = { method: "POST", headers: { "ucp-agent": 'profile="https://agent.example.com/p"', "request-id": "1" }, body: "{}" };
  let r = await app(on).request("/.well-known/ucp", {}, { STORE_SUSPENDED: "1" });
  assert.equal(r.status, 503);
  r = await app(on).request("/ucp/catalog/search", post, { STORE_SUSPENDED: "1" });
  assert.equal(r.status, 503);
  for (const s of [{ ucp_catalog: 0, storefront_lock: 0 }, { ucp_catalog: 1, storefront_lock: 1 }]) {
    assert.equal((await app(s).request("/.well-known/ucp", {}, {})).status, 404);
    assert.equal((await app(s).request("/ucp/catalog/lookup", post, {})).status, 404);
  }
});

test("route: only the UCP calls skip the theme", async () => {
  const { isUcpCall } = await import("../src/routes/ucp.ts");
  assert.ok(isUcpCall("GET", "/.well-known/ucp") && isUcpCall("POST", "/ucp/catalog/search") && isUcpCall("POST", "/ucp/catalog/product"));
  for (const [m, p] of [["GET", "/.well-known/security.txt"], ["GET", "/ucp/catalog/search"], ["POST", "/ucp/catalog/other"], ["GET", "/ucp"], ["POST", "/.well-known/ucp"]])
    assert.ok(!isUcpCall(m, p), `${m} ${p}`);
});
