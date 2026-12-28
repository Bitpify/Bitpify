// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * DHL Parcel Germany (DHL Paket, Kleinpaket, Warenpost International): labels from an address in Germany, for business
 * customers. Written from DHL's published file "Parcel DE Shipping" 2.2.0 and its page on the sign-in.
 *
 * - One account number (EKP, 10 digits) and two digits per product (Teilnahme) make the billing number.
 * - The API gives no prices, and no way to look a label up by the shop's reference: staff read its number in DHL's portal.
 * - Label and customs papers can be read again only until DHL's day end, so the shop keeps them sealed (files.ts).
 * - In test mode DHL's public sandbox account is used, with the shop's own API key.
 */
import { countryName } from '../../core/countries';
import { fromBase64 } from './files';
import { carrierText, isPdf } from './http';
import { commercialInvoice } from './invoicePdf';
import { askJson, form, money, recipient, withToken, type Recipient, type Why } from './rest';
import { CarrierRefused, CarrierUnsure, type CarrierApi, type CarrierCtx, type Customs, type LabelDoc, type LabelResult, type LabelTo } from './types';

const NAME = 'DHL Parcel Germany';
export const DHL_PAKET_LIVE = 'https://api-eu.dhl.com';
export const DHL_PAKET_TEST = 'https://api-sandbox.dhl.com';
/** Published by DHL for everyone's tests (developer.dhl.com, "Authentication API"); they open nothing real. */
const SANDBOX = { user: 'user-valid', password: 'SandboxPasswort2023!', account: '3333333333' };
const GROUP = 'STANDARD_GRUPPENPROFIL';
const ID = /^[0-9A-Z]{8,50}$/;

/** DHL's product, and the two digits ("Verfahren") that stand for it in a billing number. `test`: the last two of the sandbox. */
const PRODUCTS = {
  national: { code: 'V01PAK', procedure: '01', test: '02', part: 'part' },
  abroad: { code: 'V53WPAK', procedure: '53', test: '01', part: 'partAbroad' },
  small: { code: 'V62KP', procedure: '62', test: '01', part: 'partSmall' },
  goods: { code: 'V66WPI', procedure: '66', test: '01', part: 'partGoods' },
} as const;

/** ISO country codes as DHL writes them, two letters and then its three. Those that are missing DHL does not serve. */
const THREE = new Map('AFAFG AXALA ALALB DZDZA ASASM ADAND AOAGO AIAIA AGATG ARARG AMARM AWABW AUAUS ATAUT AZAZE BSBHS BHBHR BDBGD BBBRB BYBLR BEBEL BZBLZ BJBEN BMBMU BTBTN BOBOL BABIH BWBWA BRBRA VGVGB BNBRN BGBGR BFBFA BIBDI KHKHM CMCMR CACAN CVCPV BQBES KYCYM CFCAF TDTCD CLCHL CNCHN CXCXR CCCCK COCOL KMCOM CDCOD CGCOG CKCOK CRCRI CICIV HRHRV CUCUB CWCUW CYCYP CZCZE DKDNK DJDJI DMDMA DODOM ECECU EGEGY SVSLV GQGNQ ERERI EEEST SZSWZ ETETH FKFLK FOFRO FJFJI FIFIN FRFRA GFGUF PFPYF GAGAB GMGMB GEGEO DEDEU GHGHA GIGIB GRGRC GLGRL GDGRD GPGLP GUGUM GTGTM GGGGY GNGIN GWGNB GYGUY HTHTI HNHND HKHKG HUHUN ISISL ININD IDIDN IRIRN IQIRQ IEIRL IMIMN ILISR ITITA JMJAM JPJPN JEJEY JOJOR KZKAZ KEKEN KIKIR KWKWT KGKGZ LALAO LVLVA LBLBN LSLSO LRLBR LYLBY LILIE LTLTU LULUX MOMAC MGMDG MWMWI MYMYS MVMDV MLMLI MTMLT MHMHL MQMTQ MRMRT MUMUS YTMYT MXMEX FMFSM MDMDA MCMCO MNMNG MEMNE MSMSR MAMAR MZMOZ MMMMR NANAM NRNRU NPNPL NLNLD NCNCL NZNZL NINIC NENER NGNGA NUNIU NFNFK KPPRK MKMKD MPMNP NONOR OMOMN PKPAK PWPLW PSPSE PAPAN PGPNG PYPRY PEPER PHPHL PNPCN PLPOL PTPRT PRPRI QAQAT REREU ROROU RURUS RWRWA BLBLM SHSHN KNKNA LCLCA MFMAF PMSPM VCVCT WSWSM SMSMR STSTP SASAU SNSEN RSSRB SCSYC SLSLE SGSGP SXSXM SKSVK SISVN SBSLB SOSOM ZAZAF KRKOR SSSSD ESESP LKLKA SDSDN SRSUR SJSJM SESWE CHCHE SYSYR TWTWN TJTJK TZTZA THTHA TLTLS TGTGO TKTKL TOTON TTTTO TNTUN TRTUR TMTKM TCTCA TVTUV VIVIR UGUGA UAUKR AEARE GBGBR USUSA UYURY UZUZB VUVUT VAVAT VEVEN VNVNM WFWLF YEYEM ZMZMB ZWZWE'.split(' ').map((x) => [x.slice(0, 2), x.slice(2)]));
function three(code: string): string {
  const c = THREE.get(code);
  if (!c) throw new CarrierRefused(`${NAME} does not deliver to ${countryName(code)}.`);
  return c;
}

const notes = (l: any): string[] => (Array.isArray(l) ? l.slice(0, 3).map((m: any) => m?.validationMessage) : []);
/** What DHL says is wrong: per parcel first, then in general. */
const why: Why = (j) => {
  const item = Array.isArray(j?.items) ? j.items[0] : null, own = [...notes(item?.validationMessages), item?.sstatus?.detail];
  return own.some(Boolean) ? own : [j?.status?.detail ?? j?.detail ?? j?.status?.title ?? j?.title];
};

function call(ctx: CarrierCtx, method: string, path: string, body?: unknown | FormData, ms = 25_000): Promise<any> {
  const host = ctx.test ? DHL_PAKET_TEST : DHL_PAKET_LIVE, limit = ctx.timeoutMs ?? ms, key = ctx.env.DHL_PAKET_KEY || '';
  const who = ctx.test ? SANDBOX : { user: ctx.env.DHL_PAKET_USER || '', password: ctx.env.DHL_PAKET_PASSWORD || '' };
  const signIn = {
    name: NAME, id: `${key}|${who.user}`, fetchImpl: ctx.fetchImpl, ms: Math.min(limit, 10_000), url: `${host}/parcel/de/account/auth/ropc/v1/token`,
    init: { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: form({ grant_type: 'password', username: who.user, password: who.password, client_id: key, client_secret: ctx.env.DHL_PAKET_SECRET || '' }) },
  };
  const upload = body instanceof FormData;
  return withToken(signIn, (token) => askJson({
    name: NAME, fetchImpl: ctx.fetchImpl, url: `${host}/parcel/de/shipping/v2${path}`, ms: limit, why,
    init: { method, headers: { authorization: `Bearer ${token}`, accept: 'application/json', 'accept-language': 'en-US', ...(body === undefined || upload ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: upload ? body : JSON.stringify(body) }) },
  }));
}

export interface Station { kind: 'locker' | 'outlet'; number: number; postNumber: string }
/** "Packstation 118" and a post number, wherever the buyer wrote them. Null for an ordinary address. */
export function stationIn(...parts: (string | null | undefined)[]): Station | null {
  const text = parts.filter(Boolean).join(' ; '), m = /\b(packstation|postfiliale|filiale|paketshop)\D{0,6}(\d{3})\b/i.exec(text);
  if (!m) return null;
  return { kind: m[1].toLowerCase() === 'packstation' ? 'locker' : 'outlet', number: Number(m[2]), postNumber: /(?<!\d)\d{6,10}(?!\d)/.exec(text.replace(m[0], ' '))?.[0] ?? '' };
}
/** What a buyer typed for a locker in one field, "Packstation 118, 10115 Berlin, 1234567", as the fields of the label form. */
export function splitStation(text: string): { street: string; line2: string; postalCode: string; city: string } | null {
  const s = stationIn(text);
  if (!s) return null;
  const place = /(?<!\d)(\d{5})(?!\d)\s*([^\d,;]*)/.exec(text);
  return { street: `${s.kind === 'locker' ? 'Packstation' : 'Postfiliale'} ${s.number}`, line2: s.postNumber ? `Postnummer ${s.postNumber}` : '', postalCode: place?.[1] ?? '', city: place?.[2].trim() ?? '' };
}

const mail = (v: string) => (v.length >= 3 && v.length <= 80 ? { email: v } : {});
/** "US-TX". Puerto Rico is a country of its own for DHL. */
const code = (country: string, state: string) => (state && country !== 'PR' ? { state: `${country}-${state}` } : {});

function consignee(r: LabelTo, to: Recipient) {
  if (to.country === 'DE') {
    if (!/^\d{5}$/.test(to.postalCode)) throw new CarrierRefused('A German postal code has 5 digits.');
    const s = stationIn(r.street, r.line2, r.name);
    if (s) {
      const place = { name: to.name, postalCode: to.postalCode, city: to.city, country: 'DEU' };
      if (s.kind === 'locker') {
        if (!s.postNumber) throw new CarrierRefused('A Packstation needs the recipient’s post number (Postnummer, 6 to 10 digits). Enter it in the second address line.');
        return { ...place, lockerID: s.number, postNumber: s.postNumber };
      }
      if (s.number < 401) throw new CarrierRefused('The number of a post office (Postfiliale) is from 401 to 999.');
      if (!s.postNumber && !to.email) throw new CarrierRefused('A post office needs the recipient’s post number, in the second address line, or their email address.');
      return { ...place, retailID: s.number, ...(s.postNumber ? { postNumber: s.postNumber } : mail(to.email)) };
    }
  }
  const [street, more] = to.lines;
  return {
    // Inside Germany only the name lines are sure to be printed; abroad there is a field for the rest of the address.
    name1: to.name, ...(more ? (to.country === 'DE' ? { name2: more } : { additionalAddressInformation1: more }) : {}),
    addressStreet: street, city: to.city, country: three(to.country), ...(to.postalCode ? { postalCode: to.postalCode } : {}), ...code(to.country, to.state), ...mail(to.email),
    // DHL takes no phone number for a parcel inside Germany.
    ...(to.country !== 'DE' && to.phone ? { phone: to.phone.slice(0, 20) } : {}),
  };
}

/** The customs part of the request, and its rules. */
function declaration(c: Customs, country: string, number: string, batch: string) {
  const usa = country === 'US' || country === 'PR';
  if (usa && c.dutiesBy !== 'shop') throw new CarrierRefused('For the USA, DHL takes parcels only when the shop pays the import duties (DDP). Pick that under Import duties and taxes.');
  if (usa) for (const l of c.lines) if (![8, 10].includes(l.hsCode.length)) throw new CarrierRefused(`For the USA, DHL needs an HS code of 8 or 10 digits for “${l.description}”. Change it on the product page.`);
  const value = (cents: number) => ({ currency: c.currency, value: money(cents) });
  return {
    invoiceNo: number, exportType: { sale: 'COMMERCIAL_GOODS', gift: 'PRESENT', sample: 'COMMERCIAL_SAMPLE' }[c.reason], postalCharges: value(c.postageCents), ...(batch ? { invoiceUsCustoms: batch } : {}),
    items: c.lines.map((l) => ({ itemDescription: l.description, countryOfOrigin: three(l.origin), hsCode: l.hsCode.slice(0, 10), packagedQuantity: l.quantity, itemValue: value(l.unitCents), itemWeight: { uom: 'g', value: l.weightG } })),
  };
}

/** The answer for one parcel. An error inside a good answer means that nothing was made. */
function answer(j: any, invoice: Uint8Array | null): LabelResult {
  const item = Array.isArray(j?.items) ? j.items[0] : null, ref = String(item?.shipmentNo ?? ''), state = Number(item?.sstatus?.status ?? item?.sstatus?.statusCode ?? 0);
  if (state >= 400 && state < 500) throw new CarrierRefused(`${NAME}: ${carrierText(why(j).filter(Boolean).join('; ')) || 'refused'}`);
  if (!ID.test(ref)) throw new CarrierUnsure(`${NAME} gave no shipment number.`);
  const files: LabelDoc[] = [];
  for (const [doc, kind] of [[item.label, 'label'], [item.customsDoc, 'customs']] as const) {
    const bytes = fromBase64(doc?.b64);
    if (bytes && isPdf(bytes)) files.push({ kind, mime: 'application/pdf', bytes });
  }
  if (invoice) files.push({ kind: 'invoice', mime: 'application/pdf', bytes: invoice });
  const said = carrierText(notes(item.validationMessages).filter(Boolean).join('; '), 200);
  return { ref, tracking: ref, costCents: null, files, ...(said ? { note: said } : {}) };
}
const print = (ctx: CarrierCtx) => `includeDocs=include&docFormat=PDF&printFormat=${ctx.settings.dhlPaket.format === 'a4' ? 'A4' : '910-300-400'}`;

export const dhlPaket: CarrierApi = {
  id: 'dhl_paket', name: NAME, country: '', currency: '', priceNeedsCity: false, fileOnce: true, findNeedsNumber: true, phoneOptional: true, askEmail: true, ownInvoice: true,
  services: [
    { id: 'paket', label: 'DHL Paket', to: 'address', rateKind: 'ship' },
    { id: 'premium', label: 'DHL Paket International, Premium', to: 'address', rateKind: 'ship' },
    { id: 'kleinpaket', label: 'DHL Kleinpaket, inside Germany, up to 1 kg and 35 × 25 × 8 cm', to: 'address', rateKind: 'ship' },
    { id: 'warenpost', label: 'Warenpost International, abroad, up to 1 kg', to: 'address', rateKind: 'ship' },
  ],
  testMode: (s) => s.dhlPaket.test,
  missing({ env, settings }) {
    const a = settings.dhlPaket, s = settings.sender;
    if (!a.enabled) return `${NAME} is off.`;
    if (!env.DHL_PAKET_KEY || !env.DHL_PAKET_SECRET) return `${NAME} needs its API key and secret (Settings → Notifications).`;
    if (!a.test && (!env.DHL_PAKET_USER || !env.DHL_PAKET_PASSWORD)) return `${NAME} needs the user name and password of your business customer portal (Settings → Notifications).`;
    if (!a.test && !/^\d{10}$/.test(a.account)) return `${NAME} needs your customer number (EKP), 10 digits.`;
    if (![a.part, a.partAbroad, a.partSmall, a.partGoods].every((p) => /^[0-9A-Za-z]{2}$/.test(p))) return `${NAME} needs two characters for each participation number (Teilnahme), such as 01.`;
    if (!s.company || !s.line1 || !s.city || s.country !== 'DE' || !/^\d{5}$/.test(s.postalCode)) return `${NAME} needs a sender address in Germany, with a 5-digit postal code.`;
    return null;
  },

  async createLabel(ctx, r) {
    const s = ctx.settings.sender, a = ctx.settings.dhlPaket, c = r.customs, p = r.parcel;
    const to = recipient(NAME, r.to, { line: 50, lines: 2, city: 40, name: 50, phoneOptional: true }), home = to.country === 'DE';
    if (r.service === 'kleinpaket') {
      if (!home) throw new CarrierRefused('DHL Kleinpaket goes inside Germany only. Pick DHL Paket or Warenpost International.');
      const [h, w, l] = [p.heightCm, p.widthCm, p.lengthCm].sort((x, y) => x - y);
      if (p.weightG > 1000 || l > 35 || w > 25 || h > 8) throw new CarrierRefused('This parcel is too heavy or too large for DHL Kleinpaket (up to 1 kg and 35 × 25 × 8 cm). Pick DHL Paket.');
    }
    if (r.service === 'warenpost') {
      if (home) throw new CarrierRefused('Warenpost International goes abroad only. Pick DHL Paket or DHL Kleinpaket.');
      if (p.weightG > 1000) throw new CarrierRefused('Warenpost International takes up to 1 kg. Pick DHL Paket.');
    }
    if (p.weightG > 31_500) throw new CarrierRefused('DHL Paket takes up to 31.5 kg.');
    const kind = r.service === 'kleinpaket' ? PRODUCTS.small : r.service === 'warenpost' ? PRODUCTS.goods : home ? PRODUCTS.national : PRODUCTS.abroad;
    const target = consignee(r.to, to), usa = to.country === 'US' || to.country === 'PR';
    // DHL makes the customs declaration, not the invoice. The shop's own is kept with the label, and the USA wants it beforehand.
    const invoice = c ? commercialInvoice({
      number: r.reference, date: new Date().toISOString().slice(0, 10), customs: c, weightG: p.weightG,
      from: { lines: [s.company, s.name, s.line1, s.line2, `${s.postalCode} ${s.city}`, s.phone, s.email], country: 'DE' },
      to: { lines: [to.name, ...to.lines, [to.city, to.state, to.postalCode].filter(Boolean).join(' '), to.phone], country: to.country },
    }) : null;
    // Checked before anything is sent.
    if (c) declaration(c, to.country, r.reference, '');
    let batch = '';
    if (invoice && usa) {
      const doc = new FormData();
      doc.append('documents[0].documentType', 'Invoice');
      doc.append('documents[0].userDefinedReference', r.reference);
      doc.append('documents[0].data', new Blob([invoice as Uint8Array<ArrayBuffer>], { type: 'application/pdf' }), `${r.reference}.pdf`);
      try { batch = String((await call(ctx, 'POST', '/customs-documents', doc))?.batchId ?? ''); } catch (e) {
        // Only a file was sent: no parcel can have been made.
        throw e instanceof CarrierUnsure ? new CarrierRefused(`${NAME} did not take the customs invoice, so no label was made. Try again.`) : e;
      }
      if (!/^[0-9a-f-]{36}$/i.test(batch)) throw new CarrierRefused(`${NAME} did not take the customs invoice, so no label was made.`);
    }
    const j = await call(ctx, 'POST', `/orders?${print(ctx)}`, {
      profile: GROUP,
      shipments: [{
        product: kind.code, billingNumber: ctx.test ? `${SANDBOX.account}${kind.procedure}${kind.test}` : `${a.account}${kind.procedure}${a[kind.part]}`, refNo: r.reference,
        shipper: { name1: s.company, ...(s.name && s.name !== s.company ? { name2: s.name } : {}), ...(s.line2 ? { name3: s.line2 } : {}), addressStreet: s.line1, postalCode: s.postalCode, city: s.city, country: 'DEU', ...mail(s.email) },
        consignee: target,
        details: { dim: { uom: 'cm', height: p.heightCm, length: p.lengthCm, width: p.widthCm }, weight: { uom: 'g', value: p.weightG } },
        ...(home ? {} : { services: { endorsement: 'RETURN', ...(r.service === 'premium' ? { premium: true } : {}), ...(c?.dutiesBy === 'shop' ? { postalDeliveryDutyPaid: true } : {}) } }),
        ...(c ? { customs: declaration(c, to.country, r.reference, batch) } : {}),
      }],
    });
    return answer(j, invoice);
  },

  async findLabel(ctx, q) {
    const number = q.number.toUpperCase();
    if (!ID.test(number)) throw new CarrierRefused('Enter the shipment number from DHL’s portal, only digits and letters.');
    const j = await call(ctx, 'GET', `/orders?shipment=${number}&${print(ctx)}`), item = Array.isArray(j?.items) ? j.items[0] : null;
    // Every label is made with a reference. Without the same one, this may be another order's parcel.
    if (item?.shipmentRefNo && item.shipmentRefNo !== q.reference) throw new CarrierRefused(`That shipment has another reference (${carrierText(item.shipmentRefNo, 40)}).`);
    if (item && !item.shipmentRefNo) throw new CarrierRefused('DHL does not say which order that shipment belongs to. Print its label in DHL’s portal, close this one here and enter the number on the order.');
    return answer(j, null);
  },

  async cancelLabel(ctx, ref) {
    const j = await call(ctx, 'DELETE', `/orders?profile=${GROUP}&shipment=${encodeURIComponent(ref)}`), state = Number(j?.items?.[0]?.sstatus?.status ?? j?.status?.status ?? 0);
    if (state >= 400) throw new CarrierRefused(`${NAME}: ${carrierText(why(j).filter(Boolean).join('; ')) || 'not cancelled'}. After DHL’s day end a label can’t be cancelled any more.`);
  },
};
