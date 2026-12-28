// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Subscriptions (migration 0044). Bitcoin payments can't be pulled from a
 * shopper, so every renewal is a normal order with its own BTCPay invoice,
 * emailed to the account's address. The shopper pays it like any invoice.
 *
 *   checkout (core/placeOrder.ts)  → subscription 'pending', cycle 0 = that order
 *   first order paid (markPaid)    → 'active', next_at = paid + interval
 *   cron at next_at                → renewal order + invoice email (or skip once)
 *   renewal unpaid 3 days          → one reminder
 *   renewal unpaid 7 days/expired  → order expires (stock back), 'paused' (unpaid)
 *
 * The delivery address is sealed in `pii` (lib/pii.ts) and emptied on cancel.
 */
import { outsideCatalog } from '../core/catalogView';
import { membershipOf } from './companies';
import type { Env, OrderView, Settings } from '../types';
import { getProducts, resolveKey, splitKey } from '../core/catalog';
import { dutyTermsFor } from '../core/duties';
import { currentMarket } from '../core/market.ts';
import { inCountry } from './markets';
import { addonText, resolveLine, type LineAddons } from '../core/addons';
import { loadZones, quoteShipping } from '../core/shipping';
import { taxMode } from '../core/vat';
import { netShipping, taxTermsFor } from '../core/orderTax';
import { decideVat } from './vies';
import { createOrderId, reserveOrder, StockError } from '../core/stock';
import {
  addInterval, intervalLabel, planDiscountCents, RENEWAL_GRACE_MS, RENEWAL_REMINDER_MS, statusText,
  type Interval, type PauseReason, type SubStatus,
} from '../core/subscriptions';
import { openCustomer, openRow, orderSealKeys } from './pii';
import { addEvent, awaitingApproval, closeOrder, getOrder, orderLink, updateMeta } from './orders';
import { issueStaffInvoice } from './autoInvoice';
import { sendMail, subscriptionEmail } from './mail';
import { notifyOwner } from '../core/notify';
import { money, now } from './util';
import { emitEvent } from './webhooks';

export type Subscription = {
  id: string;
  customer_id: string;
  plan_id: number;
  item_key: string;
  quantity: number;
  interval: Interval;
  interval_count: number;
  discount_pct: number;
  status: SubStatus;
  pause_reason: PauseReason;
  pii: string | null;
  country: string;
  shipping_rate: string | null;
  cycles: number;
  next_at: number | null;
  skip_next: number;
  origin_order_id: string;
  last_order_id: string | null;
  last_order_at: number | null;
  reminded: number;
  created_at: number;
  updated_at: number;
  cancelled_at: number | null;
};

export type SubPii = { name: string; address: string | null; city: string | null; postalCode: string | null; phone: string | null; company?: string | null; vatId?: string | null; /** Started for this company account (lib/companies.ts), in place of a typed company. */ companyAccount?: string; /** Made with these add-ons every time (core/addons.ts). */ addons?: LineAddons[] };

/** A subscription with what pages show: item name and the last order's state. */
export type SubView = Subscription & { item_name: string; /** Its add-ons in words, while the delivery details are there. */ extras: string[]; last_status: string | null; last_link: string | null };

const OPEN = new Set(['reserved', 'awaiting_payment']);
const BATCH = 20;

export const openSubPii = (s: Pick<Subscription, 'id' | 'pii'>) => (s.pii ? openRow<SubPii>('subscriptions', s.id, s.pii) : Promise.resolve(null));

export const schedule = (s: Pick<Subscription, 'interval' | 'interval_count'>) => intervalLabel(s.interval, s.interval_count);

const manageLink = (env: Env) => `${env.PUBLIC_URL.replace(/\/$/, '')}/account/subscriptions`;

/** Item names for a set of subscriptions ("Blue mug — Large"). */
export async function withItems(env: Env, subs: Subscription[]): Promise<SubView[]> {
  // What someone already subscribed to keeps its name, whatever the shop shows them now.
  const products = await outsideCatalog(() => getProducts(env.DB, subs.map((s) => s.item_key)));
  const last = subs.map((s) => s.last_order_id).filter((x): x is string => !!x);
  const status = new Map<string, string>();
  if (last.length) {
    const { results } = await env.DB.prepare(`SELECT id, status FROM orders WHERE id IN (${last.map(() => '?').join(',')})`).bind(...last).all<{ id: string; status: string }>();
    for (const r of results ?? []) status.set(r.id, r.status);
  }
  return Promise.all(subs.map(async (s) => {
    const p = products.get(splitKey(s.item_key).slug);
    const item = p ? resolveKey(p, s.item_key) : null;
    const name = p ? `${p.name}${item?.title ? ` — ${item.title}` : ''}` : s.item_key;
    const chosen = p ? (await openSubPii(s).catch(() => null))?.addons ?? [] : [];
    const r = p && chosen.length ? resolveLine(p, s.quantity, chosen) : null;
    const extras = r?.ok ? r.addons.map((a) => `${a.units === s.quantity ? '' : `${a.units} × `}${addonText(a, money, '')}`) : [];
    return { ...s, item_name: name, extras, last_status: s.last_order_id ? status.get(s.last_order_id) ?? null : null, last_link: null };
  }));
}

async function customerEmail(env: Env, customerId: string): Promise<string | null> {
  const row = await env.DB.prepare('SELECT * FROM cms_customers WHERE id = ?').bind(customerId).first<any>();
  const cu = await openCustomer(row);
  return cu && cu.email_verified_at ? cu.email : null;
}

async function notify(env: Env, s: Settings, sub: SubView, kind: Parameters<typeof subscriptionEmail>[1], extra: { orderId?: string; reason?: string } = {}) {
  const to = await customerEmail(env, sub.customer_id);
  if (!to) return;
  const r = await sendMail(env, { to, ...subscriptionEmail(s, kind, { item: `${sub.quantity} × ${sub.item_name}`, schedule: schedule(sub), manage: manageLink(env), ...extra }) });
  if (!r.ok) console.warn('subscription email failed', sub.id, kind);
}

/** Webhook event for a subscription: ids, the item key and the schedule only. No customer, email or address. */
const announce = (env: Env, event: 'subscription.started' | 'subscription.cancelled', sub: Pick<Subscription, 'id' | 'item_key' | 'quantity' | 'interval' | 'interval_count' | 'origin_order_id'>, status: string) =>
  emitEvent(env, event, { subscription: { id: sub.id, item: sub.item_key, quantity: sub.quantity, interval: sub.interval, interval_count: sub.interval_count, origin_order: sub.origin_order_id, status } });

/** Status change with a compare-and-set on the current status, so two writers can't both win. */
async function setStatus(env: Env, sub: Subscription, to: SubStatus, reason: PauseReason, extra: { next_at?: number | null } = {}): Promise<boolean> {
  const t = now();
  const cancel = to === 'cancelled';
  const res = await env.DB.prepare(
    `UPDATE subscriptions SET status = ?1, pause_reason = ?2, updated_at = ?3,
       next_at = CASE WHEN ?4 THEN ?5 ELSE next_at END,
       cancelled_at = CASE WHEN ?6 THEN ?3 ELSE cancelled_at END,
       pii = CASE WHEN ?6 THEN NULL ELSE pii END
     WHERE id = ?7 AND status = ?8`,
  ).bind(to, reason, t, 'next_at' in extra ? 1 : 0, extra.next_at ?? null, cancel ? 1 : 0, sub.id, sub.status).run();
  if (res.meta.changes === 1 && (cancel || (to === 'active' && sub.status === 'pending'))) await announce(env, cancel ? 'subscription.cancelled' : 'subscription.started', sub, to);
  return res.meta.changes === 1;
}

// ── Payment hook ─────────────────────────────────────────────────────────
/** Called by markPaid: a paid first order starts its subscriptions; the clock starts at payment. */
export async function onOrderPaid(env: Env, orderId: string, paidAt = now()) {
  const { results } = await env.DB.prepare("SELECT * FROM subscriptions WHERE origin_order_id = ? AND status = 'pending'").bind(orderId).all<Subscription>();
  for (const sub of results ?? []) {
    const ok = await setStatus(env, sub, 'active', '', { next_at: addInterval(paidAt, sub.interval, sub.interval_count) });
    if (ok) await addEvent(env.DB, orderId, 'system', `Subscription ${sub.id} started: ${schedule(sub).toLowerCase()}`);
  }
}

// ── Shopper and staff actions ────────────────────────────────────────────
export type SubAction = 'pause' | 'resume' | 'skip' | 'unskip' | 'cancel';

/**
 * One action on one subscription. `by` is 'customer' or 'staff'. Returns the
 * message to show, or an error. The caller has already checked ownership.
 */
export async function act(env: Env, s: Settings, sub: Subscription, action: SubAction, by: 'customer' | 'staff'): Promise<{ ok: boolean; msg: string }> {
  const [view] = await withItems(env, [sub]);
  switch (action) {
    case 'pause':
      if (sub.status !== 'active') return { ok: false, msg: 'Only an active subscription can be paused.' };
      await setStatus(env, sub, 'paused', by === 'staff' ? 'staff' : 'customer');
      if (by === 'staff') await notify(env, s, view, 'paused', { reason: 'paused by the shop' });
      return { ok: true, msg: 'Subscription paused.' };
    case 'resume': {
      if (sub.status !== 'paused') return { ok: false, msg: 'Only a paused subscription can be resumed.' };
      if (sub.pause_reason === 'staff' && by === 'customer') return { ok: false, msg: 'The shop paused this subscription. Contact the shop to resume it.' };
      // After an unpaid renewal the missed delivery is made on the next run;
      // otherwise the schedule carries on (a date already past renews right away).
      const t = now();
      await setStatus(env, sub, 'active', '', { next_at: sub.pause_reason === 'unpaid' ? t : Math.max(sub.next_at ?? t, t) });
      // The renewal that caused a pause is settled: it is not chased again.
      await env.DB.prepare('UPDATE subscriptions SET reminded = 2 WHERE id = ?').bind(sub.id).run();
      return { ok: true, msg: 'Subscription resumed.' };
    }
    case 'skip':
    case 'unskip':
      if (sub.status !== 'active') return { ok: false, msg: 'Only an active subscription can skip a delivery.' };
      await env.DB.prepare('UPDATE subscriptions SET skip_next = ?1, updated_at = ?2 WHERE id = ?3').bind(action === 'skip' ? 1 : 0, now(), sub.id).run();
      return { ok: true, msg: action === 'skip' ? 'Next delivery skipped.' : 'Next delivery restored.' };
    case 'cancel':
      if (sub.status === 'cancelled') return { ok: false, msg: 'This subscription is already cancelled.' };
      if (!(await setStatus(env, sub, 'cancelled', '', { next_at: null }))) return { ok: false, msg: 'This subscription changed in the meantime. Try again.' };
      await notify(env, s, view, 'cancelled');
      return { ok: true, msg: 'Subscription cancelled.' };
  }
}

/** Account deletion: every subscription ends and its address is erased. */
export async function cancelForCustomer(env: Env, customerId: string) {
  const t = now();
  const open = (await env.DB.prepare("SELECT id, item_key, quantity, interval, interval_count, origin_order_id FROM subscriptions WHERE customer_id = ?1 AND status <> 'cancelled'").bind(customerId).all<Subscription>()).results ?? [];
  await env.DB.prepare(
    "UPDATE subscriptions SET status = 'cancelled', pause_reason = '', pii = NULL, next_at = NULL, cancelled_at = COALESCE(cancelled_at, ?2), updated_at = ?2 WHERE customer_id = ?1",
  ).bind(customerId, t).run();
  for (const sb of open) await announce(env, 'subscription.cancelled', sb, 'cancelled');
}

/**
 * The shopper wants to pay the open renewal: its invoice if still live,
 * otherwise a fresh one (the old one expired). Returns the BTCPay URL.
 */
export async function payRenewal(env: Env, s: Settings, sub: Subscription): Promise<string | null> {
  if (!sub.last_order_id) return null;
  const o = await getOrder(env.DB, sub.last_order_id);
  if (!o || !OPEN.has(o.status)) return null;
  if (awaitingApproval(o)) return orderLink(env, o.id); // held for the owner's decision: the order page says it is waiting
  const live = o.status === 'awaiting_payment' && o.checkout_link && o.flag !== 'invoice_expired' && o.stock_release_at == null;
  if (live) return o.checkout_link;
  const fresh = await issueStaffInvoice(env, s, o, o.shipping_quote_cents ?? 0, { email: false, author: 'subscription' });
  return fresh.checkout_link ?? null;
}

// ── Cron ─────────────────────────────────────────────────────────────────
/** Every minute from src/index.tsx. Each pass is bounded; leftovers wait for the next run. */
export async function runSubscriptions(env: Env, s: Settings, t = now()): Promise<{ renewed: number; paused: number; reminded: number; skipped: number; cancelled: number }> {
  const out = { renewed: 0, paused: 0, reminded: 0, skipped: 0, cancelled: 0 };

  // 1. Pending ones whose first order ended unpaid never start.
  const { results: dead } = await env.DB.prepare(
    `SELECT s.* FROM subscriptions s JOIN orders o ON o.id = s.origin_order_id
      WHERE s.status = 'pending' AND o.status IN ('expired','cancelled') LIMIT ${BATCH}`,
  ).all<Subscription>();
  for (const sub of dead ?? []) if (await setStatus(env, sub, 'cancelled', '', { next_at: null })) out.cancelled++;

  // 2. Open renewals: one reminder, then pause once the grace is over or the order closed.
  const { results: waiting } = await env.DB.prepare(
    `SELECT s.*, o.status AS order_status FROM subscriptions s JOIN orders o ON o.id = s.last_order_id
      WHERE s.status = 'active' AND s.cycles > 0 AND s.reminded < 2 AND o.status IN ('reserved','awaiting_payment','expired','cancelled')
        AND (o.status IN ('expired','cancelled') OR s.last_order_at <= ?2 OR (s.reminded = 0 AND s.last_order_at <= ?1))
      LIMIT ${BATCH}`,
  ).bind(t - RENEWAL_REMINDER_MS, t - RENEWAL_GRACE_MS).all<Subscription & { order_status: string }>();
  for (const row of waiting ?? []) {
    const [sub] = await withItems(env, [row]);
    const closed = !OPEN.has(row.order_status);
    if (closed || (row.last_order_at ?? 0) <= t - RENEWAL_GRACE_MS) {
      if (!(await setStatus(env, sub, 'paused', 'unpaid'))) continue;
      await env.DB.prepare('UPDATE subscriptions SET reminded = 2 WHERE id = ?').bind(sub.id).run();
      if (!closed) {
        const o = await getOrder(env.DB, row.last_order_id!);
        if (o) await closeOrder(env, o, 'expired', false, 'subscription');
      }
      await notify(env, s, sub, 'paused', { reason: 'the last renewal wasn’t paid' });
      out.paused++;
    } else if (!row.reminded) {
      const r = await env.DB.prepare('UPDATE subscriptions SET reminded = 1 WHERE id = ? AND reminded = 0').bind(row.id).run();
      if (r.meta.changes === 1) { await notify(env, s, sub, 'reminder', { orderId: row.last_order_id! }); out.reminded++; }
    }
  }

  // 3. Due renewals. The claim moves next_at forward first, so overlapping runs
  //    can't both renew; subscription_orders' key backs that up per cycle.
  // A renewal still open when the next one is due waits (pass 2 pauses it when
  // the grace ends) instead of piling up orders; the query leaves it out, so
  // waiting ones never fill the batch.
  const { results: due } = await env.DB.prepare(
    `SELECT * FROM subscriptions s WHERE s.status = 'active' AND s.next_at IS NOT NULL AND s.next_at <= ?1
       AND NOT (s.cycles > 0 AND s.reminded < 2 AND EXISTS (SELECT 1 FROM orders o WHERE o.id = s.last_order_id AND o.status IN ('reserved','awaiting_payment')))
     ORDER BY s.next_at LIMIT ${BATCH}`,
  ).bind(t).all<Subscription>();
  for (const sub of due ?? []) {
    const next = addInterval(sub.next_at!, sub.interval, sub.interval_count);
    const claim = await env.DB.prepare(
      'UPDATE subscriptions SET next_at = ?1, skip_next = 0, updated_at = ?2 WHERE id = ?3 AND status = \'active\' AND next_at = ?4',
    ).bind(Math.max(next, t + 3600_000), t, sub.id, sub.next_at).run();
    if (claim.meta.changes !== 1) continue;
    if (sub.skip_next) { out.skipped++; continue; }
    try {
      // At the prices of the country it is delivered to, as when it was started (lib/markets.ts).
      const r = await inCountry(env.DB, sub.country, () => renew(env, s, sub, t));
      if (r === 'renewed') out.renewed++;
      else out.paused++;
    } catch (e) {
      // Unexpected: put the date back so the next run retries.
      await env.DB.prepare('UPDATE subscriptions SET next_at = ?1 WHERE id = ?2').bind(sub.next_at, sub.id).run();
      console.error('subscription renewal', sub.id, e instanceof Error ? e.name : 'Error');
    }
  }
  return out;
}

/** Creates one renewal order and sends its invoice. */
async function renew(env: Env, s: Settings, sub: Subscription, t: number): Promise<'renewed' | 'paused'> {
  const [view] = await withItems(env, [sub]);
  const email = await customerEmail(env, sub.customer_id);
  if (!email) { await setStatus(env, { ...sub, status: 'active' }, 'cancelled', '', { next_at: null }); return 'paused'; }
  const pause = async (reason: PauseReason, why: string) => {
    await setStatus(env, { ...sub, status: 'active' }, 'paused', reason);
    await notify(env, s, view, 'paused', { reason: why });
    await notifyOwner(env, { title: `Subscription ${sub.id} paused`, body: `${view.item_name}: ${why}` });
    return 'paused' as const;
  };

  const products = await getProducts(env.DB, [sub.item_key]);
  const p = products.get(splitKey(sub.item_key).slug);
  const item = p && p.status === 'active' ? resolveKey(p, sub.item_key) : null;
  if (!p || !item) return pause('stock', 'the item is no longer sold');
  // Pay what you want (core/pwyw.ts) has no fixed price to renew at, and nobody to choose one: the admin refuses
  // the two together, so this only catches a product changed by hand.
  if (p.pwyw) return pause('stock', 'the item is now pay what you want, which can’t renew');
  const addr = await openSubPii(sub);
  if (!addr) return pause('shipping', 'the delivery address is missing');

  // The same add-ons as the first order, at today's price. One that is gone or changed is a question for the shopper.
  const extras = resolveLine(p, sub.quantity, addr.addons ?? []);
  if (!extras.ok) return pause('stock', 'an extra you chose for this item is no longer offered');
  const lineCents = item.priceCents * sub.quantity;
  const saveCents = planDiscountCents(lineCents, sub.discount_pct);
  const zones = await loadZones(env.DB);
  const quote = quoteShipping(zones, sub.country, lineCents + extras.cents - saveCents, false, sub.quantity * (p.weightG ?? 0));
  if (!quote.ok) return pause('shipping', 'the shop no longer ships to this address');
  // Renewals ship to the saved address: pickup and locker rates are never used for them (core/placeOrder.ts refuses them for subscriptions).
  const shipRates = quote.rates.filter((r) => r.kind === 'ship');
  if (quote.rates.length && !shipRates.length) return pause('shipping', 'the shop no longer ships to this address');
  const rate = shipRates.find((r) => r.name === sub.shipping_rate) ?? shipRates[0] ?? null;
  // Started for a company account: made out to it as it is now, and only while the subscriber still buys for it. Someone
  // who left renews for themselves, with VAT.
  const member = addr.companyAccount ? await membershipOf(env.DB, sub.customer_id) : null;
  const account = member && member.company.id === addr.companyAccount ? member.company : null;
  const company = account ? account.name : addr.companyAccount ? null : addr.company, vatId = account ? account.vatId || null : addr.companyAccount ? null : addr.vatId;
  // A business's VAT number is checked again for every renewal; when VIES can't confirm it now, VAT is charged.
  const decision = s.tax_business && company ? await decideVat(env.DB, orderSealKeys().indexer, s, { vatId, country: sub.country }) : null;
  const taxTerms = await taxTermsFor(env.DB, { mode: taxMode(s), country: sub.country, slugs: [sub.item_key], reverse: decision?.reverse });
  const shippingCents = netShipping(taxTerms, [{ slug: sub.item_key, cents: lineCents, extraCents: extras.cents }], saveCents, rate?.priceCents ?? 0);

  const dutyTerms = await dutyTermsFor(env.DB, sub.country, [sub.item_key]);

  const id = createOrderId();
  const cycle = sub.cycles + 1;
  try {
    await reserveOrder(env.DB, {
      id, lines: [{ slug: sub.item_key, quantity: sub.quantity, addons: addr.addons ?? [] }],
      buyerName: addr.name, buyerEmail: email, buyerCountry: sub.country,
      buyerAddress: addr.address, buyerCity: addr.city, buyerPostalCode: addr.postalCode, buyerPhone: addr.phone,
      buyerNote: null, ackPayInvoiced: true, ackReadPayPage: true, status: 'reserved', seal: orderSealKeys(), market: currentMarket(), duty: dutyTerms && { terms: dutyTerms },
      extraDiscounts: saveCents > 0 ? [{ title: 'Subscribe and save', amountCents: saveCents }] : [],
      shipping: rate ? { name: rate.name, quoteCents: shippingCents } : null,
      taxTerms, vatCheck: decision?.check ?? null, company, vatId, companyId: account?.id ?? null, companyBuyer: account ? sub.customer_id : null,
    });
  } catch (e) {
    if (e instanceof StockError && (e.code === 'unavailable' || e.code === 'unreachable')) return pause('stock', 'the item is out of stock');
    throw e;
  }
  // The order exists from here on: never throw, or the next run would renew again.
  try {
    await recordRenewal(env, s, sub, view, id, cycle, t, shippingCents);
  } catch (e) {
    console.error('subscription renewal bookkeeping', sub.id, id, e instanceof Error ? e.name : 'Error');
  }
  return 'renewed';
}

async function recordRenewal(env: Env, s: Settings, sub: Subscription, view: SubView, id: string, cycle: number, t: number, shippingCents: number) {
  await env.DB.batch([
    env.DB.prepare('INSERT INTO subscription_orders (subscription_id, cycle, order_id, created_at) VALUES (?1, ?2, ?3, ?4)').bind(sub.id, cycle, id, t),
    env.DB.prepare('UPDATE subscriptions SET cycles = ?1, last_order_id = ?2, last_order_at = ?3, reminded = 0, updated_at = ?3 WHERE id = ?4').bind(cycle, id, t, sub.id),
  ]);
  await updateMeta(env.DB, id, { customer_id: sub.customer_id });
  await addEvent(env.DB, id, 'system', `Renewal ${cycle} of subscription ${sub.id}`, 'subscription');
  try {
    await issueStaffInvoice(env, s, (await getOrder(env.DB, id)) as OrderView, shippingCents, { email: true, author: 'subscription' });
  } catch {
    // BTCPay unreachable: the order holds the items; the shopper gets a fresh invoice from "Pay renewal".
    await addEvent(env.DB, id, 'system', 'Renewal invoice could not be created; the shopper can open one from their account', 'subscription');
    await notify(env, s, view, 'renewal_ready', { orderId: id });
  }
}

export { statusText };
