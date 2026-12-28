// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

// Translated options, variant names, add-ons, details and theme text (core/textTranslations.ts): what is shown
// changes, what a variant, an add-on or an order is found and priced by never does.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { applyMigrations } from "./sql.ts";
import type { Addon } from "../src/core/addons.ts";
import { getProduct, getProducts, resolveKey } from "../src/core/catalog.ts";
import { facetsOf, applyFilters, parseFilters } from "../src/core/filters.ts";
import { linesIn } from "../src/core/lineText.ts";
import { packedOf } from "../src/core/packedVariants.ts";
import { createOrderId, reserveOrder } from "../src/core/stock.ts";
import { allTexts, approveTextStatements, catalogTexts, hasWords, machineTextStatements, readTexts, saveTextStatements, storedTexts, textHash, translateTitle, type TextScope } from "../src/core/textTranslations.ts";
import { saveStatements } from "../src/core/translations.ts";
import { withLang } from "../src/i18n/index.ts";
import { getLines, getOrder } from "../src/lib/orders.ts";
import { orderPaidEmail } from "../src/lib/mail.ts";
import { DEFAULT_SETTINGS } from "../src/lib/settings.ts";
import { baseTheme } from "../src/theme/store.ts";
import { localizeTheme, themeTexts } from "../src/theme/texts.ts";
import { normalizeTheme, type Theme } from "../src/theme/schema.ts";

let mf: Miniflare;
let db: any;
const ADDONS: Addon[] = [
  { id: "aaaa1111", kind: "text", name: "Engraving", help: "Inside the band", required: false, price: 1000, max: 10, choices: [] },
  { id: "bbbb2222", kind: "choice", name: "Box", help: "", required: false, price: 0, max: 0, choices: [{ id: "dddd4444", label: "Oak", price: 0 }] },
];
const save = async (scope: TextScope, lang: "fr" | "de", values: Record<string, string>) => db.batch(await saveTextStatements(db, scope, lang, new Map(Object.entries(values))));
const fr = <T>(fn: () => Promise<T>, machine = true) => withLang("fr", fn, "fr", machine);

before(async () => {
  mf = newMiniflare({ modules: true, script: "export default { fetch: () => new Response() }", d1Databases: { DB: "texts" } });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  const options = JSON.stringify([{ name: "Size", values: ["Small", "Large"] }, { name: "Finish", values: ["Proof"] }]);
  await db.batch([
    db.prepare("INSERT INTO products (slug, name, price_cents, status, options, addons, specs, created_at, updated_at) VALUES ('ring', 'Ring', 3000, 'active', ?1, ?2, ?3, 1, 1)")
      .bind(options, JSON.stringify(ADDONS), JSON.stringify([{ label: "Metal", value: "Copper" }, { label: "Weight", value: "24" }])),
    db.prepare("INSERT INTO products (slug, name, price_cents, status, options, created_at, updated_at) VALUES ('shirt', 'Shirt', 2000, 'active', '[{\"name\":\"Size\",\"values\":[\"Large\"]}]', 1, 1)"),
    db.prepare("INSERT INTO product_variants (product_slug, id, option1, option2, price_cents, position) VALUES ('ring', 'a0000001', 'Small', 'Proof', 3000, 0)"),
    db.prepare("INSERT INTO product_variants (product_slug, id, option1, option2, price_cents, position) VALUES ('ring', 'a0000002', 'Large', 'Proof', 3500, 1)"),
    db.prepare("INSERT INTO product_variants (product_slug, id, option1, price_cents, position) VALUES ('shirt', 'a0000001', 'Large', 2000, 0)"),
    ...["ring", "ring:a0000001", "ring:a0000002", "shirt", "shirt:a0000001"].map((k) => db.prepare("INSERT OR REPLACE INTO stock (slug, qty) VALUES (?1, 20)").bind(k)),
  ]);
});
after(() => mf.dispose());
beforeEach(() => db.batch([db.prepare("DELETE FROM text_translations"), db.prepare("DELETE FROM translations")]));

test("a product's short texts are listed once, and figures are left out", async () => {
  const p = (await getProduct(db, "ring"))!;
  assert.deepEqual(catalogTexts(p).map((x) => x.text), ["Size", "Small", "Large", "Finish", "Proof", "Engraving", "Inside the band", "Box", "Oak", "Metal", "Copper", "Weight"]);
  assert.equal(hasWords("24 × 3"), false);
  assert.equal(hasWords("Größe"), true);
  assert.match(await textHash("Large"), /^[0-9a-f]{32}$/);
});

test("a word is translated once for every product, and what a variant is found by stays", async () => {
  await save("catalog", "fr", { Size: "Taille", Large: "Grand", Engraving: "Gravure", Oak: "Chêne", Metal: "Métal", Copper: "Cuivre" });
  const p = (await fr(() => getProduct(db, "ring")))!;
  assert.deepEqual(p.options[0], { name: "Size", values: ["Small", "Large"], label: "Taille", valueLabels: ["Small", "Grand"] });
  assert.deepEqual(p.variants.map((v) => [v.key, v.title, v.options]), [["ring:a0000001", "Small / Proof", ["Small", "Proof"]], ["ring:a0000002", "Grand / Proof", ["Large", "Proof"]]]);
  assert.deepEqual([p.addons![0].name, p.addons![0].help, p.addons![1].choices[0]], ["Gravure", "Inside the band", { id: "dddd4444", label: "Chêne", price: 0 }]);
  assert.deepEqual(p.specs[0], { label: "Métal", value: "Cuivre" });
  // Orders are priced from this, and it never changes.
  assert.equal(p.addonsRaw, JSON.stringify(ADDONS));
  assert.equal(resolveKey(p, "ring:a0000002")!.priceCents, 3500);
  const shirt = (await fr(() => getProducts(db, ["shirt"]))).get("shirt")!;
  assert.equal(shirt.variants[0].title, "Grand");
  // The default language, the admin and every program see the shop's own words.
  assert.equal((await getProduct(db, "ring"))!.options[0].label, undefined);
  assert.equal((await withLang("de", () => getProduct(db, "ring"), "de"))!.variants[1].title, "Large / Proof");
});

test("many variants in short form carry the translated names next to the values", async () => {
  await save("catalog", "fr", { Large: "Grand" });
  const p = (await fr(() => getProduct(db, "ring")))!;
  assert.deepEqual([packedOf([p], {}, {}).packed!.ring.values[0], packedOf([p], {}, {}).packed!.ring.labels![0]], [["Small", "Large"], ["Small", "Grand"]]);
  assert.equal(packedOf([(await getProduct(db, "ring"))!], {}, {}).packed!.ring.labels, undefined);
});

test("filters read translated and keep the shop's own words in the address", async () => {
  await save("catalog", "fr", { Size: "Taille", Large: "Grand" });
  const list = [...(await fr(() => getProducts(db, ["ring", "shirt"]))).values()];
  const facets = facetsOf(list);
  assert.deepEqual(facets.options[0], { name: "Size", label: "Taille", values: ["Small", "Large"], labels: ["Small", "Grand"] });
  const f = parseFilters(new URLSearchParams("o.Size=Large"), facets);
  assert.deepEqual(f.options, { Size: ["Large"] });
  assert.equal(applyFilters(list, {}, f).length, 2);
});

test("machine drafts never replace a person's words, can be approved, and stay hidden while approval is required", async () => {
  await save("catalog", "fr", { Large: "Grand" });
  await db.batch(await machineTextStatements(db, "catalog", "fr", new Map([["Large", "Gros"], ["Small", "Petit"]])));
  assert.deepEqual([...await readTexts(db, "catalog", ["Large", "Small", "Large"], "fr")].sort(), [["Large", "Grand"], ["Small", "Petit"]]);
  assert.equal((await fr(() => getProduct(db, "ring"), false))!.options[0].valueLabels![0], "Small");
  assert.equal((await storedTexts(db, "catalog", ["Small"], "fr")).Small.source, "machine");
  await db.batch(await approveTextStatements(db, "catalog", "fr", ["Small"]));
  assert.equal((await fr(() => getProduct(db, "ring"), false))!.options[0].valueLabels![0], "Petit");
  await save("catalog", "fr", { Small: "" });
  assert.deepEqual(Object.keys(await allTexts(db, "catalog", "fr")), ["Large"]);
});

test("a changed text asks for a new translation, and gets its old one back when it is changed back", async () => {
  await save("catalog", "fr", { Large: "Grand" });
  assert.equal((await readTexts(db, "catalog", ["large"], "fr")).size, 0);
  assert.equal((await readTexts(db, "catalog", ["Large"], "fr")).get("Large"), "Grand");
  assert.equal(translateTitle("Large / Proof", new Map([["Large", "Grand"]])), "Grand / Proof");
});

test("more words than one query can bind are read in parts", async () => {
  const many = Object.fromEntries(Array.from({ length: 230 }, (_, i) => [`Colour ${i}`, `Couleur ${i}`]));
  await save("catalog", "fr", many);
  assert.equal((await readTexts(db, "catalog", Object.keys(many), "fr")).size, 230);
});

test("an order keeps the shop's words; its buyer reads theirs on the order page and in the emails", async () => {
  await save("catalog", "fr", { Large: "Grand", Box: "Écrin", Oak: "Chêne" });
  await db.batch(saveStatements(db, "product", "ring", "fr", { name: "Bague" }));
  const id = createOrderId();
  await reserveOrder(db, { id, lines: [{ slug: "ring:a0000002", quantity: 1, addons: [{ units: 1, picks: { bbbb2222: "dddd4444" } }] }], buyerName: "T", buyerEmail: "t@example.com", buyerCountry: "France", lang: "fr" });
  const stored = await db.prepare("SELECT variant_title FROM order_lines WHERE order_id = ?1").bind(id).first();
  assert.equal(stored.variant_title, "Large / Proof");
  const lines = await getLines(db, id);
  // Staff, invoices, webhooks and the timeline.
  assert.deepEqual([lines[0].name, lines[0].addons![0].items[0].choice], ["Ring — Large / Proof", "Oak"]);
  const shown = await linesIn(db, lines, "fr", false);
  assert.deepEqual([shown[0].name, shown[0].addons![0].items[0].name, shown[0].addons![0].items[0].choice], ["Bague — Grand / Proof", "Écrin", "Chêne"]);
  const o = (await getOrder(db, id))!;
  const mail = (s: object) => orderPaidEmail({ ...DEFAULT_SETTINGS, default_language: "en", ...s } as never, o, lines, "https://shop.example.com/x");
  assert.match(mail({ languages: "fr" }).html, /Bague — Grand \/ Proof[\s\S]*Écrin: Chêne/);
  // French was turned off since: the email is in the default language, and so are its items.
  assert.match(mail({ languages: "" }).html, /Ring — Large \/ Proof/);
  // Waiting for approval: not shown either.
  await db.prepare("UPDATE text_translations SET source = 'machine'").run();
  await db.prepare("INSERT OR REPLACE INTO cms_settings (key, value) VALUES ('machine_translation_approval', '1')").run();
  assert.equal((await getLines(db, id))[0].inLang!.name, "Bague — Large / Proof");
  await db.prepare("DELETE FROM cms_settings WHERE key = 'machine_translation_approval'").run();
});

// ── Theme ────────────────────────────────────────────────────────────────
const theme = (): Theme => {
  const base = baseTheme(DEFAULT_SETTINGS);
  return normalizeTheme({
    ...structuredClone(base),
    groups: {
      ...structuredClone(base.groups),
      home: [
        { id: "a", type: "image-banner", settings: { image_alt: "A mug" }, blocks: [{ id: "b", type: "heading", settings: { text: "Made by hand" } }, { id: "c", type: "buttons", settings: { label_1: "See all", link_1: "/shop" } }] },
        { id: "d", type: "html", settings: { code: "<p>Hello</p>" } },
        { id: "e", type: "newsletter", settings: { tag: "waitlist" } },
      ],
      header: base.groups.header.map((n) => (n.type === "header" ? { ...n, settings: { ...n.settings, menu: [{ label: "Shop", url: "/shop", links: [{ label: "New in", url: "/collections/new" }] }] } } : n)),
    },
  }, base);
};

test("every text of the theme and its menus is found; code, commands and tags are not", () => {
  const texts = themeTexts(theme()), all = texts.map((x) => x.text);
  for (const x of ["A mug", "Made by hand", "See all", "Shop", "New in", "<p>Hello</p>"]) assert.ok(all.includes(x), x);
  for (const x of ["waitlist", "/shop"]) assert.equal(all.includes(x), false, x);
  assert.match(texts.find((x) => x.text === "Made by hand")!.where, /^Home page: /);
  assert.equal(new Set(all).size, all.length);
  // Custom HTML is the owner's: a member of staff can't put other code there through a translation.
  assert.equal(texts.filter((x) => x.text.startsWith("<p>")).every((x) => x.ownerOnly), true);
});

test("the theme is shown in the page's language, links and layout untouched", async () => {
  const own = theme();
  await save("theme", "fr", { "Made by hand": "Fait main", "New in": "Nouveautés", "A shop.": "Une boutique." });
  const r = await fr(() => localizeTheme(db, own, "A shop."));
  const banner = r.theme.groups.home[0], head = r.theme.groups.header.find((n) => n.type === "header")!;
  assert.deepEqual([banner.blocks![0].settings.text, banner.blocks![1].settings.link_1, r.description], ["Fait main", "/shop", "Une boutique."]);
  assert.deepEqual(head.settings.menu[0], { label: "Shop", url: "/shop", links: [{ label: "Nouveautés", url: "/collections/new" }] });
  // The theme itself is shared by every request: it is never changed.
  assert.equal(own.groups.home[0].blocks![0].settings.text, "Made by hand");
  assert.equal((await localizeTheme(db, own, "A shop.")).theme, own);
  // A word of a product is not a word of the theme.
  await save("catalog", "fr", { "See all": "x" });
  assert.equal((await fr(() => localizeTheme(db, own, ""))).theme.groups.home[0].blocks![1].settings.label_1, "See all");
});
