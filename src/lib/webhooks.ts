// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import type { Env } from '../types';
import { DELIVERY_KEEP_MS, DELIVERY_TIMEOUT_MS, eventBody, retryDelay, signWebhook, wantsEvent, webhookBody, type LineRow, type OrderRow } from '../core/webhooks';
import { newId } from './crypto';
import { queueRules } from './ruleQueue';
import { openSecret, sealSecret } from './secrets';
import { openOrder } from './pii';
import type { OrderView } from '../types';
import { balanceCents, type BalanceOrder } from '../core/deposits';
import { orderAddons } from '../core/addons';
import { orderComponents } from '../core/bundles';

type Db = Env['DB'];
type Needs = { DB: Db; PASSWORD_PEPPER?: string };
export type Endpoint = { id: string; url: string; secret: string; events: string; enabled: number; include_buyer: number; created_at: number; created_by: string };
type Delivery = { id: string; endpoint_id: string; event: string; payload: string; attempts: number };

export const secretName = (id: string) => `webhook:${id}`;

/** A new random signing secret, "whsec_" + 32 bytes in hex. */
export const newWebhookSecret = () => `whsec_${[...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('')}`;

export async function createEndpoint(env: Needs, url: string, events: string, by: string, opts: { includeBuyer?: boolean } = {}): Promise<{ id: string; secret: string }> {
  if (!env.PASSWORD_PEPPER) throw new Error('PASSWORD_PEPPER is not set');
  const id = newId().slice(0, 16);
  const secret = newWebhookSecret();
  await env.DB.prepare('INSERT INTO webhook_endpoints (id, url, secret, events, enabled, include_buyer, created_at, created_by) VALUES (?1, ?2, ?3, ?4, 1, ?7, ?5, ?6)')
    .bind(id, url, await sealSecret(env.PASSWORD_PEPPER, secretName(id), secret), events, Date.now(), by, opts.includeBuyer ? 1 : 0).run();
  return { id, secret };
}

/**
 * The body to send. Normally the stored payload. For an endpoint that opted in (include_buyer) an order
 * event gets `data.buyer.email`, read from the sealed order now, in memory, and never stored. If the
 * email is gone (erased after delivery) or unreadable, `buyer.email` is null: the event is still sent.
 */
async function bodyFor(env: Needs, ep: Endpoint, d: Delivery): Promise<string> {
  if (!ep.include_buyer || !d.event.startsWith('order.')) return d.payload;
  try {
    const body = JSON.parse(d.payload) as { data?: { order?: { id?: string }; buyer?: { email: string | null } } };
    const orderId = body.data?.order?.id;
    let email: string | null = null;
    if (orderId) {
      const row = await env.DB.prepare('SELECT id, buyer_email, buyer_pii FROM orders WHERE id = ?1').bind(orderId).first<Pick<OrderView, 'id' | 'buyer_email' | 'buyer_pii'>>();
      if (row) {
        try { await openOrder(row as OrderView); } catch { /* keys unreadable: no email */ }
        email = typeof row.buyer_email === 'string' && row.buyer_email.includes('@') && !row.buyer_email.includes(' ') ? row.buyer_email : null;
      }
    }
    if (!body.data) return d.payload;
    body.data.buyer = { email };
    return JSON.stringify(body);
  } catch {
    return d.payload;
  }
}

async function send(env: Needs, ep: Endpoint, d: Delivery, fetchImpl: typeof fetch): Promise<{ ok: boolean; code: number | null; error: string }> {
  const secret = env.PASSWORD_PEPPER ? await openSecret(env.PASSWORD_PEPPER, secretName(ep.id), ep.secret) : null;
  if (!secret) return { ok: false, code: null, error: 'signing secret unreadable (pepper changed?)' };
  const t = Math.floor(Date.now() / 1000);
  const payload = await bodyFor(env, ep, d);
  try {
    const r = await fetchImpl(ep.url, {
      method: 'POST',
      redirect: 'manual', // never follow: a receiver can't bounce us to another address
      signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
      headers: {
        'content-type': 'application/json', 'user-agent': 'Bitpify-Webhooks/1', 'bitpify-event': d.event, 'bitpify-delivery': d.id, 'bitpify-endpoint': ep.id,
        'bitpify-signature': await signWebhook(secret, t, payload),
      },
      body: payload,
    });
    await r.body?.cancel().catch(() => {});
    return r.status >= 200 && r.status < 300 ? { ok: true, code: r.status, error: '' } : { ok: false, code: r.status, error: `HTTP ${r.status}` };
  } catch (e) {
    return { ok: false, code: null, error: String((e as Error)?.name === 'TimeoutError' ? 'timed out' : (e as Error)?.name || 'request failed').slice(0, 100) };
  }
}

/** The webhook of an app hears things only while the account that let the app in is an owner, as its token works only then (lib/apps.ts). */
const HEARS = "(e.app_id IS NULL OR EXISTS (SELECT 1 FROM apps a JOIN cms_admins o ON o.id = a.created_by WHERE a.id = e.app_id AND o.role = 'owner'))";

async function attempt(env: Needs, id: string, fetchImpl: typeof fetch, now: number): Promise<void> {
  // Claim first, so two overlapping runs never send the same delivery twice. A crash leaves the lease to expire.
  const claim = await env.DB.prepare("UPDATE webhook_deliveries SET attempts = attempts + 1, next_at = ?2 WHERE id = ?1 AND status = 'pending' AND next_at <= ?3")
    .bind(id, now + 120_000, now).run();
  if (!claim.meta.changes) return;
  const d = await env.DB.prepare('SELECT id, endpoint_id, event, payload, attempts FROM webhook_deliveries WHERE id = ?1').bind(id).first<Delivery>();
  if (!d) return;
  const ep = await env.DB.prepare('SELECT * FROM webhook_endpoints WHERE id = ?1').bind(d.endpoint_id).first<Endpoint>();
  if (!ep || !ep.enabled) {
    await env.DB.prepare("UPDATE webhook_deliveries SET status = 'failed', last_error = 'endpoint removed or switched off' WHERE id = ?1").bind(id).run();
    return;
  }
  const res = await send(env, ep, d, fetchImpl);
  if (res.ok) {
    await env.DB.prepare("UPDATE webhook_deliveries SET status = 'ok', last_code = ?2, last_error = '' WHERE id = ?1").bind(id, res.code).run();
    return;
  }
  const delay = retryDelay(d.attempts);
  await env.DB.prepare('UPDATE webhook_deliveries SET status = ?2, next_at = ?3, last_code = ?4, last_error = ?5 WHERE id = ?1')
    .bind(id, delay === null ? 'failed' : 'pending', now + (delay ?? 0), res.code, res.error).run();
}

/**
 * Queues one event for every enabled endpoint that wants it (`build` makes the stored body), then tries once straight
 * away when a waitUntil is at hand; otherwise the next cron run delivers. Never throws: a webhook problem must not
 * break an order, a review or a subscription.
 */
async function queueEvent(env: Needs, event: string, build: (id: string, tSeconds: number) => Promise<object | null>, ctx: { waitUntil(p: Promise<unknown>): void } | null | undefined, fetchImpl?: typeof fetch): Promise<void> {
  try {
    const eps = (await env.DB.prepare(`SELECT e.id, e.events FROM webhook_endpoints e WHERE e.enabled = 1 AND ${HEARS}`).all<{ id: string; events: string }>()).results.filter((e) => wantsEvent(e.events, event));
    if (!eps.length) return;
    const now = Date.now();
    const ids: string[] = [];
    const stmts: D1PreparedStatement[] = [];
    for (const e of eps) {
      const id = `evt_${newId().slice(0, 20)}`;
      const body = await build(id, Math.floor(now / 1000));
      if (!body) return;
      ids.push(id);
      stmts.push(env.DB.prepare('INSERT INTO webhook_deliveries (id, endpoint_id, event, payload, next_at, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)')
        .bind(id, e.id, event, JSON.stringify(body), now));
    }
    await env.DB.batch(stmts);
    if (ctx) ctx.waitUntil(Promise.all(ids.map((id) => attempt(env, id, fetchImpl ?? fetch, Date.now()))).catch(() => {}));
  } catch (e) {
    console.error('webhook emit', event, e instanceof Error ? e.name : 'Error');
  }
}

/** An event about one order. The body has the order's ids, amounts, country and items, and `extra`; no buyer fields. */
export async function emitWebhook(env: Needs, event: string, orderId: string, opts: { ctx?: { waitUntil(p: Promise<unknown>): void } | null; extra?: Record<string, unknown>; fetchImpl?: typeof fetch } = {}): Promise<void> {
  await queueRules(env.DB, event, orderId);
  await queueEvent(env, event, async (id, t) => {
    const order = await env.DB.prepare('SELECT o.id, o.status, o.company_id, o.currency, o.total_cents, o.subtotal_cents, o.discount_cents, o.tip_cents, o.tender_cents, o.vat_relief_cents, o.buyer_country, o.created_at, o.deposit_cents, o.balance_open, o.terms_days, o.owed_less_cents, o.po_number, o.duty_cents, o.market_id, o.buyer_currency, o.buyer_rate, (SELECT due_at FROM order_balances b WHERE b.order_id = o.id) AS due_at, o.vat_mode, o.vat_cents, o.shipping_quote_cents, m.shipping_cents FROM orders o LEFT JOIN cms_order_meta m ON m.order_id = o.id WHERE o.id = ?1').bind(orderId).first<OrderRow & BalanceOrder>();
    if (!order) return null;
    order.balance_cents = balanceCents(order);
    const lines = (await env.DB.prepare('SELECT slug, quantity, unit_price_cents, chosen_amount, chosen_unit, backorder_qty, backorder_date, addon_cents FROM order_lines WHERE order_id = ?1 ORDER BY slug').bind(orderId).all<LineRow>()).results;
    const parts = await orderComponents(env.DB, orderId);
    const addons = (await orderAddons(env.DB, [orderId])).get(orderId) ?? [];
    return webhookBody(id, event, t, order, lines.map((l) => ({ ...l, components: parts.get(l.slug), addons: addons.filter((a) => a.line_slug === l.slug) })), opts.extra);
  }, opts.ctx, opts.fetchImpl);
}

/** An event that is not about one order (subscription, review). `data` must hold ids, counts and codes only. */
export async function emitEvent(env: Needs, event: string, data: Record<string, unknown>, opts: { ctx?: { waitUntil(p: Promise<unknown>): void } | null; fetchImpl?: typeof fetch } = {}): Promise<void> {
  await queueEvent(env, event, async (id, t) => eventBody(id, event, t, data), opts.ctx, opts.fetchImpl);
}

/** Cron: deliver what is due (new, or due for a retry) and drop old rows. */
export async function deliverDueWebhooks(env: Needs, now = Date.now(), fetchImpl: typeof fetch = fetch): Promise<number> {
  // What waits for an app without its owner goes on waiting: another owner may connect it again.
  const due = (await env.DB.prepare(`SELECT d.id FROM webhook_deliveries d WHERE d.status = 'pending' AND d.next_at <= ?1 AND NOT EXISTS (SELECT 1 FROM webhook_endpoints e WHERE e.id = d.endpoint_id AND NOT ${HEARS}) ORDER BY d.next_at LIMIT 25`).bind(now).all<{ id: string }>()).results;
  for (const d of due) await attempt(env, d.id, fetchImpl, now);
  await env.DB.prepare("DELETE FROM webhook_deliveries WHERE created_at < ?1").bind(now - DELIVERY_KEEP_MS).run();
  return due.length;
}

/** A "webhook.test" ping to one endpoint, sent now. Returns what the receiver answered. */
export async function sendTestWebhook(env: Needs, endpointId: string, fetchImpl: typeof fetch = fetch): Promise<{ ok: boolean; code: number | null; error: string } | null> {
  const ep = await env.DB.prepare('SELECT * FROM webhook_endpoints WHERE id = ?1').bind(endpointId).first<Endpoint>();
  if (!ep) return null;
  const id = `evt_${newId().slice(0, 20)}`;
  const body = JSON.stringify({ id, type: 'webhook.test', created: Math.floor(Date.now() / 1000), data: { message: 'This is a test from your Bitpify shop.' } });
  const res = await send(env, ep, { id, endpoint_id: ep.id, event: 'webhook.test', payload: body, attempts: 1 }, fetchImpl);
  await env.DB.prepare("INSERT INTO webhook_deliveries (id, endpoint_id, event, payload, status, attempts, next_at, last_code, last_error, created_at) VALUES (?1, ?2, 'webhook.test', ?3, ?4, 1, ?5, ?6, ?7, ?5)")
    .bind(id, ep.id, body, res.ok ? 'ok' : 'failed', Date.now(), res.code, res.error).run();
  return res;
}
