// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import { test } from "node:test";
import { normalize, queryTerms, score, searchStore } from "../src/core/search.ts";
import type { Product } from "../src/core/catalog.ts";
import type { Article, Page } from "../src/core/content.ts";
import type { Collection } from "../src/core/collections.ts";

const product = (slug: string, name: string, extra: Partial<Product> = {}): Product => ({
  slug, name, priceCents: 1000, description: "", status: "active", sortKey: 0, mintage: null, weightG: null, specs: [], images: [], image: null,
  tags: [], productType: "", seoTitle: "", seoDescription: "", preorderNote: "", depositPct: 0, minQty: 1, qtyStep: 1, maxQty: null, companyOnly: false, vendor: "", compareAtCents: null, costCents: null, barcode: "", options: [], variants: [], minPriceCents: 1000, maxPriceCents: 1000, createdAt: 0, updatedAt: 0, priceUnit: "fiat", unpriced: false, priceSats: null, compareAtSats: null, kind: "physical", downloadDays: 30, downloadLimit: 5, licenseKeys: false, pwyw: null, perBtc: null, ...extra,
});

const bar = product("silver-bar-1oz", "Silver Bar 1 oz", { sortKey: 2, description: "Fine silver, .999, minted in Switzerland.", specs: [{ label: "Metal", value: "Silver 999" }], tags: ["silver"], productType: "Bar" });
const chip = product("gold-chip", "Gold Poker Chip", { sortKey: 1, description: "A casino chip with a gold inlay.", tags: ["casino"], productType: "Chip" });
const ingot = product("legacy-vault", "Legacy Vault Ingot", {
  sortKey: 3, description: "Hand-poured.", variants: [{ id: "a", key: "legacy-vault:a", options: ["Proof"], title: "Proof", priceCents: 1, sku: "LV-PRF-01", image: null, compareAtCents: null, priceSats: null, compareAtSats: null, costCents: null, barcode: "" }],
});

test("normalize folds case, accents and punctuation", () => {
  assert.equal(normalize("  Pièce d'OR — 1/10 oz! "), "piece d or 1 10 oz");
  assert.equal(normalize("Монета Біткоїн"), "монета біткоін", "Cyrillic keeps its letters; only marks go");
});

test("queries become at most 8 distinct words", () => {
  assert.deepEqual(queryTerms("Gold gold  CHIP"), ["gold", "chip"]);
  assert.deepEqual(queryTerms("   ...   "), []);
  assert.equal(queryTerms("a b c d e f g h i j k").length, 8);
  assert.ok(queryTerms("x".repeat(500))[0].length <= 100);
});

test("every word must match; whole words beat prefixes beat substrings", () => {
  assert.equal(score([{ text: "Gold Poker Chip", weight: 1 }], ["gold", "silver"]), 0);
  const whole = score([{ text: "Gold chip", weight: 1 }], ["chip"]);
  const prefix = score([{ text: "Gold chips", weight: 1 }], ["chip"]);
  const inner = score([{ text: "Microchip", weight: 1 }], ["chip"]);
  assert.ok(whole > prefix && prefix > inner && inner > 0);
  assert.equal(score([{ text: "Microchip", weight: 1 }], ["ch"]), 0, "short words only match whole or at the start");
});

test("products rank by where they match: name before description", () => {
  const r = searchStore("silver", { products: [chip, ingot, bar] });
  assert.deepEqual(r.products.map((p) => p.slug), ["silver-bar-1oz"]);
  const g = searchStore("gold", { products: [bar, chip, ingot] });
  assert.deepEqual(g.products.map((p) => p.slug), ["gold-chip"]);
  const both = searchStore("chip", { products: [bar, product("x", "Something", { description: "comes with a chip" }), chip] });
  assert.deepEqual(both.products.map((p) => p.slug), ["gold-chip", "x"]);
});

test("SKUs, variant titles, types, tags and specs are searchable", () => {
  assert.deepEqual(searchStore("lv-prf-01", { products: [bar, chip, ingot] }).products.map((p) => p.slug), ["legacy-vault"]);
  assert.deepEqual(searchStore("proof", { products: [bar, chip, ingot] }).products.map((p) => p.slug), ["legacy-vault"]);
  assert.deepEqual(searchStore("casino", { products: [bar, chip, ingot] }).products.map((p) => p.slug), ["gold-chip"]);
  assert.deepEqual(searchStore("999", { products: [bar, chip, ingot] }).products.map((p) => p.slug), ["silver-bar-1oz"]);
  assert.deepEqual(searchStore("1 oz silver", { products: [bar, chip, ingot] }).products.map((p) => p.slug), ["silver-bar-1oz"]);
});

test("ties keep the shop's own order", () => {
  const a = product("a", "Chip A", { sortKey: 5 }), b = product("b", "Chip B", { sortKey: 1 });
  assert.deepEqual(searchStore("chip", { products: [a, b] }).products.map((p) => p.slug), ["b", "a"]);
});

test("pages, articles and collections are searched by title and text", () => {
  const pages: Page[] = [{ handle: "faq", title: "FAQ", body: "How do I **pay with bitcoin**?", status: "published", seoTitle: "", seoDescription: "", template: "", createdAt: 0, updatedAt: 0 }];
  const articles: Article[] = [{
    id: 1, blog: "news", handle: "drop", title: "Casino Series II drop", body: "Twenty-one pieces.", excerpt: "", image: null, author: "", tags: ["drops"],
    status: "published", publishedAt: 1, seoTitle: "", seoDescription: "", createdAt: 0, updatedAt: 0,
  }];
  const collections = [{ handle: "casino", title: "Casino Series", description: "Poker chips." }] as unknown as Collection[];
  const r = searchStore("bitcoin", { pages, articles, collections });
  assert.deepEqual(r.pages.map((p) => p.handle), ["faq"]);
  assert.equal(r.articles.length, 0);
  const s = searchStore("casino series", { pages, articles, collections });
  assert.deepEqual([s.collections.length, s.articles.length, s.pages.length], [1, 1, 0]);
});

test("an empty query finds nothing rather than everything", () => {
  const r = searchStore("  ", { products: [bar, chip] });
  assert.deepEqual([r.terms.length, r.products.length], [0, 0]);
});
