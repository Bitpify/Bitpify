// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { test } from "node:test";
import assert from "node:assert/strict";
import { breadcrumbLd, organizationLd, productLd, productSeo, websiteLd } from "../src/core/seo";
import type { Product } from "../src/core/catalog";

const base = {
  slug: "bar", name: "Silver bar", description: "\nFirst line of text.\nSecond.", seoTitle: "", seoDescription: "", productType: "Bar",
  variants: [], minQty: 1, qtyStep: 1, maxQty: null, minPriceCents: 1999, maxPriceCents: 1999,
} as unknown as Product;

test("productSeo uses the merchant's text, else the name and the first non-empty line", () => {
  assert.deepEqual(productSeo(base, "fallback"), { title: "Silver bar", description: "First line of text." });
  assert.deepEqual(productSeo({ ...base, seoTitle: "Buy it", seoDescription: "Custom." }, "f"), { title: "Buy it", description: "Custom." });
  assert.equal(productSeo({ ...base, description: "" }, "fallback").description, "fallback");
});

test("productLd: one price is an Offer, a range an AggregateOffer; stock sets availability", () => {
  const one = productLd(base, { url: "https://x.example/shop/bar", currency: "EUR", inStock: true, description: "d" }) as any;
  assert.equal(one["@type"], "Product");
  assert.equal(one.offers["@type"], "Offer");
  assert.equal(one.offers.price, "19.99");
  assert.equal(one.offers.availability, "https://schema.org/InStock");
  assert.equal(one.sku, "bar");
  const range = productLd({ ...base, minPriceCents: 1000, maxPriceCents: 2500, variants: [{ sku: "A" }, { sku: "B" }] as any }, { url: "u", currency: "EUR", inStock: false, description: "d", image: "https://x.example/i.png" }) as any;
  assert.equal(range.offers["@type"], "AggregateOffer");
  assert.equal(range.offers.lowPrice, "10.00");
  assert.equal(range.offers.highPrice, "25.00");
  assert.equal(range.offers.availability, "https://schema.org/OutOfStock");
  assert.deepEqual(range.image, ["https://x.example/i.png"]);
  assert.equal(range.sku, undefined);
});

test("breadcrumb, organization and website data", () => {
  const b = breadcrumbLd([{ name: "Home", url: "https://x.example" }, { name: "Shop", url: "https://x.example/shop" }]) as any;
  assert.equal(b.itemListElement[1].position, 2);
  assert.equal(organizationLd({ name: "S", url: "https://x.example" }).name, "S");
  assert.match((websiteLd({ name: "S", url: "https://x.example" }) as any).potentialAction.target, /search\?q=\{search_term_string\}$/);
});

test("a pre-order product is offered as PreOrder, and sold out wins over it", () => {
  const pre = { ...base, preorderNote: "Ships in March" } as unknown as Product;
  const o = (p: Product, inStock: boolean) => (productLd(p, { url: "https://x.example/shop/bar", currency: "EUR", inStock, description: "d" }) as any).offers.availability;
  assert.equal(o(pre, true), "https://schema.org/PreOrder");
  assert.equal(o(pre, false), "https://schema.org/OutOfStock");
  assert.equal(o(base, true), "https://schema.org/InStock");
});
