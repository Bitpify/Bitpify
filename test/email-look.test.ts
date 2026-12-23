// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanEmailLogo, darkEmail, emailLogoUrl, emailStyle } from "../src/core/emailLook.ts";
import { marketingEmail, securityNoticeEmail } from "../src/lib/mail.ts";
import { DEFAULT_SETTINGS } from "../src/lib/settings.ts";

const msg = { subject: "Hello", preheader: "Pre", html: '<h2 style="font-size:22px">New drop</h2><p style="margin:0">Hi</p><table style="border:1px solid #e4e4e7"><tr><td><div style="color:#18181b">Chip</div><a href="https://shop.example.com/x" style="color:#c2410c">Shop now</a></td></tr></table>', text: "Hi" };

test("by default every email keeps the light frame and the shop's name as text", () => {
  const html = marketingEmail(DEFAULT_SETTINGS, msg, "https://shop.example.com/u").html;
  assert.match(html, /background:#ffffff/);
  assert.doesNotMatch(html, /<img[^>]+alt="/);
  assert.match(html, new RegExp(`>${DEFAULT_SETTINGS.store_name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}</td>`));
  assert.match(html, /color-scheme" content="light"/);
});

test("a logo replaces the name in the top bar, as an absolute address", () => {
  const s = { ...DEFAULT_SETTINGS, email_logo: "/site/logo.png" };
  const html = securityNoticeEmail(s, "Something changed").html;
  const m = html.match(/<img src="([^"]+)" alt="([^"]*)"/);
  assert.ok(m, "logo image");
  assert.match(m![1], /^https?:\/\/[^/]+\/site\/logo\.png$/);
  assert.equal(m![2], DEFAULT_SETTINGS.store_name.replace(/&/g, "&amp;"));
});

test("the dark look: black page, dark card, light text, orange headings, remapped colours", () => {
  const s = { ...DEFAULT_SETTINGS, email_style: "dark", email_logo: "https://cdn.example.com/logo.png" };
  const html = marketingEmail(s, msg, "https://shop.example.com/u").html;
  assert.match(html, /<body style="margin:0;background:#000000/);
  assert.match(html, /background:#0f0f10/);
  assert.doesNotMatch(html, /background:#ffffff/);
  assert.match(html, /<h2 style="color:#f7931a;font-size:22px">New drop<\/h2>/);
  assert.match(html, /color:#f4f4f5">Chip/);
  assert.match(html, /border:1px solid #2a2a2e/);
  assert.match(html, /style="color:#f7931a">Shop now/);
  assert.match(html, /color-scheme" content="dark"/);
  assert.match(html, /<img src="https:\/\/cdn\.example\.com\/logo\.png"/);
});

test("dark only rewrites colours inside style attributes, never the text", () => {
  assert.equal(darkEmail("<p>Pay to #18181b and #fff</p>"), "<p>Pay to #18181b and #fff</p>");
  assert.equal(darkEmail("<h1>Title</h1>"), '<h1 style="color:#f7931a">Title</h1>');
});

test("only site pictures and https addresses are accepted as a logo", () => {
  for (const ok of ["", "/site/1hc-logo.png", "/media/theme/a_b-1.webp", "https://cdn.example.com/logo.png"]) assert.equal(cleanEmailLogo(ok), ok, ok);
  for (const bad of ["javascript:alert(1)", "http://example.com/a.png", "/site/../secret", '/site/a" onerror="x', "/admin/logo.png", "https://x.example.com/a b.png", "data:image/png;base64,AAAA"]) {
    assert.equal(cleanEmailLogo(bad), null, bad);
    assert.equal(emailLogoUrl(bad), "", bad);
  }
  assert.equal(emailStyle("dark"), "dark");
  assert.equal(emailStyle("neon"), "light");
});
