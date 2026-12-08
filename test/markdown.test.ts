// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { test } from "node:test";
import assert from "node:assert/strict";
import { inline, plainText, renderMarkdown, safeHref, safeImage } from "../src/core/markdown.ts";

test("raw HTML is always escaped", () => {
  assert.equal(renderMarkdown('<script>alert(1)</script>'), "<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>");
  assert.equal(renderMarkdown('<img src=x onerror=alert(1)>'), "<p>&lt;img src=x onerror=alert(1)&gt;</p>");
  assert.equal(inline('**<b>x</b>**'), "<strong>&lt;b&gt;x&lt;/b&gt;</strong>");
});

test("links: only safe schemes, quotes escaped", () => {
  assert.equal(inline("[Shop](/shop)"), '<a href="/shop">Shop</a>');
  assert.equal(inline("[x](javascript:alert(1))"), "x)", "the URL ends at the first ), and is refused");
  assert.equal(inline("[x](JaVaScRiPt:void)"), "x");
  assert.equal(inline("[x](data:text/html,hi)"), "x");
  assert.equal(inline("[x](//evil.example)"), "x", "protocol-relative is refused");
  assert.equal(inline('[x](https://a.example/?q="><script>)'), '<a href="https://a.example/?q=&quot;&gt;&lt;script&gt;" rel="noopener nofollow">x</a>');
  assert.equal(inline("[mail](mailto:hi@example.com)"), '<a href="mailto:hi@example.com">mail</a>');
  assert.equal(inline("[**bold**](/y)"), '<a href="/y"><strong>bold</strong></a>');
  assert.equal(safeHref("/ok path"), null);
  assert.equal(safeHref("/\\evil.example"), null, "a backslash after the slash reads as //host in browsers");
});

test("images: only this shop's media", () => {
  assert.equal(safeImage("media:theme/abc123.png"), "/media/theme/abc123.png");
  assert.equal(safeImage("/media/theme/abc.png"), "/media/theme/abc.png");
  assert.equal(safeImage("https://tracker.example/p.gif"), null);
  assert.equal(safeImage("media:../secret"), null);
  assert.equal(renderMarkdown("![A coin](media:theme/c.png)"), '<figure><img src="/media/theme/c.png" alt="A coin" loading="lazy"><figcaption>A coin</figcaption></figure>');
  assert.equal(inline("see ![x](https://tracker.example/p.gif)"), "see x");
});

test("blocks", () => {
  const html = renderMarkdown("# Returns\n\nWithin **14 days**.\nEmail us.\n\n- one\n- two\n\n1. first\n2. second\n\n> quoted\n\n---\n\n```\n<raw>\n```\n\n## Returns");
  assert.equal(html, [
    '<h2 id="returns">Returns</h2>',
    "<p>Within <strong>14 days</strong>.<br>Email us.</p>",
    "<ul><li>one</li><li>two</li></ul>",
    "<ol><li>first</li><li>second</li></ol>",
    "<blockquote><p>quoted</p></blockquote>",
    "<hr>",
    "<pre><code>&lt;raw&gt;</code></pre>",
    '<h3 id="returns-2">Returns</h3>',
  ].join("\n"));
  assert.equal(inline("snake_case_name and _it_ and *em* and `a*b*`"), "snake_case_name and <em>it</em> and <em>em</em> and <code>a*b*</code>");
});

test("plain text for excerpts", () => {
  assert.equal(plainText("# Hi\n\nSome **bold** [link](/x) text.\n\n![img](media:a.png)"), "Hi Some bold link text.");
  assert.equal(plainText("word ".repeat(100), 20), "word word word word…");
});
