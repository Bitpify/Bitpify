// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import type { Env, OrderLine, OrderView, Settings } from '../types';
import { invoiceRateHoldSentence, paymentPolicy } from './site';
import { devMailAllowed } from './devmode';
import { chosenAmountText, money, trackingUrl, CARRIERS } from './util';
import { formatRate } from '../core/vat';
import { MAIL } from '../core/liveMail';
import { parseCustom, templateBody, templateSubject, type TemplateKey } from '../core/emailTemplates';
import { PAYMENT_INFO_URL } from '../core/store';
import { explorerUrl, txidList } from './txid';
import type { PickupView } from './pickup';
import { withLang } from '../i18n/index.ts';

/** Emails stay in English for now (translated emails are a later step), so a mail built during a /fr/ request keeps English numbers and dates. */
const english = <A extends unknown[], R>(f: (...a: A) => R) => (...a: A): R => withLang('en', () => f(...a));

export const esc = (s: string) =>
  String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

export interface Mail {
  to: string;
  subject: string;
  html: string;
  text: string;
  headers?: Record<string, string>;
}

/** True when emails can actually leave (Resend key set), or this request is local dev. */
export const mailConfigured = (env: Env) => !!env.RESEND_API_KEY || devMailAllowed(env);

/**
 * Sends through Resend. Without RESEND_API_KEY it fails closed: emails carry
 * bearer links (verify, reset, order status), so they are never written to logs
 * unless this request is local dev (DEV=1 and a localhost host), and callers
 * get ok:false instead of a silent "sent".
 */
export async function sendMail(env: Env, m: Mail): Promise<{ ok: boolean; error?: string }> {
  if (!env.RESEND_API_KEY) {
    if (devMailAllowed(env)) {
      console.log(`[mail:dev] to=${m.to} subject=${JSON.stringify(m.subject)}\n${m.text}`);
      return { ok: true };
    }
    console.warn('mail not sent: RESEND_API_KEY is not set');
    return { ok: false, error: 'email is not configured (add the Resend key in Settings)' };
  }
  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: MAIL.from || env.MAIL_FROM, to: [m.to], subject: m.subject, html: m.html, text: m.text, headers: m.headers }),
    });
    if (!r.ok) return { ok: false, error: `resend ${r.status}: ${(await r.text()).slice(0, 200)}` };
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
  }
}

function shell(s: Settings, title: string, bodyHtml: string, footerHtml = '', preheader = '') {
  return `<!doctype html><html><body style="margin:0;background:#f4f4f5;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#18181b">${preheader ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">${esc(preheader)}${'&#847;&zwnj;&nbsp;'.repeat(40)}</div>` : ''}
<table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5;padding:24px 0"><tr><td align="center">
<table width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#ffffff;border-radius:12px;overflow:hidden">
<tr><td style="background:#0b0b0c;padding:18px 24px;color:#f7931a;font-weight:800;letter-spacing:.08em;font-size:16px">${esc(s.store_name)}</td></tr>
<tr><td style="padding:24px">${title ? `<h1 style="font-size:20px;margin:0 0 12px">${esc(title)}</h1>` : ''}${bodyHtml}</td></tr>
<tr><td style="padding:16px 24px;border-top:1px solid #eee;color:#71717a;font-size:12px">${footerHtml || `Questions? Reply to this email or write to ${esc(s.contact_email)}.`}</td></tr>
</table></td></tr></table></body></html>`;
}

/** Subject and opening text of an order email, from the owner's wording or the built-in one. */
const tpl = (s: Settings, key: TemplateKey, vars: Record<string, string>) => ({
  subject: templateSubject(s.email_templates, key, vars),
  ...templateBody(s.email_templates, key, vars, esc),
});
const vOrder = (s: Settings, o: OrderView) => ({ order: o.id, store: s.store_name });

const btn = (href: string, label: string) =>
  `<p style="margin:20px 0"><a href="${esc(href)}" style="background:#f7931a;color:#0b0b0c;text-decoration:none;font-weight:700;padding:12px 18px;border-radius:8px;display:inline-block">${esc(label)}</a></p>`;

function itemsTable(o: OrderView, lines: OrderLine[]) {
  const rows = lines
    .map((l) => `<tr><td style="padding:6px 0">${esc(l.name)} × ${l.quantity}${l.chosen_amount != null ? `<br><span style="color:#71717a">Your price: ${esc(chosenAmountText(l) ?? '')} each</span>` : ''}</td><td align="right">${money(l.line_cents)}</td></tr>`)
    .join('');
  const disc = o.discount_cents
    ? `<tr><td style="padding-top:10px;color:#71717a">Discount${o.discount_title ? ` (${esc(o.discount_title)})` : ''}</td><td align="right" style="padding-top:10px">−${money(o.discount_cents)}</td></tr>`
    : '';
  const tip = o.tip_cents
    ? `<tr><td style="padding-top:10px;color:#71717a">Tip</td><td align="right" style="padding-top:10px">${money(o.tip_cents)}</td></tr>`
    : '';
  const ship = o.shipping_cents != null
    ? `<tr><td style="padding-top:10px;color:#71717a">Shipping</td><td align="right" style="padding-top:10px">${money(o.shipping_cents)}</td></tr>`
    : '';
  const vat = o.vat_rate_bps
    ? o.vat_mode === 'exclusive'
      ? `<tr><td style="padding-top:10px;color:#71717a">VAT (${esc(formatRate(o.vat_rate_bps))}), added at checkout</td><td align="right" style="padding-top:10px">${money(o.vat_cents ?? 0)}</td></tr>`
      : `<tr><td style="padding-top:10px;color:#71717a">Includes ${esc(formatRate(o.vat_rate_bps))} VAT</td><td align="right" style="padding-top:10px">${money(o.vat_cents ?? 0)}</td></tr>`
    : '';
  return `<table width="100%" style="font-size:14px;border-collapse:collapse">${rows}${disc}${tip}${ship}${vat}
<tr><td style="font-weight:700;padding-top:6px">Total</td><td align="right" style="font-weight:700;padding-top:6px">${money(o.total_cents + (o.shipping_cents ?? 0))}</td></tr></table>${o.preorder_note ? `<p style="margin:12px 0 0;font-size:14px"><b>Pre-order:</b> ${esc(o.preorder_note)}. We ship when it is ready.</p>` : ''}`;
}

export const verifyEmail = english(function verifyEmail(s: Settings, link: string): Omit<Mail, 'to'> {
  return {
    subject: `Confirm your ${s.store_name} account`,
    html: shell(s, 'Confirm your email', `<p>Tap the button and enter the password you chose to confirm your email address. The link is valid for 48 hours.</p>${btn(link, 'Confirm email')}<p style="color:#71717a;font-size:13px">If you didn't create an account, ignore this email.</p>`),
    text: `Confirm your email: ${link}\n\nIf you didn't create an account, ignore this email.`,
  };
});

/** Sent instead of a second account when someone signs up with a registered email. */
export const accountExistsEmail = english(function accountExistsEmail(s: Settings, signIn: string, reset: string): Omit<Mail, 'to'> {
  return {
    subject: `Your ${s.store_name} account`,
    html: shell(s, 'You already have an account', `<p>Someone, probably you, tried to create a new account with this email. You already have one.</p>${btn(signIn, 'Sign in')}<p style="color:#71717a;font-size:13px">Forgot your password? <a href="${esc(reset)}" style="color:#c2410c">Reset it here</a>. If this wasn't you, ignore this email: nothing changed.</p>`),
    text: `You already have an account at ${s.store_name} with this email.
Sign in: ${signIn}
Forgot your password? ${reset}

If this wasn't you, ignore this email: nothing changed.`,
  };
});

/** Sent to the NEW address: the change only happens once its owner opens the link and the signed-in shopper confirms. */
export const emailChangeEmail = english(function emailChangeEmail(s: Settings, link: string): Omit<Mail, 'to'> {
  return {
    subject: `Confirm your new ${s.store_name} email`,
    html: shell(s, 'Confirm your new email', `<p>Someone, probably you, asked to use this address for a ${esc(s.store_name)} account. Open the link while signed in to finish the change. It is valid for 24 hours.</p>${btn(link, 'Confirm new email')}<p style="color:#71717a;font-size:13px">If it wasn't you, ignore this email: nothing changes.</p>`),
    text: `Confirm your new email: ${link}\n\nOpen it while signed in to your account. If it wasn't you, ignore this email: nothing changes.`,
  };
});

/** Sent to the shopper's own address after a change to how they sign in. No links, no secrets: it only says something happened. */
export const securityNoticeEmail = english(function securityNoticeEmail(s: Settings, what: string): Omit<Mail, 'to'> {
  return {
    subject: `Security change on your ${s.store_name} account`,
    html: shell(s, 'Your sign-in settings changed', `<p>${esc(what)}</p><p style="color:#888;font-size:13px">If this was you, nothing more to do. If it wasn't, reset your password right away from the sign-in page and contact the shop.</p>`),
    text: `${what}\n\nIf this was you, nothing more to do. If it wasn't, reset your password right away from the sign-in page and contact the shop.`,
  };
});

export const resetEmail = english(function resetEmail(s: Settings, link: string): Omit<Mail, 'to'> {
  return {
    subject: `Reset your ${s.store_name} password`,
    html: shell(s, 'Reset your password', `<p>Someone asked to reset the password for this account. The link is valid for 1 hour.</p>${btn(link, 'Choose a new password')}<p style="color:#71717a;font-size:13px">If it wasn't you, ignore this email — your password stays the same.</p>`),
    text: `Reset your password: ${link}\n\nIf it wasn't you, ignore this email.`,
  };
});

export const loginCodeEmail = english(function loginCodeEmail(s: Settings, code: string): Omit<Mail, 'to'> {
  const spaced = `${code.slice(0, 3)} ${code.slice(3)}`;
  return {
    subject: `Your ${s.store_name} sign-in code: ${spaced}`,
    html: shell(s, 'Your sign-in code', `<p>Enter this code to sign in. It works once, for 10 minutes.</p><p style="font-size:28px;font-weight:700;letter-spacing:4px;font-family:ui-monospace,Menlo,monospace">${spaced}</p><p style="color:#71717a;font-size:13px">If you did not ask for it, ignore this email: nobody can sign in without the code. Never share it, the shop will never ask you for it.</p>`),
    text: `Your sign-in code: ${spaced}\n\nIt works once, for 10 minutes. If you did not ask for it, ignore this email. Never share it.`,
  };
});

export const staffResetEmail = english(function staffResetEmail(s: Settings, link: string): Omit<Mail, 'to'> {
  return {
    subject: `Choose a new password for the ${s.store_name} admin`,
    html: shell(s, 'Choose a new password', `<p>The owner of the shop sent you this link to choose a new admin password. It is valid for 24 hours.</p>${btn(link, 'Choose a new password')}<p style="color:#71717a;font-size:13px">If you did not expect it, ignore this email.</p>`),
    text: `The owner sent you a link to choose a new admin password (valid 24 hours): ${link}\n\nIf you did not expect it, ignore this email.`,
  };
});

export const invoiceEmail = english(function invoiceEmail(s: Settings, o: OrderView, lines: OrderLine[], checkout: string, statusLink: string): Omit<Mail, 'to'> {
  const p = paymentPolicy;
  const hold = invoiceRateHoldSentence();
  const t = tpl(s, 'invoice', { ...vOrder(s, o), rate_hold: hold });
  return {
    subject: t.subject,
    html: shell(s, `Invoice for order ${o.id}`,
      `${itemsTable(o, lines)}
<div style="margin-top:16px">${t.html}</div>${btn(checkout, 'Pay with Bitcoin')}
<p style="color:#71717a;font-size:13px">We ship after ${p.confirmationsBeforeShipment} on-chain confirmations. ${PAYMENT_INFO_URL ? `Read <a href="${esc(PAYMENT_INFO_URL)}" style="color:#c2410c">how paying with Bitcoin works</a>. ` : ''}Order status: <a href="${esc(statusLink)}" style="color:#c2410c">${esc(o.id)}</a></p>`),
    text: `${t.custom ? `${t.text}\n\n` : ''}Order ${o.id}: ${money(o.total_cents + (o.shipping_cents ?? 0))} incl. shipping.\nPay (on-chain Bitcoin): ${checkout}\n${t.custom ? '' : `${hold}\n`}We ship after ${p.confirmationsBeforeShipment} confirmations.\nStatus: ${statusLink}`,
  };
});

/** Sent when checkout could not open an invoice right away: the items are held and the invoice follows by email. */
export const orderReceivedEmail = english(function orderReceivedEmail(s: Settings, o: OrderView, lines: OrderLine[], link: string): Omit<Mail, 'to'> {
  const t = tpl(s, 'received', vOrder(s, o));
  return {
    subject: t.subject,
    html: shell(s, 'We received your order', `${t.html}${itemsTable(o, lines)}${btn(link, 'View order status')}`),
    text: `${t.custom ? `${t.text}\n\n` : ''}We received order ${o.id} and reserved your items. We'll email the Bitcoin invoice shortly.\nStatus: ${link}`,
  };
});

/** Sent when staff decline an order request. `reason` is the note typed at the time; it is escaped and shown under the template text. */
export const orderDeclinedEmail = english(function orderDeclinedEmail(s: Settings, o: OrderView, lines: OrderLine[], reason: string): Omit<Mail, 'to'> {
  const t = tpl(s, 'declined', vOrder(s, o));
  const note = reason.trim();
  return {
    subject: t.subject,
    html: shell(s, 'About your order', `${t.html}${note ? `<p><b>Note from the shop:</b> ${esc(note)}</p>` : ''}${itemsTable(o, lines)}${s.contact_email ? `<p style="color:#71717a;font-size:13px">Questions? Reply to this email or write to ${esc(s.contact_email)}.</p>` : ''}`),
    text: `${t.custom ? `${t.text}\n\n` : ''}We can't accept order ${o.id}. Nothing was charged, and the items are back on sale.${note ? `\n\nNote from the shop: ${note}` : ''}`,
  };
});

type CartLine = { name: string; variant: string | null; quantity: number; lineCents: number };
/** The saved cart and its link, as both recovery emails show them. */
function cartBlock(lines: CartLine[], link: string): { html: string; text: string } {
  const rows = lines.map((l) => `<tr><td style="padding:6px 0">${esc(l.name)}${l.variant ? ` — ${esc(l.variant)}` : ''} × ${l.quantity}</td><td align="right">${money(l.lineCents)}</td></tr>`).join('');
  return {
    html: `<table width="100%" cellpadding="0" cellspacing="0" style="font-size:14px;margin:12px 0">${rows}</table>${btn(link, 'Return to your cart')}<p style="color:#71717a;font-size:13px">Prices and availability are checked again at checkout. The link works for 30 days.</p>`,
    text: `${lines.map((l) => `${l.name}${l.variant ? ` — ${l.variant}` : ''} × ${l.quantity}`).join('\n')}\n\nReturn to your cart: ${link}`,
  };
}

/** Orders → Abandoned checkouts: the saved items and a link that restores the cart. */
export const recoveryEmail = english(function recoveryEmail(s: Settings, name: string, lines: CartLine[], link: string): Omit<Mail, 'to'> {
  const t = tpl(s, 'recovery', { store: s.store_name, name: name.split(' ')[0] || 'there' });
  const cart = cartBlock(lines, link);
  return {
    subject: t.subject,
    html: shell(s, 'Your cart is waiting', `${t.html}${cart.html}`),
    text: `${t.text}\n\n${cart.text}`,
  };
});

/**
 * The automatic abandoned-checkout email (Bitpify Email → Automations): the owner's designed content, then the cart and
 * its link. A subscriber gets the unsubscribe footer; anyone else is told why they got this one reminder.
 */
export const cartReminderEmail = english(function cartReminderEmail(s: Settings, m: { subject: string; preheader: string; html: string; text: string }, lines: CartLine[], link: string, unsubLink: string | null): Omit<Mail, 'to'> {
  const cart = cartBlock(lines, link);
  const body = { ...m, html: `${m.html}${cart.html}`, text: `${m.text}\n\n${cart.text}` };
  if (unsubLink) return marketingEmail(s, body, unsubLink);
  return {
    subject: m.subject,
    html: shell(s, '', body.html, `You get this once because you left items in your cart at ${esc(s.store_name)}.`, m.preheader),
    text: body.text,
  };
});

/** One nudge for an invoice that is still open. `hoursLeft` is rounded down, never below 1. */
export const invoiceReminderEmail = english(function invoiceReminderEmail(s: Settings, o: OrderView, lines: OrderLine[], checkout: string, statusLink: string, hoursLeft: number): Omit<Mail, 'to'> {
  const left = `${Math.max(1, Math.floor(hoursLeft))} hour${Math.max(1, Math.floor(hoursLeft)) === 1 ? '' : 's'}`;
  const t = tpl(s, 'reminder', { ...vOrder(s, o), time_left: left });
  return {
    subject: t.subject,
    html: shell(s, 'Your invoice is still open',
      `${t.html}${itemsTable(o, lines)}${btn(checkout, 'Pay with Bitcoin')}<p style="color:#71717a;font-size:13px">Already paid? Bitcoin payments can take a while to confirm; you'll get an email once it is confirmed. Order status: <a href="${esc(statusLink)}" style="color:#c2410c">${esc(statusLink)}</a></p>`),
    text: `${t.custom ? `${t.text}\n\n` : ''}Order ${o.id} is still waiting for payment. The invoice closes in about ${left}.\nPay (on-chain Bitcoin): ${checkout}\nStatus: ${statusLink}`,
  };
});

export const refundEmail = english(function refundEmail(s: Settings, o: OrderView, amount: string, claimLink: string): Omit<Mail, 'to'> {
  const t = tpl(s, 'refund', { ...vOrder(s, o), amount });
  return {
    subject: t.subject,
    html: shell(s, 'Your refund is ready to claim',
      `${t.html}${btn(claimLink, 'Claim your refund')}<p style="color:#71717a;font-size:13px">Only you should have this link. The amount is converted to Bitcoin at the rate when it is sent.</p>`),
    text: `${t.custom ? `${t.text}\n\n` : ''}We refunded ${amount} of order ${o.id}. Claim it by entering your Bitcoin address here: ${claimLink}\nWe send it after a quick check. Keep this link private.`,
  };
});

/**
 * A paid pickup order's collection details (lib/pickup.ts pickupFor, revealed only once paid): where, how, and the
 * code to give at pickup. Nothing here is ever put in an email sent before the payment.
 */
export const pickupParts = english(function pickupParts(p: PickupView): { html: string; text: string } {
  const where = p.address ?? `Write to us and we'll tell you where to collect it.`;
  const html = `<div style="background:#f4f4f5;border-radius:8px;padding:12px 14px;margin:12px 0;font-size:14px">
<div style="font-weight:700;margin-bottom:6px">Pickup${p.area ? ` · ${esc(p.area)}` : ''}</div>
<div>${esc(where)}</div>${p.instructions ? `<div style="margin-top:6px;white-space:pre-wrap">${esc(p.instructions)}</div>` : ''}
${p.code ? `<div style="margin-top:10px">Your pickup code: <b style="font-family:ui-monospace,Menlo,Consolas,monospace;font-size:18px;letter-spacing:.12em">${esc(p.code)}</b></div>` : ''}</div>`;
  const text = [`Pickup${p.area ? `: ${p.area}` : ''}`, where, p.instructions ?? '', p.code ? `Your pickup code: ${p.code}` : ''].filter(Boolean).join('\n');
  return { html, text };
});

export const orderPaidEmail = english(function orderPaidEmail(s: Settings, o: OrderView, lines: OrderLine[], link: string, digital?: DigitalBlock | null, digitalOnly = false, pickup?: PickupView | null): Omit<Mail, 'to'> {
  const t = tpl(s, 'paid', vOrder(s, o));
  const d = digital?.items.length ? digitalParts(digital) : null;
  const pk = pickup?.revealed ? pickupParts(pickup) : null;
  const next = digitalOnly ? 'Your downloads are ready.' : pk ? 'Collect it with your pickup code once we tell you it is ready.' : d ? 'Your downloads are ready. We\'ll email tracking when the rest ships.' : 'We\'ll email tracking when it ships.';
  // Only with an explorer link set by the owner (Settings → Payments); without one the email says nothing about the transaction.
  const tx = txidList(o.payment_txids).map((id) => ({ id, url: explorerUrl(s.txid_explorer, id) })).filter((x) => x.url);
  const txHtml = tx.length ? `<p style="color:#71717a;font-size:13px">${tx.length > 1 ? 'Transactions' : 'Transaction'}: ${tx.map((x) => `<a href="${esc(x.url)}">${x.id.slice(0, 12)}…${x.id.slice(-8)}</a>`).join(', ')}</p>` : '';
  const txText = tx.length ? `\n${tx.length > 1 ? 'Transactions' : 'Transaction'}: ${tx.map((x) => x.url).join(' ')}` : '';
  return {
    subject: t.subject,
    html: shell(s, 'Thank you — your payment is confirmed', `${t.html}${pk ? pk.html : ''}${d ? d.html : ''}${itemsTable(o, lines)}${txHtml}${btn(link, 'View order status')}`),
    text: `${t.custom ? `${t.text}\n\n` : ''}Order ${o.id} is paid. ${next}${pk ? `\n\n${pk.text}` : ''}${d ? `\n\n${d.text}` : ''}${txText}\nStatus: ${link}`,
  };
});

/** The digital part of an order (lib/digital.ts digitalBlock): files with their links, terms and keys. */
export type DigitalBlock = {
  items: {
    slug: string;
    name: string;
    /** url is null while the access is not open (unpaid, revoked, expired or used up). */
    files: { name: string; size: number; url: string | null }[];
    /** key is null when this view shows only the hint. */
    keys: { hint: string; key: string | null }[];
    access: { state: 'ok' | 'revoked' | 'expired' | 'used_up'; expiresAt: number | null; downloads: number; maxDownloads: number } | null;
  }[];
  /** Keys still owed to the order (the pool ran out). */
  pendingKeys: number;
};

const accessTermsText = (a: NonNullable<DigitalBlock['items'][number]['access']>) => {
  const until = a.expiresAt ? `until ${new Date(a.expiresAt).toISOString().slice(0, 10)}` : '';
  const count = a.maxDownloads ? `for ${a.maxDownloads} download${a.maxDownloads === 1 ? '' : 's'} in total` : '';
  return until || count ? `The links work ${[until, count].filter(Boolean).join(', ')}.` : '';
};

function digitalParts(d: DigitalBlock): { html: string; text: string } {
  const html = d.items.map((it) => {
    const files = it.files.filter((f) => f.url).map((f) => `<li style="margin:4px 0"><a href="${esc(f.url!)}" style="color:#c2410c">${esc(f.name)}</a></li>`).join('');
    const keys = it.keys.filter((k) => k.key).map((k) => `<div style="font-family:ui-monospace,Menlo,Consolas,monospace;font-size:14px;background:#f4f4f5;border-radius:6px;padding:8px 10px;margin:6px 0;word-break:break-all">${esc(k.key!)}</div>`).join('');
    const terms = it.access && files ? `<p style="color:#71717a;font-size:13px;margin:6px 0 0">${esc(accessTermsText(it.access))}</p>` : '';
    return `<div style="border:1px solid #eee;border-radius:8px;padding:12px 14px;margin:0 0 12px"><b>${esc(it.name)}</b>${files ? `<ul style="margin:8px 0 0;padding-left:18px">${files}</ul>` : ''}${terms}${keys ? `<p style="margin:10px 0 0;font-size:13px;color:#71717a">License key${it.keys.length === 1 ? '' : 's'}</p>${keys}` : ''}</div>`;
  }).join('');
  const pending = d.pendingKeys ? `<p style="font-size:14px">${d.pendingKeys} license key${d.pendingKeys === 1 ? ' is' : 's are'} on the way: we'll email ${d.pendingKeys === 1 ? 'it' : 'them'} shortly.</p>` : '';
  const text = d.items.map((it) => [
    it.name,
    ...it.files.filter((f) => f.url).map((f) => `  ${f.name}: ${f.url}`),
    ...(it.access && it.files.some((f) => f.url) && accessTermsText(it.access) ? [`  ${accessTermsText(it.access)}`] : []),
    ...it.keys.filter((k) => k.key).map((k) => `  License key: ${k.key}`),
  ].join('\n')).join('\n\n') + (d.pendingKeys ? `\n\n${d.pendingKeys} license key(s) will follow by email.` : '');
  return { html: `<h2 style="font-size:16px;margin:16px 0 10px">Your downloads</h2>${html}${pending}`, text };
}

/** A review request, some days after delivery (lib/reviews.ts sendReviewRequests). */
export const reviewRequestEmail = english(function reviewRequestEmail(s: Settings, o: OrderView, items: { name: string; url: string }[], link: string): Omit<Mail, 'to'> {
  const list = items.map((it) => `<li style="margin:6px 0"><a href="${esc(it.url)}" style="color:#c2410c">${esc(it.name)}</a></li>`).join('');
  return {
    subject: `How is your order from ${s.store_name}?`,
    html: shell(s, 'How did we do?', `<p>Your order ${esc(o.id)} arrived a few days ago. If you have a minute, a short review helps other shoppers, and helps us.</p><ul style="padding-left:18px">${list}</ul><p style="color:#71717a;font-size:13px">Reviews show your first name and initial, and a verified-buyer badge. We read every review before it appears. You can ignore this email: we won't ask again for this order.</p>${btn(link, 'View order')}`),
    text: `Your order ${o.id} arrived a few days ago. If you have a minute, a short review helps other shoppers, and helps us.\n\n${items.map((it) => `${it.name}: ${it.url}`).join('\n')}\n\nReviews show your first name and initial. We read every review before it appears. We won't ask again for this order.\nOrder: ${link}`,
  };
});

/** Staff "Email downloads again": the links and keys of a paid order. */
export const downloadsEmail = english(function downloadsEmail(s: Settings, o: OrderView, d: DigitalBlock, link: string): Omit<Mail, 'to'> {
  const parts = digitalParts(d);
  return {
    subject: `Your downloads for order ${o.id}`,
    html: shell(s, '', `${parts.html}${btn(link, 'View order')}`),
    text: `Downloads for order ${o.id}:\n\n${parts.text}\n\nOrder: ${link}`,
  };
});

/** A paid pickup order is ready to collect (staff: Orders → Ready for pickup). Sent only for a paid order. */
export const pickupReadyEmail = english(function pickupReadyEmail(s: Settings, o: OrderView, p: PickupView, link: string): Omit<Mail, 'to'> {
  const parts = pickupParts(p);
  return {
    subject: `Order ${o.id} is ready for pickup`,
    html: shell(s, 'Your order is ready for pickup', `<p>Order ${esc(o.id)} is waiting for you. Bring your pickup code.</p>${parts.html}${btn(link, 'View order')}`),
    text: `Order ${o.id} is ready for pickup. Bring your pickup code.\n\n${parts.text}\n\nOrder: ${link}`,
  };
});

/** Keys that arrive after the payment email (the pool was empty then). */
export const licenseKeysEmail = english(function licenseKeysEmail(s: Settings, o: OrderView, d: DigitalBlock, link: string): Omit<Mail, 'to'> {
  const parts = digitalParts({ items: d.items.filter((it) => it.keys.some((k) => k.key)).map((it) => ({ ...it, files: [] })), pendingKeys: d.pendingKeys });
  return {
    subject: `Your license key for order ${o.id}`,
    html: shell(s, 'Your license key is here', `${parts.html.replace('Your downloads', 'License keys')}${btn(link, 'View order')}`),
    text: `License keys for order ${o.id}:\n\n${parts.text}\n\nOrder: ${link}`,
  };
});

export const orderShippedEmail = english(function orderShippedEmail(s: Settings, o: OrderView, link: string, kind?: 'part'): Omit<Mail, 'to'> {
  const tUrl = trackingUrl(o.tracking_carrier ?? '', o.tracking_number ?? '');
  const carrier = CARRIERS[o.tracking_carrier ?? ''] || 'Carrier';
  const t = tpl(s, 'shipped', { ...vOrder(s, o), carrier, tracking: o.tracking_number ?? '' });
  return {
    subject: kind === 'part' && !parseCustom(s.email_templates).shipped?.subject ? `Part of order ${o.id} has shipped` : t.subject,
    html: shell(s, kind === 'part' ? 'Part of your order is on its way' : 'Your order is on its way',
      `${t.html}${tUrl ? `<p><a href="${esc(tUrl)}" style="color:#c2410c">Track with ${esc(carrier)}</a></p>` : ''}${btn(link, 'View order status')}`),
    text: `${t.custom ? `${t.text}\n\n` : ''}${kind === 'part' ? `Part of order ${o.id} shipped` : `Order ${o.id} shipped`} with ${carrier}. Tracking: ${o.tracking_number}${tUrl ? `\n${tUrl}` : ''}\nStatus: ${link}`,
  };
});

export const newsletterConfirmEmail = english(function newsletterConfirmEmail(s: Settings, link: string): Omit<Mail, 'to'> {
  return {
    subject: `Confirm your ${s.store_name} newsletter subscription`,
    html: shell(s, 'One tap to subscribe', `<p>Confirm you want drops, restocks and shop news by email. You can unsubscribe anytime.</p>${btn(link, 'Yes, subscribe me')}`),
    text: `Confirm your subscription: ${link}`,
  };
});

/** Very small markdown subset: paragraphs, **bold**, [text](https://url). Input is escaped first. */
export function renderLite(md: string): string {
  return esc(md)
    .split(/\n{2,}/)
    .map((p) =>
      `<p style="line-height:1.6;margin:0 0 14px">${p
        .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
        .replace(/\[([^\]]+)\]\((https:\/\/[^\s)]+)\)/g, '<a href="$2" style="color:#c2410c">$1</a>')
        .replace(/\n/g, '<br>')}</p>`,
    )
    .join('');
}

export const campaignEmail = english(function campaignEmail(s: Settings, subject: string, body: string, unsubLink: string): Omit<Mail, 'to'> {
  return {
    subject,
    html: shell(s, subject, renderLite(body), `You get this because you subscribed to ${esc(s.store_name)}. <a href="${esc(unsubLink)}" style="color:#71717a">Unsubscribe</a>`),
    text: `${body}\n\n—\nUnsubscribe: ${unsubLink}`,
    headers: { 'List-Unsubscribe': `<${unsubLink}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
  };
});


/**
 * Subscription notices (lib/subscriptions.ts). The renewal invoice itself is
 * the regular invoice email; these cover the rest. `manage` is the shopper's
 * subscriptions page (sign-in required), so no link here grants access alone.
 */
export const subscriptionEmail = english(function subscriptionEmail(
  s: Settings,
  kind: 'renewal_ready' | 'reminder' | 'paused' | 'cancelled',
  v: { item: string; schedule: string; manage: string; orderId?: string; reason?: string },
): Omit<Mail, 'to'> {
  const item = esc(v.item);
  const copy = {
    renewal_ready: {
      subject: `Your ${s.store_name} subscription renewal is ready`,
      title: 'Your renewal is ready to pay',
      body: `<p>Your next delivery of <b>${item}</b> (${esc(v.schedule.toLowerCase())}) is reserved as order ${esc(v.orderId ?? '')}. Open your subscriptions to pay for it with Bitcoin.</p>`,
      text: `Your next delivery of ${v.item} is reserved as order ${v.orderId ?? ''}. Pay for it from your subscriptions page.`,
      cta: 'Pay renewal',
    },
    reminder: {
      subject: `Reminder: your ${s.store_name} renewal is waiting`,
      title: 'Your renewal is still unpaid',
      body: `<p>Order ${esc(v.orderId ?? '')} for <b>${item}</b> is still waiting for payment. If it stays unpaid, the subscription pauses and the items go back on sale.</p>`,
      text: `Order ${v.orderId ?? ''} for ${v.item} is still waiting for payment. If it stays unpaid, the subscription pauses.`,
      cta: 'Pay renewal',
    },
    paused: {
      subject: `Your ${s.store_name} subscription is paused`,
      title: 'Your subscription is paused',
      body: `<p>Your subscription to <b>${item}</b> is paused${v.reason ? `: ${esc(v.reason)}` : ''}. No new orders are made until you resume it.</p>`,
      text: `Your subscription to ${v.item} is paused${v.reason ? `: ${v.reason}` : ''}. No new orders are made until you resume it.`,
      cta: 'Manage subscription',
    },
    cancelled: {
      subject: `Your ${s.store_name} subscription is cancelled`,
      title: 'Your subscription is cancelled',
      body: `<p>Your subscription to <b>${item}</b> is cancelled. No new orders will be made. Orders already placed are not affected.</p>`,
      text: `Your subscription to ${v.item} is cancelled. No new orders will be made. Orders already placed are not affected.`,
      cta: 'View subscriptions',
    },
  }[kind];
  return {
    subject: copy.subject,
    html: shell(s, copy.title, `${copy.body}${btn(v.manage, copy.cta)}<p style="color:#71717a;font-size:13px">You can pause, skip a delivery or cancel at any time from your account.</p>`),
    text: `${copy.text}\n\n${copy.cta}: ${v.manage}`,
  };
});

/**
 * A Bitpify Email message (lib/email.ts): the rendered blocks inside the shop's
 * frame, the preview line, and the unsubscribe link in the footer and headers.
 */
export const marketingEmail = english(function marketingEmail(s: Settings, m: { subject: string; preheader: string; html: string; text: string }, unsubLink: string): Omit<Mail, 'to'> {
  return {
    subject: m.subject,
    html: shell(s, '', m.html, `You get this because you subscribed to ${esc(s.store_name)}. <a href="${esc(unsubLink)}" style="color:#71717a">Unsubscribe</a>`, m.preheader),
    text: `${m.text}\n\n—\nUnsubscribe: ${unsubLink}`,
    headers: { 'List-Unsubscribe': `<${unsubLink}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
  };
});
