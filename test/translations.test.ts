// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { applyMigrations } from "./sql.ts";
import { getProduct, getProducts, loadProducts } from "../src/core/catalog.ts";
import { collectionProducts, getCollection, matchesRule } from "../src/core/collections.ts";
import { getArticle, getBlog, getPage, loadArticles, loadPolicies } from "../src/core/content.ts";
import { cleanValue, entityTranslations, filledCount, localize, machineUsage, readTranslations, releaseMachineChars, reserveMachineChars, saveStatements, TRANSLATABLE, usageMonth } from "../src/core/translations.ts";
import { contentLang, withLang } from "../src/i18n/index.ts";
import { listedInLanguages } from "../src/i18n/routing.ts";

let mf: Miniflare;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;
const NOW = Date.UTC(2026, 11, 8, 12);

before(async () => {
  mf = newMiniflare({ modules: true, script: `export default { async fetch() { return new Response("ok"); } }`, d1Databases: { DB: "translations-unit" }, d1Persist: false });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  await db.batch([
    db.prepare("INSERT INTO products (slug, name, price_cents, description, status, created_at, updated_at) VALUES ('silver-bar', 'Silver bar', 3000, 'One ounce of silver.', 'active', 1, 1)"),
    db.prepare("INSERT INTO products (slug, name, price_cents, description, status, created_at, updated_at) VALUES ('gold-coin', 'Gold coin', 9000, 'A coin.', 'active', 1, 1)"),
    db.prepare(`INSERT INTO collections (handle, title, kind, rules, created_at, updated_at) VALUES ('silver', 'Silver', 'automated', '[{"field":"title","op":"contains","value":"silver"}]', 1, 1)`),
    db.prepare("INSERT INTO pages (handle, title, body, created_at, updated_at) VALUES ('about', 'About us', 'We sell metal.', 1, 1)"),
    db.prepare("INSERT INTO articles (blog, handle, title, body, status, published_at, created_at, updated_at) VALUES ('news', 'hello', 'Hello', 'First post', 'published', ?1, 1, 1)").bind(NOW - 1000),
    db.prepare("INSERT INTO policies (kind, body, updated_at) VALUES ('refund', '30 days.', 1)"),
  ]);
});
after(async () => { await mf.dispose(); });

const save = (entity: Parameters<typeof saveStatements>[1], id: string, lang: "fr" | "de", values: Record<string, unknown>) =>
  db.batch(saveStatements(db, entity, id, lang, values, NOW));

test("the migration checks entities, languages and sources", async () => {
  const row = (entity: string, lang: string, source = "manual") =>
    db.prepare("INSERT INTO translations (entity, entity_id, field, lang, value, source, updated_at) VALUES (?1, 'x', 'title', ?2, 'v', ?3, 1)").bind(entity, lang, source).run();
  await assert.rejects(row("customer", "fr"), "only content entities");
  await assert.rejects(row("page", "FR"), "lowercase two-letter codes");
  await assert.rejects(row("page", "fr", "robot"), "manual or machine");
  const cols = (await db.prepare("SELECT name FROM pragma_table_info('orders')").all<{ name: string }>()).results.map((r) => r.name);
  assert.ok(cols.includes("lang"), "orders gain a lang column");
});

test("saving cleans each value, upserts as manual and deletes empty fields", async () => {
  await save("product", "silver-bar", "fr", { name: "  Lingot   d'argent  ", description: "Une once\r\nd'argent.", seoTitle: "", bogus: "ignored" });
  let t = await entityTranslations(db, "product", "silver-bar");
  assert.equal(t.fr?.name.value, "Lingot d'argent", "one line, spaces collapsed");
  assert.equal(t.fr?.description.value, "Une once\nd'argent.", "multiline keeps its line breaks");
  assert.equal(t.fr?.name.source, "manual");
  assert.equal(t.fr?.seoTitle, undefined, "an empty value stores nothing");
  assert.equal(t.fr && "bogus" in t.fr, false, "unknown fields are never stored");
  assert.equal(filledCount(t.fr), 2);
  await save("product", "silver-bar", "fr", { description: "" });
  t = await entityTranslations(db, "product", "silver-bar");
  assert.equal(t.fr?.description, undefined, "emptying a field deletes it");
  assert.equal(t.fr?.name.value, "Lingot d'argent", "fields not sent are left alone");
  assert.equal(cleanValue(TRANSLATABLE.product[0], "x".repeat(500)).length, 120, "capped at the admin's limit");
  assert.equal(cleanValue(TRANSLATABLE.product[0], "x".repeat(119) + "🪙🪙"), "x".repeat(119), "a cut never splits a character");
  assert.deepEqual(saveStatements(db, "page", "", "fr", { title: "x" }), [], "no id, nothing saved");
});

test("loaders show translations only on a page in another language", async () => {
  await save("product", "silver-bar", "fr", { description: "Une once d'argent." });
  assert.equal((await getProduct(db, "silver-bar"))?.name, "Silver bar", "outside a request: as stored");
  assert.equal(await withLang("fr", () => getProduct(db, "silver-bar")).then((p) => p?.name), "Silver bar", "the page language alone changes nothing");
  const fr = await withLang("fr", () => getProduct(db, "silver-bar"), "fr");
  assert.equal(fr?.name, "Lingot d'argent");
  assert.equal(fr?.sourceName, "Silver bar", "the default name is kept for collection rules");
  assert.equal(fr?.priceCents, 3000, "prices are untouched");
  const all = await withLang("fr", () => loadProducts(db, { status: "active" }), "fr");
  assert.deepEqual(all.map((p) => p.name).sort(), ["Gold coin", "Lingot d'argent"], "a product with no translation falls back");
  const map = await withLang("fr", () => getProducts(db, ["silver-bar", "gold-coin"]), "fr");
  assert.equal(map.get("silver-bar")?.name, "Lingot d'argent");
  assert.equal(await withLang("de", () => getProduct(db, "silver-bar"), "de").then((p) => p?.name), "Silver bar", "another language has no translation yet");
});

test("a translated name does not change which products a collection holds", async () => {
  const col = (await getCollection(db, "silver"))!;
  const products = await withLang("fr", () => loadProducts(db, { status: "active" }), "fr");
  const silver = products.find((p) => p.slug === "silver-bar")!;
  assert.equal(matchesRule(silver, col.rules[0], null), true, "the rule reads 'Silver bar', not 'Lingot d'argent'");
  assert.deepEqual(collectionProducts(col, products, {}).map((p) => p.slug), ["silver-bar"]);
});

test("collections, pages, blogs, posts and policies are translated the same way", async () => {
  await save("collection", "silver", "fr", { title: "Argent" });
  await save("page", "about", "fr", { title: "À propos", body: "Nous vendons du métal." });
  await save("blog", "news", "fr", { title: "Actualités" });
  await save("article", String((await getArticle(db, "news", "hello"))!.id), "fr", { title: "Bonjour" });
  await save("policy", "refund", "fr", { body: "30 jours." });
  await save("policy", "privacy", "fr", { body: "Rien." });
  await withLang("fr", async () => {
    assert.equal((await getCollection(db, "silver"))?.title, "Argent");
    const page = await getPage(db, "about");
    assert.equal(page?.title, "À propos");
    assert.equal(page?.seoTitle, "", "a field with no translation keeps the default text");
    assert.equal((await getBlog(db, "news"))?.title, "Actualités");
    const { articles } = await loadArticles(db, { live: true, now: NOW });
    assert.equal(articles[0].title, "Bonjour");
    assert.equal(articles[0].body, "First post", "the untranslated body falls back");
    const policies = await loadPolicies(db);
    assert.equal(policies.find((p) => p.kind === "refund")?.body, "30 jours.");
    assert.equal(policies.find((p) => p.kind === "privacy")?.body, "", "a translation never publishes a policy that is empty in the default language");
  }, "fr");
  assert.equal((await getPage(db, "about"))?.title, "About us", "the admin still reads the default language");
});

test("a long list of ids is read in chunks", async () => {
  const ids = Array.from({ length: 120 }, (_, i) => `p${i}`);
  const tr = await readTranslations(db, "product", [...ids, "silver-bar"], "fr");
  assert.equal(tr.get("silver-bar")?.name, "Lingot d'argent");
  assert.deepEqual(await localize(db, "product", [{ slug: "x", name: "X" }], (p) => p.slug, null), [{ slug: "x", name: "X" }], "no language: untouched");
});

test("deleting an item deletes its translations", async () => {
  await save("product", "gold-coin", "fr", { name: "Pièce d'or" });
  await db.prepare("DELETE FROM products WHERE slug = 'gold-coin'").run();
  assert.deepEqual(await entityTranslations(db, "product", "gold-coin"), {});
  await db.prepare("DELETE FROM pages WHERE handle = 'about'").run();
  assert.deepEqual(await entityTranslations(db, "page", "about"), {});
});

test("the content language is only set by the storefront", () => {
  assert.equal(contentLang(), null);
  assert.equal(withLang("fr", () => contentLang()), null);
  assert.equal(withLang("fr", () => contentLang(), "fr"), "fr");
  assert.equal(withLang("fr", () => withLang("en", () => contentLang())), null, "emails (english()) see the stored text");
});

test("pages, blogs and policies are listed in every language again", () => {
  for (const p of ["/pages/about", "/blogs/news/hello", "/policies/refund-policy"]) assert.equal(listedInLanguages(p), true, p);
  for (const p of ["/account", "/password", "/reviews/x"]) assert.equal(listedInLanguages(p), false, p);
});

test("a Translate page needs the permission of the item's own page", async () => {
  const { required } = await import("../src/lib/permissions.ts");
  assert.deepEqual(required("/products/silver-bar/translate"), ["products"]);
  assert.deepEqual(required("/collections/silver/translate"), ["products"]);
  for (const p of ["/pages/about/translate", "/blog/posts/1/translate", "/blog/blogs/news/translate", "/settings/policies/refund/translate"]) assert.deepEqual(required(p), ["content"], p);
});

test("machine translations: saved as machine, never over a manual one, approvable, hidden while approval is required", async () => {
  const { approveStatements, fieldsToTranslate, machineStatements, sourceValues } = await import("../src/core/translations.ts");
  await db.prepare("INSERT OR IGNORE INTO products (slug, name, price_cents, description, status, created_at, updated_at) VALUES ('gold-coin', 'Gold coin', 9000, 'A coin.', 'active', 1, 1)").run();
  await save("product", "gold-coin", "fr", { name: "Pièce d'or" });
  const src = sourceValues("product", { name: "Gold coin", description: "A coin.", seoTitle: "", preorderNote: 7 });
  assert.deepEqual(src, { name: "Gold coin", description: "A coin.", preorderNote: "", seoTitle: "", seoDescription: "" }, "only string fields, empty otherwise");
  let stored = (await entityTranslations(db, "product", "gold-coin")).fr;
  assert.deepEqual(fieldsToTranslate("product", src, stored).map((f) => f.field), ["description"], "only fields with text and no translation");
  await db.batch(machineStatements(db, "product", "gold-coin", "fr", { name: "MACHINE", description: "Une pièce." }, NOW));
  stored = (await entityTranslations(db, "product", "gold-coin")).fr;
  assert.equal(stored?.name.value, "Pièce d'or", "a manual translation is never replaced");
  assert.equal(stored?.description.source, "machine");
  assert.deepEqual(fieldsToTranslate("product", src, stored).map((f) => f.field), [], "nothing left to fill");
  assert.deepEqual(fieldsToTranslate("product", src, stored, true).map((f) => f.field), ["description"], "redo picks machine translations only");
  await db.batch(machineStatements(db, "product", "gold-coin", "fr", { description: "Une pièce d'or." }, NOW));
  assert.equal((await entityTranslations(db, "product", "gold-coin")).fr?.description.value, "Une pièce d'or.", "a machine translation can be redone");

  const show = async (machine: boolean) => (await withLang("fr", () => getProduct(db, "gold-coin"), "fr", machine))?.description;
  assert.equal(await show(true), "Une pièce d'or.", "shown by default");
  assert.equal(await show(false), "A coin.", "hidden while approval is required");
  await db.batch(approveStatements(db, "product", "gold-coin", "fr", ["description", "bogus"], NOW));
  assert.equal((await entityTranslations(db, "product", "gold-coin")).fr?.description.source, "manual", "approved");
  assert.equal(await show(false), "Une pièce d'or.", "an approved translation shows even when approval is required");
  const { required } = await import("../src/lib/permissions.ts");
  assert.deepEqual(required("/products/gold-coin/translate/machine"), ["products"], "Translate with Google needs the item's permission");
});

test("machine translation budget: reserved within the monthly limit, refused past it, given back on failure", async () => {
  const m = usageMonth(NOW);
  assert.equal(m, "2026-12");
  assert.equal(await machineUsage(db, m), 0);
  assert.equal(await reserveMachineChars(db, 400, 1000, m), true);
  assert.equal(await reserveMachineChars(db, 600, 1000, m), true, "exactly at the limit is fine");
  assert.equal(await reserveMachineChars(db, 1, 1000, m), false, "one past it is refused");
  assert.equal(await machineUsage(db, m), 1000, "a refused press reserves nothing");
  await releaseMachineChars(db, 600, m);
  assert.equal(await machineUsage(db, m), 400);
  await releaseMachineChars(db, 5000, m);
  assert.equal(await machineUsage(db, m), 0, "never below zero");
  assert.equal(await reserveMachineChars(db, 5000, 0, m), true, "0 = no limit, still counted");
  assert.equal(await machineUsage(db, m), 5000);
  assert.equal(await reserveMachineChars(db, 0, 1, m), true, "nothing to send costs nothing");
  assert.equal(await machineUsage(db, "2027-01"), 0, "each month starts at zero");
});

test("machine translation budget: presses at the same time cannot pass the limit together", async () => {
  const m = "2030-01";
  const results = await Promise.all(Array.from({ length: 10 }, () => reserveMachineChars(db, 300, 1000, m)));
  assert.equal(results.filter(Boolean).length, 3);
  assert.equal(await machineUsage(db, m), 900);
});
