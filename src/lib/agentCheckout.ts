// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Carts and checkouts an AI assistant prepares (core/agentCheckout.ts, docs/ucp.md), saved for a day.
 *
 * The id is the assistant's key to one of them and the link is the buyer's; the database has only their hashes. The
 * link is made from the id with a secret, so it can be given in every answer without being kept, and the id can't be
 * worked out from it. What is known about the buyer is sealed, and erased when the order is placed or it is cancelled.
 * Nothing here reserves stock, places an order or takes a payment: the buyer does, on the shop's own checkout.
 */
import type { Context } from 'hono';
import type { AppEnv, Env } from '../types';
import { answer, addressOf, checkoutFields, completed, error, fitQuantity, note, readRequest, refusal, withoutPerson, type Asked, type Message, type Person, type Priced, type Row, type Speaks, type Wants } from '../core/agentCheckout';
import { needsAddons } from '../core/addons';
import { formatMoney, getProducts, resolveKey, splitKey, CURRENCY, type Product } from '../core/catalog';
import { publishedPolicies } from '../core/content';
import { countryCode } from '../core/countries';
import { currentMarket, inMoney } from '../core/market.ts';
import { quantityRule } from '../core/quantityRules.ts';
import { readShopStock } from '../core/stock';
import { SHOP_URL } from '../core/store';
import { imageUrl, OPEN_CART } from '../core/storefrontApi';
import { checkoutOpen } from './autoInvoice';
import { previewCart } from './cartPreview';
import { hmacSha256Hex, randomToken, sha256Hex } from './crypto';
import { openRow, sealRow } from './pii';
import { asVisitor, type Front } from './visitorView';

export const KEEP_MS = 24 * 60 * 60_000;
const TABLE = 'agent_checkouts';
type Kind = 'cart' | 'checkout';
type Line = { slug: string; quantity: number };
type Saved = { id_hash: string; link_hash: string; kind: Kind; status: 'open' | 'canceled' | 'completed'; lines: string; wants: string; pii: string | null; shown: string | null; order_id: string | null; created_at: number; updated_at: number; expires_at: number };
export type Reply = { status: 200 | 201 | 400 | 409; body: object } | { status: 400 | 409; code: string; content: string };

/** One-way, and only this shop can do it. */
const derive = async (env: Env, what: string, from: string) => hmacSha256Hex(env.PII_INDEX_KEY!, `agent-checkout:${what}:${from}`);
const PREFIX = { cart: 'cart_', checkout: 'chk_' } as const;
const isId = (kind: Kind, id: string) => id.startsWith(PREFIX[kind]) && /^[a-z]+_[A-Za-z0-9_-]{32,64}$/.test(id);
const linkToken = (env: Env, id: string) => derive(env, 'link', id);

async function find(db: D1Database, kind: Kind, id: string, now: number): Promise<Saved | null> {
  if (!isId(kind, id)) return null;
  return db.prepare('SELECT * FROM agent_checkouts WHERE id_hash = ?1 AND kind = ?2 AND expires_at > ?3').bind(await sha256Hex(id), kind, now).first<Saved>();
}
const personOf = async (s: Saved): Promise<Person> => (s.pii ? openRow<Person>(TABLE, s.id_hash, s.pii).catch(() => ({})) : {});

// ── Items ───────────────────────────────────────────────────────────────

/** What of the items asked for can be bought, in the quantities they are sold in, and a sentence for everything that is not as asked. */
async function settle(c: Context<AppEnv>, asked: Asked['lines'], front: Front): Promise<{ lines: Line[]; said: Message[]; page: string | null }> {
  const products = await getProducts(c.env.DB, asked.map((l) => l.id)), stock = await readShopStock(c.env.DB, [...products.values()]);
  const lines: Line[] = [], said: Message[] = [];
  let page: string | null = null;
  for (const l of asked) {
    const p = products.get(splitKey(l.id).slug), no = (code: string, content: string) => { said.push(error(code, content)); };
    if (!p || p.status !== 'active') { no('item_unavailable', `${l.id}: this shop does not sell it.`); continue; }
    const at = `${front.site.base}${front.site.prefix}/shop/${p.slug}`;
    if (!l.unit) { no('quantity_unit_mismatch', `${p.name} is sold by the piece. Send the number of pieces.`); continue; }
    if (p.pwyw || needsAddons(p)) { page ??= at; no('options_required', `${p.name}: the buyer has to choose or type something first, on its page: ${at}`); continue; }
    if (p.variants.length ? !p.variants.some((v) => v.key === l.id) : l.id !== p.slug) { page ??= at; no('item_unavailable', p.variants.length ? `${p.name} comes in several variants. Send the id of one.` : `${l.id}: this shop does not sell it.`); continue; }
    if (p.unpriced) { no('item_unavailable', `${p.name} can’t be bought right now.`); continue; }
    const n = stock.bySlug[l.id] ?? null, later = stock.backorder[l.id], rule = quantityRule(p), can = fitQuantity(l.quantity, rule, later ? null : n);
    if (!can) { page ??= at; no('out_of_stock', `${p.name} is sold out.`); continue; }
    if (can !== l.quantity) said.push(note('warning', 'quantity_adjusted', `${p.name}: ${can} instead of ${l.quantity}. ${can < l.quantity ? (n !== null && !later && n < Math.min(rule.max, l.quantity) ? `Only ${n} left.` : `At most ${rule.max} per order.`) : rule.step > 1 ? `Sold in cases of ${rule.step}.` : `Minimum order: ${rule.min}.`}`, `$.line_items[${lines.length}].quantity`));
    if (later && n !== null && can > n) said.push(note('warning', 'backorder', `${p.name}: ${can - Math.max(0, n)} on backorder, ships by ${later}.`, `$.line_items[${lines.length}]`));
    if (p.preorderNote) said.push(note('warning', 'preorder', `${p.name} is a pre-order: ${p.preorderNote}`, `$.line_items[${lines.length}]`));
    lines.push({ slug: l.id, quantity: can });
  }
  return { lines, said, page };
}

async function rowsOf(c: Context<AppEnv>, lines: Line[], front: Front): Promise<Row[]> {
  const products = await getProducts(c.env.DB, lines.map((l) => l.slug)), stock = await readShopStock(c.env.DB, [...products.values()]);
  return lines.map((l) => {
    const p: Product | undefined = products.get(splitKey(l.slug).slug), item = p?.status === 'active' ? resolveKey(p, l.slug) : null;
    if (!p || !item || p.pwyw || needsAddons(p)) return { slug: l.slug, quantity: l.quantity, title: 'Not on sale any more', priceCents: 0, imageUrl: null, gone: 'item_unavailable' as const };
    const n = stock.bySlug[l.slug] ?? null, short = n !== null && n < l.quantity && !stock.backorder[l.slug];
    return { slug: l.slug, quantity: l.quantity, title: item.title ? `${p.name} (${item.title})` : p.name, priceCents: item.priceCents, imageUrl: imageUrl(front.site, item.image ?? p.image), ...(short ? { gone: 'out_of_stock' as const } : {}) };
  });
}

/** Priced as the shop's own checkout would (lib/cartPreview.ts), with the delivery this order asks for. */
async function price(c: Context<AppEnv>, kind: Kind, lines: Line[], w: Wants, person: Person, country: string | null, speaks: Speaks): Promise<{ q: Priced; said: Message[]; /** The codes to keep: those that hold, and all of them when they could not be checked. */ codes: string[] }> {
  const market = currentMarket(), a = addressOf(person), said: Message[] = [], there = kind === 'checkout' && speaks.fulfillment;
  const ask = async (codes: string[], rate: number | null): Promise<{ ok: boolean; q: Priced }> => {
    const r = await inMoney(market, () => previewCart(c, {
      lines: lines.map((l) => ({ slug: l.slug, qty: l.quantity })), codes, shippingRate: rate ?? undefined,
      country: there ? country ?? '' : '', postalCode: a?.postal_code ?? person.postal, city: a?.address_locality,
    }, market));
    return { ok: r.ok, q: (await r.json()) as Priced };
  };
  const wellFormed = w.codes.filter((x) => /^[A-Z0-9_-]{3,40}$/.test(x));
  for (const x of w.codes) if (!wellFormed.includes(x)) said.push(note('warning', 'discount_code_invalid', `${x}: This code isn’t valid.`, '$.discounts.codes'));
  let codes = wellFormed, got = await ask(codes, w.rate), unchecked = false;
  if (!got.ok) { codes = []; unchecked = true; if (wellFormed.length) said.push(note('warning', 'discount_code_invalid', 'Discount codes can’t be checked right now. The buyer can enter them at checkout.', '$.discounts.codes')); got = await ask(codes, w.rate); }
  // The checkout page starts with a parcel; here the way it is delivered was said, so the option has to be one of those.
  const fits = (x: { kind: string }) => (w.by === 'pickup') === (x.kind === 'pickup'), s = got.q.shipping, now = s?.rates.find((x) => x.id === s.selected);
  if (there && s && s.rates.length && !(now && fits(now) && (w.by === 'shipping' || now.id === w.rate))) {
    const pool = s.rates.filter(fits), next = w.by === 'pickup' ? (pool.length === 1 ? pool[0] : undefined) : pool.find((x) => x.kind === 'ship' && !x.local) ?? pool[0];
    if (next) got = await ask(got.q.codes ?? codes, next.id);
    else { got.q.grandTotalCents -= got.q.shippingCents ?? 0; got.q.shippingCents = null; s.selected = null; }
  }
  if (there && w.rate !== null && got.q.shipping?.rates.length && got.q.shipping.selected !== w.rate) said.push(note('warning', 'delivery_changed', 'The delivery option asked for is not offered for this order.', '$.fulfillment.methods[0].groups[0].selected_option_id'));
  return { q: got.q, said, codes: unchecked ? wellFormed : got.q.codes };
}

const LINKS: Record<string, string> = { refund: 'refund_policy', privacy: 'privacy_policy', terms: 'terms_of_service', shipping: 'shipping_policy', contact: 'contact' };

/** Works out the answer for what is saved (or about to be). */
async function view(c: Context<AppEnv>, x: { id: string; kind: Kind; status: 'open' | 'canceled'; lines: Line[]; wants: Wants; person: Person; expiresAt: number; speaks: Speaks; said?: Message[] }, front: Front): Promise<{ body: Record<string, any>; kept: string[] }> {
  const { q, said, codes } = await price(c, x.kind, x.lines, x.wants, x.person, front.country, x.speaks);
  const policies = await publishedPolicies(c.env.DB), at = front.site.base + front.site.prefix;
  const body = answer({
    id: x.id, kind: x.kind, status: x.status, expiresAt: x.expiresAt, continueUrl: `${at}${OPEN_CART}#a.${await linkToken(c.env, x.id)}`, currency: CURRENCY,
    links: policies.map((p) => ({ type: LINKS[p.kind] ?? p.kind, url: `${at}/policies/${p.path}`, title: p.title })), rows: await rowsOf(c, x.lines, front), wants: x.wants, person: x.person, priced: q, speaks: x.speaks, said: [...(x.said ?? []), ...said],
    least: q.minOrderCents ? formatMoney(q.minOrderCents) : null,
  });
  return { body, kept: codes };
}

const countryOf = (w: Wants, p: Person) => (w.by === 'shipping' ? countryCode(addressOf(p)?.address_country) : null) ?? w.country;
const inFront = <T>(c: Context<AppEnv>, w: Wants, p: Person, fn: (f: Front) => Promise<T>) => asVisitor(c, { country: countryOf(w, p), lang: w.lang }, fn);

// ── The operations ──────────────────────────────────────────────────────

const home = (c: Context<AppEnv>, w: Wants) => asVisitor(c, { country: w.country, lang: w.lang }, async (f) => `${f.site.base}${f.site.prefix || '/'}`);
const NOWHERE: Wants = { codes: [], by: 'shipping', rate: null, country: null, lang: null };
const gone = async (c: Context<AppEnv>, kind: Kind): Promise<Reply> => ({ status: 200, body: refusal(kind, [error('not_found', kind === 'cart' ? 'There is no such cart, or it has ended.' : 'There is no such checkout, or it has ended.', undefined, 'unrecoverable')], await home(c, NOWHERE)) });

export type Call = { kind: Kind; speaks: Speaks; /** Of the Idempotency-Key, the platform and the operation; null without a key. */ key: string | null; bodyHash: string };
/** The Idempotency-Key as it is kept: the platform and the operation are part of it. */
/** A request holds the buyer's details, so its hash is made with the shop's key too: nobody can try addresses against it. */
export const bodyKey = (env: Env, body: string) => derive(env, 'body', body);
export const requestKey = (env: Env, profile: string, operation: string, key: string) => derive(env, 'request', `${operation}\n${profile}\n${key}`);

/** 'new', 'again' (the same request once more), or 'other' (the key with another body). */
async function seenBefore(db: D1Database, call: Call): Promise<'new' | 'again' | 'other'> {
  const had = call.key ? await db.prepare('SELECT body_hash FROM agent_requests WHERE key_hash = ?1').bind(call.key).first<{ body_hash: string }>() : null;
  return !had ? 'new' : had.body_hash === call.bodyHash ? 'again' : 'other';
}
const REUSED: Reply = { status: 409, code: 'idempotency_conflict', content: 'This Idempotency-Key was used for another request.' };
const remember = (db: D1Database, call: Call, now: number) => (call.key ? [db.prepare('INSERT OR IGNORE INTO agent_requests (key_hash, body_hash, created_at) VALUES (?1, ?2, ?3)').bind(call.key, call.bodyHash, now)] : []);

async function save(c: Context<AppEnv>, call: Call, id: string, x: { lines: Line[]; wants: Wants; person: Person; body: Record<string, any> }, now: number, fresh: boolean): Promise<void> {
  const db = c.env.DB, idHash = await sha256Hex(id), pii = Object.keys(x.person).length ? await sealRow(TABLE, idHash, x.person) : null;
  const values = [JSON.stringify(x.lines), JSON.stringify(x.wants), pii, JSON.stringify(withoutPerson(x.body)), now, now + KEEP_MS];
  await db.batch([
    ...remember(db, call, now),
    // Ended ones go first: one of them may have had this same id. The hourly clean-up takes the rest (lib/retention.ts).
    ...(fresh ? [db.prepare('DELETE FROM agent_checkouts WHERE expires_at <= ?1').bind(now)] : []),
    fresh
      ? db.prepare('INSERT OR IGNORE INTO agent_checkouts (id_hash, link_hash, kind, lines, wants, pii, shown, created_at, updated_at, expires_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8, ?9)').bind(idHash, await sha256Hex(await linkToken(c.env, id)), call.kind, ...values)
      : db.prepare("UPDATE agent_checkouts SET lines = ?2, wants = ?3, pii = ?4, shown = ?5, updated_at = ?6, expires_at = ?7 WHERE id_hash = ?1 AND status = 'open'").bind(idHash, ...values),
  ]);
}

export async function create(c: Context<AppEnv>, raw: unknown, call: Call, now = Date.now()): Promise<Reply> {
  const asked = readRequest(raw, call.kind);
  if ('bad' in asked) return { status: 400, code: 'invalid_request', content: asked.bad };
  const db = c.env.DB, before = await seenBefore(db, call);
  if (before === 'other') return REUSED;
  // The same request twice makes one checkout: its id follows from the key.
  let id = PREFIX[call.kind] + (call.key ? await derive(c.env, 'id', call.key) : randomToken(32));
  if (before === 'again') { const had = await find(db, call.kind, id, now); if (had) return { ...(await show(c, id, had, call.speaks)), status: 201 } as Reply; }
  let { lines: wanted, wants, person } = asked;
  if (asked.cartId) {
    const cart = await find(db, 'cart', asked.cartId, now);
    if (!cart || cart.status !== 'open') return gone(c, 'cart');
    // One checkout per cart. Once that one is over, the cart can start another.
    const own = PREFIX.checkout + (await derive(c.env, 'from-cart', asked.cartId)), had = await find(db, 'checkout', own, now);
    if (had?.status === 'open') return show(c, own, had, call.speaks);
    if (!had) id = own;
    // What the cart holds counts. The delivery is new here: a cart has none.
    const held = JSON.parse(cart.wants) as Wants, who = await personOf(cart);
    wanted = (JSON.parse(cart.lines) as Line[]).map((l) => ({ id: l.slug, quantity: l.quantity, unit: true }));
    wants = { ...wants, codes: held.codes.length ? held.codes : wants.codes, country: held.country ?? wants.country, lang: held.lang ?? wants.lang };
    person = { ...person, ...(who.buyer ? { buyer: who.buyer } : {}), ...(who.postal ? { postal: who.postal } : {}) };
  }
  if (call.kind === 'checkout' && !checkoutOpen(c.env)) return { status: 200, body: refusal('checkout', [error('shop_not_ready', 'This shop can’t take orders right now.', undefined, 'unrecoverable')], await home(c, wants)) };
  return inFront(c, wants, person, async (front) => {
    const { lines, said, page } = await settle(c, wanted, front);
    // A cart may start empty. A checkout of nothing is none.
    if (!lines.length && (wanted.length || call.kind === 'checkout')) return { status: 200, body: refusal(call.kind, (said.length ? said : [error('empty', 'There is nothing in it.')]).map((m) => (m.type === 'error' ? { ...m, severity: 'unrecoverable' as const } : m)), page ?? `${front.site.base}${front.site.prefix || '/'}`) };
    const v = await view(c, { id, kind: call.kind, status: 'open', lines, wants, person, expiresAt: now + KEEP_MS, speaks: call.speaks, said }, front);
    // A refused code is said once and not kept: trying it again on every read would use up the tries of this address.
    await save(c, call, id, { lines, wants: { ...wants, codes: v.kept }, person, body: v.body }, now, true);
    return { status: 201, body: v.body };
  });
}

/** What is saved, at today's prices. After the order: as it was when it was sent. */
async function show(c: Context<AppEnv>, id: string, s: Saved, speaks: Speaks, extra: Message[] = [], status: 'open' | 'canceled' = s.status === 'canceled' ? 'canceled' : 'open'): Promise<Reply> {
  if (s.status === 'completed') {
    const body = completed(id, JSON.parse(s.shown ?? '{}'), { id: s.order_id ?? '', url: `${SHOP_URL}/account/orders/${encodeURIComponent(s.order_id ?? '')}` });
    return { status: 200, body: { ...body, messages: [...extra, ...body.messages] } };
  }
  const wants = JSON.parse(s.wants) as Wants, person = await personOf(s), lines = JSON.parse(s.lines) as Line[];
  return inFront(c, wants, person, async (front) => {
    const { body } = await view(c, { id, kind: s.kind, status, lines, wants, person, expiresAt: s.expires_at, speaks }, front);
    return { status: 200, body: extra.length ? { ...body, messages: [...extra, ...(body.messages ?? [])] } : body };
  });
}

export async function read(c: Context<AppEnv>, id: string, call: Call, now = Date.now()): Promise<Reply> {
  const s = await find(c.env.DB, call.kind, id, now);
  return s ? show(c, id, s, call.speaks) : gone(c, call.kind);
}

/** Replaces all of it, as UCP has it: what is left out of the request is taken out. */
export async function update(c: Context<AppEnv>, id: string, raw: unknown, call: Call, now = Date.now()): Promise<Reply> {
  const asked = readRequest(raw, call.kind);
  if ('bad' in asked) return { status: 400, code: 'invalid_request', content: asked.bad };
  const before = await seenBefore(c.env.DB, call);
  if (before === 'other') return REUSED;
  const s = await find(c.env.DB, call.kind, id, now);
  if (!s) return gone(c, call.kind);
  if (before === 'again') return show(c, id, s, call.speaks);
  if (s.status !== 'open') return show(c, id, s, call.speaks, [error('checkout_closed', s.status === 'completed' ? 'The order is placed. Nothing was changed.' : 'This checkout was cancelled. Start a new one.')]);
  const { wants, person } = asked;
  const done = await inFront(c, wants, person, async (front): Promise<Reply | null> => {
    const { lines, said } = await settle(c, asked.lines, front);
    if (!lines.length && (asked.lines.length || call.kind === 'checkout')) return null;
    const v = await view(c, { id, kind: call.kind, status: 'open', lines, wants, person, expiresAt: now + KEEP_MS, speaks: call.speaks, said }, front);
    await save(c, call, id, { lines, wants: { ...wants, codes: v.kept }, person, body: v.body }, now, false);
    return { status: 200, body: v.body };
  });
  // Nothing of it can be bought: it stays as it was.
  return done ?? show(c, id, s, call.speaks, (await inFront(c, wants, person, (f) => settle(c, asked.lines, f))).said.concat(asked.lines.length ? [] : [error('empty', 'A checkout needs at least one item. Cancel it instead.')]));
}

/** An assistant can't place the order. It hears what is missing, or that the buyer has to do it. Payment data in the request is not read. */
export const complete = read;

export async function cancel(c: Context<AppEnv>, id: string, call: Call, now = Date.now()): Promise<Reply> {
  const db = c.env.DB, s = await find(db, call.kind, id, now);
  if (!s) return gone(c, call.kind);
  if (s.status !== 'open') return show(c, id, s, call.speaks, s.status === 'completed' ? [error('checkout_closed', 'The order is placed, so this can’t be cancelled here. The buyer can write to the shop.')] : []);
  const last = await show(c, id, s, call.speaks, [], 'canceled');
  await (call.kind === 'cart' ? db.prepare('DELETE FROM agent_checkouts WHERE id_hash = ?1').bind(s.id_hash) : db.prepare("UPDATE agent_checkouts SET status = 'canceled', pii = NULL, updated_at = ?2 WHERE id_hash = ?1 AND status = 'open'").bind(s.id_hash, now)).run();
  return last;
}

// ── The buyer ───────────────────────────────────────────────────────────

const byLink = async (db: D1Database, token: string, now: number) =>
  (/^[a-f0-9]{64}$/.test(token) ? db.prepare("SELECT * FROM agent_checkouts WHERE link_hash = ?1 AND status = 'open' AND expires_at > ?2").bind(await sha256Hex(token), now).first<Saved>() : null);

/** What the link opens (lib/sentCart.ts): the items, and for a checkout the fields the assistant filled in. */
export async function openForBuyer(db: D1Database, token: string, now = Date.now()): Promise<{ to: Kind; lines: Line[]; codes: string[]; country: string | null; rate: number | null; fields: ReturnType<typeof checkoutFields> } | null> {
  const s = await byLink(db, token, now);
  if (!s) return null;
  const wants = JSON.parse(s.wants) as Wants, person = await personOf(s);
  return { to: s.kind, lines: JSON.parse(s.lines), codes: wants.codes, country: countryOf(wants, person), rate: wants.rate, fields: checkoutFields(person) };
}

/** The buyer sent the order: the assistant may know its number, and what it said about the buyer is erased. */
export async function markOrdered(db: D1Database, token: string, orderId: string, now = Date.now()): Promise<void> {
  const s = await byLink(db, token, now);
  if (!s) return;
  if (s.kind === 'cart') await db.prepare('DELETE FROM agent_checkouts WHERE id_hash = ?1').bind(s.id_hash).run();
  else await db.prepare("UPDATE agent_checkouts SET status = 'completed', order_id = ?2, pii = NULL, updated_at = ?3, expires_at = ?4 WHERE id_hash = ?1 AND status = 'open'").bind(s.id_hash, orderId, now, now + KEEP_MS).run();
}

export async function pruneAgentCheckouts(db: D1Database, now: number): Promise<void> {
  await db.batch([db.prepare('DELETE FROM agent_checkouts WHERE expires_at < ?1').bind(now), db.prepare('DELETE FROM agent_requests WHERE created_at < ?1').bind(now - 2 * KEEP_MS)]);
}
