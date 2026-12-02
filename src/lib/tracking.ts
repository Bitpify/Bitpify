// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import type { Env, OrderView } from '../types';
import { providerFor, type Provider } from './carriers';
import { addEvent, getOrder, updateMeta } from './orders';
import { now } from './util';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** A shipped, undelivered order whose carrier has live tracking. */
const trackable = (o: OrderView) => o.status === 'shipped' && !!providerFor(o.tracking_carrier) && !!o.tracking_number && !o.delivered_at;

/** Whether a carrier id has live tracking (for the admin's buttons). */
export const hasLiveTracking = (carrier: string | null | undefined) => !!providerFor(carrier);

/**
 * Refreshes live parcel status for shipped orders and records delivery.
 * Orders are grouped by carrier; a carrier with a quota is asked about at
 * most `maxPerRun` parcels, the least recently checked first.
 */
export async function refreshTracking(env: Env, orders: OrderView[], fetchImpl: typeof fetch = fetch): Promise<number> {
  const groups = new Map<Provider, OrderView[]>();
  for (const o of orders.filter(trackable)) {
    const p = providerFor(o.tracking_carrier)!;
    if (!p.configured(env)) continue;
    groups.set(p, [...(groups.get(p) ?? []), o]);
  }
  let changed = 0;
  for (const [p, all] of groups) {
    const list = [...all].sort((a, b) => (a.tracking_checked_at ?? 0) - (b.tracking_checked_at ?? 0)).slice(0, p.maxPerRun);
    try {
      let results;
      if (p.spacingMs) {
        // One call at a time, spaced for the carrier's rate limit.
        results = [];
        for (let i = 0; i < list.length; i++) {
          if (i) await sleep(p.spacingMs);
          results.push(...(await p.track(env, [{ number: list[i].tracking_number!, phone: list[i].buyer_phone ?? '' }], fetchImpl)));
        }
      } else {
        results = await p.track(env, list.map((o) => ({ number: o.tracking_number!, phone: o.buyer_phone ?? '' })), fetchImpl);
      }
      for (const o of list) {
        const s = results.find((r) => r.number === o.tracking_number);
        if (!s) { await updateMeta(env.DB, o.id, { tracking_checked_at: now() }); continue; }
        const status = s.status + (s.scheduled && !s.delivered ? ` · expected ${s.scheduled}` : '');
        await updateMeta(env.DB, o.id, {
          tracking_status: status, tracking_code: s.code, tracking_checked_at: now(),
          ...(s.delivered ? { delivered_at: now() } : {}),
        });
        if (s.code !== o.tracking_code) {
          changed++;
          await addEvent(env.DB, o.id, 'fulfillment', `Tracking: ${s.status}${s.returned ? ' (refused / returning)' : ''}`);
        }
      }
    } catch (e) {
      console.error('tracking refresh failed', p.id, e instanceof Error ? e.name : 'Error');
      for (const o of list) await updateMeta(env.DB, o.id, { tracking_checked_at: now() });
    }
  }
  return changed;
}

export async function maybeRefreshTracking(env: Env, o: OrderView, maxAgeMs = 3600_000): Promise<OrderView> {
  if (!trackable(o)) return o;
  const p = providerFor(o.tracking_carrier)!;
  if (!p.configured(env)) return o;
  if (o.tracking_checked_at && now() - o.tracking_checked_at < Math.max(maxAgeMs, p.minAgeMs)) return o;
  await refreshTracking(env, [o]);
  return (await getOrder(env.DB, o.id)) ?? o;
}
