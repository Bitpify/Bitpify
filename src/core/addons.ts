// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Product add-ons (migrations/0081): something the buyer adds to an item without it being another variant. Engraving
 * text, a gift box, a certificate; each free or at a price. They have no stock of their own.
 *
 * - The product says what can be added (`Addon`). The buyer's answers are `Picks`; the browser never sends a price.
 * - `resolvePicks` turns answers into what the order records, or says what is wrong. It reads the product's own names,
 *   not a translation, so an order reads the same whatever language it was placed in.
 * - An order line keeps the product's price in line_cents and adds addon_cents. Discounts and price rules lower the
 *   product's price only, never an add-on.
 * - What a buyer typed is buyer data: sealed, never in a webhook, the API or a log.
 */

export type AddonKind = 'text' | 'choice' | 'check';
export const ADDON_KINDS: readonly AddonKind[] = ['text', 'choice', 'check'];
export type AddonChoice = { id: string; label: string; price: number };
export type Addon = {
  id: string;
  kind: AddonKind;
  name: string;
  /** Shown under the field; '' for none. */
  help: string;
  required: boolean;
  /** For text (when something is typed) and check, in the product's price unit. A choice has a price per option. */
  price: number;
  /** Text: the most characters taken. */
  max: number;
  choices: AddonChoice[];
};

/** One buyer's answers for one unit: text, a choice id, or true. An id the product doesn't have is refused. */
export type Picks = Record<string, string | true>;
/** The same answers for `units` pieces of a line. */
export type LineAddons = { units: number; picks: Picks };
/** One answer as an order records it (order_line_addons.items). `text`: 1 when the buyer typed something. */
export type AddonItem = { id: string; name: string; choice?: string; choiceId?: string; cents: number; text?: 1 };
export type ResolvedAddons = { units: number; unitCents: number; items: AddonItem[]; texts: Record<string, string> };

export const MAX_ADDONS = 10;
export const MAX_ADDON_CHOICES = 30;
export const MAX_ADDON_TEXT = 500;
/** The largest cart or order a browser may send: 20 lines, with room for typed add-ons. */
export const MAX_CART_BYTES = 48_000;
export const ADDON_ID_RE = /^[a-f0-9]{8}$/;

const isPrice = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const plain = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** The add-ons stored on a product. Anything malformed is left out rather than sold wrongly. */
export function parseAddons(raw: string | null | undefined): Addon[] {
  let list: unknown;
  try { list = JSON.parse(raw || '[]'); } catch { return []; }
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  return list.flatMap((x): Addon[] => {
    if (!x || typeof x !== 'object') return [];
    const a = x as Record<string, unknown>;
    const name = plain(a.name, 80);
    if (typeof a.id !== 'string' || !ADDON_ID_RE.test(a.id) || seen.has(a.id) || !name || !ADDON_KINDS.includes(a.kind as AddonKind)) return [];
    const kind = a.kind as AddonKind;
    const choices = kind !== 'choice' || !Array.isArray(a.choices) ? [] : (a.choices as unknown[]).flatMap((y): AddonChoice[] => {
      const c = (y ?? {}) as Record<string, unknown>;
      const label = plain(c.label, 80);
      return typeof c.id === 'string' && ADDON_ID_RE.test(c.id) && label && isPrice(c.price) ? [{ id: c.id, label, price: c.price }] : [];
    });
    if (kind === 'choice' && !choices.length) return [];
    seen.add(a.id);
    return [{
      id: a.id, kind, name, help: plain(a.help, 200), required: a.required === true, price: kind !== 'choice' && isPrice(a.price) ? a.price : 0,
      max: kind === 'text' && Number.isInteger(a.max) ? Math.min(MAX_ADDON_TEXT, Math.max(1, a.max as number)) : kind === 'text' ? 100 : 0, choices,
    }];
  }).slice(0, MAX_ADDONS);
}

type Priced = { addonsRaw?: string; priceUnit: 'fiat' | 'btc'; perBtc: number | null };

/** An add-on's price in minor units of the store currency. */
export const addonCents = (p: Pick<Priced, 'priceUnit' | 'perBtc'>, price: number): number =>
  (p.priceUnit === 'btc' ? (p.perBtc ? Math.round((price * p.perBtc) / 1e6) : 0) : price);

/** An add-on as the shop page shows it: priced in minor units of the store currency, and in sats when the product is. */
export type PublicAddon = Pick<Addon, 'id' | 'kind' | 'name' | 'required' | 'max'> & { priceCents: number; priceSats?: number; choices: { id: string; label: string; priceCents: number; priceSats?: number }[] };
export function publicAddons(p: Priced & { addons?: readonly Addon[] }): PublicAddon[] {
  const price = (n: number) => ({ priceCents: addonCents(p, n), ...(p.priceUnit === 'btc' ? { priceSats: n } : {}) });
  return (p.addons ?? []).map(({ id, kind, name, required, max, choices, price: n }) => ({ id, kind, name, required, max, ...price(n), choices: choices.map((c) => ({ id: c.id, label: c.label, ...price(c.price) })) }));
}

export const needsAddons = (p: { addonsRaw?: string }): boolean => parseAddons(p.addonsRaw).some((a) => a.required);

/** Answers from a browser or a saved cart: known shapes only. Null when it isn't one. An empty answer is no answer. */
export function cleanPicks(raw: unknown): Picks | null {
  if (raw == null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) return null;
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > MAX_ADDONS) return null;
  const out: Picks = {};
  for (const [id, v] of entries) {
    if (!ADDON_ID_RE.test(id)) return null;
    if (v === true) { out[id] = true; continue; }
    if (v === false || v == null) continue;
    if (typeof v !== 'string' || v.length > MAX_ADDON_TEXT * 2) return null;
    const text = plain(v, MAX_ADDON_TEXT * 2);
    if (text) out[id] = text;
  }
  // The same answers are the same line, whatever order they came in.
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
}

export const samePicks = (a: Picks, b: Picks): boolean => JSON.stringify(cleanPicks(a)) === JSON.stringify(cleanPicks(b));

/** What these answers add to one unit, or why they can't be ordered (`addon`: the add-on it is about). */
export function resolvePicks(p: Priced, picks: Picks): { ok: true; unitCents: number; items: AddonItem[]; texts: Record<string, string> } | { ok: false; error: string; addon: string } {
  const defs = parseAddons(p.addonsRaw);
  const unknown = Object.keys(picks).find((id) => !defs.some((a) => a.id === id));
  if (unknown) return { ok: false, addon: unknown, error: 'An extra on this item is no longer offered.' };
  const items: AddonItem[] = [];
  const texts: Record<string, string> = {};
  for (const a of defs) {
    const v = picks[a.id];
    if (v === undefined) {
      if (a.required) return { ok: false, addon: a.id, error: `${a.name}: this is required.` };
      continue;
    }
    if (a.kind === 'check') {
      if (v !== true) return { ok: false, addon: a.id, error: `${a.name}: this isn’t offered.` };
      items.push({ id: a.id, name: a.name, cents: addonCents(p, a.price) });
    } else if (a.kind === 'choice') {
      const c = a.choices.find((x) => x.id === v);
      if (!c) return { ok: false, addon: a.id, error: `${a.name}: this choice is no longer offered.` };
      items.push({ id: a.id, name: a.name, choice: c.label, choiceId: c.id, cents: addonCents(p, c.price) });
    } else {
      if (typeof v !== 'string') return { ok: false, addon: a.id, error: `${a.name}: type the text.` };
      // Counted in characters as people see them, so an accent or an emoji is not two.
      if ([...v].length > a.max) return { ok: false, addon: a.id, error: `${a.name}: at most ${a.max} characters.` };
      items.push({ id: a.id, name: a.name, cents: addonCents(p, a.price), text: 1 });
      texts[a.id] = v;
    }
  }
  return { ok: true, items, texts, unitCents: items.reduce((n, i) => n + i.cents, 0) };
}

/**
 * The add-ons of a whole line of `quantity` units. Units no entry covers have none, which is refused when the product
 * requires one. Entries with the same answers are put together.
 */
export function resolveLine(p: Priced & { giftCard?: boolean }, quantity: number, list: readonly LineAddons[]): { ok: true; cents: number; addons: ResolvedAddons[] } | { ok: false; error: string; addon: string } {
  const merged: LineAddons[] = [];
  let covered = 0;
  for (const x of list) {
    if (!Number.isInteger(x.units) || x.units < 1) return { ok: false, addon: '', error: 'Bad quantity.' };
    covered += x.units;
    if (!Object.keys(x.picks).length) { if (needsAddons(p)) return { ...(resolvePicks(p, {}) as { ok: false; error: string; addon: string }) }; continue; }
    const same = merged.find((m) => samePicks(m.picks, x.picks));
    if (same) same.units += x.units; else merged.push({ units: x.units, picks: x.picks });
  }
  if (covered > quantity) return { ok: false, addon: '', error: 'Bad quantity.' };
  if (covered < quantity) { const none = resolvePicks(p, {}); if (!none.ok) return none; }
  if (merged.length && p.giftCard) return { ok: false, addon: '', error: 'A gift card has no extras.' };
  const addons: ResolvedAddons[] = [];
  for (const m of merged) {
    const r = resolvePicks(p, m.picks);
    if (!r.ok) return r;
    addons.push({ units: m.units, unitCents: r.unitCents, items: r.items, texts: r.texts });
  }
  return { ok: true, addons, cents: addons.reduce((n, a) => n + a.units * a.unitCents, 0) };
}

/** Lines of a cart that hold the same item with different answers, as one line per item. `null`: they disagree on `same`. */
export function mergeLines<T extends { slug: string; quantity: number; picks: Picks }>(lines: readonly T[], same: (a: T, b: T) => boolean): (Omit<T, 'picks'> & { addons: LineAddons[] })[] | { clash: string } {
  const out = new Map<string, { first: T; line: Omit<T, 'picks'> & { addons: LineAddons[] } }>();
  for (const l of lines) {
    const { picks, ...rest } = l;
    const had = out.get(l.slug);
    if (!had) { out.set(l.slug, { first: l, line: { ...rest, addons: [{ units: l.quantity, picks }] } }); continue; }
    if (!same(had.first, l) || had.line.addons.some((a) => samePicks(a.picks, picks))) return { clash: l.slug };
    had.line.quantity += l.quantity;
    had.line.addons.push({ units: l.quantity, picks });
  }
  return [...out.values()].map((x) => x.line);
}

// ── On an order ──────────────────────────────────────────────────────────
type D1Database = import('@cloudflare/workers-types').D1Database;
type D1PreparedStatement = import('@cloudflare/workers-types').D1PreparedStatement;

/** One set of answers on an order line. `texts` is null until opened, and stays null once the order's details are erased. */
export type OrderAddons = { n: number; line_slug: string; units: number; unitCents: number; items: AddonItem[]; pii: string | null; texts: Record<string, string> | null };

export const ADDON_TABLE = 'order_line_addons';
/** The row a sealed text belongs to (core/seal.ts rowAad). */
export const addonRowId = (orderId: string, n: number) => `${orderId}:${n}`;

export async function orderAddons(db: D1Database, orderIds: readonly string[]): Promise<Map<string, OrderAddons[]>> {
  const out = new Map<string, OrderAddons[]>();
  if (!orderIds.length) return out;
  const { results } = await db.prepare('SELECT order_id, n, line_slug, units, unit_cents, items, pii FROM order_line_addons WHERE order_id IN (SELECT value FROM json_each(?1)) ORDER BY order_id, n')
    .bind(JSON.stringify(orderIds)).all<{ order_id: string; n: number; line_slug: string; units: number; unit_cents: number; items: string; pii: string | null }>();
  for (const r of results ?? []) {
    out.set(r.order_id, [...(out.get(r.order_id) ?? []), { n: r.n, line_slug: r.line_slug, units: r.units, unitCents: r.unit_cents, items: JSON.parse(r.items) as AddonItem[], pii: r.pii, texts: null }]);
  }
  return out;
}

export const insertAddonRow = (db: D1Database, orderId: string, r: Pick<OrderAddons, 'n' | 'line_slug' | 'units' | 'unitCents' | 'items' | 'pii'>): D1PreparedStatement =>
  db.prepare('INSERT INTO order_line_addons (order_id, n, line_slug, units, unit_cents, items, pii) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)')
    .bind(orderId, r.n, r.line_slug, r.units, r.unitCents, JSON.stringify(r.items), r.pii);

/** Aborts the batch (addon_guard) unless the product still offers exactly the add-ons these prices came from. */
export const addonGuard = (db: D1Database, productSlug: string, p: { addonsRaw?: string; priceUnit: string }): D1PreparedStatement =>
  db.prepare('INSERT INTO addon_guard (sentinel) SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM products WHERE slug = ?1 AND addons = ?2 AND price_unit = ?3)')
    .bind(productSlug, p.addonsRaw ?? '[]', p.priceUnit);

/** The answers of an order row, to order the same again or to price it again. Null when a text was erased. */
export function picksOf(a: Pick<OrderAddons, 'items' | 'texts'>): Picks | null {
  const out: Picks = {};
  for (const i of a.items) {
    if (i.text) { const t = a.texts?.[i.id]; if (!t) return null; out[i.id] = t; } else out[i.id] = i.choiceId ?? true;
  }
  return cleanPicks(out);
}

/** For programs (webhooks, the Admin API): what was added, never what the buyer typed. */
export const addonsJson = (list: readonly OrderAddons[]) => list.map((a) => ({
  quantity: a.units, unit_cents: a.unitCents,
  items: a.items.map((i) => ({ id: i.id, name: i.name, choice: i.choice ?? null, unit_cents: i.cents, ...(i.text ? { has_text: true } : {}) })),
}));

/** One row of answers as text: "Engraving: ANNA (+€10.00), Gift box". `erased` stands in for a text that is gone. */
export const addonText = (a: Pick<OrderAddons, 'items' | 'texts'>, money: (cents: number) => string, erased: string): string => a.items
  .map((i) => `${i.name}${i.choice ? `: ${i.choice}` : i.text ? `: ${a.texts?.[i.id] ?? erased}` : ''}${i.cents ? ` (+${money(i.cents)})` : ''}`).join(', ');
