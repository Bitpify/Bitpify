// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

// Carriers you ship with (lib/carrierChoice.ts, core/carrierList.ts): old orders keep their names and links, a
// merchant's own carrier can't inject anything, and a damaged setting changes nothing.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { after, before, test } from "node:test";
import { Hono } from "hono";
import type { Miniflare } from "miniflare";
import storeConfig from "../store.config.ts";
import { newMiniflare } from "./miniflare.ts";
import { applyMigrations } from "./sql.ts";
import { DIRECTORY, listedCarrier } from "../src/core/carrierList.ts";
import { carrierName, carrierOf, checkOwnCarrier, offeredIds, moreChoices, parseCarrierList, shipChoices, trackingLink } from "../src/lib/carrierChoice.ts";
import { PROVIDERS } from "../src/lib/carriers.ts";
import { orderShippedEmail } from "../src/lib/mail.ts";
import { allowed, required } from "../src/lib/permissions.ts";
import { DEFAULT_SETTINGS, loadSettings } from "../src/lib/settings.ts";

// The pages are .tsx, which Node can't load by itself: bundle them as Wrangler would.
const out = mkdtempSync(join(tmpdir(), "carrier-list-"));
const bundle = await build({
  stdin: { contents: "export { OrderStatusView } from './src/views/order-status.tsx'; export { default as carrierListAdmin } from './src/routes/admin/carrierList.tsx';", resolveDir: fileURLToPath(new URL("..", import.meta.url)) },
  bundle: true, format: "esm", platform: "node", write: false, jsx: "automatic", jsxImportSource: "hono/jsx", alias: { "bitpify-store-config": "./store.config.ts" }, logLevel: "silent",
});
writeFileSync(join(out, "pages.mjs"), bundle.outputFiles[0].text);
const { OrderStatusView, carrierListAdmin } = await import(pathToFileURL(join(out, "pages.mjs")).href);

const OWN = { id: "custom_0a1b2c3d", name: "Bike <Co>", url: "https://bike.example.com/t?n={n}&x=1" };
const saved = (offered: string[] | null, own = [{ ...OWN, name: "Bike & Co" }]) => ({ ...DEFAULT_SETTINGS, carrier_list: JSON.stringify({ offered, own }) });

test("every directory link is https with one {n}, ids are unique snake_case, and a missing link is never guessed", () => {
  assert.ok(DIRECTORY.length > 130);
  assert.equal(new Set(DIRECTORY.map((c) => c.id)).size, DIRECTORY.length);
  for (const c of DIRECTORY) {
    assert.match(c.id, /^[a-z0-9]+(_[a-z0-9]+)*$/, c.id);
    assert.ok(c.name && c.name.length <= 60, c.id);
    assert.ok(c.countries.every((x) => /^[A-Z]{2}$/.test(x)), c.id);
    if (c.url) {
      assert.equal(c.url.split("{n}").length, 2, c.id);
      const u = new URL(c.url.replace("{n}", "A1"));
      assert.equal(u.protocol, "https:", c.id);
      assert.equal(u.username + u.password, "", c.id);
      assert.ok(!u.host.includes("a1"), c.id);
    } else assert.ok(["u", "x", ""].includes(c.src), c.id);
    if (c.page) assert.equal(new URL(c.page).protocol, "https:", c.id);
  }
});

test("ids with live tracking or labels, and every store.config.ts id, are in the directory", () => {
  for (const id of [...Object.keys(PROVIDERS), "usps", "ups", "dhl", "nova_poshta", "ukrposhta", "inpost", "fedex", "dhl_express"]) assert.ok(listedCarrier(id), id);
  for (const c of storeConfig.carriers) assert.equal(c.trackingUrl, listedCarrier(c.id)?.url, c.id);
});

test("until a choice is saved the shop offers exactly the store.config.ts list, then Other", () => {
  assert.deepEqual(shipChoices(DEFAULT_SETTINGS).map((c) => c.id), [...storeConfig.carriers.map((c) => c.id), "other"]);
  assert.deepEqual(shipChoices(saved(["ukrposhta", "nobody", OWN.id, "other"])).map((c) => c.id), ["ukrposhta", OWN.id, "other"]);
  assert.deepEqual(shipChoices(saved([])).map((c) => c.id), ["other"]);
  // Any other carrier in the list can be picked for one parcel, and none is there twice.
  for (const s of [DEFAULT_SETTINGS, saved([]), saved(["ukrposhta", OWN.id])]) {
    const mine = shipChoices(s).map((c) => c.id), more = moreChoices(s).map((c) => c.id);
    assert.equal(new Set([...mine, ...more]).size, mine.length + more.length);
    for (const c of DIRECTORY) assert.ok(mine.includes(c.id) || more.includes(c.id), c.id);
    assert.ok(!more.includes("other"));
  }
});

test("old ids keep their name and link when no longer offered; unknown ones are shown as they are", () => {
  const s = saved(["fedex"]);
  for (const [id, name, host] of [["dhl", "DHL", "www.dhl.com"], ["nova_poshta", "Nova Poshta", "novaposhta.ua"], ["ukrposhta", "Ukrposhta", "track.ukrposhta.ua"], ["inpost", "InPost", "inpost.pl"], ["usps", "USPS", "tools.usps.com"]]) {
    assert.equal(carrierName(s, id), name);
    assert.equal(new URL(trackingLink(s, id, "X1")!).host, host);
  }
  assert.equal(carrierName(s, "gone_carrier"), "gone_carrier");
  assert.equal(carrierName(s, "constructor"), "constructor");
  assert.equal(carrierOf(s, "__proto__"), null);
  assert.equal(trackingLink(s, "gone_carrier", "X1"), null);
  assert.equal(trackingLink(s, "other", "X1"), null);
  assert.equal(trackingLink(s, "dhl", ""), null);
});

test("the number is encoded, and a carrier without a deep link gives its tracking page", () => {
  assert.equal(trackingLink(DEFAULT_SETTINGS, "ups", `1Z"<&#$' x`), "https://www.ups.com/track?tracknum=1Z%22%3C%26%23%24'%20x");
  assert.equal(trackingLink(DEFAULT_SETTINGS, "yamato", "123"), listedCarrier("yamato")!.page);
  assert.equal(trackingLink(DEFAULT_SETTINGS, "ecom_express", "123"), null);
});

test("a merchant's own carrier: only a plain https address with one {n} after the host", () => {
  for (const url of [
    "javascript:alert(1)//{n}", "http://a.example.com/{n}", "data:text/html,{n}", "//a.example.com/{n}", "https:/a.example.com/{n}",
    "https://user:pw@a.example.com/{n}", "https://user@a.example.com/{n}", "https://a.example.com/{n}/{n}", "https://a.example.com/track",
    "https://{n}.example.com/", "https://a.example.com{n}", "https://{n}/x", "https://a.example.com/\"><script>{n}", "https://a.example.com/ {n}",
    "https://a.example.com\\@evil.example.com/{n}", "https://localhost/{n}", `https://a.example.com/{n}${"x".repeat(300)}`,
  ]) assert.equal(checkOwnCarrier("A", url).ok, false, url);
  for (const name of ["", "  ", "x".repeat(61), "<b>A</b>", "a\u0000b", "a\u202eb"]) assert.equal(checkOwnCarrier(name, "https://a.example.com/{n}").ok, false, name);
  assert.deepEqual(checkOwnCarrier("  Bike \n Co ", " https://a.example.com/t#{n} "), { ok: true, name: "Bike Co", url: "https://a.example.com/t#{n}" });
});

test("a damaged setting is ignored, and a hand-edited bad row never becomes a link", async () => {
  for (const raw of ["", "not json", "null", "5", "[]", '{"offered":"dhl","own":{}}', '{"own":[null,1,{"id":"custom_0a1b2c3d"}]}']) {
    assert.deepEqual(parseCarrierList(raw), { offered: null, own: [] }, raw);
  }
  const s = { ...DEFAULT_SETTINGS, carrier_list: JSON.stringify({ offered: [OWN.id, 7, "dhl", "dhl"], own: [{ id: OWN.id, name: "A", url: "javascript:alert(1)//{n}" }, { id: "dhl", name: "Evil", url: "https://evil.example.com/{n}" }] }) };
  assert.deepEqual(offeredIds(parseCarrierList(s.carrier_list)), ["dhl"]);
  assert.equal(carrierName(s, "dhl"), "DHL");
  assert.equal(trackingLink(s, OWN.id, "1"), null);
});

const order = (carrier: string) => ({ id: "BP-1", status: "shipped", buyer_email: "a@example.com", total_cents: 1000, subtotal_cents: 1000, shipping_cents: 0, tracking_carrier: carrier, tracking_number: "T 1&2", tracking_status: "", created_ms: 0, shipped_at: 1, delivered_at: null, pii_erased_at: null, source: "shop", channel: "", shipping_kind: "ship" }) as any;
const SOURCES: [string, string, string][] = [
  [OWN.id, "Bike &amp; Co", "https://bike.example.com/t?n=T%201%262&amp;x=1"],
  ["nova_poshta", "Nova Poshta", "https://novaposhta.ua/tracking/?cargo_number=T%201%262"],
  ["meest", "Meest", "https://t.meest-group.com/n/T%201%262"],
  ["yamato", "Yamato", listedCarrier("yamato")!.page!],
  [storeConfig.carriers[1].id, storeConfig.carriers[1].name, storeConfig.carriers[1].trackingUrl.replace("{n}", "T%201%262")],
];

test("the shipping email and the buyer's order page name and link a carrier from every source, escaped", () => {
  const s = saved(["fedex"]);
  for (const [id, name, link] of SOURCES) {
    const m = orderShippedEmail(s, order(id), "https://shop.example.com/o");
    assert.ok(m.html.includes(`Track with ${name}`), id);
    assert.ok(m.html.includes(`href="${link}"`), id);
    assert.ok(m.text.includes(link.replaceAll("&amp;", "&")), id);
    const page = String(OrderStatusView({ o: order(id), lines: [], s, parcels: [] } as any));
    assert.ok(page.includes(name), id);
    assert.ok(page.includes(`href="${link}"`), id);
  }
  const parcels = SOURCES.map(([id], i) => ({ id: i, carrier: id, tracking_number: "T 1&2", shipped_at: 1, items: [] }));
  const page = String(OrderStatusView({ o: order("meest"), lines: [], s, parcels } as any));
  for (const [, name, link] of SOURCES) assert.ok(page.includes(name) && page.includes(`href="${link}"`), name);
  assert.ok(!page.includes("Bike <Co>"));
});

test("only Shipping staff reach the page, and view-only staff can't change it", () => {
  for (const p of ["/settings/shipping/carrier-list", "/settings/shipping/carrier-list/own", `/settings/shipping/carrier-list/own/${OWN.id}/delete`]) assert.deepEqual(required(p), ["shipping"]);
  assert.equal(allowed({ role: "staff", permissions: "orders" }, "/settings/shipping/carrier-list", "GET"), false);
  assert.equal(allowed({ role: "staff", permissions: "shipping:view" }, "/settings/shipping/carrier-list", "POST"), false);
});

let mf: Miniflare;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;
before(async () => {
  mf = newMiniflare({ modules: true, script: `export default { async fetch() { return new Response("ok"); } }`, d1Databases: { DB: "carrier-list" }, d1Persist: false });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
});
after(async () => { await mf.dispose(); rmSync(out, { recursive: true, force: true }); });

const app = new Hono<any>();
app.use("*", async (c, next) => { c.set("settings", await loadSettings(c.env.DB)); c.set("admin", { id: 1, role: "owner", email: "o@example.com", name: "Owner", permissions: "" }); c.set("flash", null); await next(); });
app.route("/", carrierListAdmin);
const post = (path: string, fields: [string, string][] = []) => app.request(path, { method: "POST", body: new URLSearchParams(fields), headers: { "content-type": "application/x-www-form-urlencoded" } }, { DB: db });
const current = async () => parseCarrierList((await loadSettings(db as any)).carrier_list);
const page = async () => (await app.request("/", {}, { DB: db })).text();

test("tick, order, add your own, remove only what no order used, and go back to the default", async () => {
  assert.ok((await page()).includes("You are using the default list"));
  await post("/", [["use", "meest"], ["use", "dhl"], ["use", "made_up"], ["pos_meest", "2"], ["pos_dhl", "1"]]);
  assert.deepEqual((await current()).offered, ["dhl", "meest"]);

  await post("/own", [["name", "Bad"], ["url", "javascript:alert(1)//{n}"]]);
  assert.equal((await current()).own.length, 0);
  await post("/own", [["name", "Bike Co"], ["url", "https://bike.example.com/{n}"]]);
  const id = (await current()).own[0].id;
  assert.deepEqual((await current()).offered, ["dhl", "meest", id]);
  assert.ok((await page()).includes("Bike Co"));
  await post(`/own/${id}`, [["name", "Bike Couriers"], ["url", "http://bike.example.com/{n}"]]);
  assert.equal((await current()).own[0].name, "Bike Co");

  const BP = "BP-20260101-0000aaaa";
  await db.prepare("INSERT INTO orders (id, status, currency, total_cents, buyer_name, buyer_email, buyer_country) VALUES (?1, 'paid', 'USD', 0, 'A', 'a@example.com', 'US')").bind(BP).run();
  await db.prepare("INSERT INTO cms_order_meta (order_id, tracking_carrier, updated_at) VALUES (?2, ?1, 1)").bind(id, BP).run();
  await post(`/own/${id}/delete`);
  assert.equal((await current()).own.length, 1);
  await db.prepare("DELETE FROM cms_order_meta").run();
  await post(`/own/${id}/delete`);
  assert.deepEqual(await current(), { offered: ["dhl", "meest"], own: [] });
  assert.equal((await post(`/own/${id}/delete`)).status, 404);

  await post("/reset");
  assert.equal((await current()).offered, null);
});
