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

export const PROVIDERS: Readonly<Record<string, Provider>> = Object.fromEntries([novaPoshta, dhl, inpost, ukrposhta].map((p) => [p.id, p]));
export const providerFor = (carrier: string | null | undefined): Provider | null => (carrier && Object.hasOwn(PROVIDERS, carrier) ? PROVIDERS[carrier] : null);
