// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * DHL Express: prices and labels from the shop's address to any country (MyDHL API, from its published OpenAPI file).
 * Other DHL parcels (carrier id `dhl`) are a different company account and API.
 *
 * - The label and the invoice come only in the answer that makes the shipment, so the shop keeps them sealed (files.ts).
 * - The API can't cancel a shipment, only a pickup, and this file books none.
 * - Prices come in several currencies at once; the one in the shop's currency is used, if there is one.
 */
import { isPdf, priceCents } from './http';
import { fromBase64 } from './files';
import { needsCustoms } from './customs';
import { askJson, kilos, money, recipient, senderMissing, shipDay, type Why } from './rest';
import { CarrierRefused, CarrierUnsure, type CarrierApi, type CarrierCtx, type LabelDoc } from './types';

const NAME = 'DHL Express';
export const DHL_EXPRESS_LIVE = 'https://express.api.dhl.com/mydhlapi';
export const DHL_EXPRESS_TEST = 'https://express.api.dhl.com/mydhlapi/test';
const ID = /^[0-9A-Z]{8,35}$/;
const why: Why = (j) => [j?.detail ?? j?.message ?? j?.title, ...(Array.isArray(j?.additionalDetails) ? j.additionalDetails.slice(0, 3) : [])];

/** One DHL Express request. Shared with tracking (lib/carriers.ts). */
export function dhlExpressCall(ctx: Pick<CarrierCtx, 'env' | 'fetchImpl' | 'test' | 'timeoutMs'>, method: string, path: string, query: Record<string, string> | null, body?: unknown, ms = 20_000): Promise<any> {
  return askJson({
    name: NAME, fetchImpl: ctx.fetchImpl, ms: ctx.timeoutMs ?? ms, why,
    url: `${ctx.test ? DHL_EXPRESS_TEST : DHL_EXPRESS_LIVE}${path}${query ? `?${new URLSearchParams(query)}` : ''}`,
    init: {
      method, headers: {
        authorization: `Basic ${btoa(`${ctx.env.DHL_EXPRESS_USER || ''}:${ctx.env.DHL_EXPRESS_PASSWORD || ''}`)}`, accept: 'application/json', 'x-version': '3.1.0',
        'Message-Reference': crypto.randomUUID(), ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
  });
}

/** DHL's own name for the same service by route: inside a country, without customs (EU), and with. */
const product = (from: string, to: string, customs: boolean) => (from === to && !customs ? 'N' : customs ? 'P' : 'U');

/** An hour from now, or Monday morning at a weekend: DHL takes no time in the past. */
export function handover(at = new Date()): string {
  const soon = new Date(at.getTime() + 3600_000), day = shipDay(soon);
  return `${soon.toISOString().slice(0, 10) === day ? soon.toISOString().slice(0, 19) : `${day}T09:00:00`} GMT+00:00`;
}

export const dhlExpress: CarrierApi = {
  id: 'dhl_express', name: NAME, country: '', currency: '', priceNeedsCity: true, fileOnce: true,
  services: [{ id: 'worldwide', label: 'Express (inside a country or worldwide)', to: 'address', rateKind: 'ship' }],
  noCancel: 'DHL Express can’t cancel a label from here. If you don’t need it, don’t hand the parcel over, tell DHL Express customer service, and close the label here.',
  testMode: (s) => s.dhlExpress.test,
  priceKey: (s) => [s.dhlExpress.account],
  missing({ env, settings }) {
    if (!settings.dhlExpress.enabled) return `${NAME} is off.`;
    if (!env.DHL_EXPRESS_USER || !env.DHL_EXPRESS_PASSWORD) return `${NAME} needs its API user name and password (Settings → Notifications).`;
    if (!/^[0-9A-Z]{8,12}$/.test(settings.dhlExpress.account)) return `${NAME} needs your account number.`;
    const lack = senderMissing(settings.sender);
    return lack ? `${NAME} needs ${lack}.` : null;
  },

  async quote(ctx, q) {
    const s = ctx.settings.sender, customs = needsCustoms(s, q);
    const j = await dhlExpressCall(ctx, 'GET', '/rates', {
      accountNumber: ctx.settings.dhlExpress.account, originCountryCode: s.country, ...(s.postalCode ? { originPostalCode: s.postalCode } : {}), originCityName: s.city,
      destinationCountryCode: q.country, destinationPostalCode: q.postalCode, destinationCityName: q.city, weight: String(kilos(q.parcel.weightG)), length: String(q.parcel.lengthCm), width: String(q.parcel.widthCm), height: String(q.parcel.heightCm),
      plannedShippingDate: shipDay(), isCustomsDeclarable: String(customs), unitOfMeasurement: 'metric', nextBusinessDay: 'true',
    });
    const code = product(s.country, q.country, customs);
    const found = Array.isArray(j?.products) ? j.products.find((p: any) => p?.productCode === code) : null;
    const prices: any[] = Array.isArray(found?.totalPrice) ? found.totalPrice : [];
    // BILLC: the account's own currency. Then the country's, then DHL's base currency.
    for (const type of ['BILLC', 'PULCL', 'BASEC']) for (const p of prices) {
      const cents = p?.currencyType === type && p.priceCurrency === q.currency ? priceCents(p.price) : null;
      if (cents !== null) return { cents, currency: q.currency };
    }
    throw new CarrierUnsure(`${NAME} gave no price in ${q.currency}.`);
  },

  async createLabel(ctx, r) {
    const s = ctx.settings.sender, account = ctx.settings.dhlExpress, c = r.customs;
    const to = recipient(NAME, r.to, { line: 45, lines: 3, city: 45, name: 100 });
    const place = (lines: string[], city: string, state: string, postalCode: string, countryCode: string) => ({
      postalCode, cityName: city, countryCode, ...(state ? { provinceCode: state } : {}), ...Object.fromEntries(lines.map((l, i) => [`addressLine${i + 1}`, l])),
    });
    const what = (c ? [...new Set(c.lines.map((l) => l.description))].join(', ') : r.description) || 'Goods';
    const reason = { sale: 'commercial_purpose_or_sale', gift: 'gift', sample: 'sample' }[c?.reason ?? 'sale'];
    const incoterm = c?.dutiesBy === 'shop' ? 'DDP' : 'DAP';
    const j = await dhlExpressCall(ctx, 'POST', '/shipments', null, {
      plannedShippingDateAndTime: handover(), pickup: { isRequested: false }, productCode: product(s.country, to.country, !!c),
      accounts: [{ typeCode: 'shipper', number: account.account }],
      // Duty Tax Paid: without it DHL collects duties from the buyer.
      ...(c?.dutiesBy === 'shop' ? { valueAddedServices: [{ serviceCode: 'DD' }] } : {}),
      outputImageProperties: {
        encodingFormat: 'pdf',
        imageOptions: [
          { typeCode: 'label', templateName: account.format === 'a4' ? 'ECOM26_84_A4_001' : 'ECOM26_84_001' },
          ...(c ? [{ typeCode: 'invoice', templateName: 'COMMERCIAL_INVOICE_P_10', isRequested: true, invoiceType: 'commercial', languageCode: 'eng' }] : []),
        ],
      },
      customerReferences: [{ value: r.reference, typeCode: 'CU' }],
      customerDetails: {
        shipperDetails: { postalAddress: place([s.line1, s.line2].filter(Boolean), s.city, s.state, s.postalCode, s.country), contactInformation: { ...(s.email ? { email: s.email } : {}), phone: s.phone, companyName: s.company, fullName: s.name } },
        receiverDetails: { postalAddress: place(to.lines, to.city, to.state, to.postalCode, to.country), contactInformation: { ...(to.email && to.email.length <= 70 ? { email: to.email } : {}), phone: to.phone, companyName: to.name, fullName: to.name } },
      },
      content: {
        packages: [{ weight: kilos(r.parcel.weightG), dimensions: { length: r.parcel.lengthCm, width: r.parcel.widthCm, height: r.parcel.heightCm } }],
        isCustomsDeclarable: !!c, description: what.slice(0, 70), incoterm, unitOfMeasurement: 'metric',
        ...(c ? {
          declaredValue: money(c.lines.reduce((a, l) => a + l.unitCents * l.quantity, 0)), declaredValueCurrency: c.currency,
          exportDeclaration: {
            lineItems: c.lines.map((l, i) => ({
              number: i + 1, description: l.description, price: money(l.unitCents), quantity: { value: l.quantity, unitOfMeasurement: 'PCS' }, commodityCodes: [{ typeCode: 'outbound', value: l.hsCode }],
              exportReasonType: reason, manufacturerCountry: l.origin, weight: { netValue: kilos(l.weightG * l.quantity), grossValue: kilos(l.weightG * l.quantity) },
            })),
            invoice: { number: r.reference, date: new Date().toISOString().slice(0, 10) }, exportReasonType: reason, shipmentType: c.reason === 'gift' ? 'personal' : 'commercial',
          },
        } : {}),
      },
    }, 30_000);
    const ref = String(j?.shipmentTrackingNumber ?? '');
    if (!ID.test(ref)) throw new CarrierUnsure(`${NAME} gave no shipment number.`);
    const files: LabelDoc[] = [];
    for (const [type, kind] of [['label', 'label'], ['invoice', 'invoice']] as const) {
      const bytes = fromBase64((Array.isArray(j.documents) ? j.documents : []).find((d: any) => d?.typeCode === type)?.content);
      if (bytes && isPdf(bytes)) files.push({ kind, mime: 'application/pdf', bytes });
    }
    // DHL names no price here; the bill does.
    return { ref, tracking: ref, costCents: null, files };
  },

  async findLabel(ctx, q) {
    const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
    let j: any;
    try {
      j = await dhlExpressCall(ctx, 'GET', '/tracking', {
        shipmentReference: q.reference, shipmentReferenceType: 'CU', shipperAccountNumber: ctx.settings.dhlExpress.account, dateRangeFrom: day(q.since - 86_400_000), dateRangeTo: day(Date.now() + 86_400_000),
        trackingView: 'shipment-details-only', levelOfDetail: 'shipment',
      });
    } catch (e) {
      // DHL may know a shipment only once it was handed over, so "not found" doesn't prove that there is none.
      if (e instanceof CarrierRefused) throw new CarrierRefused(`${e.message} DHL may not show a new shipment yet: look for the reference ${q.reference} in MyDHL+. If it isn’t there, close this label and make a new one.`);
      throw e;
    }
    const ref = String((Array.isArray(j?.shipments) ? j.shipments : [])[0]?.shipmentTrackingNumber ?? '');
    return ID.test(ref) ? { ref, tracking: ref, costCents: null } : null;
  },
};
