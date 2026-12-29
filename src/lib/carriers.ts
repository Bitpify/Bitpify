// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Live parcel tracking providers. A carrier id from store.config.ts that has a
 * provider here gets its status refreshed automatically (cron, the admin's
 * "Refresh tracking" and the buyer's order page) and its delivery recorded.
 * Any other carrier keeps its tracking number and link only.
 *
 * Every provider takes `fetchImpl`, so tests run without the network, and
 * talks only to its carrier's fixed https endpoint.
 */
import type { Env } from '../types';
import { dhlExpressCall } from './parcels/dhlexpress';
import { fedexCall } from './parcels/fedex';
import { CarrierNotFound } from './parcels/rest';
import { upsCall } from './parcels/ups';
import { NP_DELIVERED, NP_ENDPOINT, NP_RETURNED, npTrack } from './novaposhta';

export interface TrackResult {
  number: string;
  /** Human-readable status for the admin and the buyer. */
  status: string;
  /** The carrier's own status code; a change of it is recorded on the order. */
  code: string;
  delivered: boolean;
  returned: boolean;
  /** Expected delivery date, when the carrier says. */
  scheduled?: string;
}
export interface TrackDoc { number: string; phone?: string }

export interface Provider {
  id: string;
  name: string;
  /** Whether the Worker has what this carrier needs (a key, or nothing). */
  configured(env: Env): boolean;
  /** Most parcels refreshed per run (carriers with a daily quota). */
  maxPerRun: number;
  /** Don't ask again about the same parcel sooner than this. */
  minAgeMs: number;
  /** Pause between two calls, for carriers that limit the call rate. */
  spacingMs: number;
  track(env: Env, docs: TrackDoc[], fetchImpl: typeof fetch): Promise<TrackResult[]>;
}

const HOUR = 3600_000;
const words = (s: string) => { const t = s.replace(/[_-]+/g, ' ').trim(); return t ? t[0].toUpperCase() + t.slice(1) : ''; };
const clean = (s: unknown, max = 160) => String(s ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);

/** The buyer's order page can wait for this. */
const ASK_MS = 8000;
const TRACKING_NUMBER = /^[A-Za-z0-9]{8,40}$/;
/** The answer, or null for a number the carrier doesn't know (yet). */
const known = (p: Promise<any>) => p.catch((e) => { if (e instanceof CarrierNotFound) return null; throw e; });

// ── Nova Poshta ─────────────────────────────────────────────────────────
const novaPoshta: Provider = {
  id: 'nova_poshta', name: 'Nova Poshta', maxPerRun: 100, minAgeMs: HOUR, spacingMs: 0,
  configured: (env) => !!env.NP_API_KEY,
  async track(env, docs) {
    const res = await npTrack(env, docs, env.NP_ENDPOINT || NP_ENDPOINT);
    return res.map((s) => ({
      number: s.number, status: s.status, code: s.code,
      delivered: NP_DELIVERED.has(s.code), returned: NP_RETURNED.has(s.code), scheduled: s.scheduled,
    }));
  },
};

// ── DHL (Shipment Tracking – Unified API) ───────────────────────────────
// GET https://api-eu.dhl.com/track/shipments?trackingNumber=… with the DHL-API-Key
// header. statusCode is one of pre-transit, transit, delivered, failure, unknown.
// A new key allows 250 calls a day and one call every 5 seconds.
export const DHL_ENDPOINT = 'https://api-eu.dhl.com/track/shipments';
const dhl: Provider = {
  id: 'dhl', name: 'DHL', maxPerRun: 3, minAgeMs: 3 * HOUR, spacingMs: 5200,
  configured: (env) => !!env.DHL_API_KEY,
  async track(env, docs, fetchImpl) {
    const out: TrackResult[] = [];
    for (const d of docs) {
      const r = await fetchImpl(`${DHL_ENDPOINT}?trackingNumber=${encodeURIComponent(d.number)}`, { headers: { 'DHL-API-Key': env.DHL_API_KEY || '', accept: 'application/json' } });
      if (r.status === 404) continue; // not known to DHL (yet)
      if (!r.ok) throw new Error(`parcel tracking ${r.status}`);
      const j = (await r.json()) as { shipments?: { id?: string; status?: { statusCode?: string; status?: string; description?: string }; estimatedTimeOfDelivery?: string }[] };
      const sh = j.shipments?.[0];
      if (!sh?.status) continue;
      const code = clean(sh.status.statusCode, 40);
      out.push({
        number: d.number, code,
        status: clean(sh.status.status || sh.status.description) || words(code),
        delivered: code === 'delivered', returned: false,
        scheduled: sh.estimatedTimeOfDelivery ? clean(sh.estimatedTimeOfDelivery, 10) : undefined,
      });
    }
    return out;
  },
};

// ── DHL Express (MyDHL API, else the DHL key above) ─────────────────────
// GET /tracking?shipmentTrackingNumber=…: the last event's typeCode is OK once it is delivered. Without MyDHL keys the
// parcel is looked up like any other DHL one. That key's 250 calls a day are shared, so fewer parcels a run.
const dhlExpress: Provider = {
  id: 'dhl_express', name: 'DHL Express', maxPerRun: 2, minAgeMs: 3 * HOUR, spacingMs: 5200,
  configured: (env) => !!(env.DHL_EXPRESS_USER && env.DHL_EXPRESS_PASSWORD) || dhl.configured(env),
  async track(env, docs, fetchImpl) {
    if (!env.DHL_EXPRESS_USER || !env.DHL_EXPRESS_PASSWORD) return dhl.track(env, docs, fetchImpl);
    const out: TrackResult[] = [];
    for (const d of docs) {
      if (!TRACKING_NUMBER.test(d.number)) continue;
      const j = await known(dhlExpressCall({ env, fetchImpl, timeoutMs: ASK_MS }, 'GET', '/tracking', { shipmentTrackingNumber: d.number, trackingView: 'last-checkpoint', levelOfDetail: 'shipment' }));
      const events = j?.shipments?.[0]?.events;
      const last = Array.isArray(events) ? events.reduce((a: any, b: any) => (!a || `${b?.date}T${b?.time}` >= `${a.date}T${a.time}` ? b : a), null) : null;
      const code = clean(last?.typeCode, 40);
      if (code) out.push({ number: d.number, code, status: clean(last.description) || code, delivered: code === 'OK', returned: false });
    }
    return out;
  },
};

// ── DHL Parcel Germany ──────────────────────────────────────────────────
// Looked up with the DHL key, like any other DHL parcel, and out of the same 250 calls a day.
const dhlPaket: Provider = { ...dhl, id: 'dhl_paket', name: 'DHL Parcel Germany', maxPerRun: 2 };

// ── FedEx (Track API) ───────────────────────────────────────────────────
// POST /track/v1/trackingnumbers with up to 30 numbers. latestStatusDetail.code: DL delivered, RS returned to the shipper.
const fedex: Provider = {
  id: 'fedex', name: 'FedEx', maxPerRun: 30, minAgeMs: HOUR, spacingMs: 0,
  configured: (env) => !!(env.FEDEX_CLIENT_ID && env.FEDEX_CLIENT_SECRET),
  async track(env, docs, fetchImpl) {
    const numbers = docs.map((d) => d.number).filter((n) => TRACKING_NUMBER.test(n)).slice(0, 30);
    if (!numbers.length) return [];
    const j = await fedexCall({ env, fetchImpl, timeoutMs: ASK_MS }, 'POST', '/track/v1/trackingnumbers', { includeDetailedScans: false, trackingInfo: numbers.map((n) => ({ trackingNumberInfo: { trackingNumber: n } })) });
    const out: TrackResult[] = [];
    for (const r of Array.isArray(j?.output?.completeTrackResults) ? j.output.completeTrackResults : []) {
      const t = (Array.isArray(r?.trackResults) ? r.trackResults : []).find((x: any) => !x?.error && x?.latestStatusDetail);
      const code = clean(t?.latestStatusDetail?.code, 40);
      if (!code) continue;
      const due = (Array.isArray(t.dateAndTimes) ? t.dateAndTimes : []).find((x: any) => x?.type === 'ESTIMATED_DELIVERY')?.dateTime;
      out.push({ number: String(r.trackingNumber ?? ''), code, status: clean(t.latestStatusDetail.statusByLocale || t.latestStatusDetail.description) || code, delivered: code === 'DL', returned: code === 'RS', scheduled: due ? clean(due, 10) : undefined });
    }
    return out;
  },
};

// ── UPS (Tracking API) ──────────────────────────────────────────────────
// GET /api/track/v1/details/<number>. A deliveryDate of type DEL is the day it was delivered; SDD and RDD are planned days.
const ups: Provider = {
  id: 'ups', name: 'UPS', maxPerRun: 20, minAgeMs: HOUR, spacingMs: 0,
  configured: (env) => !!(env.UPS_CLIENT_ID && env.UPS_CLIENT_SECRET),
  async track(env, docs, fetchImpl) {
    const out: TrackResult[] = [];
    for (const d of docs) {
      if (!TRACKING_NUMBER.test(d.number)) continue;
      const j = await known(upsCall({ env, fetchImpl, timeoutMs: ASK_MS }, 'GET', `/track/v1/details/${encodeURIComponent(d.number)}?locale=en_US`));
      const p = j?.trackResponse?.shipment?.[0]?.package?.[0];
      const s = p?.activity?.[0]?.status;
      const code = clean(s?.statusCode || s?.code, 40);
      if (!code) continue;
      const dates: any[] = Array.isArray(p.deliveryDate) ? p.deliveryDate : [];
      const due = dates.find((x) => x?.type === 'RDD' || x?.type === 'SDD')?.date;
      out.push({ number: d.number, code, status: clean(s.description) || code, delivered: dates.some((x) => x?.type === 'DEL' && x.date), returned: false, scheduled: /^\d{8}$/.test(String(due)) ? String(due).replace(/^(\d{4})(\d\d)(\d\d)$/, '$1-$2-$3') : undefined });
    }
    return out;
  },
};

// ── InPost (ShipX public tracking: no key) ──────────────────────────────
// GET https://api-shipx-pl.easypack24.net/v1/tracking/<number>. `status` is a
// status name such as dispatched_by_sender, ready_to_pickup, delivered,
// picked_up or returned_to_sender. For a parcel locker, "delivered" means it
// is waiting in the locker and "picked_up" is the real end; a courier
// parcel ends at "delivered".
export const INPOST_ENDPOINT = 'https://api-shipx-pl.easypack24.net/v1/tracking';
const inpost: Provider = {
  id: 'inpost', name: 'InPost', maxPerRun: 20, minAgeMs: HOUR, spacingMs: 0,
  configured: () => true,
  async track(_env, docs, fetchImpl) {
    const out: TrackResult[] = [];
    for (const d of docs) {
      if (!/^[A-Za-z0-9]{8,40}$/.test(d.number)) continue;
      const r = await fetchImpl(`${INPOST_ENDPOINT}/${encodeURIComponent(d.number)}`, { headers: { accept: 'application/json' } });
      if (r.status === 404 || r.status === 400) continue; // unknown number
      if (!r.ok) throw new Error(`parcel tracking ${r.status}`);
      const j = (await r.json()) as { status?: string; type?: string; service?: string };
      const code = clean(j.status, 60);
      if (!code) continue;
      const courier = /courier/.test(`${j.type ?? ''} ${j.service ?? ''}`);
      out.push({
        number: d.number, code, status: words(code),
        delivered: code === 'picked_up' || (courier && code === 'delivered'),
        returned: code === 'returned_to_sender',
      });
    }
    return out;
  },
};

// ── Ukrposhta (status tracking; needs the contract's StatusTracking bearer) ──
// POST https://www.ukrposhta.ua/status-tracking/0.0.1/statuses/last?lang=en
// with a JSON array of up to 100 barcodes. `event` 41000 = final delivery,
// 31200 = returning to the sender.
export const UKRPOSHTA_ENDPOINT = 'https://www.ukrposhta.ua/status-tracking/0.0.1/statuses/last?lang=en';
const ukrposhta: Provider = {
  id: 'ukrposhta', name: 'Ukrposhta', maxPerRun: 100, minAgeMs: HOUR, spacingMs: 0,
  configured: (env) => !!env.UKRPOSHTA_BEARER,
  async track(env, docs, fetchImpl) {
    const r = await fetchImpl(UKRPOSHTA_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', accept: 'application/json', Authorization: `Bearer ${env.UKRPOSHTA_BEARER || ''}` },
      body: JSON.stringify(docs.slice(0, 100).map((d) => d.number)),
    });
    if (!r.ok) throw new Error(`parcel tracking ${r.status}`);
    const j = (await r.json()) as { barcode?: string; event?: string | number; eventName?: string; name?: string }[];
    if (!Array.isArray(j)) throw new Error('parcel tracking: unexpected answer');
    return j.filter((s) => s && s.barcode && s.event !== undefined && s.event !== null).map((s) => {
      const code = String(s.event);
      return {
        number: String(s.barcode), code,
        status: clean(s.eventName || s.name) || `Status ${code}`,
        delivered: code === '41000', returned: code === '31200',
      };
    });
  },
};

export const PROVIDERS: Readonly<Record<string, Provider>> = Object.fromEntries([novaPoshta, dhl, dhlExpress, dhlPaket, fedex, ups, inpost, ukrposhta].map((p) => [p.id, p]));
export const providerFor = (carrier: string | null | undefined): Provider | null => (carrier && Object.hasOwn(PROVIDERS, carrier) ? PROVIDERS[carrier] : null);
