// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { test } from "node:test";
import assert from "node:assert/strict";
import { defaultTheme } from "../src/theme/defaults.ts";
import { normalizeTheme, safeUrl, sanitizeCss, SECTIONS, THEME_SETTINGS, LIMITS } from "../src/theme/schema.ts";
import { themeCss, luminance, THEME_CSS, modeAvailable } from "../src/theme/css.ts";
import { FONT_LIBRARY } from "../src/theme/fonts.ts";
import { existsSync } from "node:fs";
import { countParts } from "../src/theme/figures.ts";
import { sanitizeHtml } from "../src/theme/html.ts";
import { keepOwnerOnly } from "../src/theme/guard.ts";

const settings = { store_name: "Example Mint", announcement: "", contact_email: "shop@example.com" };
const base = defaultTheme(settings);
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

test("the default theme is valid, has the fixed header and footer, and keeps the old home page", () => {
  assert.deepEqual(normalizeTheme(clone(base), base), base);
  assert.equal(base.groups.header.at(-1)?.type, "header");
  assert.equal(base.groups.footer[0]?.type, "footer");
  assert.deepEqual(base.groups.home.map((n) => n.type), ["image-banner", "featured-products", "multicolumn"]);
  assert.equal(base.groups.header[0].hidden, true, "no announcement in settings: the bar starts hidden");
  assert.equal(defaultTheme({ ...settings, announcement: "Restock Friday" }).groups.header[0].hidden, undefined);
});

test("every setting in every schema has a usable default", () => {
  for (const cat of THEME_SETTINGS) for (const s of cat.settings) if (s.type !== "header") assert.ok(s.id in base.settings, s.id);
  for (const sec of Object.values(SECTIONS)) {
    assert.ok(sec.groups.length, sec.type);
    for (const b of sec.blocks ?? []) assert.ok(b.settings.length, `${sec.type}/${b.type}`);
  }
});

test("header menu: one level of sub-links, cleaned like links; footer menus stay flat", () => {
  const t = clone(base);
  const header = t.groups.header.find((n) => n.type === "header")!;
  header.settings.menu = [{ label: "Shop", url: "/shop", links: [
    { label: "Coins", url: "/collections/coins", links: [{ label: "Too deep", url: "/x" }] },
    { label: "Bad", url: "javascript:alert(1)" },
    ...Array.from({ length: 12 }, (_, i) => ({ label: `More ${i}`, url: "/shop" })),
  ] }];
  const menu = normalizeTheme(t, base).groups.header.find((n) => n.type === "header")!.settings.menu;
  assert.equal(menu[0].links.length, 7, "eight are read, the unsafe one is dropped");
  assert.deepEqual(menu[0].links[0], { label: "Coins", url: "/collections/coins" }, "no third level");
  const footer = t.groups.footer.flatMap((n) => n.blocks ?? []).find((b) => b.type === "links")!;
  footer.settings.links = [{ label: "A", url: "/a", links: [{ label: "B", url: "/b" }] }];
  const out = normalizeTheme(t, base).groups.footer.flatMap((n) => n.blocks ?? []).find((b) => b.type === "links")!;
  assert.deepEqual(out.settings.links, [{ label: "A", url: "/a" }]);
});

test("links: site paths, https, mailto and anchors only", () => {
  assert.equal(safeUrl("/shop"), "/shop");
  assert.equal(safeUrl("https://example.com/a?b=1"), "https://example.com/a?b=1");
  assert.equal(safeUrl("mailto:shop@example.com"), "mailto:shop@example.com");
  assert.equal(safeUrl("#faq"), "#faq");
  for (const bad of ["javascript:alert(1)", "JavaScript:alert(1)", "//evil.example", "/\\evil.example", "http://plain.example", "data:text/html,x", "https://user:pw@evil.example", "vbscript:x", " /shop path with space"]) {
    assert.equal(safeUrl(bad), "", bad);
  }
});

test("custom CSS can't close its style tag or import anything", () => {
  assert.equal(sanitizeCss("a{color:red}</style><script>alert(1)</script>"), "a{color:red}/style>script>alert(1)/script>");
  assert.equal(sanitizeCss("@import url(https://evil.example/x.css); body{}"), "body{}");
  assert.equal(sanitizeCss("x".repeat(LIMITS.css + 50)).length, LIMITS.css);
});

test("normalizeTheme coerces values, drops unknown keys and keeps limits", () => {
  const t = clone(base) as any;
  t.settings.logo_width = 9999;
  t.settings.page_width = "1234";
  t.settings.heading_font = "comic-sans";
  t.settings.custom_css = "</style>";
  t.settings.unknown = "x";
  t.settings.logo = "https://evil.example/logo.png";
  t.groups.home.push({ id: "x1", type: "custom-liquid", settings: { html: "<script>" } });
  t.groups.home.push({ id: "x2", type: "header", settings: {} });
  t.groups.home.push({ id: "bad id!", type: "rich-text", settings: { color_scheme: "nope", alignment: "diagonal" }, blocks: [
    { type: "heading", settings: { text: "<img src=x onerror=alert(1)>", size: "huge" } },
    { type: "heading", settings: { text: "two" } },
    { type: "heading", settings: { text: "three: over the limit" } },
    { type: "script", settings: {} },
  ] });
  const n = normalizeTheme(t, base);
  assert.equal(n.settings.logo_width, 300);
  assert.equal(n.settings.page_width, 1200, "rounded to its 100 px step");
  assert.equal(n.settings.heading_font, "inter");
  assert.equal(n.settings.custom_css, "/style>");
  assert.equal(n.settings.logo, "", "only uploaded media or site paths");
  assert.equal("unknown" in n.settings, false);
  assert.equal(n.groups.home.some((x) => x.type === "custom-liquid" || x.type === "header"), false);
  const rich = n.groups.home.at(-1)!;
  assert.match(rich.id, /^[a-z0-9-]{1,40}$/);
  assert.equal(rich.settings.color_scheme, "scheme-1");
  assert.equal(rich.settings.alignment, "center");
  assert.equal(rich.blocks!.length, 2, "heading blocks are limited to 2, unknown blocks dropped");
  assert.equal(rich.blocks![0].settings.text, "<img src=x onerror=alert(1)>", "text is kept as text; JSX escapes it when rendering");
  assert.equal(rich.blocks![0].settings.size, "large");
});

test("the header and footer can't be removed, hidden or duplicated", () => {
  const t = clone(base);
  t.groups.header = [];
  t.groups.footer = [{ ...clone(base.groups.footer[0]), hidden: true }, clone(base.groups.footer[0])];
  const n = normalizeTheme(t, base);
  assert.deepEqual(n.groups.header.map((x) => x.type), ["header"]);
  assert.deepEqual(n.groups.footer.map((x) => x.type), ["footer"]);
  assert.equal(n.groups.footer[0].hidden, undefined);
});

test("ids stay unique across the theme", () => {
  const t = clone(base);
  t.groups.home.push(clone(t.groups.home[0]), clone(t.groups.home[0]));
  const n = normalizeTheme(t, base);
  const ids: string[] = [];
  for (const g of Object.values(n.groups)) for (const s of g) { ids.push(s.id); for (const b of s.blocks ?? []) ids.push(b.id); }
  assert.equal(new Set(ids).size, ids.length);
});

test("deleted color schemes fall back to the first one; colours must be hex", () => {
  const t = clone(base);
  t.schemes = t.schemes.filter((s) => s.id !== "scheme-3");
  (t.schemes[0] as any).background = "red;}</style>";
  const n = normalizeTheme(t, base);
  assert.equal(n.groups.header[0].settings.color_scheme, "scheme-1");
  assert.equal(n.schemes[0].background, "#0a0a0b");
});

test("uploaded fonts: only media:fonts/<hex>.woff2 references", () => {
  const t = clone(base) as any;
  t.fonts = [
    { id: "custom-0123456789abcdef", name: "Brand", ref: "media:fonts/0123456789abcdef.woff2" },
    { id: "custom-evil", name: "x", ref: "https://evil.example/f.woff2" },
    { id: "custom-fedcba9876543210", name: "y", ref: "media:products/a/0123456789abcdef.png" },
  ];
  t.settings.body_font = "custom-0123456789abcdef";
  const n = normalizeTheme(t, base);
  assert.equal(n.fonts.length, 1);
  assert.equal(n.settings.body_font, "custom-0123456789abcdef");
  assert.match(themeCss(n), /src:url\(\/media\/fonts\/0123456789abcdef\.woff2\)/);
});

test("theme CSS: one rule per scheme, light schemes get color-scheme light, only used fonts load", () => {
  const css = themeCss(base);
  for (const s of base.schemes) assert.match(css, new RegExp(`\\.scheme-${s.id}\\{`));
  assert.match(css, /\.scheme-scheme-4\{[^}]*color-scheme:light/);
  assert.match(css, /\.scheme-scheme-1\{[^}]*color-scheme:dark/);
  assert.equal((css.match(/@font-face/g) ?? []).length, 3, "Inter: latin, latin-ext, cyrillic");
  assert.ok(luminance("#ffffff") > 0.99 && luminance("#000000") === 0);
});

test("every library font has its files and licence", () => {
  for (const f of FONT_LIBRARY) {
    assert.ok(existsSync(`public/fonts/${f.id}/LICENSE`), f.id);
    for (const s of f.subsets) assert.ok(existsSync(`public/fonts/${f.id}/${s}.woff2`), `${f.id}/${s}`);
  }
});

// ── Page templates: product, collection, page and custom page templates ──

test("the default theme has one fixed main section for the product, grid and page templates", () => {
  assert.deepEqual(base.groups.product.map((n) => n.type), ["product-main", "product-reviews", "product-recommendations"]);
  assert.deepEqual(base.groups.collection.map((n) => n.type), ["collection-main"]);
  assert.deepEqual(base.groups.page.map((n) => n.type), ["page-content"]);
  assert.deepEqual(base.pageTemplates, []);
});

test("an older theme without the new groups gets them, so upgrading changes nothing visible", () => {
  const old: any = clone(base);
  delete old.groups.product; delete old.groups.collection; delete old.groups.page; delete old.pageTemplates;
  const n = normalizeTheme(old, base);
  assert.deepEqual(n.groups.product.map((x) => x.type), ["product-main", "product-reviews", "product-recommendations"]);
  assert.deepEqual(n.groups.collection.map((x) => x.type), ["collection-main"]);
  assert.deepEqual(n.groups.page.map((x) => x.type), ["page-content"]);
});

test("a template's main section always exists, once, and can be moved but not removed or hidden", () => {
  const t: any = clone(base);
  t.groups.product = [{ id: "r1", type: "rich-text", settings: {} }]; // main removed
  let n = normalizeTheme(t, base);
  assert.deepEqual(n.groups.product.map((x) => x.type), ["product-main", "rich-text"], "added back, first");

  t.groups.product = [{ id: "r1", type: "rich-text", settings: {} }, { ...clone(base.groups.product[0]), hidden: true }, clone(base.groups.product[0])];
  n = normalizeTheme(t, base);
  assert.deepEqual(n.groups.product.map((x) => x.type), ["rich-text", "product-main"], "a moved main section stays where it was put");
  assert.equal(n.groups.product[1].hidden, undefined, "never hidden");
  assert.equal(SECTIONS["product-main"].movable, true);
});

test("sections only go where their schema allows", () => {
  const t: any = clone(base);
  t.groups.product.push({ id: "h1", type: "header", settings: {} }, { id: "p2", type: "collection-main", settings: {} }, { id: "f1", type: "featured-products", settings: {} });
  t.groups.page.push({ id: "m1", type: "product-main", settings: {} });
  const n = normalizeTheme(t, base);
  assert.deepEqual(n.groups.product.map((x) => x.type), ["product-main", "product-reviews", "product-recommendations", "featured-products"]);
  assert.deepEqual(n.groups.page.map((x) => x.type), ["page-content"]);
});

test("main section settings are coerced to their choices", () => {
  const t: any = clone(base);
  t.groups.product[0].settings = { gallery_position: "diagonal", show_specs: "yes", show_breadcrumb: false };
  t.groups.collection[0].settings = { columns: "99" };
  t.groups.page[0].settings = { width: "wide", alignment: "justify" };
  const n = normalizeTheme(t, base);
  assert.deepEqual(n.groups.product[0].settings, { gallery_position: "left", show_breadcrumb: false, show_description: true, show_specs: true, show_custom_fields: true });
  assert.equal(n.groups.collection[0].settings.columns, "auto");
  assert.deepEqual(n.groups.page[0].settings, { width: "wide", alignment: "left", show_title: true });
});

test("custom page templates: valid ids only, unique, capped, each with its own page-content", () => {
  const t: any = clone(base);
  t.pageTemplates = [
    { id: "landing", name: "  Landing   page " },
    { id: "landing", name: "duplicate" },
    { id: "Bad Id!", name: "bad" },
    { id: "../etc", name: "bad" },
    { id: "", name: "empty" },
    { id: "x".repeat(25), name: "too long" },
    { id: "contact", name: "" },
  ];
  t.groups["page-landing"] = [{ id: "r1", type: "rich-text", settings: {} }];
  t.groups["page-evil"] = [{ id: "r2", type: "rich-text", settings: {} }]; // no such template
  const n = normalizeTheme(t, base);
  assert.deepEqual(n.pageTemplates, [{ id: "landing", name: "Landing page" }, { id: "contact", name: "contact" }]);
  assert.deepEqual(n.groups["page-landing"].map((x) => x.type), ["page-content", "rich-text"]);
  assert.deepEqual(n.groups["page-contact"].map((x) => x.type), ["page-content"], "a template without a group starts like the default page");
  assert.equal("page-evil" in n.groups, false, "groups of unknown templates are dropped");

  t.pageTemplates = Array.from({ length: 12 }, (_, i) => ({ id: `t${i}`, name: `T${i}` }));
  assert.equal(normalizeTheme(t, base).pageTemplates.length, LIMITS.pageTemplates);
});

test("ids stay unique across template groups", () => {
  const t: any = clone(base);
  t.pageTemplates = [{ id: "a", name: "A" }, { id: "b", name: "B" }];
  t.groups["page-a"] = clone(base.groups.page);
  t.groups["page-b"] = clone(base.groups.page);
  const n = normalizeTheme(t, base);
  const ids: string[] = [];
  for (const g of Object.values(n.groups)) for (const s of g) { ids.push(s.id); for (const b of s.blocks ?? []) ids.push(b.id); }
  assert.equal(new Set(ids).size, ids.length);
});

test("video links: YouTube and Vimeo ids, direct mp4/webm files, nothing else", async () => {
  const { videoSource } = await import("../src/theme/schema.ts");
  const yt = (id: string) => ({ kind: "youtube", id });
  assert.deepEqual(videoSource("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=3"), yt("dQw4w9WgXcQ"));
  assert.deepEqual(videoSource("https://youtu.be/dQw4w9WgXcQ"), yt("dQw4w9WgXcQ"));
  assert.deepEqual(videoSource("https://www.youtube.com/shorts/dQw4w9WgXcQ"), yt("dQw4w9WgXcQ"));
  assert.deepEqual(videoSource("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"), yt("dQw4w9WgXcQ"));
  assert.deepEqual(videoSource("https://vimeo.com/123456789"), { kind: "vimeo", id: "123456789" });
  assert.deepEqual(videoSource("https://player.vimeo.com/video/123456789?h=abc"), { kind: "vimeo", id: "123456789" });
  assert.deepEqual(videoSource("https://cdn.example.com/clips/mint.mp4?x=1"), { kind: "file", url: "https://cdn.example.com/clips/mint.mp4?x=1" });
  for (const bad of [
    "", "nonsense", "http://youtu.be/dQw4w9WgXcQ", "https://youtu.be/short", "https://www.youtube.com/watch?v=\"><script>",
    "https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ", "https://evil.example/youtube.com/watch?v=dQw4w9WgXcQ",
    "https://vimeo.com/abc", "https://user:pw@vimeo.com/123456789", "https://example.com/page.html", "javascript:alert(1)", "/videos/a.mp4",
  ]) assert.equal(videoSource(bad), null, bad);
});

test("slideshow and video sections normalize: bounded slides, valid settings", () => {
  const t = clone(base);
  const slide = (i: number) => ({ id: `sl${i}`, type: "slide", settings: { heading: `S${i}`, button_label: "Go", button_link: "javascript:alert(1)", image: "../../etc/passwd" } });
  t.groups.home.push(
    { id: "ss", type: "slideshow", settings: { interval: 99, height: "huge", autoplay: "yes" }, blocks: Array.from({ length: 12 }, (_, i) => slide(i)) },
    { id: "vd", type: "video", settings: { url: "http://example.com/x.mp4", ratio: "9-16", full_width: 1 } },
  );
  const n = normalizeTheme(t, base);
  const ss = n.groups.home.find((x) => x.id === "ss")!;
  assert.equal(ss.settings.interval, 10);
  assert.equal(ss.settings.height, "medium");
  assert.equal(ss.settings.autoplay, false, "autoplay is opt-in");
  assert.equal(ss.blocks!.length, SECTIONS.slideshow.maxBlocks);
  assert.equal(ss.blocks![0].settings.button_link, "");
  assert.equal(ss.blocks![0].settings.image, "");
  const vd = n.groups.home.find((x) => x.id === "vd")!;
  assert.equal(vd.settings.url, "", "an http link is dropped");
  assert.equal(vd.settings.ratio, "16-9");
});

test("product recommendations: a section with a limit, added once to themes that predate it", () => {
  assert.deepEqual(base.groups.product.map((n) => n.type), ["product-main", "product-reviews", "product-recommendations"]);
  assert.equal(SECTIONS["product-recommendations"].limit, 1);
  const rec = base.groups.product.find((n) => n.type === "product-recommendations")!;
  assert.equal(rec.settings.heading, "You may also like");
  assert.equal(rec.settings.count, 4);
  // An older saved theme has no `introduced` list: it gets the section after the product, once.
  const old = clone(base) as any; delete old.introduced; old.groups.product = [old.groups.product[0]];
  const up = normalizeTheme(old, base);
  assert.deepEqual(up.groups.product.map((n) => n.type), ["product-main", "product-reviews", "product-recommendations"]);
  assert.deepEqual(up.introduced, ["product-recommendations", "product-reviews"]);
  // The merchant removes it: it stays removed on later saves.
  const removed = clone(up) as any; removed.groups.product = [removed.groups.product[0]];
  assert.deepEqual(normalizeTheme(removed, base).groups.product.map((n) => n.type), ["product-main"]);
  // Only one per template, and it is not offered elsewhere.
  const twice = clone(up) as any; twice.groups.product.push({ id: "r2", type: "product-recommendations", settings: {} });
  assert.equal(normalizeTheme(twice, base).groups.product.filter((n) => n.type === "product-recommendations").length, 1);
  const home = clone(up) as any; home.groups.home.push({ id: "r3", type: "product-recommendations", settings: {} });
  assert.ok(!normalizeTheme(home, base).groups.home.some((n) => n.type === "product-recommendations"));
  // Settings are clamped.
  const wild = clone(up) as any; wild.groups.product[2].settings = { count: 99, columns: 0, columns_mobile: "9", heading: "x".repeat(500) };
  const s = normalizeTheme(wild, base).groups.product[2].settings;
  assert.ok(s.count <= 10 && s.columns >= 2 && ["1", "2"].includes(s.columns_mobile) && s.heading.length <= 120);
});

test("checkout styling applies only to the cart and checkout, and only when turned on", () => {
  assert.doesNotMatch(themeCss(base), /\[data-page=checkout\]/, "off by default: the cart and checkout follow the main theme");
  const t = normalizeTheme({ ...clone(base), settings: { ...base.settings, checkout_custom: true, checkout_radius: 0, checkout_button_case: "uppercase", checkout_thumb: "circle", checkout_summary: "flat", checkout_width: 880 } }, base);
  const css = themeCss(t);
  assert.match(css, /\[data-page=checkout\],\[data-page=cart\]\{--container-radius:0px;[^}]*--btn-case:uppercase/);
  assert.match(css, /\.line-img[^{]*\{border-radius:50%\}/);
  assert.match(css, /\.checkout-grid,[^{]*\{max-width:880px/);
  assert.match(css, /\.checkout-grid>\.card:first-child\{background:none/);
  assert.match(css, /\[data-page=checkout\],\[data-page=cart\]\{--bg:/, "the chosen color scheme is scoped to those pages");
  const bad = normalizeTheme({ ...clone(base), settings: { ...base.settings, checkout_custom: true, checkout_width: 99999, checkout_thumb: "<x>" } }, base);
  assert.ok(Number(bad.settings.checkout_width) <= 1200 && !themeCss(bad).includes("<x>"), "values are clamped by the schema");
});

test("landing sections: hero rotation and video, image strip, expanding panels, world network", () => {
  const t = clone(base);
  t.groups.home = [
    { id: "h", type: "hero", settings: { heading: "Commerce, on your terms.", rotating: "One\n\nTwo\nThree", video: "https://example.com/a.mp4", layout: "cover" } },
    { id: "g", type: "gallery", settings: { heading: "Strip" }, blocks: Array.from({ length: 14 }, (_, i) => ({ id: `t${i}`, type: "tile", settings: { caption: `Tile ${i}`, shape: i === 0 ? "wide" : "portrait" } })) },
    { id: "p", type: "panels", settings: {}, blocks: Array.from({ length: 6 }, (_, i) => ({ id: `p${i}`, type: "panel", settings: { title: `Panel ${i}`, link: "javascript:alert(1)" } })) },
    { id: "w", type: "globe", settings: { status_title: "Payment received" }, blocks: [{ id: "w1", type: "point", settings: { title: "One" } }] },
  ] as any;
  const out = normalizeTheme(clone(t), base);
  const [hero, gallery, panels, globe] = out.groups.home;
  assert.equal(hero.settings.layout, "cover");
  assert.equal(hero.settings.rotating, "One\n\nTwo\nThree");
  assert.equal(hero.settings.video, "https://example.com/a.mp4");
  assert.equal(gallery.blocks!.length, SECTIONS.gallery.maxBlocks, "the strip is capped");
  assert.equal(gallery.blocks![0].settings.shape, "landscape", "an unknown shape falls back to the default");
  assert.equal(panels.blocks!.length, 4, "at most four panels");
  assert.equal(panels.blocks![0].settings.link, "", "unsafe links are dropped");
  assert.equal(globe.settings.label_server, "Your payment server");
  assert.equal(globe.settings.status_title, "Payment received");
  assert.deepEqual(normalizeTheme(clone(out), base), out, "normalizing twice changes nothing");
  assert.equal(normalizeTheme({ ...clone(base), groups: { ...clone(base).groups, header: [...clone(base).groups.header, { id: "g2", type: "globe", settings: {} }] } }, base).groups.header.some((n) => n.type === "globe"), false, "not allowed in the header");
});

test("slogan tabs: phrases and pictures are capped, shapes and settings are validated", () => {
  const t = clone(base);
  t.groups.home = [
    { id: "s", type: "slogans", settings: { autoplay: "yes", interval: 99 }, blocks: Array.from({ length: 9 }, (_, i) => ({ id: `p${i}`, type: "slogan", settings: { text: `Phrase ${i}`, image_1: "/site/a.webp", shape_1: "wide", shape_2: "portrait", caption_3: "x".repeat(200) } })) },
  ] as any;
  const out = normalizeTheme(clone(t), base);
  const s = out.groups.home[0];
  assert.equal(s.blocks!.length, SECTIONS.slogans.maxBlocks, "at most six phrases");
  assert.equal(s.settings.autoplay, true, "autoplay is on by default and stays a checkbox");
  assert.ok(Number(s.settings.interval) <= 12, "the interval is clamped");
  assert.equal(s.blocks![0].settings.shape_1, "landscape", "an unknown shape falls back to the default");
  assert.equal(s.blocks![0].settings.shape_2, "portrait");
  assert.ok(String(s.blocks![0].settings.caption_3).length <= 60, "captions are capped");
  assert.deepEqual(normalizeTheme(clone(out), base), out, "normalizing twice changes nothing");
  assert.equal(normalizeTheme({ ...clone(base), groups: { ...clone(base).groups, footer: [...clone(base).groups.footer, { id: "s2", type: "slogans", settings: {} }] } }, base).groups.footer.some((n) => n.type === "slogans"), false, "not allowed in the footer");
});

test("layered showcase: chips are capped, tones and depth are validated, links are safe", () => {
  const t = clone(base);
  t.groups.home = [
    { id: "sc", type: "showcase", settings: { heading: "Orders at a glance", depth: "wild", layout: "left", link: "javascript:alert(1)", label: "Go" }, blocks: Array.from({ length: 9 }, (_, i) => ({ id: `c${i}`, type: "chip", settings: { label: `Chip ${i}`, tone: i === 0 ? "purple" : "info" } })) },
  ] as any;
  const out = normalizeTheme(clone(t), base);
  const [sc] = out.groups.home;
  assert.equal(sc.type, "showcase");
  assert.equal(sc.settings.depth, "subtle", "an unknown depth falls back to the default");
  assert.equal(sc.settings.layout, "left");
  assert.equal(sc.settings.link, "", "unsafe links are dropped");
  assert.equal(sc.blocks!.length, SECTIONS.showcase.maxBlocks, "at most six chips");
  assert.equal(sc.blocks![0].settings.tone, "ok", "an unknown tone falls back to green");
  assert.deepEqual(normalizeTheme(clone(out), base), out, "normalizing twice changes nothing");
  assert.equal(normalizeTheme({ ...clone(base), groups: { ...clone(base).groups, footer: [...clone(base).groups.footer, { id: "sc2", type: "showcase", settings: {} }] } }, base).groups.footer.some((n) => n.type === "showcase"), false, "not allowed in the footer");
});

test("stats count up and logo lists scroll only when asked; figures parse safely", () => {
  const t = clone(base);
  t.groups.home = [
    { id: "st", type: "stats", settings: { count_up: "yes" }, blocks: [] },
    { id: "lg", type: "logo-list", settings: {}, blocks: [] },
  ] as any;
  const [st, lg] = normalizeTheme(clone(t), base).groups.home;
  assert.equal(st.settings.count_up, false, "only a real true turns counting on");
  assert.equal(lg.settings.scroll, false, "logos stay still by default");
  assert.deepEqual(countParts("30 days"), { pre: "", num: "30", post: " days" });
  assert.deepEqual(countParts("100%"), { pre: "", num: "100", post: "%" });
  assert.deepEqual(countParts("€1,250.50+"), { pre: "€", num: "1,250.50", post: "+" });
  assert.equal(countParts("0"), null, "zero has nothing to count");
  assert.equal(countParts("Soon"), null);
  assert.deepEqual(countParts("24/7"), { pre: "", num: "24", post: "/7" }, "only the leading number moves");
  assert.equal(countParts("Version 2"), null, "a figure with more than three characters before the number stays still");
});

test("feature grid, timeline and image motion: settings are validated and capped", () => {
  const t = clone(base);
  t.groups.home = [
    { id: "fg", type: "feature-grid", settings: { layout: "mosaic", card_style: "light" }, blocks: Array.from({ length: 12 }, (_, i) => ({ id: `f${i}`, type: "card", settings: { title: `F${i}`, link: "javascript:x" } })) },
    { id: "tl", type: "timeline", settings: { heading: "Steps" }, blocks: Array.from({ length: 10 }, (_, i) => ({ id: `s${i}`, type: "step", settings: { title: `S${i}`, code: "x".repeat(2000) } })) },
    { id: "iw", type: "image-with-text", settings: { motion: "spin", chip_label: "Paid", chip_tone: "pink" }, blocks: [] },
  ] as any;
  const out = normalizeTheme(clone(t), base);
  const [fg, tl, iw] = out.groups.home;
  assert.equal(fg.settings.layout, "bento", "an unknown layout falls back to the default");
  assert.equal(fg.blocks!.length, SECTIONS["feature-grid"].maxBlocks);
  assert.equal(fg.blocks![0].settings.link, "", "unsafe links are dropped");
  assert.equal(tl.blocks!.length, SECTIONS.timeline.maxBlocks, "at most eight steps");
  assert.equal(tl.blocks![0].settings.code.length, 1200, "code is capped");
  assert.equal(iw.settings.motion, "none", "an unknown motion falls back to none");
  assert.equal(iw.settings.chip_label, "Paid");
  assert.equal(iw.settings.chip_tone, "ok");
  assert.deepEqual(normalizeTheme(clone(out), base), out, "normalizing twice changes nothing");
});

test("product reviews: a section after the product, once, drawn only while reviews are on", () => {
  assert.equal(SECTIONS["product-reviews"].limit, 1);
  assert.deepEqual(SECTIONS["product-reviews"].groups, ["product"]);
  const rv = base.groups.product.find((n) => n.type === "product-reviews")!;
  assert.deepEqual(rv.settings, { heading: "Customer reviews", show_form: true, empty_text: "No reviews yet.", color_scheme: "scheme-1" });
  // A theme saved before reviews existed gets the section once; removing it sticks.
  const old = clone(base) as any; old.introduced = ["product-recommendations"]; old.groups.product = old.groups.product.filter((n: any) => n.type !== "product-reviews");
  const up = normalizeTheme(old, base);
  assert.deepEqual(up.groups.product.map((n) => n.type), ["product-main", "product-reviews", "product-recommendations"]);
  const removed = clone(up) as any; removed.groups.product = removed.groups.product.filter((n: any) => n.type !== "product-reviews");
  assert.ok(!normalizeTheme(removed, base).groups.product.some((n) => n.type === "product-reviews"));
});

test("theme editor gaps: showcase motion, blog carousel, section panel, card hover picture", () => {
  const sec = (t: string, id: string) => SECTIONS[t].settings.find((s) => s.id === id) as any;
  // Showcase gets the same motion setting as image-with-text, off by default.
  assert.deepEqual(sec("showcase", "motion").options, sec("image-with-text", "motion").options);
  assert.equal(sec("showcase", "motion").default, "none");
  // Blog posts: carousel is an option, the grid stays the default.
  assert.deepEqual(sec("blog-posts", "layout").options.map((o: any) => o.value), ["grid", "carousel"]);
  assert.equal(sec("blog-posts", "layout").default, "grid");
  // Panel: off by default on the content sections, absent from full-bleed ones and the header and footer.
  for (const t of ["rich-text", "featured-products", "image-with-text", "blog-posts", "newsletter", "multicolumn"]) {
    assert.equal(sec(t, "panel").type, "checkbox", t);
    assert.equal(sec(t, "panel").default, false, t);
  }
  for (const t of ["header", "footer", "image-banner", "hero", "showcase", "slideshow"]) assert.equal(sec(t, "panel"), undefined, t);
  // A panel keeps a narrow section's own width cap (newsletter, FAQ, comparison, code, narrow text).
  const boxRule = THEME_CSS.match(/\.t-section\.has-box>\.t-wrap\{[^}]*\}/);
  assert.ok(boxRule);
  assert.doesNotMatch(boxRule[0], /max-width/);
  // Card hover picture: off by default, so no hover rules for existing shops.
  assert.equal(base.settings.card_hover_image, false);
  assert.doesNotMatch(themeCss(base), /p-img2/);
  const on = clone(base);
  on.settings.card_hover_image = true;
  const css = themeCss(normalizeTheme(on, base));
  assert.match(css, /@media \(hover:hover\)\{\.p-card \.p-img \.p-img2/);
  assert.match(css, /prefers-reduced-motion:reduce\)\{\.p-card \.p-img \.p-img2\{transition:none/);
});

test("theme editor gaps: new values are coerced and old themes get the defaults", () => {
  const t = clone(base);
  const show = { id: "sh1", type: "showcase", settings: { motion: "grow" }, blocks: [] };
  const blog = { id: "bl1", type: "blog-posts", settings: { layout: "carousel", panel: true }, blocks: [] };
  const bad = { id: "bl2", type: "blog-posts", settings: { layout: "sideways", panel: "yes" }, blocks: [] };
  t.groups.home.push(show as any, blog as any, bad as any);
  const n = normalizeTheme(t, base);
  const get = (id: string) => n.groups.home.find((x) => x.id === id)!;
  assert.equal(get("sh1").settings.motion, "grow");
  assert.equal(get("bl1").settings.layout, "carousel");
  assert.equal(get("bl1").settings.panel, true);
  assert.equal(get("bl2").settings.layout, "grid");
  assert.equal(get("bl2").settings.panel, false);
  // A theme saved before these settings existed still validates and picks up the defaults.
  const old = clone(base);
  delete (old.settings as any).card_hover_image;
  assert.equal(normalizeTheme(old, base).settings.card_hover_image, false);
});

test("theme editor gaps: the showcase clips with overflow:clip and the signup input fills a stacked form", () => {
  const css = THEME_CSS;
  assert.match(css, /\.t-show\{[^}]*overflow:clip/);
  assert.match(css, /\.t-show-back,\.t-show-front\{[^}]*overflow:clip/);
  assert.match(css, /\.t-signup\{flex-direction:column\}\.t-signup input\{flex:none;width:100%\}/);
});

test("code block tabs are optional: up to six, each with a name and code", () => {
  const t = clone(base);
  t.groups.home.push({ id: "ct", type: "code", settings: { heading: "Try it", code: "npm install" }, blocks: Array.from({ length: 8 }, (_, i) => ({ id: `t${i}`, type: "tab", settings: { label: `L${i}`, code: "x".repeat(3000) } })) } as any);
  const n = normalizeTheme(t, base).groups.home.find((x) => x.id === "ct")!;
  assert.equal(n.blocks!.length, 6, "at most six tabs");
  assert.equal(n.blocks![0].settings.code.length, 2000, "tab code is capped");
  // A code block saved before tabs existed still validates with no tabs.
  const old = clone(base);
  old.groups.home.push({ id: "cs", type: "code", settings: { heading: "Try it", code: "npm install" } } as any);
  const o = normalizeTheme(old, base).groups.home.find((x) => x.id === "cs")!;
  assert.equal(o.settings.code, "npm install");
  assert.equal(o.blocks?.length ?? 0, 0);
});

test("hero command is optional, one line, capped, and empty by default", () => {
  const def = SECTIONS.hero.settings.find((x) => x.id === "command")!;
  assert.equal((def as any).default, "");
  const t = clone(base);
  t.groups.home.unshift({ id: "hc", type: "hero", settings: { heading: "H", command: `npm install\nmore ${"x".repeat(300)}` } } as any);
  const h = normalizeTheme(t, base).groups.home.find((x) => x.id === "hc")!;
  assert.ok(h.settings.command.length <= 160, "capped at 160");
  assert.doesNotMatch(h.settings.command, /\n/, "one line");
  const t2 = clone(base);
  t2.groups.home.unshift({ id: "h0", type: "hero", settings: { heading: "H" } } as any);
  assert.equal(normalizeTheme(t2, base).groups.home.find((x) => x.id === "h0")!.settings.command, "");
});

test("light/dark switch: off by default, and when on every other scheme takes the chosen scheme's colors", () => {
  assert.doesNotMatch(themeCss(base), /data-mode=alt/);
  assert.equal(base.settings.mode_switch, false);
  const t = clone(base);
  t.settings.mode_switch = true;
  t.settings.alt_scheme = "scheme-1";
  const css = themeCss(normalizeTheme(t, base));
  const others = base.schemes.filter((x) => x.id !== "scheme-1");
  assert.ok(others.length > 0);
  for (const x of others) assert.match(css, new RegExp(`html\\[data-mode=alt\\] \\.scheme-${x.id}[,{]`));
  assert.doesNotMatch(css, /html\[data-mode=alt\] \.scheme-scheme-1[,{]/);
  assert.match(css, /\.t-mode\{position:fixed;right:20px;bottom:20px/);
  assert.equal(modeAvailable(normalizeTheme(t, base)), true);
  // With a single scheme there is nothing to switch to: no button, no CSS.
  const one = clone(normalizeTheme(t, base));
  one.schemes = one.schemes.slice(0, 1);
  one.settings.alt_scheme = one.schemes[0].id;
  assert.equal(modeAvailable(one), false);
  assert.doesNotMatch(themeCss(one), /data-mode=alt/);
  // A scheme that does not exist falls back to a real one.
  t.settings.alt_scheme = "nope";
  assert.ok(base.schemes.some((x) => x.id === normalizeTheme(t, base).settings.alt_scheme));
});

test("feature grid: scrolling row layout, optional filter buttons and a tag per feature, up to twelve features", () => {
  const sec = SECTIONS["feature-grid"];
  assert.equal(sec.maxBlocks, 12);
  assert.equal((sec.settings.find((x) => x.id === "filters") as any).default, false);
  const layout = sec.settings.find((x) => x.id === "layout") as any;
  assert.ok(layout.options.some((o: any) => o.value === "carousel" || o[0] === "carousel"));
  const t = clone(base);
  t.groups.home.push({ id: "fg", type: "feature-grid", settings: { heading: "H", layout: "carousel", filters: true }, blocks: Array.from({ length: 14 }, (_, i) => ({ id: `c${i}`, type: "card", settings: { title: `T${i}`, tag: "x".repeat(50) } })) } as any);
  const n = normalizeTheme(t, base).groups.home.find((x) => x.id === "fg")!;
  assert.equal(n.settings.layout, "carousel");
  assert.equal(n.blocks!.length, 12);
  assert.equal(n.blocks![0].settings.tag.length, 30, "tag is capped");
  // A feature saved before tags existed has an empty tag.
  const old = clone(base);
  old.groups.home.push({ id: "fo", type: "feature-grid", settings: { heading: "H" }, blocks: [{ id: "a", type: "card", settings: { title: "A" } }] } as any);
  assert.equal(normalizeTheme(old, base).groups.home.find((x) => x.id === "fo")!.blocks![0].settings.tag, "");
});

test("feature grid filter buttons have their own class and leave the showcase chips alone", () => {
  assert.match(THEME_CSS, /\.t-fchip\{height:34px/);
  assert.doesNotMatch(THEME_CSS, /\.t-chip\{height:34px/);
  assert.doesNotMatch(THEME_CSS, /\.t-chip\[aria-pressed/);
});

test('html section: keeps safe markup, links and the hooks of the shop scripts', () => {
  const out = sanitizeHtml('<div class="a" id="h-x" style="color:red;padding:4px"><a href="/Shop_1?a=1&amp;b=2">x</a><a href="mailto:a@example.com">m</a><a href="https://example.com/Path">h</a><svg viewBox="0 0 2 2"><path d="M0 0"/></svg><div data-code-tabs><button data-code-tab="0">t</button></div></div>');
  assert.match(out, /<div class="a" id="h-x" style="color:red;padding:4px">/);
  assert.match(out, /href="\/Shop_1\?a=1&amp;b=2"/);
  assert.match(out, /href="mailto:a@example\.com"/);
  assert.match(out, /href="https:\/\/example\.com\/Path"/);
  assert.match(out, /viewBox="0 0 2 2"/);
  assert.match(out, /data-code-tab="0"/);
});
test('html section: drops scripts, handlers, forms and bad links', () => {
  const out = sanitizeHtml('<script>alert(1)</script><img src="https://evil.example/x.png" onerror="alert(1)"><a href="javascript:alert(1)" onclick="x()">a</a><form action="/x"><input name="a"></form><iframe src="/x"></iframe><!-- c --><style>*{}</style>');
  assert.doesNotMatch(out, /script|alert|onerror|onclick|javascript|<form|<input|iframe|evil\.example|<style|--/i);
  assert.match(out, /<a>a<\/a>/);
});
test('html section: images stay on this site, whatever the spelling', () => {
  for (const src of ['https://evil.example/p.png', '//evil.example/p.png', '/\\evil.example/p.png', '/&#47;evil.example/p.png', '/a?x=1&y=2', 'data:image/png;base64,AA']) {
    assert.doesNotMatch(sanitizeHtml(`<img src="${src}">`), /src=/, src);
  }
  assert.match(sanitizeHtml('<img src="/site/a-b_1.svg">'), /src="\/site\/a-b_1\.svg"/);
});
test('html section: links cannot point at another host by a trick', () => {
  for (const h of ['//evil.example', '/\\evil.example', '/&#47;evil.example', '/&sol;evil.example', 'http://example.com', 'data:text/html,x', 'java\tscript:x']) {
    assert.doesNotMatch(sanitizeHtml(`<a href="${h}">a</a>`), /href=/, h);
  }
});
test('html section: style keeps a few properties and nothing that loads or covers the page', () => {
  const bad = ['background:image-set("https://x.example/a" 1x)', 'background:url(/a)', 'position:fixed;inset:0;z-index:9', 'width:expression(alert(1))', 'color:red;background:-webkit-image-set(x)', 'padding:attr(x)'];
  for (const st of bad) assert.doesNotMatch(sanitizeHtml(`<div style='${st}'>d</div>`), /image-set|url|position|inset|z-index|expression|attr/i, st);
  assert.match(sanitizeHtml('<div style="color:rgb(1,2,3);gap:calc(1px + 2px);position:fixed">d</div>'), /style="color:rgb\(1,2,3\);gap:calc\(1px \+ 2px\)"/);
});
test('html section: ids need the h- prefix, so they cannot clash with the shop scripts', () => {
  assert.doesNotMatch(sanitizeHtml('<div id="theme-css">a</div>'), /id=/);
  assert.doesNotMatch(sanitizeHtml('<div id="s-hero">a</div>'), /id=/);
  assert.match(sanitizeHtml('<div id="h-how">a</div>'), /id="h-how"/);
});
test('html section: closes open tags, escapes stray angle brackets and copes with hostile input', () => {
  assert.equal(sanitizeHtml('<div><p>a < b'), '<div><p>a &lt; b</p></div>');
  const started = Date.now();
  sanitizeHtml('<a ' + 'x="1" '.repeat(5000), 30000);
  sanitizeHtml('<div'.repeat(10000) + '>' + '<p class="'.repeat(3000), 30000);
  assert.ok(Date.now() - started < 5000);
});
test('html section: paint attributes cannot load anything', () => {
  assert.doesNotMatch(sanitizeHtml('<svg><rect fill="url(https://evil.example/x.svg#g)" stroke="url(/x)"/></svg>'), /fill=|stroke=|evil/);
  assert.match(sanitizeHtml('<svg><rect fill="#0B6B5C" stroke="url(#g)"/></svg>'), /fill="#0B6B5C" stroke="url\(#g\)"/);
});
test('html section: a stray input or link does not swallow the rest', () => {
  assert.equal(sanitizeHtml('<p>a</p><input type="checkbox"><link rel="x"><p>b</p>'), '<p>a</p><p>b</p>');
});
test('html section: a staff save keeps the stored HTML and CSS, and new HTML sections start empty', () => {
  const html = (id: string, code: string) => ({ id, type: 'html', settings: { code, color_scheme: 'scheme-1' }, blocks: [] }) as any;
  const base = defaultTheme({ store_name: 'S', announcement: '', contact_email: 'a@example.com' } as any);
  const current = { ...base, settings: { ...base.settings, custom_css: 'a{}' }, groups: { ...base.groups, home: [html('keep', '<p>owner</p>')], 'page-x': [html('moved', '<p>moved</p>')] } } as any;
  const incoming = { ...base, settings: { ...base.settings, custom_css: 'evil{}' }, groups: { ...base.groups, home: [html('keep', '<p>staff</p>'), html('new', '<p>new</p>')], 'page-x': [html('moved', '<b>x</b>')], page: [html('moved', '<i>y</i>')] } } as any;
  const out = keepOwnerOnly(incoming, current);
  assert.equal(out.settings.custom_css, 'a{}');
  assert.equal(out.groups.home![0]!.settings.code, '<p>owner</p>');
  assert.equal(out.groups.home![1]!.settings.code, '');
  assert.equal(out.groups['page-x']![0]!.settings.code, '<p>moved</p>');
  assert.equal(out.groups.page![0]!.settings.code, '<p>moved</p>', 'a section that moves to another group keeps the stored code by id');
});
test('html section: it is only accepted in the home and page groups', () => {
  const base = defaultTheme({ store_name: 'S', announcement: '', contact_email: 'a@example.com' } as any);
  const node = { id: 'h1', type: 'html', settings: { code: '<p>x</p>', color_scheme: 'scheme-1' }, blocks: [] };
  const t = normalizeTheme({ ...base, groups: { ...base.groups, header: [node], footer: [node], home: [node] } } as any, base);
  assert.ok(!t.groups.header!.some((n) => n.type === 'html'), 'not in the header');
  assert.ok(!t.groups.footer!.some((n) => n.type === 'html'), 'not in the footer');
  assert.ok(t.groups.home!.some((n) => n.type === 'html' && n.settings.code === '<p>x</p>'));
});
