// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

// Worldwide carriers (lib/parcels/ups.ts, dhlexpress.ts, fedex.ts): what is sent, what is kept, test mode, customs, lost answers.
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { after, afterEach, before, beforeEach, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { applyMigrations } from "./sql.ts";
import { b64url } from "../src/core/seal.ts";
import { CURRENCY, getProducts, seedCatalog } from "../src/core/catalog.ts";
import { placeOrder } from "../src/core/placeOrder.ts";
import { listShipments } from "../src/core/shipments.ts";
import { loadZones } from "../src/core/shipping.ts";
import { createOrderId, ensureStockRows, reserveOrder } from "../src/core/stock.ts";
import { initPii, orderSealKeys } from "../src/lib/pii.ts";
import { erasePii, getOrder } from "../src/lib/orders.ts";
import { DEFAULT_SETTINGS } from "../src/lib/settings.ts";
import { carrierApi, readyCarriers } from "../src/lib/parcels/index.ts";
import { setProductCustoms } from "../src/lib/parcels/customs.ts";
import { keptFile, LABEL_FILE_DAYS, pruneLabelFiles, toBase64 } from "../src/lib/parcels/files.ts";
import { buyLabel, cancelLabel, dropLabel, labelFile, labelOf, labelReference, labelsOf, recoverLabel, type NewLabel } from "../src/lib/parcels/labels.ts";
import { withLiveRates, type LiveQuestion } from "../src/lib/parcels/rates.ts";
import { plainText } from "../src/lib/parcels/fedex.ts";
import { fitLines, forgetTokens, shipDay } from "../src/lib/parcels/rest.ts";
import { CARRIER_DEFAULTS, parseCarrierSettings, type CarrierSettings } from "../src/lib/parcels/settings.ts";
import type { CarrierCtx, LabelTo } from "../src/lib/parcels/types.ts";
import type { Env } from "../src/types.ts";

const ITEM = "silver-bar-1oz";
const NAME = "Erika Beispiel", STREET = "Geheimweg 5", PHONE = "+49 30 5550123", EMAIL = "erika@example.com";
const pair = (await webcrypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as { publicKey: webcrypto.CryptoKey; privateKey: webcrypto.CryptoKey };
const jwk = await webcrypto.subtle.exportKey("jwk", pair.privateKey);
const SEAL = { PII_SEAL_PUBLIC_KEY: b64url(new Uint8Array(await webcrypto.subtle.exportKey("raw", pair.publicKey))), PII_INDEX_KEY: "test-index-key-0123456789abcdefghijklmnop" };
const base: CarrierSettings = {
  ...CARRIER_DEFAULTS, parcel: { ...CARRIER_DEFAULTS.parcel, description: "Collectibles" },
  sender: { company: "Example Shop", name: "Sam Sender", phone: "+380441234567", email: "shop@example.com", line1: "Prykladna 1", line2: "", city: "Kyiv", state: "", postalCode: "01001", country: "UA" },
  ups: { enabled: true, test: false, account: "A1B2C3" },
  dhlExpress: { enabled: true, test: false, account: "123456789", format: "label" },
  fedex: { enabled: true, test: false, account: "123456789", handover: "dropoff", format: "label" },
};
const eu = (over: Partial<CarrierSettings> = {}): CarrierSettings => ({ ...base, sender: { ...base.sender, country: "FR", city: "Paris", postalCode: "75001" }, ...over });
const PDF = new TextEncoder().encode("%PDF-1.7 label"), INVOICE = new TextEncoder().encode("%PDF-1.7 invoice"), GIF = new TextEncoder().encode("GIF89a label");
const b64 = (b: Uint8Array) => toBase64(b);

let mf: Miniflare;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;
type Call = { host: string; what: string; body: any; headers: Headers; url: URL };
let calls: Call[] = [];
let sent: any[] = [];
let on: Record<string, (c: Call) => Response | Promise<Response>> = {};
const realFetch = globalThis.fetch;
const fake = (async (input: any, init: any = {}) => {
  const url = new URL(String(input)), headers = new Headers(init.headers);
  const raw = String(init.body ?? "");
  const c: Call = { host: url.host, url, what: `${init.method ?? "GET"} ${url.pathname}`, headers, body: raw.startsWith("{") ? JSON.parse(raw) : raw };
  calls.push(c);
  assert.equal(init.redirect, "manual");
  const k = Object.keys(on).find((p) => c.what === p || (p.endsWith("*") && c.what.startsWith(p.slice(0, -1))));
  return k ? on[k](c) : new Response(`unexpected ${c.what}`, { status: 500 });
}) as typeof fetch;
const env = () => ({ DB: db, UPS_CLIENT_ID: "ups-client", UPS_CLIENT_SECRET: "ups-secret-value", DHL_EXPRESS_USER: "dhl-user", DHL_EXPRESS_PASSWORD: "dhl-password-value", FEDEX_CLIENT_ID: "fedex-client", FEDEX_CLIENT_SECRET: "fedex-secret-value", PUBLIC_URL: "https://shop.example.com", ORDER_LINK_SECRET: "test_order_link_secret_0123456789abcdef", MAIL_FROM: "Shop <shop@example.com>", RESEND_API_KEY: "re_test", ...SEAL }) as unknown as Env;
const ctx = (settings = base): CarrierCtx => ({ env: env(), settings, fetchImpl: fake, timeoutMs: 300, pollMs: 0 });
const made = (what: string) => calls.filter((c) => c.what === what);

before(async () => {
  mf = newMiniflare({ modules: true, script: `export default { async fetch() { return new Response("ok"); } }`, d1Databases: { DB: "carrier-worldwide" }, d1Persist: false });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  await seedCatalog(db);
  await ensureStockRows(db);
  await db.batch([
    db.prepare("UPDATE stock SET qty = 1000"),
    db.prepare("INSERT INTO cms_settings (key, value) VALUES ('shipping_zones_seeded', '1')"),
    db.prepare("INSERT INTO shipping_zones (id, name, countries, position, created_at) VALUES (1, 'Abroad', '[\"DE\",\"US\",\"PL\"]', 0, 1)"),
    db.prepare("INSERT INTO shipping_rates (id, zone_id, name, price_cents, position, live_carrier, live_service, live_markup_cents) VALUES (1, 1, 'UPS', 9900, 0, 'ups', '65', 100), (2, 1, 'DHL Express', 9900, 1, 'dhl_express', 'worldwide', 100), (3, 1, 'FedEx', 9900, 2, 'fedex', 'FEDEX_INTERNATIONAL_PRIORITY', 100)"),
  ]);
  await initPii({ ...SEAL, PII_SEAL_PRIVATE_KEY: JSON.stringify({ kty: "OKP", crv: "X25519", x: jwk.x, d: jwk.d }) } as Env);
});
let n = 0;
beforeEach(async () => {
  calls = []; sent = []; on = {}; forgetTokens();
  upsAnswers(); dhlAnswers(); fedexAnswers();
  await db.prepare("DELETE FROM carrier_quotes").run();
  await setProductCustoms(db as never, ITEM, "7106.92", "UA");
  globalThis.fetch = (async (input: any, init?: any) => { if (String(input).startsWith("https://api.resend.com/")) { sent.push(JSON.parse(String(init.body))); return new Response("{}"); } return realFetch(input, init); }) as typeof fetch;
});
afterEach(() => { globalThis.fetch = realFetch; });
after(async () => { await mf.dispose(); });

async function paid(quantity = 1, country = "Germany") {
  n++;
  const id = createOrderId();
  await reserveOrder(db as never, { id, lines: [{ slug: ITEM, quantity }], buyerName: NAME, buyerEmail: EMAIL, buyerCountry: country, buyerAddress: STREET, buyerCity: "Berlin", buyerPostalCode: "10115", buyerPhone: PHONE, buyerNote: null, ackPayInvoiced: true, ackReadPayPage: true, status: "reserved", seal: orderSealKeys() } as never);
  await db.prepare("UPDATE orders SET status = 'paid' WHERE id = ?1").bind(id).run();
  return id;
}
const to: LabelTo = { name: NAME, phone: PHONE, email: EMAIL, street: STREET, line2: "", building: "", flat: "", city: "Berlin", region: "", postalCode: "10115", point: "" };
const SERVICE: Record<string, string> = { ups: "65", dhl_express: "worldwide", fedex: "FEDEX_INTERNATIONAL_PRIORITY" };
const buy = async (id: string, carrier: string, over: Partial<NewLabel> = {}, c = ctx()) => buyLabel(c, DEFAULT_SETTINGS, {
  order: (await getOrder(db as never, id))!, formKey: crypto.randomUUID(), carrier, want: null, notify: true, by: "Staff",
  request: { service: SERVICE[carrier], parcel: { weightG: 700, lengthCm: 20, widthCm: 15, heightCm: 8 }, to, valueCents: 0, description: "Collectibles" }, ...over,
}, null);
const status = async (id: string) => (await db.prepare("SELECT status FROM orders WHERE id = ?1").bind(id).first<{ status: string }>())!.status;
const everything = async () => JSON.stringify(await Promise.all(["shipping_labels", "shipping_label_files", "cms_order_events", "order_shipments", "carrier_quotes", "cms_settings", "integration_secrets"].map(async (t) => (await db.prepare(`SELECT * FROM ${t}`).all()).results)));

const ask = async (rate: number, settings = base, over: Partial<LiveQuestion> = {}) => {
  const products = [...(await getProducts(db as never, [ITEM])).values()];
  const zones = await withLiveRates({ db: db as never, env: env(), zones: (await loadZones(db as never)).map((z) => ({ ...z, rates: z.rates.filter((r) => r.id === rate) })), settings: JSON.stringify(settings), country: "Germany", city: "Berlin", postalCode: "10115", products, lines: [{ slug: ITEM, quantity: 1 }], fetchImpl: fake, timeoutMs: 200, ...over });
  return zones.flatMap((z) => z.rates)[0].priceCents;
};
const FALLBACK = 9900;

// ── UPS ────────────────────────────────────────────────────────────────────
const UPS_REF = "1Z12345E0312345678";
const UPS = { token: "POST /security/v1/oauth/token", rate: "POST /api/rating/v2409/Rate", ship: "POST /api/shipments/v2409/ship", recover: "POST /api/labels/v1/recovery", cancel: `DELETE /api/shipments/v2409/void/cancel/${UPS_REF}` };
let upsNo = 0;
const upsRef = () => `1Z12345E03${String(++upsNo).padStart(8, "0")}`;
function upsAnswers() {
  on[UPS.token] = () => Response.json({ access_token: "ups-access-token-1", expires_in: "14399", token_type: "Bearer" });
  on[UPS.rate] = () => Response.json({ RateResponse: { RatedShipment: [{ Service: { Code: "65" }, TotalCharges: { CurrencyCode: CURRENCY, MonetaryValue: "80.00" }, NegotiatedRateCharges: { TotalCharge: { CurrencyCode: CURRENCY, MonetaryValue: "42.10" } } }] } });
  on[UPS.ship] = () => { const ref = upsRef(); return Response.json({ ShipmentResponse: { ShipmentResults: { ShipmentIdentificationNumber: ref, ShipmentCharges: { TotalCharges: { CurrencyCode: "USD", MonetaryValue: "50.00" } }, PackageResults: [{ TrackingNumber: ref, ShippingLabel: { ImageFormat: { Code: "GIF" }, GraphicImage: b64(GIF) } }], Form: { Image: { ImageFormat: { Code: "PDF" }, GraphicImage: b64(INVOICE) } } } } }); };
  on[UPS.recover] = (c) => Response.json({ LabelRecoveryResponse: { ShipmentIdentificationNumber: c.body.LabelRecoveryRequest.TrackingNumber ?? UPS_REF, LabelResults: [{ TrackingNumber: c.body.LabelRecoveryRequest.TrackingNumber ?? UPS_REF, LabelImage: { LabelImageFormat: { Code: "PDF" }, GraphicImage: b64(PDF) } }] } });
  on["DELETE /api/shipments/v2409/void/cancel/*"] = () => Response.json({ VoidShipmentResponse: { SummaryResult: { Status: { Code: "1", Description: "Voided" } } } });
}

test("UPS price: the negotiated one, asked with the place only; another currency or no postal code gives the shop's own price", async () => {
  assert.equal(await ask(1), 4310);
  const r = made(UPS.rate)[0];
  assert.equal(r.host, "onlinetools.ups.com");
  assert.deepEqual(r.body.RateRequest.Shipment.ShipTo, { Address: { AddressLine: [""], City: "Berlin", PostalCode: "10115", CountryCode: "DE" } });
  assert.deepEqual([r.body.RateRequest.Shipment.Service.Code, r.body.RateRequest.Shipment.ShipFrom.Address.CountryCode], ["65", "UA"]);
  assert.equal(await ask(1), 4310);
  assert.equal(made(UPS.rate).length, 1, "kept for some minutes");
  await ask(1, base, { postalCode: "80331" });
  assert.equal(made(UPS.rate).length, 2, "another place asks again");
  assert.equal(await ask(1, base, { postalCode: "" }), FALLBACK);
  on[UPS.rate] = () => Response.json({ RateResponse: { RatedShipment: { TotalCharges: { CurrencyCode: "XTS", MonetaryValue: "42.10" } } } });
  assert.equal(await ask(1, base, { postalCode: "50667" }), FALLBACK, "no conversion");
  for (const bad of [() => new Promise<Response>(() => {}), () => new Response("<html>"), () => Response.json({ response: { errors: [{ code: "111285", message: "Postal code invalid" }] } }, { status: 400 })]) {
    await db.prepare("DELETE FROM carrier_quotes").run();
    on[UPS.rate] = bad;
    assert.equal(await ask(1), FALLBACK);
  }
});

test("a carrier in test mode is never asked for a price, and one that is off or incomplete isn't either", async () => {
  assert.equal(await ask(1, { ...base, ups: { ...base.ups, test: true } }), FALLBACK);
  assert.equal(await ask(1, { ...base, ups: { ...base.ups, enabled: false } }), FALLBACK);
  assert.equal(await ask(1, { ...base, sender: { ...base.sender, city: "" } }), FALLBACK);
  assert.equal(await ask(1, { ...base, sender: { ...base.sender, country: "US" } }), FALLBACK, "a US sender needs its state");
  assert.equal(calls.length, 0);
  assert.deepEqual(readyCarriers(env(), parseCarrierSettings("")).map((x) => x.id), []);
});

test("an access token is reused, asked for again when refused, and never written down", async () => {
  await ask(1);
  await ask(1, base, { postalCode: "80331" });
  assert.equal(made(UPS.token).length, 1);
  assert.equal(made(UPS.token)[0].headers.get("authorization"), `Basic ${btoa("ups-client:ups-secret-value")}`);
  on[UPS.token] = () => Response.json({ access_token: "ups-access-token-2", expires_in: "14399" });
  const price = on[UPS.rate];
  on[UPS.rate] = (c) => (c.headers.get("authorization") === "Bearer ups-access-token-2" ? price(c) : Response.json({ response: { errors: [{ message: "Invalid Access Token" }] } }, { status: 401 }));
  assert.equal(await ask(1, base, { postalCode: "50667" }), 4310);
  assert.equal(made(UPS.token).length, 2);
  const all = await everything();
  for (const secret of ["ups-access-token", "ups-secret-value"]) assert.ok(!all.includes(secret), secret);
});

test("UPS label abroad: customs from the product, the order shipped, the PDF from UPS, the invoice kept sealed", async () => {
  const id = await paid(2);
  const r = await buy(id, "ups", { customs: { reason: "sale", dutiesBy: "shop", lines: { [ITEM]: { description: "Silver bar", unitCents: 4200 } } } });
  assert.ok(r.ok, r.message);
  const [l] = await labelsOf(db as never, id);
  assert.deepEqual([l.status, l.cost_cents, l.currency, l.test, await status(id)], ["created", 5000, "USD", 0, "shipped"]);
  assert.equal(sent.length, 1);
  const s = made(UPS.ship)[0].body.ShipmentRequest.Shipment;
  const f = s.ShipmentServiceOptions.InternationalForms;
  assert.deepEqual([s.ShipTo.Name, s.ShipTo.Address.CountryCode, s.ReferenceNumber[0].Value, f.TermsOfShipment, f.ReasonForExport, f.CurrencyCode], [NAME, "DE", labelReference(id, l.id), "DDP", "SALE", CURRENCY]);
  assert.deepEqual(f.Product, [{ Description: ["Silver bar"], Unit: { Number: "2", UnitOfMeasurement: { Code: "PCS" }, Value: "42.00" }, CommodityCode: "710692", PartNumber: f.Product[0].PartNumber, OriginCountryCode: "UA" }]);
  assert.deepEqual(s.PaymentInformation.ShipmentCharge.map((x: any) => x.Type), ["01", "02"]);
  assert.deepEqual(await labelFile(ctx(), l), { kind: "label", mime: "application/pdf", bytes: PDF });
  assert.deepEqual(await labelFile(ctx(), l, "invoice"), { kind: "invoice", mime: "application/pdf", bytes: INVOICE });
  on[UPS.recover] = () => Response.json({ response: { errors: [{ message: "No label" }] } }, { status: 400 });
  assert.deepEqual(await labelFile(ctx(), l), { kind: "label", mime: "image/gif", bytes: GIF }, "the GIF UPS gave, as a GIF");
  const all = await everything();
  for (const secret of [NAME, STREET, PHONE, EMAIL, b64(GIF), b64(INVOICE)]) assert.ok(!all.includes(secret), secret);
});

test("customs data that is missing stops the label before the carrier is asked; inside the EU none is needed", async () => {
  await setProductCustoms(db as never, ITEM, "", "UA");
  for (const carrier of Object.keys(SERVICE)) {
    const id = await paid();
    const r = await buy(id, carrier);
    assert.ok(!r.ok && /HS code/.test(r.message) && /Customs card/.test(r.message), r.message);
    assert.equal(calls.length, 0);
    assert.deepEqual([await status(id), (await labelsOf(db as never, id)).length], ["paid", 0]);
    const inside = await buy(id, carrier, {}, ctx(eu()));
    assert.ok(inside.ok, inside.message);
    calls = [];
  }
});

test("the parcel goes to the order's country, whatever the form says", async () => {
  const id = await paid();
  const b = { service: "65", parcel: { weightG: 700, lengthCm: 20, widthCm: 15, heightCm: 8 }, valueCents: 0, description: "" };
  assert.ok((await buy(id, "ups", { request: { ...b, to: { ...to, country: "US" } } })).ok);
  assert.equal(made(UPS.ship)[0].body.ShipmentRequest.Shipment.ShipTo.Address.CountryCode, "DE");
});

test("test mode: the sandbox is used, the order stays paid, nobody is emailed, and the label is still the sandbox's later", async () => {
  const test = { ...base, ups: { ...base.ups, test: true }, dhlExpress: { ...base.dhlExpress, test: true }, fedex: { ...base.fedex, test: true } };
  const hosts: Record<string, string> = { ups: "wwwcie.ups.com", dhl_express: "express.api.dhl.com", fedex: "apis-sandbox.fedex.com" };
  for (const carrier of Object.keys(SERVICE)) {
    calls = [];
    const id = await paid();
    const r = await buy(id, carrier, {}, ctx(test));
    assert.ok(r.ok && /Test label/.test(r.message), `${carrier}: ${r.message}`);
    const [l] = await labelsOf(db as never, id);
    assert.deepEqual([l.status, l.test, l.shipment_id, l.notify, await status(id), (await listShipments(db as never, id)).length], ["created", 1, null, 0, "paid", 0]);
    const o = (await getOrder(db as never, id))!;
    assert.deepEqual([o.tracking_number || "", o.shipped_at], ["", null]);
    assert.ok(calls.every((c) => c.host === hosts[carrier] && (carrier !== "dhl_express" || c.url.pathname.startsWith("/mydhlapi/test/"))), carrier);
    assert.ok((await buy(id, carrier)).ok, "a real label can follow");
    assert.equal(await status(id), "shipped");
    calls = [];
    // Switched back to live meanwhile: the test label is still cancelled in the test environment.
    const c = carrierApi(carrier)!.cancelLabel ? await cancelLabel(ctx(), id, l.id, "Staff") : await dropLabel(db as never, id, l.id, "Staff");
    assert.ok(c.ok, c.message);
    assert.ok(calls.every((x) => x.host === hosts[carrier]));
    assert.equal(await status(id), "shipped", "the real one stays");
  }
  assert.equal(sent.length, Object.keys(SERVICE).length);
});

test("UPS: voided once, or refused", async () => {
  const id = await paid();
  await buy(id, "ups");
  const [l] = await labelsOf(db as never, id);
  on["DELETE /api/shipments/v2409/void/cancel/*"] = () => Response.json({ response: { errors: [{ message: "Time for voiding has expired" }] } }, { status: 400 });
  const no = await cancelLabel(ctx(), id, l.id, "Staff");
  assert.ok(!no.ok && /expired/.test(no.message));
  assert.equal(await status(id), "shipped");
  upsAnswers();
  assert.ok((await cancelLabel(ctx(), id, l.id, "Staff")).ok);
  assert.ok(calls.at(-1)!.what.endsWith(l.carrier_ref));
  assert.equal(await status(id), "paid");
  assert.equal(await keptFile(db as never, l.id, "label"), null, "its files go with it");
});

test("UPS: a lost answer is found again by the reference, once; a failed sign-in never leaves a label unknown", async () => {
  const id = await paid();
  on[UPS.ship] = () => new Promise<Response>(() => {});
  assert.match((await buy(id, "ups")).message, /may exist/);
  assert.equal((await buy(id, "ups")).ok, false, "no second label meanwhile");
  const [l] = await labelsOf(db as never, id);
  assert.equal(l.status, "unknown");
  assert.ok((await recoverLabel(ctx(), DEFAULT_SETTINGS, id, l.id, "", null)).ok);
  assert.deepEqual(made(UPS.recover)[0].body.LabelRecoveryRequest.ReferenceValues, { ReferenceNumber: { Value: labelReference(id, l.id) }, ShipperNumber: "A1B2C3" });
  assert.deepEqual([await status(id), (await labelOf(db as never, id, l.id))!.tracking_number], ["shipped", UPS_REF]);

  forgetTokens();
  const other = await paid();
  for (const bad of [() => new Response("", { status: 503 }), () => new Response("", { status: 401 }), () => new Promise<Response>(() => {})]) {
    on[UPS.token] = bad;
    assert.equal((await buy(other, "ups")).ok, false);
    assert.equal((await labelsOf(db as never, other))[0].status, "failed");
  }
});

// ── DHL Express ────────────────────────────────────────────────────────────
let dhlNo = 0;
function dhlAnswers() {
  const rates = () => Response.json({ products: [
    { productCode: "D", totalPrice: [{ currencyType: "BILLC", priceCurrency: CURRENCY, price: 1 }] },
    { productCode: "P", totalPrice: [{ currencyType: "BASEC", priceCurrency: CURRENCY, price: 70.5 }, { currencyType: "BILLC", priceCurrency: "XTS", price: 2000 }, { currencyType: "PULCL", priceCurrency: CURRENCY, price: 61.2 }] },
    { productCode: "U", totalPrice: [{ currencyType: "BILLC", priceCurrency: CURRENCY, price: 20 }] },
  ] });
  const ship = (c: Call) => Response.json({ shipmentTrackingNumber: String(1234567000 + ++dhlNo), documents: [{ typeCode: "label", imageFormat: "PDF", content: b64(PDF) }, ...(c.body.content.isCustomsDeclarable ? [{ typeCode: "invoice", imageFormat: "PDF", content: b64(INVOICE) }] : [])] }, { status: 201 });
  for (const at of ["/mydhlapi", "/mydhlapi/test"]) { on[`GET ${at}/rates`] = rates; on[`POST ${at}/shipments`] = ship; }
}

test("DHL Express price: the product for the route, in the shop's currency when DHL gives one", async () => {
  assert.equal(await ask(2), 6220);
  const q = Object.fromEntries(calls[0].url.searchParams);
  assert.deepEqual([q.originCountryCode, q.destinationCountryCode, q.destinationPostalCode, q.destinationCityName, q.isCustomsDeclarable, q.unitOfMeasurement, q.accountNumber], ["UA", "DE", "10115", "Berlin", "true", "metric", "123456789"]);
  assert.equal(calls[0].headers.get("authorization"), `Basic ${btoa("dhl-user:dhl-password-value")}`);
  assert.equal(await ask(2, eu()), 2100, "inside the EU: no customs, another product");
  assert.equal(calls.at(-1)!.url.searchParams.get("isCustomsDeclarable"), "false");
  on["GET /mydhlapi/rates"] = () => Response.json({ products: [{ productCode: "P", totalPrice: [{ currencyType: "BILLC", priceCurrency: "XTS", price: 50 }] }] });
  assert.equal(await ask(2, base, { postalCode: "80331" }), FALLBACK);
});

test("DHL Express label: export declaration, one-time files kept sealed, no cancelling", async () => {
  const id = await paid(2);
  const r = await buy(id, "dhl_express", { customs: { reason: "gift", dutiesBy: "buyer", lines: { [ITEM]: { description: "Silver bar", unitCents: 4200 } } } });
  assert.ok(r.ok, r.message);
  const [l] = await labelsOf(db as never, id);
  const b = made("POST /mydhlapi/shipments")[0].body;
  assert.deepEqual([b.productCode, b.pickup.isRequested, b.customerReferences[0].value, b.content.incoterm, b.content.declaredValue, b.content.declaredValueCurrency, b.valueAddedServices], ["P", false, labelReference(id, l.id), "DAP", 84, CURRENCY, undefined]);
  const d = b.content.exportDeclaration;
  assert.deepEqual([d.shipmentType, d.exportReasonType, d.lineItems[0].commodityCodes, d.lineItems[0].manufacturerCountry, d.lineItems[0].quantity.value, d.lineItems[0].price], ["personal", "gift", [{ typeCode: "outbound", value: "710692" }], "UA", 2, 42]);
  assert.match(b.plannedShippingDateAndTime, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d GMT\+00:00$/);
  const before = calls.length;
  assert.deepEqual([(await labelFile(ctx(), l)).bytes, (await labelFile(ctx(), l, "invoice")).bytes], [PDF, INVOICE]);
  assert.equal(calls.length, before, "from the sealed copy");
  assert.ok(!(await everything()).includes(b64(PDF)));
  const no = await cancelLabel(ctx(), id, l.id, "Staff");
  assert.ok(!no.ok && /customer service/.test(no.message));
  assert.ok((await dropLabel(db as never, id, l.id, "Staff")).ok);
  assert.equal(await status(id), "paid");
});

test("a carrier that gives its file once: found again after a lost answer, the label is not put on the order", async () => {
  const id = await paid();
  on["POST /mydhlapi/shipments"] = () => new Response("", { status: 502 });
  await buy(id, "dhl_express");
  const [l] = await labelsOf(db as never, id);
  on["GET /mydhlapi/tracking"] = () => Response.json({ status: 404, title: "Not Found", detail: "No data found" }, { status: 404 });
  assert.match((await recoverLabel(ctx(), DEFAULT_SETTINGS, id, l.id, "", null)).message, /may not show a new shipment/);
  assert.equal((await labelOf(db as never, id, l.id))!.status, "unknown");
  on["GET /mydhlapi/tracking"] = () => Response.json({ shipments: [{ shipmentTrackingNumber: "9876543210" }] });
  for (let i = 0; i < 2; i++) {
    const r = await recoverLabel(ctx(), DEFAULT_SETTINGS, id, l.id, "", null);
    assert.ok(!r.ok && /only once/.test(r.message), r.message);
  }
  assert.equal(calls.at(-1)!.url.searchParams.get("shipmentReference"), labelReference(id, l.id));
  assert.deepEqual([await status(id), sent.length], ["paid", 0]);
  assert.ok((await dropLabel(db as never, id, l.id, "Staff")).ok);
  on = {}; dhlAnswers();
  assert.ok((await buy(id, "dhl_express")).ok);
});

// ── FedEx ──────────────────────────────────────────────────────────────────
let fedexNo = 0;
const FX = { token: "POST /oauth/token", rate: "POST /rate/v1/rates/quotes", ship: "POST /ship/v1/shipments", cancel: "PUT /ship/v1/shipments/cancel" };
function fedexAnswers() {
  on[FX.token] = () => Response.json({ access_token: "fedex-access-token-1", token_type: "bearer", expires_in: 3599 });
  on[FX.rate] = () => Response.json({ output: { rateReplyDetails: [{ serviceType: "FEDEX_INTERNATIONAL_PRIORITY", ratedShipmentDetails: [
    { rateType: "LIST", totalNetCharge: 10, currency: CURRENCY }, { rateType: "ACCOUNT", totalNetCharge: 999, currency: "XTS" }, { rateType: "PREFERRED_CURRENCY", totalNetCharge: { amount: 55.5, currency: CURRENCY } },
  ] }] } });
  on[FX.ship] = (c) => { const t = String(794900000000 + ++fedexNo); return Response.json({ output: { transactionShipments: [{ masterTrackingNumber: t, pieceResponses: [{ trackingNumber: t, netChargeAmount: 21.45, packageDocuments: [{ contentType: "LABEL", docType: "PDF", encodedLabel: b64(PDF) }] }], shipmentDocuments: c.body.requestedShipment.customsClearanceDetail ? [{ contentType: "COMMERCIAL_INVOICE", docType: "PDF", encodedLabel: b64(INVOICE) }] : [] }] } }); };
  on[FX.cancel] = () => Response.json({ output: { cancelledShipment: true } });
}

test("FedEx price: the account's own rate in the shop's currency, never the list price", async () => {
  assert.equal(await ask(3), 5650);
  const b = made(FX.rate)[0].body;
  assert.deepEqual([b.accountNumber.value, b.requestedShipment.preferredCurrency, b.requestedShipment.serviceType], ["123456789", CURRENCY, "FEDEX_INTERNATIONAL_PRIORITY"]);
  assert.deepEqual(b.requestedShipment.recipient.address, { city: "Berlin", postalCode: "10115", countryCode: "DE", residential: true });
  assert.equal(new URLSearchParams(made(FX.token)[0].body).get("client_secret"), "fedex-secret-value");
  on[FX.rate] = () => Response.json({ output: { rateReplyDetails: [{ serviceType: "FEDEX_INTERNATIONAL_PRIORITY", ratedShipmentDetails: [{ rateType: "LIST", totalNetCharge: 10, currency: CURRENCY }] }] } });
  assert.equal(await ask(3, base, { postalCode: "80331" }), FALLBACK);
  // FedEx writes some currencies its own way.
  on[FX.rate] = () => Response.json({ output: { rateReplyDetails: [{ serviceType: "FEDEX_INTERNATIONAL_PRIORITY", ratedShipmentDetails: [{ rateType: "ACCOUNT", totalNetCharge: 10, currency: "UKL" }] }] } });
  assert.equal(await ask(3, base, { postalCode: "50667", currency: "GBP" }), 1100);
  assert.deepEqual([made(FX.rate).at(-1)!.body.requestedShipment.preferredCurrency, made(FX.rate).at(-1)!.body.requestedShipment.customsClearanceDetail.commodities[0].customsValue.currency], ["GBP", "UKL"]);
});

test("FedEx label: plain letters, customs lines, duties billed to the shop, cancelled with the sender's country", async () => {
  assert.deepEqual([plainText("Łódź, Straße Ærø"), plainText("Київ")], ["Lodz, Strasse AEro", null]);
  const id = await paid(2);
  const request = { service: "FEDEX_INTERNATIONAL_PRIORITY", parcel: { weightG: 700, lengthCm: 20, widthCm: 15, heightCm: 8 }, valueCents: 0, description: "" };
  const cyr = await buy(id, "fedex", { request: { ...request, to: { ...to, city: "Берлін" } } });
  assert.ok(!cyr.ok && /Latin letters/.test(cyr.message));
  assert.equal(calls.length, 0);
  const r = await buy(id, "fedex", { request: { ...request, to: { ...to, name: "Jörg Müller" } }, customs: { reason: "sale", dutiesBy: "buyer", lines: { [ITEM]: { description: "Silver bar", unitCents: 4200 } } } });
  assert.ok(r.ok, r.message);
  const s = made(FX.ship)[0].body.requestedShipment;
  assert.equal(s.recipients[0].contact.personName, "Jorg Muller");
  assert.deepEqual([s.customsClearanceDetail.dutiesPayment.paymentType, s.customsClearanceDetail.commercialInvoice.termsOfSale, s.customsClearanceDetail.commodities[0].harmonizedCode, s.customsClearanceDetail.commodities[0].customsValue.amount, s.customsClearanceDetail.totalCustomsValue.amount], ["SENDER", "DDP", "710692", 84, 84]);
  const l = (await labelsOf(db as never, id))[0];
  assert.equal(s.requestedPackageLineItems[0].customerReferences[0].value, labelReference(id, l.id));
  assert.deepEqual([(await labelFile(ctx(), l)).bytes, (await labelFile(ctx(), l, "invoice")).bytes], [PDF, INVOICE]);
  on[FX.cancel] = () => Response.json({ output: { cancelledShipment: false } });
  assert.equal((await cancelLabel(ctx(), id, l.id, "Staff")).ok, false);
  assert.equal(await status(id), "shipped");
  fedexAnswers();
  assert.ok((await cancelLabel(ctx(), id, l.id, "Staff")).ok);
  assert.deepEqual(made(FX.cancel).at(-1)!.body, { accountNumber: { value: "123456789" }, senderCountryCode: "UA", deletionControl: "DELETE_ALL_PACKAGES", trackingNumber: l.tracking_number });
  assert.equal(await status(id), "paid");
});

test("FedEx: an answer without its label file doesn't ship the order", async () => {
  const id = await paid();
  on[FX.ship] = () => Response.json({ output: { transactionShipments: [{ masterTrackingNumber: "794911111111", pieceResponses: [{}] }] } });
  const r = await buy(id, "fedex");
  assert.ok(!r.ok && /its file is lost/.test(r.message), r.message);
  assert.equal(await status(id), "paid");
  const [l] = await labelsOf(db as never, id);
  assert.ok((await cancelLabel(ctx(), id, l.id, "Staff")).ok);
  assert.ok(!(await everything()).includes("fedex-access-token"));
});

test("checkout: preview and order ask the same question, postal code included", async () => {
  const shown = await ask(1);
  await db.prepare("INSERT OR REPLACE INTO cms_settings (key, value) VALUES ('carrier_settings', ?1)").bind(JSON.stringify(base)).run();
  const before = made(UPS.rate).length;
  const res = await placeOrder({
    request: new Request("http://shop.test/api/orders", { method: "POST", headers: { Origin: "http://shop.test", "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.9" }, body: JSON.stringify({
      lines: [{ slug: ITEM, qty: 1 }], acks: { payInvoicedAmount: true, readPayPage: true }, turnstileToken: "", website: "", shippingRate: 1, shippingCents: shown,
      buyer: { name: NAME, email: EMAIL, country: "Germany", address: STREET, city: "Berlin", postalCode: "10115", phone: PHONE },
    }) }),
    env: env() as never, skipTurnstile: true, ipLimitPerHour: 1000, autoInvoice: false, fetchImpl: fake,
  });
  const r = { status: res.status, body: (await res.json()) as any };
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(made(UPS.rate).length, before, "answered from the kept price");
  assert.equal((await db.prepare("SELECT shipping_quote_cents AS c FROM orders WHERE id = ?1").bind(r.body.orderId).first<{ c: number }>())!.c, shown);
});

// ── Shared pieces ──────────────────────────────────────────────────────────
test("addresses are cut between words or refused, never shortened in silence", async () => {
  assert.deepEqual(fitLines(["Alpha Beta Gamma"], 10, 2), ["Alpha Beta", "Gamma"]);
  assert.equal(fitLines(["Alpha Beta Gamma"], 10, 1), null);
  assert.equal(fitLines(["Donaudampfschifffahrt"], 10, 3), null);
  const id = await paid();
  const long = await buy(id, "ups", { request: { service: "65", parcel: { weightG: 700, lengthCm: 20, widthCm: 15, heightCm: 8 }, valueCents: 0, description: "", to: { ...to, street: "x".repeat(60) } } });
  assert.ok(!long.ok && /Shorten the address/.test(long.message));
  assert.equal(made(UPS.ship).length, 0);
  assert.equal(shipDay(new Date("2026-12-26T10:00:00Z")), "2026-12-28");
  assert.equal(shipDay(new Date("2026-12-28T10:00:00Z")), "2026-12-28");
});

test("kept files: large ones in parts, gone after an erase and after their time", async () => {
  const id = await paid();
  const big = new Uint8Array(1_700_000).fill(65); big.set(new TextEncoder().encode("%PDF-"));
  const ship = on[UPS.ship];
  on[UPS.ship] = async (c) => { const j: any = await (await ship(c)).json(); j.ShipmentResponse.ShipmentResults.Form.Image.GraphicImage = b64(big); return Response.json(j); };
  await buy(id, "ups");
  const [l] = await labelsOf(db as never, id);
  const back = (await keptFile(db as never, l.id, "invoice"))!;
  assert.ok(back.bytes.length === big.length && back.bytes.every((b, i) => b === big[i]));
  await pruneLabelFiles(db as never, Date.now() + (LABEL_FILE_DAYS - 1) * 86_400_000);
  assert.ok(await keptFile(db as never, l.id, "invoice"));
  await erasePii(db as never, id, "Staff");
  assert.equal(await keptFile(db as never, l.id, "invoice"), null);
  const second = await paid();
  await buy(second, "ups");
  const [m] = await labelsOf(db as never, second);
  await pruneLabelFiles(db as never, Date.now() + (LABEL_FILE_DAYS + 1) * 86_400_000);
  assert.equal(await keptFile(db as never, m.id, "invoice"), null);
  await assert.rejects(labelFile(ctx(), m, "invoice"), /30 days/);
});
