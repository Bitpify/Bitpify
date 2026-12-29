// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { timeText } from '../core/localDelivery';
import type { Env, OrderLine, OrderView, Settings } from '../types';
import { balanceCents, fullValue } from '../core/deposits';
import { addonLines, lineTotal } from './addons';
import { paymentPolicy } from './site';
import { devMailAllowed } from './devmode';
import { dutyOnDelivery } from '../core/duties';
import { inMoney, moneyOfLines, moneyOfOrder } from '../core/market.ts';
import { billedAs, chosenAmountText, money, fmtDate } from './util';
import { carrierOf, trackingLink } from './carrierChoice';
import { formatRate } from '../core/vat';
import { parseBands } from '../core/orderTax';
import { reverseNote, vatRows } from './taxView';
import { MAIL } from '../core/liveMail';
import { parseCustom, templateBody, templateSubject, type TemplateKey } from '../core/emailTemplates';
import { PAYMENT_INFO_URL } from '../core/store';
import { DARK, darkEmail, emailLogoUrl, emailStyle } from '../core/emailLook';
import { explorerUrl, txidList } from './txid';
import type { PickupView } from './pickup';
import { dateLocale, shopLanguages, t, withLang } from '../i18n/index.ts';
import { formatShipDate } from '../core/backorders';
import { isLang, type Lang } from '../i18n/languages.ts';
import { orderDiscounts } from '../core/discounts';

/*
 * Languages (docs/i18n.md):
 * - Order emails speak the order's language (orders.lang, the checkout page's language), or the shop's default
 *   language for orders from before languages, or when that language has since been turned off.
 * - Account emails (verify, reset, sign-in code, security notices, newsletter) are built during the shopper's
 *   request, so they speak the page's language. In the admin that is English.
 * - Cart reminders, subscriptions and campaigns carry no language of their own: the shop's default.
 * - Staff emails stay in English, like the admin.
 * - An email the owner reworded (Settings → Email templates) keeps the owner's wording in every language.
 */
const english = <A extends unknown[], R>(f: (...a: A) => R) => (...a: A): R => withLang('en', () => f(...a));

/** The language an order's emails are written in. */
export function orderLang(s: Settings, o: { lang?: string | null }): Lang {
  const { def, others } = shopLanguages(s);
  return isLang(o.lang) && (o.lang === def || others.includes(o.lang)) ? o.lang : def;
}
const inOrderLang = <A extends [Settings, { lang?: string | null; buyer_currency?: string | null; buyer_rate?: number | null; buyer_shown?: string | null }, ...unknown[]], R>(f: (...a: A) => R) =>
  (...a: A): R => {
    const lang = orderLang(a[0], a[1]);
    // And in the currency the order was placed in (core/market.ts).
    const o = a[1] ?? {}, lines = a.find(isLines);
    return withLang(lang, () => inMoney(lines ? moneyOfLines(o, lines) : moneyOfOrder(o), () => f(...(lang === shopLanguages(a[0]).def ? a : a.map((x) => (isLines(x) ? inLanguage(x, lang) : x))) as A)));
  };
const isLines = (x: unknown): x is OrderLine[] => Array.isArray(x) && !!x.length && typeof x[0]?.slug === 'string' && 'line_cents' in x[0];
/** The lines with their names in the email's language, where they have them (lib/orders.ts getLines). */
const inLanguage = (lines: OrderLine[], lang: Lang): OrderLine[] => lines.map((l) => (l.inLang?.lang === lang ? { ...l, name: l.inLang.name, ...(l.inLang.addons ? { addons: l.inLang.addons } : {}) } : l));
const inShopLang = <A extends [Settings, ...unknown[]], R>(f: (...a: A) => R) =>
  (...a: A): R => withLang(shopLanguages(a[0]).def, () => f(...a));

export const esc = (s: string) =>
  String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

/** t() for HTML: the translated text is escaped, then `{name}` takes ready-made HTML (escape plain values first). */
const th = (text: string, html: Record<string, string> = {}) =>
  esc(t(text)).replace(/\{(\w+)\}/g, (m, k: string) => (Object.prototype.hasOwnProperty.call(html, k) ? html[k] : m));
const link = (href: string, label: string) => `<a href="${esc(href)}" style="color:#c2410c">${esc(label)}</a>`;

export interface Mail {
  to: string;
  subject: string;
  html: string;
  text: string;
  headers?: Record<string, string>;
  /** Where a reply goes, when not back to the sender. */
  replyTo?: string;
  /** Resend's Idempotency-Key: the same message asked for twice within 24 hours is sent once. */
  idempotencyKey?: string;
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
  // A counter sale without an email, an erased buyer: nothing leaves the shop.
  if (!m.to.includes('@')) return { ok: false, error: 'there is no email address' };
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
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json', ...(m.idempotencyKey ? { 'Idempotency-Key': m.idempotencyKey } : {}) },
      body: JSON.stringify({ from: MAIL.from || env.MAIL_FROM, to: [m.to], subject: m.subject, html: m.html, text: m.text, headers: m.headers, reply_to: m.replyTo }),
    });
    if (!r.ok) return { ok: false, error: `resend ${r.status}: ${(await r.text()).slice(0, 200)}` };
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
  }
}

const questions = (s: Settings) => th('Questions? Reply to this email or write to {email}.', { email: esc(s.contact_email) });

function shell(s: Settings, title: string, bodyHtml: string, footerHtml = '', preheader = '') {
  const dark = emailStyle(s.email_style) === 'dark';
  const logo = emailLogoUrl(s.email_logo);
  const c = dark
    ? { page: DARK.page, card: `background:${DARK.card};border:1px solid ${DARK.border}`, text: DARK.text, rule: DARK.border, foot: DARK.muted, h1: `;color:${DARK.heading}` }
    : { page: '#f4f4f5', card: 'background:#ffffff', text: '#18181b', rule: '#eee', foot: '#71717a', h1: '' };
  const brand = logo
    ? `<img src="${esc(logo)}" alt="${esc(s.store_name)}" width="150" style="display:block;width:150px;max-width:60%;height:auto;border:0;color:#f7931a;font-weight:800">`
    : esc(s.store_name);
  const body = dark ? darkEmail(bodyHtml) : bodyHtml;
  const foot = footerHtml || questions(s);
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="color-scheme" content="${dark ? 'dark' : 'light'}"><meta name="supported-color-schemes" content="${dark ? 'dark' : 'light'}"></head><body style="margin:0;background:${c.page};font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:${c.text}">${preheader ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">${esc(preheader)}${'&#847;&zwnj;&nbsp;'.repeat(40)}</div>` : ''}
<table width="100%" cellpadding="0" cellspacing="0" style="background:${c.page};padding:24px 0"><tr><td align="center">
<table width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;${c.card};border-radius:12px;overflow:hidden">
<tr><td style="background:#0b0b0c;padding:${logo ? '20px 24px' : '18px 24px'};color:#f7931a;font-weight:800;letter-spacing:.08em;font-size:16px">${brand}</td></tr>
<tr><td style="padding:24px;color:${c.text}">${title ? `<h1 style="font-size:20px;margin:0 0 12px${c.h1}">${esc(title)}</h1>` : ''}${body}</td></tr>
<tr><td style="padding:16px 24px;border-top:1px solid ${c.rule};color:${c.foot};font-size:12px">${dark ? darkEmail(foot) : foot}</td></tr>
</table></td></tr></table></body></html>`;
}

/**
 * The built-in wording of the editable emails, in the email's language. Must say exactly what TEMPLATES
 * (core/emailTemplates.ts) says in English: test/email-templates.test.ts checks it.
 */
export function builtInTemplate(key: TemplateKey): { subject: string; body: string } {
  switch (key) {
    case 'received': return { subject: t('We received your order {order}'), body: t('Thank you. Order {order} is reserved for you. We’ll email the Bitcoin invoice shortly; nothing is charged until you pay it.') };
    case 'declined': return { subject: t('About your order {order}'), body: t('We can’t accept order {order}. Nothing was charged, and the items are back on sale.') };
    case 'invoice': return { subject: t('Your {store} invoice — order {order}'), body: t('Pay the exact amount shown on the payment page, in on-chain Bitcoin. {rate_hold}') };
    case 'reminder': return { subject: t('Your invoice for order {order} is still open'), body: t('Order {order} is waiting for payment. The invoice closes in about {time_left}, and after that the items are released to other buyers.') };
    case 'paid': return { subject: t('Payment received — order {order}'), body: t('Order {order} is paid. We’ll email the tracking number as soon as it ships.') };
    case 'shipped': return { subject: t('Order {order} has shipped'), body: t('{carrier} tracking number: {tracking}') };
    case 'refund': return { subject: t('Your refund for order {order}'), body: t('We refunded {amount} of order {order}, paid in Bitcoin. Open the link, enter the Bitcoin address that should receive it, and we’ll send it after a quick check.') };
    case 'recovery': return { subject: t('You left something in your cart'), body: t('Hi {name}, your cart at {store} is saved. Pick up where you left off: the link below brings the items back to checkout.') };
  }
}

/** Subject and opening text of an order email, from the owner's wording or the built-in one. */
const tpl = (s: Settings, key: TemplateKey, vars: Record<string, string>) => {
  const def = builtInTemplate(key);
  return { subject: templateSubject(s.email_templates, key, vars, def.subject), ...templateBody(s.email_templates, key, vars, esc, def.body) };
};
const vOrder = (s: Settings, o: OrderView) => ({ order: o.id, store: s.store_name });

const btn = (href: string, label: string) =>
  `<p style="margin:20px 0"><a href="${esc(href)}" style="background:#f7931a;color:#0b0b0c;text-decoration:none;font-weight:700;padding:12px 18px;border-radius:8px;display:inline-block">${esc(label)}</a></p>`;

const hours = (n: number) => (n === 1 ? t('1 hour') : t('{n} hours', { n }));
const rateHoldSentence = () => {
  const n = paymentPolicy.invoiceExpiryHours;
  return n === 1 ? t('The BTC amount in that invoice is fixed for 1 hour.') : t('The BTC amount in that invoice is fixed for {n} hours.', { n });
};

/** The backordered lines in words, for the plain-text part of an order email. */
function backorderText(status: string, lines: OrderLine[]): string {
  if (status === 'shipped') return '';
  return lines.filter((l) => l.backorder_qty && l.backorder_date)
    .map((l) => `\n${l.name}: ${t('On backorder: {n}, ships by {date}', { n: l.backorder_qty!, date: formatShipDate(l.backorder_date!, dateLocale()) })}`).join('');
}

/** VAT added on top of the prices: part of what the buyer pays, in total_cents only as an amount of its own. */
const vatAdded = (o: OrderView) => (o.vat_mode === 'exclusive' ? o.vat_cents ?? 0 : 0);

/** A business buyer's company and VAT number, and the reverse charge note, under the items of an order email. */
function businessBlock(o: OrderView): string {
  const parts = [o.buyer_company ?? '', o.buyer_vat_id ? t('VAT number: {number}', { number: o.buyer_vat_id }) : '', reverseNote(o)].filter(Boolean);
  return parts.length ? `<p style="margin:12px 0 0;font-size:14px;color:#71717a">${parts.map((x) => esc(x)).join('<br>')}</p>` : '';
}

/** A line's add-ons under its name, in an email. */
const addonHtml = (l: Pick<OrderLine, 'quantity' | 'addons'>) => addonLines(l).map((x) => `<br><span style="color:#71717a">${esc(x)}</span>`).join('');

function itemsTable(o: OrderView, lines: OrderLine[]) {
  const row = (label: string, value: string) => `<tr><td style="padding-top:10px;color:#71717a">${label}</td><td align="right" style="padding-top:10px">${value}</td></tr>`;
  const rows = lines
    .map((l) => `<tr><td style="padding:6px 0">${esc(l.name)} × ${l.quantity}${addonHtml(l)}${l.backorder_qty && l.backorder_date && o.status !== 'shipped' ? `<br><span style="color:#71717a">${th('On backorder: {n}, ships by {date}', { n: String(l.backorder_qty), date: esc(formatShipDate(l.backorder_date, dateLocale())) })}</span>` : ''}${l.chosen_amount != null ? `<br><span style="color:#71717a">${th('Your price: {price} each', { price: esc(chosenAmountText(l) ?? '') })}</span>` : ''}</td><td align="right">${money(lineTotal(l))}</td></tr>`)
    .join('');
  const disc = orderDiscounts(o).map((d) => row(`${esc(t('Discount'))}${d.title ? ` (${esc(d.title)})` : ''}`, d.freeShipping ? esc(t('Free shipping')) : `−${money(d.amountCents)}`)).join('');
  const tip = o.tip_cents ? row(esc(t('Tip')), money(o.tip_cents)) : '';
  const duty = o.duty_cents ? row(esc(t('Import duties and taxes')), money(o.duty_cents)) : '';
  const ship = o.shipping_cents != null && o.channel !== 'pos' ? row(esc(t('Shipping')), money(o.shipping_cents)) : '';
  const bands = parseBands(o.vat_bands) ?? [];
  const vat = o.vat_reverse || bands.length > 1
    ? vatRows(o).map((v) => row(esc(v.label), `${v.minus ? '−' : ''}${money(v.cents)}`)).join('')
    : o.vat_rate_bps
    ? row(th(o.vat_mode === 'exclusive' ? 'VAT ({rate}), added at checkout' : 'Includes {rate} VAT', { rate: esc(formatRate(o.vat_rate_bps)) }), money(o.vat_cents ?? 0))
    : '';
  // Part or all of it paid from a balance: the whole amount, what the balance paid and what is left in Bitcoin.
  // Paid in two: all of it, what is paid first (and how), and what is left for later.
  const split = o.deposit_cents != null && !!o.balance_open;
  const whole = split ? fullValue(o) : o.tender_cents ? bitcoinPart(o) + o.tender_cents : o.total_cents + (o.shipping_cents ?? 0) + vatAdded(o);
  const paidFrom = o.tender_cents ? `${row(esc(t('Balance applied')), `−${money(o.tender_cents)}`)}${row(esc(t('To pay in Bitcoin')), money(bitcoinPart(o)))}` : '';
  const when = timeText(o, dateLocale());
  return `<table width="100%" style="font-size:14px;border-collapse:collapse">${rows}${disc}${tip}${duty}${ship}${vat}
<tr><td style="font-weight:700;padding-top:6px">${esc(t('Total'))}</td><td align="right" style="font-weight:700;padding-top:6px">${money(whole)}</td></tr>${split ? row(esc(t('Deposit')), money(o.deposit_cents!)) : ''}${paidFrom}${split ? row(esc(t('To pay later')), money(balanceCents(o))) : ''}</table>${when ? `<p style="margin:12px 0 0"><b>${esc(t('Delivery time'))}:</b> ${esc(when)}</p>` : ''}${billedAs(o, whole) ? `<p style="margin:8px 0 0;font-size:13px;color:#71717a">${esc(billedAs(o, whole))}</p>` : ''}${dutyOnDelivery(o) ? `<p style="margin:8px 0 0;font-size:13px;color:#71717a">${esc(t('Import duties and taxes are not included. You pay them to the carrier on delivery.'))}</p>` : ''}${businessBlock(o)}${o.preorder_note ? `<p style="margin:12px 0 0;font-size:14px"><b>${esc(t('Pre-order:'))}</b> ${th('{note}. We ship when it is ready.', { note: esc(o.preorder_note) })}</p>` : ''}`;
}

export function verifyEmail(s: Settings, href: string): Omit<Mail, 'to'> {
  const ignore = t('If you didn’t create an account, ignore this email.');
  return {
    subject: t('Confirm your {store} account', { store: s.store_name }),
    html: shell(s, t('Confirm your email'), `<p>${esc(t('Tap the button and enter the password you chose to confirm your email address. The link is valid for 48 hours.'))}</p>${btn(href, t('Confirm email'))}<p style="color:#71717a;font-size:13px">${esc(ignore)}</p>`),
    text: `${t('Confirm your email: {link}', { link: href })}\n\n${ignore}`,
  };
}

/** Sent instead of a second account when someone signs up with a registered email. */
export function accountExistsEmail(s: Settings, signIn: string, reset: string): Omit<Mail, 'to'> {
  return {
    subject: t('Your {store} account', { store: s.store_name }),
    html: shell(s, t('You already have an account'), `<p>${esc(t('Someone, probably you, tried to create a new account with this email. You already have one.'))}</p>${btn(signIn, t('Sign in'))}<p style="color:#71717a;font-size:13px">${th('Forgot your password? {link}. If this wasn’t you, ignore this email: nothing changed.', { link: link(reset, t('Reset it here')) })}</p>`),
    text: `${t('You already have an account at {store} with this email.', { store: s.store_name })}
${t('Sign in: {link}', { link: signIn })}
${t('Forgot your password? {link}', { link: reset })}

${t('If this wasn’t you, ignore this email: nothing changed.')}`,
  };
}

/** Sent to the NEW address: the change only happens once its owner opens the link and the signed-in shopper confirms. */
export function emailChangeEmail(s: Settings, href: string): Omit<Mail, 'to'> {
  const ignore = t('If it wasn’t you, ignore this email: nothing changes.');
  return {
    subject: t('Confirm your new {store} email', { store: s.store_name }),
    html: shell(s, t('Confirm your new email'), `<p>${th('Someone, probably you, asked to use this address for a {store} account. Open the link while signed in to finish the change. It is valid for 24 hours.', { store: esc(s.store_name) })}</p>${btn(href, t('Confirm new email'))}<p style="color:#71717a;font-size:13px">${esc(ignore)}</p>`),
    text: `${t('Confirm your new email: {link}', { link: href })}\n\n${t('Open it while signed in to your account.')} ${ignore}`,
  };
}

/** Sent to the shopper's own address after a change to how they sign in. No links, no secrets: it only says something happened. `what` is already in the page's language. */
export function securityNoticeEmail(s: Settings, what: string): Omit<Mail, 'to'> {
  const next = t('If this was you, nothing more to do. If it wasn’t, reset your password right away from the sign-in page and contact the shop.');
  return {
    subject: t('Security change on your {store} account', { store: s.store_name }),
    html: shell(s, t('Your sign-in settings changed'), `<p>${esc(what)}</p><p style="color:#888;font-size:13px">${esc(next)}</p>`),
    text: `${what}\n\n${next}`,
  };
}

export function resetEmail(s: Settings, href: string): Omit<Mail, 'to'> {
  return {
    subject: t('Reset your {store} password', { store: s.store_name }),
    html: shell(s, t('Reset your password'), `<p>${esc(t('Someone asked to reset the password for this account. The link is valid for 1 hour.'))}</p>${btn(href, t('Choose a new password'))}<p style="color:#71717a;font-size:13px">${esc(t('If it wasn’t you, ignore this email — your password stays the same.'))}</p>`),
    text: `${t('Reset your password: {link}', { link: href })}\n\n${t('If it wasn’t you, ignore this email.')}`,
  };
}

/** Someone was invited to buy for a company (lib/companies.ts). They accept it in their account. */
export const companyInviteEmail = inShopLang(function companyInviteEmail(s: Settings, company: string, href: string): Omit<Mail, 'to'> {
  const what = t('{company} invited you to buy for them at {store}.', { company, store: s.store_name });
  const how = t('Sign in or create an account with this email address, then accept the invitation there. It is open for 30 days.');
  const sees = t('The orders you place while signed in are then made out to {company}, and its managers can see them.', { company });
  const ignore = t('If you don’t know this company, ignore this email.');
  return {
    subject: t('Buy for {company} at {store}', { company, store: s.store_name }),
    html: shell(s, t('You are invited'), `<p>${esc(what)}</p><p>${esc(how)}</p><p>${esc(sees)}</p>${btn(href, t('See the invitation'))}<p style="color:#71717a;font-size:13px">${esc(ignore)}</p>`),
    text: `${what}\n\n${how}\n${sees}\n\n${t('See the invitation: {link}', { link: href })}\n\n${ignore}`,
  };
});

export function loginCodeEmail(s: Settings, code: string): Omit<Mail, 'to'> {
  const spaced = `${code.slice(0, 3)} ${code.slice(3)}`;
  return {
    subject: t('Your {store} sign-in code: {code}', { store: s.store_name, code: spaced }),
    html: shell(s, t('Your sign-in code'), `<p>${esc(t('Enter this code to sign in. It works once, for 10 minutes.'))}</p><p style="font-size:28px;font-weight:700;letter-spacing:4px;font-family:ui-monospace,Menlo,monospace">${spaced}</p><p style="color:#71717a;font-size:13px">${esc(t('If you did not ask for it, ignore this email: nobody can sign in without the code. Never share it, the shop will never ask you for it.'))}</p>`),
    text: `${t('Your sign-in code: {code}', { code: spaced })}\n\n${t('It works once, for 10 minutes. If you did not ask for it, ignore this email. Never share it.')}`,
  };
}

/** Staff email: English, like the admin. */
export const staffResetEmail = english(function staffResetEmail(s: Settings, href: string): Omit<Mail, 'to'> {
  return {
    subject: `Choose a new password for the ${s.store_name} admin`,
    html: shell(s, 'Choose a new password', `<p>The owner of the shop sent you this link to choose a new admin password. It is valid for 24 hours.</p>${btn(href, 'Choose a new password')}<p style="color:#71717a;font-size:13px">If you did not expect it, ignore this email.</p>`),
    text: `The owner sent you a link to choose a new admin password (valid 24 hours): ${href}\n\nIf you did not expect it, ignore this email.`,
  };
});

/** The Bitcoin part of an order a balance paid towards: what was invoiced, or what is left before an invoice exists. */
const bitcoinPart = (o: OrderView) => o.invoice_total_cents ?? Math.max(0, o.deposit_cents != null && o.balance_open ? o.deposit_cents - (o.tender_cents ?? 0) : o.total_cents + (o.shipping_cents ?? 0) + vatAdded(o) - (o.tender_cents ?? 0));
const total = (o: OrderView) => money(o.tender_cents ? bitcoinPart(o) : o.total_cents + (o.shipping_cents ?? 0) + vatAdded(o));

export const invoiceEmail = inOrderLang(function invoiceEmail(s: Settings, o: OrderView, lines: OrderLine[], checkout: string, statusLink: string): Omit<Mail, 'to'> {
  const n = paymentPolicy.confirmationsBeforeShipment;
  const hold = rateHoldSentence();
  const tp = tpl(s, 'invoice', { ...vOrder(s, o), rate_hold: hold });
  return {
    subject: tp.subject,
    html: shell(s, t('Invoice for order {order}', { order: o.id }),
      `${itemsTable(o, lines)}
<div style="margin-top:16px">${tp.html}</div>${btn(checkout, t('Pay with Bitcoin'))}
<p style="color:#71717a;font-size:13px">${th('We ship after {n} on-chain confirmations.', { n: String(n) })} ${PAYMENT_INFO_URL ? `${th('Read {link}.', { link: link(PAYMENT_INFO_URL, t('how paying with Bitcoin works')) })} ` : ''}${th('Order status: {link}', { link: link(statusLink, o.id) })}</p>`),
    text: `${tp.custom ? `${tp.text}\n\n` : ''}${o.balance_open ? t('Order {order}: a deposit of {amount} now, and {rest} later.', { order: o.id, amount: money(o.deposit_cents ?? 0), rest: money(balanceCents(o)) }) : t('Order {order}: {total} incl. shipping.', { order: o.id, total: total(o) })}\n${t('Pay (on-chain Bitcoin): {link}', { link: checkout })}\n${tp.custom ? '' : `${hold}\n`}${t('We ship after {n} confirmations.', { n })}\n${t('Status: {link}', { link: statusLink })}${backorderText(o.status, lines)}`,
  };
});

/** Sent when checkout could not open an invoice right away: the items are held and the invoice follows by email. */
export const orderReceivedEmail = inOrderLang(function orderReceivedEmail(s: Settings, o: OrderView, lines: OrderLine[], href: string): Omit<Mail, 'to'> {
  const tp = tpl(s, 'received', vOrder(s, o));
  return {
    subject: tp.subject,
    html: shell(s, t('We received your order'), `${tp.html}${itemsTable(o, lines)}${btn(href, t('View order status'))}`),
    text: `${tp.custom ? `${tp.text}\n\n` : ''}${t('We received order {order} and reserved your items. We’ll email the Bitcoin invoice shortly.', { order: o.id })}\n${t('Status: {link}', { link: href })}${backorderText(o.status, lines)}`,
  };
});

/** A replacement that costs nothing more (lib/exchanges.ts). A dearer one gets the invoice email instead. */
export const exchangeEmail = inOrderLang(function exchangeEmail(s: Settings, o: OrderView, lines: OrderLine[], original: string, refund: string, href: string): Omit<Mail, 'to'> {
  const intro = t('We’re sending you a replacement for items from order {order}. It is order {id} and there is nothing to pay.', { order: original, id: o.id });
  const back = t('If you haven’t sent the returned items back yet, please do so now.');
  const diff = refund ? t('The replacement costs less. The shop refunds the difference of {amount} to you separately.', { amount: refund }) : '';
  return {
    subject: t('Your exchange for order {order}', { order: original }),
    html: shell(s, t('Your exchange is confirmed'), `<p>${esc(intro)}</p>${diff ? `<p>${esc(diff)}</p>` : ''}<p>${esc(back)}</p>${itemsTable(o, lines)}${btn(href, t('View order status'))}`),
    text: `${intro}\n${diff ? `${diff}\n` : ''}${back}\n${t('Status: {link}', { link: href })}`,
  };
});

type ChangedLine = { name: string; quantity: number };
const changedList = (lines: ChangedLine[]) => ({
  html: `<p><b>${esc(t('Your order after the change:'))}</b></p><ul>${lines.map((l) => `<li>${esc(l.name)} × ${l.quantity}${addonHtml(l)}</li>`).join('')}</ul>`,
  text: `${t('Your order after the change:')}\n${lines.map((l) => `- ${l.name} × ${l.quantity}${addonLines(l).map((x) => `\n  ${x}`).join('')}`).join('\n')}`,
});

/** The shop changed a paid order and the new items cost more: the invoice for the difference (lib/orderEdits.ts). */
export const orderChangeInvoiceEmail = inOrderLang(function orderChangeInvoiceEmail(s: Settings, o: OrderView, lines: ChangedLine[], due: string, total: string, pay: string, href: string): Omit<Mail, 'to'> {
  const intro = t('The shop changed order {order}. Please pay the difference of {amount} in on-chain Bitcoin. Your order ships once it is paid.', { order: o.id, amount: due });
  const not = t('If you did not ask for this change, do not pay, and write to {email}.', { email: s.contact_email });
  const list = changedList(lines);
  const worth = t('New order total: {amount}', { amount: total });
  return {
    subject: t('A change to your order {order}', { order: o.id }),
    html: shell(s, t('Your order was changed'), `<p>${esc(intro)}</p>${list.html}<p>${esc(worth)}</p>${btn(pay, t('Pay the difference'))}<p>${link(href, t('View order status'))}</p><p style="color:#71717a;font-size:13px">${esc(rateHoldSentence())} ${esc(not)}</p>`),
    text: `${intro}\n\n${list.text}\n${worth}\n\n${pay}\n${rateHoldSentence()}\n${not}\n${t('Status: {link}', { link: href })}`,
  };
});

/** A change to a paid order applied: after its difference was paid, or with nothing to pay (`owed`: left to refund). */
export const orderChangedEmail = inOrderLang(function orderChangedEmail(s: Settings, o: OrderView, lines: ChangedLine[], total: string, paid: string, owed: string, href: string): Omit<Mail, 'to'> {
  const said = [
    t('Order {order} was changed.', { order: o.id }),
    paid ? t('We received your payment of {amount} for the change.', { amount: paid }) : '',
    owed ? t('The shop owes you {amount} and will refund it to you separately.', { amount: owed }) : '',
  ].filter(Boolean);
  const list = changedList(lines);
  const worth = t('New order total: {amount}', { amount: total });
  return {
    subject: t('Your order {order} was changed', { order: o.id }),
    html: shell(s, t('Your order was changed'), `${said.map((x) => `<p>${esc(x)}</p>`).join('')}${list.html}<p>${esc(worth)}</p>${btn(href, t('View order status'))}`),
    text: `${said.join('\n')}\n\n${list.text}\n${worth}\n\n${t('Status: {link}', { link: href })}`,
  };
});

/** Sent when staff decline an order request. `reason` is the note typed at the time; it is escaped and shown under the template text. */
export const orderDeclinedEmail = inOrderLang(function orderDeclinedEmail(s: Settings, o: OrderView, lines: OrderLine[], reason: string): Omit<Mail, 'to'> {
  const tp = tpl(s, 'declined', vOrder(s, o));
  const note = reason.trim();
  return {
    subject: tp.subject,
    html: shell(s, t('About your order'), `${tp.html}${note ? `<p><b>${esc(t('Note from the shop:'))}</b> ${esc(note)}</p>` : ''}${itemsTable(o, lines)}${s.contact_email ? `<p style="color:#71717a;font-size:13px">${questions(s)}</p>` : ''}`),
    text: `${tp.custom ? `${tp.text}\n\n` : ''}${t('We can’t accept order {order}. Nothing was charged, and the items are back on sale.', { order: o.id })}${note ? `\n\n${t('Note from the shop:')} ${note}` : ''}`,
  };
});

type CartLine = { name: string; variant: string | null; quantity: number; lineCents: number; extras?: string };
/** The saved cart and its link, as both recovery emails show them. */
function cartBlock(lines: CartLine[], href: string): { html: string; text: string } {
  const rows = lines.map((l) => `<tr><td style="padding:6px 0">${esc(l.name)}${l.variant ? ` — ${esc(l.variant)}` : ''} × ${l.quantity}${l.extras ? `<br><span style="color:#71717a">${esc(l.extras)}</span>` : ''}</td><td align="right">${money(l.lineCents)}</td></tr>`).join('');
  return {
    html: `<table width="100%" cellpadding="0" cellspacing="0" style="font-size:14px;margin:12px 0">${rows}</table>${btn(href, t('Return to your cart'))}<p style="color:#71717a;font-size:13px">${esc(t('Prices and availability are checked again at checkout. The link works for 30 days.'))}</p>`,
    text: `${lines.map((l) => `${l.name}${l.variant ? ` — ${l.variant}` : ''} × ${l.quantity}`).join('\n')}\n\n${t('Return to your cart: {link}', { link: href })}`,
  };
}

/** Orders → Abandoned checkouts: the saved items and a link that restores the cart. */
export const recoveryEmail = inShopLang(function recoveryEmail(s: Settings, name: string, lines: CartLine[], href: string): Omit<Mail, 'to'> {
  const tp = tpl(s, 'recovery', { store: s.store_name, name: name.split(' ')[0] || t('there') });
  const cart = cartBlock(lines, href);
  return {
    subject: tp.subject,
    html: shell(s, t('Your cart is waiting'), `${tp.html}${cart.html}`),
    text: `${tp.text}\n\n${cart.text}`,
  };
});

/**
 * The automatic abandoned-checkout email (Bitpify Email → Automations): the owner's designed content, then the cart and
 * its link. A subscriber gets the unsubscribe footer; anyone else is told why they got this one reminder.
 */
export const cartReminderEmail = inShopLang(function cartReminderEmail(s: Settings, m: { subject: string; preheader: string; html: string; text: string }, lines: CartLine[], href: string, unsubLink: string | null): Omit<Mail, 'to'> {
  const cart = cartBlock(lines, href);
  const body = { ...m, html: `${m.html}${cart.html}`, text: `${m.text}\n\n${cart.text}` };
  if (unsubLink) return marketingEmail(s, body, unsubLink);
  return {
    subject: m.subject,
    html: shell(s, '', body.html, th('You get this once because you left items in your cart at {store}.', { store: esc(s.store_name) }), m.preheader),
    text: body.text,
  };
});

/** One nudge for an invoice that is still open. `hoursLeft` is rounded down, never below 1. */
export const invoiceReminderEmail = inOrderLang(function invoiceReminderEmail(s: Settings, o: OrderView, lines: OrderLine[], checkout: string, statusLink: string, hoursLeft: number): Omit<Mail, 'to'> {
  const left = hours(Math.max(1, Math.floor(hoursLeft)));
  const tp = tpl(s, 'reminder', { ...vOrder(s, o), time_left: left });
  return {
    subject: tp.subject,
    html: shell(s, t('Your invoice is still open'),
      `${tp.html}${itemsTable(o, lines)}${btn(checkout, t('Pay with Bitcoin'))}<p style="color:#71717a;font-size:13px">${th('Already paid? Bitcoin payments can take a while to confirm; you’ll get an email once it is confirmed. Order status: {link}', { link: link(statusLink, statusLink) })}</p>`),
    text: `${tp.custom ? `${tp.text}\n\n` : ''}${t('Order {order} is still waiting for payment. The invoice closes in about {time}.', { order: o.id, time: left })}\n${t('Pay (on-chain Bitcoin): {link}', { link: checkout })}\n${t('Status: {link}', { link: statusLink })}`,
  };
});

export const refundEmail = inOrderLang(function refundEmail(s: Settings, o: OrderView, amount: string, claimLink: string): Omit<Mail, 'to'> {
  const tp = tpl(s, 'refund', { ...vOrder(s, o), amount });
  return {
    subject: tp.subject,
    html: shell(s, t('Your refund is ready to claim'),
      `${tp.html}${btn(claimLink, t('Claim your refund'))}<p style="color:#71717a;font-size:13px">${esc(t('Only you should have this link. The amount is converted to Bitcoin at the rate when it is sent.'))}</p>`),
    text: `${tp.custom ? `${tp.text}\n\n` : ''}${t('We refunded {amount} of order {order}. Claim it by entering your Bitcoin address here: {link}', { amount, order: o.id, link: claimLink })}\n${t('We send it after a quick check. Keep this link private.')}`,
  };
});

/** A refund that went to the buyer's store credit instead of bitcoin (lib/refunds.ts). */
export const creditRefundEmail = inOrderLang(function creditRefundEmail(s: Settings, o: OrderView, amount: string, link: string): Omit<Mail, 'to'> {
  const line = t('We refunded {amount} of order {order} to your store credit. You can use it at checkout when you are signed in.', { amount, order: o.id });
  return {
    subject: t('Store credit added'),
    html: shell(s, t('Store credit added'), `<p>${esc(line)}</p>${btn(link, t('View your store credit'))}`),
    text: `${line}\n${link}`,
  };
});

/** The codes of the gift cards a paid order bought (lib/giftcards.ts). The only time they are ever written out. */
export const giftCardEmail = inOrderLang(function giftCardEmail(s: Settings, o: OrderView, cards: { code: string; amount: string }[], shop: string): Omit<Mail, 'to'> {
  const how = t('Enter the code at checkout to pay with it. What you don’t use stays on the card.');
  const keep = t('Keep this email safe: anyone with the code can spend it.');
  const box = cards.map((c) => `<div style="border:1px solid #eee;border-radius:8px;padding:12px 14px;margin:0 0 12px"><b>${esc(c.amount)}</b><div style="font-family:ui-monospace,Menlo,Consolas,monospace;font-size:18px;margin-top:6px;word-break:break-all">${esc(c.code)}</div></div>`).join('');
  return {
    subject: t('Your {store} gift card', { store: s.store_name }),
    html: shell(s, t('Your gift card'), `${box}<p>${esc(how)}</p>${btn(shop, t('Browse the shop'))}<p style="color:#71717a;font-size:13px">${esc(keep)}</p>`),
    text: `${cards.map((c) => `${c.amount}: ${c.code}`).join('\n')}\n\n${how}\n${keep}\n${shop}\n${t('Order {order} is paid.', { order: o.id })}`,
  };
});

/** A refund that went back onto the gift card that paid (lib/refunds.ts). */
export const cardRefundEmail = inOrderLang(function cardRefundEmail(s: Settings, o: OrderView, amount: string, last4: string): Omit<Mail, 'to'> {
  const line = t('We refunded {amount} of order {order} to your gift card ending {last4}. The same code works again.', { amount, order: o.id, last4 });
  return { subject: t('Gift card refunded'), html: shell(s, t('Gift card refunded'), `<p>${esc(line)}</p>`), text: line };
});

/**
 * A paid pickup order's collection details (lib/pickup.ts pickupFor, revealed only once paid): where, how, and the
 * code to give at pickup. Nothing here is ever put in an email sent before the payment. In the language of the email it is part of.
 */
export function pickupParts(p: PickupView): { html: string; text: string } {
  const where = p.address ?? t('Write to us and we’ll tell you where to collect it.');
  const html = `<div style="background:#f4f4f5;border-radius:8px;padding:12px 14px;margin:12px 0;font-size:14px">
<div style="font-weight:700;margin-bottom:6px">${esc(t('Pickup'))}${p.area ? ` · ${esc(p.area)}` : ''}</div>
<div>${esc(where)}</div>${p.instructions ? `<div style="margin-top:6px;white-space:pre-wrap">${esc(p.instructions)}</div>` : ''}
${p.code ? `<div style="margin-top:10px">${esc(t('Your pickup code:'))} <b style="font-family:ui-monospace,Menlo,Consolas,monospace;font-size:18px;letter-spacing:.12em">${esc(p.code)}</b></div>` : ''}</div>`;
  const text = [`${t('Pickup')}${p.area ? `: ${p.area}` : ''}`, where, p.instructions ?? '', p.code ? `${t('Your pickup code:')} ${p.code}` : ''].filter(Boolean).join('\n');
  return { html, text };
}

export const orderPaidEmail = inOrderLang(function orderPaidEmail(s: Settings, o: OrderView, lines: OrderLine[], href: string, digital?: DigitalBlock | null, digitalOnly = false, pickup?: PickupView | null): Omit<Mail, 'to'> {
  const tp = tpl(s, 'paid', vOrder(s, o));
  const d = digital?.items.length ? digitalParts(digital) : null;
  const pk = pickup?.revealed ? pickupParts(pickup) : null;
  const next = o.terms_days != null && o.status === 'shipped' ? t('Nothing is left to pay.') : lines.length && lines.every((l) => l.giftCard) ? t('Your gift card code comes in a separate email.') : digitalOnly ? t('Your downloads are ready.') : pk ? t('Collect it with your pickup code once we tell you it is ready.') : d ? t('Your downloads are ready. We’ll email tracking when the rest ships.') : t('We’ll email tracking when it ships.');
  // Only with an explorer link set by the owner (Settings → Payments); without one the email says nothing about the transaction.
  const tx = txidList(o.payment_txids).map((id) => ({ id, url: explorerUrl(s.txid_explorer, id) })).filter((x) => x.url);
  const txLabel = tx.length > 1 ? t('Transactions') : t('Transaction');
  const txHtml = tx.length ? `<p style="color:#71717a;font-size:13px">${esc(txLabel)}: ${tx.map((x) => `<a href="${esc(x.url)}">${x.id.slice(0, 12)}…${x.id.slice(-8)}</a>`).join(', ')}</p>` : '';
  const txText = tx.length ? `\n${txLabel}: ${tx.map((x) => x.url).join(' ')}` : '';
  return {
    subject: tp.subject,
    html: shell(s, t('Thank you — your payment is confirmed'), `${tp.html}${pk ? pk.html : ''}${d ? d.html : ''}${itemsTable(o, lines)}${txHtml}${btn(href, t('View order status'))}`),
    text: `${tp.custom ? `${tp.text}\n\n` : ''}${t('Order {order} is paid.', { order: o.id })} ${next}${pk ? `\n\n${pk.text}` : ''}${d ? `\n\n${d.text}` : ''}${txText}\n${t('Status: {link}', { link: href })}${backorderText(o.status, lines)}`,
  };
});

/** The deposit of a pre-order arrived (lib/balances.ts): what is left, and that nothing ships before it is paid. */
export const depositPaidEmail = inOrderLang(function depositPaidEmail(s: Settings, o: OrderView, lines: OrderLine[], href: string): Omit<Mail, 'to'> {
  const said = t('We received your deposit of {amount} for order {order}.', { amount: money(o.deposit_cents ?? 0), order: o.id });
  const next = t('The rest is {amount}. We’ll email you when it is time to pay it, and your order ships once it is paid.', { amount: money(balanceCents(o)) });
  return {
    subject: t('Deposit received — order {order}', { order: o.id }),
    html: shell(s, t('Thank you — your deposit is confirmed'), `<p>${esc(said)}</p><p>${esc(next)}</p>${itemsTable(o, lines)}${btn(href, t('View order status'))}`),
    text: `${said}\n${next}\n\n${t('Status: {link}', { link: href })}`,
  };
});

/** The rest of a pre-order is asked for. `ask` and `reminder` lead to the order page; `approved` to the invoice itself. */
export const balanceDueEmail = inOrderLang(function balanceDueEmail(s: Settings, o: OrderView, lines: OrderLine[], href: string, kind: 'ask' | 'reminder' | 'approved'): Omit<Mail, 'to'> {
  const rest = money(balanceCents(o));
  const said = kind === 'approved' ? t('Your invoice for the rest of order {order} is ready: {amount}.', { order: o.id, amount: rest })
    : kind === 'reminder' ? t('A reminder: the rest of order {order} is still to pay, {amount}.', { order: o.id, amount: rest })
    : t('Your pre-order {order} is ready for its last payment: {amount}.', { order: o.id, amount: rest });
  const until = o.balance_due_at && kind !== 'approved' ? t('Please pay it by {date}.', { date: fmtDate(o.balance_due_at, false) }) : '';
  const how = kind === 'approved' ? rateHoldSentence() : t('Open your order and choose Pay the rest. The Bitcoin amount is worked out then.');
  const after = t('Your order ships once it is paid. Questions, or a new address? Write to {email}.', { email: s.contact_email });
  return {
    subject: kind === 'reminder' ? t('Reminder: the rest of order {order}', { order: o.id }) : t('Time to pay the rest of order {order}', { order: o.id }),
    html: shell(s, t('The rest of your order'), `<p>${esc(said)} ${esc(until)}</p><p>${esc(how)}</p>${btn(href, t('Pay the rest'))}${itemsTable(o, lines)}<p style="color:#71717a;font-size:13px">${esc(after)}</p>`),
    text: `${said}${until ? ` ${until}` : ''}\n${how}\n\n${href}\n\n${after}`,
  };
});

export type TermsMail = 'accepted' | 'reminder' | 'late' | 'less' | 'moved' | 'approved' | 'settled';
/** An order on payment terms (lib/terms.ts), from accepted to overdue. They lead to the order page; `approved` to the invoice itself. */
export const termsEmail = inOrderLang(function termsEmail(s: Settings, o: OrderView, lines: OrderLine[], href: string, kind: TermsMail): Omit<Mail, 'to'> {
  const v = { order: o.id, amount: money(balanceCents(o)), date: fmtDate(o.balance_due_at ?? 0, false) };
  const [subject, title, said] = {
    accepted: [t('Order {order}: payment due {date}', v), t('Your order is accepted'), t('We are preparing order {order}. Please pay {amount} by {date}.', v)],
    reminder: [t('Reminder: order {order} is due {date}', v), t('A payment is due soon'), t('A reminder: {amount} for order {order} is due on {date}.', v)],
    late: [t('Overdue: order {order}', v), t('A payment is overdue'), t('{amount} for order {order} was due on {date} and has not arrived.', v)],
    less: [t('Order {order}: a new amount to pay', v), t('The amount to pay has changed'), t('For order {order}, {amount} is left to pay by {date}.', v)],
    moved: [t('Order {order}: payment due {date}', v), t('A new date to pay'), t('Please pay {amount} for order {order} by {date}.', v)],
    settled: [t('Order {order}: nothing left to pay', v), t('Nothing is left to pay'), t('Order {order} is settled.', v)],
    approved: [t('Invoice for order {order}', v), t('Your invoice is ready'), t('Your invoice for order {order} is ready: {amount}.', v)],
  }[kind];
  const how = kind === 'settled' ? '' : kind === 'approved' ? rateHoldSentence() : t('Open the order and choose Pay now. The Bitcoin amount is worked out then.');
  const po = o.po_number ? t('Your reference: {number}', { number: o.po_number }) : '';
  const less = o.owed_less_cents ? t('{amount} was taken off this order.', { amount: money(o.owed_less_cents) }) : '';
  const ask = t('Already paid, or a question? Write to {email}.', { email: s.contact_email });
  return {
    subject,
    html: shell(s, title, `<p>${esc(said)}${less ? ` ${esc(less)}` : ''}</p>${po ? `<p>${esc(po)}</p>` : ''}${how ? `<p>${esc(how)}</p>` : ''}${btn(href, kind === 'approved' ? t('Pay with Bitcoin') : t('Open the order'))}${itemsTable(o, lines)}<p style="color:#71717a;font-size:13px">${esc(ask)}</p>`),
    text: `${said}${less ? ` ${less}` : ''}${po ? `\n${po}` : ''}${how ? `\n${how}` : ''}\n\n${href}\n\n${ask}`,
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
  const until = a.expiresAt ? t('until {date}', { date: new Date(a.expiresAt).toISOString().slice(0, 10) }) : '';
  const count = a.maxDownloads ? (a.maxDownloads === 1 ? t('for 1 download in total') : t('for {n} downloads in total', { n: a.maxDownloads })) : '';
  return until || count ? t('The links work {terms}.', { terms: [until, count].filter(Boolean).join(', ') }) : '';
};

const pendingKeysText = (n: number) => (n === 1 ? t('1 license key is on the way: we’ll email it shortly.') : t('{n} license keys are on the way: we’ll email them shortly.', { n }));

function digitalParts(d: DigitalBlock, heading = t('Your downloads')): { html: string; text: string } {
  const html = d.items.map((it) => {
    const files = it.files.filter((f) => f.url).map((f) => `<li style="margin:4px 0">${link(f.url!, f.name)}</li>`).join('');
    const keys = it.keys.filter((k) => k.key).map((k) => `<div style="font-family:ui-monospace,Menlo,Consolas,monospace;font-size:14px;background:#f4f4f5;border-radius:6px;padding:8px 10px;margin:6px 0;word-break:break-all">${esc(k.key!)}</div>`).join('');
    const terms = it.access && files ? `<p style="color:#71717a;font-size:13px;margin:6px 0 0">${esc(accessTermsText(it.access))}</p>` : '';
    return `<div style="border:1px solid #eee;border-radius:8px;padding:12px 14px;margin:0 0 12px"><b>${esc(it.name)}</b>${files ? `<ul style="margin:8px 0 0;padding-left:18px">${files}</ul>` : ''}${terms}${keys ? `<p style="margin:10px 0 0;font-size:13px;color:#71717a">${esc(it.keys.length === 1 ? t('License key') : t('License keys'))}</p>${keys}` : ''}</div>`;
  }).join('');
  const pending = d.pendingKeys ? `<p style="font-size:14px">${esc(pendingKeysText(d.pendingKeys))}</p>` : '';
  const text = d.items.map((it) => [
    it.name,
    ...it.files.filter((f) => f.url).map((f) => `  ${f.name}: ${f.url}`),
    ...(it.access && it.files.some((f) => f.url) && accessTermsText(it.access) ? [`  ${accessTermsText(it.access)}`] : []),
    ...it.keys.filter((k) => k.key).map((k) => `  ${t('License key: {key}', { key: k.key! })}`),
  ].join('\n')).join('\n\n') + (d.pendingKeys ? `\n\n${pendingKeysText(d.pendingKeys)}` : '');
  return { html: `<h2 style="font-size:16px;margin:16px 0 10px">${esc(heading)}</h2>${html}${pending}`, text };
}

/** A review request, some days after delivery (lib/reviews.ts sendReviewRequests). */
export const reviewRequestEmail = inOrderLang(function reviewRequestEmail(s: Settings, o: OrderView, items: { name: string; url: string }[], href: string): Omit<Mail, 'to'> {
  const list = items.map((it) => `<li style="margin:6px 0">${link(it.url, it.name)}</li>`).join('');
  const intro = t('Your order {order} arrived a few days ago. If you have a minute, a short review helps other shoppers, and helps us.', { order: o.id });
  return {
    subject: t('How is your order from {store}?', { store: s.store_name }),
    html: shell(s, t('How did we do?'), `<p>${esc(intro)}</p><ul style="padding-left:18px">${list}</ul><p style="color:#71717a;font-size:13px">${esc(t('Reviews show your first name and initial, and a verified-buyer badge. We read every review before it appears. You can ignore this email: we won’t ask again for this order.'))}</p>${btn(href, t('View order'))}`),
    text: `${intro}\n\n${items.map((it) => `${it.name}: ${it.url}`).join('\n')}\n\n${t('Reviews show your first name and initial. We read every review before it appears. We won’t ask again for this order.')}\n${t('Order: {link}', { link: href })}`,
  };
});

/** Staff "Email downloads again": the links and keys of a paid order. */
export const downloadsEmail = inOrderLang(function downloadsEmail(s: Settings, o: OrderView, d: DigitalBlock, href: string): Omit<Mail, 'to'> {
  const parts = digitalParts(d);
  return {
    subject: t('Your downloads for order {order}', { order: o.id }),
    html: shell(s, '', `${parts.html}${btn(href, t('View order'))}`),
    text: `${t('Downloads for order {order}:', { order: o.id })}\n\n${parts.text}\n\n${t('Order: {link}', { link: href })}`,
  };
});

/** The receipt of a counter sale (lib/posPaid.ts), when the customer gave an email. */
export const posReceiptEmail = inOrderLang(function posReceiptEmail(s: Settings, o: OrderView, lines: OrderLine[], href: string): Omit<Mail, 'to'> {
  const intro = t('Order {order} is paid. You bought it in person, so nothing ships.', { order: o.id });
  return {
    subject: t('Your receipt from {store}', { store: s.store_name }),
    html: shell(s, t('Thank you'), `<p>${esc(intro)}</p>${itemsTable(o, lines)}${btn(href, t('View order'))}`),
    text: `${intro}\n${lines.map((l) => `${l.name} × ${l.quantity}: ${money(lineTotal(l))}${addonLines(l).map((x) => `\n  ${x}`).join('')}`).join('\n')}\n${t('Total')}: ${money(o.invoice_total_cents ?? o.total_cents)}\n${t('Order: {link}', { link: href })}`,
  };
});

/** A paid pickup order is ready to collect (staff: Orders → Ready for pickup). Sent only for a paid order. */
export const pickupReadyEmail = inOrderLang(function pickupReadyEmail(s: Settings, o: OrderView, p: PickupView, href: string): Omit<Mail, 'to'> {
  const parts = pickupParts(p);
  return {
    subject: t('Order {order} is ready for pickup', { order: o.id }),
    html: shell(s, t('Your order is ready for pickup'), `<p>${esc(t('Order {order} is waiting for you. Bring your pickup code.', { order: o.id }))}</p>${parts.html}${btn(href, t('View order'))}`),
    text: `${t('Order {order} is ready for pickup. Bring your pickup code.', { order: o.id })}\n\n${parts.text}\n\n${t('Order: {link}', { link: href })}`,
  };
});

/** Keys that arrive after the payment email (the pool was empty then). */
export const licenseKeysEmail = inOrderLang(function licenseKeysEmail(s: Settings, o: OrderView, d: DigitalBlock, href: string): Omit<Mail, 'to'> {
  const parts = digitalParts({ items: d.items.filter((it) => it.keys.some((k) => k.key)).map((it) => ({ ...it, files: [] })), pendingKeys: d.pendingKeys }, t('License keys'));
  return {
    subject: t('Your license key for order {order}', { order: o.id }),
    html: shell(s, t('Your license key is here'), `${parts.html}${btn(href, t('View order'))}`),
    text: `${t('License keys for order {order}:', { order: o.id })}\n\n${parts.text}\n\n${t('Order: {link}', { link: href })}`,
  };
});

export const orderShippedEmail = inOrderLang(function orderShippedEmail(s: Settings, o: OrderView, href: string, kind?: 'part'): Omit<Mail, 'to'> {
  const tUrl = trackingLink(s, o.tracking_carrier, o.tracking_number);
  const carrier = carrierOf(s, o.tracking_carrier)?.name ?? t('Carrier');
  const tp = tpl(s, 'shipped', { ...vOrder(s, o), carrier, tracking: o.tracking_number ?? '' });
  const part = kind === 'part';
  return {
    subject: part && !parseCustom(s.email_templates).shipped?.subject ? t('Part of order {order} has shipped', { order: o.id }) : tp.subject,
    html: shell(s, part ? t('Part of your order is on its way') : t('Your order is on its way'),
      `${tp.html}${tUrl ? `<p>${link(tUrl, t('Track with {carrier}', { carrier }))}</p>` : ''}${btn(href, t('View order status'))}`),
    text: `${tp.custom ? `${tp.text}\n\n` : ''}${part ? t('Part of order {order} shipped with {carrier}.', { order: o.id, carrier }) : t('Order {order} shipped with {carrier}.', { order: o.id, carrier })} ${t('Tracking: {number}', { number: o.tracking_number ?? '' })}${tUrl ? `\n${tUrl}` : ''}\n${t('Status: {link}', { link: href })}`,
  };
});

/** The shop brings the order itself and is on its way (staff: Orders → Out for delivery). */
export const outForDeliveryEmail = inOrderLang(function outForDeliveryEmail(s: Settings, o: OrderView, href: string): Omit<Mail, 'to'> {
  const when = timeText(o, dateLocale()), text = when ? t('Order {order} is on its way to you. Delivery time: {time}.', { order: o.id, time: when }) : t('Order {order} is on its way to you.', { order: o.id });
  return {
    subject: t('Order {order} is out for delivery', { order: o.id }),
    html: shell(s, t('Your order is on its way'), `<p>${esc(text)}</p>${btn(href, t('View order'))}`),
    text: `${text}\n\n${t('Order: {link}', { link: href })}`,
  };
});
/** Staff moved the delivery to another time. */
export const deliveryMovedEmail = inOrderLang(function deliveryMovedEmail(s: Settings, o: OrderView, href: string): Omit<Mail, 'to'> {
  const text = t('We deliver order {order} at another time: {time}. If that does not suit you, reply to this email.', { order: o.id, time: timeText(o, dateLocale()) });
  return { subject: t('New delivery time for order {order}', { order: o.id }), html: shell(s, t('New delivery time'), `<p>${esc(text)}</p>${btn(href, t('View order'))}`), text: `${text}\n\n${t('Order: {link}', { link: href })}` };
});

/** A shopper's message from the contact form, for the merchant. Staff emails stay English. */
export const contactFormEmail = english(function contactFormEmail(s: Settings, m: { name: string; email: string; message: string }): Omit<Mail, 'to'> {
  const from = m.name ? `${m.name} <${m.email}>` : m.email;
  const note = 'Reply to this email to answer. Bitpify does not keep a copy of this message.';
  return {
    subject: `${s.store_name}: new message from the contact form`,
    html: shell(s, 'New message', `<p><b>From:</b> ${esc(from)}</p><p style="white-space:pre-wrap">${esc(m.message)}</p>`, note),
    text: `From: ${from}\n\n${m.message}\n\n${note}`,
    replyTo: m.email,
  };
});

export function newsletterConfirmEmail(s: Settings, href: string): Omit<Mail, 'to'> {
  return {
    subject: t('Confirm your {store} newsletter subscription', { store: s.store_name }),
    html: shell(s, t('One tap to subscribe'), `<p>${esc(t('Confirm you want drops, restocks and shop news by email. You can unsubscribe anytime.'))}</p>${btn(href, t('Yes, subscribe me'))}`),
    text: t('Confirm your subscription: {link}', { link: href }),
  };
}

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

const unsubFooter = (s: Settings, unsubLink: string) =>
  `${th('You get this because you subscribed to {store}.', { store: esc(s.store_name) })} <a href="${esc(unsubLink)}" style="color:#71717a">${esc(t('Unsubscribe'))}</a>`;
const unsubHeaders = (unsubLink: string) => ({ 'List-Unsubscribe': `<${unsubLink}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' });

export const campaignEmail = inShopLang(function campaignEmail(s: Settings, subject: string, body: string, unsubLink: string): Omit<Mail, 'to'> {
  return {
    subject,
    html: shell(s, subject, renderLite(body), unsubFooter(s, unsubLink)),
    text: `${body}\n\n—\n${t('Unsubscribe: {link}', { link: unsubLink })}`,
    headers: unsubHeaders(unsubLink),
  };
});


/**
 * Subscription notices (lib/subscriptions.ts). The renewal invoice itself is
 * the regular invoice email; these cover the rest. `manage` is the shopper's
 * subscriptions page (sign-in required), so no link here grants access alone.
 */
export const subscriptionEmail = inShopLang(function subscriptionEmail(
  s: Settings,
  kind: 'renewal_ready' | 'reminder' | 'paused' | 'cancelled',
  v: { item: string; schedule: string; manage: string; orderId?: string; reason?: string },
): Omit<Mail, 'to'> {
  const store = s.store_name;
  const order = v.orderId ?? '';
  const h = { item: `<b>${esc(v.item)}</b>`, order: esc(order), schedule: esc(v.schedule.toLowerCase()), reason: esc(v.reason ?? '') };
  const p = { item: v.item, order, schedule: v.schedule.toLowerCase(), reason: v.reason ?? '' };
  const both = (key: string) => ({ body: `<p>${th(key, h)}</p>`, text: t(key, p) });
  const copy = {
    renewal_ready: {
      subject: t('Your {store} subscription renewal is ready', { store }),
      title: t('Your renewal is ready to pay'),
      body: `<p>${th('Your next delivery of {item} ({schedule}) is reserved as order {order}. Open your subscriptions to pay for it with Bitcoin.', h)}</p>`,
      text: t('Your next delivery of {item} is reserved as order {order}. Pay for it from your subscriptions page.', p),
      cta: t('Pay renewal'),
    },
    reminder: {
      subject: t('Reminder: your {store} renewal is waiting', { store }),
      title: t('Your renewal is still unpaid'),
      body: `<p>${th('Order {order} for {item} is still waiting for payment. If it stays unpaid, the subscription pauses and the items go back on sale.', h)}</p>`,
      text: t('Order {order} for {item} is still waiting for payment. If it stays unpaid, the subscription pauses.', p),
      cta: t('Pay renewal'),
    },
    paused: {
      subject: t('Your {store} subscription is paused', { store }),
      title: t('Your subscription is paused'),
      ...(v.reason
        ? both('Your subscription to {item} is paused: {reason}. No new orders are made until you resume it.')
        : both('Your subscription to {item} is paused. No new orders are made until you resume it.')),
      cta: t('Manage subscription'),
    },
    cancelled: {
      subject: t('Your {store} subscription is cancelled', { store }),
      title: t('Your subscription is cancelled'),
      ...both('Your subscription to {item} is cancelled. No new orders will be made. Orders already placed are not affected.'),
      cta: t('View subscriptions'),
    },
  }[kind];
  return {
    subject: copy.subject,
    html: shell(s, copy.title, `${copy.body}${btn(v.manage, copy.cta)}<p style="color:#71717a;font-size:13px">${esc(t('You can pause, skip a delivery or cancel at any time from your account.'))}</p>`),
    text: `${copy.text}\n\n${copy.cta}: ${v.manage}`,
  };
});

/**
 * A Bitpify Email message (lib/email.ts): the rendered blocks inside the shop's
 * frame, the preview line, and the unsubscribe link in the footer and headers.
 */
export const marketingEmail = inShopLang(function marketingEmail(s: Settings, m: { subject: string; preheader: string; html: string; text: string }, unsubLink: string): Omit<Mail, 'to'> {
  return {
    subject: m.subject,
    html: shell(s, '', m.html, unsubFooter(s, unsubLink), m.preheader),
    text: `${m.text}\n\n—\n${t('Unsubscribe: {link}', { link: unsubLink })}`,
    headers: unsubHeaders(unsubLink),
  };
});

export type PurchaseMail = { number: string; lines: { title: string; sku: string; qty: number; unit: string; total: string }[]; total: string; message: string; deliverTo: string; expected: string; reference: string };
/** A purchase order to a supplier. English, like everything between the shop and those it works with. */
export const purchaseOrderEmail = english(function purchaseOrderEmail(s: Settings, p: PurchaseMail): Omit<Mail, 'to'> {
  const cell = 'padding:6px 0;border-bottom:1px solid #eee;vertical-align:top', note = `Reply to this email to answer ${s.store_name}.`;
  const facts = [p.expected && `Expected by ${p.expected}`, p.reference && `Your reference: ${p.reference}`].filter(Boolean) as string[];
  return {
    subject: `Purchase order ${p.number} from ${s.store_name}`,
    html: shell(s, `Purchase order ${p.number}`, `${p.message ? `<p style="white-space:pre-wrap">${esc(p.message)}</p>` : ''}
<table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:14px">${p.lines.map((l) => `<tr><td style="${cell}">${esc(l.title)}${l.sku ? `<br><span style="color:#71717a">${esc(l.sku)}</span>` : ''}</td><td style="${cell};text-align:right;white-space:nowrap;padding-left:12px">${l.qty}${l.unit ? ` × ${esc(l.unit)}` : ''}</td><td style="${cell};text-align:right;white-space:nowrap;padding-left:12px">${esc(l.total)}</td></tr>`).join('')}</table>
${p.total ? `<p style="text-align:right"><b>Total ${esc(p.total)}</b></p>` : ''}${facts.map((f) => `<p>${esc(f)}</p>`).join('')}${p.deliverTo ? `<p><b>Deliver to</b><br><span style="white-space:pre-wrap">${esc(p.deliverTo)}</span></p>` : ''}`, note),
    text: [p.message, p.lines.map((l) => `${l.qty} × ${l.title}${l.sku ? ` (${l.sku})` : ''}${l.unit ? ` at ${l.unit}` : ''}${l.total ? ` = ${l.total}` : ''}`).join('\n'), p.total && `Total ${p.total}`, ...facts, p.deliverTo && `Deliver to:\n${p.deliverTo}`, note].filter(Boolean).join('\n\n'),
    replyTo: s.contact_email,
  };
});
