// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import type { Env } from '../types';
import { hmacSha256Hex, timingSafeEqual } from './crypto';
import { parseTxids } from './txid';

export interface Invoice {
  id: string;
  storeId: string;
  status: 'New' | 'Processing' | 'Expired' | 'Invalid' | 'Settled';
  additionalStatus: 'None' | 'PaidLate' | 'PaidPartial' | 'Marked' | 'Invalid' | 'PaidOver';
  amount: string;
  currency: string;
  checkoutLink: string;
  metadata?: Record<string, unknown>;
  /**
   * Present only on an invoice the payment app holds for its owner's decision (Bitpify Payments’ manual approval). Always read
   * back from the app over the authenticated connection, never taken from a webhook body. `requestedAmount` is what
   * the shop asked for; `amount` is what was approved, which the owner may have changed (to add shipping, say).
   */
  approval?: { status: 'pending' | 'approved' | 'declined' | 'expired'; requestedAmount: string | null; decidedTime: number | null };
  /**
   * Set by `createInvoice` (never by the server): the app refused this shop's return address, so the invoice was
   * made without one. Bitpify Payments does that until the owner lists the shop's address in its dashboard.
   */
  noReturnAddress?: true;
}

/** What `btcpayClient` reads off the Worker env. A regtest e2e can pass the same shape. */
export type BtcpayAuth = {
  BTCPAY_URL: string;
  BTCPAY_STORE_ID: string;
  BTCPAY_API_KEY: string;
  BTCPAY_WEBHOOK_SECRET?: string;
  BTCPAY_PAYMENT_METHODS?: string;
};

/**
 * Greenfield client. `baseUrl` is the BTCPay origin with no path
 * (`https://btcpay.example.com`). Production builds this from the Worker env;
 * tests and a later regtest end-to-end pass their own base URL and fetch.
 */
export type BtcpayClient = {
  baseUrl: string;
  storeId: string;
  apiKey: string;
  webhookSecret: string;
  paymentMethods?: string;
  fetch: typeof fetch;
};

/** Bound a hung BTCPay so checkout and webhooks fail into the retry path. */
export const BTCPAY_TIMEOUT_MS = 8_000;

function timed(fetchImpl: typeof fetch, ms: number): typeof fetch {
  return (input, init) => {
    if (init?.signal) return fetchImpl(input, { redirect: 'manual', ...init });
    return fetchImpl(input, { redirect: 'manual', ...init, signal: AbortSignal.timeout(ms) });
  };
}

export function btcpayClient(env: BtcpayAuth, fetchImpl: typeof fetch = fetch): BtcpayClient {
  if (!env.BTCPAY_URL?.trim() || !env.BTCPAY_STORE_ID?.trim() || !env.BTCPAY_API_KEY?.trim()) throw new Error('No payment app is connected: add Bitpify Payments or BTCPay Server in Admin → Settings → Payments');
  return {
    baseUrl: env.BTCPAY_URL.replace(/\/$/, ''),
    storeId: env.BTCPAY_STORE_ID,
    apiKey: env.BTCPAY_API_KEY,
    webhookSecret: env.BTCPAY_WEBHOOK_SECRET ?? '',
    paymentMethods: env.BTCPAY_PAYMENT_METHODS,
    fetch: timed(fetchImpl, BTCPAY_TIMEOUT_MS),
  };
}

function isClient(src: BtcpayAuth | BtcpayClient): src is BtcpayClient {
  return typeof (src as BtcpayClient).baseUrl === 'string' && typeof (src as BtcpayClient).fetch === 'function';
}

function asClient(src: BtcpayAuth | BtcpayClient, fetchImpl?: typeof fetch): BtcpayClient {
  if (isClient(src)) return fetchImpl ? { ...src, fetch: timed(fetchImpl, BTCPAY_TIMEOUT_MS) } : src;
  return btcpayClient(src, fetchImpl ?? fetch);
}

const headers = (c: BtcpayClient) => ({ Authorization: `token ${c.apiKey}`, 'Content-Type': 'application/json' });

export async function createInvoice(
  src: BtcpayAuth | BtcpayClient,
  p: {
    amountCents: number;
    currency: string;
    orderId: string;
    itemDesc: string;
    redirectURL: string;
    expirationMinutes: number;
    speedPolicy: string;
    /** Shop-only HMAC so a retry can recognise an invoice this shop created. */
    issueToken?: string;
  },
  fetchImpl?: typeof fetch,
): Promise<Invoice> {
  const c = asClient(src, fetchImpl);
  // Privacy: only the order id, an item summary and the issue token go to BTCPay —
  // no names, emails or addresses.
  const body = {
    amount: (p.amountCents / 100).toFixed(2),
    currency: p.currency,
    metadata: {
      orderId: p.orderId,
      itemDesc: p.itemDesc.slice(0, 200),
      ...(p.issueToken ? { issueToken: p.issueToken } : {}),
    },
    checkout: {
      ...(c.paymentMethods ? { paymentMethods: c.paymentMethods.split(',').map((x) => x.trim()).filter(Boolean) } : {}),
      speedPolicy: p.speedPolicy,
      expirationMinutes: p.expirationMinutes,
      redirectURL: p.redirectURL,
      redirectAutomatically: true,
    },
  };
  const post = (b: unknown) => c.fetch(`${c.baseUrl}/api/v1/stores/${encodeURIComponent(c.storeId)}/invoices`, {
    method: 'POST',
    headers: headers(c),
    body: JSON.stringify(b),
  });
  let r = await post(body);
  let noReturnAddress = false;
  if (r.status === 422) {
    // Bitpify Payments refuses a return address that its owner has not listed. A missing return link must not stop a sale:
    // the invoice is created without it, and the order timeline says what to fix. Anything else is a real error.
    const text = await r.text();
    if (!text.includes('redirect-url-not-allowed')) throw new Error(`Payment app create invoice 422: ${text.slice(0, 300)}`);
    const { redirectURL: _u, redirectAutomatically: _a, ...checkout } = body.checkout;
    r = await post({ ...body, checkout });
    noReturnAddress = true;
  }
  if (!r.ok) throw new Error(`Payment app create invoice ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const inv = (await r.json()) as Invoice;
  return noReturnAddress ? { ...inv, noReturnAddress: true } : inv;
}

/**
 * Invoices whose metadata.orderId is this order. Used to adopt one we already
 * created (retry after a crash) instead of creating a second.
 * A 404 means this BTCPay build has no list route; the caller may create.
 */
export async function listInvoices(
  src: BtcpayAuth | BtcpayClient,
  orderId: string,
  fetchImpl?: typeof fetch,
): Promise<Invoice[]> {
  const c = asClient(src, fetchImpl);
  const url = `${c.baseUrl}/api/v1/stores/${encodeURIComponent(c.storeId)}/invoices?orderId=${encodeURIComponent(orderId)}`;
  const r = await c.fetch(url, { headers: headers(c) });
  if (r.status === 404) return [];
  if (!r.ok) throw new Error(`Payment app list invoices ${r.status}`);
  const data = await r.json();
  if (!Array.isArray(data)) throw new Error('Payment app list invoices: unexpected body');
  return (data as Invoice[]).filter((inv) => inv.storeId === c.storeId);
}

/**
 * Store-scoped path works on BTCPay 1.x/2.x; newer builds also expose
 * /api/v1/invoices/{id}. Try store-scoped first, fall back on 404.
 */
export async function getInvoice(src: BtcpayAuth | BtcpayClient, invoiceId: string, fetchImpl?: typeof fetch): Promise<Invoice | null> {
  const c = asClient(src, fetchImpl);
  const id = encodeURIComponent(invoiceId);
  let r = await c.fetch(`${c.baseUrl}/api/v1/stores/${encodeURIComponent(c.storeId)}/invoices/${id}`, { headers: headers(c) });
  if (r.status === 404) r = await c.fetch(`${c.baseUrl}/api/v1/invoices/${id}`, { headers: headers(c) });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`Payment app get invoice ${r.status}`);
  const inv = (await r.json()) as Invoice;
  // Missing store id is not "ours". A payload from another store is ignored.
  if (inv.storeId !== c.storeId) return null;
  return inv;
}

/**
 * The on-chain transaction ids that paid an invoice (empty when none are known).
 * Best effort: the order is already paid, so a failure here must never block it.
 */
export async function getPaymentTxids(src: BtcpayAuth | BtcpayClient, invoiceId: string, fetchImpl?: typeof fetch): Promise<string[]> {
  const c = asClient(src, fetchImpl);
  const r = await c.fetch(`${c.baseUrl}/api/v1/stores/${encodeURIComponent(c.storeId)}/invoices/${encodeURIComponent(invoiceId)}/payment-methods`, { headers: headers(c) });
  if (!r.ok) throw new Error(`Payment app payment methods ${r.status}`);
  return parseTxids(await r.json());
}

/** How an invoice can be paid and what has arrived on it, as the app sends it (core/pos.ts reads the fields it needs). */
export async function getInvoicePaymentMethods(src: BtcpayAuth | BtcpayClient, invoiceId: string, fetchImpl?: typeof fetch): Promise<unknown> {
  const c = asClient(src, fetchImpl);
  const r = await c.fetch(`${c.baseUrl}/api/v1/stores/${encodeURIComponent(c.storeId)}/invoices/${encodeURIComponent(invoiceId)}/payment-methods`, { headers: headers(c) });
  if (!r.ok) throw new Error(`Payment app payment methods ${r.status}`);
  return r.json();
}

/**
 * Void an invoice this shop is replacing so the buyer cannot pay it as well
 * as the new one. BTCPay only accepts this while the invoice is still New;
 * the caller decides what to do when it is already Expired, Invalid or paid.
 * The store-scoped path is gone on BTCPay 2.x; fall back to the plain one.
 */
export async function markInvoiceInvalid(
  src: BtcpayAuth | BtcpayClient,
  invoiceId: string,
  fetchImpl?: typeof fetch,
): Promise<Invoice> {
  const c = asClient(src, fetchImpl);
  const id = encodeURIComponent(invoiceId);
  const body = JSON.stringify({ status: 'Invalid' });
  const post = (url: string) => c.fetch(url, { method: 'POST', headers: headers(c), body });
  let r = await post(`${c.baseUrl}/api/v1/stores/${encodeURIComponent(c.storeId)}/invoices/${id}/status`);
  if (r.status === 404) r = await post(`${c.baseUrl}/api/v1/invoices/${id}/status`);
  if (!r.ok) throw new Error(`Payment app mark invoice invalid ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const inv = (await r.json()) as Invoice;
  if (inv.storeId !== c.storeId) throw new Error('Payment app mark invoice invalid: wrong store');
  return inv;
}

/** BTCPay-Sig: sha256=HMAC256(secret, raw body) */
/**
 * Refund an invoice. BTCPay answers with a pull payment: the buyer opens its
 * `viewLink`, enters their own address, and the merchant approves the payout
 * in BTCPay. `amount` is a decimal string in `currency` (the invoice's), paid
 * at the rate of the moment. `payoutMethod` is the on-chain method id.
 */
/**
 * BTCPay's refund variants used here: Custom (an amount in the store currency),
 * OverpaidAmount (only what was paid above the invoice) and RateThen (what was
 * paid, at the rate of the payment).
 */
export type RefundVariant = 'Custom' | 'OverpaidAmount' | 'RateThen';

/** BTCPay answered a refund request with a 4xx: it refused it and created nothing. Any other failure is ambiguous. */
export class RefundRefused extends Error {}

export async function createRefund(
  src: BtcpayAuth | BtcpayClient,
  invoiceId: string,
  o: { amount?: string; currency?: string; name: string; description: string; payoutMethod?: string; variant?: RefundVariant },
  fetchImpl?: typeof fetch,
): Promise<{ id: string; viewLink: string }> {
  const c = asClient(src, fetchImpl);
  const method = (c.paymentMethods ?? '').split(',').map((x) => x.trim()).find(Boolean) || 'BTC-CHAIN';
  const r = await c.fetch(`${c.baseUrl}/api/v1/stores/${encodeURIComponent(c.storeId)}/invoices/${encodeURIComponent(invoiceId)}/refund`, {
    method: 'POST',
    headers: headers(c),
    body: JSON.stringify({
      name: o.name, description: o.description, payoutMethodId: o.payoutMethod ?? method,
      ...(o.variant && o.variant !== 'Custom'
        ? { refundVariant: o.variant }
        : { refundVariant: 'Custom', customAmount: o.amount, customCurrency: o.currency }),
    }),
  });
  if (r.status >= 400 && r.status < 500) throw new RefundRefused(`BTCPay refund ${r.status}: ${(await r.text()).slice(0, 300)}`);
  if (!r.ok) throw new Error(`BTCPay refund ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const pp = (await r.json()) as { id?: string; viewLink?: string };
  if (!pp.id || !pp.viewLink) throw new Error('BTCPay refund: no pull payment in the answer');
  return { id: String(pp.id), viewLink: String(pp.viewLink) };
}

export async function verifyWebhook(env: { BTCPAY_WEBHOOK_SECRET?: string }, raw: ArrayBuffer, header: string | undefined): Promise<boolean> {
  if (!header || !env.BTCPAY_WEBHOOK_SECRET) return false;
  const [algo, sig] = header.split('=');
  if (algo !== 'sha256' || !sig) return false;
  const expected = await hmacSha256Hex(env.BTCPAY_WEBHOOK_SECRET, raw);
  return timingSafeEqual(expected, sig.toLowerCase());
}

export const invoiceAdminUrl = (env: BtcpayAuth, id: string) =>
  `${(env.BTCPAY_URL ?? '').replace(/\/$/, '')}/invoices/${encodeURIComponent(id)}`;

const loopback = (host: string) => host === 'localhost' || host === '127.0.0.1' || host === '::1';

/** Buyer redirects only go to the configured BTCPay origin (loopback aliases count as one). */
export function isBtcpayCheckoutUrl(baseUrl: string, link: unknown): link is string {
  if (typeof baseUrl !== 'string' || typeof link !== 'string' || !baseUrl || !link) return false;
  let base: URL;
  let url: URL;
  try {
    base = new URL(baseUrl);
    url = new URL(link);
  } catch {
    return false;
  }
  if (url.username || url.password) return false;
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
  if (url.protocol !== base.protocol || url.port !== base.port) return false;
  if (url.hostname === base.hostname) return true;
  return loopback(url.hostname) && loopback(base.hostname);
}
