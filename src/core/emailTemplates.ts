// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Editable order emails. The shop owner can reword the subject and the opening text of each email;
 * the order table, button and links stay as built so a template can never hide the payment link.
 * Text is plain: blank line = new paragraph, `{name}` = a value filled in when the email is sent.
 */
export type TemplateKey = 'received' | 'declined' | 'invoice' | 'reminder' | 'paid' | 'shipped' | 'refund' | 'recovery';

export type TemplateDef = { label: string; when: string; subject: string; body: string; vars: Record<string, string> };

const ORDER = { order: 'the order number', store: 'your store name' };

export const TEMPLATES: Record<TemplateKey, TemplateDef> = {
  received: { label: 'Order received', when: 'Sent at once when you approve orders by hand, or about 10 minutes after checkout when the invoice could not be opened yet.', subject: 'We received your order {order}',
    body: "Thank you. Order {order} is reserved for you. We'll email the Bitcoin invoice shortly; nothing is charged until you pay it.", vars: ORDER },
  declined: { label: 'Order declined', when: 'Sent when you decline an order request from Orders. Your note, if you type one, is added under this text.', subject: 'About your order {order}',
    body: "We can't accept order {order}. Nothing was charged, and the items are back on sale.", vars: ORDER },
  invoice: { label: 'Invoice', when: 'Sent with the Bitcoin payment link.', subject: 'Your {store} invoice — order {order}',
    body: 'Pay the exact amount shown on the payment page, in on-chain Bitcoin. {rate_hold}', vars: { ...ORDER, rate_hold: 'the sentence about how long the exchange rate is held' } },
  reminder: { label: 'Payment reminder', when: 'Sent once when an invoice is still open after a few hours.', subject: 'Your invoice for order {order} is still open',
    body: 'Order {order} is waiting for payment. The invoice closes in about {time_left}, and after that the items are released to other buyers.', vars: { ...ORDER, time_left: 'for example "3 hours"' } },
  paid: { label: 'Payment confirmed', when: 'Sent when the payment is confirmed.', subject: 'Payment received — order {order}',
    body: "Order {order} is paid. We'll email the tracking number as soon as it ships.", vars: ORDER },
  shipped: { label: 'Order shipped', when: 'Sent with the tracking number, for a whole order or one parcel.', subject: 'Order {order} has shipped',
    body: '{carrier} tracking number: {tracking}', vars: { ...ORDER, carrier: 'the carrier name', tracking: 'the tracking number' } },
  refund: { label: 'Refund', when: 'Sent with the claim link when you refund an order.', subject: 'Your refund for order {order}',
    body: "We refunded {amount} of order {order}, paid in Bitcoin. Open the link, enter the Bitcoin address that should receive it, and we'll send it after a quick check.", vars: { ...ORDER, amount: 'the refunded amount' } },
  recovery: { label: 'Cart recovery', when: 'Sent from Orders → Abandoned checkouts, with a link back to the saved cart.', subject: 'You left something in your cart',
    body: 'Hi {name}, your cart at {store} is saved. Pick up where you left off: the link below brings the items back to checkout.', vars: { store: 'your store name', name: 'the shopper’s name, or "there"' } },
};

export const TEMPLATE_KEYS = Object.keys(TEMPLATES) as TemplateKey[];
export type Custom = Partial<Record<TemplateKey, { subject?: string; body?: string }>>;

export const SUBJECT_MAX = 150;
export const BODY_MAX = 1500;

export function parseCustom(json: string | undefined | null): Custom {
  if (!json) return {};
  try {
    const o = JSON.parse(json) as Record<string, { subject?: unknown; body?: unknown }>;
    const out: Custom = {};
    for (const k of TEMPLATE_KEYS) {
      const v = o?.[k];
      if (!v || typeof v !== 'object') continue;
      const subject = typeof v.subject === 'string' ? v.subject.slice(0, SUBJECT_MAX) : '';
      const body = typeof v.body === 'string' ? v.body.slice(0, BODY_MAX) : '';
      if (subject || body) out[k] = { ...(subject ? { subject } : {}), ...(body ? { body } : {}) };
    }
    return out;
  } catch { return {}; }
}

/** Placeholders in `text` that this template does not offer. */
export function unknownPlaceholders(key: TemplateKey, text: string): string[] {
  const ok = new Set(Object.keys(TEMPLATES[key].vars));
  return [...new Set([...text.matchAll(/\{([^{}\s]*)\}/g)].map((m) => m[1]))].filter((n) => !ok.has(n));
}

/** Replaces `{name}`; unknown names stay as typed. `wrap` decorates a value (escaping, bold). */
export const fill = (text: string, vars: Record<string, string>, wrap: (v: string, name: string) => string = (v) => v) =>
  text.replace(/\{([^{}\s]*)\}/g, (m, n: string) => (Object.prototype.hasOwnProperty.call(vars, n) ? wrap(vars[n], n) : m));

/** `def` is the built-in subject in the email's language (lib/mail.ts builtInTemplate); English by default. */
export const templateSubject = (custom: string | undefined | null, key: TemplateKey, vars: Record<string, string>, def = TEMPLATES[key].subject) =>
  fill((parseCustom(custom)[key]?.subject || def).replace(/[\r\n]+/g, ' '), vars);

/** The opening text of an email: [html paragraphs, plain text]. `esc` escapes HTML. */
export function templateBody(custom: string | undefined | null, key: TemplateKey, vars: Record<string, string>, esc: (s: string) => string, def = TEMPLATES[key].body): { html: string; text: string; custom: boolean } {
  const own = parseCustom(custom)[key]?.body;
  const src = own || def;
  const paras = src.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const bold = new Set(['order', 'amount', 'tracking']);
  return {
    html: paras.map((p) => `<p>${fill(esc(p), vars, (v, n) => (bold.has(n) ? `<b>${esc(v)}</b>` : esc(v)))}</p>`).join(''),
    text: paras.map((p) => fill(p, vars)).join('\n\n'),
    custom: !!own,
  };
}
