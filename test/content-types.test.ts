// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { applyMigrations } from "./sql.ts";
import { ENTRY_TYPES, entryText, entryTexts, getType, linkedEntries, loadEntries, parseEntryValue, readFields, shownEntries, shownType, tableRows, TYPE_STARTS, typeTexts, usersOf, validHandle } from "../src/core/contentTypes.ts";
import { allFieldTexts, entityFields, fieldInputValue, fieldStatements, fieldValuesOf, loadFieldDefs, parseFieldForm, parseFieldValue } from "../src/core/customFields.ts";
import { searchStore } from "../src/core/search.ts";
import { exportCsv, planImport } from "../src/core/productCsv.ts";
import { loadProducts } from "../src/core/catalog.ts";
import { saveTextStatements } from "../src/core/textTranslations.ts";
import { withLang } from "../src/i18n/index.ts";
import { required } from "../src/lib/permissions.ts";

let mf: Miniflare, db: any;
const entry = (type: string, handle: string, title: string, fields: object, more: { status?: string; position?: number } = {}) =>
  db.prepare("INSERT INTO content_entries (type, handle, title, fields, status, position, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, 0)").bind(type, handle, title, JSON.stringify(fields), more.status ?? "published", more.position ?? 0).run();
const type = (handle: string, name: string, pages: number, fields: object[]) => db.prepare("INSERT INTO content_types (handle, name, fields, pages, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, 0, 0)").bind(handle, name, JSON.stringify(fields), pages).run();
before(async () => {
  mf = newMiniflare({ modules: true, script: `export default { async fetch() { return new Response("ok"); } }`, d1Databases: { DB: "content-unit" }, d1Persist: false });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  await type("makers", "Makers", 1, [{ key: "place", label: "Place", type: "text" }, { key: "story", label: "Story", type: "markdown" }, { key: "born", label: "Born", type: "number" }]);
  await type("sizes", "Size guides", 0, [{ key: "sizes", label: "Sizes", type: "table" }]);
  await entry("makers", "ann", "Ann Example", { place: "Bonn", story: "She **casts** silver", born: "1980" }, { position: 2 });
  await entry("makers", "ann-lee", "Ann Lee", { place: "Oslo" }, { position: 1 });
  await entry("makers", "bob", "Bob Hidden", { place: "Rome" }, { status: "hidden" });
  await entry("sizes", "rings", "Rings", { sizes: "Size | mm\n52 | 16.6" });
  for (const s of ["bar", "chip"]) await db.prepare("INSERT INTO products (slug, name, price_cents, status, created_at, updated_at) VALUES (?1, ?1, 1000, 'active', 0, 0)").bind(s).run();
  await db.prepare("INSERT INTO custom_field_defs (resource, key, label, type, show_on_page, position, created_at, content_type) VALUES ('product', 'maker', 'Made by', 'text', 1, 0, 0, 'makers'), ('product', 'size', 'Size guide', 'text', 1, 1, 0, 'sizes'), ('product', 'plain', 'Plain', 'text', 1, 2, 0, NULL)").run();
});
after(async () => { await mf.dispose(); });

test("handles, fields and their keys", () => {
  for (const ok of ["makers", "size-guides", "a1"]) assert.ok(validHandle(ok, 40), ok);
  for (const bad of ["", "new", "edit", "a--b", "A", "a_b", "a/b", "x".repeat(41)]) assert.ok(!validHandle(bad, 40), bad);
  assert.deepEqual(readFields([{ label: " How  to ", type: "text" }, { label: "How to", type: "table" }, { key: "x", label: "", type: "text" }, { key: "y", label: "Bad", type: "entries" }, null, { key: "__proto__", label: "Größe", type: "number" }]),
    [{ key: "how_to", label: "How to", type: "text" }, { key: "how_to_2", label: "How to", type: "table" }, { key: "gro_e", label: "Größe", type: "number" }]);
  assert.equal(readFields(Array.from({ length: 30 }, () => ({ label: "Same", type: "text" }))).length, 20);
  for (const x of Object.values(TYPE_STARTS)) assert.deepEqual(readFields(x.type.fields), x.type.fields);
  assert.ok(!ENTRY_TYPES.some(([v]) => (v as string) === "entries"));
});

test("tables: pasted cells, bars, Markdown's line, limits", () => {
  const ok = (v: string) => { const r = parseEntryValue("table", v); assert.ok(r.ok, !r.ok ? r.error : ""); return r.value; };
  assert.equal(ok("Size\tChest\r\nS\t 96 cm \r\n\r\nM\t100"), "Size | Chest\nS | 96 cm\nM | 100");
  assert.equal(ok("| Size | mm |\n|---|:--:|\n| 52 | 16.6 |"), "Size | mm\n52 | 16.6");
  assert.deepEqual(tableRows("a | | c\nd"), [["a", "", "c"], ["d"]]);
  assert.equal(ok("  "), null);
  for (const bad of ["only one line", Array.from({ length: 102 }, () => "a | b").join("\n"), Array.from({ length: 14 }, () => "x").join("|") + "\nq"]) assert.ok(!parseEntryValue("table", bad).ok);
  assert.ok(!parseEntryValue("markdown", "x".repeat(20_001)).ok);
  assert.ok(!parseEntryValue("url", "javascript:alert(1)").ok);
});

test("a custom field points to entries that exist", async () => {
  const defs = await loadFieldDefs(db, "product"), maker = defs[0]!;
  assert.deepEqual([maker.type, maker.content?.type, maker.content?.choices.map((x) => [x.handle, x.hidden])], ["entries", "makers", [["bob", true], ["ann-lee", false], ["ann", false]]]);
  assert.deepEqual([defs[2]!.type, defs[2]!.content], ["text", undefined]);
  const parse = (v: string) => parseFieldValue("entries", v, maker.content!.choices);
  assert.deepEqual(parse(", ann , ANN-lee,ann"), { ok: true, value: "ann,ann-lee" });
  assert.deepEqual(parse(" , "), { ok: true, value: null });
  assert.match((parse("zoe") as { error: string }).error, /no entry “zoe”/);
  assert.match((parse("a'b") as { error: string }).error, /no entry/);
  assert.deepEqual(parseFieldForm(defs, { cf_maker: ",ann", cf_plain: "x" }), { ok: true, values: { maker: "ann", plain: "x" } });
  assert.deepEqual(parseFieldForm(defs, { cf_maker: "" }), { ok: true, values: { maker: null } });
  assert.equal(fieldInputValue("entries", "ann,bob"), "ann, bob");
});

test("the page gets the published ones, in the order chosen; an empty field is not shown", async () => {
  await db.batch(fieldStatements(db, "product", "bar", { maker: "ann,bob,ann-lee", size: "rings", plain: "x" }));
  await db.batch(fieldStatements(db, "product", "chip", { maker: "bob" }));
  const f = await entityFields(db, "product", "bar");
  assert.deepEqual(f.map((x) => [x.key, x.entries?.map((e) => e.handle)]), [["maker", ["ann", "ann-lee"]], ["size", ["rings"]], ["plain", undefined]]);
  assert.equal(f[0]!.entries![0]!.of.pages, true);
  assert.deepEqual(await entityFields(db, "product", "chip"), []);
  // What the admin edits still has them all.
  assert.deepEqual(await fieldValuesOf(db, "product", "bar"), { maker: "ann,bob,ann-lee", size: "rings", plain: "x" });
  assert.deepEqual(await usersOf(db, "makers", "ann"), [{ resource: "product", id: "bar" }]);
  assert.deepEqual((await usersOf(db, "makers", "bob")).map((x) => x.id), ["bar", "chip"]);
});

test("pages only for types that have them, search and sitemap likewise", async () => {
  assert.equal((await shownType(db, "makers"))?.name, "Makers");
  assert.equal(await shownType(db, "sizes"), null);
  assert.deepEqual((await shownEntries(db, { withPages: true })).map((e) => e.handle), ["ann-lee", "ann"]);
  assert.equal((await shownEntries(db, { type: "makers" }))[0]!.fields["constructor"], undefined, "a field without a value is empty, whatever its name");
  assert.deepEqual(await linkedEntries(db), [{ type: "makers", handle: "ann-lee", title: "Ann Lee" }, { type: "makers", handle: "ann", title: "Ann Example" }], "links without the text of the entries");
  await db.prepare("UPDATE content_entries SET updated_at = 5 WHERE handle = 'ann'").run();
  assert.deepEqual((await shownEntries(db, { withPages: true, limit: 1 })).map((e) => e.handle), ["ann"], "with a limit, the one changed last");
  await db.prepare("UPDATE content_entries SET updated_at = 0 WHERE handle = 'ann'").run();
  assert.deepEqual(await shownEntries(db, { wanted: [{ type: "sizes", handle: "rings" }], withPages: true }), []);
  assert.deepEqual(await shownEntries(db, { wanted: [{ type: "makers", handle: "bob" }] }), []);
  assert.deepEqual(await shownEntries(db, { wanted: [] }), []);
  const all = await shownEntries(db, { withPages: true });
  assert.deepEqual(searchStore("casts silver", { entries: all }).entries.map((e) => e.handle), ["ann"]);
  assert.deepEqual(searchStore("makers", { entries: all }).entries.length, 2);
  const t = (await getType(db, "makers"))!, ann = (await loadEntries(db, "makers")).find((e) => e.handle === "ann")!;
  assert.equal(entryText(ann, t), "Bonn\nShe **casts** silver");
  assert.deepEqual(entryTexts(ann, t).map((x) => x.text), ["Ann Example", "Bonn", "She **casts** silver"]);
  assert.deepEqual(typeTexts(t).map((x) => x.label), ["Name", "Field", "Field", "Field"]);
});

test("another language: types, entries, and custom fields with their names", async () => {
  await db.batch(await saveTextStatements(db, "catalog", "fr", new Map(Object.entries({ "Made by": "Fait par", Plain: "Simple", x: "ix", "Ann Example": "Anne Exemple", Bonn: "Bonn-sur-Rhin", Place: "Lieu", Makers: "Artisans", "Size | mm\n52 | 16.6": "Taille | mm\n52 | 16,6" }))));
  const f = await withLang("fr", () => entityFields(db, "product", "bar"), "fr");
  assert.deepEqual(f.map((k) => [k.label, k.value]), [["Fait par", "ann,bob,ann-lee"], ["Size guide", "rings"], ["Simple", "ix"]]);
  const ann = f[0]!.entries![0]!;
  assert.deepEqual([ann.title, ann.handle, ann.fields.place, ann.fields.born, ann.of.name, ann.of.fields[0]!.label, ann.of.fields[0]!.key], ["Anne Exemple", "ann", "Bonn-sur-Rhin", "1980", "Artisans", "Lieu", "place"]);
  assert.equal(f[1]!.entries![0]!.fields.sizes, "Taille | mm\n52 | 16,6");
  assert.equal((await withLang("fr", () => shownType(db, "makers"), "fr"))?.name, "Artisans");
  assert.equal((await entityFields(db, "product", "bar"))[0]!.label, "Made by", "the shop's own language is as written");
  assert.deepEqual([...new Set((await allFieldTexts(db)).map((k) => k.text))].sort(), ["Made by", "Plain", "Size guide", "x"]);
});

test("the product file: entries by name, checked", async () => {
  const defs = await loadFieldDefs(db, "product"), products = await loadProducts(db), values = new Map([["bar", await fieldValuesOf(db, "product", "bar")]]);
  const csv = exportCsv(products, {}, { fields: defs, values });
  assert.match(csv, /field:maker/);
  assert.match(csv, /"ann, bob, ann-lee"/);
  const existing = new Map(products.map((p) => [p.slug, p])), plan = planImport(csv, existing, () => true, defs);
  assert.deepEqual(plan.errors, []);
  assert.match(JSON.stringify(planImport("handle,field:maker\nbar,nobody", existing, () => true, defs).errors), /field:maker has no entry “nobody”/);
});

test("a type in use can't be deleted; without a field it takes its entries along", async () => {
  await assert.rejects(db.prepare("DELETE FROM content_types WHERE handle = 'makers'").run(), /FOREIGN KEY/);
  await db.prepare("DELETE FROM custom_field_defs WHERE key = 'size'").run();
  await db.prepare("DELETE FROM content_types WHERE handle = 'sizes'").run();
  assert.equal((await loadEntries(db, "sizes")).length, 0);
  assert.deepEqual(required("/content/types/makers/ann"), ["content"]);
  assert.deepEqual(required("/content/entries/makers~ann/translate"), ["content"]);
  assert.equal(required("/settings/custom-fields"), "owner");
});
