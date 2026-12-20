// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { applyMigrations } from "./sql.ts";
import { COUNTRIES, countryCode, countryName } from "../src/core/countries.ts";
import { describeCountries, loadZones, quoteShipping, ratesFor, seedZones, shippableCountries, zoneFor, type Zone } from "../src/core/shipping.ts";

test("countries resolve from codes, names and common aliases", () => {
  assert.ok(COUNTRIES.length > 240);
  assert.equal(new Set(COUNTRIES.map((c) => c.code)).size, COUNTRIES.length, "no duplicate codes");
  for (const [input, code] of [["UA", "UA"], ["ua", "UA"], ["Ukraine", "UA"], ["україна", "UA"], ["United States", "US"], ["USA", "US"], ["UK", "GB"], ["England", "GB"],
    ["Czech Republic", "CZ"], ["Czechia", "CZ"], ["Turkey", "TR"], ["Côte d'Ivoire", "CI"], ["cote divoire", null], ["Deutschland", "DE"], ["  switzerland ", "CH"], ["Narnia", null], ["", null]] as const) {
    assert.equal(countryCode(input), code, String(input));
  }
  assert.equal(countryName("GB"), "United Kingdom");
  assert.equal(countryName("XX"), "XX");
});

const rate = (id: number, zoneId: number, name: string, priceCents: number, min: number | null = null, max: number | null = null, minWeightG: number | null = null, maxWeightG: number | null = null) =>
  ({ id, zoneId, name, priceCents, minSubtotalCents: min, maxSubtotalCents: max, minWeightG, maxWeightG, position: id, kind: "ship" as const, area: "" });
const zones: Zone[] = [
  { id: 1, name: "United States", countries: ["US"], position: 0, phone: "", rates: [rate(1, 1, "Ground", 300), rate(2, 1, "Free over 300", 0, 30000)] },
  { id: 2, name: "Europe", countries: ["PL", "DE", "CH"], position: 1, phone: "", rates: [rate(3, 2, "Insured", 2500), rate(4, 2, "Express", 4500, null, 99999)] },
  { id: 3, name: "Rest of the world", countries: ["*"], position: 2, phone: "", rates: [rate(5, 3, "International", 4000)] },
];

test("a country uses its own zone, else the rest of the world", () => {
  assert.equal(zoneFor(zones, "DE")?.id, 2);
  assert.equal(zoneFor(zones, "JP")?.id, 3);
  assert.equal(zoneFor(zones, null)?.id, 3);
  assert.equal(zoneFor(zones.slice(0, 2), "JP"), null);
});

test("rates follow the order value, cheapest first", () => {
  assert.deepEqual(ratesFor(zones[0], 29999).map((r) => r.name), ["Ground"]);
  assert.deepEqual(ratesFor(zones[0], 30000).map((r) => r.name), ["Free over 300", "Ground"]);
  assert.deepEqual(ratesFor(zones[1], 100000).map((r) => r.name), ["Insured"], "express has a maximum");
});

test("rates follow weight brackets; unweighed products count as 0 g", () => {
  const zone: Zone = { id: 9, name: "Weighted", countries: ["US"], position: 0, phone: "", rates: [
    rate(10, 9, "Standard up to 500 g", 400, null, null, null, 500),
    rate(11, 9, "Heavy", 900, null, null, 500),
  ] };
  assert.deepEqual(ratesFor(zone, 5000, 0).map((r) => r.name), ["Standard up to 500 g"], "an unweighed order takes the light rate");
  assert.deepEqual(ratesFor(zone, 5000, 500).map((r) => r.name), ["Standard up to 500 g", "Heavy"], "the bracket boundary belongs to both");
  assert.deepEqual(ratesFor(zone, 5000, 2000).map((r) => r.name), ["Heavy"]);
  const none = quoteShipping([zone], "United States", 5000, false, 2000);
  assert.ok(none.ok && none.rates.map((r) => r.name).join() === "Heavy", "quoteShipping takes the weight");
  const outOfRange = quoteShipping([{ ...zone, rates: [rate(12, 9, "Light only", 400, null, null, null, 100)] }], "United States", 5000, false, 2000);
  assert.ok(!outOfRange.ok && /No shipping option fits/.test(outOfRange.error), "a too-heavy order has no rate");
});

test("quotes: free-shipping discounts, unknown and unshippable countries", () => {
  const q = quoteShipping(zones, "Germany", 5000);
  assert.ok(q.ok && q.zone?.id === 2 && q.rates.map((r) => r.priceCents).join() === "2500,4500");
  const free = quoteShipping(zones, "Germany", 5000, true);
  assert.ok(free.ok && free.rates.every((r) => r.priceCents === 0), "a free-shipping discount makes every rate free");
  const no = quoteShipping(zones.slice(0, 2), "Japan", 5000);
  assert.ok(!no.ok && no.error === "We don’t ship to Japan yet.");
  const none = quoteShipping([{ ...zones[0], rates: [rate(9, 1, "Big orders", 0, 100000)] }], "United States", 5000);
  assert.ok(!none.ok && /No shipping option fits/.test(none.error));
  const manual = quoteShipping([], "Anywhere", 5000);
  assert.ok(manual.ok && manual.rates.length === 0, "no zones: shipping is quoted by hand");
});

test("the checkout lists the countries the zones cover", () => {
  assert.equal(shippableCountries(zones).length, COUNTRIES.length);
  assert.deepEqual(shippableCountries(zones.slice(0, 2)).map((c) => c.code), ["DE", "PL", "CH", "US"]);
  assert.equal(describeCountries(["DE", "FR", "PL", "CH"], 2), "Germany, France and 2 more");
  assert.equal(describeCountries(["*"]), "Rest of the world");
});

let mf: Miniflare;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;
before(async () => {
  mf = newMiniflare({ modules: true, script: `export default { async fetch() { return new Response("ok"); } }`, d1Databases: { DB: "ship-unit" }, d1Persist: false });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
});
after(async () => { await mf.dispose(); });

test("the old two amounts become two zones, once", async () => {
  await seedZones(db, { domesticCountries: ["US", "United States"], domesticCents: 300, intlCents: 2500 });
  let z = await loadZones(db);
  assert.deepEqual(z.map((x) => [x.name, x.countries.join(), x.rates.map((r) => `${r.name}:${r.priceCents}`).join()]),
    [["United States", "US", "Standard:300"], ["Rest of the world", "*", "Standard international:2500"]]);
  await seedZones(db, { domesticCountries: ["US"], domesticCents: 300, intlCents: 2500 });
  assert.equal((await loadZones(db)).flatMap((x) => x.rates).length, 2, "seeding twice adds nothing");
  await db.prepare("DELETE FROM shipping_zones").run();
  await seedZones(db, { domesticCountries: ["US"], domesticCents: 300, intlCents: 2500 });
  z = await loadZones(db);
  assert.equal(z.length, 0, "deleting every zone does not bring them back");
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM shipping_rates").first<{ n: number }>())!.n, 0, "rates go with their zone");
});
