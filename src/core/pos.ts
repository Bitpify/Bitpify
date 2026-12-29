// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Point of sale: the rules that need no database (lib/pos.ts does the work).
 *
 * - The till sends which items, how many, discount codes, a tip choice, a note and an optional email. It never sends a
 *   price; an unknown field is refused, not ignored.
 * - The goods change hands at the counter, so only what can be handed over is sold there: no downloads, gift cards,
 *   pre-orders or backorders, and no price the cashier would have to type.
 * - `saleState` turns an order into what the till shows. It says "paid" only when the order is paid, which only the
 *   shop's payment state machine decides (lib/orders.ts).
 */
import { cleanPicks, mergeLines, type LineAddons, type Picks } from './addons.ts';
import { STOCK_KEY_RE, type Product } from './catalog.ts';
import { parseCodes } from './placeOrder.ts';
import { parseTipChoice, type TipChoice } from './pwyw.ts';
import { isOrderId, RETURN_REASONS, type ReturnReason } from './stock.ts';

export const MAX_SALE_LINES = 50;
export const SALE_KEY_RE = /^[a-f0-9]{32}$/;

/** What comes back in an exchange: pieces of an earlier order, why, and whether they can be sold again. */
export type SaleExchange = { orderId: string; lines: { slug: string; quantity: number }[]; reason: ReturnReason; restock: boolean };

export type Sale = {
  /** One per item, whatever was added to its pieces (core/addons.ts). */
  lines: { slug: string; quantity: number; addons: LineAddons[] }[];
  /** The same as the till sent them: a line of its own for each set of answers. */
  sent: { slug: string; quantity: number; picks: Picks }[];
  codes: string[];
  tip: TipChoice | null;
  note: string | null;
  email: string | null;
  locationId: number | null;
  /** Absent or null: an ordinary sale. */
  exchange?: SaleExchange | null;
  /** Made by the till for this sale (idempotency); null on a quote. */
  key: string | null;
  /** The total the cashier was shown, in cents; null on a quote. */
  expectCents: number | null;
};

const FIELDS = new Set(['lines', 'codes', 'tip', 'note', 'email', 'location', 'exchange', 'key', 'expect']);
const EMAIL = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[a-z]{2,}$/i;

const text = (v: unknown, max: number): string | null | false => {
  if (v == null || v === '') return null;
  if (typeof v !== 'string') return false;
  const t = v.replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length > max ? false : t || null;
};

function parseExchange(v: unknown): SaleExchange | null | false {
  if (v == null) return null;
  if (typeof v !== 'object' || Array.isArray(v)) return false;
  const { order, lines, reason, restock, ...rest } = v as Record<string, unknown>;
  if (Object.keys(rest).length || typeof order !== 'string' || !isOrderId(order) || typeof restock !== 'boolean') return false;
  if (typeof reason !== 'string' || !Object.hasOwn(RETURN_REASONS, reason) || !Array.isArray(lines) || !lines.length || lines.length > MAX_SALE_LINES) return false;
  const back: SaleExchange['lines'] = [];
  for (const l of lines as unknown[]) {
    const { slug, qty, ...more } = (l && typeof l === 'object' ? l : {}) as Record<string, unknown>;
    if (Object.keys(more).length || typeof slug !== 'string' || !STOCK_KEY_RE.test(slug) || !Number.isInteger(qty) || (qty as number) < 1 || (qty as number) > 1000 || back.some((x) => x.slug === slug)) return false;
    back.push({ slug, quantity: qty as number });
  }
  return { orderId: order, lines: back, reason: reason as ReturnReason, restock };
}

/** The body of a quote or a charge, or what is wrong with it. */
export function parseSale(body: unknown, charge: boolean): { ok: true; sale: Sale } | { ok: false; error: string } {
  const bad = (error: string) => ({ ok: false as const, error });
  if (!body || typeof body !== 'object' || Array.isArray(body)) return bad('Bad request.');
  const b = body as Record<string, unknown>;
  if (Object.keys(b).some((k) => !FIELDS.has(k))) return bad('Bad request.');
  if (!Array.isArray(b.lines) || !b.lines.length) return bad('Add an item first.');
  if (b.lines.length > MAX_SALE_LINES) return bad(`A sale can have up to ${MAX_SALE_LINES} different items.`);
  const sent: Sale['sent'] = [];
  for (const l of b.lines as unknown[]) {
    if (!l || typeof l !== 'object' || Array.isArray(l)) return bad('Bad request.');
    const { slug, qty, addons, ...rest } = l as Record<string, unknown>;
    // A price sent by the till is refused, not ignored: prices only come from the products.
    if (Object.keys(rest).length) return bad('Prices come from the shop and can’t be changed here.');
    if (typeof slug !== 'string' || !STOCK_KEY_RE.test(slug)) return bad('Bad request.');
    if (!Number.isInteger(qty) || (qty as number) < 1 || (qty as number) > 200) return bad('A quantity must be a whole number, 1 or more.');
    const picks = cleanPicks(addons);
    if (!picks) return bad('Bad request.');
    sent.push({ slug, quantity: qty as number, picks });
  }
  const lines = mergeLines(sent, () => true);
  if ('clash' in lines) return bad('Bad request.');
  const codes = parseCodes(b.codes, null);
  if (!codes) return bad('That is not a discount code.');
  const tip = parseTipChoice(b.tip);
  if (tip === 'invalid') return bad('That tip is not offered.');
  const exchange = parseExchange(b.exchange);
  if (exchange === false) return bad('Bad request.');
  if (exchange && tip) return bad('An exchange has no tip.');
  const note = text(b.note, 500);
  if (note === false) return bad('The note is too long.');
  const email = text(b.email, 254);
  if (email === false || (email && !EMAIL.test(email))) return bad('That email address doesn’t look right. Correct it, or leave it empty.');
  if (b.location != null && !Number.isSafeInteger(b.location)) return bad('Bad request.');
  if (charge && (typeof b.key !== 'string' || !SALE_KEY_RE.test(b.key) || !Number.isSafeInteger(b.expect))) return bad('Bad request.');
  return {
    ok: true,
    sale: { lines, sent, codes, tip, note, email, locationId: (b.location as number | null | undefined) ?? null, exchange, key: charge ? (b.key as string) : null, expectCents: charge ? (b.expect as number) : null },
  };
}

/** Why a product can't be sold at the counter (staff text), or null. */
export function counterBlock(p: Pick<Product, 'status' | 'giftCard' | 'kind' | 'preorderNote' | 'pwyw' | 'unpriced' | 'bundle'>): string | null {
  if (p.status !== 'active') return 'it is not for sale (draft or archived)';
  if (p.giftCard) return 'gift cards are emailed, so they are sold in the online store only';
  if (p.kind === 'digital') return 'downloads are emailed, so they are sold in the online store only';
  if (p.preorderNote) return 'it is a pre-order, and nothing can be handed over yet';
  if (p.pwyw) return 'its buyer names the price, which only works in the online store';
  if (p.unpriced) return 'it is priced in BTC and there is no exchange rate right now';
  if (p.bundle && !p.bundle.sellable) return 'one of the items in this bundle can’t be sold right now';
  return null;
}

// ── What the till shows ──────────────────────────────────────────────────

export type SaleState = 'creating' | 'no_invoice' | 'held' | 'waiting' | 'part_paid' | 'seen' | 'paid' | 'underpaid' | 'expired' | 'late' | 'attention' | 'cancelled';

export type SaleOrder = {
  status: string; flag?: string | null; issue?: string | null; issue_resolved_at?: number | null;
  invoice_status?: string | null; invoice_additional?: string | null; invoice_hold?: string | null; stock_release_at?: number | null;
};

/** `creating`: the payment app is being asked for the invoice at this moment. */
export function saleState(o: SaleOrder, creating = false): SaleState {
  const openIssue = !!o.issue && !o.issue_resolved_at;
  switch (o.status) {
    case 'paid':
    case 'shipped': return o.flag === 'needs_attention' ? 'attention' : 'paid';
    case 'cancelled':
    case 'expired': return openIssue || o.flag === 'needs_attention' ? 'late' : o.status === 'cancelled' ? 'cancelled' : 'expired';
    case 'reserved': return creating ? 'creating' : 'no_invoice';
    case 'awaiting_payment':
      if (openIssue && o.issue === 'underpaid') return 'underpaid';
      if (o.flag === 'needs_attention') return 'attention';
      if (o.flag === 'processing' || o.invoice_status === 'Processing') return 'seen';
      if (o.flag === 'invoice_expired' || o.stock_release_at != null) return 'expired';
      if (o.invoice_hold === 'pending' && o.invoice_status === 'New') return 'held';
      if (o.invoice_additional === 'PaidPartial') return 'part_paid';
      return 'waiting';
    default: return 'attention';
  }
}

/** Still needs someone: shown in the till's list of open sales. */
export const isOpenState = (s: SaleState) => !['paid', 'cancelled', 'late'].includes(s);

/** Heading, text and tone (admin badge colours) of each state. */
export function stateText(s: SaleState, o: { confirmations: number; status: string }): { title: string; text: string; tone: 'ok' | 'info' | 'warn' | 'bad' | '' } {
  switch (s) {
    case 'creating': return { title: 'Making the invoice', text: 'One moment.', tone: 'info' };
    case 'no_invoice': return { title: 'No invoice yet', text: 'The payment app did not make an invoice. The items are held. Try again, or cancel the sale.', tone: 'bad' };
    case 'held': return { title: 'Waiting for approval', text: 'Your payment app holds this invoice until the owner approves it there. The customer can’t pay yet.', tone: 'warn' };
    case 'waiting': return { title: 'Waiting for payment', text: 'The customer scans the code with a Bitcoin wallet.', tone: 'warn' };
    case 'part_paid': return { title: 'Part paid', text: 'Less than the total has arrived. The code now asks for the rest. Not paid yet.', tone: 'warn' };
    case 'seen': return { title: 'Payment seen, not confirmed', text: `Not paid yet: this shop waits for ${o.confirmations === 1 ? '1 confirmation' : `${o.confirmations} confirmations`} on the Bitcoin network. You can leave this sale open and start the next one.`, tone: 'info' };
    case 'paid': return { title: 'Paid', text: 'Hand over the goods.', tone: 'ok' };
    case 'underpaid': return { title: 'Underpaid', text: 'The invoice ran out before the full amount arrived. Not paid: keep the goods. The owner decides in Orders → Payment issues.', tone: 'bad' };
    case 'expired': return { title: 'Expired', text: o.status === 'expired' ? 'Nobody paid in time. The items are back in stock.' : 'Nobody paid in time. Make a new code, or cancel the sale.', tone: 'bad' };
    case 'late': return { title: 'Paid after the sale closed', text: 'Money arrived for a sale that was already closed. Keep the goods. The owner decides in Orders → Payment issues.', tone: 'bad' };
    case 'cancelled': return { title: 'Cancelled', text: 'The items are back in stock.', tone: '' };
    case 'attention': return { title: 'Needs the owner', text: 'Something is wrong with this payment. Keep the goods until the owner has looked at the order.', tone: 'bad' };
  }
}

// ── The payment app's answer ─────────────────────────────────────────────
// GET …/invoices/{id}/payment-methods (Greenfield API): paymentMethodId, destination, paymentLink, due, payments[].

export type PayTarget = { uri: string; btc: string };

const rows = (body: unknown) => (Array.isArray(body) ? body : []).filter((m): m is Record<string, unknown> => !!m && typeof m === 'object');
/** What fits in the QR encoder (lib/qr.ts), in bytes. */
const QR_MAX = 210;

/** The on-chain address and amount still due, as a payment link a wallet reads. Null when the app doesn't say, or nothing is due. */
export function payTarget(body: unknown): PayTarget | null {
  for (const m of rows(body)) {
    if (!/^BTC(-(CHAIN|OnChain))?$/i.test(String(m.paymentMethodId ?? m.paymentMethod ?? ''))) continue;
    const to = String(m.destination ?? '');
    const due = String(m.due ?? '');
    if (!/^[a-zA-Z0-9]{14,100}$/.test(to) || !/^\d{1,8}(\.\d{1,8})?$/.test(due) || !(Number(due) > 0)) continue;
    // The app's own link may carry more than the address (payjoin, for one). Used only when it is for this address and this amount.
    const link = typeof m.paymentLink === 'string' ? m.paymentLink : '';
    const q = link.indexOf('?');
    const ours = q > 0 && link.slice(0, q).toLowerCase() === `bitcoin:${to}`.toLowerCase()
      && Number(new URLSearchParams(link.slice(q + 1)).get('amount')) === Number(due) && /^[\x21-\x7e]+$/.test(link) && link.length <= QR_MAX;
    return { uri: ours ? link : `bitcoin:${to}?amount=${due}`, btc: due };
  }
  return null;
}

/** True when any payment that still counts is on the invoice, on any method. */
export const hasPayment = (body: unknown): boolean => rows(body).some((m) => (Array.isArray(m.payments) ? m.payments : [])
  .some((p) => !!p && typeof p === 'object' && !/^invalid$/i.test(String((p as Record<string, unknown>).status ?? ''))));
