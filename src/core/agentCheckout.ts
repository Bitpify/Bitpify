// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * UCP carts and checkouts (docs/ucp.md): what an AI assistant may send, and the answer it gets, in the shapes of the
 * pinned version (core/ucp.ts). Pure: lib/agentCheckout.ts loads, prices and saves.
 *
 * An assistant fills in items, discount codes, the buyer and the delivery. It can never place the order: a checkout that
 * lacks nothing says `requires_escalation`, and its `continue_url` leads the buyer to the shop's own checkout.
 */
import { countryCode } from './countries';
import { fitsRule, type QuantityRule } from './quantityRules.ts';
import { CAP_CART, CAP_CHECKOUT, CAP_DISCOUNT, CAP_FULFILLMENT, UCP_VERSION } from './ucp';
import { isEmail } from '../lib/util';

export type Severity = 'recoverable' | 'requires_buyer_input' | 'requires_buyer_review' | 'unrecoverable';
export type Message =
  | { type: 'error'; code: string; content: string; severity: Severity; path?: string }
  | { type: 'warning' | 'info'; code: string; content: string; path?: string };
export const error = (code: string, content: string, path?: string, severity: Severity = 'recoverable'): Message => ({ type: 'error', code, content, severity, ...(path ? { path } : {}) });
export const note = (type: 'warning' | 'info', code: string, content: string, path?: string): Message => ({ type, code, content, ...(path ? { path } : {}) });

export const MAX_LINES = 20;
const MAX_ADDRESSES = 5, MAX_CODES = 5;

// ── What is asked for ───────────────────────────────────────────────────

export type Address = { id: string; first_name?: string; last_name?: string; phone_number?: string; street_address?: string; extended_address?: string; address_locality?: string; address_region?: string; postal_code?: string; /** The code of a country the shop knows, else what was sent. */ address_country?: string };
export type Buyer = { first_name?: string; last_name?: string; email?: string; phone_number?: string };
/** Everything about the person: sealed when it is saved. */
export type Person = { buyer?: Buyer; addresses?: Address[]; selected?: string; /** A postal code said before there was an address. */ postal?: string };
/** The rest of what was asked for. `rate`: the delivery option; `by`: how it gets to the buyer. */
export type Wants = { codes: string[]; by: 'shipping' | 'pickup'; rate: number | null; country: string | null; lang: string | null };
export type Asked = { cartId: string | null; lines: { id: string; quantity: number; unit: boolean }[]; wants: Wants; person: Person };

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
/** One line of text a person typed: no control or direction characters, cut to a length. */
const text = (v: unknown, max: number): string | undefined => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) || undefined : undefined);
const clean = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

function address(v: unknown, i: number): Address {
  const a = isObj(v) ? v : {}, land = text(a.address_country, 80);
  return clean({
    id: text(a.id, 64) ?? `address_${i + 1}`, first_name: text(a.first_name, 100), last_name: text(a.last_name, 100), phone_number: text(a.phone_number, 40), street_address: text(a.street_address, 200),
    extended_address: text(a.extended_address, 100), address_locality: text(a.address_locality, 100), address_region: text(a.address_region, 60), postal_code: text(a.postal_code, 20), address_country: countryCode(land) ?? land,
  });
}

/** Reads a create or update request. Only what has no meaning at all is refused here; what the shop can't do is said in the answer. */
export function readRequest(body: unknown, kind: 'cart' | 'checkout'): Asked | { bad: string } {
  if (!isObj(body)) return { bad: 'the body must be a JSON object' };
  const cartId = kind === 'checkout' && body.cart_id !== undefined ? (typeof body.cart_id === 'string' ? body.cart_id.slice(0, 200) : '') : null;
  if (cartId === '') return { bad: 'cart_id must be the id of a cart' };
  const items = cartId && body.line_items === undefined ? [] : body.line_items;
  if (!Array.isArray(items)) return { bad: 'line_items must be an array' };
  if (items.length > MAX_LINES) return { bad: `at most ${MAX_LINES} line_items` };
  const lines: Asked['lines'] = [];
  for (const [i, l] of items.entries()) {
    const id = isObj(l) && isObj(l.item) && typeof l.item.id === 'string' ? l.item.id.trim().slice(0, 200) : '';
    if (!id) return { bad: `line_items[${i}].item.id must be the id of a product or variant` };
    if (!Number.isSafeInteger(l.quantity) || l.quantity < 1) return { bad: `line_items[${i}].quantity must be a whole number from 1` };
    const u = l.item.quantity_unit, had = lines.find((x) => x.id === id);
    // Everything here is sold by the piece. Another unit is said back, never converted in silence.
    const unit = u === undefined || (isObj(u) && (u.unit ?? 'C62') === 'C62' && !u.scale);
    if (had) { had.quantity += l.quantity; had.unit &&= unit; } else lines.push({ id, quantity: l.quantity, unit });
  }
  const b = isObj(body.buyer) ? body.buyer : null, ctx = isObj(body.context) ? body.context : {};
  const codes = isObj(body.discounts) && body.discounts.codes !== undefined ? body.discounts.codes : [];
  if (!Array.isArray(codes) || !codes.every((x) => typeof x === 'string')) return { bad: 'discounts.codes must be an array of strings' };
  const methods = kind === 'checkout' && isObj(body.fulfillment) && body.fulfillment.methods !== undefined ? body.fulfillment.methods : [];
  if (!Array.isArray(methods) || !methods.every(isObj)) return { bad: 'fulfillment.methods must be an array of objects' };
  // One delivery per order: the method that carries the items, or the first one with a choice in it.
  const m = methods.find((x) => Array.isArray(x.line_item_ids) && x.line_item_ids.length) ?? methods.find((x) => x.selected_destination_id != null || Array.isArray(x.destinations)) ?? methods[0];
  const by = m?.type === 'pickup' || (m && m.type === undefined && m.id === 'pickup') ? 'pickup' as const : 'shipping' as const;
  const addresses = by === 'shipping' && Array.isArray(m?.destinations) ? m.destinations.slice(0, MAX_ADDRESSES).map(address) : [];
  // To pick something up there is no address; another method may still say which country the buyer is in.
  const elsewhere = methods.flatMap((x) => (Array.isArray(x.destinations) ? x.destinations : [])).map((x) => (isObj(x) ? countryCode(text(x.address_country, 80)) : null)).find(Boolean) ?? null;
  const selected = typeof m?.selected_destination_id === 'string' ? m.selected_destination_id.slice(0, 64) : undefined;
  const group = Array.isArray(m?.groups) && isObj(m.groups[0]) ? m.groups[0] : null;
  // A place to pick up at is a delivery option of the shop, so either id says which.
  const option = by === 'pickup' ? selected ?? group?.selected_option_id : group?.selected_option_id;
  const lang = text(ctx.language, 35)?.toLowerCase().split('-')[0] ?? null;
  return {
    cartId, lines,
    wants: { codes: [...new Set(codes.map((x: string) => x.trim().slice(0, 40).toUpperCase()).filter(Boolean))].slice(0, MAX_CODES), by, rate: typeof option === 'string' && /^\d{1,15}$/.test(option) ? Number(option) : null, country: countryCode(text(ctx.address_country, 80)) ?? elsewhere, lang },
    person: clean({
      buyer: b ? clean({ first_name: text(b.first_name, 100), last_name: text(b.last_name, 100), email: text(b.email, 254)?.toLowerCase(), phone_number: text(b.phone_number, 40) }) : undefined,
      addresses: addresses.length ? addresses : undefined, selected: addresses.length ? (addresses.some((a) => a.id === selected) ? selected : addresses[0]!.id) : undefined, postal: text(ctx.postal_code, 20),
    }),
  };
}

export const addressOf = (p: Person): Address | null => p.addresses?.find((a) => a.id === p.selected) ?? p.addresses?.[0] ?? null;
const joined = (...x: (string | undefined)[]) => x.filter(Boolean).join(' ') || undefined;

/** The person as the fields of the shop's checkout. It has one field for a name, and none for a region. */
export function checkoutFields(p: Person): { name?: string; email?: string; phone?: string; address?: string; city?: string; postalCode?: string } {
  const a = addressOf(p), b = p.buyer ?? {};
  return clean({
    name: joined(a?.first_name, a?.last_name) ?? joined(b.first_name, b.last_name), email: b.email, phone: a?.phone_number ?? b.phone_number,
    address: a ? [a.street_address, a.extended_address].filter(Boolean).join(', ') || undefined : undefined,
    city: a ? [a.address_locality, a.address_region].filter(Boolean).join(', ') || undefined : undefined, postalCode: a?.postal_code,
  });
}

/** The nearest quantity this item is sold in: whole cases, at least the smallest order, at most what is there. 0: none. */
export function fitQuantity(want: number, rule: QuantityRule, stock: number | null): number {
  const top = Math.min(rule.max, stock === null ? rule.max : Math.floor(Math.max(0, stock) / rule.step) * rule.step);
  if (top < rule.min) return 0;
  const n = Math.min(top, Math.max(rule.min, Math.ceil(want / rule.step) * rule.step));
  return fitsRule(rule, n) ? n : 0;
}

// ── The answer ──────────────────────────────────────────────────────────

export type Row = { slug: string; quantity: number; title: string; priceCents: number; imageUrl: string | null; /** Why it can't be bought any more. */ gone?: 'item_unavailable' | 'out_of_stock' };
type Rate = { id: number; name: string; priceCents: number; kind: 'ship' | 'pickup' | 'locker'; area?: string; local?: unknown };
/** What lib/cartPreview.ts answers, as far as it is used here. */
export type Priced = {
  subtotalCents: number; grandTotalCents: number; shippingCents: number | null; digitalOnly: boolean; /** Why the shop's own rules stop it, and what checkout asks that has to be answered (core/checkoutParts.ts). */ stops?: string[]; asks?: string[]; freeShipping: boolean; shippingTitle: string | null; minOrderCents?: number;
  discounts: { title: string | null; subscription: boolean; code?: string; amountCents: number }[]; codes: string[]; codeErrors: { code: string; message: string }[];
  shipping: { rates: Rate[]; selected: number | null; error: string | null; phone: 'off' | 'optional' | 'required'; asksPostal?: true } | null;
  tax: { rate: string; vatCents: number; added: boolean } | null; duty?: { mode: string; cents: number };
};
/** Which of the optional parts the assistant's platform understands (lib/ucpAgents.ts). */
export type Speaks = { discount: boolean; fulfillment: boolean };

const cap = (name: string) => ({ [name]: [{ version: UCP_VERSION }] });
export const envelope = (kind: 'cart' | 'checkout', speaks: Speaks) => ({
  version: UCP_VERSION, status: 'success' as const,
  capabilities: { ...cap(kind === 'cart' ? CAP_CART : CAP_CHECKOUT), ...(speaks.discount ? cap(CAP_DISCOUNT) : {}), ...(kind === 'checkout' && speaks.fulfillment ? cap(CAP_FULFILLMENT) : {}) },
  ...(kind === 'checkout' ? { payment_handlers: {} } : {}),
});
/** No cart or checkout to speak of: why, and where a person can go on. */
export const refusal = (kind: 'cart' | 'checkout', messages: Message[], continueUrl: string) => ({ ucp: { version: UCP_VERSION, status: 'error' as const, capabilities: cap(kind === 'cart' ? CAP_CART : CAP_CHECKOUT) }, messages, continue_url: continueUrl });

/** What is still missing before the buyer only has to check and pay. An assistant asks its user; the shop's checkout asks for it too. */
function missing(p: Person, q: Priced, w: Wants, speaks: Speaks): Message[] {
  const f = checkoutFields(p), a = addressOf(p), out: Message[] = [], need = (v: unknown, path: string, what: string) => { if (!v) out.push(error('missing', `${what} is missing.`, path)); };
  need(f.email, '$.buyer.email', 'The buyer’s email address');
  if (f.email && !isEmail(f.email)) out.push(error('invalid', 'This is not an email address.', '$.buyer.email'));
  const ship = !q.digitalOnly && w.by === 'shipping', rate = q.shipping?.rates.find((x) => x.id === q.shipping!.selected);
  if (!ship || !speaks.fulfillment) { need(f.name, '$.buyer.first_name', 'The buyer’s name'); }
  if (!q.digitalOnly && !speaks.fulfillment) out.push(error('delivery', 'The buyer enters the address and picks the delivery on the shop’s checkout.', undefined, 'requires_buyer_input'));
  if (q.digitalOnly || !speaks.fulfillment) return out;
  if (ship) {
    if (!a) return [...out, error('missing', 'A delivery address is missing.', '$.fulfillment.methods[0].destinations')];
    const at = `$.fulfillment.methods[0].destinations[${Math.max(0, p.addresses!.indexOf(a))}]`;
    need(f.name, `${at}.first_name`, 'The name of who receives it');
    if (a.address_country && !countryCode(a.address_country)) out.push(error('invalid', 'The country is not one this shop knows. Send its code of two letters, such as DE.', `${at}.address_country`));
    else need(a.address_country, `${at}.address_country`, 'The country');
    if (rate?.kind !== 'locker') { need(a.street_address, `${at}.street_address`, 'The street address'); need(a.address_locality, `${at}.address_locality`, 'The city'); }
    if (rate?.kind !== 'locker' || q.shipping?.asksPostal) need(a.postal_code, `${at}.postal_code`, 'The postal code');
    if (countryCode(a.address_country) && q.shipping?.error && !(q.shipping.asksPostal && !a.postal_code)) out.push(error('address_undeliverable', q.shipping.error, at));
    else if (countryCode(a.address_country) && q.shipping && !q.shipping.error && q.shipping.rates.length && q.shipping.rates.every((x) => x.kind === 'pickup')) out.push(error('address_undeliverable', 'The shop does not ship this to there. It can be picked up: use the method "pickup".', at));
  } else if (!q.shipping) out.push(error('missing', 'Send the buyer’s country to see where this can be picked up.', '$.context.address_country'));
  else if (!rate || rate.kind !== 'pickup') out.push(error('missing', q.shipping?.rates.some((x) => x.kind === 'pickup') ? 'Choose where to pick it up.' : 'The shop offers no pickup for this. Use the method "shipping".', '$.fulfillment.methods[0].selected_destination_id'));
  if (q.shipping?.phone === 'required') need(f.phone, '$.buyer.phone_number', 'A phone number for the delivery');
  if (rate?.kind === 'locker') out.push(error('parcel_locker', 'The buyer picks the parcel locker on the shop’s checkout.', undefined, 'requires_buyer_input'));
  if (Array.isArray(rate?.local) && rate.local.length) out.push(error('delivery_time', 'The buyer picks the delivery time on the shop’s checkout.', undefined, 'requires_buyer_input'));
  return out;
}

const free = (cents: number) => [{ type: 'total', amount: cents }];
function fulfillment(p: Person, q: Priced, w: Wants, ids: string[]) {
  const rates = q.shipping?.rates ?? [], places = rates.filter((x) => x.kind === 'pickup'), sent = rates.filter((x) => x.kind !== 'pickup'), a = addressOf(p);
  const told = (x: Rate) => (x.kind === 'locker' ? { description: { plain: 'To a parcel locker or parcel shop, picked on the shop’s checkout.' } } : x.local ? { description: { plain: 'Delivered by the shop itself.' } } : {});
  const option = (x: Rate) => ({ id: String(x.id), title: x.name, ...told(x), totals: free(x.priceCents) });
  const on = (list: Rate[]) => list.find((x) => x.id === q.shipping?.selected);
  const shipping = {
    id: 'shipping', type: 'shipping', line_item_ids: w.by === 'shipping' ? ids : [],
    ...(p.addresses?.length ? { destinations: p.addresses.map((x) => ({ type: 'shipping_address', ...x })), selected_destination_id: a!.id } : {}),
    ...(w.by === 'shipping' && sent.length ? { groups: [{ id: 'parcel', line_item_ids: ids, options: sent.map(option), selected_option_id: on(sent) ? String(on(sent)!.id) : null }] } : {}),
  };
  const picked = w.by === 'pickup' ? on(places) : undefined;
  const pickup = {
    id: 'pickup', type: 'pickup', line_item_ids: w.by === 'pickup' ? ids : [], destinations: places.map((x) => ({ type: 'business_location', id: String(x.id), name: x.area || x.name })), ...(picked ? { selected_destination_id: String(picked.id) } : {}),
    ...(picked ? { groups: [{ id: 'pickup', line_item_ids: ids, options: [option(picked)], selected_option_id: String(picked.id) }] } : {}),
  };
  return { methods: w.by === 'pickup' ? [pickup, shipping] : [shipping, ...(places.length ? [pickup] : [])] };
}

const codeProblem = (message: string) => (message === 'This code isn’t valid.' ? 'discount_code_invalid' : /combined/.test(message) ? 'discount_code_combination_disallowed' : 'discount_code_user_ineligible');

export type View = { id: string; kind: 'cart' | 'checkout'; status: 'open' | 'canceled'; expiresAt: number; continueUrl: string; currency: string; links: { type: string; url: string; title: string }[]; rows: Row[]; wants: Wants; person: Person; priced: Priced; speaks: Speaks; /** Said by the request itself: an item left out, a quantity changed. */ said: Message[]; /** The smallest order in words. */ least: string | null };

/** The cart or checkout as the assistant reads it. */
export function answer(v: View): Record<string, any> {
  const q = v.priced, ids = v.rows.map((r) => r.slug), canceled = v.status === 'canceled';
  const line = (r: Row) => { const n = r.priceCents * r.quantity; return { id: r.slug, item: { id: r.slug, title: r.title, price: r.priceCents, ...(r.imageUrl ? { image_url: r.imageUrl } : {}) }, quantity: r.quantity, totals: [{ type: 'subtotal', amount: n }, { type: 'total', amount: n }] }; };
  const rate = q.shipping?.rates.find((x) => x.id === q.shipping!.selected), added = q.tax?.added ? q.tax.vatCents : 0;
  const off = q.discounts.filter((d) => d.amountCents > 0).map((d) => ({ title: d.title ?? 'Discount', amount: d.amountCents, ...(d.code ? { code: d.code } : { automatic: true }) }));
  const totals = [
    { type: 'subtotal', display_text: 'Subtotal', amount: q.subtotalCents }, ...off.map((d) => ({ type: 'discount', display_text: d.title, amount: -d.amount })),
    ...(q.shippingCents !== null && rate ? [{ type: 'fulfillment', display_text: rate.name, amount: q.shippingCents }] : []), ...(q.duty?.cents ? [{ type: 'fee', display_text: 'Import duties and taxes', amount: q.duty.cents }] : []),
    ...(added ? [{ type: 'tax', display_text: `VAT ${q.tax!.rate}`, amount: added }] : []), { type: 'total', display_text: q.tax && !q.tax.added ? `Total, with ${q.tax.rate} VAT in it` : 'Total', amount: q.grandTotalCents },
  ];
  const wrong = v.rows.flatMap((r, i) => (r.gone ? [error(r.gone, r.gone === 'out_of_stock' ? 'This item is sold out, or fewer are left than asked for.' : 'This item is not on sale any more.', `$.line_items[${i}]`)] : []));
  const messages: Message[] = canceled ? [] : [
    ...wrong, ...v.said, ...(v.speaks.discount ? q.codeErrors.map((e) => note('warning', codeProblem(e.message), `${e.code}: ${e.message}`, '$.discounts.codes')) : []),
    ...(q.minOrderCents && v.least ? [error('minimum_order', `The smallest order of this shop is ${v.least}.`)] : []),
    ...(q.stops ?? []).map((m) => error('order_stopped', m)),
    ...(v.kind === 'checkout' && q.asks?.length ? [note('info', 'checkout_questions', `The shop’s checkout also asks the buyer: ${q.asks.join('; ')}.`)] : []),
    ...(q.freeShipping && q.shippingTitle ? [note('info', 'free_shipping', q.shippingTitle)] : []),
    ...(v.kind === 'checkout' ? missing(v.person, q, v.wants, v.speaks) : []),
    // A shop without shipping zones works the price out by hand.
    ...(q.shipping && !q.shipping.error && !q.shipping.rates.length ? [note('info', 'delivery_quoted', 'The total has no delivery in it: the shop adds the price of it to the invoice.')] : []),
  ];
  const open = messages.some((m) => m.type === 'error' && m.severity === 'recoverable');
  if (v.kind === 'checkout' && !canceled) {
    if (!open) messages.push(error('buyer_review', 'The buyer checks this order on the shop’s own checkout, sends it there, and pays in Bitcoin. Hand over with continue_url.', undefined, 'requires_buyer_review'));
    messages.push(note('info', 'pays_in_bitcoin', 'This shop is paid in Bitcoin, on chain. The amount in Bitcoin is fixed when the order is sent.'));
  }
  return {
    ucp: envelope(v.kind, v.speaks), id: v.id, ...(v.kind === 'checkout' ? { status: canceled ? 'canceled' : open ? 'incomplete' : 'requires_escalation' } : {}), currency: v.currency, line_items: v.rows.map(line), totals,
    ...(v.person.buyer && Object.keys(v.person.buyer).length ? { buyer: v.person.buyer } : {}),
    ...(v.speaks.discount ? { discounts: { codes: q.codes, applied: off } } : {}),
    ...(v.kind === 'checkout' && v.speaks.fulfillment && !q.digitalOnly ? { fulfillment: fulfillment(v.person, q, v.wants, ids) } : {}),
    ...(messages.length ? { messages } : {}), links: v.links, ...(canceled ? {} : { expires_at: new Date(v.expiresAt).toISOString(), continue_url: v.continueUrl }),
  };
}

/** What is saved of an answer, for after the order: nothing about the person, and not the id, which is a key. */
export const withoutPerson = (a: Record<string, any>) => { const { id: _i, buyer: _b, fulfillment: _f, messages: _m, continue_url: _c, expires_at: _e, ...rest } = a; return rest; };
export const completed = (id: string, shown: Record<string, any>, order: { id: string; url: string }) => ({
  ucp: shown.ucp, id, ...shown, status: 'completed', order: { id: order.id, label: order.id, permalink_url: order.url },
  messages: [note('info', 'order_sent', 'The buyer sent this order on the shop’s checkout, and may have changed it there first. It counts as paid once the Bitcoin payment is confirmed.')],
});
