// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizePath, validateRedirect } from "../src/core/redirects";

const v = (from: string, to: string, status = "301") => validateRedirect({ from, to, status });

test("normalizePath drops trailing slashes but keeps the root", () => {
  assert.equal(normalizePath("/a/b/"), "/a/b");
  assert.equal(normalizePath("/a//"), "/a");
  assert.equal(normalizePath("/"), "/");
});

test("a valid redirect is normalised; 302 only when asked", () => {
  assert.deepEqual(v(" /shop/old/ ", "/shop/new"), { ok: true, from: "/shop/old", to: "/shop/new", status: 301 });
  assert.equal((v("/old", "https://example.com/x", "302") as any).status, 302);
  assert.equal((v("/old", "/new", "bogus") as any).status, 301);
});

test("bad redirects are refused with a reason", () => {
  for (const [from, to] of [
    ["shop/old", "/new"], ["//evil.example", "/new"], ["/old?x=1", "/new"], ["/old", "//evil.example/x"], ["/old", "javascript:alert(1)"],
    ["/old", "http://example.com"], ["/old", "/old"], ["/old/", "/old"], ["/admin/x", "/new"], ["/api/cms/orders", "/new"], ["/", "/new"], ["/with space", "/new"],
  ]) assert.equal(v(from, to).ok, false, `${from} -> ${to}`);
});

test("a target starting /\\ is refused: browsers read it as //host", () => {
  assert.equal(v("/old", "/\\evil.example").ok, false);
  assert.equal(v("/old", "/shop/new").ok, true);
});
