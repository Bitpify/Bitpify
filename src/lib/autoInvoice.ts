// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Checkout invoices (store.config.ts `payment.autoInvoice`, default on).
 *
 * After stock is reserved, checkout creates one BTCPay invoice and the buyer
 * is sent to its checkout. Staff can still send an invoice by hand. That is
 * the whole flow when autoInvoice is false, and the fallback when BTCPay errors.
 *
 * One invoice per order:
 * - a claim row lets only one creator run at a time;
 * - the order id is sent as BTCPay metadata.orderId;
 * - invoiceIssueToken is an HMAC only this shop can compute, so a retry can
 *   adopt an invoice that was created but not saved, and will not adopt an
 *   invoice someone else created on the same store.
 * A second call finds the id already stored and does not create another.
 *
 * If BTCPay errors, the order stays reserved. Staff are notified on the first
 * failure and when retries run out (one call to notifyOwner in src/core/notify.ts). The
 * every-minute job retries up to AUTO_INVOICE_MAX_ATTEMPTS, counting the
 * checkout attempt, waiting 1, 5, 15, then 60 minutes. Opening the order in
 * the admin retries an attempt that is already due.
 *
 * Expired or Invalid invoices: payment.expiryStock "release" (default) sets
 * stock_release_at to now + expiryGraceMinutes (default 60). The same job then
 * marks the order expired and restores stock. Grace 0 does it on the webhook.
 * "hold" only flags the order. A partial payment is not released. Processing
 * means confirmations are still due; Settled marks the order paid. A payment
 * after the stock was released is flagged and does not mark the order paid.
 */
import { autoInvoiceEnabled, expiryReleasePolicy } from '../core/paymentPolicy.ts';
import { CMS_URL } from '../core/store.ts';
import { taxMode } from '../core/vat.ts';
import { invoiceTax, taxStatements, vatOnTop, type OrderTax, type TaxTerms } from '../core/orderTax.ts';
import { releaseExcessStatements } from '../core/ledger.ts';
import type { Env, OrderView, Settings } from '../types';
import { createInvoice, getInvoice, isBtcpayCheckoutUrl, listInvoices, markInvoiceInvalid, type Invoice } from './btcpay';
import { hmacSha256Hex, randomToken } from './crypto';
import { notifyOwner } from '../core/notify';
import {
  addEvent, applyInvoice, connectionOf, closeOrder, emailInvoice, getLines, getOrder, invoiceAmountMatches, itemDesc, markPaid, ORDER_SELECT, orderLink, recordInvoice, updateMeta,
} from './orders';
import { checkOrderAmounts, hasChosenAmounts } from '../core/pwyw';
import { openOrders } from './pii';
import { appOfShop } from './paymentApp';
import { sendReceivedEmail } from './orderEmails';
import { loadSettings } from './settings';
import { invoiceExpiryMinutes, speedPolicy } from './site';
import { money } from './util';

type D1Database = import('@cloudflare/workers-types').D1Database;

/** Checkout plus later attempts. After this, staff send the invoice by hand. */
export const AUTO_INVOICE_MAX_ATTEMPTS = 5;
/** Wait after attempt 1, 2, 3 and 4. Attempt 5 is the last and does not schedule another. */
export const AUTO_INVOICE_BACKOFF_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000] as const;
/** A creator that dies mid-request stops blocking the next attempt after this. */
const CLAIM_MS = 30_000;

export type EnsureResult =
  | { ok: true; order: OrderView; checkoutUrl?: string; invoiceId: string; created: boolean }
  | { ok: false; pending?: boolean; error: string; attempt?: number; last?: boolean };

export type CheckoutEnv = {
  DB?: D1Database;
  PUBLIC_URL?: string;
  BTCPAY_URL?: string;
  BTCPAY_STORE_ID?: string;
  BTCPAY_API_KEY?: string;
  BTCPAY_WEBHOOK_SECRET?: string;
  BTCPAY_PAYMENT_METHODS?: string;
  ORDER_LINK_SECRET?: string;
  MAIL_FROM?: string;
  RESEND_API_KEY?: string;
  NTFY_TOPIC_URL?: string;
  NTFY_TOKEN?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHAT_ID?: string;
};

/** Shop-only marker stored on the BTCPay invoice. Not a secret by itself; useless without the signing key. */
export async function invoiceIssueToken(secret: string, orderId: string): Promise<string> {
  return (await hmacSha256Hex(secret, `btcpay-issue:${orderId}`)).slice(0, 32);
}

export function btcpayReady(env: CheckoutEnv): env is CheckoutEnv & {
  BTCPAY_URL: string;
  BTCPAY_STORE_ID: string;
  BTCPAY_API_KEY: string;
  ORDER_LINK_SECRET: string;
  PUBLIC_URL: string;
  DB: D1Database;
} {
  return !!(
    env.DB && env.BTCPAY_URL?.trim() && env.BTCPAY_STORE_ID?.trim() && env.BTCPAY_API_KEY?.trim()
    && env.ORDER_LINK_SECRET?.trim() && env.PUBLIC_URL?.trim()
  );
}

/**
 * Can checkout take an order? With the invoice at checkout it needs BTCPay.
 * With `payment.autoInvoice` off, staff approve each order by hand, so it
 * needs only what saves an order and links the buyer back to it; a payment
 * app can be connected later, before the first approval.
 */
export function checkoutOpen(env: CheckoutEnv): boolean {
  return autoInvoiceEnabled() ? btcpayReady(env) : !!(env.DB && env.ORDER_LINK_SECRET?.trim() && env.PUBLIC_URL?.trim());
}

function safeCheckoutUrl(base: string, link: string | null | undefined): string | undefined {
  return isBtcpayCheckoutUrl(base, link) ? link : undefined;
}

function changesOf(res: { meta?: { changes?: number } } | undefined): number {
  return res?.meta?.changes ?? 0;
}

/** Staff ping when a checkout invoice could not be created or voided. */
type AlertKind = 'create' | 'void' | 'blocked';

async function alertStaff(env: Env, orderId: string, totalCents: number, attempt: number, last: boolean, kind: AlertKind = 'create'): Promise<void> {
  const problem = kind === 'void'
    ? 'The payment app did not invalidate the invoice being replaced'
    : kind === 'blocked'
      ? 'The previous invoice is paid or is not from this store, so it was not replaced'
      : 'The payment app did not create an invoice';
  const auto = autoInvoiceEnabled();
  const next = kind === 'blocked'
    ? 'Nothing will be retried. Check the order in your payment app.'
    // Orders approved by hand are never retried by the job (retryAutoInvoices), so the alert must not promise it.
    : !auto
      ? `Nothing is retried by itself, because you approve orders by hand. Open the order and try again in a few minutes.${kind === 'void' ? ' The previous invoice stays in place until then.' : ' The buyer has not been sent an invoice yet.'}`
    : last
      ? 'Automatic retries have stopped. Check the order in the admin and in your payment app.'
      : kind === 'void'
        ? 'Another attempt is scheduled. The previous invoice stays in place so a second one is not opened beside it.'
        : 'Another attempt is scheduled. The buyer was shown the manual invoice page.';
  const title = kind === 'create' ? `Invoice failed ${orderId}` : `Invoice not voided ${orderId}`;
  await notifyOwner(env, {
    title,
    body: `${orderId} (${money(totalCents)}). ${problem}${auto ? ` (attempt ${attempt} of ${AUTO_INVOICE_MAX_ATTEMPTS})` : ''}. ${next}\n${CMS_URL}/admin/orders/${orderId}`,
  });
}

async function claimInvoice(db: D1Database, orderId: string, token: string, nowMs: number, currentInvoiceId: string | null): Promise<boolean> {
  await db.prepare("INSERT OR IGNORE INTO cms_order_meta(order_id, source, updated_at) VALUES (?, 'web', ?)").bind(orderId, nowMs).run();
  const stale = nowMs - CLAIM_MS;
  const res = currentInvoiceId
    ? await db.prepare(
      `UPDATE cms_order_meta SET invoice_claim = ?1, invoice_claim_at = ?2, updated_at = ?2
       WHERE order_id = ?3 AND btcpay_invoice_id = ?4
         AND (invoice_claim IS NULL OR invoice_claim_at IS NULL OR invoice_claim_at < ?5)`,
    ).bind(token, nowMs, orderId, currentInvoiceId, stale).run()
    : await db.prepare(
      `UPDATE cms_order_meta SET invoice_claim = ?1, invoice_claim_at = ?2, updated_at = ?2
       WHERE order_id = ?3 AND (btcpay_invoice_id IS NULL OR btcpay_invoice_id = '')
         AND (invoice_claim IS NULL OR invoice_claim_at IS NULL OR invoice_claim_at < ?4)
         -- Accepted on payment terms meanwhile (lib/terms.ts): it is paid with an invoice of lib/balances.ts.
         AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.id = ?3 AND o.balance_open = 1 AND o.terms_days IS NOT NULL)`,
    ).bind(token, nowMs, orderId, stale).run();
  if (changesOf(res) < 1) return false;
  const row = await db.prepare('SELECT invoice_claim FROM cms_order_meta WHERE order_id = ?').bind(orderId).first<{ invoice_claim: string | null }>();
  return row?.invoice_claim === token;
}

async function noteFailure(db: D1Database, orderId: string, token: string, nowMs: number, invalidateId: string | null): Promise<{ attempt: number; last: boolean }> {
  const row = await db.prepare('SELECT invoice_attempts AS n FROM cms_order_meta WHERE order_id = ?').bind(orderId).first<{ n: number }>();
  const attempt = (row?.n ?? 0) + 1;
  const last = attempt >= AUTO_INVOICE_MAX_ATTEMPTS;
  const delay = AUTO_INVOICE_BACKOFF_MS[Math.min(attempt - 1, AUTO_INVOICE_BACKOFF_MS.length - 1)] ?? AUTO_INVOICE_BACKOFF_MS[AUTO_INVOICE_BACKOFF_MS.length - 1]!;
  // No date when nothing will act on it: turning automatic invoices on later must not send this order's invoice unasked.
  const next = last || !autoInvoiceEnabled() ? null : nowMs + delay;
  await db.prepare(
    `UPDATE cms_order_meta SET invoice_attempts = ?1, invoice_next_at = ?2, invoice_invalidate_id = ?3,
       invoice_claim = NULL, invoice_claim_at = NULL, updated_at = ?4
     WHERE order_id = ?5 AND invoice_claim = ?6`,
  ).bind(attempt, next, invalidateId, nowMs, orderId, token).run();
  return { attempt, last };
}

/**
 * The invoice being replaced must not stay payable. A New invoice is marked
 * Invalid and the replacement waits until that succeeds. Expired is voided
 * when BTCPay allows it; if BTCPay refuses, replacement still proceeds because
 * a late payment on it is already handled as a double-pay flag. Settled or
 * Processing is not replaced. Missing or foreign store ids are not acted on.
 */
async function retireReplacedInvoice(env: Env, invoiceId: string, fetchImpl?: typeof fetch): Promise<'ready' | 'retry' | 'stop'> {
  let current: Invoice | null;
  try {
    current = await getInvoice(env, invoiceId, fetchImpl);
  } catch {
    return 'retry';
  }
  if (!current) return 'stop';
  if (current.status === 'Invalid') return 'ready';
  if (current.status === 'Settled' || current.status === 'Processing') return 'stop';
  try {
    const updated = await markInvoiceInvalid(env, invoiceId, fetchImpl);
    if (!updated.storeId || updated.storeId !== env.BTCPAY_STORE_ID) return 'stop';
    if (updated.status === 'Invalid') return 'ready';
  } catch {
    /* Re-read below: a 4xx on an already-expired invoice is not a retry. */
  }
  try {
    current = await getInvoice(env, invoiceId, fetchImpl);
  } catch {
    return 'retry';
  }
  if (!current) return 'stop';
  if (current.status === 'Invalid') return 'ready';
  if (current.status === 'New') return 'retry';
  if (current.status === 'Expired') return 'ready';
  return 'stop';
}

async function finishExisting(env: Env, o: OrderView): Promise<EnsureResult> {
  if (!o.btcpay_invoice_id) return { ok: false, error: 'Invoice was not created' };
  if (o.status === 'reserved') {
    const iso = new Date().toISOString();
    await env.DB.prepare(
      "UPDATE orders SET status = 'awaiting_payment', invoice_sent_at = COALESCE(invoice_sent_at, ?3), updated_at = ?1 WHERE id = ?2 AND status = 'reserved'",
    ).bind(iso, o.id, o.invoice_hold === 'pending' ? null : iso).run();
  }
  await env.DB.prepare(
    'UPDATE cms_order_meta SET invoice_next_at = NULL, invoice_claim = NULL, invoice_claim_at = NULL, invoice_invalidate_id = NULL, updated_at = ? WHERE order_id = ?',
  ).bind(Date.now(), o.id).run();
  const fresh = (await getOrder(env.DB, o.id)) ?? o;
  return {
    ok: true,
    created: false,
    order: fresh,
    invoiceId: fresh.btcpay_invoice_id ?? o.btcpay_invoice_id,
    checkoutUrl: fresh.invoice_hold === 'pending' ? undefined : safeCheckoutUrl(env.BTCPAY_URL, fresh.checkout_link),
  };
}

/**
 * `replacingId`: a replacement never adopts the invoice it replaces, nor another dead one from an earlier replacement.
 * It may adopt a live one with the same token, if an earlier attempt created it and died before saving the id.
 */
async function findOurs(env: Env, orderId: string, token: string, totalCents: number, currency: string, replacingId: string | null, fetchImpl?: typeof fetch): Promise<Invoice | null> {
  const list = await listInvoices(env, orderId, fetchImpl);
  const matches = list.filter((inv) => {
    if (replacingId && (inv.id === replacingId || inv.status === 'Expired' || inv.status === 'Invalid')) return false;
    const meta = inv.metadata ?? {};
    return meta.orderId === orderId && meta.issueToken === token && invoiceAmountMatches({ amount_cents: totalCents, currency }, inv);
  });
  if (!matches.length) return null;
  const rank = (status: string) => (status === 'Settled' || status === 'Processing' || status === 'New' ? 0 : 1);
  matches.sort((a, b) => rank(a.status) - rank(b.status));
  return matches[0] ?? null;
}

async function attachInvoice(
  env: Env,
  o: OrderView,
  inv: Invoice,
  shippingCents: number,
  total: number,
  link: string | null,
  token: string,
  nowMs: number,
  replacingId: string | null,
  author: string,
  created: boolean,
): Promise<boolean> {
  const currency = o.currency || 'EUR';
  // Bitpify Payments can hold a new invoice for its owner's decision. A held invoice has no address and cannot be paid, so the
  // buyer is not given the link, no payment clock starts and no invoice email goes out until it is approved
  // (applyInvoice, lib/orders.ts, sees that and takes it from there).
  const held = inv.status === 'New' && inv.approval?.status === 'pending';
  await recordInvoice(env.DB, o.id, inv.id, total, currency, connectionOf(env));
  const res = await env.DB.prepare(
    `UPDATE cms_order_meta SET
       shipping_cents = ?1, invoice_total_cents = ?2, btcpay_invoice_id = ?3, checkout_link = ?4,
       invoice_status = ?5, invoice_additional = ?6, invoice_checked_at = ?7, invoice_hold = ?10,
       flag = '', flag_note = '', invoice_claim = NULL, invoice_claim_at = NULL, invoice_next_at = NULL,
       invoice_invalidate_id = NULL, stock_release_at = NULL, updated_at = ?7,
       -- A new invoice gets a reminder of its own.
       reminder_sent_at = CASE WHEN ?11 = 1 THEN NULL ELSE reminder_sent_at END
     WHERE order_id = ?8 AND invoice_claim = ?9`,
  ).bind(
    shippingCents, total, inv.id, link, inv.status, inv.additionalStatus || 'None', nowMs, o.id, token, held ? 'pending' : null, replacingId ? 1 : 0,
  ).run();
  if (changesOf(res) < 1) return false;
  const iso = new Date(nowMs).toISOString();
  await env.DB.prepare(
    // An invoice to pay now takes the place of any payment terms asked for.
    "UPDATE orders SET status = 'awaiting_payment', terms_days = NULL, invoice_sent_at = ?3, updated_at = ?1 WHERE id = ?2 AND status IN ('reserved','awaiting_payment')",
  ).bind(iso, o.id, held ? null : iso).run();
  await addEvent(
    env.DB, o.id, 'payment',
    `${replacingId ? `New invoice ${inv.id} (replaces ${replacingId})` : created ? `Invoice ${inv.id} created` : `Invoice ${inv.id} matched on retry`} — ${money(total)} ${o.balance_open ? 'deposit; the rest is paid later' : `incl. ${money(shippingCents)} shipping`}`,
    author,
  );
  if (held) await addEvent(env.DB, o.id, 'payment', `Held in ${appOfShop(await loadSettings(env.DB), env).short} until you approve it there. The buyer cannot pay yet and has not been sent the invoice.`, author);
  return true;
}

/**
 * A balance covers everything: no invoice, the order is paid. Anything held above what is due (the amount went down
 * since) goes back to the balance in the same batch. markPaid is conditional, so two callers make it paid once.
 */
async function settleFromBalance(env: Env, s: Settings, o: OrderView, due: number, shippingCents: number, terms: TaxTerms, tax: OrderTax): Promise<EnsureResult> {
  const now = Date.now();
  const open = "EXISTS (SELECT 1 FROM orders WHERE id = ?1 AND status IN ('reserved','awaiting_payment'))";
  await env.DB.batch([
    env.DB.prepare("INSERT OR IGNORE INTO cms_order_meta(order_id, source, updated_at) VALUES (?1, 'web', ?2)").bind(o.id, now),
    ...await releaseExcessStatements(env.DB, o.id, due, now),
    env.DB.prepare(`UPDATE cms_order_meta SET shipping_cents = ?2, invoice_total_cents = 0, btcpay_invoice_id = NULL, checkout_link = NULL, invoice_status = NULL,
      invoice_next_at = NULL, invoice_claim = NULL, invoice_claim_at = NULL, invoice_invalidate_id = NULL, stock_release_at = NULL, updated_at = ?3 WHERE order_id = ?1 AND ${open}`)
      .bind(o.id, shippingCents, now),
  ]);
  await env.DB.batch(taxStatements(env.DB, o.id, terms, tax, true));
  const paid = await markPaid(env, s, (await getOrder(env.DB, o.id))!);
  if (paid.status !== 'paid' && paid.status !== 'shipped') return { ok: false, error: `Order is ${paid.status}; it can't be paid from the balance.` };
  return { ok: true, created: false, order: paid, invoiceId: '' };
}

/**
 * Create the BTCPay invoice for this order, or return the one it already has.
 * `replace` creates a new invoice over an expired one (staff "send a new invoice").
 * Failures leave a reserved order reserved. Replacing an existing invoice does
 * not drop that invoice when BTCPay errors.
 */
export async function ensureInvoice(
  env: Env,
  settings: Settings,
  o: OrderView,
  opts: {
    shippingCents?: number;
    email?: boolean;
    author?: string;
    fetchImpl?: typeof fetch;
    replace?: boolean;
    nowMs?: number;
  } = {},
): Promise<EnsureResult> {
  if (o.status !== 'reserved' && o.status !== 'awaiting_payment') {
    return { ok: false, error: `Order is ${o.status}; it can't be invoiced.` };
  }
  const replacingId = opts.replace && o.btcpay_invoice_id ? o.btcpay_invoice_id : null;
  if (!replacingId && o.btcpay_invoice_id) return finishExisting(env, o);

  const nowMs = opts.nowMs ?? Date.now();
  const shippingCents = opts.shippingCents ?? o.shipping_cents ?? o.shipping_quote_cents ?? 0;
  const currency = o.currency || 'EUR';
  const author = opts.author ?? '';
  // The VAT of the invoiced shape: extracted from tax-inclusive prices, or the
  // amount an exclusive invoice adds on top of them.
  const lines = await getLines(env.DB, o.id);
  // Pay what you want and tips (core/pwyw.ts): before any invoice is created or re-created, the amounts on the
  // order must still be the ones checkout accepted. A mismatch is never invoiced; a person looks at it.
  if (hasChosenAmounts(o, lines)) {
    const problem = checkOrderAmounts(o, lines);
    if (problem) {
      if (o.flag !== 'needs_attention') {
        await updateMeta(env.DB, o.id, { flag: 'needs_attention', flag_note: `Not invoiced: the order's amounts do not add up (${problem}).` });
        await addEvent(env.DB, o.id, 'payment', `No invoice created: the buyer-chosen amounts or the tip do not add up (${problem})`, opts.author ?? '');
        await notifyOwner(env, { title: `⚠️ ${o.id} needs attention`, body: `${o.id}: no invoice created, the order's amounts do not add up (${problem}).\n${CMS_URL}/admin/orders/${o.id}` });
      }
      return { ok: false, error: `This order's amounts do not add up (${problem}), so no invoice was created.` };
    }
  }
  // An order keeps the rates it was sold at, and reverse charge if it was sold under it (core/orderTax.ts).
  const { terms, tax, totalCents } = await invoiceTax(env.DB, taxMode(settings), o, lines, shippingCents);
  // What the buyer owes, and the part a balance does not cover: only that part is invoiced, and payments are matched
  // against the invoice, so a smaller one is never taken for it.
  // A pre-order paid in two asks for its deposit now (core/deposits.ts); the rest has invoices of its own (lib/balances.ts).
  const whole = totalCents + shippingCents + vatOnTop(terms, tax);
  const due = o.deposit_cents != null && o.balance_open ? Math.min(o.deposit_cents, whole) : whole;
  const tender = o.tender_cents ?? 0;
  if (tender > 0 && due <= tender) {
    if (replacingId) {
      const retired = await retireReplacedInvoice(env, replacingId, opts.fetchImpl);
      if (retired !== 'ready') return { ok: false, error: 'The balance covers the new amount, but the previous invoice could not be voided. Try again, or check it in the payment app.' };
    }
    return settleFromBalance(env, settings, o, due, shippingCents, terms, tax);
  }
  const total = due - tender;
  const token = randomToken(16);
  const claimed = await claimInvoice(env.DB, o.id, token, nowMs, replacingId);
  if (!claimed) {
    const fresh = await getOrder(env.DB, o.id);
    if (fresh?.btcpay_invoice_id && fresh.btcpay_invoice_id !== replacingId) return finishExisting(env, fresh);
    return { ok: false, pending: true, error: 'The payment app is already creating an invoice for this order. Refresh in a moment.' };
  }

  const fail = async (error: unknown): Promise<EnsureResult> => {
    const message = error instanceof Error ? error.message.slice(0, 300) : 'Invoice was not created';
    const detail = error instanceof Error && error.message.startsWith('Payment app') ? error.message.slice(0, 120) : (error instanceof Error ? error.name : 'Error');
    console.error('BTCPay invoice failed', o.id, detail);
    const { attempt, last } = await noteFailure(env.DB, o.id, token, nowMs, replacingId);
    if (attempt === 1 || last) await alertStaff(env, o.id, total, attempt, last, replacingId ? 'void' : 'create');
    return { ok: false, error: message, attempt, last };
  };

  try {
    if (replacingId) {
      const retired = await retireReplacedInvoice(env, replacingId, opts.fetchImpl);
      if (retired === 'retry') return fail(new Error('The payment app did not invalidate the previous invoice'));
      if (retired === 'stop') {
        await env.DB.prepare(
          `UPDATE cms_order_meta SET invoice_claim = NULL, invoice_claim_at = NULL, invoice_next_at = NULL,
             invoice_invalidate_id = NULL, updated_at = ? WHERE order_id = ? AND invoice_claim = ?`,
        ).bind(nowMs, o.id, token).run();
        await alertStaff(env, o.id, total, 1, true, 'blocked');
        return { ok: false, error: 'The previous invoice is paid or is not from this store, so it was not replaced.' };
      }
    }
    const issueToken = await invoiceIssueToken(env.ORDER_LINK_SECRET, o.id);
    let inv = await findOurs(env, o.id, issueToken, total, currency, replacingId, opts.fetchImpl);
    const created = !inv;
    if (!inv) {
      inv = await createInvoice(env, {
        amountCents: total,
        currency,
        orderId: o.id,
        itemDesc: `${o.balance_open ? 'Deposit: ' : ''}${itemDesc(lines)}`,
        redirectURL: await orderLink(env, o.id),
        expirationMinutes: invoiceExpiryMinutes(),
        speedPolicy: speedPolicy(),
        issueToken,
      }, opts.fetchImpl);
    }
    const link = safeCheckoutUrl(env.BTCPAY_URL, inv.checkoutLink) ?? null;
    const attached = await attachInvoice(env, o, inv, shippingCents, total, link, token, nowMs, replacingId, author, created);
    if (!attached) {
      const fresh = await getOrder(env.DB, o.id);
      if (fresh?.btcpay_invoice_id && fresh.btcpay_invoice_id !== replacingId) return finishExisting(env, fresh);
      return fail(new Error('Invoice was not saved on the order'));
    }
    // Stamp what this invoice was priced with — the rate, the VAT and the mode —
    // so the receipt always renders the way it was sold, even if rates or the
    // mode change later.
    await env.DB.batch(taxStatements(env.DB, o.id, terms, tax, true));
    let fresh = (await getOrder(env.DB, o.id))!;
    if (inv.noReturnAddress) {
      await addEvent(env.DB, o.id, 'payment', `The payment app did not accept this shop's address as a return address, so the buyer is not led back here after paying. Add ${new URL(env.PUBLIC_URL).origin} to its list of return addresses (Bitpify Payments dashboard → Settings → Return addresses).`);
    }
    const held = fresh.invoice_hold === 'pending';
    // While held, the buyer is told the order is received (the invoice follows on approval) and stays on the order page.
    if (held) { if (opts.email) await sendReceivedEmail(env, settings, fresh, nowMs); }
    else if (opts.email) await emailInvoice(env, settings, fresh);
    if (inv.status !== 'New') fresh = await applyInvoice(env, settings, fresh, inv);
    return { ok: true, created, order: fresh, invoiceId: inv.id, checkoutUrl: held ? undefined : safeCheckoutUrl(env.BTCPAY_URL, fresh.checkout_link ?? link) };
  } catch (error) {
    return fail(error);
  }
}

/** Staff "Create BTCPay invoice". Throws so the admin can show the BTCPay error. */
export async function issueStaffInvoice(
  env: Env,
  settings: Settings,
  o: OrderView,
  shippingCents: number,
  opts: { email: boolean; author: string; fetchImpl?: typeof fetch },
): Promise<OrderView> {
  const replace = o.status === 'awaiting_payment' && !!o.btcpay_invoice_id && (o.flag === 'invoice_expired' || o.stock_release_at != null);
  const result = await ensureInvoice(env, settings, o, {
    shippingCents, email: opts.email, author: opts.author, fetchImpl: opts.fetchImpl, replace,
  });
  if (!result.ok) throw new Error(result.error || 'Invoice was not created');
  return result.order;
}

/**
 * Right after a successful reservation. Returns the BTCPay checkout URL, or
 * undefined when the flag is off, BTCPay is not configured, or the create failed
 * (the order stays reserved and the buyer sees the manual-invoice page).
 */
export async function issueCheckoutInvoice(input: {
  db: D1Database;
  env: CheckoutEnv;
  orderId: string;
  shippingCents: number;
  fetchImpl?: typeof fetch;
  /** Test override. Omit to follow store.config.ts (default on). */
  enabled?: boolean;
}): Promise<string | undefined> {
  const enabled = input.enabled ?? autoInvoiceEnabled();
  if (!enabled || !btcpayReady(input.env)) return undefined;
  try {
    const order = await getOrder(input.db, input.orderId);
    if (!order || (order.status !== 'reserved' && !order.btcpay_invoice_id)) return undefined;
    const settings = await loadSettings(input.db);
    const result = await ensureInvoice(input.env as Env, settings, order, {
      shippingCents: input.shippingCents,
      email: true,
      author: 'checkout',
      fetchImpl: input.fetchImpl,
      replace: false,
    });
    return result.ok ? result.checkoutUrl : undefined;
  } catch (error) {
    console.warn('checkout invoice failed', input.orderId, error instanceof Error ? error.name : 'Error');
    return undefined;
  }
}

/** Due automatic retries. Each order is independent; one failure does not stop the rest. */
export async function retryAutoInvoices(
  env: Env,
  settings: Settings,
  opts?: { nowMs?: number; fetchImpl?: typeof fetch; limit?: number },
): Promise<{ attempted: number; invoiced: number }> {
  if (!autoInvoiceEnabled() || !btcpayReady(env)) return { attempted: 0, invoiced: 0 };
  const nowMs = opts?.nowMs ?? Date.now();
  const requested = opts?.limit ?? 10;
  const limit = Number.isInteger(requested) ? Math.max(1, Math.min(25, requested)) : 10;
  const { results } = await env.DB.prepare(
    `${ORDER_SELECT} WHERE o.status = 'reserved'
       AND (m.btcpay_invoice_id IS NULL OR m.btcpay_invoice_id = '')
       AND m.invoice_next_at IS NOT NULL AND m.invoice_next_at <= ?1
       AND COALESCE(m.invoice_attempts, 0) < ?2
     ORDER BY m.invoice_next_at
     LIMIT ${limit}`,
  ).bind(nowMs, AUTO_INVOICE_MAX_ATTEMPTS).all<OrderView>();
  let attempted = 0;
  let invoiced = 0;
  for (const o of await openOrders(results ?? [])) {
    attempted++;
    try {
      const result = await ensureInvoice(env, settings, o, {
        email: o.channel !== 'pos', author: 'invoice retry', fetchImpl: opts?.fetchImpl, nowMs, replace: false,
      });
      if (result.ok) invoiced++;
    } catch (error) {
      console.error('invoice retry', o.id, error instanceof Error ? error.name : 'Error');
    }
  }
  // Replacements whose previous invoice could not be voided. The new invoice
  // is not created until the void succeeds, so the buyer cannot pay both.
  const pending = await env.DB.prepare(
    `${ORDER_SELECT} WHERE o.status = 'awaiting_payment'
       AND m.invoice_invalidate_id IS NOT NULL
       AND m.invoice_next_at IS NOT NULL AND m.invoice_next_at <= ?1
       AND COALESCE(m.invoice_attempts, 0) < ?2
     ORDER BY m.invoice_next_at
     LIMIT ${limit}`,
  ).bind(nowMs, AUTO_INVOICE_MAX_ATTEMPTS).all<OrderView>();
  for (const o of await openOrders(pending.results ?? [])) {
    attempted++;
    try {
      const result = await ensureInvoice(env, settings, o, {
        email: o.channel !== 'pos', author: 'invoice retry', fetchImpl: opts?.fetchImpl, nowMs, replace: true,
      });
      if (result.ok) invoiced++;
    } catch (error) {
      console.error('invoice void retry', o.id, error instanceof Error ? error.name : 'Error');
    }
  }
  return { attempted, invoiced };
}

/** One due retry when staff open the order. No-op when nothing is due. */
export async function retryAutoInvoice(env: Env, settings: Settings, order: OrderView, fetchImpl?: typeof fetch): Promise<OrderView> {
  if (!autoInvoiceEnabled() || !btcpayReady(env)) return order;
  const due = order.invoice_next_at != null && order.invoice_next_at <= Date.now() && (order.invoice_attempts ?? 0) < AUTO_INVOICE_MAX_ATTEMPTS;
  if (due && order.status === 'awaiting_payment' && order.invoice_invalidate_id) {
    await ensureInvoice(env, settings, order, { email: order.channel !== 'pos', author: 'invoice retry', fetchImpl, replace: true });
    return (await getOrder(env.DB, order.id)) ?? order;
  }
  if (order.status !== 'reserved' || order.btcpay_invoice_id) return order;
  const attempts = order.invoice_attempts ?? 0;
  if (order.invoice_next_at == null || order.invoice_next_at > Date.now() || attempts >= AUTO_INVOICE_MAX_ATTEMPTS) return order;
  await ensureInvoice(env, settings, order, { email: order.channel !== 'pos', author: 'invoice retry', fetchImpl, replace: false });
  return (await getOrder(env.DB, order.id)) ?? order;
}

/** Orders whose expiry grace has elapsed. Idempotent: stock moves back once. */
export async function releaseInvoicesPastGrace(env: Env, nowMs = Date.now()): Promise<number> {
  if (!expiryReleasePolicy().release) return 0;
  const { results } = await env.DB.prepare(
    `${ORDER_SELECT} WHERE o.status = 'awaiting_payment'
       AND m.stock_release_at IS NOT NULL AND m.stock_release_at <= ?1
       AND COALESCE(m.flag, '') != 'processing'
     LIMIT 25`,
  ).bind(nowMs).all<OrderView>();
  let n = 0;
  for (const o of results ?? []) {
    try {
      if (await closeOrder(env, o, 'expired', false, 'invoice grace')) n++;
    } catch (error) {
      console.error('stock release', o.id, error instanceof Error ? error.name : 'Error');
    }
  }
  return n;
}
