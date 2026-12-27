// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Nova Poshta: prices and waybills inside Ukraine (JSON API v2.0, https://developers.novaposhta.ua).
 *
 * Methods used, all from that documentation: Address.searchSettlements and getWarehouses, Counterparty.getCounterparties
 * and getCounterpartyContactPersons, InternetDocument.getDocumentPrice, save (recipient as text: NewAddress = 1),
 * getDocumentList and delete, and the printed forms on my.novaposhta.ua. It always answers HTTP 200: `success` says
 * whether it worked.
 *
 * Parcels are handed over at a branch and the sender pays. Delivery to a parcel locker (поштомат) is not offered: the
 * documentation gives a different request for it.
 */
import { NP_ENDPOINT } from '../novaposhta';
import { callCarrier, carrierText, isPdf, kg, parseJson, priceCents } from './http';
import { CarrierRefused, CarrierUnsure, type CarrierApi, type CarrierCtx, type LabelRequest, type LabelResult, type ParcelSize } from './types';

const NAME = 'Nova Poshta';
export const NP_PRINT = 'https://my.novaposhta.ua/orders';
const REF = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const SERVICE_TYPE: Record<string, string> = { branch: 'WarehouseWarehouse', address: 'WarehouseDoors' };

async function np(ctx: CarrierCtx, modelName: string, calledMethod: string, methodProperties: Record<string, unknown>, ms = 15_000): Promise<any[]> {
  const res = await callCarrier(NAME, ctx.fetchImpl, NP_ENDPOINT, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ apiKey: ctx.env.NP_API_KEY || '', modelName, calledMethod, methodProperties }),
  }, ctx.timeoutMs ?? ms);
  if (res.status !== 200) throw new CarrierUnsure(`${NAME} answered with an error (${res.status}).`);
  const j = parseJson(NAME, res.bytes);
  if (j?.success === false) throw new CarrierRefused(`${NAME}: ${carrierText([j.errors].flat().filter(Boolean).join('; ')) || 'refused'}`);
  if (j?.success !== true || !Array.isArray(j.data)) throw new CarrierUnsure(`${NAME} gave an answer that can’t be read.`);
  return j.data;
}

/** "м. Київ" and "київ" are the same place. */
export const cityKey = (v: string) => v.normalize('NFKC').toLowerCase().replace(/[’ʼ`´]/g, "'").replace(/\s+/g, ' ').trim().replace(/^(?:(?:місто|село|селище|смт|м|с) |(?:м|с|смт)\. ?)/, '');

export interface Settlement { name: string; area: string; region: string; type: string; cityRef: string; text: string }

/** The one place with this name, narrowed by the region when several share it. Refuses to guess. */
export async function findSettlement(ctx: CarrierCtx, city: string, region = ''): Promise<Settlement> {
  const want = cityKey(city);
  if (!want) throw new CarrierRefused(`${NAME}: enter the city.`);
  const data = await np(ctx, 'Address', 'searchSettlements', { CityName: want, Limit: '50' });
  const all: Settlement[] = data.flatMap((d) => (Array.isArray(d?.Addresses) ? d.Addresses : [])).map((a: any) => ({
    name: String(a?.MainDescription ?? ''), area: String(a?.Area ?? ''), region: String(a?.Region ?? ''), type: String(a?.SettlementTypeCode ?? ''), cityRef: String(a?.DeliveryCity ?? ''), text: carrierText(a?.Present, 80),
  }));
  let hits = all.filter((a) => cityKey(a.name) === want && REF.test(a.cityRef));
  const r = region.trim().toLowerCase();
  if (hits.length > 1 && r) hits = hits.filter((a) => `${a.area} ${a.region} ${a.text}`.toLowerCase().includes(r));
  if (hits.length === 1) return hits[0];
  if (!hits.length) throw new CarrierRefused(`${NAME} knows no place called “${carrierText(city, 60)}”${r ? ` in “${carrierText(region, 40)}”` : ''}. Write it in Ukrainian, as on their site.`);
  throw new CarrierRefused(`${NAME}: several places have this name. Add the region: ${hits.slice(0, 4).map((h) => h.text || `${h.name}, ${h.area}`).join('; ')}.`);
}

/** What the setup form needs looked up, so nobody has to paste ids. `senderName` picks one when the account has several senders. */
export async function lookUpSender(ctx: CarrierCtx, f: { city: string; region: string; branch: string; senderName: string }) {
  const place = await findSettlement(ctx, f.city, f.region);
  const [branches, senders] = [
    await np(ctx, 'Address', 'getWarehouses', { CityRef: place.cityRef, WarehouseId: f.branch }),
    await np(ctx, 'Counterparty', 'getCounterparties', { CounterpartyProperty: 'Sender', Page: '1' }),
  ];
  const branch = branches.find((b) => String(b?.Number ?? '') === f.branch && REF.test(String(b?.Ref ?? '')));
  if (!branch) throw new CarrierRefused(`${NAME} has no branch ${f.branch} in ${place.name}.`);
  const name = f.senderName.trim().toLowerCase();
  const known = senders.filter((s) => REF.test(String(s?.Ref ?? '')));
  const match = name ? known.filter((s) => String(s.Description ?? '').toLowerCase().includes(name)) : known;
  if (match.length !== 1) throw new CarrierRefused(!known.length ? `${NAME}: this account has no sender yet. Sign in there once and complete it.` : `${NAME}: this account has several senders. Enter the name of one: ${known.slice(0, 5).map((s) => carrierText(s.Description, 40)).join('; ')}.`);
  const contacts = (await np(ctx, 'Counterparty', 'getCounterpartyContactPersons', { Ref: match[0].Ref, Page: '1' })).filter((x) => REF.test(String(x?.Ref ?? '')));
  if (!contacts.length) throw new CarrierRefused(`${NAME}: this sender has no contact person yet. Add one in your ${NAME} account.`);
  return {
    cityRef: place.cityRef, branchRef: String(branch.Ref), branchText: carrierText(branch.Description, 120),
    senderRef: String(match[0].Ref), senderText: carrierText(match[0].Description, 80),
    contactRef: String(contacts[0].Ref), contactText: carrierText(contacts[0].Description, 80),
  };
}

/** +380…, 380… or 0… as 380XXXXXXXXX; null for anything else. */
export function uaPhone(v: string): string | null {
  const d = v.replace(/\D/g, '');
  return /^380\d{9}$/.test(d) ? d : /^0\d{9}$/.test(d) ? `38${d}` : null;
}

const volume = (p: ParcelSize) => String(Math.max(0.0004, Math.round((p.lengthCm * p.widthCm * p.heightCm) / 100) / 10_000));
/** dd.mm.yyyy in Ukraine. */
export const npDate = (at: number) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Kyiv', day: '2-digit', month: '2-digit', year: 'numeric' }).format(at).replace(/\//g, '.');
const wholeUnits = (cents: number) => String(Math.max(1, Math.ceil(cents / 100)));

export const novaPoshta: CarrierApi = {
  id: 'nova_poshta', name: NAME, country: 'UA', currency: 'UAH', priceNeedsCity: true, findNeedsNumber: true,
  services: [
    { id: 'branch', label: 'To a branch', to: 'branch', rateKind: 'ship' },
    { id: 'address', label: 'To the door', to: 'address', rateKind: 'ship' },
  ],
  missing({ env, settings }) {
    const s = settings.novaPoshta;
    if (!s.enabled) return `${NAME} is off.`;
    if (!env.NP_API_KEY) return `${NAME} needs its API key (Settings → Notifications).`;
    return [s.cityRef, s.branchRef, s.senderRef, s.contactRef].every((x) => REF.test(x)) && uaPhone(s.phone) ? null : `${NAME} needs its sender details.`;
  },

  async quote(ctx, q) {
    const to = await findSettlement(ctx, q.city);
    const data = await np(ctx, 'InternetDocument', 'getDocumentPrice', {
      CitySender: ctx.settings.novaPoshta.cityRef, CityRecipient: to.cityRef, Weight: kg(q.parcel.weightG), ServiceType: SERVICE_TYPE[q.service],
      Cost: wholeUnits(q.valueCents), CargoType: 'Cargo', SeatsAmount: '1',
      OptionsSeat: [{ weight: Number(kg(q.parcel.weightG)), volumetricWidth: q.parcel.widthCm, volumetricLength: q.parcel.lengthCm, volumetricHeight: q.parcel.heightCm }],
    });
    const cents = priceCents(data[0]?.Cost);
    if (cents === null) throw new CarrierUnsure(`${NAME} gave no price.`);
    return cents;
  },

  async createLabel(ctx, r: LabelRequest): Promise<LabelResult> {
    const s = ctx.settings.novaPoshta;
    const phone = uaPhone(r.to.phone), from = uaPhone(s.phone);
    if (!phone || !from) throw new CarrierRefused(`${NAME} needs the recipient’s Ukrainian phone number, like 0501234567.`);
    if (!r.to.name.trim()) throw new CarrierRefused('Enter the recipient’s name.');
    const toBranch = r.service === 'branch';
    if (toBranch && !/^\d{1,5}$/.test(r.to.point)) throw new CarrierRefused('Enter the branch number, like 12.');
    if (!toBranch && (!r.to.street.trim() || !r.to.building.trim())) throw new CarrierRefused('Enter the street and the building number.');
    let place: Settlement;
    try { place = await findSettlement(ctx, r.to.city, r.to.region); }
    catch (e) {
      // Only a lookup so far: whatever went wrong, no waybill exists.
      if (e instanceof CarrierUnsure) throw new CarrierRefused(`${e.message} Nothing was made: try again.`);
      throw e;
    }
    const data = await np(ctx, 'InternetDocument', 'save', {
      NewAddress: '1', PayerType: 'Sender', PaymentMethod: s.payment, DateTime: npDate(Date.now()), CargoType: 'Cargo',
      VolumeGeneral: volume(r.parcel), Weight: kg(r.parcel.weightG), ServiceType: SERVICE_TYPE[r.service], SeatsAmount: '1',
      Description: r.description, Cost: wholeUnits(r.valueCents),
      CitySender: s.cityRef, Sender: s.senderRef, SenderAddress: s.branchRef, ContactSender: s.contactRef, SendersPhone: from,
      RecipientCityName: place.name, RecipientArea: place.area, RecipientAreaRegions: place.region, SettlementType: place.type,
      RecipientAddressName: toBranch ? r.to.point : r.to.street.trim(), RecipientHouse: toBranch ? '' : r.to.building.trim(), RecipientFlat: toBranch ? '' : r.to.flat.trim(),
      RecipientName: r.to.name.trim(), RecipientType: 'PrivatePerson', RecipientsPhone: phone,
      // Shown as the client's order number in the business account, so staff can find a waybill whose answer was lost.
      InfoRegClientBarcodes: String(r.labelId),
    }, 25_000);
    const ref = String(data[0]?.Ref ?? ''), number = String(data[0]?.IntDocNumber ?? '');
    if (!REF.test(ref) || !/^\d{6,20}$/.test(number)) throw new CarrierUnsure(`${NAME} gave no waybill number.`);
    return { ref, tracking: number, costCents: priceCents(data[0]?.CostOnSite) };
  },

  async findLabel(ctx, q) {
    if (!/^\d{6,20}$/.test(q.number)) throw new CarrierRefused('Enter the waybill number from your Nova Poshta account.');
    const data = await np(ctx, 'InternetDocument', 'getDocumentList', { DateTimeFrom: npDate(q.since - 86400_000), DateTimeTo: npDate(Date.now() + 86400_000), GetFullList: '1' });
    const d = data.find((x) => String(x?.IntDocNumber ?? '') === q.number && REF.test(String(x?.Ref ?? '')));
    return d ? { ref: String(d.Ref), tracking: q.number, costCents: priceCents(d.CostOnSite) } : null;
  },

  async getLabelFile(ctx, ref) {
    if (!REF.test(ref)) throw new CarrierRefused('This label has no waybill.');
    const key = encodeURIComponent(ctx.env.NP_API_KEY || '');
    // The API key is part of this address: it is never logged, and callCarrier's errors leave the address out.
    const url = ctx.settings.novaPoshta.format === 'a4' ? `${NP_PRINT}/printDocument/orders[]/${ref}/type/pdf/apiKey/${key}` : `${NP_PRINT}/printMarking100x100/orders[]/${ref}/type/pdf/apiKey/${key}/zebra`;
    const res = await callCarrier(NAME, ctx.fetchImpl, url, {}, ctx.timeoutMs ?? 20_000);
    if (res.status !== 200 || !isPdf(res.bytes)) throw new CarrierUnsure(`${NAME} did not return the label. Try again, or print it from your account.`);
    return res.bytes;
  },

  async cancelLabel(ctx, ref) {
    await np(ctx, 'InternetDocument', 'delete', { DocumentRefs: ref });
  },
};
