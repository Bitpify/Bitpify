// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Changing the items of a paid, not yet shipped order (core/orderEdit.ts for the arithmetic, migrations/0067).
 *
 * - The new order is worth no more than what was paid: the change applies at once. Whatever was paid above it is owed
 *   to the buyer, and the owner sends it with the order's Refunds, under the refund rules that always apply.
 * - It is worth more: the change waits, with the extra units held in stock, while the buyer pays a second Bitcoin
 *   invoice for the difference. The order can't ship meanwhile. Paid: the change applies. Not paid: it is dropped and
 *   the order is what it was.
 *
 * "Paid" stays what the buyer actually paid (lib/orders.ts invoiceTotal), so every refund limit holds as before; the
 * order's new worth is kept beside it (orderValue).
 */
import { MAX_ORDER_QTY } from '../core/quantityRules.ts';
import { addonGuard, needsAddons, resolveLine, type LineAddons, type OrderAddons, type Picks, type ResolvedAddons } from '../core/addons';
import { getProducts, splitKey, CURRENCY } from '../core/catalog';
import { fillStatement } from '../core/backorders';
import { bundleGuard, lineStock, sameItems, type Component } from '../core/bundles';
import { capDiscounts, parseOrderDiscounts } from '../core/discounts';
import { htmlCacheBump } from '../core/htmlCacheVersion';
import { availableSql, forOrder, orderDone, orderLocation, takeAt } from '../core/locations';
import { notifyOwner } from '../core/notify';
import { keptDiscount, orderTotals, stockMoves, taxedTotals, type EditTerms, type EditTotals } from '../core/orderEdit';
import { dutyOf, netsOf, orderDutyTerms } from '../core/duties';
import { extendTerms, NO_TAX, orderTax, stampedTerms, taxStatements, type OrderTax, type TaxTerms } from '../core/orderTax';
import { DECREMENT_SQL, GUARD_SQL, keptAddons, pricedLines, sealedAddons, StockError, type ReserveLineInput } from '../core/stock';
import { CMS_URL } from '../core/store';
import type { TaxMode } from '../core/vat';
import type { Env, OrderLine, OrderView, Settings } from '../types';
import { addonNames, lineTotal, storedAddons, type StoredAddons } from './addons';
import { btcpayReady } from './autoInvoice';
import { createInvoice, getInvoice, getPaymentTxids, isBtcpayCheckoutUrl, markInvoiceInvalid, type Invoice } from './btcpay';
import { randomToken } from './crypto';
import { orderChangedEmail, orderChangeInvoiceEmail, sendMail } from './mail';
import { addEvent, connectionOf, ERASED, getLines, getOrder, invoiceAmountMatches, invoiceTotal, orderLink, orderValue, raiseIssue, updateMeta } from './orders';
import { orderSealKeys } from './pii';
import { invoiceExpiryMinutes, speedPolicy } from './site';
import { money, moneyOn } from './util';

/** The smallest difference that can be invoiced (a few cents cannot be sent on chain). */
export const MIN_CHANGE_DUE_CENTS = 100;
const MAX_QTY = MAX_ORDER_QTY;
/** A change with no invoice saved after this was interrupted: it is dropped and its stock goes back. */
const ORPHAN_MS = 10 * 60_000;

export type EditRow = {
  id: string; order_id: string; status: 'pending' | 'applied' | 'cancelled' | 'expired';
  lines: string; held: string;
  subtotal_cents: number; discount_cents: number; discount_lines: string | null; total_cents: number; vat_cents: number | null;
  /** Import duties in the total; null on a change from before they were kept. */
  duty_cents?: number | null;
  /** The VAT split after the change (JSON: EditTax); null on an order whose rates are not stored. */
  tax?: string | null;
  value_cents: number; paid_before_cents: number; due_cents: number;
  invoice_id: string | null; checkout_link: string | null; connection: string | null; invoice_status: string | null; invoice_checked_at: number | null;
  summary: string; author: string; created_at: number; closed_at: number | null;
};

type EditTax = { terms: TaxTerms; tax: OrderTax };
const editTax = (e: Pick<EditRow, 'tax'>): EditTax | null => (e.tax ? JSON.parse(e.tax) as EditTax : null);

type StoredLine = {
  slug: string; quantity: number; unit_price_cents: number; line_cents: number; variant_title: string | null;
  chosen_amount: number | null; chosen_unit: string | null; chosen_min: number | null; chosen_max: number | null;
  /** A bundle line's items per unit: the order's recorded ones, or today's for a line being added. */
  components?: Component[];
  /** Its add-ons (core/addons.ts): the order's own, or new ones at today's price. */
  addon_cents?: number;
  addons?: StoredAddons[];
};

export const pendingChange = (db: D1Database, orderId: string) =>
  db.prepare("SELECT * FROM order_edits WHERE order_id = ?1 AND status = 'pending'").bind(orderId).first<EditRow>();

export const changeByInvoice = (db: D1Database, invoiceId: string) =>
  db.prepare('SELECT * FROM order_edits WHERE invoice_id = ?1').bind(invoiceId).first<EditRow>();

const changeById = (db: D1Database, id: string) => db.prepare('SELECT * FROM order_edits WHERE id = ?1').bind(id).first<EditRow>();

/** What a pending change's buyer is asked for, for the order pages. */
export async function changeView(db: D1Database, orderId: string): Promise<(EditRow & { items: { name: string; quantity: number }[] }) | null> {
  const edit = await pendingChange(db, orderId);
  if (!edit) return null;
  const items = (await db.prepare(
    `SELECT json_extract(j.value, '$.quantity') AS quantity, json_extract(j.value, '$.slug') AS slug, json_extract(j.value, '$.variant_title') AS variant, json_extract(j.value, '$.addons') AS addons, p.name AS name
       FROM order_edits e, json_each(e.lines) j
       LEFT JOIN products p ON p.slug = CASE WHEN instr(json_extract(j.value, '$.slug'), ':') > 0 THEN substr(json_extract(j.value, '$.slug'), 1, instr(json_extract(j.value, '$.slug'), ':') - 1) ELSE json_extract(j.value, '$.slug') END
      WHERE e.id = ?1`,
  ).bind(edit.id).all<{ quantity: number; slug: string; variant: string | null; addons: string | null; name: string | null }>()).results ?? [];
  return { ...edit, items: items.map((i) => ({ quantity: i.quantity, name: `${i.name ?? splitKey(i.slug).slug}${i.variant ? ` — ${i.variant}` : ''}${addonNames(JSON.parse(i.addons ?? '[]') as StoredAddons[])}` })) };
}

/** Still owed to the buyer after a change made the order worth less than was paid: that difference, less refunds. */
export function owedCents(o: OrderView, refunded: number): number {
  return o.edited_value_cents == null ? 0 : Math.max(0, invoiceTotal(o) - orderValue(o) - refunded);
}

/** Why the items of this order can't be changed, or null. Staff text. */
export async function changeBlocked(db: D1Database, o: OrderView): Promise<string | null> {
  if (o.status !== 'paid') return 'Only a paid order that has not shipped can have its items changed here.';
  if (o.pii_erased_at) return 'The buyer’s details were erased.';
  if (o.flag === 'needs_attention' || (o.issue && !o.issue_resolved_at)) return 'This order’s payment needs attention first.';
  if (o.currency !== CURRENCY) return `This order is in ${o.currency}, not the shop currency.`;
  if (o.terms_days != null) return 'The items of an order on payment terms can’t be changed here. Take something off what is owed, or cancel it and make a new order.';
  if (o.invoice_total_cents == null) return 'This order was marked as paid without an invoice, so the shop doesn’t know what was paid. Make a new order for extra items, or refund outside the shop.';
  // Orders don't record which line a discount came off, so a share of it can't be given back or kept correctly.
  if ((o.discount_cents ?? 0) > 0) return 'This order has a discount, so its items can’t be changed here. Cancel it and make a new order, or exchange items after it ships.';
  if (o.deposit_cents != null) return 'An order paid with a deposit can’t be changed here. Cancel and make a new order.';
  if (o.preorder_note) return 'Pre-orders can’t be changed here. Cancel and make a new order.';
  if (o.backorder_units) return 'Orders with backordered items can’t be changed here. Cancel and make a new order, or exchange items after it ships.';
  const n = await db.prepare(
    `SELECT (SELECT COUNT(*) FROM order_edits WHERE order_id = ?1 AND status = 'pending') AS pending,
       (SELECT COUNT(*) FROM order_shipments WHERE order_id = ?1) AS shipments,
       (SELECT COUNT(*) FROM order_returns WHERE order_id = ?1) AS returns,
       (SELECT COUNT(*) FROM order_returns WHERE exchange_order_id = ?1) AS replaces,
       (SELECT COUNT(*) FROM order_refunds WHERE order_id = ?1) AS refunds,
       (SELECT COUNT(*) FROM subscription_orders WHERE order_id = ?1) AS subscription`,
  ).bind(o.id).first<{ pending: number; shipments: number; returns: number; replaces: number; refunds: number; subscription: number }>();
  if (n!.pending) return 'A change to this order is already waiting for payment. Cancel it first.';
  if (n!.shipments) return 'Part of this order has shipped, so its items can’t be changed.';
  if (n!.replaces) return 'This order replaces returned items, so its items can’t be changed.';
  if (n!.returns) return 'A return is recorded on this order, so its items can’t be changed.';
  if (n!.refunds) return 'A refund is recorded on this order. Changing items after a refund isn’t supported.';
  if (n!.subscription) return 'Subscription orders can’t be changed here.';
  if ((await getLines(db, o.id)).some((l) => l.digital || l.giftCard)) return 'Orders with digital items or gift cards can’t be changed here.';
  return null;
}

export type ChangeInput = {
  /** New quantity of lines already on the order; a line left out keeps its quantity. */
  quantities: { slug: string; quantity: number; /** How many of each set of add-ons stay (order_line_addons.n). */ keep?: { n: number; units: number }[] }[];
  /** Products not on the order yet, or more of one that is, with other add-ons. */
  add: { slug: string; quantity: number; picks?: Picks }[];
};

export type ChangeQuote = EditTotals & {
  /** Import duties and taxes in the total after the change. */
  dutyCents: number;
  tax: EditTax | null;
  /** `addons` with the typed texts opened, not yet sealed for the ones being added (`fresh`). */
  lines: (Omit<StoredLine, 'addons'> & { name: string; addons: OrderAddons[]; fresh: ResolvedAddons[] })[];
  held: { slug: string; quantity: number }[];
  before: string;
  after: string;
  paidCents: number;
  dueCents: number;
  owedCents: number;
  /** Changes made or dropped on this order so far: the preview is stale once it moves. */
  seen: number;
};

export async function quoteChange(db: D1Database, o: OrderView, input: ChangeInput): Promise<{ ok: true; quote: ChangeQuote } | { ok: false; error: string }> {
  const fail = (error: string) => ({ ok: false as const, error });
  const blocked = await changeBlocked(db, o);
  if (blocked) return fail(blocked);
  const lines = await getLines(db, o.id);
  const whole = (n: number) => Number.isInteger(n) && n >= 0 && n <= MAX_QTY;
  const wanted = new Map(lines.map((l) => [l.slug, l.quantity]));
  for (const q of input.quantities) {
    if (!wanted.has(q.slug) || !whole(q.quantity)) return fail(`Quantities must be whole numbers from 0 to ${MAX_QTY}.`);
    wanted.set(q.slug, q.quantity);
  }
  const added = new Map<string, number>();
  const sets = new Map<string, LineAddons[]>();
  for (const a of input.add) {
    if (a.quantity === 0) continue;
    if (!whole(a.quantity)) return fail(`Quantities must be whole numbers from 0 to ${MAX_QTY}.`);
    const picks = a.picks ?? {};
    const had = lines.some((l) => l.slug === a.slug);
    if (had && !Object.keys(picks).length) return fail('That item is already on the order: change its quantity instead.');
    if (had && !wanted.get(a.slug)) return fail('That item is being taken off the order. Change its quantity instead.');
    sets.set(a.slug, [...(sets.get(a.slug) ?? []), { units: a.quantity, picks }]);
    if (!had) added.set(a.slug, (added.get(a.slug) ?? 0) + a.quantity);
  }

  // The add-ons each line keeps, before the pieces with new ones are counted in.
  const offered = await getProducts(db, lines.map((l) => l.slug));
  const kept = new Map<string, OrderAddons[]>();
  try {
    for (const l of lines) {
      const q = input.quantities.find((x) => x.slug === l.slug);
      kept.set(l.slug, keptAddons(l.addons ?? [], { slug: l.slug, quantity: wanted.get(l.slug)!, keep: q ? q.keep : undefined }, l.quantity, needsAddons(offered.get(splitKey(l.slug).slug) ?? {})));
      const more = (sets.get(l.slug) ?? []).reduce((n, x) => n + x.units, 0);
      if (more) wanted.set(l.slug, wanted.get(l.slug)! + more);
      if (!whole(wanted.get(l.slug)!)) return fail(`Quantities must be whole numbers from 0 to ${MAX_QTY}.`);
    }
  } catch (e) {
    if (e instanceof StockError) return fail(e.message);
    throw e;
  }

  // Every unit that is new to the order must be something the shop can sell and ship today.
  const extra: ReserveLineInput[] = [...added].map(([slug, quantity]) => ({ slug, quantity, addons: sets.get(slug) }));
  for (const l of lines) if (wanted.get(l.slug)! > l.quantity) extra.push({ slug: l.slug, quantity: wanted.get(l.slug)! - l.quantity });
  let priced: Awaited<ReturnType<typeof pricedLines>> = [];
  const products = await getProducts(db, extra.map((l) => l.slug));
  if (extra.length) {
    try {
      priced = await pricedLines(db, extra);
    } catch (e) {
      if (e instanceof StockError) return fail(e.message);
      throw e;
    }
  }
  for (const l of priced) {
    const p = products.get(splitKey(l.slug).slug)!;
    if (p.kind !== 'physical' || p.giftCard) return fail(`${p.name} does not ship, so it can’t be added here.`);
    if (p.preorderNote) return fail(`${p.name} is a pre-order, so it can’t be added here.`);
    const line = lines.find((x) => x.slug === l.slug);
    if (line && !sameItems(line.components ?? [], l.components)) return fail(`${p.name} has changed since this order was made, so more of it can’t be added here.`);
    if (line ? line.chosen_amount != null : p.pwyw) return fail(`The buyer names the price of ${p.name}, so more of it can’t be added here.`);
  }

  const next: ChangeQuote['lines'] = [];
  for (const l of lines) {
    const quantity = wanted.get(l.slug)!;
    if (!quantity) continue;
    const own = kept.get(l.slug)!, more = sets.get(l.slug);
    const r = more ? resolveLine(offered.get(splitKey(l.slug).slug)!, more.reduce((n, x) => n + x.units, 0), more) : null;
    if (r && !r.ok) return fail(r.error);
    next.push({
      addons: own, fresh: r?.addons ?? [], addon_cents: own.reduce((n, a) => n + a.units * a.unitCents, 0) + (r?.cents ?? 0),
      slug: l.slug, quantity, unit_price_cents: l.unit_price_cents, line_cents: l.unit_price_cents * quantity, variant_title: l.variant_title ?? null,
      chosen_amount: l.chosen_amount ?? null, chosen_unit: l.chosen_unit ?? null, chosen_min: l.chosen_min ?? null, chosen_max: l.chosen_max ?? null, name: l.name,
      ...(l.components ? { components: l.components } : {}),
    });
  }
  for (const l of priced) {
    if (!added.has(l.slug)) continue;
    const p = products.get(splitKey(l.slug).slug)!;
    next.push({
      addons: [], fresh: l.addons, addon_cents: l.addonCents,
      slug: l.slug, quantity: l.quantity, unit_price_cents: l.unitPriceCents, line_cents: l.lineCents, variant_title: l.variantTitle,
      chosen_amount: null, chosen_unit: null, chosen_min: null, chosen_max: null, name: l.variantTitle ? `${p.name} — ${l.variantTitle}` : p.name,
      ...(l.components.length ? { components: l.components } : {}),
    });
  }
  if (!next.length) return fail('An order needs at least one item. To drop it, cancel the order instead.');
  const moves = stockMoves(lines, next);
  const swapped = lines.some((l) => sets.has(l.slug) || (l.addons ?? []).some((a) => (kept.get(l.slug)?.find((k) => k.n === a.n)?.units ?? 0) !== a.units));
  if (!moves.added.length && !moves.removed.length && !swapped) return fail('Nothing changes. Alter a quantity or add a product.');
  // The stock the new units take: a bundle's items, summed with the same item added on its own.
  const taken = new Map<string, { quantity: number; name: string }>();
  for (const m of moves.added) {
    const line = next.find((l) => l.slug === m.slug)!;
    for (const x of lineStock({ slug: m.slug, quantity: m.quantity, components: line.components })) {
      const name = line.components?.find((c) => c.slug === x.slug)?.name ?? line.name;
      taken.set(x.slug, { quantity: (taken.get(x.slug)?.quantity ?? 0) + x.quantity, name });
    }
  }
  for (const [slug, x] of taken) {
    // With several locations: only what can ship to this buyer.
    const have = (await db.prepare(`SELECT ${availableSql('?1', '?2')} AS qty`).bind(o.id, slug).first<{ qty: number }>())!.qty;
    if (have < x.quantity) {
      const all = (await db.prepare('SELECT qty FROM stock WHERE slug = ?1').bind(slug).first<{ qty: number }>())?.qty ?? 0;
      return fail(`Not enough stock of ${x.name} (${have} left${all > have ? ' that can go to this buyer' : ''}).`);
    }
  }
  // A bundle line being added is listed with nothing to take, so its stock row stays while the change waits.
  const held = [
    ...[...taken].map(([slug, x]) => ({ slug, quantity: x.quantity })),
    ...moves.added.filter((m) => next.find((l) => l.slug === m.slug)!.components?.length && !taken.has(m.slug)).map((m) => ({ slug: m.slug, quantity: 0 })),
  ];

  const terms: EditTerms = {
    shippingCents: o.shipping_cents ?? 0,
    tipCents: o.tip_cents ?? 0,
    dutyCents: o.duty_cents ?? 0,
    vatMode: (o.vat_mode ?? (o.vat_rate_bps ? 'inclusive' : 'off')) as TaxMode,
    rateBps: o.vat_rate_bps ?? 0,
  };
  const paid = invoiceTotal(o);
  // The order as it stands must explain what was paid, or the difference would silently include something else.
  const sold = stampedTerms(o, lines);
  const taxTerms = sold && await extendTerms(db, sold, next.map((l) => l.slug));
  // Import duties collected at checkout: as they were paid for the order as it stands, worked out again for the new items.
  const duty = await orderDutyTerms(db, o.duty_terms, next.map((l) => l.slug));
  const dutyFor = (ls: typeof next, discount: number) => {
    const t = taxTerms ?? NO_TAX;
    return duty ? dutyOf(duty, netsOf(t, orderTax(t, ls.map((l) => ({ slug: l.slug, cents: l.line_cents, extraCents: l.addon_cents ?? 0 })), discount, terms.shippingCents))).cents : 0;
  };
  type Totals = EditTotals & { tax?: OrderTax };
  // Orders with a discount are refused above, so there is no price-rule saving to keep on its line.
  const totalsOf = (ls: { slug: string; line_cents: number; addon_cents?: number }[], discount: number, dutyCents: number): Totals => (taxTerms
    ? taxedTotals(taxTerms, ls.map((l) => ({ slug: l.slug, cents: l.line_cents, extraCents: l.addon_cents ?? 0 })), ls.reduce((n, l) => n + lineTotal(l), 0), discount, terms.shippingCents, terms.tipCents, dutyCents)
    : orderTotals(ls.map(lineTotal), discount, { ...terms, dutyCents }));
  const now = totalsOf(lines, o.discount_cents ?? 0, terms.dutyCents ?? 0);
  if (o.edited_value_cents == null ? now.valueCents !== paid : now.valueCents > paid) {
    return fail('This order’s items, shipping and VAT don’t add up to what was paid, so it can’t be changed here.');
  }
  const off = keptDiscount(lines, next, o.discount_cents ?? 0), dutyCents = dutyFor(next, off);
  const { tax: nextTax, ...totals } = totalsOf(next, off, dutyCents);
  const due = Math.max(0, totals.valueCents - paid);
  if (due > 0 && due < MIN_CHANGE_DUE_CENTS) return fail(`The difference is ${money(due)}, too little to send in Bitcoin (at least ${money(MIN_CHANGE_DUE_CENTS)}). Choose other items, or keep the order as it is.`);
  // Without an invoice for the first payment there is no connected payment record to refund the whole from later.
  if (due > 0 && !o.btcpay_invoice_id) return fail('This order was paid from a balance only, so adding to it isn’t supported. Make a new order instead.');
  const items = (ls: { name: string; quantity: number; addons?: Pick<OrderAddons, 'items'>[]; fresh?: Pick<OrderAddons, 'items'>[] }[]) => ls.map((l) => `${l.quantity}× ${l.name}${addonNames([...(l.addons ?? []), ...(l.fresh ?? [])])}`).join(', ');
  const seen = (await db.prepare('SELECT COUNT(*) AS n FROM order_edits WHERE order_id = ?1').bind(o.id).first<{ n: number }>())!.n;
  return {
    ok: true,
    quote: { ...totals, dutyCents, tax: taxTerms && nextTax ? { terms: taxTerms, tax: nextTax } : null, lines: next, held, before: items(lines), after: items(next), paidCents: paid, dueCents: due, owedCents: Math.max(0, paid - totals.valueCents), seen },
  };
}

/** Makes a pending change the order. The statements abort the batch unless the change is still pending and the order still paid as much as before. */
function applyStatements(db: D1Database, e: EditRow, at: number): D1PreparedStatement[] {
  const slugOf = "json_extract(j.value, '$.slug')";
  const field = (k: string) => `json_extract(j.value, '$.${k}')`;
  const newQty = `COALESCE((SELECT ${field('quantity')} FROM order_edits e, json_each(e.lines) j WHERE e.id = ?1 AND ${slugOf} = l.slug), 0)`;
  const discounts = parseOrderDiscounts(e.discount_lines);
  const tax = editTax(e);
  return [
    db.prepare(
      `UPDATE order_edits SET status = 'applied', closed_at = ?2 WHERE id = ?1 AND status = 'pending'
         AND EXISTS (SELECT 1 FROM orders r JOIN cms_order_meta m ON m.order_id = r.id
                      WHERE r.id = order_edits.order_id AND r.status = 'paid' AND m.invoice_total_cents + r.tender_cents = order_edits.paid_before_cents)`,
    ).bind(e.id, at),
    db.prepare('INSERT INTO order_change_guard (sentinel) SELECT 1 WHERE changes() <> 1'),
    // What the change takes off goes back on sale (read before the old lines are removed).
    forOrder(db, e.order_id),
    db.prepare(
      `UPDATE stock SET qty = qty + (SELECT SUM(v.per_unit * (l.quantity - ${newQty})) FROM order_lines l JOIN order_line_stock v ON v.order_id = l.order_id AND v.line_slug = l.slug
            WHERE l.order_id = ?2 AND v.slug = stock.slug AND l.quantity > ${newQty}), updated_at = ?3
        WHERE slug IN (SELECT v.slug FROM order_lines l JOIN order_line_stock v ON v.order_id = l.order_id AND v.line_slug = l.slug WHERE l.order_id = ?2 AND l.quantity > ${newQty})`,
    ).bind(e.id, e.order_id, new Date(at).toISOString()),
    orderDone(db),
    db.prepare('DELETE FROM order_line_components WHERE order_id = ?1').bind(e.order_id),
    db.prepare('DELETE FROM order_line_addons WHERE order_id = ?1').bind(e.order_id),
    db.prepare('DELETE FROM order_lines WHERE order_id = ?1').bind(e.order_id),
    db.prepare(
      `INSERT INTO order_lines (order_id, slug, quantity, unit_price_cents, line_cents, variant_title, chosen_amount, chosen_unit, chosen_min, chosen_max, addon_cents)
       SELECT e.order_id, ${slugOf}, ${field('quantity')}, ${field('unit_price_cents')}, ${field('line_cents')}, ${field('variant_title')}, ${field('chosen_amount')}, ${field('chosen_unit')}, ${field('chosen_min')}, ${field('chosen_max')}, COALESCE(${field('addon_cents')}, 0)
         FROM order_edits e, json_each(e.lines) j WHERE e.id = ?1`,
    ).bind(e.id),
    db.prepare(
      `INSERT INTO order_line_components (order_id, line_slug, slug, quantity, name, position)
       SELECT e.order_id, ${slugOf}, json_extract(c.value, '$.slug'), json_extract(c.value, '$.quantity'), json_extract(c.value, '$.name'), c.key
         FROM order_edits e, json_each(e.lines) j, json_each(j.value, '$.components') c WHERE e.id = ?1`,
    ).bind(e.id),
    db.prepare(
      `INSERT INTO order_line_addons (order_id, n, line_slug, units, unit_cents, items, pii)
       SELECT e.order_id, json_extract(a.value, '$.n'), ${slugOf}, json_extract(a.value, '$.units'), json_extract(a.value, '$.unitCents'), json_extract(a.value, '$.items'), json_extract(a.value, '$.pii')
         FROM order_edits e, json_each(e.lines) j, json_each(j.value, '$.addons') a WHERE e.id = ?1`,
    ).bind(e.id),
    db.prepare(
      `UPDATE orders SET subtotal_cents = ?2, discount_cents = ?3, discount_lines = ?4, total_cents = ?5, vat_cents = ?6, updated_at = ?7, duty_cents = COALESCE(?8, duty_cents) WHERE id = ?1`,
    ).bind(e.order_id, e.subtotal_cents, e.discount_cents, e.discount_lines, e.total_cents, e.vat_cents, new Date(at).toISOString(), e.duty_cents ?? null),
    ...(tax ? taxStatements(db, e.order_id, tax.terms, tax.tax) : []),
    // What was paid in Bitcoin grows by the difference; the part a balance paid stays.
    db.prepare('UPDATE cms_order_meta SET invoice_total_cents = ?2 - (SELECT tender_cents FROM orders WHERE id = ?1) + ?3, updated_at = ?4 WHERE order_id = ?1')
      .bind(e.order_id, e.paid_before_cents, e.due_cents, at),
    ...(discounts ?? []).filter((d) => d.id !== null).map((d) =>
      db.prepare('UPDATE discount_redemptions SET amount_cents = ?3 WHERE order_id = ?1 AND discount_id = ?2').bind(e.order_id, d.id, d.amountCents)),
    htmlCacheBump(db),
    fillStatement(db, at),
  ];
}

/** Drops a pending change and gives back the units it held, once. */
async function dropChange(db: D1Database, id: string, status: 'cancelled' | 'expired'): Promise<boolean> {
  const orderId = (await changeById(db, id))?.order_id ?? '';
  const [, claim] = await db.batch<{ id: string }>([
    // The units the change held are the last the order took, so they go back to where the change took them from.
    forOrder(db, orderId),
    db.prepare("UPDATE order_edits SET status = ?2, closed_at = ?3 WHERE id = ?1 AND status = 'pending' RETURNING id").bind(id, status, Date.now()),
    db.prepare(
      `UPDATE stock SET qty = qty + (SELECT json_extract(j.value, '$.quantity') FROM order_edits e, json_each(e.held) j WHERE e.id = ?1 AND json_extract(j.value, '$.slug') = stock.slug), updated_at = ?2
        WHERE changes() = 1 AND slug IN (SELECT json_extract(j.value, '$.slug') FROM order_edits e, json_each(e.held) j WHERE e.id = ?1)`,
    ).bind(id, new Date().toISOString()),
    orderDone(db),
    htmlCacheBump(db),
    fillStatement(db),
  ]);
  return claim.results.length === 1;
}

export type CreateChange = ChangeInput & {
  author: string;
  /** What the preview showed: nothing happens when prices or the order moved since. */
  expect: { dueCents: number; owedCents: number; valueCents: number; seen: number };
  /** Email the buyer about a change with nothing to pay (one to pay is always emailed: it carries the link). */
  notify: boolean;
  fetchImpl?: typeof fetch;
};

export type ChangeResult = { ok: true; dueCents: number; owedCents: number; emailed: boolean } | { ok: false; error: string };

const CHANGED = 'Prices or the order changed since the preview. Check the new figures and confirm again.';

export async function createChange(env: Env, s: Settings, o: OrderView, input: CreateChange): Promise<ChangeResult> {
  const db = env.DB;
  const q = await quoteChange(db, o, input);
  if (!q.ok) return q;
  const quote = q.quote;
  const x = input.expect;
  if (quote.dueCents !== x.dueCents || quote.owedCents !== x.owedCents || quote.valueCents !== x.valueCents || quote.seen !== x.seen) return { ok: false, error: CHANGED };
  if (quote.dueCents && !btcpayReady(env)) return { ok: false, error: 'No payment app is connected, so the difference can’t be invoiced.' };

  const at = Date.now();
  const kept = parseOrderDiscounts(o.discount_lines);
  const summary = `${quote.before} → ${quote.after}`;
  // What was typed in new add-ons is sealed before it is stored, to the row it will have on the order.
  const old = await getLines(db, o.id);
  let n = Math.max(0, ...old.flatMap((l) => (l.addons ?? []).map((a) => a.n)));
  const stored: StoredLine[] = [];
  for (const { name: _n, fresh, addons, ...l } of quote.lines) {
    const rows = [...addons];
    for (const a of fresh) rows.push({ ...(await sealedAddons(orderSealKeys(), o.id, ++n, l.slug, a)), texts: a.texts });
    stored.push({ ...l, ...(rows.length ? { addons: storedAddons(rows) } : {}) });
  }
  const row: EditRow = {
    id: randomToken(16), order_id: o.id, status: 'pending',
    lines: JSON.stringify(stored), held: JSON.stringify(quote.held),
    subtotal_cents: quote.subtotalCents, discount_cents: quote.discountCents, discount_lines: kept ? JSON.stringify(capDiscounts(kept, quote.discountCents)) : o.discount_lines ?? null,
    total_cents: quote.totalCents, duty_cents: quote.dutyCents, vat_cents: quote.tax || o.vat_rate_bps ? quote.vatCents : o.vat_cents ?? null, tax: quote.tax ? JSON.stringify(quote.tax) : null,
    value_cents: quote.valueCents, paid_before_cents: quote.paidCents, due_cents: quote.dueCents,
    invoice_id: null, checkout_link: null, connection: null, invoice_status: null, invoice_checked_at: null,
    summary: summary.slice(0, 2000), author: input.author, created_at: at, closed_at: null,
  };
  const iso = new Date(at).toISOString();
  const statements: D1PreparedStatement[] = [
    db.prepare(
      `INSERT INTO order_edits (id, order_id, status, lines, held, subtotal_cents, discount_cents, discount_lines, total_cents, vat_cents, value_cents, paid_before_cents, due_cents, summary, author, created_at, tax, duty_cents)
       SELECT ?1, ?2, 'pending', ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17
        WHERE NOT EXISTS (SELECT 1 FROM order_edits WHERE order_id = ?2 AND status = 'pending')`,
    ).bind(row.id, o.id, row.lines, row.held, row.subtotal_cents, row.discount_cents, row.discount_lines, row.total_cents, row.vat_cents, row.value_cents, row.paid_before_cents, row.due_cents, row.summary, row.author, at, row.tax, row.duty_cents),
    db.prepare('INSERT INTO order_change_guard (sentinel) SELECT 1 WHERE changes() <> 1'),
    // Checked inside the transaction: the order is as previewed (a double submit, a shipment, a return or a refund
    // made meanwhile all stop it).
    db.prepare(
      `INSERT INTO order_change_guard (sentinel) SELECT 1
        WHERE NOT EXISTS (SELECT 1 FROM orders r JOIN cms_order_meta m ON m.order_id = r.id WHERE r.id = ?1 AND r.status = 'paid' AND m.invoice_total_cents + r.tender_cents = ?2 AND r.total_cents = ?4)
           OR (SELECT COUNT(*) FROM order_edits WHERE order_id = ?1) <> ?3 + 1
           OR EXISTS (SELECT 1 FROM order_shipments WHERE order_id = ?1)
           OR EXISTS (SELECT 1 FROM order_returns WHERE order_id = ?1)
           OR EXISTS (SELECT 1 FROM order_refunds WHERE order_id = ?1)`,
    ).bind(o.id, quote.paidCents, quote.seen, o.total_cents),
  ];
  // A bundle edited since the quote read it: nothing happens.
  const heldBefore = new Set(old.map((l) => l.slug));
  // So is a product whose add-ons changed.
  const withNew = quote.lines.filter((l) => l.fresh.length);
  const from = await getProducts(db, withNew.map((l) => l.slug));
  for (const l of withNew) statements.push(addonGuard(db, splitKey(l.slug).slug, from.get(splitKey(l.slug).slug)!));
  for (const l of quote.lines) if (l.components && !heldBefore.has(l.slug)) statements.push(bundleGuard(db, l.slug, l.components));
  const soldAt = await orderLocation(db, o.id);
  if (soldAt === null) statements.push(forOrder(db, o.id));
  for (const h of quote.held) {
    if (h.quantity && soldAt !== null) statements.push(...takeAt(db, o.id, h.slug, h.quantity, soldAt));
    else if (h.quantity) statements.push(db.prepare(DECREMENT_SQL).bind(h.quantity, iso, h.slug), db.prepare(GUARD_SQL).bind(h.slug));
  }
  statements.push(orderDone(db), ...(quote.dueCents ? [htmlCacheBump(db)] : applyStatements(db, row, at)));
  try {
    await db.batch(statements);
  } catch (e) {
    const m = String((e as Error)?.message ?? e);
    if (m.includes('out_of_stock')) return { ok: false, error: 'Not enough stock. Nothing was changed.' };
    if (m.includes('addons_changed') || m.includes('bundle_changed') || m.includes('order_change_conflict') || m.includes('order_edits_pending') || m.includes('UNIQUE')) return { ok: false, error: CHANGED };
    throw e;
  }

  if (!quote.dueCents) {
    await addEvent(db, o.id, 'edit', `Items changed by ${input.author}: ${summary}. Now worth ${money(quote.valueCents)}${quote.owedCents ? `; ${money(quote.owedCents)} owed to the buyer` : ''}.`, input.author);
    const emailed = input.notify ? await tellBuyer(env, s, o.id, row) : false;
    return { ok: true, dueCents: 0, owedCents: quote.owedCents, emailed };
  }

  let inv: Invoice;
  try {
    inv = await createInvoice(env, {
      amountCents: quote.dueCents, currency: CURRENCY, orderId: o.id, itemDesc: `Change to order ${o.id}: ${quote.after}`,
      redirectURL: await orderLink(env, o.id), expirationMinutes: invoiceExpiryMinutes(), speedPolicy: speedPolicy(),
    }, input.fetchImpl);
  } catch (e) {
    await dropChange(db, row.id, 'cancelled');
    console.error('change invoice failed', o.id, e instanceof Error ? e.name : 'Error');
    return { ok: false, error: `The invoice for the difference could not be created (${String((e as Error)?.message ?? e).slice(0, 160)}). Nothing was changed.` };
  }
  const voidIt = () => markInvoiceInvalid(env, inv.id, input.fetchImpl).catch(() => undefined);
  if (inv.approval?.status === 'pending') {
    await voidIt();
    await dropChange(db, row.id, 'cancelled');
    return { ok: false, error: 'Your payment app holds invoices for your approval. Changes that cost more don’t support that yet. Nothing was changed.' };
  }
  // The buyer can only pay the difference through this link, so without it the change would just hold stock.
  if (!isBtcpayCheckoutUrl(env.BTCPAY_URL, inv.checkoutLink)) {
    await voidIt();
    await dropChange(db, row.id, 'cancelled');
    return { ok: false, error: 'The payment app gave no payment page on its own address for the difference. Nothing was changed.' };
  }
  const link = inv.checkoutLink;
  const saved = await db.prepare("UPDATE order_edits SET invoice_id = ?2, checkout_link = ?3, connection = ?4, invoice_status = ?5 WHERE id = ?1 AND status = 'pending'")
    .bind(row.id, inv.id, link, connectionOf(env), inv.status).run();
  if (!saved.meta.changes) { await voidIt(); return { ok: false, error: 'The change was cancelled while its invoice was made. Nothing was changed.' }; }
  await addEvent(db, o.id, 'payment', `Change by ${input.author}, waiting for payment of the difference: ${summary}. Invoice ${inv.id} for ${money(quote.dueCents)}.`, input.author);
  let emailed = false;
  const fresh = (await getOrder(db, o.id))!;
  if (fresh.buyer_email !== ERASED) {
    const r = await sendMail(env, { to: fresh.buyer_email, ...orderChangeInvoiceEmail(s, fresh, quote.lines.map((l) => ({ ...l, addons: [...l.addons, ...l.fresh.map((a) => ({ ...a, n: 0, line_slug: l.slug, pii: null }))] })), moneyOn(o, quote.dueCents), moneyOn(o, quote.valueCents), link, await orderLink(env, o.id)) });
    await addEvent(db, o.id, 'email', r.ok ? 'Invoice for the difference emailed to the buyer' : `Email about the change failed: ${r.error}`);
    emailed = r.ok;
  }
  return { ok: true, dueCents: quote.dueCents, owedCents: 0, emailed };
}

/** The "your order was changed" email, after a change applied. */
async function tellBuyer(env: Env, s: Settings, orderId: string, e: EditRow): Promise<boolean> {
  const o = (await getOrder(env.DB, orderId))!;
  if (!o.buyer_email || o.buyer_email === ERASED) return false;
  const lines: OrderLine[] = await getLines(env.DB, orderId);
  const owed = Math.max(0, e.paid_before_cents - e.value_cents);
  const r = await sendMail(env, { to: o.buyer_email, ...orderChangedEmail(s, o, lines, moneyOn(o, e.value_cents), e.due_cents ? moneyOn(o, e.due_cents) : '', owed ? moneyOn(o, owed) : '', await orderLink(env, orderId)) });
  await addEvent(env.DB, orderId, 'email', r.ok ? 'Order change emailed to the buyer' : `Email about the change failed: ${r.error}`);
  return r.ok;
}

/** Money on the invoice of a change that no longer waits for it: a person decides (Orders → Payment issues). */
async function strayMoney(env: Env, o: OrderView, invoiceId: string, what: string): Promise<void> {
  const note = `Money arrived on invoice ${invoiceId.slice(0, 100)} for a change to this order that ${what}. The change was not made: refund the payment from Payment issues.`;
  if (o.flag_note === note || (o.issue === 'late' && o.issue_invoice === invoiceId)) return;
  await updateMeta(env.DB, o.id, { flag: 'needs_attention', flag_note: note });
  await addEvent(env.DB, o.id, 'payment', note);
  await raiseIssue(env, o, 'late', invoiceId);
  await notifyOwner(env, { title: `⚠️ ${o.id} needs attention`, body: `${note}\n${CMS_URL}/admin/orders/${o.id}` });
}

/**
 * The state of the invoice of a change (from the webhook, the cron or a page view; always read back from the payment
 * app). Idempotent: a change applies or is dropped once.
 */
export async function applyChangeInvoice(env: Env, s: Settings, edit: EditRow, inv: Invoice): Promise<void> {
  const db = env.DB;
  const o = await getOrder(db, edit.order_id);
  if (!o) return;
  const paying = inv.status === 'Settled' || inv.status === 'Processing';
  // Only the connection that created the invoice can report on it.
  if (edit.connection && edit.connection !== connectionOf(env)) return;
  // An invoice that ended unpaid drops its change whatever amount it reports.
  const ended = inv.status === 'Expired' || inv.status === 'Invalid';
  if (!ended && !invoiceAmountMatches({ amount_cents: edit.due_cents, currency: CURRENCY }, inv)) {
    if (paying) await strayMoney(env, o, inv.id, 'asked for another amount');
    return;
  }
  const before = edit.invoice_status;
  await db.prepare('UPDATE order_edits SET invoice_status = ?2, invoice_checked_at = ?3 WHERE id = ?1').bind(edit.id, inv.status, Date.now()).run();

  if (edit.status === 'applied') {
    if (inv.status === 'Settled' && inv.additionalStatus === 'PaidOver') await raiseIssue(env, o, 'overpaid', inv.id);
    if (inv.status === 'Invalid' && before !== 'Invalid') {
      await updateMeta(db, o.id, { flag: 'needs_attention', flag_note: `The invoice for the change (${inv.id}) became Invalid after it was paid.` });
      await raiseIssue(env, o, 'invalid', inv.id);
    }
    return;
  }
  if (edit.status !== 'pending') {
    if (paying || inv.additionalStatus === 'PaidPartial') await strayMoney(env, o, inv.id, edit.status === 'expired' ? 'had expired' : 'was cancelled');
    return;
  }
  switch (inv.status) {
    case 'Settled': {
      try {
        await db.batch(applyStatements(db, edit, Date.now()));
      } catch (e) {
        if (!String((e as Error)?.message ?? e).includes('order_change_conflict')) throw e;
        // Another delivery applied it, or it was cancelled meanwhile.
        // Or the order is no longer what the change was made for: drop it, and a person decides about the money.
        if ((await changeById(db, edit.id))?.status !== 'applied') {
          await dropChange(db, edit.id, 'cancelled');
          await strayMoney(env, o, inv.id, 'could not be applied');
        }
        return;
      }
      await addEvent(db, o.id, 'payment', `Difference of ${money(edit.due_cents)} paid (invoice ${inv.id}). The items are changed: ${edit.summary}.`);
      const txids = await getPaymentTxids(env, inv.id).catch(() => [] as string[]);
      if (txids.length) await updateMeta(db, o.id, { payment_txids: [o.payment_txids, ...txids].filter(Boolean).join(',') });
      await tellBuyer(env, s, o.id, edit);
      await notifyOwner(env, { title: `🟠 ${o.id} change paid`, body: `${money(edit.due_cents)}\n${CMS_URL}/admin/orders/${o.id}` });
      if (inv.additionalStatus === 'PaidOver') await raiseIssue(env, (await getOrder(db, o.id))!, 'overpaid', inv.id);
      break;
    }
    case 'Processing':
      if (before !== 'Processing') await addEvent(db, o.id, 'payment', 'Payment of the difference seen — waiting for confirmations');
      break;
    case 'Expired':
      if (!(await dropChange(db, edit.id, 'expired'))) return;
      await addEvent(db, o.id, 'payment', 'The invoice for the difference expired unpaid: the change was dropped, its stock is back, and the order is as before.');
      if (inv.additionalStatus === 'PaidPartial') await strayMoney(env, o, inv.id, 'expired part paid');
      break;
    case 'Invalid':
      if (!(await dropChange(db, edit.id, 'cancelled'))) return;
      await addEvent(db, o.id, 'payment', `The invoice for the difference is Invalid: the change was dropped, its stock is back, and the order is as before.`);
      if (inv.additionalStatus === 'PaidPartial') await strayMoney(env, o, inv.id, 'was voided part paid');
      break;
  }
}

/** The owner drops a waiting change. Refused while a payment of the amount due is on its way; any other amount goes to Payment issues. */
export async function cancelChange(env: Env, s: Settings, orderId: string, author: string, fetchImpl?: typeof fetch): Promise<{ ok: true } | { ok: false; error: string }> {
  const edit = await pendingChange(env.DB, orderId);
  if (!edit) return { ok: false, error: 'No change is waiting for payment on this order.' };
  let partly = false;
  if (edit.invoice_id && edit.connection === connectionOf(env)) {
    let inv: Invoice | null;
    try {
      inv = await getInvoice(env, edit.invoice_id, fetchImpl);
      if (inv?.status === 'New') inv = await markInvoiceInvalid(env, edit.invoice_id, fetchImpl).then(() => getInvoice(env, edit.invoice_id!, fetchImpl));
    } catch {
      return { ok: false, error: 'The payment app did not answer, so the invoice could not be voided. Try again.' };
    }
    if (inv && (inv.status === 'Settled' || inv.status === 'Processing')) {
      await applyChangeInvoice(env, s, edit, inv);
      // A payment for another amount never applies the change, so the owner may still drop it: the money stays in Payment issues.
      if (invoiceAmountMatches({ amount_cents: edit.due_cents, currency: CURRENCY }, inv)) {
        return { ok: false, error: 'The buyer’s payment is already there, so the change can’t be cancelled.' };
      }
    }
    if (inv?.status === 'New') return { ok: false, error: 'The payment app did not void the invoice. Try again.' };
    partly = inv?.additionalStatus === 'PaidPartial';
  }
  if (!(await dropChange(env.DB, edit.id, 'cancelled'))) return { ok: false, error: 'The change was settled meanwhile. Reload the order.' };
  await addEvent(env.DB, orderId, 'edit', `Waiting change cancelled by ${author}: its stock is back, and the order is as before.`, author);
  if (partly) await strayMoney(env, (await getOrder(env.DB, orderId))!, edit.invoice_id!, 'was cancelled part paid');
  return { ok: true };
}

/** Re-reads the invoice of a waiting change, at most every `minAgeMs`; drops a change whose invoice was never saved. */
export async function refreshChange(env: Env, s: Settings, orderId: string, minAgeMs = 20_000, fetchImpl?: typeof fetch): Promise<void> {
  const edit = await pendingChange(env.DB, orderId);
  if (!edit) return;
  const checked = () => env.DB.prepare('UPDATE order_edits SET invoice_checked_at = ?2 WHERE id = ?1').bind(edit.id, Date.now()).run();
  if (!edit.invoice_id) {
    if (Date.now() - edit.created_at >= ORPHAN_MS && await dropChange(env.DB, edit.id, 'cancelled')) {
      await addEvent(env.DB, orderId, 'edit', 'A change was interrupted before its invoice was saved: it was dropped and the order is as before.');
    }
    return;
  }
  if (edit.invoice_checked_at && Date.now() - edit.invoice_checked_at < minAgeMs) return;
  // Stamped even when there is nothing to ask, so changes that can't be read don't crowd out the others in the cron.
  if (edit.connection !== connectionOf(env)) { await checked(); return; }
  try {
    const inv = await getInvoice(env, edit.invoice_id, fetchImpl);
    await checked();
    if (inv) await applyChangeInvoice(env, s, edit, inv);
  } catch (e) {
    // Stamped too, so one invoice that always fails does not stay at the head of the cron's queue.
    await checked().catch(() => undefined);
    console.error('change refresh failed', orderId, e instanceof Error ? e.name : 'Error');
  }
}

/** Missed webhooks, from the every-minute job. */
export async function refreshChanges(env: Env, s: Settings): Promise<void> {
  const { results } = await env.DB.prepare(
    `SELECT order_id FROM order_edits WHERE status = 'pending' AND (invoice_checked_at IS NULL OR invoice_checked_at < ?1) ORDER BY invoice_checked_at LIMIT 25`,
  ).bind(Date.now() - 4 * 60_000).all<{ order_id: string }>();
  for (const r of results ?? []) await refreshChange(env, s, r.order_id, 0);
}
