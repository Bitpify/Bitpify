// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

// Customs papers of a parcel (lib/parcels/customs.ts): when they are needed, and nothing guessed.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { applyMigrations } from "./sql.ts";
import { seedCatalog } from "../src/core/catalog.ts";
import { buildCustoms, cleanHs, customsValues, needsCustoms, productCustoms, setProductCustoms } from "../src/lib/parcels/customs.ts";
import { required } from "../src/lib/permissions.ts";

const ITEM = "silver-bar-1oz";
let mf: Miniflare;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;
before(async () => {
  mf = newMiniflare({ modules: true, script: `export default { async fetch() { return new Response("ok"); } }`, d1Databases: { DB: "carrier-customs" }, d1Persist: false });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  await seedCatalog(db);
});
after(async () => { await mf.dispose(); });

test("customs papers: abroad yes, inside the EU no, except the places that are apart", () => {
  const p = (country: string, postalCode = "1000") => ({ country, postalCode });
  assert.equal(needsCustoms(p("UA"), p("DE", "10115")), true);
  assert.equal(needsCustoms(p("DE", "10115"), p("US", "10001")), true);
  assert.equal(needsCustoms(p("DE", "10115"), p("GB", "E1 6AN")), true);
  assert.equal(needsCustoms(p("DE", "10115"), p("FR", "75001")), false);
  assert.equal(needsCustoms(p("FR", "75001"), p("MC", "98000")), false);
  assert.equal(needsCustoms(p("UA"), p("UA")), false);
  assert.equal(needsCustoms(p("US", "10001"), p("US", "94105")), false);
  assert.equal(needsCustoms(p("DE", "10115"), p("ES", "35001")), true, "Canary Islands");
  assert.equal(needsCustoms(p("ES", "28001"), p("ES", "38 001")), true);
  assert.equal(needsCustoms(p("ES", "28001"), p("ES", "08001")), false);
});

test("a product's HS code and origin: checked, saved, cleared", async () => {
  assert.deepEqual([cleanHs("6109.10 00"), cleanHs(""), cleanHs("6109"), cleanHs("61091O"), cleanHs("1234567890123")], ["61091000", "", null, null, null]);
  assert.match((await setProductCustoms(db as never, ITEM, "12", "UA"))!, /6 to 12 digits/);
  assert.match((await setProductCustoms(db as never, ITEM, "", "ZZ"))!, /country/);
  assert.match((await setProductCustoms(db as never, "nope", "", ""))!, /does not exist/);
  assert.equal(await setProductCustoms(db as never, ITEM, "7106.92", "UA"), null);
  assert.deepEqual((await productCustoms(db as never, [ITEM])).get(ITEM), { hsCode: "710692", origin: "UA" });
  assert.equal(await setProductCustoms(db as never, ITEM, "", ""), null);
  assert.deepEqual((await productCustoms(db as never, [ITEM])).get(ITEM), { hsCode: "", origin: "" });
  assert.deepEqual(required(`/products/${ITEM}/customs`), ["products"]);
});

const line = (slug: string, quantity: number, line_cents: number, vat_cents = 0) => ({ slug, name: `Item ${slug}`, quantity, unit_price_cents: line_cents / quantity, line_cents, vat_cents, weightG: null, sku: "", digital: false }) as any;

test("the value is what the buyer paid for one item, without discount and contained VAT", () => {
  assert.deepEqual(customsValues({ discount_cents: 0, vat_mode: null }, [line("a", 2, 10000)]), { a: 5000 });
  assert.deepEqual(customsValues({ discount_cents: 3000, vat_mode: null }, [line("a", 2, 10000), line("b", 1, 5000)]), { a: 4000, b: 4000 });
  assert.deepEqual(customsValues({ discount_cents: 0, vat_mode: "inclusive" }, [line("a", 1, 12000, 2000)]), { a: 10000 });
  assert.deepEqual(customsValues({ discount_cents: 0, vat_mode: "exclusive" }, [line("a", 1, 10000, 2000)]), { a: 10000 });
});

test("missing data is named and nothing is made up; contents never outweigh the parcel", async () => {
  const q = (over = {}) => ({ order: { currency: "EUR", discount_cents: 0, vat_mode: null } as any, lines: [line(ITEM, 3, 30000)], parcel: [{ slug: ITEM, quantity: 2 }], input: { reason: "sale" as const, dutiesBy: "buyer" as const, lines: {} }, itemWeightG: 500, parcelWeightG: 600, ...over });
  await setProductCustoms(db as never, ITEM, "710692", "");
  const no = await buildCustoms(db as never, q());
  assert.ok(!no.ok && /Item silver-bar-1oz”: its country of origin/.test(no.error) && !/HS code and/.test(no.error), JSON.stringify(no));
  await setProductCustoms(db as never, ITEM, "710692", "UA");
  const r = await buildCustoms(db as never, q());
  assert.deepEqual(r, { ok: true, customs: { currency: "EUR", reason: "sale", dutiesBy: "buyer", postageCents: 0, lines: [{ description: `Item ${ITEM}`, quantity: 2, unitCents: 10000, weightG: 300, hsCode: "710692", origin: "UA", part: ITEM }] } });
  const typed = await buildCustoms(db as never, q({ input: { reason: "gift", dutiesBy: "shop", lines: { [ITEM]: { description: "Silver bar", unitCents: 4200 } } } }));
  assert.ok(typed.ok && typed.customs.lines[0].description === "Silver bar" && typed.customs.lines[0].unitCents === 4200);
  const free = await buildCustoms(db as never, q({ lines: [line(ITEM, 3, 0)] }));
  assert.ok(!free.ok && /also for a gift/.test(free.error));
});
