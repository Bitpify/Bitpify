// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import test from "node:test";
import { IMAGE_REF_RE, isValidSlug, productImageUrl, rowToProduct } from "../src/core/catalog.ts";
import { MEDIA_KEY_RE, sniffImage } from "../src/lib/media.ts";

test("slugs: lowercase words and single hyphens, never a storefront route", () => {
  for (const ok of ["silver-bar-1oz", "a", "x9"]) assert.equal(isValidSlug(ok), true, ok);
  for (const bad of ["", "Silver", "a--b", "-a", "a-", "a b", "cart", "checkout", "order", "../x", "a".repeat(81)]) assert.equal(isValidSlug(bad), false, bad);
});

test("image references: uploads and site paths only; anything else renders nothing", () => {
  assert.equal(productImageUrl("media:products/silver/0123456789abcdef.png"), "/media/products/silver/0123456789abcdef.png");
  assert.equal(productImageUrl("/products/silver-bar.png"), "/products/silver-bar.png");
  for (const bad of ["https://evil.example/x.png", "javascript:alert(1)", "//evil.example/x.png", "/x\"onerror=1", "data:image/png;base64,AA", null, ""]) {
    assert.equal(productImageUrl(bad as string | null), "", String(bad));
  }
  // Stored rows with junk are filtered on read.
  const p = rowToProduct({
    slug: "x", name: "X", price_cents: 1, description: "", status: "active", sort_key: 0, mintage: null, weight_g: null,
    specs: '[{"label":"Metal","value":"Silver"},{"label":1}]', images: '["/ok.png","https://evil.example/x.png"]', created_at: 0, updated_at: 0,
  });
  assert.deepEqual(p.images, ["/ok.png"]);
  assert.deepEqual(p.specs, [{ label: "Metal", value: "Silver" }]);
  for (const bad of ["media:products/x/../../secret", "/a/../b.png", "/a//b.png", "media:other/x.png"]) assert.equal(IMAGE_REF_RE.test(bad), false, bad);
  assert.equal(MEDIA_KEY_RE.test("products/x/../../secret"), false);
});

test("uploads are typed by their bytes, not their name: SVG and HTML are refused", () => {
  const bytes = (s: string, pad = 16) => new Uint8Array([...Buffer.from(s, "latin1"), ...new Array(pad).fill(0)]);
  assert.equal(sniffImage(bytes("\x89PNG\r\n\x1a\n")), "png");
  assert.equal(sniffImage(bytes("\xff\xd8\xff\xe0")), "jpg");
  assert.equal(sniffImage(bytes("RIFF\0\0\0\0WEBPVP8 ")), "webp");
  assert.equal(sniffImage(bytes("GIF89a")), "gif");
  assert.equal(sniffImage(bytes("\0\0\0\x1cftypavif")), "avif");
  assert.equal(sniffImage(bytes('<svg xmlns="http://www.w3.org/2000/svg">')), null);
  assert.equal(sniffImage(bytes("<!doctype html><script>")), null);
  assert.equal(sniffImage(new Uint8Array(4)), null);
});
