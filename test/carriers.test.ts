// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { applyMigrations } from "./sql.ts";
import { DHL_ENDPOINT, INPOST_ENDPOINT, PROVIDERS, providerFor, UKRPOSHTA_ENDPOINT } from "../src/lib/carriers.ts";
import { maybeRefreshTracking, refreshTracking } from "../src/lib/tracking.ts";
import { getOrder } from "../src/lib/orders.ts";
import type { Env } from "../src/types.ts";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
type Call = { url: string; init?: RequestInit };
function fakeFetch(handler: (c: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const f = (async (url: string, init?: RequestInit) => { calls.push({ url: String(url), init }); return handler({ url: String(url), init }); }) as unknown as typeof fetch;
  return { f, calls };
}
const hdr = (c: Call, name: string) => new Headers(c.init?.headers).get(name);

test("only carriers with a provider have live tracking", () => {
  for (const id of ["nova_poshta", "dhl", "dhl_express", "dhl_paket", "fedex", "ups", "inpost", "ukrposhta"]) assert.ok(providerFor(id), id);
  for (const id of ["usps", "dhl_ecommerce", "other", "", null, undefined, "constructor", "__proto__", "toString"]) assert.equal(providerFor(id as string), null, String(id));
});

test("providers say whether they are configured", () => {
  const env = {} as Env;
  assert.equal(PROVIDERS.dhl.configured(env), false);
  assert.equal(PROVIDERS.ukrposhta.configured(env), false);
  assert.equal(PROVIDERS.nova_poshta.configured(env), false);
  assert.equal(PROVIDERS.inpost.configured(env), true, "InPost's tracking is public");
  assert.equal(PROVIDERS.dhl.configured({ DHL_API_KEY: "k" } as Env), true);
});

test("DHL: key in the header, the number URL-encoded, statuses mapped", async () => {
  const { f, calls } = fakeFetch(() => json({ shipments: [{ id: "123", status: { statusCode: "delivered", status: "Delivered", description: "Signed" }, estimatedTimeOfDelivery: "2026-11-25T00:00:00Z" }] }));
  const r = await PROVIDERS.dhl.track({ DHL_API_KEY: "secretkey" } as Env, [{ number: "12 3&x" }], f);
  assert.equal(calls[0].url, `${DHL_ENDPOINT}?trackingNumber=12%203%26x`);
  assert.equal(hdr(calls[0], "DHL-API-Key"), "secretkey");
  assert.deepEqual(r.map((x) => [x.code, x.delivered, x.returned]), [["delivered", true, false]]);
  const transit = await PROVIDERS.dhl.track({ DHL_API_KEY: "k" } as Env, [{ number: "1" }], fakeFetch(() => json({ shipments: [{ status: { statusCode: "transit", status: "Arrived at hub" } }] })).f);
  assert.deepEqual([transit[0].status, transit[0].delivered], ["Arrived at hub", false]);
  assert.deepEqual(await PROVIDERS.dhl.track({ DHL_API_KEY: "k" } as Env, [{ number: "1" }], fakeFetch(() => json({}, 404)).f), [], "unknown to DHL: no result, no error");
  await assert.rejects(PROVIDERS.dhl.track({ DHL_API_KEY: "k" } as Env, [{ number: "1" }], fakeFetch(() => json({}, 429)).f), /429/);
});

test("DHL Express: its own keys, else the DHL key; OK is delivered", async () => {
  const env = { DHL_EXPRESS_USER: "user01", DHL_EXPRESS_PASSWORD: "pass01" } as Env;
  assert.deepEqual([PROVIDERS.dhl_express.configured({} as Env), PROVIDERS.dhl_express.configured(env), PROVIDERS.dhl_express.configured({ DHL_API_KEY: "k" } as Env)], [false, true, true]);
  const { f, calls } = fakeFetch(() => json({ shipments: [{ events: [{ date: "2026-12-02", time: "10:00:00", typeCode: "OK", description: "Delivered" }, { date: "2026-12-01", time: "10:00:00", typeCode: "PU", description: "Shipment picked up" }] }] }));
  const r = await PROVIDERS.dhl_express.track(env, [{ number: "1234567890" }, { number: "../x" }], f);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.startsWith("https://express.api.dhl.com/mydhlapi/tracking?shipmentTrackingNumber=1234567890&"));
  assert.equal(hdr(calls[0], "authorization"), `Basic ${btoa("user01:pass01")}`);
  assert.deepEqual(r.map((x) => [x.code, x.status, x.delivered]), [["OK", "Delivered", true]]);
  assert.deepEqual(await PROVIDERS.dhl_express.track(env, [{ number: "1234567890" }], fakeFetch(() => json({ detail: "none" }, 404)).f), []);
  await assert.rejects(PROVIDERS.dhl_express.track(env, [{ number: "1234567890" }], fakeFetch(() => json({}, 401)).f));
  const other = fakeFetch(() => json({ shipments: [{ status: { statusCode: "delivered", status: "Delivered" } }] }));
  assert.equal((await PROVIDERS.dhl_express.track({ DHL_API_KEY: "k" } as Env, [{ number: "1234567890" }], other.f))[0].delivered, true);
  assert.ok(other.calls[0].url.startsWith(DHL_ENDPOINT));
});

test("FedEx: one call for many numbers, one token, delivered and returned", async () => {
  const env = { FEDEX_CLIENT_ID: "track-id", FEDEX_CLIENT_SECRET: "track-secret" } as Env;
  const one = (n: string, code: string) => ({ trackingNumber: n, trackResults: [{ latestStatusDetail: { code, statusByLocale: `Status ${code}` }, dateAndTimes: [{ type: "ESTIMATED_DELIVERY", dateTime: "2026-12-30T00:00:00-06:00" }] }] });
  const { f, calls } = fakeFetch((c) => (c.url.endsWith("/oauth/token") ? json({ access_token: "token-0001", expires_in: 3600 }) : json({ output: { completeTrackResults: [one("794900000001", "DL"), one("794900000002", "RS"), one("794900000003", "IT"), { trackingNumber: "794900000004", trackResults: [{ error: { code: "NOTFOUND" } }] }] } })));
  const docs = [1, 2, 3, 4].map((n) => ({ number: `79490000000${n}` }));
  const r = await PROVIDERS.fedex.track(env, docs, f);
  assert.deepEqual(r.map((x) => [x.number.slice(-1), x.delivered, x.returned, x.scheduled]), [["1", true, false, "2026-12-30"], ["2", false, true, "2026-12-30"], ["3", false, false, "2026-12-30"]]);
  await PROVIDERS.fedex.track(env, docs, f);
  assert.deepEqual(calls.map((c) => c.url.replace("https://apis.fedex.com", "")), ["/oauth/token", "/track/v1/trackingnumbers", "/track/v1/trackingnumbers"]);
  assert.equal(JSON.parse(String(calls[1].init?.body)).trackingInfo.length, 4);
});

test("UPS: delivered only with a delivery date, unknown numbers skipped", async () => {
  const env = { UPS_CLIENT_ID: "track-id", UPS_CLIENT_SECRET: "track-secret" } as Env;
  const ask = (pkg: unknown, status = 200) => { const x = fakeFetch((c) => (c.url.includes("/oauth/token") ? json({ access_token: "token-0001", expires_in: "14399" }) : json({ trackResponse: { shipment: [{ package: [pkg] }] } }, status))); return PROVIDERS.ups.track(env, [{ number: "1Z12345E0312345678" }], x.f).then((r) => ({ r, calls: x.calls })); };
  const done = await ask({ deliveryDate: [{ type: "DEL", date: "20261202" }], activity: [{ status: { statusCode: "011", description: "Delivered" } }] });
  assert.equal(done.calls.at(-1)!.url, "https://onlinetools.ups.com/api/track/v1/details/1Z12345E0312345678?locale=en_US");
  assert.ok(hdr(done.calls.at(-1)!, "transId") && hdr(done.calls.at(-1)!, "transactionSrc"));
  assert.deepEqual([done.r[0].status, done.r[0].delivered], ["Delivered", true]);
  const way = await ask({ deliveryDate: [{ type: "SDD", date: "20261205" }], activity: [{ status: { statusCode: "005", description: "On the Way" } }] });
  assert.deepEqual([way.r[0].delivered, way.r[0].scheduled], [false, "2026-12-05"]);
  assert.deepEqual((await ask({}, 404)).r, []);
});

test("InPost: no key, courier and locker parcels end differently", async () => {
  const answer = (status: string, type: string) => fakeFetch(() => json({ tracking_number: "n", status, type, service: type })).f;
  const num = "612345678901234567890123";
  const { f, calls } = fakeFetch(() => json({ status: "ready_to_pickup", type: "inpost_locker_standard" }));
  const a = await PROVIDERS.inpost.track({} as Env, [{ number: num }], f);
  assert.equal(calls[0].url, `${INPOST_ENDPOINT}/${num}`);
  assert.equal(hdr(calls[0], "authorization"), null);
  assert.deepEqual([a[0].status, a[0].delivered], ["Ready to pickup", false]);
  assert.equal((await PROVIDERS.inpost.track({} as Env, [{ number: num }], answer("delivered", "inpost_locker_standard")))[0].delivered, false, "in the locker is not collected");
  assert.equal((await PROVIDERS.inpost.track({} as Env, [{ number: num }], answer("picked_up", "inpost_locker_standard")))[0].delivered, true);
  assert.equal((await PROVIDERS.inpost.track({} as Env, [{ number: num }], answer("delivered", "inpost_courier_standard")))[0].delivered, true);
  assert.equal((await PROVIDERS.inpost.track({} as Env, [{ number: num }], answer("returned_to_sender", "inpost_courier_standard")))[0].returned, true);
  const none = fakeFetch(() => json({}));
  assert.deepEqual(await PROVIDERS.inpost.track({} as Env, [{ number: "../../etc" }, { number: "x" }], none.f), []);
  assert.equal(none.calls.length, 0, "a malformed number never reaches the carrier");
  assert.deepEqual(await PROVIDERS.inpost.track({} as Env, [{ number: num }], fakeFetch(() => json({ error: "uknown_tracking_number" }, 400)).f), []);
});

test("Ukrposhta: bearer, one batch call, 41000 delivered, 31200 returning", async () => {
  const { f, calls } = fakeFetch(() => json([
    { barcode: "0501234567890", event: "41000", eventName: "Final delivery" },
    { barcode: "0509999999999", event: 31200, eventName: "Returning of shipment" },
    { barcode: "0507777777777", event: "20700", eventName: "Income to sorting center" },
    { nothing: true },
  ]));
  const r = await PROVIDERS.ukrposhta.track({ UKRPOSHTA_BEARER: "11111111-2222-3333-aaaa-bcdef1234567" } as Env, [{ number: "0501234567890" }, { number: "0509999999999" }, { number: "0507777777777" }], f);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, UKRPOSHTA_ENDPOINT);
  assert.equal(hdr(calls[0], "authorization"), "Bearer 11111111-2222-3333-aaaa-bcdef1234567");
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), ["0501234567890", "0509999999999", "0507777777777"]);
  assert.deepEqual(r.map((x) => [x.delivered, x.returned]), [[true, false], [false, true], [false, false]]);
  await assert.rejects(PROVIDERS.ukrposhta.track({ UKRPOSHTA_BEARER: "b" } as Env, [{ number: "1" }], fakeFetch(() => json({ error: "no" }, 401)).f), /401/);
});

// ── refreshTracking against a real (in-memory) database ──
let mf: Miniflare;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;
before(async () => {
  mf = newMiniflare({ modules: true, script: `export default { async fetch() { return new Response("ok"); } }`, d1Databases: { DB: "carriers-unit" }, d1Persist: false });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
});
after(async () => { await mf.dispose(); });

let seq = 0;
async function shipped(carrier: string, number: string, over: Record<string, unknown> = {}) {
  const id = `EXM-20261121-2a2b${(++seq).toString(16).padStart(4, "0")}`;
  await db.prepare("INSERT INTO orders(id, status, currency, total_cents, buyer_name, buyer_email, buyer_country) VALUES (?, 'shipped', 'EUR', 1000, 'Buyer', 'b@example.com', 'UA')").bind(id).run();
  await db.prepare("INSERT INTO cms_order_meta(order_id, source, updated_at, tracking_carrier, tracking_number, shipped_at) VALUES (?, 'web', 1, ?, ?, 1)").bind(id, carrier, number).run();
  for (const [k, v] of Object.entries(over)) await db.prepare(`UPDATE cms_order_meta SET ${k} = ? WHERE order_id = ?`).bind(v as never, id).run();
  return (await getOrder(db, id))!;
}
const env = (extra: Partial<Env> = {}) => ({ DB: db, ...extra }) as unknown as Env;

test("a delivered parcel is recorded once, with an event on each status change", async () => {
  const o = await shipped("ukrposhta", "0501111111111");
  let event = "20700";
  const { f } = fakeFetch(() => json([{ barcode: "0501111111111", event, eventName: event === "41000" ? "Final delivery" : "Sorting" }]));
  const e = env({ UKRPOSHTA_BEARER: "11111111-2222-3333-aaaa-bcdef1234567" });
  assert.equal(await refreshTracking(e, [o], f), 1);
  let now = (await getOrder(db, o.id))!;
  assert.equal(now.tracking_status, "Sorting");
  assert.equal(now.delivered_at, null);
  assert.equal(await refreshTracking(e, [now], f), 0, "same status again: no new event");
  event = "41000";
  assert.equal(await refreshTracking(e, [now], f), 1);
  now = (await getOrder(db, o.id))!;
  assert.ok(now.delivered_at);
  const events = (await db.prepare("SELECT message FROM cms_order_events WHERE order_id = ? ORDER BY id").bind(o.id).all<{ message: string }>()).results.map((x) => x.message);
  assert.deepEqual(events, ["Tracking: Sorting", "Tracking: Final delivery"]);
  assert.equal(await refreshTracking(e, [now], f), 0, "a delivered order is not asked about again");
});

test("an unconfigured carrier is skipped without a call; other carriers are left alone", async () => {
  const dhlOrder = await shipped("dhl", "5550001");
  const upsOrder = await shipped("ups", "1Z999");
  const { f, calls } = fakeFetch(() => json({}));
  assert.equal(await refreshTracking(env(), [dhlOrder, upsOrder], f), 0);
  assert.equal(calls.length, 0);
});

test("a carrier with a quota is asked about few parcels, the least recently checked first", async () => {
  const a = await shipped("dhl", "6660001", { tracking_checked_at: 500 });
  const b = await shipped("dhl", "6660002", { tracking_checked_at: 100 });
  const c = await shipped("dhl", "6660003");
  const d = await shipped("dhl", "6660004", { tracking_checked_at: 300 });
  const e5 = await shipped("dhl", "6660005", { tracking_checked_at: 200 });
  const { f, calls } = fakeFetch(() => json({ shipments: [{ status: { statusCode: "transit", status: "Moving" } }] }));
  const orig = PROVIDERS.dhl.spacingMs;
  (PROVIDERS.dhl as { spacingMs: number }).spacingMs = 0;
  try { await refreshTracking(env({ DHL_API_KEY: "k" }), [a, b, c, d, e5], f); } finally { (PROVIDERS.dhl as { spacingMs: number }).spacingMs = orig; }
  assert.equal(calls.length, PROVIDERS.dhl.maxPerRun);
  assert.deepEqual(calls.map((x) => x.url.split("=")[1]), ["6660003", "6660002", "6660005"], "never checked, then oldest");
});

test("a failing carrier is logged without the key, and the parcels are marked as checked", async () => {
  const o = await shipped("ukrposhta", "0502222222222");
  const logged: unknown[][] = [];
  const orig = console.error; console.error = (...a: unknown[]) => { logged.push(a); };
  try { await refreshTracking(env({ UKRPOSHTA_BEARER: "11111111-2222-3333-aaaa-bcdef1234567" }), [o], fakeFetch(() => json({}, 500)).f); } finally { console.error = orig; }
  assert.ok((await getOrder(db, o.id))!.tracking_checked_at);
  assert.ok(!JSON.stringify(logged).includes("11111111-2222"));
});

test("a buyer's page view does not refresh a parcel checked recently", async () => {
  const o = await shipped("inpost", "612345678901234567890999", { tracking_checked_at: Date.now() - 10 * 60_000 });
  const { f, calls } = fakeFetch(() => json({ status: "delivered", type: "inpost_courier_standard" }));
  const realFetch = globalThis.fetch; globalThis.fetch = f;
  try { await maybeRefreshTracking(env(), o); } finally { globalThis.fetch = realFetch; }
  assert.equal(calls.length, 0);
});
