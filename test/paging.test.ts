// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { test } from "node:test";
import assert from "node:assert/strict";
import { pageWindow, paginate } from "../src/core/paging";

const nums = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

test("paginate slices a page and reports the totals", () => {
  const p = paginate(nums(50), "2", 24);
  assert.deepEqual({ page: p.page, pages: p.pages, total: p.total, first: p.items[0], n: p.items.length }, { page: 2, pages: 3, total: 50, first: 25, n: 24 });
  assert.equal(paginate(nums(50), "3", 24).items.length, 2);
});

test("a bad, missing or too-large page falls back to a real one", () => {
  for (const raw of [undefined, "", "abc", "0", "-3", "NaN"]) assert.equal(paginate(nums(50), raw, 24).page, 1, String(raw));
  assert.equal(paginate(nums(50), "99", 24).page, 3);
  assert.equal(paginate(nums(50), "2.9", 24).page, 2);
  assert.deepEqual(paginate([], "5", 24), { items: [], page: 1, pages: 1, total: 0 });
});

test("pageWindow keeps the ends and the neighbours, with gaps", () => {
  assert.deepEqual(pageWindow(1, 1), [1]);
  assert.deepEqual(pageWindow(2, 4), [1, 2, 3, 4]);
  assert.deepEqual(pageWindow(1, 10), [1, 2, 3, null, 10]);
  assert.deepEqual(pageWindow(5, 10), [1, null, 3, 4, 5, 6, 7, null, 10]);
  assert.deepEqual(pageWindow(10, 10), [1, null, 8, 9, 10]);
});
