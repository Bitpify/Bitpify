// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Orders on payment terms (core/terms.ts, migrations/0087): accepting them, the due date, what is taken off, reminders.
 * The payment itself is lib/balances.ts, like the rest of a pre-order.
 *
 * - An order on terms is accepted at checkout when the shop invoices by itself, and by staff when it approves orders by
 *   hand. Staff can also accept an order they made for a company. Until then it is an ordinary order request.
 * - Accepted, it has status 'paid' with balance_open: it ships, and it is not a sale until the money is there.
 * - The buyer, and the company's address for invoices, get an email when it is accepted, three days before the date, when
 *   it has passed, and a week and a month later. The owner is told when it is overdue. Nothing is cancelled by itself.
 */
import { balanceCents, MIN_PART_CENTS, onTerms } from '../core/deposits';
import { invoiceTax, taxStatements } from '../core/orderTax';
import { notifyOwner } from '../core/notify';
import { checkOrderAmounts, hasChosenAmounts } from '../core/pwyw';
import { CMS_URL } from '../core/store';
import { DAY_MS, dueDate, TERMS_DAYS } from '../core/terms';
import { taxMode } from '../core/vat';
import type { Env, OrderLine, OrderView, Settings } from '../types';
import { balanceProcessing, mailBuyer, settle, stopBalance } from './balances';
import { termsEmail } from './mail';
import { addEvent, getLines, getOrder, itemDesc, orderLink } from './orders';
import { fmtDate, money, now } from './util';
import { emitWebhook } from './webhooks';

type Done = { ok: true; emailed?: boolean } | { ok: false; error: string };
const dayCount = (n: number) => Number.isInteger(n) && n >= TERMS_DAYS.min && n <= TERMS_DAYS.max;
const DAYS_ERROR = `Give the buyer from ${TERMS_DAYS.min} to ${TERMS_DAYS.max} days.`;
/** How long an invoice being made holds the order (lib/autoInvoice.ts). */
export const CLAIM_MS = 60_000;

/** Why this order can't be paid later, or null. Staff text. */
export async function termsBlocked(db: D1Database, o: OrderView, lines: readonly OrderLine[]): Promise<string | null> {
  if (o.status !== 'reserved' || o.btcpay_invoice_id) return 'Only an order request without an invoice can be put on payment terms.';
  if (!o.company_id) return 'Payment terms are for companies. This order is not for one.';
  if (!lines.length || lines.some((l) => l.digital || l.giftCard)) return 'Downloads and gift cards are delivered on payment, so this order is paid first.';
  if (o.tender_cents) return 'Part of this order is paid from a balance, so the rest is paid now.';
  if (o.deposit_cents != null) return 'This pre-order is paid with a deposit first.';
  if (await db.prepare('SELECT 1 FROM subscription_orders WHERE order_id = ?1').bind(o.id).first()) return 'A subscription is paid first, each time.';
  return null;
}

/** The order is accepted: it can ship now, and is paid by the due date. Once, whoever asks twice. */
export async function acceptOnTerms(env: Env, s: Settings, o: OrderView, opts: { days: number; author?: string; shippingCents?: number; po?: string | null; at?: number; quiet?: boolean }): Promise<Done> {
  const db = env.DB, at = opts.at ?? now(), author = opts.author ?? '';
  if (!dayCount(opts.days)) return { ok: false, error: DAYS_ERROR };
  const lines = await getLines(db, o.id);
  const no = await termsBlocked(db, o, lines);
  if (no) return { ok: false, error: no };
  const problem = hasChosenAmounts(o, lines) ? checkOrderAmounts(o, lines) : null;
  if (problem) return { ok: false, error: `This order's amounts do not add up (${problem}).` };
  const shippingCents = opts.shippingCents ?? o.shipping_quote_cents ?? 0;
  // The same rates an invoice would have (lib/autoInvoice.ts).
  const { terms, tax } = await invoiceTax(db, taxMode(s), o, lines, shippingCents);
  const due = dueDate(at, opts.days);
  await db.prepare("INSERT OR IGNORE INTO cms_order_meta (order_id, source, updated_at) VALUES (?1, 'web', ?2)").bind(o.id, at).run();
  // All of it or nothing: an order that ships has its due date and the VAT it was sold with.
  const accept = db.batch([
    db.prepare(
      `UPDATE orders SET status = 'paid', balance_open = 1, terms_days = ?2, po_number = COALESCE(?3, po_number), updated_at = ?4 WHERE id = ?1 AND status = 'reserved' AND company_id IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM cms_order_meta m WHERE m.order_id = ?1 AND (COALESCE(m.btcpay_invoice_id, '') <> '' OR (m.invoice_claim IS NOT NULL AND m.invoice_claim_at > ?5)))`,
    ).bind(o.id, opts.days, opts.po ?? null, new Date(at).toISOString(), at - CLAIM_MS),
    db.prepare('INSERT INTO order_edit_guard (sentinel) SELECT 1 WHERE changes() <> 1'),
    db.prepare("INSERT INTO order_balances (order_id, pcts, requested_at, due_at) VALUES (?1, '{}', ?2, ?3)").bind(o.id, at, due),
    db.prepare("UPDATE cms_order_meta SET shipping_cents = ?2, flag = '', flag_note = '', invoice_next_at = NULL, stock_release_at = NULL, updated_at = ?3 WHERE order_id = ?1").bind(o.id, shippingCents, at),
    ...taxStatements(db, o.id, terms, tax, true),
  ]);
  try { await accept; } catch (e) {
    if (!String(e instanceof Error ? e.message : e).includes('order_not_editable')) throw e;
    return { ok: false, error: 'This order has moved on, or an invoice is being made for it. Reload the page.' };
  }
  const fresh = (await getOrder(db, o.id))!;
  await addEvent(db, o.id, 'payment', `${author ? `Accepted by ${author}` : 'Accepted'} on payment terms: ${money(balanceCents(fresh))} due ${fmtDate(due, false)} (${opts.days} days)`, author);
  const emailed = await mailBuyer(env, fresh, 'Order accepted', termsEmail(s, fresh, lines, await orderLink(env, o.id), 'accepted'));
  if (!opts.quiet) await notifyOwner(env, { title: `🟠 ${o.id} accepted on payment terms`, body: `${money(balanceCents(fresh))} due ${fmtDate(due, false)}\n${itemDesc(lines)}` });
  await emitWebhook(env, 'order.on_terms', o.id);
  return { ok: true, emailed };
}

/** A new date, counted from today. The reminders start again; a date within three days gets only the later ones. */
export async function moveDueDate(env: Env, s: Settings, o: OrderView, opts: { days: number; author: string; email: boolean; at?: number }): Promise<Done> {
  if (!onTerms(o)) return { ok: false, error: 'This order has nothing left to pay.' };
  if (!dayCount(opts.days)) return { ok: false, error: DAYS_ERROR };
  const at = opts.at ?? now(), due = dueDate(at, opts.days);
  const r = await env.DB.prepare('UPDATE order_balances SET due_at = ?2, reminded = ?3 WHERE order_id = ?1 AND paid_at IS NULL').bind(o.id, due, opts.days <= 3 ? 1 : 0).run();
  if (!r.meta.changes) return { ok: false, error: 'This order has nothing left to pay.' };
  await addEvent(env.DB, o.id, 'payment', `${opts.author} moved the due date to ${fmtDate(due, false)}`, opts.author);
  return { ok: true, emailed: opts.email && await write(env, s, o.id, 'New due date', 'moved') };
}

const write = async (env: Env, s: Settings, id: string, what: string, kind: Parameters<typeof termsEmail>[4]) => {
  const o = (await getOrder(env.DB, id))!;
  return mailBuyer(env, o, what, termsEmail(s, o, await getLines(env.DB, id), await orderLink(env, id), kind));
};

/** Staff send the reminder by hand. */
export async function remindNow(env: Env, s: Settings, o: OrderView, at = now()): Promise<Done> {
  if (!onTerms(o)) return { ok: false, error: 'This order has nothing left to pay.' };
  const late = !!o.balance_due_at && o.balance_due_at < at;
  return { ok: true, emailed: await write(env, s, o.id, late ? 'Overdue notice' : 'Reminder to pay', late ? 'late' : 'reminder') };
}

/**
 * Takes something off what is owed: goods that came back, or a price agreed afterwards. An open invoice is voided first,
 * since its amount would be wrong. Down to nothing: the order is settled. In the reports it is a refund on the day the
 * order is paid (lib/balances.ts settle).
 */
export async function takeOff(env: Env, s: Settings, o: OrderView, opts: { cents: number | null; note: string; author: string; email: boolean; fetchImpl?: typeof fetch }): Promise<Done> {
  if (!onTerms(o)) return { ok: false, error: 'This order has nothing left to pay.' };
  const owed = balanceCents(o), cents = opts.cents ?? 0;
  if (!Number.isSafeInteger(cents) || cents < 1 || cents > owed) return { ok: false, error: `Enter an amount from ${money(1)} to ${money(owed)}.` };
  if (owed - cents > 0 && owed - cents < MIN_PART_CENTS) return { ok: false, error: `Leave at least ${money(MIN_PART_CENTS)} to pay, or nothing: less can’t be sent on chain.` };
  const stopped = await stopBalance(env, s, o, opts.fetchImpl);
  if (!stopped.ok) return stopped;
  const r = await env.DB.prepare(
    `UPDATE orders SET owed_less_cents = owed_less_cents + ?2, updated_at = ?3 WHERE id = ?1 AND status IN ('paid', 'shipped') AND balance_open = 1 AND terms_days IS NOT NULL AND owed_less_cents = ?4
       -- The buyer may have opened a new invoice since the last one was voided: it is for the old amount.
       AND NOT EXISTS (SELECT 1 FROM order_balance_invoices i WHERE i.order_id = ?1 AND i.status IN ('New', 'Processing'))`,
  ).bind(o.id, cents, new Date().toISOString(), o.owed_less_cents ?? 0).run();
  if (!r.meta.changes) return { ok: false, error: 'The order changed meanwhile, or the buyer has just opened a new invoice. Reload the page and try again.' };
  const note = opts.note ? ` · ${opts.note}` : '';
  await addEvent(env.DB, o.id, 'payment', `${opts.author} took ${money(cents)} off what is owed (${money(owed - cents)} left)${note}`, opts.author);
  if (owed === cents) {
    if (!(await settle(env, o.id, 0, null, now()))) return { ok: false, error: 'The order changed meanwhile. Reload the page and look again.' };
    await addEvent(env.DB, o.id, 'payment', 'Nothing is left to pay: the order is settled', opts.author);
    await emitWebhook(env, 'order.paid', o.id);
    return { ok: true, emailed: opts.email && await write(env, s, o.id, 'Settled', 'settled') };
  }
  return { ok: true, emailed: opts.email && await write(env, s, o.id, 'New amount', 'less') };
}

/** How long before (-) or after the due date each notice goes out. The first is skipped for an order accepted within a day. */
const NOTICES = [-3 * DAY_MS, 0, 7 * DAY_MS, 30 * DAY_MS];

/** Every minute: the notices that are due. `reminded` counts them, so each goes out once. */
export async function runTerms(env: Env, s: Settings, t = now()): Promise<{ reminded: number; late: number }> {
  const db = env.DB, out = { reminded: 0, late: 0 };
  const { results } = await db.prepare(
    `SELECT b.order_id, b.due_at, b.reminded FROM order_balances b JOIN orders o ON o.id = b.order_id
      WHERE b.requested_at IS NOT NULL AND b.paid_at IS NULL AND o.terms_days IS NOT NULL AND o.balance_open = 1 AND o.status IN ('paid', 'shipped')
        AND ((b.reminded = 0 AND b.due_at <= ?1 AND b.requested_at <= ?2) OR ${NOTICES.slice(1).map((_, i) => `(b.reminded <= ${i + 1} AND b.due_at < ?${i + 3})`).join(' OR ')}) ORDER BY b.due_at LIMIT 20`,
  ).bind(t - NOTICES[0], t - DAY_MS, ...NOTICES.slice(1).map((n) => t - n)).all<{ order_id: string; due_at: number; reminded: number }>();
  for (const r of results ?? []) {
    // Being paid right now: nothing to say yet, and nothing is used up. If it fails, the next run says it.
    if (await balanceProcessing(db, r.order_id)) continue;
    // Only the latest that is due: a shop that was down for a month doesn't send them all.
    const step = r.due_at < t ? NOTICES.filter((n) => r.due_at + n < t).length : 1;
    const claim = await db.prepare('UPDATE order_balances SET reminded = ?2 WHERE order_id = ?1 AND reminded = ?3 AND due_at = ?4').bind(r.order_id, step, r.reminded, r.due_at).run();
    if (claim.meta.changes !== 1) continue;
    if (step === 1) { if (await write(env, s, r.order_id, 'Reminder to pay', 'reminder')) out.reminded++; continue; }
    out.late++;
    const o = (await getOrder(db, r.order_id))!;
    if (step === 2) await addEvent(db, o.id, 'payment', `${money(balanceCents(o))} was due ${fmtDate(r.due_at, false)} and is not paid`);
    await write(env, s, o.id, 'Overdue notice', 'late');
    await notifyOwner(env, { title: `${o.id} is overdue`, body: `${money(balanceCents(o))} was due ${fmtDate(r.due_at, false)}.\n${CMS_URL}/admin/orders/${o.id}` });
  }
  return out;
}
