// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * UPS: prices, labels, label recovery and voiding, from the shop's address to any country. From UPS's published API
 * files (github.com/UPS-API/api-documentation: OAuthClientCredentials, Rating, Shipping, Tracking).
 *
 * - Making a shipment gives the label only as a GIF or in a printer language. UPS's Label Recovery gives the same label
 *   as a PDF, so that is what staff download; the GIF is kept in case Recovery has none (its test environment knows
 *   only UPS's own sample numbers).
 * - A price question can't name a currency: UPS answers in the account's.
 */
import { isPdf, priceCents } from './http';
import { fromBase64 } from './files';
import { askJson, form, money, recipient, senderMissing, shipDay, withToken, type Recipient, type Why } from './rest';
import { CarrierRefused, CarrierUnsure, type CarrierApi, type CarrierCtx, type LabelDoc, type LabelResult, type ParcelSize } from './types';

const NAME = 'UPS';
export const UPS_LIVE = 'https://onlinetools.ups.com';
export const UPS_TEST = 'https://wwwcie.ups.com';
const VERSION = 'v2409';
const ID = /^1Z[0-9A-Z]{16}$/;
const why: Why = (j) => (Array.isArray(j?.response?.errors) ? j.response.errors.map((e: any) => e?.message) : []);
const list = <T>(v: T | T[] | undefined | null): T[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);
const digits = (v: string) => v.replace(/\D/g, '').slice(0, 15);

/** One UPS request, signed with a token for the shop's keys. Shared with tracking (lib/carriers.ts). */
export async function upsCall(ctx: Pick<CarrierCtx, 'env' | 'fetchImpl' | 'test' | 'timeoutMs'>, method: string, path: string, body?: unknown, ms = 20_000): Promise<any> {
  const host = ctx.test ? UPS_TEST : UPS_LIVE, id = ctx.env.UPS_CLIENT_ID || '', limit = ctx.timeoutMs ?? ms;
  const signIn = {
    name: NAME, id, fetchImpl: ctx.fetchImpl, ms: Math.min(limit, 10_000), url: `${host}/security/v1/oauth/token`,
    init: { method: 'POST', headers: { authorization: `Basic ${btoa(`${id}:${ctx.env.UPS_CLIENT_SECRET || ''}`)}`, 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: form({ grant_type: 'client_credentials' }) },
  };
  return withToken(signIn, (token) => askJson({
    name: NAME, fetchImpl: ctx.fetchImpl, url: `${host}/api${path}`, ms: limit, why,
    init: { method, headers: { authorization: `Bearer ${token}`, accept: 'application/json', transId: crypto.randomUUID().replace(/-/g, ''), transactionSrc: 'bitpify', ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) },
  }));
}

const address = (lines: string[], city: string, state: string, postalCode: string, country: string) => ({
  AddressLine: lines, City: city.slice(0, 30), ...(state ? { StateProvinceCode: state } : {}), ...(postalCode ? { PostalCode: postalCode.slice(0, 9) } : {}), CountryCode: country,
});
const shopAddress = (ctx: CarrierCtx) => { const s = ctx.settings.sender; return address([s.line1, s.line2].filter(Boolean), s.city, s.state, s.postalCode, s.country); };
const size = (p: ParcelSize) => ({
  Dimensions: { UnitOfMeasurement: { Code: 'CM', Description: 'Centimeters' }, Length: String(p.lengthCm), Width: String(p.widthCm), Height: String(p.heightCm) },
  PackageWeight: { UnitOfMeasurement: { Code: 'KGS', Description: 'Kilograms' }, Weight: String(Math.max(0.1, Math.ceil(p.weightG / 100) / 10)) },
});
const billShop = (ctx: CarrierCtx, type: string) => ({ Type: type, BillShipper: { AccountNumber: ctx.settings.ups.account } });
const total = (t: any) => { const cents = priceCents(t?.MonetaryValue), currency = String(t?.CurrencyCode ?? ''); return cents !== null && /^[A-Z]{3}$/.test(currency) ? { cents, currency } : null; };

export const ups: CarrierApi = {
  id: 'ups', name: NAME, country: '', currency: '', priceNeedsCity: true,
  services: [
    { id: '11', label: 'Standard', to: 'address', rateKind: 'ship' },
    { id: '65', label: 'Worldwide Saver', to: 'address', rateKind: 'ship' },
    { id: '07', label: 'Worldwide Express', to: 'address', rateKind: 'ship' },
    { id: '54', label: 'Worldwide Express Plus', to: 'address', rateKind: 'ship' },
    { id: '08', label: 'Worldwide Expedited', to: 'address', rateKind: 'ship' },
    { id: '03', label: 'Ground (inside the US)', to: 'address', rateKind: 'ship' },
    { id: '12', label: '3 Day Select (inside the US)', to: 'address', rateKind: 'ship' },
    { id: '02', label: '2nd Day Air (inside the US)', to: 'address', rateKind: 'ship' },
    { id: '01', label: 'Next Day Air (inside the US)', to: 'address', rateKind: 'ship' },
  ],
  testMode: (s) => s.ups.test,
  priceKey: (s) => [s.ups.account],
  missing({ env, settings }) {
    if (!settings.ups.enabled) return `${NAME} is off.`;
    if (!env.UPS_CLIENT_ID || !env.UPS_CLIENT_SECRET) return `${NAME} needs its client id and secret (Settings → Notifications).`;
    if (!/^[A-Z0-9]{6}$/.test(settings.ups.account)) return `${NAME} needs your 6-character account number.`;
    const lack = senderMissing(settings.sender);
    return lack ? `${NAME} needs ${lack}.` : null;
  },

  async quote(ctx, q) {
    const s = ctx.settings.sender, from = shopAddress(ctx);
    const j = await upsCall(ctx, 'POST', `/rating/${VERSION}/Rate`, {
      RateRequest: {
        Request: { RequestOption: 'Rate' },
        Shipment: {
          Shipper: { Name: s.company.slice(0, 35), ShipperNumber: ctx.settings.ups.account, Address: from },
          // The street is left empty: a price needs the place, not the door.
          ShipTo: { Address: address([''], q.city, '', q.postalCode, q.country) },
          ShipFrom: { Name: s.company.slice(0, 35), Address: from },
          PaymentDetails: { ShipmentCharge: [billShop(ctx, '01')] },
          Service: { Code: q.service },
          Package: [{ PackagingType: { Code: '02', Description: 'Package' }, ...size(q.parcel) }],
          ShipmentRatingOptions: { NegotiatedRatesIndicator: 'Y' },
          ...(q.country !== s.country && q.valueCents > 0 ? { InvoiceLineTotal: { CurrencyCode: q.currency, MonetaryValue: String(money(q.valueCents)) } } : {}),
        },
      },
    });
    const r = list<any>(j?.RateResponse?.RatedShipment).find((x) => !x?.Service?.Code || x.Service.Code === q.service);
    const price = total(r?.NegotiatedRateCharges?.TotalCharge) ?? total(r?.TotalCharges);
    if (!price) throw new CarrierUnsure(`${NAME} gave no price.`);
    return price;
  },

  async createLabel(ctx, r) {
    const s = ctx.settings.sender;
    const to: Recipient = recipient(NAME, r.to, { line: 35, lines: 3, city: 30, name: 35 });
    const from = { Name: s.company.slice(0, 35), AttentionName: s.name.slice(0, 35), Phone: { Number: digits(s.phone) }, Address: shopAddress(ctx) };
    const there = { Name: to.name, AttentionName: to.name, Phone: { Number: digits(to.phone) }, ...(to.email && to.email.length <= 50 ? { EMailAddress: to.email } : {}), Address: address(to.lines, to.city, to.state, to.postalCode, to.country) };
    const c = r.customs, abroad = to.country !== s.country;
    const what = (c ? [...new Set(c.lines.map((l) => l.description))].join(', ') : r.description) || 'Goods';
    const j = await upsCall(ctx, 'POST', `/shipments/${VERSION}/ship`, {
      ShipmentRequest: {
        Request: { RequestOption: 'nonvalidate' },
        Shipment: {
          Description: what.slice(0, 50),
          Shipper: { ...from, ShipperNumber: ctx.settings.ups.account }, ShipTo: there, ShipFrom: from,
          PaymentInformation: { ShipmentCharge: [billShop(ctx, '01'), ...(c?.dutiesBy === 'shop' ? [billShop(ctx, '02')] : [])] },
          Service: { Code: r.service },
          ShipmentRatingOptions: { NegotiatedRatesIndicator: 'Y' },
          // UPS takes a reference for the shipment only when it leaves the country, and for the package only when it doesn't.
          ...(abroad ? { ReferenceNumber: [{ Value: r.reference }] } : {}),
          Package: [{ Packaging: { Code: '02' }, ...size(r.parcel), ...(abroad ? {} : { ReferenceNumber: [{ Value: r.reference }] }) }],
          ...(c ? {
            ShipmentServiceOptions: {
              InternationalForms: {
                FormType: ['01'], InvoiceNumber: r.reference, InvoiceDate: shipDay().replace(/-/g, ''), TermsOfShipment: c.dutiesBy === 'shop' ? 'DDP' : 'DAP',
                ReasonForExport: c.reason.toUpperCase(), CurrencyCode: c.currency, Contacts: { SoldTo: { Name: there.Name, AttentionName: there.AttentionName, Phone: there.Phone, Address: there.Address } },
                Product: c.lines.map((l) => ({
                  Description: [l.description.slice(0, 35)], Unit: { Number: String(l.quantity), UnitOfMeasurement: { Code: 'PCS' }, Value: money(l.unitCents).toFixed(2) },
                  CommodityCode: l.hsCode, PartNumber: l.part, OriginCountryCode: l.origin,
                })),
              },
            },
          } : {}),
        },
        LabelSpecification: { LabelImageFormat: { Code: 'GIF' }, HTTPUserAgent: 'Mozilla/4.5' },
      },
    }, 30_000);
    const res = j?.ShipmentResponse?.ShipmentResults, pack = list<any>(res?.PackageResults)[0];
    const ref = String(res?.ShipmentIdentificationNumber ?? ''), tracking = String(pack?.TrackingNumber ?? ref);
    if (!ID.test(ref)) throw new CarrierUnsure(`${NAME} gave no shipment number.`);
    const cost = total(res?.NegotiatedRateCharges?.TotalCharge) ?? total(res?.ShipmentCharges?.TotalCharges);
    const files: LabelDoc[] = [];
    const gif = fromBase64(pack?.ShippingLabel?.GraphicImage), invoice = fromBase64(list<any>(res?.Form)[0]?.Image?.GraphicImage);
    if (gif && gif[0] === 0x47 && gif[1] === 0x49 && gif[2] === 0x46) files.push({ kind: 'label', mime: 'image/gif', bytes: gif });
    if (invoice && isPdf(invoice)) files.push({ kind: 'invoice', mime: 'application/pdf', bytes: invoice });
    return { ref, tracking: ID.test(tracking) ? tracking : ref, costCents: cost?.cents ?? null, currency: cost?.currency, files };
  },

  /** Label Recovery also finds a label by the shop's reference and account number. */
  async findLabel(ctx, q) {
    let j: any;
    try {
      j = await recover(ctx, { ReferenceValues: { ReferenceNumber: { Value: q.reference }, ShipperNumber: ctx.settings.ups.account } });
    } catch (e) {
      // UPS says "not found" with the same kind of error as any other refusal, so the reason is passed on, not read.
      if (e instanceof CarrierRefused) throw new CarrierRefused(`${e.message} Look for the reference ${q.reference} in your ${NAME} account. If it isn’t there, close this label and make a new one.`);
      throw e;
    }
    const first = list<any>(j?.LabelRecoveryResponse?.LabelResults)[0];
    const ref = String(j?.LabelRecoveryResponse?.ShipmentIdentificationNumber ?? first?.TrackingNumber ?? '');
    if (!ID.test(ref)) return null;
    const tracking = String(first?.TrackingNumber ?? '');
    return { ref, tracking: ID.test(tracking) ? tracking : ref, costCents: null } satisfies LabelResult;
  },

  async getLabelFile(ctx, ref) {
    if (!ID.test(ref)) throw new CarrierRefused('This label has no shipment number.');
    const j = await recover(ctx, { TrackingNumber: ref });
    const pdf = fromBase64(list<any>(j?.LabelRecoveryResponse?.LabelResults)[0]?.LabelImage?.GraphicImage);
    if (!pdf || !isPdf(pdf)) throw new CarrierUnsure(`${NAME} did not return the label. Try again, or print it from your account.`);
    return pdf;
  },

  async cancelLabel(ctx, ref) {
    if (!ID.test(ref)) throw new CarrierRefused('This label has no shipment number.');
    const j = await upsCall(ctx, 'DELETE', `/shipments/${VERSION}/void/cancel/${ref}`);
    const status = j?.VoidShipmentResponse?.SummaryResult?.Status;
    if (String(status?.Code ?? '') !== '1') throw new CarrierRefused(`${NAME} did not cancel this label. Check your ${NAME} account.`);
  },
};

const recover = (ctx: CarrierCtx, which: object) => upsCall(ctx, 'POST', '/labels/v1/recovery', {
  LabelRecoveryRequest: { Request: { SubVersion: '1903' }, LabelSpecification: { HTTPUserAgent: 'Mozilla/4.5', LabelImageFormat: { Code: 'PDF' } }, ...which },
});
