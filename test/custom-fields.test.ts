// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** Custom fields: typed values, safe web addresses, escaped output, and the product CSV file. */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { applyMigrations } from "./sql.ts";
import { allFieldValues, entityFields, fieldStatements, keyFromLabel, loadFieldDefs, parseFieldForm, parseFieldValue, safeFieldUrl, type FieldType } from "../src/core/customFields.ts";
import { applyPlan, exportCsv, parseCsv, planImport } from "../src/core/productCsv.ts";
import { loadProducts, seedCatalog, type Product } from "../src/core/catalog.ts";
import { readAllStock } from "../src/core/stock.ts";
import { normalizeTheme } from "../src/theme/schema.ts";
import { defaultTheme } from "../src/theme/defaults.ts";

let mf: Miniflare;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;
const SLUG = "silver-bar-1oz";

before(async () => {
  mf = newMiniflare({ modules: true, script: "export default {fetch(){return new Response()}}", d1Databases: ["DB"] });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  await seedCatalog(db as never);
  const def = (resource: string, key: string, type: FieldType, position: number) =>
    db.prepare("INSERT INTO custom_field_defs (resource, key, label, type, position, created_at) VALUES (?1, ?2, ?3, ?4, ?5, 0)").bind(resource, key, `L ${key}`, type, position).run();
  await def("product", "metal", "text", 0);
  await def("product", "care", "long_text", 1);
  await def("product", "purity", "number", 2);
  await def("product", "boxed", "yes_no", 3);
  await def("product", "minted", "date", 4);
  await def("product", "sheet", "url", 5);
  await def("collection", "note", "text", 0);
});
after(async () => { await mf.dispose(); });

const value = (type: FieldType, v: string) => {
  const r = parseFieldValue(type, v);
  return r.ok ? r.value : `!${r.error}`;
};
const refused = (type: FieldType, v: string) => assert.equal(parseFieldValue(type, v).ok, false, `${type} accepted ${JSON.stringify(v)}`);

test("web addresses: only http, https and paths of the shop", () => {
  for (const u of ["https://example.com/a?b=1#c", "http://example.com", "/pages/care", "HTTPS://Example.com/x"]) assert.ok(safeFieldUrl(u), u);
  for (const u of [
    "javascript:alert(1)", "JavaScript:alert(1)", " javascript:alert(1)", "java\tscript:alert(1)", "java\nscript:alert(1)", "\u0001javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>", "vbscript:x", "file:///etc/passwd", "ftp://example.com", "mailto:a@example.com",
    "//evil.example", "/\\evil.example", "\\\\evil.example", "https:evil.example", "https:///evil.example", "https://user:pw@example.com",
    "example.com", "https://exa mple.com", "https://example.com/\nx", "https://", "", "/a b", `https://example.com/${"x".repeat(600)}`,
  ]) assert.equal(safeFieldUrl(u), null, JSON.stringify(u));
  refused("url", "javascript:alert(1)");
  refused("url", "java\tscript:alert(1)");
  assert.equal(value("url", "  https://example.com  "), "https://example.com/");
});

test("values are checked by type and stored in one form", () => {
  assert.equal(value("text", "  Silver \n  .999 "), "Silver .999");
  refused("text", "x".repeat(201));
  assert.equal(value("long_text", "a\r\n\r\nb\u0000"), "a\n\nb");
  refused("long_text", "x".repeat(5001));
  assert.equal(value("number", "0012.500"), "12.5");
  assert.equal(value("number", "-0.0"), "0");
  assert.equal(value("number", "-3"), "-3");
  for (const bad of ["1,5", "1e9", "Infinity", "NaN", "1.2345678", "12345678901.123456", "0x10", "1 000"]) refused("number", bad);
  assert.equal(value("yes_no", "Yes"), "1");
  assert.equal(value("yes_no", "false"), "0");
  refused("yes_no", "maybe");
  assert.equal(value("date", "2028-02-29"), "2028-02-29");
  for (const bad of ["2027-02-29", "2027-13-01", "31/12/2027", "0000-01-01"]) refused("date", bad);
  assert.equal(value("date", ""), null, "empty clears");
  assert.equal(keyFromLabel("Métal (purity %)"), "metal_purity");
  assert.equal(keyFromLabel("123"), "");
});

test("a form applies only the inputs it sent, and names the field it refuses", async () => {
  const defs = await loadFieldDefs(db as never, "product");
  assert.deepEqual(parseFieldForm(defs, { cf_metal: "Silver", cf_unknown: "x", name: "y" }), { ok: true, values: { metal: "Silver" } });
  const bad = parseFieldForm(defs, { cf_sheet: "javascript:alert(1)" });
  assert.equal(bad.ok, false);
  assert.match((bad as { error: string }).error, /L sheet/);
});

test("values are saved, cleared, and go with their field or their product", async () => {
  await db.batch(fieldStatements(db as never, "product", SLUG, { metal: "Silver", purity: "0.999", gone: "x" }));
  assert.deepEqual((await entityFields(db as never, "product", SLUG)).map((f) => [f.key, f.value]), [["metal", "Silver"], ["purity", "0.999"]]);
  await db.batch(fieldStatements(db as never, "product", SLUG, { metal: null }));
  assert.deepEqual((await entityFields(db as never, "product", SLUG)).map((f) => f.key), ["purity"]);
  await db.prepare("DELETE FROM custom_field_defs WHERE resource = 'product' AND key = 'purity'").run();
  assert.equal((await allFieldValues(db as never, "product")).size, 0);
  await db.prepare("INSERT INTO custom_field_defs (resource, key, label, type, position, created_at) VALUES ('product', 'purity', 'L purity', 'number', 2, 0)").run();

  await db.prepare("INSERT INTO products (slug, name, price_cents, created_at, updated_at) VALUES ('temp', 'Temp', 1, 0, 0)").run();
  await db.batch(fieldStatements(db as never, "product", "temp", { metal: "Gold" }));
  await db.prepare("DELETE FROM products WHERE slug = 'temp'").run();
  assert.equal((await entityFields(db as never, "product", "temp")).length, 0);

  await db.prepare("INSERT INTO collections (handle, title, created_at, updated_at) VALUES ('c1', 'C', 0, 0)").run();
  await db.batch(fieldStatements(db as never, "collection", "c1", { note: "n" }));
  await db.prepare("DELETE FROM collections WHERE handle = 'c1'").run();
  assert.equal((await entityFields(db as never, "collection", "c1")).length, 0);
});

const existing = async () => new Map<string, Product>((await loadProducts(db as never)).map((p) => [p.slug, p]));

test("CSV: export, edit, import; bad values stop the whole file", async () => {
  await db.batch(fieldStatements(db as never, "product", SLUG, { metal: "=Silver", care: "Line 1\n\nLine 2", purity: "-1", boxed: "1", sheet: "https://example.com/s.pdf" }));
  const defs = await loadFieldDefs(db as never, "product");
  const csv = exportCsv(await loadProducts(db as never), await readAllStock(db as never), { fields: defs, values: await allFieldValues(db as never, "product") });
  const rows = parseCsv(csv);
  const at = (name: string) => rows.find((r) => r[0] === SLUG)![rows[0].indexOf(name)];
  assert.equal(at("field:metal"), "'=Silver", "formula guard");
  assert.equal(at("field:boxed"), "yes");
  assert.equal(at("field:minted"), "");

  const plan = planImport(csv, await existing(), () => true, defs);
  assert.deepEqual(plan.errors, []);
  assert.deepEqual(plan.warnings, []);
  const p = plan.products.find((x) => x.slug === SLUG)!;
  assert.deepEqual(p.fields, { metal: "=Silver", care: "Line 1\n\nLine 2", purity: "-1", boxed: "1", minted: null, sheet: "https://example.com/s.pdf" });

  const bad = planImport(`handle,field:sheet,field:purity\n${SLUG},javascript:alert(1),abc\n`, await existing(), () => true, defs);
  assert.equal(bad.products.length, 0);
  assert.equal(bad.errors.length, 2);
  assert.ok(bad.errors.every((e) => e.line === 2 && /^field:/.test(e.message)));

  // Only the columns in the file are applied; an empty cell clears.
  const part = planImport(`handle,field:metal,field:boxed,field:nope\n${SLUG},Gold,,x\n`, await existing(), () => true, defs);
  assert.match(part.warnings.join(" "), /field:nope/);
  await applyPlan(db as never, part, await existing(), await readAllStock(db as never));
  const saved = Object.fromEntries((await entityFields(db as never, "product", SLUG)).map((f) => [f.key, f.value]));
  assert.equal(saved.metal, "Gold");
  assert.equal(saved.boxed, undefined);
  assert.equal(saved.care, "Line 1\n\nLine 2");

  const created = planImport("handle,title,price,field:metal\nnew-one,New,5.00,Copper\n", await existing(), () => true, defs);
  await applyPlan(db as never, created, await existing(), await readAllStock(db as never));
  assert.equal((await entityFields(db as never, "product", "new-one"))[0].value, "Copper");

  // Without definitions the columns are ignored, as any unknown column is.
  assert.equal(planImport(`handle,field:metal\n${SLUG},Gold\n`, await existing(), () => true).products[0].fields, undefined);
});

test("theme: the custom field section keeps only a well-formed field reference", () => {
  const theme = (field: unknown) => normalizeTheme({ groups: { product: [{ type: "custom-field", id: "cf", settings: { field } }] } }, defaultTheme({ store_name: "S", announcement: "", contact_email: "a@example.com" }))
    .groups.product.find((n) => n.type === "custom-field")!.settings.field;
  assert.equal(theme("product:metal"), "product:metal");
  assert.equal(theme("collection:note"), "collection:note");
  for (const bad of ["customer:email", "product:<script>", "product:", 3, null]) assert.equal(theme(bad), "");
});
