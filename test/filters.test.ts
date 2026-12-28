// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { test } from "node:test";
import assert from "node:assert/strict";
import { applyFilters, facetsOf, filterParams, parseFilters, priceParam } from "../src/core/filters.ts";
import type { Product } from "../src/core/catalog.ts";

const plain = (slug: string, cents: number) => ({ slug, options: [], variants: [], minPriceCents: cents, maxPriceCents: cents, unpriced: false }) as unknown as Product;
const shirt = (slug: string, names: string[], rows: [string[], number][]) => {
  const variants = rows.map(([options, priceCents], i) => ({ key: `${slug}:${i}`, options, priceCents }));
  const prices = variants.map((v) => v.priceCents);
  return { slug, options: names.map((name, i) => ({ name, values: [...new Set(rows.map((r) => r[0][i]))] })), variants, minPriceCents: Math.min(...prices), maxPriceCents: Math.max(...prices), unpriced: false } as unknown as Product;
};
const tee = shirt("tee", ["Size", "Colour"], [[["S", "Red"], 1000], [["M", "Red"], 3000], [["M", "Blue"], 1500]]);
const cap = shirt("cap", ["size"], [[["m"], 500]]);
const list = [tee, cap, plain("coin", 2000)];
const run = (query: string, stock: Record<string, number | null> = {}) =>
  applyFilters(list, stock, parseFilters(new URLSearchParams(query), facetsOf(list))).map((p) => p.slug);

test("facets merge option names and values that differ only in capitals", () => {
  const f = facetsOf(list);
  assert.deepEqual(f.options, [{ name: "Size", label: "Size", values: ["S", "M"], labels: ["S", "M"] }, { name: "Colour", label: "Colour", values: ["Red", "Blue"], labels: ["Red", "Blue"] }]);
  assert.equal(f.price, true);
  assert.equal(facetsOf([plain("a", 100), plain("b", 100)]).price, false);
});

test("one variant must pass every filter at once", () => {
  assert.deepEqual(run("o.Size=M"), ["tee", "cap"]);
  assert.deepEqual(run("o.Size=M&o.Colour=Blue"), ["tee"]);
  assert.deepEqual(run("o.Size=S&o.Colour=Blue"), [], "no S in blue");
  assert.deepEqual(run("o.Size=M&o.Colour=Red&max=20"), [], "the red M costs 30, the cheap one is an S");
  assert.deepEqual(run("o.Size=S&o.Size=M&o.Colour=Red"), ["tee"], "values of one option are alternatives");
});

test("price range, swapped bounds, and stock by variant", () => {
  assert.deepEqual(run("min=12&max=20"), ["tee", "coin"]);
  assert.deepEqual(run("min=20&max=12"), ["tee", "coin"]);
  assert.deepEqual(run("o.Size=M&available=1", { "tee:1": 0, "tee:2": 0, "cap:0": 3 }), ["cap"]);
  assert.deepEqual(run("available=1", { coin: 0 }), ["tee", "cap"]);
});

test("unknown filters and bad prices are ignored, and links keep the rest", () => {
  assert.deepEqual(run("o.Nope=1&o.Size=XXL&min=abc&max=-1"), ["tee", "cap", "coin"]);
  assert.deepEqual([priceParam("12,5"), priceParam("12.50"), priceParam("1e9"), priceParam(""), priceParam("1.234")], [1250, 1250, null, null, null]);
  const f = parseFilters(new URLSearchParams("max=20&min=12.5&o.size=nothing&o.Size=m&available=1"), facetsOf(list));
  assert.deepEqual(filterParams(f), [["available", "1"], ["min", "12.50"], ["max", "20"], ["o.Size", "M"]]);
});
