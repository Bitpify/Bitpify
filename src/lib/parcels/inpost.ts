// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * InPost: prices and labels inside Poland (ShipX API, https://dokumentacja-inpost.atlassian.net, "API ShipX ENG
 * Documentation"). Used from it: shipment price calculation, creating a shipment in the simplified mode (InPost picks
 * and pays the offer from the merchant's account), reading and listing shipments, label download and cancellation.
 *
 * Creating is asynchronous: the answer has an id and no number yet. The number appears once the shipment is
 * "confirmed", which is also when its label can be downloaded. InPost lets a shipment be cancelled only before that,
 * so most labels can't be cancelled here; it drops an unused one after 45 days.
 */
import { callCarrier, carrierText, isPdf, kg, parseJson, priceCents } from './http';
import { CarrierRefused, CarrierUnsure, type CarrierApi, type CarrierCtx, type LabelRequest, type LabelResult, type ParcelSize } from './types';

const NAME = 'InPost';
export const SHIPX = 'https://api-shipx-pl.easypack24.net/v1';
const POINT = /^[A-Z0-9][A-Z0-9-]{2,19}$/;
const SERVICE: Record<string, string> = { locker: 'inpost_locker_standard', courier: 'inpost_courier_standard' };

const headers = (ctx: CarrierCtx) => ({ authorization: `Bearer ${ctx.env.INPOST_TOKEN || ''}`, 'content-type': 'application/json', accept: 'application/json' });

/** The field names a refused request comes back with: { receiver: [{ phone: ["invalid"] }] } → "receiver phone: invalid". */
function details(v: unknown, path = ''): string[] {
  if (typeof v === 'string') return [path ? `${path}: ${v}` : v];
  if (Array.isArray(v)) return v.flatMap((x) => details(x, path));
  if (v && typeof v === 'object') return Object.entries(v).flatMap(([k, x]) => details(x, path ? `${path} ${k}` : k));
  return [];
}

async function shipx(ctx: CarrierCtx, method: string, path: string, body?: unknown, ms = 15_000) {
  const res = await callCarrier(NAME, ctx.fetchImpl, `${SHIPX}${path}`, { method, headers: headers(ctx), ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, ctx.timeoutMs ?? ms);
  if (res.status >= 200 && res.status < 300) return res;
  // A 4xx is a decision; a time-out (408), a redirect or a server error is not.
  if (res.status >= 400 && res.status < 500 && res.status !== 408) {
    if (res.status === 401) throw new CarrierRefused(`${NAME} did not accept the token.`);
    if (res.status === 403) throw new CarrierRefused(`${NAME} refused access: check the organization id and the token.`);
    let why = '';
    try { const j = JSON.parse(new TextDecoder().decode(res.bytes)); why = carrierText([j?.error, ...details(j?.details)].filter(Boolean).join('; ')) || carrierText(j?.message); } catch { /* no reason given */ }
    throw new CarrierRefused(`${NAME}: ${why || `refused (${res.status})`}`);
  }
  throw new CarrierUnsure(`${NAME} answered with an error (${res.status}).`);
}

/** 9 digits, without +48. */
export function plPhone(v: string): string | null {
  const d = v.replace(/\D/g, '').replace(/^(00)?48(?=\d{9}$)/, '');
  return /^\d{9}$/.test(d) ? d : null;
}
export const plPostcode = (v: string) => { const d = v.replace(/\D/g, ''); return d.length === 5 ? `${d.slice(0, 2)}-${d.slice(2)}` : null; };
const amount = (cents: number) => ({ amount: Math.round(cents) / 100, currency: 'PLN' });
const org = (ctx: CarrierCtx) => encodeURIComponent(ctx.settings.inpost.organization);
const measured = (p: ParcelSize) => ({
  dimensions: { length: String(p.lengthCm * 10), width: String(p.widthCm * 10), height: String(p.heightCm * 10), unit: 'mm' },
  weight: { amount: kg(p.weightG), unit: 'kg' },
});

const ID = /^\d{1,18}$/;
function read(j: any): LabelResult {
  const ref = String(j?.id ?? '');
  if (!ID.test(ref)) throw new CarrierUnsure(`${NAME} gave no shipment id.`);
  const tracking = String(j?.tracking_number ?? '');
  // The number counts only once the shipment is paid for and confirmed.
  const pending = ['created', 'offers_prepared', 'offer_selected'].includes(String(j?.status ?? ''));
  return { ref, tracking: !pending && /^[A-Za-z0-9]{8,40}$/.test(tracking) ? tracking : '', costCents: null };
}

const checkLabel = async (ctx: CarrierCtx, ref: string) => {
  if (!ID.test(ref)) throw new CarrierRefused('This label has no shipment id.');
  return read(parseJson(NAME, (await shipx(ctx, 'GET', `/shipments/${ref}`)).bytes));
};

export const inpost: CarrierApi = {
  id: 'inpost', name: NAME, country: 'PL', currency: 'PLN', priceNeedsCity: false,
  services: [
    { id: 'locker', label: 'To a parcel locker', to: 'locker', rateKind: 'locker' },
    { id: 'courier', label: 'Courier to the door', to: 'address', rateKind: 'ship' },
  ],
  missing({ env, settings }) {
    const s = settings.inpost;
    if (!s.enabled) return `${NAME} is off.`;
    if (!env.INPOST_TOKEN) return `${NAME} needs its token (Settings → Notifications).`;
    if (!ID.test(s.organization)) return `${NAME} needs your organization id.`;
    return s.company && s.email && plPhone(s.phone) && s.street && s.building && s.city && plPostcode(s.postalCode) ? null : `${NAME} needs its sender details.`;
  },

  /** The question holds the shop's own address where the buyer's would be: a domestic price depends on the parcel only. */
  async quote(ctx, q) {
    const s = ctx.settings.inpost;
    const toLocker = q.service === 'locker';
    if (toLocker && !POINT.test(s.quoteLocker)) throw new CarrierRefused(`${NAME}: no locker is set for price questions.`);
    const res = await shipx(ctx, 'POST', `/organizations/${org(ctx)}/shipments/calculate`, {
      shipments: [{
        id: 'QUOTE',
        receiver: { email: s.email, phone: plPhone(s.phone), company_name: s.company, address: { line1: `${s.street} ${s.building}`, city: s.city, post_code: plPostcode(s.postalCode), country_code: 'PL' } },
        parcels: measured(q.parcel),
        ...(toLocker ? { custom_attributes: { target_point: s.quoteLocker } } : { insurance: amount(Math.max(100, q.valueCents)) }),
        service: SERVICE[q.service],
      }],
    });
    const j = parseJson(NAME, res.bytes);
    const cents = Array.isArray(j) ? priceCents(j[0]?.calculated_charge_amount) : null;
    if (cents === null) throw new CarrierUnsure(`${NAME} gave no price.`);
    return cents;
  },

  async createLabel(ctx, r: LabelRequest) {
    const s = ctx.settings.inpost;
    const toLocker = r.service === 'locker';
    const phone = plPhone(r.to.phone);
    if (!phone) throw new CarrierRefused(`${NAME} needs the recipient’s Polish phone number (9 digits).`);
    const name = r.to.name.trim().replace(/\s+/g, ' ');
    const cut = name.lastIndexOf(' ');
    if (cut < 1) throw new CarrierRefused('Enter the recipient’s first and last name.');
    const point = r.to.point.trim().toUpperCase();
    const post = plPostcode(r.to.postalCode);
    if (toLocker && (!POINT.test(point) || !r.to.email)) throw new CarrierRefused('Enter the locker id, like KRA010, and the recipient’s email.');
    if (!toLocker && (!r.to.street.trim() || !r.to.building.trim() || !r.to.city.trim() || !post)) throw new CarrierRefused('Enter the street, building number, city and postcode (00-000).');
    if (toLocker && s.sending === 'parcel_locker' && !POINT.test(s.dropoff)) throw new CarrierRefused(`${NAME}: set the locker you send from in Settings → Shipping → Carriers.`);
    const sending = s.sending === 'dispatch_order' ? { sending_method: 'dispatch_order' } : s.sending === 'parcel_locker' && toLocker ? { sending_method: 'parcel_locker', dropoff_point: s.dropoff } : {};
    const custom = { ...(toLocker ? { target_point: point } : {}), ...sending };
    const res = await shipx(ctx, 'POST', `/organizations/${org(ctx)}/shipments`, {
      sender: { company_name: s.company, email: s.email, phone: plPhone(s.phone), address: { street: s.street, building_number: s.building, city: s.city, post_code: plPostcode(s.postalCode), country_code: 'PL' } },
      receiver: {
        first_name: name.slice(0, cut), last_name: name.slice(cut + 1), ...(r.to.email ? { email: r.to.email } : {}), phone,
        ...(toLocker ? {} : { address: { street: r.to.street.trim(), building_number: [r.to.building.trim(), r.to.flat.trim()].filter(Boolean).join('/'), city: r.to.city.trim(), post_code: post, country_code: 'PL' } }),
      },
      parcels: [toLocker ? { template: r.parcel.lockerSize ?? 'small' } : measured(r.parcel)],
      ...(Object.keys(custom).length ? { custom_attributes: custom } : {}),
      // Required for the courier; for a locker only when staff declared a value.
      ...(!toLocker || r.valueCents > 0 ? { insurance: amount(Math.max(100, r.valueCents)) } : {}),
      service: SERVICE[r.service], reference: r.reference,
    }, 25_000);
    let label = read(parseJson(NAME, res.bytes));
    // The number usually follows within seconds. When it doesn't, staff can ask again from the order page.
    for (let i = 0; i < 6 && !label.tracking; i++) {
      await new Promise((ok) => setTimeout(ok, ctx.pollMs ?? 1000));
      try { label = await checkLabel(ctx, label.ref); } catch { /* the shipment exists: keep its id */ }
    }
    return label;
  },

  checkLabel,

  async findLabel(ctx, q) {
    const since = encodeURIComponent(new Date(q.since - 10 * 60_000).toISOString());
    const j = parseJson(NAME, (await shipx(ctx, 'GET', `/organizations/${org(ctx)}/shipments?created_at_gteq=${since}`)).bytes);
    if (!Array.isArray(j?.items)) throw new CarrierUnsure(`${NAME} gave an answer that can’t be read.`);
    const hit = j.items.find((x: any) => x?.reference === q.reference);
    if (!hit && Number(j.count) > j.items.length) throw new CarrierUnsure(`${NAME} has too many recent shipments to look through. Check your ${NAME} account for the reference ${q.reference}.`);
    return hit ? read(hit) : null;
  },

  async getLabelFile(ctx, ref) {
    if (!ID.test(ref)) throw new CarrierRefused('This label has no shipment id.');
    // Without a type InPost gives A4, and A6 for the courier, which has no A4 label.
    const res = await shipx(ctx, 'GET', `/shipments/${ref}/label?format=pdf${ctx.settings.inpost.format === 'A6' ? '&type=A6' : ''}`, undefined, 20_000);
    if (!isPdf(res.bytes)) throw new CarrierUnsure(`${NAME} did not return the label. Try again, or print it from your account.`);
    return res.bytes;
  },

  async cancelLabel(ctx, ref) {
    if (!ID.test(ref)) throw new CarrierRefused('This label has no shipment id.');
    try { await shipx(ctx, 'DELETE', `/shipments/${ref}`); } catch (e) {
      if (e instanceof CarrierRefused && /invalid_action/.test(e.message)) throw new CarrierRefused('InPost can’t cancel a label once it is confirmed. Don’t hand the parcel over: InPost drops an unused label after 45 days. Ask InPost whether it is charged, then remove it from the order here.');
      throw e;
    }
  },
};
