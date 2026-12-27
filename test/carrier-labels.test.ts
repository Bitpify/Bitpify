// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

// Shipping labels (lib/parcels/): never two for one press, nothing lost when the carrier's answer is, and no buyer data kept.
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { after, afterEach, before, beforeEach, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { applyMigrations } from "./sql.ts";
import { b64url } from "../src/core/seal.ts";
import { seedCatalog } from "../src/core/catalog.ts";
import { listShipments, addShipment } from "../src/core/shipments.ts";
import { createOrderId, ensureStockRows, reserveOrder } from "../src/core/stock.ts";
import { initPii, orderSealKeys } from "../src/lib/pii.ts";
import { erasePii, getOrder } from "../src/lib/orders.ts";
import { DEFAULT_SETTINGS } from "../src/lib/settings.ts";
import { required, allowed } from "../src/lib/permissions.ts";
import { checkSecret, SECRET_FIELDS } from "../src/lib/secrets.ts";
import { buyLabel, cancelLabel, dropLabel, labelFile, labelOf, labelOpen, labelReference, labelsOf, recoverLabel, STALE_MS, type NewLabel } from "../src/lib/parcels/labels.ts";
import { CARRIER_DEFAULTS, type CarrierSettings } from "../src/lib/parcels/settings.ts";
import { findSettlement, lookUpSender, novaPoshta, npDate, uaPhone } from "../src/lib/parcels/novaposhta.ts";
import { inpost, plPhone, plPostcode } from "../src/lib/parcels/inpost.ts";
import type { CarrierCtx } from "../src/lib/parcels/types.ts";
import type { Env } from "../src/types.ts";

const ITEM = "silver-bar-1oz";
const REF = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const KEY = "b".repeat(32);
const NAME = "Приклад Тест", STREET = "вул. Таємна", PHONE = "0501112233";
const pair = (await webcrypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as { publicKey: webcrypto.CryptoKey; privateKey: webcrypto.CryptoKey };
const jwk = await webcrypto.subtle.exportKey("jwk", pair.privateKey);
const SEAL = { PII_SEAL_PUBLIC_KEY: b64url(new Uint8Array(await webcrypto.subtle.exportKey("raw", pair.publicKey))), PII_INDEX_KEY: "test-index-key-0123456789abcdefghijklmnop" };
const settings: CarrierSettings = {
  ...CARRIER_DEFAULTS, parcel: { ...CARRIER_DEFAULTS.parcel, description: "Друк" },
  novaPoshta: { ...CARRIER_DEFAULTS.novaPoshta, enabled: true, city: "Київ", branch: "1", phone: "0500000000", cityRef: REF(1), branchRef: REF(2), senderRef: REF(3), contactRef: REF(4) },
  inpost: { ...CARRIER_DEFAULTS.inpost, enabled: true, organization: "77", company: "Example Shop", email: "shop@example.com", phone: "500600700", street: "Przykładowa", building: "1", city: "Warszawa", postalCode: "00-001", quoteLocker: "KRA010" },
};
const PDF = new TextEncoder().encode("%PDF-1.7 test");
const ok = (data: unknown) => Response.json({ success: true, data, errors: [] });
const kyiv = { TotalCount: 1, Addresses: [{ MainDescription: "Київ", Area: "", Region: "Київська", SettlementTypeCode: "м.", DeliveryCity: REF(9), Present: "м. Київ" }] };

let mf: Miniflare;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;
let calls: { url: string; method: string; body: any; auth?: string }[] = [];
let sent: any[] = [];
const realFetch = globalThis.fetch;
/** Answers by method; a test replaces the ones it is about. */
let on: Record<string, (body: any) => Response | Promise<Response>> = {};
let waybill = 0;
const fake = (async (input: any, init: any = {}) => {
  const url = String(input), body = init.body ? JSON.parse(init.body) : {};
  calls.push({ url, method: init.method ?? "GET", body, auth: init.headers?.authorization });
  const what = url.startsWith("https://api.novaposhta.ua/v2.0/json/") ? body.calledMethod : `${init.method ?? "GET"} ${new URL(url).pathname}`;
  const h = on[what];
  return h ? h(body) : new Response("unexpected " + what, { status: 500 });
}) as typeof fetch;
const ctx = (over: Partial<CarrierCtx> = {}): CarrierCtx => ({ env: { DB: db, NP_API_KEY: KEY, INPOST_TOKEN: "t".repeat(40), PUBLIC_URL: "https://shop.example.com", ORDER_LINK_SECRET: "test_order_link_secret_0123456789abcdef", MAIL_FROM: "Shop <shop@example.com>", RESEND_API_KEY: "re_test", ...SEAL } as unknown as Env, settings, fetchImpl: fake, timeoutMs: 300, pollMs: 0, ...over });
const made = (m: string) => calls.filter((c) => c.body.calledMethod === m).length;

before(async () => {
  mf = newMiniflare({ modules: true, script: `export default { async fetch() { return new Response("ok"); } }`, d1Databases: { DB: "carrier-labels" }, d1Persist: false });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  await seedCatalog(db);
  await ensureStockRows(db);
  await db.prepare("UPDATE stock SET qty = 1000").run();
  await initPii({ ...SEAL, PII_SEAL_PRIVATE_KEY: JSON.stringify({ kty: "OKP", crv: "X25519", x: jwk.x, d: jwk.d }) } as Env);
});
beforeEach(() => {
  calls = []; sent = [];
  on = {
    searchSettlements: () => ok([kyiv]),
    save: () => { waybill++; return ok([{ Ref: REF(1000 + waybill), CostOnSite: 85, IntDocNumber: String(20450000000000 + waybill), TypeDocument: "InternetDocument" }]); },
    delete: () => ok([{ Ref: "x" }]),
  };
  globalThis.fetch = (async (input: any, init?: any) => { if (String(input).startsWith("https://api.resend.com/")) { sent.push(JSON.parse(String(init.body))); return new Response("{}"); } return realFetch(input, init); }) as typeof fetch;
});
afterEach(() => { globalThis.fetch = realFetch; });
after(async () => { await mf.dispose(); });

let n = 0;
async function paid(quantity = 1, status = "paid") {
  n++;
  const id = createOrderId();
  await reserveOrder(db as never, { id, lines: [{ slug: ITEM, quantity }], buyerName: NAME, buyerEmail: `label${n}@example.com`, buyerCountry: "Ukraine", buyerAddress: `${STREET} 5`, buyerCity: "Київ", buyerPostalCode: "01001", buyerPhone: PHONE, buyerNote: null, ackPayInvoiced: true, ackReadPayPage: true, status: "reserved", seal: orderSealKeys() } as never);
  await db.prepare("UPDATE orders SET status = ?2 WHERE id = ?1").bind(id, status).run();
  return id;
}
const to = { name: NAME, phone: PHONE, email: "label@example.com", street: STREET, building: "5", flat: "", city: "Київ", region: "", postalCode: "01001", point: "12" };
const ask = async (id: string, over: Partial<NewLabel> = {}): Promise<NewLabel> => ({
  order: (await getOrder(db as never, id))!, formKey: crypto.randomUUID(), carrier: "nova_poshta", want: null, notify: false, by: "Staff",
  request: { service: "branch", parcel: { weightG: 500, lengthCm: 20, widthCm: 15, heightCm: 8 }, to, valueCents: 50000, description: "Друк" }, ...over,
});
const buy = async (id: string, over: Partial<NewLabel> = {}, c = ctx()) => buyLabel(c, DEFAULT_SETTINGS, await ask(id, over), null);
const status = async (id: string) => (await db.prepare("SELECT status FROM orders WHERE id = ?1").bind(id).first<{ status: string }>())!.status;

test("a label ships the order like a number typed by hand: parcel, tracking, email", async () => {
  const id = await paid(2);
  const r = await buy(id, { notify: true });
  assert.ok(r.ok, r.message);
  const o = (await getOrder(db as never, id))!;
  const [l] = await labelsOf(db as never, id);
  assert.deepEqual([o.status, o.tracking_carrier, o.tracking_number], ["shipped", "nova_poshta", l.tracking_number]);
  assert.deepEqual([l.status, l.cost_cents, l.currency], ["created", 8500, "UAH"]);
  assert.deepEqual((await listShipments(db as never, id)).map((s) => [s.id, s.carrier, s.tracking_number, s.items]), [[l.shipment_id, "nova_poshta", l.tracking_number, [{ slug: ITEM, quantity: 2 }]]]);
  assert.ok(sent.length === 1 && sent[0].html.includes(l.tracking_number));
  const p = calls.find((c) => c.body.calledMethod === "save")!.body.methodProperties;
  assert.deepEqual([p.PayerType, p.NewAddress, p.ServiceType, p.RecipientCityName, p.RecipientAddressName, p.RecipientType, p.RecipientsPhone, p.CitySender, p.InfoRegClientBarcodes], ["Sender", "1", "WarehouseWarehouse", "Київ", "12", "PrivatePerson", "380501112233", REF(1), String(l.id)]);
});

test("to the door: street, building and flat go in their own fields", async () => {
  const id = await paid();
  const base = await ask(id);
  await buyLabel(ctx(), DEFAULT_SETTINGS, { ...base, request: { ...base.request, service: "address", to: { ...to, flat: "7" } } }, null);
  const p = calls.find((c) => c.body.calledMethod === "save")!.body.methodProperties;
  assert.deepEqual([p.ServiceType, p.RecipientAddressName, p.RecipientHouse, p.RecipientFlat], ["WarehouseDoors", STREET, "5", "7"]);
});

test("a double click, a resent form and two tabs buy one label", async () => {
  const id = await paid(2);
  const form = await ask(id);
  const both = await Promise.all([buyLabel(ctx(), DEFAULT_SETTINGS, form, null), buyLabel(ctx(), DEFAULT_SETTINGS, form, null), buy(id), buy(id)]);
  assert.equal(both.filter((r) => r.ok).length, 1);
  assert.equal(made("save"), 1);
  assert.equal((await buyLabel(ctx(), DEFAULT_SETTINGS, form, null)).ok, false);
  assert.equal(made("save"), 1);
  assert.equal((await listShipments(db as never, id)).length, 1);
});

test("a resent form for part of an order does not ship the next part", async () => {
  const id = await paid(3);
  const form = await ask(id, { want: { [ITEM]: 1 } });
  assert.ok((await buyLabel(ctx(), DEFAULT_SETTINGS, form, null)).ok);
  assert.equal(await status(id), "paid");
  assert.equal((await buyLabel(ctx(), DEFAULT_SETTINGS, form, null)).ok, false);
  assert.equal(made("save"), 1);
  // A tab opened before the first parcel, asking for all three.
  assert.equal((await buy(id, { want: { [ITEM]: 3 } })).ok, false);
  assert.ok((await buy(id)).ok, "the rest is a label of its own");
  assert.equal(await status(id), "shipped");
  assert.deepEqual((await listShipments(db as never, id)).map((s) => s.items[0].quantity), [1, 2]);
});

test("the carrier refuses: nothing is shipped, the order is free again, and its words stay out of the log", async () => {
  const id = await paid();
  on.save = () => Response.json({ success: false, data: [], errors: [`RecipientsPhone is invalid ${NAME}`] });
  const r = await buy(id);
  assert.ok(!r.ok && /RecipientsPhone is invalid/.test(r.message));
  assert.deepEqual([(await labelsOf(db as never, id))[0].status, await labelOpen(db as never, id), await status(id)], ["failed", false, "paid"]);
  const log = JSON.stringify((await db.prepare("SELECT message FROM cms_order_events WHERE order_id = ?1").bind(id).all()).results);
  assert.ok(!log.includes(NAME) && log.includes("refused"));
  on.save = () => ok([{ Ref: REF(500), IntDocNumber: "20450000999999", CostOnSite: "70" }]);
  assert.ok((await buy(id)).ok);
});

test("a lookup that fails before the label is asked for never leaves it unknown", async () => {
  const id = await paid();
  on.searchSettlements = () => new Response("", { status: 502 });
  const r = await buy(id);
  assert.ok(!r.ok && /Nothing was made/.test(r.message));
  assert.equal((await labelsOf(db as never, id))[0].status, "failed");
  assert.equal(made("save"), 0);
});

for (const [why, save] of Object.entries({
  "times out": () => new Promise<Response>(() => {}),
  "breaks off": () => Promise.reject(new Error(`fetch failed ${KEY}`)),
  "answers with an error page": () => new Response("<html>", { status: 503 }),
  "answers without a number": () => ok([{}]),
})) {
  test(`the carrier ${why}: no second label until someone looked`, async () => {
    const id = await paid();
    on.save = save as never;
    const r = await buy(id);
    assert.ok(!r.ok && /may exist/.test(r.message) && !r.message.includes(KEY));
    assert.equal((await labelsOf(db as never, id))[0].status, "unknown");
    assert.equal((await buy(id)).ok, false);
    assert.equal(made("save"), 1);
    assert.equal(await status(id), "paid");
  });
}

test("a lost Nova Poshta waybill is found by its number and put on the order once", async () => {
  const id = await paid();
  on.save = () => new Response("", { status: 500 });
  await buy(id);
  const [l] = await labelsOf(db as never, id);
  on.getDocumentList = () => ok([{ Ref: REF(700), IntDocNumber: "20450000777777", CostOnSite: "70.00" }]);
  assert.equal((await recoverLabel(ctx(), DEFAULT_SETTINGS, id, l.id, "", null)).ok, false, "a number is needed");
  assert.equal((await recoverLabel(ctx(), DEFAULT_SETTINGS, id, l.id, "20450000777778", null)).ok, false, "not in the account");
  const twice = await Promise.all([recoverLabel(ctx(), DEFAULT_SETTINGS, id, l.id, "20450000777777", null), recoverLabel(ctx(), DEFAULT_SETTINGS, id, l.id, "20450000777777", null)]);
  assert.ok(twice.some((r) => r.ok));
  assert.deepEqual([await status(id), (await listShipments(db as never, id)).map((s) => s.tracking_number)], ["shipped", ["20450000777777"]]);
  // The same waybill can't be claimed for another order.
  const other = await paid();
  await buy(other);
  const [l2] = await labelsOf(db as never, other);
  assert.equal((await recoverLabel(ctx(), DEFAULT_SETTINGS, other, l2.id, "20450000777777", null)).ok, false);
  assert.equal(await status(other), "paid");
});

test("the Worker died while asking: the label turns up as one to check, and closing it frees the order", async () => {
  const id = await paid();
  const old = Date.now() - STALE_MS - 1000;
  await db.prepare("INSERT INTO shipping_labels (order_id, form_key, carrier, service, status, weight_g, items, parcels_before, created_at, updated_at) VALUES (?1, 'k', 'nova_poshta', 'branch', 'creating', 500, '[]', 0, ?2, ?2)").bind(id, old).run();
  assert.equal((await buy(id)).ok, false);
  const [l] = await labelsOf(db as never, id);
  assert.equal(l.status, "unknown");
  assert.equal(made("save"), 0);
  assert.ok((await dropLabel(db as never, id, l.id, "Staff")).ok);
  assert.ok((await buy(id)).ok);
});

test("a label being made right now can't be closed or cancelled", async () => {
  const id = await paid();
  await db.prepare("INSERT INTO shipping_labels (order_id, form_key, carrier, service, status, weight_g, items, parcels_before, created_at, updated_at) VALUES (?1, 'k2', 'nova_poshta', 'branch', 'creating', 500, '[]', 0, ?2, ?2)").bind(id, Date.now()).run();
  const [l] = await labelsOf(db as never, id);
  assert.equal((await dropLabel(db as never, id, l.id, "Staff")).ok, false);
  assert.equal((await cancelLabel(ctx(), id, l.id, "Staff")).ok, false);
  assert.equal(calls.length, 0);
});

test("the order was cancelled while the carrier worked: the label is kept, not the shipment", async () => {
  const id = await paid();
  const save = on.save;
  on.save = async (b) => { await db.prepare("UPDATE orders SET status = 'cancelled' WHERE id = ?1").bind(id).run(); return save(b); };
  assert.equal((await buy(id)).ok, false);
  const [l] = await labelsOf(db as never, id);
  assert.ok(l.status === "created" && l.shipment_id === null && l.carrier_ref);
  assert.deepEqual([await status(id), (await listShipments(db as never, id)).length], ["cancelled", 0]);
  assert.ok((await cancelLabel(ctx(), id, l.id, "Staff")).ok);
  assert.deepEqual([await status(id), made("delete")], ["cancelled", 1]);
});

test("only paid orders that ship, with something left to ship", async () => {
  for (const s of ["reserved", "awaiting_payment", "cancelled", "shipped"]) assert.equal((await buy(await paid(1, s))).ok, false, s);
  const pickup = await paid();
  await db.prepare("UPDATE orders SET shipping_kind = 'pickup' WHERE id = ?1").bind(pickup).run();
  assert.equal((await buy(pickup)).ok, false);
  const full = await paid();
  await addShipment(db as never, { orderId: full, carrier: "other", tracking: "X1", at: 1, by: "", parcel: [{ slug: ITEM, quantity: 1 }] });
  assert.equal((await buy(full)).ok, false);
  assert.equal(made("save"), 0);
});

test("cancelling: the carrier first, then the parcel comes off and the order is unfulfilled again; once", async () => {
  const id = await paid(2);
  await buy(id, { want: { [ITEM]: 1 } });
  await buy(id);
  assert.equal(await status(id), "shipped");
  const [second, first] = await labelsOf(db as never, id);
  const both = await Promise.all([cancelLabel(ctx(), id, second.id, "Staff"), cancelLabel(ctx(), id, second.id, "Staff")]);
  assert.equal(both.filter((r) => r.ok).length, 1);
  assert.equal(made("delete"), 1);
  assert.equal(calls.find((c) => c.body.calledMethod === "delete")!.body.methodProperties.DocumentRefs, second.carrier_ref);
  assert.equal(await status(id), "paid");
  assert.equal((await getOrder(db as never, id))!.tracking_number, "");
  assert.deepEqual((await listShipments(db as never, id)).map((s) => s.id), [first.shipment_id], "the other parcel stays");
  assert.equal((await labelOf(db as never, id, second.id))!.status, "cancelled");
  await assert.rejects(labelFile(ctx(), (await labelOf(db as never, id, second.id))!));
});

test("an order that was delivered, erased, returned or exchanged keeps its state when its label is closed or cancelled", async () => {
  const after: Record<string, (id: string) => Promise<unknown>> = {
    delivered: (id) => db.prepare("UPDATE cms_order_meta SET delivered_at = 1000 WHERE order_id = ?1").bind(id).run(),
    erased: (id) => erasePii(db as never, id, "Staff"),
    returned: (id) => db.prepare("INSERT INTO order_returns (order_id, lines, reason, created_at) VALUES (?1, '[]', 'other', 1)").bind(id).run(),
    exchange: async (id) => db.prepare("INSERT INTO order_returns (order_id, lines, reason, created_at, exchange_order_id) VALUES (?1, '[]', 'other', 1, ?2)").bind(await paid(), id).run(),
  };
  for (const [what, happen] of Object.entries(after)) for (const how of ["close", "cancel"]) {
    const id = await paid();
    await buy(id);
    const [l] = await labelsOf(db as never, id);
    await happen(id);
    const meta = () => db.prepare("SELECT tracking_number, shipped_at, delivered_at FROM cms_order_meta WHERE order_id = ?1").bind(id).first();
    const was = await meta();
    const r = how === "close" ? await dropLabel(db as never, id, l.id, "Staff") : await cancelLabel(ctx(), id, l.id, "Staff");
    assert.ok(r.ok && /stay as they are/.test(r.message), `${what} ${how}: ${r.message}`);
    assert.equal(await status(id), "shipped", what);
    assert.deepEqual(await meta(), was, what);
    assert.equal((was as any).shipped_at === null, false);
    assert.deepEqual((await listShipments(db as never, id)).map((s) => s.id), [l.shipment_id], what);
    assert.equal((await labelOf(db as never, id, l.id))!.status, "cancelled");
  }
});

test("cancelling refused or unanswered: everything stays as it was, and it can be tried again", async () => {
  const id = await paid();
  await buy(id);
  const [l] = await labelsOf(db as never, id);
  on.delete = () => Response.json({ success: false, errors: ["Document already accepted"] });
  const no = await cancelLabel(ctx(), id, l.id, "Staff");
  assert.ok(!no.ok && /already accepted/.test(no.message));
  on.delete = () => new Promise<Response>(() => {});
  assert.match((await cancelLabel(ctx(), id, l.id, "Staff")).message, /may be cancelled/);
  assert.deepEqual([(await labelOf(db as never, id, l.id))!.status, await status(id), (await listShipments(db as never, id)).length], ["created", "shipped", 1]);
  on.delete = () => ok([{ Ref: l.carrier_ref }]);
  assert.ok((await cancelLabel(ctx(), id, l.id, "Staff")).ok);
});

test("the items of an order can't be changed while a label is unfinished", async () => {
  const id = await paid();
  on.save = () => new Response("", { status: 500 });
  await buy(id);
  const cols = (await db.prepare("PRAGMA table_info(order_edits)").all<{ name: string; notnull: number; dflt_value: string | null }>()).results.filter((c) => c.notnull && c.dflt_value === null && !["id", "order_id", "status"].includes(c.name));
  await assert.rejects(db.prepare(`INSERT INTO order_edits (id, order_id, status, ${cols.map((c) => c.name)}) VALUES ('e1', ?1, 'pending', ${cols.map(() => "1")})`).bind(id).run(), /order_change_conflict/);
});

test("the file comes from the carrier each time, only as a PDF; the key never shows in an error", async () => {
  const id = await paid();
  await buy(id);
  const [l] = await labelsOf(db as never, id);
  const path = `GET /orders/printMarking100x100/orders[]/${l.carrier_ref}/type/pdf/apiKey/${KEY}/zebra`;
  on[path] = () => new Response(PDF, { headers: { "content-type": "application/pdf" } });
  assert.deepEqual(await labelFile(ctx(), l), { kind: "label", mime: "application/pdf", bytes: PDF });
  assert.ok(calls.at(-1)!.url.startsWith("https://my.novaposhta.ua/"));
  for (const bad of [() => new Response("<html>sign in</html>"), () => new Response("", { status: 302, headers: { location: "https://evil.example.com/" } }), () => Promise.reject(new Error(calls.at(-1)!.url))]) {
    on[path] = bad as never;
    await assert.rejects(labelFile(ctx(), l), (e: Error) => !e.message.includes(KEY) && /Nova Poshta/.test(e.message));
  }
});

test("nothing about the buyer is kept with a label, before or after an erase", async () => {
  const id = await paid();
  await buy(id);
  const rows = async () => JSON.stringify([(await db.prepare("SELECT * FROM shipping_labels").all()).results, (await db.prepare("SELECT * FROM cms_order_events").all()).results, (await db.prepare("SELECT * FROM order_shipments").all()).results]);
  for (const secret of [NAME, STREET, PHONE, "380501112233", "label@example.com"]) assert.ok(!(await rows()).includes(secret), secret);
  await erasePii(db as never, id, "Staff");
  assert.equal((await labelsOf(db as never, id)).length, 1);
});

// ── Nova Poshta setup ──────────────────────────────────────────────────────
test("Nova Poshta setup looks its ids up, and refuses to guess between places or senders", async () => {
  on.getWarehouses = () => ok([{ Ref: REF(20), Number: "3", Description: "Відділення №3"}]);
  on.getCounterparties = () => ok([{ Ref: REF(30), Description: "ФОП Приклад" }, { Ref: REF(31), Description: "ТОВ Зразок" }]);
  on.getCounterpartyContactPersons = () => ok([{ Ref: REF(40), Description: "Контакт", Phones: "380500000000" }]);
  const f = { city: "Київ", region: "", branch: "3", senderName: "" };
  await assert.rejects(lookUpSender(ctx(), f), /several senders/);
  assert.deepEqual(await lookUpSender(ctx(), { ...f, senderName: "зразок" }), { cityRef: REF(9), branchRef: REF(20), branchText: "Відділення №3", senderRef: REF(31), senderText: "ТОВ Зразок", contactRef: REF(40), contactText: "Контакт" });
  await assert.rejects(lookUpSender(ctx(), { ...f, branch: "4", senderName: "зразок" }), /no branch 4/);
  assert.deepEqual(calls.find((c) => c.body.calledMethod === "getWarehouses")!.body.methodProperties, { CityRef: REF(9), WarehouseId: "3" });
  on.searchSettlements = () => ok([{ Addresses: ["Одеська", "Сумська"].map((Area, i) => ({ MainDescription: "Миколаївка", Area, Region: "", SettlementTypeCode: "с.", DeliveryCity: REF(50 + i), Present: `с. Миколаївка, ${Area}` })) }]);
  await assert.rejects(findSettlement(ctx(), "Миколаївка"), /Одеська.*Сумська/);
  assert.equal((await findSettlement(ctx(), "с. Миколаївка", "сумська")).cityRef, REF(51));
});

test("phones, postcodes and dates", () => {
  assert.deepEqual(["+380 50 111-22-33", "0501112233", "501112233", "+48500600700", ""].map(uaPhone), ["380501112233", "380501112233", null, null, null]);
  assert.deepEqual(["+48 500 600 700", "0048500600700", "500600700", "48500600", "+380501112233"].map(plPhone), ["500600700", "500600700", "500600700", null, null]);
  assert.deepEqual(["00-001", "00001", "0001"].map(plPostcode), ["00-001", "00-001", null]);
  assert.equal(npDate(Date.UTC(2026, 11, 31, 23, 30)), "01.01.2027");
});

// ── InPost ─────────────────────────────────────────────────────────────────
const SHIPMENTS = "/v1/organizations/77/shipments";
const ipTo = { ...to, name: "Anna Maria Przykład", phone: "+48 500 111 222", point: "kra010", street: "ul. Tajna", city: "Kraków", postalCode: "30001", flat: "3" };
const ip = async (id: string, service = "locker") => { const a = await ask(id, { carrier: "inpost" }); return { ...a, request: { ...a.request, service, to: ipTo, valueCents: service === "locker" ? 0 : 10000, parcel: { ...a.request.parcel, lockerSize: "medium" as const } } }; };

test("InPost to a locker: made, polled until its number is there, then on the order", async () => {
  const id = await paid();
  let looked = 0;
  on[`POST ${SHIPMENTS}`] = () => Response.json({ id: 9001, status: "created", tracking_number: null }, { status: 201 });
  on["GET /v1/shipments/9001"] = () => Response.json(++looked < 3 ? { id: 9001, status: "offer_selected", tracking_number: null } : { id: 9001, status: "confirmed", tracking_number: "523000015611700083038270" });
  const r = await buyLabel(ctx(), DEFAULT_SETTINGS, await ip(id), null);
  assert.ok(r.ok, r.message);
  const [l] = await labelsOf(db as never, id);
  assert.deepEqual([l.carrier_ref, l.tracking_number, await status(id)], ["9001", "523000015611700083038270", "shipped"]);
  const c = calls[0];
  assert.deepEqual([c.auth, c.body.service, c.body.custom_attributes, c.body.parcels, c.body.reference, c.body.receiver, c.body.insurance], [
    `Bearer ${"t".repeat(40)}`, "inpost_locker_standard", { target_point: "KRA010" }, [{ template: "medium" }], labelReference(id, l.id),
    { first_name: "Anna Maria", last_name: "Przykład", email: "label@example.com", phone: "500111222" }, undefined,
  ], "a locker gets no street address");
  on["GET /v1/shipments/9001/label"] = () => new Response(PDF);
  assert.deepEqual((await labelFile(ctx(), l)).bytes, PDF);
  assert.ok(calls.at(-1)!.url.endsWith("?format=pdf&type=A6"));
});

test("InPost by courier: address, size in mm, weight in kg, insurance", async () => {
  const id = await paid();
  on[`POST ${SHIPMENTS}`] = () => Response.json({ id: 9002, status: "confirmed", tracking_number: "623000015611700083038271" }, { status: 201 });
  assert.ok((await buyLabel(ctx(), DEFAULT_SETTINGS, await ip(id, "courier"), null)).ok);
  const b = calls[0].body;
  assert.deepEqual([b.service, b.receiver.address, b.parcels, b.insurance], ["inpost_courier_standard", { street: "ul. Tajna", building_number: "5/3", city: "Kraków", post_code: "30-001", country_code: "PL" },
    [{ dimensions: { length: "200", width: "150", height: "80", unit: "mm" }, weight: { amount: "0.5", unit: "kg" } }], { amount: 100, currency: "PLN" }]);
});

test("InPost's number comes late: the order waits, a second label is blocked, and checking again finishes it", async () => {
  const id = await paid();
  on[`POST ${SHIPMENTS}`] = () => Response.json({ id: 9003, status: "created", tracking_number: null }, { status: 201 });
  on["GET /v1/shipments/9003"] = () => new Response("", { status: 502 });
  assert.ok((await buyLabel(ctx(), DEFAULT_SETTINGS, await ip(id), null)).ok);
  const [l] = await labelsOf(db as never, id);
  assert.deepEqual([l.status, l.carrier_ref, await status(id)], ["waiting", "9003", "paid"]);
  assert.equal((await buyLabel(ctx(), DEFAULT_SETTINGS, await ip(id), null)).ok, false);
  on["GET /v1/shipments/9003"] = () => Response.json({ id: 9003, status: "confirmed", tracking_number: "523000015611700083038273" });
  assert.ok((await recoverLabel(ctx(), DEFAULT_SETTINGS, id, l.id, "", null)).ok);
  assert.equal(await status(id), "shipped");
});

test("a lost InPost label is found by its reference; none found is said, not assumed", async () => {
  const id = await paid();
  on[`POST ${SHIPMENTS}`] = () => new Response("", { status: 504 });
  assert.equal((await buyLabel(ctx(), DEFAULT_SETTINGS, await ip(id), null)).ok, false);
  const [l] = await labelsOf(db as never, id);
  on[`GET ${SHIPMENTS}`] = () => Response.json({ count: 1, items: [{ id: 1, reference: "other", status: "confirmed", tracking_number: "1".repeat(24) }] });
  assert.equal((await recoverLabel(ctx(), DEFAULT_SETTINGS, id, l.id, "", null)).ok, false);
  assert.equal((await labelOf(db as never, id, l.id))!.status, "unknown");
  on[`GET ${SHIPMENTS}`] = () => Response.json({ count: 2, items: [{ id: 1, reference: "other" }, { id: 9004, reference: labelReference(id, l.id), status: "confirmed", tracking_number: "523000015611700083038274" }] });
  assert.ok((await recoverLabel(ctx(), DEFAULT_SETTINGS, id, l.id, "", null)).ok);
  assert.equal(await status(id), "shipped");
});

test("InPost: a refusal names the field, and a confirmed label can't be cancelled", async () => {
  const id = await paid();
  on[`POST ${SHIPMENTS}`] = () => Response.json({ status: 400, error: "validation_failed", message: "There are some validation errors.", details: { custom_attributes: [{ target_point: ["does_not_exist"] }] } }, { status: 400 });
  assert.match((await buyLabel(ctx(), DEFAULT_SETTINGS, await ip(id), null)).message, /custom_attributes target_point: does_not_exist/);
  assert.equal((await labelsOf(db as never, id))[0].status, "failed");
  on[`POST ${SHIPMENTS}`] = () => Response.json({ id: 9005, status: "confirmed", tracking_number: "523000015611700083038275" }, { status: 201 });
  await buyLabel(ctx(), DEFAULT_SETTINGS, await ip(id), null);
  const [l] = await labelsOf(db as never, id);
  on["DELETE /v1/shipments/9005"] = () => Response.json({ status: 400, error: "invalid_action" }, { status: 400 });
  assert.match((await cancelLabel(ctx(), id, l.id, "Staff")).message, /once it is confirmed/);
  assert.equal(await status(id), "shipped");
  assert.ok((await dropLabel(db as never, id, l.id, "Staff")).ok, "staff can still take it off the order");
  assert.equal(await status(id), "paid");
});

test("a carrier that is off, or has no key or sender, makes nothing", async () => {
  const id = await paid();
  for (const c of [ctx({ settings: CARRIER_DEFAULTS }), ctx({ env: { ...ctx().env, NP_API_KEY: "" } as Env }), ctx({ settings: { ...settings, novaPoshta: { ...settings.novaPoshta, senderRef: "" } } })]) assert.equal((await buy(id, {}, c)).ok, false);
  assert.equal(calls.length, 0);
  assert.equal(novaPoshta.missing(ctx()), null);
  assert.equal(inpost.missing(ctx()), null);
});

// ── Permissions and keys ───────────────────────────────────────────────────
test("labels need the Orders permission, carrier setup Shipping, and keys the owner", async () => {
  for (const p of ["new", "7/check", "7/cancel", "7/close", "7/file"]) assert.deepEqual(required(`/orders/LBL-0001/labels/${p}`), ["orders"]);
  assert.deepEqual(required("/settings/shipping/carriers"), ["shipping"]);
  assert.equal(allowed({ role: "staff", permissions: "orders:view" }, "/orders/LBL-0001/labels", "POST"), false);
  assert.equal(allowed({ role: "staff", permissions: "orders" }, "/settings/shipping/carriers", "GET"), false);
  assert.equal(required("/settings/integrations/inpost"), "owner");
  assert.equal(await checkSecret("INPOST_TOKEN", `${"a".repeat(900)}.${"b".repeat(900)}.${"c".repeat(300)}`), null);
  assert.ok(await checkSecret("INPOST_TOKEN", "a".repeat(5000)));
  assert.ok(await checkSecret("NP_API_KEY", "a".repeat(400)), "other keys keep their own limit");
  assert.ok(SECRET_FIELDS.has("INPOST_TOKEN"));
});
