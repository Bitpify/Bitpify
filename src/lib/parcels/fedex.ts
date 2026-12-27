// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * FedEx: prices, labels and cancelling, from the shop's address to any country (FedEx REST APIs: Authorization, Rates
 * and Transit Times, Ship, Basic Integrated Visibility).
 *
 * - The label and the invoice come only in the answer that makes the shipment, so the shop keeps them sealed (files.ts).
 * - FedEx takes only plain ASCII text. Accents are taken off; other scripts are refused, never guessed.
 * - FedEx writes some currencies its own way (UKL for GBP); the names are changed on the way out and in.
 * - Duties can be billed to a recipient only with their FedEx account number, which the shop doesn't have.
 */
import { isPdf, priceCents } from './http';
import { fromBase64 } from './files';
import { needsCustoms } from './customs';
import { askJson, form, kilos, money, recipient, senderMissing, shipDay, withToken, type Why } from './rest';
import { CarrierRefused, CarrierUnsure, type CarrierApi, type CarrierCtx, type LabelDoc, type ParcelSize, type Price } from './types';

const NAME = 'FedEx';
export const FEDEX_LIVE = 'https://apis.fedex.com';
export const FEDEX_TEST = 'https://apis-sandbox.fedex.com';
const ID = /^\d{10,34}$/;
const why: Why = (j) => (Array.isArray(j?.errors) ? j.errors.slice(0, 3).map((e: any) => e?.message || e?.code) : []);

/** One FedEx request, signed with a token for the shop's keys. Shared with tracking (lib/carriers.ts). */
export function fedexCall(ctx: Pick<CarrierCtx, 'env' | 'fetchImpl' | 'test' | 'timeoutMs'>, method: string, path: string, body: unknown, ms = 20_000): Promise<any> {
  const host = ctx.test ? FEDEX_TEST : FEDEX_LIVE, id = ctx.env.FEDEX_CLIENT_ID || '', limit = ctx.timeoutMs ?? ms;
  const signIn = {
    name: NAME, id, fetchImpl: ctx.fetchImpl, ms: Math.min(limit, 10_000), url: `${host}/oauth/token`,
    init: { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: form({ grant_type: 'client_credentials', client_id: id, client_secret: ctx.env.FEDEX_CLIENT_SECRET || '' }) },
  };
  return withToken(signIn, (token) => askJson({
    name: NAME, fetchImpl: ctx.fetchImpl, url: `${host}${path}`, ms: limit, why,
    init: { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json', 'x-locale': 'en_US', 'x-customer-transaction-id': crypto.randomUUID() }, body: JSON.stringify(body) },
  }));
}

/** ISO code → FedEx's own, from "Currency Codes" in its API reference guide. The rest are the same. */
const OWN: Record<string, string> = { ARS: 'ARN', KYD: 'CID', CLP: 'CHP', DOP: 'RDD', XCD: 'ECD', GBP: 'UKL', JMD: 'JAD', JPY: 'JYE', KWD: 'KUD', MXN: 'NMP', TWD: 'NTD', SGD: 'SID', KRW: 'WON', CHF: 'SFR', AED: 'DHS' };
const ISO = Object.fromEntries(Object.entries(OWN).map(([iso, own]) => [own, iso]));
const toFedex = (iso: string) => OWN[iso] ?? iso;

const PLAIN: Record<string, string> = { ß: 'ss', ø: 'o', Ø: 'O', ł: 'l', Ł: 'L', đ: 'd', Đ: 'D', æ: 'ae', Æ: 'AE', œ: 'oe', Œ: 'OE', þ: 'th', Þ: 'Th', ð: 'd', Ð: 'D', ı: 'i', '’': "'", '‘': "'", '“': '"', '”': '"', '–': '-', '—': '-', '№': 'No.' };
/** Text as FedEx takes it, or null when it holds letters that have no plain form (Cyrillic, Greek, Chinese…). */
export function plainText(v: string): string | null {
  const t = [...v].map((ch) => PLAIN[ch] ?? ch).join('').normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
  return /^[\x20-\x7e]*$/.test(t) ? t : null;
}
function plain(v: string, what: string): string {
  const t = plainText(v);
  if (t === null) throw new CarrierRefused(`${NAME} takes only Latin letters. Write ${what} in Latin letters.`);
  return t;
}

/** Digits only; a US or Canadian number without its leading 1. */
function phone(v: string, country: string, whose: string): string {
  const d = v.replace(/\D/g, '');
  const n = country === 'US' || country === 'CA' ? d.replace(/^1(?=\d{10}$)/, '') : d;
  if (n.length < 10 || n.length > 15) throw new CarrierRefused(`${NAME} needs ${whose} phone number with 10 to 15 digits, with the country code.`);
  return n;
}
const pack = (p: ParcelSize) => ({ weight: { units: 'KG', value: kilos(p.weightG) }, dimensions: { length: p.lengthCm, width: p.widthCm, height: p.heightCm, units: 'CM' } });
const pickupType = (ctx: CarrierCtx) => (ctx.settings.fedex.handover === 'pickup' ? 'USE_SCHEDULED_PICKUP' : 'DROPOFF_AT_FEDEX_LOCATION');

/** Amounts come as a number with the currency beside it, or as {amount, currency}. */
function charge(d: any): Price | null {
  const t = d?.totalNetCharge, amount = typeof t === 'object' && t ? t.amount : t;
  const code = String((typeof t === 'object' && t ? t.currency : null) ?? d?.currency ?? d?.shipmentRateDetail?.currency ?? '');
  const cents = priceCents(amount);
  return cents !== null && /^[A-Z]{3}$/.test(code) ? { cents, currency: ISO[code] ?? code } : null;
}

export const fedex: CarrierApi = {
  id: 'fedex', name: NAME, country: '', currency: '', priceNeedsCity: true, fileOnce: true, dutiesByShopOnly: true,
  services: [
    { id: 'INTERNATIONAL_ECONOMY', label: 'International Economy', to: 'address', rateKind: 'ship' },
    { id: 'FEDEX_INTERNATIONAL_CONNECT_PLUS', label: 'International Connect Plus', to: 'address', rateKind: 'ship' },
    { id: 'FEDEX_INTERNATIONAL_PRIORITY', label: 'International Priority', to: 'address', rateKind: 'ship' },
    { id: 'FEDEX_INTERNATIONAL_PRIORITY_EXPRESS', label: 'International Priority Express', to: 'address', rateKind: 'ship' },
    { id: 'INTERNATIONAL_FIRST', label: 'International First', to: 'address', rateKind: 'ship' },
    { id: 'FEDEX_REGIONAL_ECONOMY', label: 'Regional Economy (Europe)', to: 'address', rateKind: 'ship' },
    { id: 'FEDEX_PRIORITY', label: 'Priority (inside a country, not the US)', to: 'address', rateKind: 'ship' },
    { id: 'FEDEX_GROUND', label: 'Ground (US and Canada)', to: 'address', rateKind: 'ship' },
    { id: 'FEDEX_EXPRESS_SAVER', label: 'Express Saver (inside the US)', to: 'address', rateKind: 'ship' },
    { id: 'FEDEX_2_DAY', label: '2Day (inside the US)', to: 'address', rateKind: 'ship' },
    { id: 'STANDARD_OVERNIGHT', label: 'Standard Overnight (inside the US)', to: 'address', rateKind: 'ship' },
    { id: 'PRIORITY_OVERNIGHT', label: 'Priority Overnight (inside the US)', to: 'address', rateKind: 'ship' },
  ],
  testMode: (s) => s.fedex.test,
  priceKey: (s) => [s.fedex.account, s.fedex.handover],
  missing({ env, settings }) {
    const s = settings.sender;
    if (!settings.fedex.enabled) return `${NAME} is off.`;
    if (!env.FEDEX_CLIENT_ID || !env.FEDEX_CLIENT_SECRET) return `${NAME} needs its API key and secret key (Settings → Notifications).`;
    if (!/^\d{9}$/.test(settings.fedex.account)) return `${NAME} needs your 9-digit account number.`;
    const lack = senderMissing(s);
    if (lack) return `${NAME} needs ${lack}.`;
    return [s.company, s.name, s.line1, s.line2, s.city].some((v) => plainText(v) === null) ? `${NAME} needs the sender in Latin letters.` : null;
  },

  async quote(ctx, q) {
    const s = ctx.settings.sender;
    const city = plainText(q.city);
    const amount = { amount: money(q.valueCents), currency: toFedex(q.currency) };
    const j = await fedexCall(ctx, 'POST', '/rate/v1/rates/quotes', {
      accountNumber: { value: ctx.settings.fedex.account },
      requestedShipment: {
        shipper: { address: { city: plainText(s.city), ...(s.state ? { stateOrProvinceCode: s.state } : {}), postalCode: s.postalCode, countryCode: s.country } },
        // No street: a price needs the place, not the door.
        recipient: { address: { ...(city ? { city } : {}), postalCode: q.postalCode, countryCode: q.country, residential: true } },
        serviceType: q.service, preferredCurrency: q.currency, rateRequestType: ['ACCOUNT', 'PREFERRED'], shipDateStamp: shipDay(), pickupType: pickupType(ctx), packagingType: 'YOUR_PACKAGING',
        requestedPackageLineItems: [pack(q.parcel)],
        ...(needsCustoms(s, q) ? { customsClearanceDetail: { dutiesPayment: { paymentType: 'SENDER' }, commodities: [{ description: plainText(ctx.settings.parcel.description) || 'Goods', quantity: 1, quantityUnits: 'PCS', weight: { units: 'KG', value: kilos(q.parcel.weightG) }, customsValue: amount }] } } : {}),
      },
    });
    const reply = (Array.isArray(j?.output?.rateReplyDetails) ? j.output.rateReplyDetails : []).find((x: any) => x?.serviceType === q.service);
    // The shop's own rates only: list prices are not what it pays.
    const own = (Array.isArray(reply?.ratedShipmentDetails) ? reply.ratedShipmentDetails : []).filter((d: any) => ['ACCOUNT', 'PREFERRED', 'PREFERRED_CURRENCY'].includes(d?.rateType)).map(charge).filter((x: Price | null): x is Price => !!x);
    const price = own.find((p: Price) => p.currency === q.currency) ?? own[0];
    if (!price) throw new CarrierUnsure(`${NAME} gave no price.`);
    return price;
  },

  async createLabel(ctx, r) {
    const s = ctx.settings.sender, c = r.customs, account = { value: ctx.settings.fedex.account };
    const to = recipient(NAME, { ...r.to, name: plain(r.to.name, 'the recipient’s name'), street: plain(r.to.street, 'the address'), line2: plain(r.to.line2 ?? '', 'the address'), city: plain(r.to.city, 'the city') }, { line: 35, lines: 3, city: 35, name: 70 });
    const goods = c?.lines.map((l) => ({
      description: plain(l.description, 'what is in the parcel (Customs)'), countryOfManufacture: l.origin, harmonizedCode: l.hsCode, quantity: l.quantity, quantityUnits: 'PCS', numberOfPieces: l.quantity,
      unitPrice: { amount: money(l.unitCents), currency: toFedex(c.currency) }, customsValue: { amount: money(l.unitCents * l.quantity), currency: toFedex(c.currency) }, weight: { units: 'KG', value: kilos(l.weightG * l.quantity) },
    }));
    const j = await fedexCall(ctx, 'POST', '/ship/v1/shipments', {
      labelResponseOptions: 'LABEL', accountNumber: account,
      requestedShipment: {
        shipDatestamp: shipDay(), pickupType: pickupType(ctx), serviceType: r.service, packagingType: 'YOUR_PACKAGING', totalWeight: kilos(r.parcel.weightG),
        shipper: {
          contact: { personName: plain(s.name, 'the sender'), companyName: plain(s.company, 'the sender'), phoneNumber: phone(s.phone, s.country, 'the sender’s'), ...(s.email ? { emailAddress: s.email } : {}) },
          address: { streetLines: [s.line1, s.line2].filter(Boolean).map((v) => plain(v, 'the sender')), city: plain(s.city, 'the sender'), ...(s.state ? { stateOrProvinceCode: s.state } : {}), postalCode: s.postalCode, countryCode: s.country },
        },
        recipients: [{
          contact: { personName: to.name, phoneNumber: phone(to.phone, to.country, 'the recipient’s'), ...(to.email && to.email.length <= 80 ? { emailAddress: to.email } : {}) },
          address: { streetLines: to.lines, city: to.city, ...(to.state ? { stateOrProvinceCode: to.state } : {}), postalCode: to.postalCode, countryCode: to.country, residential: true },
        }],
        shippingChargesPayment: { paymentType: 'SENDER' },
        labelSpecification: { imageType: 'PDF', labelStockType: ctx.settings.fedex.format === 'a4' ? 'PAPER_85X11_TOP_HALF_LABEL' : 'PAPER_4X6' },
        requestedPackageLineItems: [{ ...pack(r.parcel), customerReferences: [{ customerReferenceType: 'CUSTOMER_REFERENCE', value: r.reference }] }],
        ...(c && goods ? {
          customsClearanceDetail: {
            commercialInvoice: { shipmentPurpose: { sale: 'SOLD', gift: 'GIFT', sample: 'SAMPLE' }[c.reason], termsOfSale: 'DDP', customerReferences: [{ customerReferenceType: 'INVOICE_NUMBER', value: r.reference }] },
            dutiesPayment: { paymentType: 'SENDER' }, commodities: goods, totalCustomsValue: { amount: money(c.lines.reduce((a, l) => a + l.unitCents * l.quantity, 0)), currency: toFedex(c.currency) },
          },
          shippingDocumentSpecification: { shippingDocumentTypes: ['COMMERCIAL_INVOICE'], commercialInvoiceDetail: { documentFormat: { docType: 'PDF', stockType: 'PAPER_LETTER' } } },
        } : {}),
      },
    }, 30_000);
    const t = j?.output?.transactionShipments?.[0], piece = t?.pieceResponses?.[0];
    const ref = String(t?.masterTrackingNumber ?? piece?.trackingNumber ?? '');
    if (!ID.test(ref)) throw new CarrierUnsure(`${NAME} gave no tracking number.`);
    const pdf = (docs: any, type: string) => { const b = fromBase64((Array.isArray(docs) ? docs : []).find((d: any) => d?.contentType === type)?.encodedLabel); return b && isPdf(b) ? b : null; };
    const label = pdf(piece?.packageDocuments, 'LABEL'), invoice = pdf(t?.shipmentDocuments, 'COMMERCIAL_INVOICE');
    const files: LabelDoc[] = [];
    if (label) files.push({ kind: 'label', mime: 'application/pdf', bytes: label });
    if (invoice) files.push({ kind: 'invoice', mime: 'application/pdf', bytes: invoice });
    // The answer has a net charge without saying in which currency, so no cost is shown.
    return { ref, tracking: ref, costCents: null, files };
  },

  async findLabel(ctx, q) {
    const day = (ms: number) => new Date(ms).toISOString().slice(0, 10), end = day(Date.now() + 4 * 86_400_000);
    // The specification names the last day two ways: `shipDateEndDate` in its schema, `shipDateEnd` in its example.
    const j = await fedexCall(ctx, 'POST', '/track/v1/referencenumbers', { includeDetailedScans: false, referencesInformation: { type: 'CUSTOMER_REFERENCE', value: q.reference, accountNumber: ctx.settings.fedex.account, shipDateBegin: day(q.since - 86_400_000), shipDateEndDate: end, shipDateEnd: end } });
    const hit = (j?.output?.completeTrackResults ?? []).flatMap?.((x: any) => x?.trackResults ?? []).find((x: any) => !x?.error && ID.test(String(x?.trackingNumberInfo?.trackingNumber ?? '')));
    const ref = String(hit?.trackingNumberInfo?.trackingNumber ?? '');
    return ID.test(ref) ? { ref, tracking: ref, costCents: null } : null;
  },

  async cancelLabel(ctx, ref) {
    if (!ID.test(ref)) throw new CarrierRefused('This label has no tracking number.');
    const j = await fedexCall(ctx, 'PUT', '/ship/v1/shipments/cancel', { accountNumber: { value: ctx.settings.fedex.account }, senderCountryCode: ctx.settings.sender.country, deletionControl: 'DELETE_ALL_PACKAGES', trackingNumber: ref });
    if (j?.output?.cancelledShipment !== true) throw new CarrierRefused(`${NAME} did not cancel this label. It can be cancelled only until ${NAME} has the parcel.`);
  },
};
