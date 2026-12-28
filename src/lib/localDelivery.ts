// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Local delivery at checkout (core/localDelivery.ts). The preview and the order both pass their zones through
 * `withLocalRates`, which says for each local rate whether the buyer's postal code is in its area and which times are
 * open. Code that doesn't call it (subscription renewals, staff orders, exchanges) never gets a local rate.
 */
import { countryCode } from '../core/countries';
import { inArea, openTimes } from '../core/localDelivery';
import { SHOP_TZ } from '../core/store';
import { zoneFor, type Zone } from '../core/shipping';

/** Orders per time (core/localDelivery.ts timeKey), for a rate's days from `day` on. What was cancelled or ran out frees its place. */
export async function takenTimes(db: D1Database, rateId: number, day: string): Promise<Map<string, number>> {
  const { results } = await db.prepare(`SELECT local_delivery AS time, COUNT(*) AS n FROM orders
     WHERE local_delivery >= ?2 AND shipping_rate_id = ?1 AND status NOT IN ('cancelled', 'expired') GROUP BY 1`).bind(rateId, day).all<{ time: string; n: number }>();
  return new Map(results.map((r) => [r.time, r.n]));
}

export async function withLocalRates(db: D1Database, zones: Zone[], q: { country: string; postalCode: string }, now = Date.now()): Promise<Zone[]> {
  const zone = zones.length ? zoneFor(zones, countryCode(q.country)) : null;
  if (!zone?.rates.some((r) => r.local)) return zones;
  const yesterday = new Date(now - 86_400_000).toISOString().slice(0, 10);
  const rates = await Promise.all(zone.rates.map(async (r) => {
    if (!r.local) return r;
    if (!q.postalCode.trim()) return { ...r, localState: 'ask' as const };
    if (!inArea(r.local.codes, q.postalCode)) return { ...r, localState: 'far' as const };
    if (!r.local.windows.length) return { ...r, localState: [] };
    const times = openTimes(r.local, r.local.windows.some((w) => w.max !== null) ? await takenTimes(db, r.id, yesterday) : new Map(), now, SHOP_TZ);
    return { ...r, localState: times.length ? times : 'full' as const };
  }));
  return zones.map((z) => (z === zone ? { ...z, rates } : z));
}
