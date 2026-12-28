// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Exchanges at the counter: the customer brings something back and takes something else, in one sale. The new items are
 * an ordinary counter sale (lib/pos.ts); what the customer paid for the returned ones comes off it as a credit, worked
 * out as for any exchange (lib/exchanges.ts).
 *
 * - The till looks an order up by its number, which is on the receipt and in the buyer's emails. It is told which items
 *   can come back, and nothing about the buyer.
 * - Off by default. The owner sets for how many days after the sale; staff who can open Orders have no limit.
 * - The return is written with the sale and counts once the sale is paid (at once when nothing is left to pay). A sale
 *   that is cancelled or runs out leaves everything as it was: the customer keeps the old items.
 */
import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types';
import { fillStatement } from '../core/backorders';
import { priceMixedExchange } from '../core/exchange';
import { htmlCacheBump } from '../core/htmlCacheVersion';
import type { TaxLine, TaxTerms } from '../core/orderTax';
import type { SaleExchange } from '../core/pos';
import { isOrderId, RETURN_REASONS, type ReturnReason } from '../core/stock';
import type { OrderView, Settings } from '../types';
import { addonNames } from './addons';
import { exchangeBlocked, listReturnRows, returnedPieces, returnedValue, returnGuard, type ItemQty } from './exchanges';
import { getLines, getOrder } from './orders';
import { fmtDate } from './util';

export const MAX_EXCHANGE_DAYS = 365;
export const exchangeOn = (s: Pick<Settings, 'pos_exchange_days'>) => s.pos_exchange_days > 0;

type Found = { ok: true; order: OrderView } | { ok: false; error: string; /** No such order: counted, so numbers can't be tried out (routes/admin/pos.tsx). */ unknown?: true };

/** The order, if its items may be exchanged here. `anyAge`: staff who can open Orders. */
async function exchangeable(db: D1Database, s: Settings, id: string, anyAge: boolean, t = Date.now()): Promise<Found> {
  const no = (error: string): Found => ({ ok: false, error });
  if (!exchangeOn(s)) return no('Exchanges at the counter are turned off (Settings → Point of sale).');
  const o = isOrderId(id) ? await getOrder(db, id) : null;
  if (!o) return { ok: false, error: 'No order has this number. It is on the receipt and in the customer’s emails.', unknown: true };
  const blocked = await exchangeBlocked(db, o, true);
  if (blocked) return no(blocked);
  // Sold without VAT to a business abroad: what is handed over here is another sale.
  if (o.vat_reverse) return no('This order was sold under reverse charge. Record the return in Orders and sell the new items separately.');
  const since = o.delivered_at ?? o.shipped_at ?? o.paid_at ?? o.created_ms;
  if (!anyAge && since < t - s.pos_exchange_days * 86_400_000) return no(`This was sold more than ${s.pos_exchange_days} days ago (${fmtDate(since, false)}). Someone who can open Orders can still exchange it.`);
  return { ok: true, order: o };
}

export type Lookup = { ok: true; id: string; sold: string; lines: { slug: string; name: string; left: number; /** What was added, by name; not what the buyer typed. */ extras: string }[]; reasons: { id: string; label: string }[] } | { ok: false; error: string; unknown?: true };

/** For the till: what of an order can come back. Nothing about the buyer. */
export async function lookupExchange(db: D1Database, s: Settings, id: string, anyAge: boolean): Promise<Lookup> {
  // Typed by hand: the letters may be in the wrong case.
  const f = await exchangeable(db, s, id.trim().replace(/^(.+)-(\d{8})-([0-9a-f]{8})$/i, (_, p: string, d: string, h: string) => `${p.toUpperCase()}-${d}-${h.toLowerCase()}`), anyAge);
  if (!f.ok) return f;
  const o = f.order, [lines, rows] = await Promise.all([getLines(db, o.id), listReturnRows(db, o.id)]), gone = returnedPieces(rows);
  const open = lines.filter((l) => !l.digital && !l.giftCard).map((l) => ({ slug: l.slug, name: l.name, left: l.quantity - (gone.get(l.slug) ?? 0), extras: addonNames(l.addons).slice(2, -1) })).filter((l) => l.left > 0);
  if (!open.length) return { ok: false, error: 'Nothing of this order can come back: it was all returned or exchanged, or it is not a physical item.' };
  return { ok: true, id: o.id, sold: fmtDate(o.paid_at ?? o.created_ms, false), lines: open, reasons: Object.entries(RETURN_REASONS).map(([k, label]) => ({ id: k, label })) };
}

export type Credit = {
  order: OrderView; returned: (ItemQty & { name: string })[]; reason: ReturnReason; restock: boolean;
  /** Off the new items, in the units they are priced in (before VAT when VAT is added on top). */
  discountCents: number;
  /** Of what the customer paid for the old order, used up by this sale. */
  creditCents: number;
  /** The new items cost less: what is left for the customer. */
  refundCents: number;
  seen: number; lockedCents: number;
};

/** The credit for what comes back, against new items with these terms and discounts. */
export async function counterCredit(db: D1Database, s: Settings, x: SaleExchange, anyAge: boolean, sale: { terms: TaxTerms; lines: TaxLine[]; discountCents: number }): Promise<{ ok: true; credit: Credit } | { ok: false; error: string; unknown?: true }> {
  const f = await exchangeable(db, s, x.orderId, anyAge);
  if (!f.ok) return f;
  const back = await returnedValue(db, f.order, x.lines);
  if (!back.ok) return back;
  const card = back.returned.find((r) => back.lines.find((l) => l.slug === r.slug)?.giftCard);
  if (card) return { ok: false, error: `${card.name} is a gift card and can’t be exchanged.` };
  const m = priceMixedExchange({ paidLines: back.paidLines, returned: back.returned, terms: sale.terms, replacement: sale.lines, refundableCents: back.refundableCents, baseDiscountCents: sale.discountCents });
  if (m.returnedCents > 0 && m.creditCents + m.refundCents <= 0) return { ok: false, error: 'What the customer paid for this order was already refunded, so there is nothing to exchange.' };
  return { ok: true, credit: { order: f.order, returned: back.returned, reason: x.reason, restock: x.restock, discountCents: m.discountCents, creditCents: m.creditCents, refundCents: m.refundCents, seen: back.seen, lockedCents: back.lockedCents } };
}

/** Written with the new sale: the return, and the check that nothing of the old order moved. */
export const returnStatements = (db: D1Database, c: Credit, saleId: string, by: string, t: number): D1PreparedStatement[] => [
  db.prepare(
    `INSERT INTO order_returns (order_id, lines, reason, note, restocked, refund_cents, author, created_at, exchange_order_id, credit_cents, counter_restock)
     VALUES (?1, ?2, ?3, '', 0, ?4, ?5, ?6, ?7, ?8, ?9)`,
  ).bind(c.order.id, JSON.stringify(c.returned.map((l) => ({ slug: l.slug, quantity: l.quantity }))), c.reason, c.refundCents, by, t, saleId, c.creditCents, c.restock ? 1 : 0),
  returnGuard(db, c.order, c.seen, c.lockedCents),
  db.prepare("UPDATE return_requests SET status = 'closed', closed_at = ?2 WHERE order_id = ?1 AND status = 'open'").bind(c.order.id, t),
];

/**
 * The new sale is handed over, so the returned items are the shop's: back in stock at the location of the sale, if the
 * cashier said so. In the batch that hands it over (lib/posPaid.ts); once, because the last statement closes the return.
 */
export function receiveStatements(db: D1Database, saleId: string, t: number): D1PreparedStatement[] {
  const BACK = `FROM order_returns r JOIN orders n ON n.id = r.exchange_order_id AND n.status = 'shipped'
      LEFT JOIN pos_sales p ON p.order_id = r.exchange_order_id, json_each(r.lines) j
      JOIN order_line_stock v ON v.order_id = r.order_id AND v.line_slug = json_extract(j.value, '$.slug')
      JOIN stock s ON s.slug = v.slug
     WHERE r.exchange_order_id = ?1 AND r.received_at IS NULL AND r.counter_restock = 1`;
  const UNITS = "SUM(json_extract(j.value, '$.quantity') * v.per_unit)";
  return [
    db.prepare(`INSERT INTO stock_moves (slug, location_id, units) SELECT v.slug, p.location_id, ${UNITS} ${BACK} AND p.location_id IS NOT NULL GROUP BY v.slug`).bind(saleId),
    db.prepare(`UPDATE stock SET qty = stock.qty + b.units, updated_at = ?2 FROM (SELECT v.slug AS slug, ${UNITS} AS units ${BACK} AND p.location_id IS NULL GROUP BY v.slug) AS b WHERE stock.slug = b.slug`).bind(saleId, new Date(t).toISOString()),
    db.prepare("UPDATE order_returns SET received_at = ?2, restocked = counter_restock WHERE exchange_order_id = ?1 AND counter_restock IS NOT NULL AND received_at IS NULL AND EXISTS (SELECT 1 FROM orders WHERE id = ?1 AND status = 'shipped')").bind(saleId, t),
    htmlCacheBump(db),
    fillStatement(db, t),
  ];
}

export type SaleReturn = { orderId: string; items: { name: string; quantity: number }[]; refundCents: number; received: boolean };
/** What came back with this sale, or null when it is no exchange. */
export async function returnOfSale(db: D1Database, saleId: string): Promise<SaleReturn | null> {
  const r = await db.prepare('SELECT order_id, lines, refund_cents, received_at FROM order_returns WHERE exchange_order_id = ?1 AND counter_restock IS NOT NULL').bind(saleId).first<{ order_id: string; lines: string; refund_cents: number; received_at: number | null }>();
  if (!r) return null;
  const name = new Map((await getLines(db, r.order_id)).map((l) => [l.slug, l.name]));
  return { orderId: r.order_id, items: (JSON.parse(r.lines) as ItemQty[]).map((l) => ({ name: name.get(l.slug) ?? l.slug, quantity: l.quantity })), refundCents: r.refund_cents, received: r.received_at !== null };
}
