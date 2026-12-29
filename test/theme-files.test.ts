// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { assetsOf, fileName, forSharing, FORMAT, fromBase64, hasCode, linksOut, mentions, pagesLinked, readFile, readPages, toBase64, unknownSections, withoutCode } from "../src/theme/files.ts";
import { addFromFile, addPages, exportKept, getKept, keepTheme, listKept, MAX_KEPT } from "../src/lib/themeLibrary.ts";
import { baseTheme } from "../src/theme/store.ts";
import { normalizeTheme } from "../src/theme/schema.ts";

const S = { store_name: "Example Store", announcement: "", contact_email: "shop@example.com" } as any;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6]);
const WOFF = new Uint8Array(64); WOFF.set([0x77, 0x4f, 0x46, 0x32]);
const IMG = "theme/0123456789abcdef.png", FONT = "fonts/fedcba9876543210.woff2";

/** D1 and R2, as far as the library uses them. */
function env() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../migrations/0100_theme_library.sql", import.meta.url), "utf8"));
  db.exec(readFileSync(new URL("../migrations/0104_directory.sql", import.meta.url), "utf8").split("\n").filter((l) => l.includes("theme_library")).join("\n"));
  db.exec("CREATE TABLE pages (handle TEXT PRIMARY KEY, title TEXT, body TEXT, status TEXT, seo_title TEXT, seo_description TEXT, template TEXT, created_at INTEGER, updated_at INTEGER)");
  const prepare = (sql: string) => {
    let args: any[] = [];
    const st = {
      bind: (...a: any[]) => { args = a; return st; },
      first: async () => db.prepare(sql).get(...args) ?? null,
      all: async () => ({ results: db.prepare(sql).all(...args) }),
      run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } }),
    };
    return st;
  };
  const files = new Map<string, Uint8Array>();
  const MEDIA = {
    get: async (k: string) => { const b = files.get(k); return b ? { size: b.length, arrayBuffer: async () => b.slice().buffer, body: { cancel: async () => {} } } : null; },
    put: async (k: string, b: Uint8Array) => { files.set(k, b); },
    delete: async (k: string) => { files.delete(k); },
    list: async () => ({ objects: [...files].map(([key, b]) => ({ key, size: b.length })), truncated: false }),
  };
  const DB = { prepare, batch: async (l: any[]) => { for (const s of l) await s.run(); } };
  return { env: { DB, MEDIA, CORE_VERSION: "1.12.0" } as any, files, db };
}

/** A theme with one of everything a file has to carry or leave behind. */
function sample() {
  const t = structuredClone(baseTheme(S)) as any;
  t.fonts = [{ id: "custom-aaaaaaaaaaaaaaaa", name: "My Font", ref: `media:${FONT}` }];
  Object.assign(t.settings, { logo: `media:${IMG}`, heading_font: "custom-aaaaaaaaaaaaaaaa", social_x: "https://x.com/example", custom_css: ".a{color:red}" });
  t.groups.home = [
    { id: "pic", type: "image-with-text", settings: { image: `media:${IMG}` }, blocks: [] },
    { id: "code", type: "html", settings: { code: "<p>hello</p>" } },
    { id: "col", type: "featured-products", settings: { collection: "hats", products: ["cap"] } },
    { id: "deploy", type: "image-with-text", settings: { image: "/site/hero.webp" }, blocks: [] },
  ];
  t.groups.header = [{ id: "header", type: "header", settings: { menu: [{ label: "About", url: "/pages/about" }, { label: "Out", url: "https://www.example.org/x" }] } }];
  return normalizeTheme(t, baseTheme(S));
}
const page = { handle: "about", label: "About", title: "About", template: "", body: `Write to hello@example.com\n\n![x](/media/${IMG})`, seoDescription: "" };
const find = (t: any, id: string) => Object.values(t.groups).flat().find((n: any) => n.id === id) as any;

test("what a shared theme leaves behind", () => {
  const t = sample(), s = forSharing(t);
  assert.equal(s.settings.logo, "");
  assert.equal(s.settings.social_x, "");
  assert.equal(find(s, "col").settings.collection, "");
  assert.deepEqual(find(s, "col").settings.products, []);
  assert.equal(find(s, "deploy").settings.image, "", "a picture of the deployment is not in the file");
  assert.equal(find(s, "pic").settings.image, `media:${IMG}`);
  assert.equal(t.settings.logo, `media:${IMG}`, "the theme itself is not changed");
  assert.ok(hasCode(t));
  const plain = withoutCode(t);
  assert.ok(!hasCode(plain) && !find(plain, "code") && plain.settings.custom_css === "");
});

test("what someone should know before sharing or using a theme", () => {
  const t = sample();
  assert.deepEqual(mentions(t, [page], "Example Store").emails, ["shop@example.com", "hello@example.com"], "the contact address of the default footer counts too");
  assert.equal(mentions(withoutCode(t), [], "Nobody Else Ltd").name, false);
  assert.equal(mentions(t, [{ ...page, body: "We are EXAMPLE store" }], "Example Store").name, true);
  assert.deepEqual(linksOut(withoutCode(t)), ["example.org", "x.com"]);
  assert.deepEqual(pagesLinked(t).filter((h) => h === "about"), ["about"]);
  assert.deepEqual(assetsOf(t, [page]).sort(), [FONT, IMG].sort());
});

test("a theme goes out as a file and comes into another shop, pictures, fonts and pages included", async () => {
  const a = env(), b = env();
  a.files.set(IMG, PNG); a.files.set(FONT, WOFF);
  const saved = await keepTheme(a.env.DB, { name: "Calm", about: "Quiet", author: "Someone", source: "saved" }, sample(), [page], "x") as { id: number };
  const out = await exportKept(a.env, (await getKept(a.env.DB, S, saved.id))!) as { text: string };
  const raw = JSON.parse(out.text);
  assert.equal(raw.format, FORMAT);
  assert.equal(raw.made_with, "1.12.0");
  assert.deepEqual(Object.keys(raw.assets).sort(), [FONT, IMG].sort());

  const got = await addFromFile(b.env, S, new File([out.text], "calm.bitpify-theme.json"), "y") as { id: number; unknown: string[] };
  assert.deepEqual(got.unknown, []);
  const k = (await getKept(b.env.DB, S, got.id))!;
  assert.deepEqual([k.name, k.about, k.author, k.source], ["Calm", "Quiet", "Someone", "file"]);
  assert.equal(b.files.size, 2);
  const img = String(k.theme.settings.logo).slice(6);
  assert.ok(/^theme\/[a-f0-9]{16}\.png$/.test(img) && img !== IMG && b.files.has(img), "stored under a new name");
  assert.equal(find(k.theme, "pic").settings.image, `media:${img}`);
  assert.ok(b.files.has(k.theme.fonts[0]!.ref.slice(6)) && k.theme.settings.heading_font === k.theme.fonts[0]!.id);
  assert.ok(k.pages[0]!.body.includes(`/media/${img}`), "pictures in a page follow");
});

const add = async (raw: unknown, e = env()) => ({ e, r: await addFromFile(e.env, S, new File([typeof raw === "string" ? raw : JSON.stringify(raw)], "f.json"), "x") as any });
const doc = (over: object = {}) => ({ format: FORMAT, version: 1, name: "N", theme: sample(), assets: {}, pages: [], ...over });

test("files that are refused, with nothing left behind", async () => {
  for (const bad of ["", "nope", "[]", "null", JSON.stringify({ theme: {} }), JSON.stringify(doc({ version: 0 })), JSON.stringify(doc({ theme: null }))]) assert.match((await add(bad)).r.error, /not a theme file/);
  assert.match((await add(doc({ version: 2 }))).r.error, /newer Bitpify/);
  assert.match((await add(doc({ assets: { "../secret": "AAAA" } }))).r.error, /no name that fits/);
  assert.match((await add(doc({ assets: { [IMG]: "%%%" } }))).r.error, /can't be read/);
  const html = await add(doc({ assets: { [FONT]: toBase64(WOFF), [IMG]: toBase64(new TextEncoder().encode("<script>alert(1)</script>")) } }));
  assert.match(html.r.error, /not a PNG/);
  assert.equal(html.e.files.size, 0, "the font stored before it is removed again");
  assert.equal((await listKept(html.e.env.DB)).length, 0);
  assert.match((await add(doc({ theme: { ...sample(), x: "a".repeat(500_000) } }))).r.error, /too large/);
});

test("a picture that is not in the file is left out, and one nothing uses is not stored", async () => {
  const { e, r } = await add(doc({ assets: { "theme/aaaaaaaaaaaaaaaa.png": toBase64(PNG) }, pages: [page] }));
  const k = (await getKept(e.env.DB, S, r.id))!;
  assert.equal(e.files.size, 0);
  assert.equal(k.theme.settings.logo, "");
  assert.equal(find(k.theme, "pic").settings.image, "");
  assert.ok(k.pages[0]!.body.includes("hello@example.com") && !k.pages[0]!.body.includes("/media/"), "nor does a page point to a picture of the shop it came to");
  assert.equal(k.theme.fonts.length, 0);
  assert.notEqual(k.theme.settings.heading_font, "custom-aaaaaaaaaaaaaaaa");
});

test("unsafe or unknown parts of a file don't get in", async () => {
  const t = structuredClone(sample()) as any;
  t.groups.home.push({ id: "future", type: "hologram", settings: {} }, { id: "h", type: "hero", settings: { heading: "Hi" }, blocks: [] });
  t.groups.header[0].settings.menu = [{ label: "Bad", url: "javascript:alert(1)" }];
  t.settings.custom_css = "</style><script>x</script>@import url(//evil.example);";
  const { e, r } = await add(doc({ theme: t, name: "  A\u0000 name \n that wraps ", pages: [{ handle: "Bad Handle", title: "x" }, { handle: "new", title: "reserved" }, { handle: "ok", title: "Ok", template: "missing", body: "b" }, { handle: "ok", title: "Twice" }] }));
  assert.deepEqual(r.unknown, ["hologram"]);
  const k = (await getKept(e.env.DB, S, r.id))!;
  assert.equal(k.name, "A name that wraps");
  const text = JSON.stringify(k.theme);
  assert.ok(!text.includes("javascript:") && !text.includes("<script") && !text.includes("@import"));
  assert.deepEqual(k.pages.map((p) => [p.handle, p.title, p.template]), [["ok", "Ok", ""]]);
  assert.deepEqual(unknownSections({ groups: { home: [{ type: "__proto__" }, null, 3] } }), ["__proto__"]);
  assert.deepEqual(unknownSections(null), []);
});

test("the library has a limit, and a full one stores nothing", async () => {
  const e = env();
  for (let i = 0; i < MAX_KEPT; i++) assert.ok("id" in await keepTheme(e.env.DB, { name: `T${i}`, about: "", author: "", source: "saved" }, baseTheme(S), [], "x"));
  assert.match(((await keepTheme(e.env.DB, { name: "One more", about: "", author: "", source: "saved" }, baseTheme(S), [], "x")) as any).error, /holds up to/);
  assert.match((await add(doc({ assets: { [IMG]: toBase64(PNG) } }), e)).r.error, /holds up to/);
  assert.equal(e.files.size, 0);
});

test("pages are made when missing and rewritten only when asked", async () => {
  const e = env(), two = [page, { ...page, handle: "other", title: "Other" }];
  assert.deepEqual(await addPages(e.env.DB, [page], false), { made: 1, replaced: 0 });
  assert.deepEqual(await addPages(e.env.DB, two.map((p) => ({ ...p, title: "New" })), false), { made: 1, replaced: 0 });
  assert.equal((e.db.prepare("SELECT title FROM pages WHERE handle = 'about'").get() as any).title, "About");
  assert.deepEqual(await addPages(e.env.DB, two.map((p) => ({ ...p, title: "Newer" })), true), { made: 0, replaced: 2 });
  assert.equal((e.db.prepare("SELECT title FROM pages WHERE handle = 'about'").get() as any).title, "Newer");
  assert.deepEqual(await addPages(e.env.DB, [], true), { made: 0, replaced: 0 });
});

test("small parts", () => {
  assert.equal(fileName("Été calme!"), "ete-calme.bitpify-theme.json");
  assert.equal(fileName("主题"), "theme.bitpify-theme.json");
  assert.deepEqual(fromBase64(toBase64(PNG)), PNG);
  assert.equal(fromBase64("%"), null);
  assert.deepEqual(readPages("x"), []);
  assert.equal(readFile("{}").ok, false);
});
