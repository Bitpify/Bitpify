// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** What staff change about stock locations (core/locations.ts): the locations themselves, counts at them, and moves. */
import { fillStatement } from '../core/backorders';
import { countryCode } from '../core/countries';
import { htmlCacheBump } from '../core/htmlCacheVersion';
import { loadLocations } from '../core/locations';

export const MAX_LOCATIONS = 20;
export const MAX_LEVEL = 100_000;

/** Sets an item's count at a location, only while it is still `was`. No row changes otherwise. */
export const setLevel = (db: D1Database, slug: string, locationId: number, qty: number, was: number): D1PreparedStatement =>
  db.prepare(
    `INSERT INTO stock_levels (slug, location_id, qty)
       SELECT s.slug, l.id, ?3 FROM stock s, stock_locations l
        WHERE s.slug = ?1 AND l.id = ?2 AND COALESCE((SELECT qty FROM stock_levels WHERE slug = ?1 AND location_id = ?2), 0) = ?4
       ON CONFLICT (slug, location_id) DO UPDATE SET qty = excluded.qty WHERE stock_levels.qty = ?4`,
  ).bind(slug, locationId, qty, was);

/** Moves units between two locations: all of them or none. Returns the units then set aside for waiting backorders, or null when `from` has too few. */
export async function moveStock(db: D1Database, slug: string, from: number, to: number, units: number): Promise<{ filled: number } | null> {
  if (!Number.isInteger(units) || units < 1 || units > MAX_LEVEL || from === to) throw new Error('bad stock move');
  const move = 'INSERT INTO stock_moves (slug, location_id, units) VALUES (?1, ?2, ?3)';
  try {
    const res = await db.batch<{ quantity: number }>([
      db.prepare(move).bind(slug, from, -units),
      db.prepare(move).bind(slug, to, units),
      htmlCacheBump(db),
      fillStatement(db),
    ]);
    return { filled: (res[3].results ?? []).reduce((n, r) => n + r.quantity, 0) };
  } catch (e) {
    if (String(e instanceof Error ? e.message : e).includes('out_of_stock')) return null;
    throw e;
  }
}

export type LocationInput = { name: string; country: string | null; shipsTo: string[]; active: boolean; online: boolean };

/** Staff text for what is wrong with it, or null. */
export function locationError(input: LocationInput): string | null {
  if (!input.name) return 'Give the location a name.';
  if (input.name.length > 80) return 'A name is at most 80 characters.';
  return null;
}

const NO_ONLINE = 'At least one active location must sell online. Turn another one on first.';

async function saving(run: () => Promise<unknown>): Promise<string | null> {
  try { await run(); return null; } catch (e) {
    const m = String(e instanceof Error ? e.message : e);
    if (m.includes('no_online_location')) return NO_ONLINE;
    if (m.includes('too_many_locations')) return `A shop has at most ${MAX_LOCATIONS} locations.`;
    throw e;
  }
}

/** Orders from before this feature know only the country as it was typed. Those still open may take stock again. */
async function countryCodes(db: D1Database): Promise<D1PreparedStatement[]> {
  const { results } = await db.prepare(
    "SELECT DISTINCT buyer_country AS country FROM orders WHERE ship_country IS NULL AND status IN ('reserved', 'awaiting_payment', 'paid', 'expired') LIMIT 500",
  ).all<{ country: string }>();
  return (results ?? []).flatMap(({ country }) => {
    const code = countryCode(country);
    return code ? [db.prepare('UPDATE orders SET ship_country = ?1 WHERE ship_country IS NULL AND buyer_country = ?2').bind(code, country)] : [];
  });
}

/** Adds a location at the end. The first one takes over all the stock there is (a trigger, migrations/0073). Returns staff text on refusal. */
export async function addLocation(db: D1Database, input: LocationInput): Promise<string | null> {
  const bad = locationError(input);
  if (bad) return bad;
  const codes = await countryCodes(db);
  return saving(async () => {
    const res = await db.batch([
      db.prepare(
        `INSERT INTO stock_locations (name, country, ships_to, active, online, position, created_at)
         SELECT ?1, ?2, ?3, ?4, ?5, COALESCE((SELECT MAX(position) FROM stock_locations), 0) + 1, ?6
          WHERE (SELECT COUNT(*) FROM stock_locations) < ${MAX_LOCATIONS} RETURNING id`,
      ).bind(input.name, input.country, input.shipsTo.join(','), input.active ? 1 : 0, input.online ? 1 : 0, Date.now()),
      ...codes,
      htmlCacheBump(db),
      fillStatement(db),
    ]);
    if (!res[0].results.length) throw new Error('too_many_locations');
  });
}

export async function updateLocation(db: D1Database, id: number, input: LocationInput): Promise<string | null> {
  const bad = locationError(input);
  if (bad) return bad;
  const codes = await countryCodes(db);
  return saving(() => db.batch([
    db.prepare('UPDATE stock_locations SET name = ?2, country = ?3, ships_to = ?4, active = ?5, online = ?6 WHERE id = ?1')
      .bind(id, input.name, input.country, input.shipsTo.join(','), input.active ? 1 : 0, input.online ? 1 : 0),
    ...codes,
    htmlCacheBump(db),
    // Its stock may now be on sale, or reach more buyers: orders already waiting come first.
    fillStatement(db),
  ]));
}

/** Swaps a location with the one above or below it. */
export async function reorderLocation(db: D1Database, id: number, up: boolean): Promise<void> {
  const ids = (await loadLocations(db)).map((l) => l.id);
  const at = ids.indexOf(id);
  const other = at + (up ? -1 : 1);
  if (at < 0 || other < 0 || other >= ids.length) return;
  [ids[at], ids[other]] = [ids[other], ids[at]];
  await db.batch(ids.map((x, position) => db.prepare('UPDATE stock_locations SET position = ?2 WHERE id = ?1').bind(x, position)));
}

export type LevelEdit = { slug: string; locationId: number; was: number; qty: number };

/**
 * The counts changed on the inventory page: fields `lv_<location>_<key>`, each with the count the page showed in
 * `was_lv_...`. A field without a valid pair is ignored, as is one that did not change.
 */
export function levelEdits(form: Record<string, unknown>, locations: readonly { id: number }[], known: ReadonlySet<string>): LevelEdit[] {
  const ids = new Set(locations.map((l) => l.id));
  const count = (v: unknown) => (typeof v === 'string' && /^\d{1,6}$/.test(v.trim()) && Number(v) <= MAX_LEVEL ? Number(v) : null);
  const out: LevelEdit[] = [];
  for (const [k, v] of Object.entries(form)) {
    const m = /^lv_(\d+)_(.+)$/.exec(k);
    if (!m || !ids.has(Number(m[1])) || !known.has(m[2])) continue;
    const qty = count(v), was = count(form[`was_${k}`]);
    if (qty === null || was === null || qty === was) continue;
    out.push({ slug: m[2], locationId: Number(m[1]), was, qty });
  }
  return out;
}
