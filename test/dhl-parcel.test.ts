// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

// DHL Parcel Germany (lib/parcels/dhlpaket.ts, invoicePdf.ts): what is sent, by DHL's published file 2.2.0, and what is kept.
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { after, afterEach, before, beforeEach, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { applyMigrations } from "./sql.ts";
import { b64url } from "../src/core/seal.ts";
import { CURRENCY, seedCatalog } from "../src/core/catalog.ts";
import { COUNTRIES } from "../src/core/countries.ts";
import { createOrderId, ensureStockRows, reserveOrder } from "../src/core/stock.ts";
import { initPii, orderSealKeys } from "../src/lib/pii.ts";
import { getOrder } from "../src/lib/orders.ts";
import { DEFAULT_SETTINGS } from "../src/lib/settings.ts";
import { carrierApi, readyCarriers } from "../src/lib/parcels/index.ts";
import { setProductCustoms } from "../src/lib/parcels/customs.ts";
import { splitStation, stationIn } from "../src/lib/parcels/dhlpaket.ts";
import { toBase64 } from "../src/lib/parcels/files.ts";
import { commercialInvoice } from "../src/lib/parcels/invoicePdf.ts";
import { buyLabel, cancelLabel, dropLabel, labelFile, labelReference, labelsOf, recoverLabel, type NewLabel } from "../src/lib/parcels/labels.ts";
import { forgetTokens } from "../src/lib/parcels/rest.ts";
import { CARRIER_DEFAULTS, parseCarrierSettings, type CarrierSettings } from "../src/lib/parcels/settings.ts";
import type { CarrierCtx, LabelTo } from "../src/lib/parcels/types.ts";
import type { Env } from "../src/types.ts";

const ITEM = "silver-bar-1oz";
const pair = (await webcrypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as { publicKey: webcrypto.CryptoKey; privateKey: webcrypto.CryptoKey };
const jwk = await webcrypto.subtle.exportKey("jwk", pair.privateKey);
const SEAL = { PII_SEAL_PUBLIC_KEY: b64url(new Uint8Array(await webcrypto.subtle.exportKey("raw", pair.publicKey))), PII_INDEX_KEY: "test-index-key-0123456789abcdefghijklmnop" };
const S: CarrierSettings = {
  ...CARRIER_DEFAULTS, sender: { company: "Example Shop", name: "Sam Sender", phone: "+49301234567", email: "shop@example.com", line1: "Beispielweg 1", line2: "", city: "Bonn", state: "", postalCode: "53113", country: "DE" },
  dhlPaket: { enabled: true, test: false, account: "1234567890", format: "label", part: "01", partAbroad: "02", partSmall: "03", partGoods: "AA" },
};
const PDF = new TextEncoder().encode("%PDF-1.7 label"), CN23 = new TextEncoder().encode("%PDF-1.7 cn23");
let mf: Miniflare, db: Awaited<ReturnType<Miniflare["getD1Database"]>>, no = 0;
type Call = { host: string; what: string; body: any; headers: Headers; url: URL };
let calls: Call[] = [], on: Record<string, (c: Call) => Response> = {};
const realFetch = globalThis.fetch;
const fake = (async (input: any, init: any = {}) => {
  const url = new URL(String(input)), raw = init.body instanceof FormData ? init.body : String(init.body ?? "");
  const c: Call = { host: url.host, url, what: `${init.method} ${url.pathname}`, headers: new Headers(init.headers), body: typeof raw === "string" && raw.startsWith("{") ? JSON.parse(raw) : raw };
  calls.push(c);
  return on[c.what]?.(c) ?? new Response("unexpected", { status: 500 });
}) as typeof fetch;
const TOKEN = "POST /parcel/de/account/auth/ropc/v1/token", ORDERS = "POST /parcel/de/shipping/v2/orders", DOCS = "POST /parcel/de/shipping/v2/customs-documents", READ = "GET /parcel/de/shipping/v2/orders", VOID = "DELETE /parcel/de/shipping/v2/orders";
const OK = { title: "OK", statusCode: 200, status: 200 };
const env = (over = {}) => ({ DB: db, DHL_PAKET_KEY: "dhl-key", DHL_PAKET_SECRET: "dhl-secret-value", DHL_PAKET_USER: "shop-user", DHL_PAKET_PASSWORD: "portal password", PUBLIC_URL: "https://shop.example.com", ORDER_LINK_SECRET: "test_order_link_secret_0123456789abcdef", MAIL_FROM: "Shop <shop@example.com>", RESEND_API_KEY: "re_test", ...SEAL, ...over }) as unknown as Env;
const ctx = (settings = S, over = {}): CarrierCtx => ({ env: env(over), settings, fetchImpl: fake, timeoutMs: 300 });
const made = (what: string) => calls.filter((c) => c.what === what);
const sentShipment = () => made(ORDERS).at(-1)!.body.shipments[0];

before(async () => {
  mf = newMiniflare({ modules: true, script: `export default { async fetch() { return new Response("ok"); } }`, d1Databases: { DB: "dhl-parcel" }, d1Persist: false });
  db = await mf.getD1Database("DB");
  await applyMigrations(db); await seedCatalog(db); await ensureStockRows(db);
  await db.prepare("UPDATE stock SET qty = 1000").run();
  await initPii({ ...SEAL, PII_SEAL_PRIVATE_KEY: JSON.stringify({ kty: "OKP", crv: "X25519", x: jwk.x, d: jwk.d }) } as Env);
});
beforeEach(async () => {
  calls = []; forgetTokens();
  on = {
    [TOKEN]: () => Response.json({ access_token: "dhl-access-token-1", token_type: "Bearer", expires_in: 1799 }),
    [ORDERS]: (c) => Response.json({ status: OK, items: [{ shipmentNo: `00340434${String(++no).padStart(12, "0")}`, sstatus: OK, label: { b64: toBase64(PDF), fileFormat: "PDF" }, ...(c.body.shipments[0].customs ? { customsDoc: { b64: toBase64(CN23), fileFormat: "PDF" } } : {}), validationMessages: [] }] }),
    [VOID]: () => Response.json({ status: OK, items: [{ sstatus: OK }] }),
    [DOCS]: () => Response.json({ batchId: "45685f64-1234-1234-b3fc-2c963f66a123", documents: [], validationMessages: [] }, { status: 201 }),
  };
  await setProductCustoms(db as never, ITEM, "71069200", "DE");
  globalThis.fetch = (async (input: any, init?: any) => (String(input).startsWith("https://api.resend.com/") ? new Response("{}") : realFetch(input, init))) as typeof fetch;
});
afterEach(() => { globalThis.fetch = realFetch; });
after(async () => { await mf.dispose(); });

async function paid(country = "Germany") {
  const id = createOrderId();
  await reserveOrder(db as never, { id, lines: [{ slug: ITEM, quantity: 2 }], buyerName: "Erika Beispiel", buyerEmail: "erika@example.com", buyerCountry: country, buyerAddress: "Geheimweg 5", buyerCity: "Berlin", buyerPostalCode: "10115", buyerPhone: "+49 30 5550123", status: "reserved", seal: orderSealKeys(), shipping: { name: "Post", quoteCents: 1250 } } as never);
  await db.prepare("UPDATE orders SET status = 'paid' WHERE id = ?1").bind(id).run();
  return id;
}
const TO: LabelTo = { name: "Erika Beispiel", phone: "+49 30 5550123", email: "", street: "Geheimweg 5", line2: "", building: "", flat: "", city: "Berlin", region: "", postalCode: "10115", point: "" };
const buy = async (id: string, q: { service?: string; to?: Partial<LabelTo>; weightG?: number; over?: Partial<NewLabel>; c?: CarrierCtx; heightCm?: number } = {}) => buyLabel(q.c ?? ctx(), DEFAULT_SETTINGS, {
  order: (await getOrder(db as never, id))!, formKey: crypto.randomUUID(), carrier: "dhl_paket", want: null, notify: false, by: "Staff",
  request: { service: q.service ?? "paket", parcel: { weightG: q.weightG ?? 700, lengthCm: 30, widthCm: 20, heightCm: q.heightCm ?? 8 }, to: { ...TO, ...q.to }, valueCents: 0, description: "" }, ...q.over,
}, null);
const status = async (id: string) => (await db.prepare("SELECT status FROM orders WHERE id = ?1").bind(id).first<{ status: string }>())!.status;

test("inside Germany: signed in as DHL asks, the billing number of the product, the label kept sealed, cancelled", async () => {
  const id = await paid(), r = await buy(id);
  assert.ok(r.ok, r.message);
  assert.equal(await status(id), "shipped");
  const sign = made(TOKEN)[0], c = made(ORDERS)[0], [l] = await labelsOf(db as never, id);
  assert.equal(sign.host, "api-eu.dhl.com");
  assert.deepEqual(Object.fromEntries(new URLSearchParams(sign.body)), { grant_type: "password", username: "shop-user", password: "portal password", client_id: "dhl-key", client_secret: "dhl-secret-value" });
  assert.deepEqual([c.headers.get("authorization"), c.url.searchParams.get("printFormat"), c.url.searchParams.get("includeDocs"), c.body.profile], ["Bearer dhl-access-token-1", "910-300-400", "include", "STANDARD_GRUPPENPROFIL"]);
  assert.deepEqual(c.body.shipments, [{
    product: "V01PAK", billingNumber: "12345678900101", refNo: labelReference(id, l.id),
    shipper: { name1: "Example Shop", name2: "Sam Sender", addressStreet: "Beispielweg 1", postalCode: "53113", city: "Bonn", country: "DEU", email: "shop@example.com" },
    consignee: { name1: "Erika Beispiel", addressStreet: "Geheimweg 5", city: "Berlin", country: "DEU", postalCode: "10115" },
    details: { dim: { uom: "cm", height: 8, length: 30, width: 20 }, weight: { uom: "g", value: 700 } },
  }], "no phone and no email inside Germany unless they were typed");
  assert.ok(c.body.shipments[0].refNo.length >= 8 && c.body.shipments[0].refNo.length <= 35);
  const asked = calls.length;
  assert.deepEqual((await labelFile(ctx(), l)).bytes, PDF);
  assert.equal(calls.length, asked, "from the sealed copy");
  assert.ok(!JSON.stringify((await db.prepare("SELECT * FROM shipping_label_files").all()).results).includes(toBase64(PDF)));
  const gone = await cancelLabel(ctx(), id, l.id, "Staff");
  assert.ok(gone.ok, gone.message);
  assert.deepEqual([made(VOID)[0].url.searchParams.get("shipment"), made(VOID)[0].url.searchParams.get("profile"), await status(id)], [l.tracking_number, "STANDARD_GRUPPENPROFIL", "paid"]);
});

test("a Packstation or a post office, wherever the buyer wrote it", async () => {
  assert.deepEqual(stationIn("DHL Packstation 118", "Postnummer: 1234567"), { kind: "locker", number: 118, postNumber: "1234567" });
  assert.deepEqual(stationIn("12345678", "packstation Nr. 118"), { kind: "locker", number: 118, postNumber: "12345678" });
  assert.equal(stationIn("Am Packhof 118", "1234567"), null);
  assert.deepEqual(splitStation("Packstation 118, 10115 Berlin, 1234567"), { street: "Packstation 118", line2: "Postnummer 1234567", postalCode: "10115", city: "Berlin" });
  const id = await paid();
  assert.match((await buy(id, { to: { street: "Packstation 118" } })).message, /post number/);
  assert.equal(made(ORDERS).length, 0, "nothing sent");
  assert.ok((await buy(id, { to: { street: "Packstation 118", line2: "Postnummer 1234567" } })).ok);
  assert.deepEqual(sentShipment().consignee, { name: "Erika Beispiel", postalCode: "10115", city: "Berlin", country: "DEU", lockerID: 118, postNumber: "1234567" });
  const office = await paid();
  assert.ok((await buy(office, { to: { street: "Postfiliale 518", email: "erika@example.com" } })).ok);
  assert.deepEqual(sentShipment().consignee, { name: "Erika Beispiel", postalCode: "10115", city: "Berlin", country: "DEU", retailID: 518, email: "erika@example.com" });
});

test("each product where it goes, and not too large", async () => {
  const id = await paid();
  for (const [q, why] of [[{ service: "kleinpaket", weightG: 1001 }, /too heavy or too large/], [{ service: "kleinpaket", heightCm: 9 }, /too heavy or too large/], [{ service: "warenpost" }, /abroad only/], [{ weightG: 31_501 }, /31\.5 kg/], [{ to: { postalCode: "1011" } }, /5 digits/]] as const) assert.match((await buy(id, q as never)).message, why);
  assert.ok((await buy(id, { service: "kleinpaket", weightG: 900 })).ok);
  assert.deepEqual([sentShipment().product, sentShipment().billingNumber], ["V62KP", "12345678906203"]);
  const pl = await paid("Poland");
  assert.match((await buy(pl, { service: "kleinpaket", weightG: 500 })).message, /inside Germany only/);
  assert.ok((await buy(pl, { service: "warenpost", weightG: 500, to: { street: "ul. Przykladowa 5", line2: "m. 3", city: "Warszawa", postalCode: "00-001" } })).ok);
  const w = sentShipment();
  assert.deepEqual([w.product, w.billingNumber, w.services, w.customs, w.consignee], ["V66WPI", "123456789066AA", { endorsement: "RETURN" }, undefined, { name1: "Erika Beispiel", additionalAddressInformation1: "m. 3", addressStreet: "ul. Przykladowa 5", city: "Warszawa", country: "POL", postalCode: "00-001", phone: "+49 30 5550123" }]);
  const premium = await paid("France");
  assert.ok((await buy(premium, { service: "premium", to: { city: "Paris", postalCode: "75001" } })).ok);
  assert.deepEqual([sentShipment().product, sentShipment().services], ["V53WPAK", { endorsement: "RETURN", premium: true }]);
});

test("across a customs border: DHL's declaration and the shop's invoice are kept with the label", async () => {
  const id = await paid("Switzerland");
  const r = await buy(id, { to: { city: "Bern", postalCode: "3003" }, over: { customs: { reason: "sale", dutiesBy: "buyer", lines: { [ITEM]: { description: "Silver bar", unitCents: 4200 } } } } });
  assert.ok(r.ok, r.message);
  const s = sentShipment(), [l] = await labelsOf(db as never, id), money = (value: number) => ({ currency: CURRENCY, value });
  assert.equal(made(DOCS).length, 0, "only the USA wants the invoice beforehand");
  assert.deepEqual([s.product, s.services, s.consignee.country], ["V53WPAK", { endorsement: "RETURN" }, "CHE"]);
  assert.deepEqual(s.customs, {
    invoiceNo: labelReference(id, l.id), exportType: "COMMERCIAL_GOODS", postalCharges: money(12.5),
    items: [{ itemDescription: "Silver bar", countryOfOrigin: "DEU", hsCode: "71069200", packagedQuantity: 2, itemValue: money(42), itemWeight: { uom: "g", value: s.customs.items[0].itemWeight.value } }],
  });
  assert.ok(s.customs.items[0].itemWeight.value * 2 <= 700);
  assert.deepEqual((await labelFile(ctx(), l, "customs")).bytes, CN23);
  const pdf = new TextDecoder("latin1").decode((await labelFile(ctx(), l, "invoice")).bytes);
  assert.ok(pdf.startsWith("%PDF-1.4") && ["Silver bar", "71069200", "84.00", "96.50", "Erika Beispiel", "Switzerland", "DAP"].every((x) => pdf.includes(x)), pdf);
});

test("to the USA: duties paid by the shop, a long HS code, and the invoice sent first", async () => {
  const id = await paid("United States"), to = { street: "1 Example Road", city: "Austin", region: "tx", postalCode: "78701", phone: "+1 5125550123" };
  const customs = (dutiesBy: "buyer" | "shop") => ({ customs: { reason: "sale" as const, dutiesBy, lines: {} } });
  assert.match((await buy(id, { to, over: customs("buyer") })).message, /DDP/);
  await setProductCustoms(db as never, ITEM, "710692", "DE");
  assert.match((await buy(id, { to, over: customs("shop") })).message, /8 or 10 digits/);
  assert.equal(calls.length, 0, "nothing sent");
  await setProductCustoms(db as never, ITEM, "7106920000", "DE");
  on[DOCS] = () => new Response("", { status: 502 });
  assert.match((await buy(id, { to, over: customs("shop") })).message, /no label was made/);
  assert.equal((await labelsOf(db as never, id))[0].status, "failed", "not unclear: no parcel was asked for");
  on[DOCS] = () => Response.json({ batchId: "45685f64-1234-1234-b3fc-2c963f66a123" }, { status: 201 });
  const r = await buy(id, { to, over: customs("shop") });
  assert.ok(r.ok, r.message);
  const doc = made(DOCS).at(-1)!, file = doc.body.get("documents[0].data") as File;
  assert.deepEqual([doc.body.get("documents[0].documentType"), file.type, file.name.endsWith(".pdf"), doc.headers.get("content-type")], ["Invoice", "application/pdf", true, null], "the boundary is fetch's to write");
  assert.deepEqual([sentShipment().customs.invoiceUsCustoms, sentShipment().consignee.state, sentShipment().services], ["45685f64-1234-1234-b3fc-2c963f66a123", "US-TX", { endorsement: "RETURN", postalDeliveryDutyPaid: true }]);
});

test("refusals and remarks reach the person at the desk; a lost answer is found by DHL's own number", async () => {
  const id = await paid();
  on[ORDERS] = () => Response.json({ status: { title: "Bad Request", status: 400, detail: "1 of 1 shipment failed." }, items: [{ sstatus: { title: "Bad Request", status: 400 }, validationMessages: [{ property: "consignee.postalCode", validationMessage: "The postal code is wrong", validationState: "Error" }] }] }, { status: 400 });
  assert.match((await buy(id)).message, /The postal code is wrong/);
  // The same inside an answer that is fine as a whole.
  on[ORDERS] = () => Response.json({ status: OK, items: [{ sstatus: { title: "Bad Request", status: 400, detail: "Weight too high" } }] }, { status: 207 });
  assert.match((await buy(id)).message, /Weight too high/);
  assert.equal((await labelsOf(db as never, id))[0].status, "failed");
  on[ORDERS] = () => new Response("", { status: 504 });
  await buy(id);
  const [l] = await labelsOf(db as never, id), ref = "00340434000000009999";
  assert.equal(l.status, "unknown");
  const read = (over = {}) => () => Response.json({ status: OK, items: [{ shipmentNo: ref, shipmentRefNo: labelReference(id, l.id), sstatus: OK, label: { b64: toBase64(PDF) }, validationMessages: [], ...over }] });
  on[READ] = read({ shipmentRefNo: "EXM-20260101-aaaaaaaa-L1" });
  assert.match((await recoverLabel(ctx(), DEFAULT_SETTINGS, id, l.id, ref, null)).message, /another reference/);
  on[READ] = read({ shipmentRefNo: undefined });
  assert.match((await recoverLabel(ctx(), DEFAULT_SETTINGS, id, l.id, ref, null)).message, /does not say which order/);
  assert.match((await recoverLabel(ctx(), DEFAULT_SETTINGS, id, l.id, "", null)).message, /shipment number/);
  on[READ] = read();
  const found = await recoverLabel(ctx(), DEFAULT_SETTINGS, id, l.id, ref, null);
  assert.ok(found.ok, found.message);
  assert.deepEqual([await status(id), made(READ).at(-1)!.url.searchParams.get("shipment")], ["shipped", ref]);
  assert.deepEqual((await labelFile(ctx(), (await labelsOf(db as never, id))[0])).bytes, PDF);
  on[VOID] = () => Response.json({ status: { title: "Bad Request", status: 400 }, items: [{ sstatus: { status: 400, detail: "Shipment is already closed" } }] }, { status: 400 });
  assert.match((await cancelLabel(ctx(), id, l.id, "Staff")).message, /already closed/);
  assert.equal(await status(id), "shipped");
  const odd = await paid();
  on[ORDERS] = () => Response.json({ status: OK, items: [{ shipmentNo: "00340434000000008888", sstatus: OK, label: { b64: toBase64(PDF) }, validationMessages: [{ validationMessage: "The address could not be encoded", validationState: "Warning" }] }] });
  assert.match((await buy(odd)).message, /shipped\. DHL Parcel Germany says: The address could not be encoded/);
  assert.ok((await dropLabel(db as never, odd, (await labelsOf(db as never, odd))[0].id, "Staff")).ok);
});

test("test mode uses DHL's own test account and leaves the order alone", async () => {
  const test = { ...S, dhlPaket: { ...S.dhlPaket, test: true, account: "" } }, id = await paid();
  const c = ctx(test, { DHL_PAKET_USER: "", DHL_PAKET_PASSWORD: "" });
  assert.equal(carrierApi("dhl_paket")!.missing(c), null);
  assert.ok((await buy(id, { c })).ok);
  assert.deepEqual([made(TOKEN)[0].host, new URLSearchParams(made(TOKEN)[0].body).get("username"), sentShipment().billingNumber, await status(id)], ["api-sandbox.dhl.com", "user-valid", "33333333330102", "paid"]);
});

test("what has to be set up first, and never a live price", () => {
  const lack = (s: CarrierSettings, over = {}) => carrierApi("dhl_paket")!.missing({ env: env(over), settings: s });
  assert.match(lack(CARRIER_DEFAULTS)!, /is off/);
  assert.match(lack(S, { DHL_PAKET_SECRET: "" })!, /API key/);
  assert.match(lack(S, { DHL_PAKET_USER: "" })!, /portal/);
  assert.match(lack({ ...S, dhlPaket: { ...S.dhlPaket, account: "123" } })!, /EKP/);
  assert.match(lack({ ...S, dhlPaket: { ...S.dhlPaket, partSmall: "1" } })!, /participation/);
  assert.match(lack({ ...S, sender: { ...S.sender, country: "UA" } })!, /in Germany/);
  assert.equal(lack(S), null);
  assert.ok(readyCarriers(env(), S).some((x) => x.id === "dhl_paket") && !carrierApi("dhl_paket")!.quote);
  // Settings saved before this carrier existed.
  assert.deepEqual(parseCarrierSettings('{"ups":{"enabled":true}}').dhlPaket, CARRIER_DEFAULTS.dhlPaket);
});

test("the invoice: many lines go over pages, brackets are safe, other alphabets are refused", () => {
  const line = { description: "Bar (small) \\ é", quantity: 1, unitCents: 100, weightG: 1, hsCode: "710692", origin: "DE", part: "x" };
  const make = (lines: (typeof line)[]) => commercialInvoice({ number: "N-1", date: "2027-01-02", weightG: 500, from: { lines: ["Shop"], country: "DE" }, to: { lines: ["Zoë", "Łódź 5"], country: "CH" }, customs: { currency: "EUR", lines, reason: "gift", dutiesBy: "buyer", postageCents: 0 } });
  const pdf = new TextDecoder("latin1").decode(make(Array.from({ length: 99 }, () => line)));
  assert.match(pdf, /\/Count 3/);
  assert.ok(pdf.includes("Bar \\(small\\) \\\\ é") && pdf.includes("Lódz 5") && pdf.includes("Zoë") && pdf.includes("99.00 EUR"));
  // Every offset in the table points at its object.
  const at = [...pdf.slice(pdf.lastIndexOf("xref")).matchAll(/^(\d{10}) 00000 n /gm)].map((m) => Number(m[1]));
  at.forEach((n, i) => assert.ok(pdf.startsWith(`${i + 1} 0 obj`, n), String(i)));
  assert.throws(() => make([{ ...line, description: "Срібло" }]), /Latin letters/);
});

test("every country has its three letters, or a clear refusal", async () => {
  const api = carrierApi("dhl_paket")!, none: string[] = [];
  on[ORDERS] = () => new Response("", { status: 400 });
  for (const { code } of COUNTRIES) {
    const e = await api.createLabel!(ctx(), { service: "paket", parcel: { weightG: 500, lengthCm: 20, widthCm: 15, heightCm: 5 }, to: { ...TO, country: code, region: "AA" }, valueCents: 0, description: "", labelId: 1, reference: "EXM-20270101-aaaaaaaa-L1" }).catch((x: Error) => x.message);
    if (/does not deliver/.test(String(e))) none.push(code);
  }
  assert.deepEqual(none.sort(), ["AC", "EH", "GS", "IO", "TA", "TF", "XK"]);
  assert.ok(made(ORDERS).every((c) => /^[A-Z]{3}$/.test(c.body.shipments[0].consignee.country)));
});
