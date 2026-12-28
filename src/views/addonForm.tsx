// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** Add-ons (core/addons.ts) in staff order forms: filling them in for a new line, and keeping some of a line's sets. */
import type { FC } from 'hono/jsx';
import { raw } from 'hono/html';
import { cleanPicks, publicAddons, type Picks } from '../core/addons';
import type { Product } from '../core/catalog';
import { addonLines } from '../lib/addons';
import { money } from '../lib/util';
import type { OrderLine } from '../types';

type Body = Record<string, unknown>;

/** What a product offers, with its prices in the labels, for the fields admin.js and pos.js draw. */
export const addonDefs = (p: Product) => publicAddons(p).map((a) => ({
  id: a.id, kind: a.kind, required: a.required, max: a.max,
  name: a.name + (a.kind !== 'choice' && a.priceCents ? ` (+${money(a.priceCents)})` : ''),
  choices: a.choices.map((c) => ({ id: c.id, label: c.label + (c.priceCents ? ` (+${money(c.priceCents)})` : '') })),
}));

export const AddonDefs: FC<{ products: readonly Product[] }> = ({ products }) => {
  const defs = Object.fromEntries(products.filter((p) => !p.unpriced && p.addons?.length).map((p) => [p.slug, addonDefs(p)]));
  return Object.keys(defs).length ? <script type="application/json" id="addon-defs">{raw(JSON.stringify(defs).replace(/</g, '\\u003c'))}</script> : null;
};

/**
 * Where admin.js draws the fields of one row, named `<prefix>.<add-on id>`. `item`: the id of the select that says which
 * product it is, or `slug`: the product itself, asked for only while `qty` (an input's id) is above 0.
 */
export const AddonFields: FC<{ prefix: string; item?: string; slug?: string; qty?: string; values?: Body }> = ({ prefix, item, slug, qty, values }) => (
  <div class="addon-row" data-addon-row={prefix} data-addon-item={item} data-addon-slug={slug} data-addon-qty={qty}
    data-addon-values={values ? JSON.stringify(readPicks(values, prefix)) : undefined} hidden></div>
);

/** The answers of one row. */
export function readPicks(b: Body, prefix: string): Picks {
  const out: Record<string, string | true> = {};
  for (const [k, v] of Object.entries(b)) {
    if (!k.startsWith(`${prefix}.`) || typeof v !== 'string' || !v.trim()) continue;
    const id = k.slice(prefix.length + 1);
    if (id.endsWith('!')) out[id.slice(0, -1)] = true; else out[id] = v;
  }
  return cleanPicks(out) ?? {};
}

const setName = (slug: string, n: number) => `set_${slug}~${n}`;

/** The quantity of a line on the order: one box, or one for each set of add-ons and one for the pieces without. */
export const LineQuantity: FC<{ l: OrderLine; max: number; values?: Body }> = ({ l, max, values = {} }) => {
  const box = (name: string, now: number, label: string) => (
    <input type="number" name={name} value={String(values[name] ?? '') || String(now)} min={0} max={max} style="width:80px" aria-label={label} />
  );
  const sets = l.addons ?? [];
  if (!sets.length) return box(`qty_${l.slug}`, l.quantity, `Quantity of ${l.name}`);
  const words = addonLines({ quantity: 0, addons: sets.map((a) => ({ ...a, units: 0 })) }).map((x) => x.replace(/^0 × /, ''));
  return (
    <div class="addon-sets">
      {sets.map((a, i) => <div class="hstack"><span class="flex-1 muted">{words[i]}</span>{box(setName(l.slug, a.n), a.units, `Quantity of ${l.name} with ${words[i]}`)}</div>)}
      <div class="hstack"><span class="flex-1 muted">Without extras</span>{box(`qty_${l.slug}`, l.quantity - sets.reduce((n, a) => n + a.units, 0), `Quantity of ${l.name} without extras`)}</div>
    </div>
  );
};

/** The same boxes, read back: the line's new quantity and how many of each set stay. */
export function readQuantity(b: Body, l: OrderLine): { slug: string; quantity: number; keep?: { n: number; units: number }[] } {
  const num = (name: string, otherwise: number) => (b[name] === undefined || String(b[name]).trim() === '' ? otherwise : Number(b[name]));
  const sets = l.addons ?? [];
  if (!sets.length) return { slug: l.slug, quantity: num(`qty_${l.slug}`, l.quantity) };
  const keep = sets.map((a) => ({ n: a.n, units: num(setName(l.slug, a.n), a.units) }));
  const plain = num(`qty_${l.slug}`, l.quantity - sets.reduce((n, a) => n + a.units, 0));
  return { slug: l.slug, quantity: plain + keep.reduce((n, k) => n + k.units, 0), keep };
}

