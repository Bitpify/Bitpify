// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** Add-ons (core/addons.ts) on orders, saved carts and subscriptions: opening what buyers typed, and showing it. */
import { ADDON_ID_RE, ADDON_KINDS, ADDON_TABLE, addonRowId, addonText, MAX_ADDON_CHOICES, MAX_ADDON_TEXT, MAX_ADDONS, orderAddons, parseAddons, picksOf, type Addon, type AddonChoice, type AddonKind, type LineAddons, type OrderAddons, type Picks } from '../core/addons';
import type { OrderLine } from '../types';
import { openRow } from './pii';
import { parseBtc, satsToInput } from './btcRate';
import { centsToInput, money, parseMoney, str } from './util';
import { t } from '../i18n/index.ts';

/** The add-ons of one order by line, with the texts opened. A text whose key is gone or erased stays null. */
export async function addonsOfOrder(db: D1Database, orderId: string): Promise<Map<string, OrderAddons[]>> {
  const rows = (await orderAddons(db, [orderId])).get(orderId) ?? [];
  await Promise.all(rows.map(async (r) => {
    if (r.pii) r.texts = await openRow<{ texts: Record<string, string> }>(ADDON_TABLE, addonRowId(orderId, r.n), r.pii).then((x) => x.texts, (e) => {
      // Erased has no pii at all. This one is there and can't be opened: a key problem, which the owner must hear of.
      console.error('add-on text can’t be opened', orderId, e instanceof Error ? e.name : 'Error');
      return null;
    });
  }));
  const out = new Map<string, OrderAddons[]>();
  for (const r of rows) out.set(r.line_slug, [...(out.get(r.line_slug) ?? []), r]);
  return out;
}

/** What a line costs in all: its price times the quantity, and its add-ons. */
export const lineTotal = (l: Pick<OrderLine, 'line_cents' | 'addon_cents'>) => l.line_cents + (l.addon_cents ?? 0);

/**
 * The add-ons of a line in words, one string per set: "2 × Engraving: ANNA (+€10.00)". The count is left out when all
 * units have the same. In the language of the page or email; names are as the shop wrote them.
 */
export function addonLines(l: Pick<OrderLine, 'quantity' | 'addons'>): string[] {
  return (l.addons ?? []).map((a) => `${a.units === l.quantity ? '' : `${a.units} × `}${addonText(a, money, t('text erased'))}`);
}

/** Without what the buyer typed, for logs and summaries that are not sealed: "with Engraving, Gift box". */
export const addonNames = (rows: readonly Pick<OrderAddons, 'items'>[] | undefined): string => {
  const names = [...new Set((rows ?? []).flatMap((r) => r.items.map((i) => (i.choice ? `${i.name}: ${i.choice}` : i.name))))];
  return names.length ? ` (${names.join(', ')})` : '';
};

/** The same answers again, for a reorder. Null when a typed text was erased. */
export function againAddons(l: Pick<OrderLine, 'quantity' | 'addons'>): LineAddons[] | null {
  const out: LineAddons[] = [];
  for (const a of l.addons ?? []) {
    const picks = picksOf(a);
    if (!picks) return null;
    out.push({ units: a.units, picks });
  }
  const plain = l.quantity - out.reduce((n, x) => n + x.units, 0);
  return plain > 0 ? [{ units: plain, picks: {} }, ...out] : out;
}

/**
 * A saved cart keeps the choices in the open and what was typed apart, to be sealed: `typed` answers, and `picks` with a
 * mark in their place. Anything that isn't a choice of this product counts as typed.
 */
export const TYPED = '…';
export function splitTyped(addonsRaw: string | undefined, picks: Picks): { picks: Picks; typed: Record<string, string> } {
  const defs = parseAddons(addonsRaw);
  const typed: Record<string, string> = {};
  const open = Object.fromEntries(Object.entries(picks).map(([id, v]) => {
    if (v === true || defs.find((a) => a.id === id)?.choices.some((c) => c.id === v)) return [id, v];
    typed[id] = v;
    return [id, TYPED];
  }));
  return { picks: open, typed };
}

/** Order lines as staff forms send them (one entry per row): entries of the same item become one line, each with its answers. */
export function staffLines(rows: readonly { slug: string; quantity: number; picks: Picks }[]): { slug: string; quantity: number; addons: LineAddons[] }[] {
  const out = new Map<string, { slug: string; quantity: number; addons: LineAddons[] }>();
  for (const { slug, quantity, picks } of rows) {
    const l = out.get(slug) ?? { slug, quantity: 0, addons: [] };
    l.quantity += quantity;
    l.addons.push({ units: quantity, picks });
    out.set(slug, l);
  }
  return [...out.values()];
}

/** What a set of answers is worth to a paid change that waits: its rows, the typed text sealed (order_edits.lines). */
export type StoredAddons = Pick<OrderAddons, 'n' | 'units' | 'unitCents' | 'items' | 'pii'>;
export const storedAddons = (list: readonly OrderAddons[]): StoredAddons[] => list.map(({ n, units, unitCents, items, pii }) => ({ n, units, unitCents, items, pii }));

// ── The form on the product page (routes/admin/productAddons.tsx) ────────
type Unit = 'fiat' | 'btc';
export const priceText = (unit: Unit, n: number) => (n ? (unit === 'btc' ? satsToInput(n) : centsToInput(n)) : '');
/** '' is free. */
const parsePrice = (unit: Unit, text: string): number | null => {
  if (!text) return 0;
  const n = unit === 'btc' ? parseBtc(text) : parseMoney(text);
  return n !== null && n >= 0 && n <= (unit === 'btc' ? 21e14 : 100_000_000) ? n : null;
};
export const choicesText = (unit: Unit, a: Addon | null) => (a?.choices ?? []).map((c) => (c.price ? `${c.label} = ${priceText(unit, c.price)}` : c.label)).join('\n');

const newId = () => { const b = crypto.getRandomValues(new Uint8Array(4)); return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(''); };

type Body = Record<string, unknown>;

/** The form as add-ons. An add-on, and a choice with the same words, keep their id, so carts and subscriptions still fit. */
export function addonsFromForm(b: Body, unit: Unit, old: readonly Addon[]): { ok: true; list: Addon[] } | { ok: false; error: string } {
  const fail = (error: string) => ({ ok: false as const, error });
  const list: Addon[] = [];
  for (let i = 0; i < MAX_ADDONS; i++) {
    if (b[`name_${i}`] === undefined || b[`remove_${i}`]) continue;
    const name = str(b[`name_${i}`], 80).replace(/\s+/g, ' ');
    const was = old.find((a) => a.id === b[`id_${i}`]);
    if (!name) { if (was) return fail(`Give “${was.name}” a name, or tick Remove.`); continue; }
    if (list.some((a) => a.name.toLowerCase() === name.toLowerCase())) return fail(`Two add-ons are called “${name}”. Give each its own name.`);
    const kind = str(b[`kind_${i}`], 10) as AddonKind;
    if (!ADDON_KINDS.includes(kind)) return fail('Pick what the buyer fills in.');
    // Another kind of question is another add-on: an answer to the old one must not pass for one to the new one.
    const id = was && was.kind === kind && ADDON_ID_RE.test(was.id) ? was.id : newId();
    const price = kind === 'choice' ? 0 : parsePrice(unit, str(b[`price_${i}`], 20));
    if (price === null) return fail(`${name}: enter a price like ${unit === 'btc' ? '0.0002' : '5.00'}, or leave it empty.`);
    const max = kind === 'text' ? Number(b[`max_${i}`] || 100) : 0;
    if (kind === 'text' && (!Number.isInteger(max) || max < 1 || max > MAX_ADDON_TEXT)) return fail(`${name}: the longest text is from 1 to ${MAX_ADDON_TEXT} characters.`);
    const choices: AddonChoice[] = [];
    if (kind === 'choice') {
      for (const line of String(b[`choices_${i}`] ?? '').split('\n').map((x) => x.trim()).filter(Boolean)) {
        const at = line.lastIndexOf('=');
        const label = (at < 0 ? line : line.slice(0, at)).replace(/\s+/g, ' ').trim().slice(0, 80);
        const cost = at < 0 ? 0 : parsePrice(unit, line.slice(at + 1).trim());
        if (!label || cost === null) return fail(`${name}: “${line.slice(0, 80)}” is not a choice. Write it like “Walnut box = ${unit === 'btc' ? '0.0002' : '15.00'}”.`);
        if (choices.some((c) => c.label.toLowerCase() === label.toLowerCase())) return fail(`${name}: “${label}” is there twice.`);
        choices.push({ id: was?.choices.find((c) => c.label === label)?.id ?? newId(), label, price: cost });
      }
      if (!choices.length) return fail(`${name}: write at least one choice.`);
      if (choices.length > MAX_ADDON_CHOICES) return fail(`${name}: up to ${MAX_ADDON_CHOICES} choices.`);
    }
    list.push({ id, kind, name, help: str(b[`help_${i}`], 200).replace(/\s+/g, ' '), required: !!b[`required_${i}`], price, max, choices });
  }
  return { ok: true, list };
}
