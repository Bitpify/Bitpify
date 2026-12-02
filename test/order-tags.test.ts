// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_TAG_LEN, MAX_TAGS_PER_ACTION, parseOrderTags, splitTagList } from "../src/core/orderTags.ts";

test("tags are lowercased, trimmed, de-duplicated and cleaned", () => {
  assert.deepEqual(parseOrderTags("Gift, WHOLESALE  \n call   back,gift"), ["gift", "wholesale", "call back"]);
  assert.deepEqual(parseOrderTags("<b>x</b>, a;b, ok:1"), ["bxb", "ab", "ok:1"]);
  assert.deepEqual(parseOrderTags(",,  ,"), []);
  assert.deepEqual(parseOrderTags(undefined), []);
  assert.deepEqual(parseOrderTags(["x"]), []);
});

test("long tags are clipped and one action takes at most ten", () => {
  assert.equal(parseOrderTags("a".repeat(100))[0].length, MAX_TAG_LEN);
  assert.equal(parseOrderTags(Array.from({ length: 30 }, (_, i) => `t${i}`).join(",")).length, MAX_TAGS_PER_ACTION);
});

test("splitTagList reads the joined list", () => {
  assert.deepEqual(splitTagList("a,b"), ["a", "b"]);
  assert.deepEqual(splitTagList(null), []);
});
