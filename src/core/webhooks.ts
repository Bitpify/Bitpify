// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Outbound webhooks, pure parts: which events exist, which addresses are acceptable, how a body is signed
 * and when a failed delivery is retried. Payloads carry no buyer name, phone or address. An endpoint the owner
 * ticked "include the buyer's email" for also gets the email, added when the event is sent (lib/webhooks.ts).
 */
import { addonsJson, type OrderAddons } from './addons.ts';
export const WEBHOOK_EVENTS = {
  'order.created': 'A new order request was placed',
  'order.on_terms': 'An order of a company was accepted on payment terms (it can ship; order.paid follows when nothing is left to pay)',
  'order.deposit_paid': 'The deposit of a pre-order was paid (nothing ships until order.paid)',
  'order.paid': 'An order was paid in full',
  'order.shipped': 'An order was fully shipped',
  'order.cancelled': 'An order was cancelled',
  'order.expired': 'An unpaid order expired',
  'order.refunded': 'A refund was created for an order',
  'payment_issue.opened': 'An order\'s payment needs a person (paid twice, paid late, unknown invoice…)',
  'subscription.started': 'A subscription started after its first payment',
  'subscription.cancelled': 'A subscription was cancelled',
  'review.submitted': 'A product review was sent in (waiting for your approval)',
} as const;
export type WebhookEvent = keyof typeof WEBHOOK_EVENTS;
export const WEBHOOK_EVENT_NAMES = Object.keys(WEBHOOK_EVENTS) as WebhookEvent[];

export const MAX_WEBHOOK_ENDPOINTS = 5;
/** Retry after these delays (attempt 1 failed → wait 1 min, …). After the last one the delivery is marked failed. */
export const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 3600_000, 12 * 3600_000];
export const MAX_ATTEMPTS = RETRY_DELAYS_MS.length + 1;
export const DELIVERY_TIMEOUT_MS = 5000;
export const DELIVERY_KEEP_MS = 30 * 86400_000;

/** Why `v` can't be a webhook address, or null. https only, a real host name, the default port, no credentials. */
export function checkWebhookUrl(v: string): string | null {
  let u: URL;
  try { u = new URL(v); } catch { return 'Enter a full https:// address.'; }
  if (u.protocol !== 'https:') return 'The address must start with https://.';
  if (u.username || u.password) return 'Leave credentials out of the address.';
  if (u.port && u.port !== '443') return 'Use the default HTTPS port (443).';
  const h = u.hostname.toLowerCase();
  if (!h.includes('.') || h.startsWith('[') || /^[\d.]+$/.test(h) || /\.(local|internal|localhost|lan|home|corp)$/.test(h)) return 'Use a public host name, not an IP address or an internal name.';
  if (v.length > 500) return 'The address is too long.';
  return null;
}

/** `events` column: "*" or a comma list of known names. */
export function parseEvents(v: unknown): string {
  const raw = Array.isArray(v) ? v : typeof v === 'string' ? [v] : [];
  const picked = [...new Set(raw.map(String).filter((e) => (WEBHOOK_EVENT_NAMES as string[]).includes(e)))];
  return !picked.length || picked.length === WEBHOOK_EVENT_NAMES.length ? '*' : picked.join(',');
}
export const wantsEvent = (events: string, event: string) => events === '*' || events.split(',').includes(event);

export const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');

/** `Bitpify-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`. Receivers should check t is recent. */
export async function signWebhook(secret: string, tSeconds: number, body: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return `t=${tSeconds},v1=${hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${tSeconds}.${body}`)))}`;
}

/** Delay before attempt number `attempts + 1`, or null when the delivery has used all its attempts. */
export const retryDelay = (attempts: number): number | null => (attempts >= 1 && attempts <= RETRY_DELAYS_MS.length ? RETRY_DELAYS_MS[attempts - 1] : null);

export type OrderRow = { duty_cents?: number; market_id?: number | null; buyer_currency?: string | null; buyer_rate?: number | null; id: string; status: string; currency: string; total_cents: number; subtotal_cents: number | null; discount_cents: number | null; tip_cents?: number | null; tender_cents?: number | null; vat_relief_cents?: number | null; deposit_cents?: number | null; balance_cents?: number; company_id?: string | null; terms_days?: number | null; owed_less_cents?: number | null; due_at?: number | null; po_number?: string | null; buyer_country: string | null; created_at: string };
/** chosen_*: pay what you want (core/pwyw.ts), what the buyer chose for one item in chosen_unit's minor units. */
export type LineRow = { slug: string; quantity: number; unit_price_cents: number; chosen_amount?: number | null; chosen_unit?: string | null; backorder_qty?: number; backorder_date?: string | null; components?: { slug: string; quantity: number }[]; addon_cents?: number; addons?: OrderAddons[] };

/** The stored body of an event that is not about one order (subscription, review): ids and counts only, never a name, email or text. */
export function eventBody(id: string, event: string, tSeconds: number, data: Record<string, unknown>) {
  return { id, type: event, created: tSeconds, data };
}

/** The stored body: ids, amounts, country and items only. No buyer fields; an opted-in endpoint's email is added at send time. */
export function webhookBody(id: string, event: string, tSeconds: number, order: OrderRow, lines: LineRow[], extra: Record<string, unknown> = {}) {
  return {
    id, type: event, created: tSeconds,
    data: {
      order: {
        id: order.id, status: order.status, currency: order.currency, total_cents: order.total_cents,
        subtotal_cents: order.subtotal_cents ?? order.total_cents, discount_cents: order.discount_cents ?? 0,
        // total_cents includes the tip; it is never taxed or discounted.
        tip_cents: order.tip_cents ?? 0,
        ...(order.duty_cents ? { duty_cents: order.duty_cents } : {}),
        // Only on an order paid partly or wholly from a balance.
        ...(order.tender_cents ? { tender_cents: order.tender_cents } : {}),
        // Only under reverse charge with prices that include VAT: total_cents is after this came off.
        ...(order.vat_relief_cents ? { vat_relief_cents: order.vat_relief_cents } : {}),
        // Only on an order paid in two (core/deposits.ts): what the first payment was for, and what is still to pay.
        ...(order.deposit_cents != null ? { deposit_cents: order.deposit_cents, balance_due_cents: order.balance_cents ?? 0 } : {}),
        // Only on an order on payment terms (core/terms.ts): it ships before it is paid, so `status` 'paid' does not mean the money is there.
        ...(order.terms_days != null ? { terms_days: order.terms_days, balance_due_cents: order.balance_cents ?? 0, ...(order.due_at ? { due_at: new Date(order.due_at).toISOString() } : {}), ...(order.owed_less_cents ? { taken_off_cents: order.owed_less_cents } : {}) } : {}),
        ...(order.po_number ? { po_number: order.po_number } : {}),
        ...(order.market_id ? { market_id: order.market_id, ...(order.buyer_currency ? { shown_currency: order.buyer_currency, shown_rate: order.buyer_rate } : {}) } : {}),
        // Only on an order for a company account: its id, never its name.
        ...(order.company_id ? { company_id: order.company_id } : {}),
        country: order.buyer_country ?? null, created_at: order.created_at,
        items: lines.map((l) => ({
          sku: l.slug, quantity: l.quantity, unit_price_cents: l.unit_price_cents,
          // A bundle line: what one unit held when it was ordered.
          ...(l.components?.length ? { components: l.components.map((x) => ({ sku: x.slug, quantity: x.quantity })) } : {}),
          // What was added to it (core/addons.ts), on top of the unit price. Never the text a buyer typed: only that there is one.
          ...(l.addons?.length ? { addon_cents: l.addon_cents ?? 0, addons: addonsJson(l.addons) } : {}),
          ...(l.chosen_amount != null ? { chosen_amount: l.chosen_amount, chosen_unit: l.chosen_unit === 'btc' ? 'sats' : 'minor' } : {}),
          ...(l.backorder_qty ? { backorder_quantity: l.backorder_qty, backorder_date: l.backorder_date } : {}),
        })),
      },
      ...extra,
    },
  };
}
