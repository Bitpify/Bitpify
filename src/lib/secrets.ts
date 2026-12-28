// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Integration keys that the owner can paste into Settings instead of setting
 * Worker secrets with wrangler (Resend, ntfy, Telegram, parcel carriers, Google translation).
 *
 * - Stored encrypted (AES-256-GCM) in D1. The key is derived with HKDF from
 *   PASSWORD_PEPPER, which only ever lives in the Worker's secrets, so a copy
 *   of the database alone reveals nothing. Rotating the pepper makes saved
 *   keys unreadable: they are ignored and must be entered again.
 * - The setting's name is the authenticated data: a row can't be moved under
 *   another name.
 * - Write-only: no page ever shows a saved value back.
 * - A saved value wins over the Worker variable of the same name.
 * - Only the names below can be stored through the generic form. The BTCPay
 *   connection has its own form with its own safeguards (lib/btcpayConnect.ts);
 *   customer-data keys, the pepper, Turnstile and Access stay in the Worker
 *   config on purpose: the Worker can't start without them.
 */
import type { Env } from '../types';
import { PUBLISHED_PLACEHOLDER_SHA256 } from './devmode';
import { sha256Hex, timingSafeEqual } from './crypto';
import { checkAlertEmail } from '../core/notify';

export interface SecretField {
  name: keyof Env & string;
  label: string;
  hint: string;
  /** Optional fields don't hold back the group's "Connected" badge. */
  optional?: boolean;
  /** Longest value accepted; 300 when left out. */
  max?: number;
  /** Returns an error message, or null when `v` is acceptable. */
  check: (v: string) => string | null;
}
export interface SecretGroup { id: string; title: string; about: string; fields: SecretField[]; }

const re = (rx: RegExp, msg: string) => (v: string) => (rx.test(v) ? null : msg);

const apiKey = re(/^[\x21-\x7e]{6,200}$/, 'That does not look right: paste it without spaces.');

const portal = re(/^[^\s\u0000-\u001f][^\u0000-\u001f]{0,198}$/, 'Paste it as it is, without a space at the start.');

function httpsUrl(v: string): string | null {
  let u: URL;
  try { u = new URL(v); } catch { return 'Enter a full https:// address.'; }
  if (u.protocol !== 'https:') return 'The address must start with https://.';
  if (u.username || u.password) return 'Leave credentials out of the address; use the access token field.';
  const h = u.hostname;
  if (!h.includes('.') || /^[\d.]+$/.test(h) || h.startsWith('[') || /\.(local|internal|localhost)$/.test(h)) return 'Use your ntfy server\'s public host name.';
  return null;
}

export const SECRET_GROUPS: SecretGroup[] = [
  {
    id: 'email', title: 'Email (Resend)', about: 'Invoice, payment, shipping, account and newsletter emails. The sender address is set on the same page, below the keys.',
    fields: [
      { name: 'RESEND_API_KEY', label: 'Resend API key', hint: 'Starts with re_. Create one at resend.com → API Keys, with "Sending access".', check: re(/^re_[A-Za-z0-9_-]{8,200}$/, 'A Resend key starts with re_.') },
      { name: 'RESEND_WEBHOOK_SECRET', optional: true, label: 'Webhook signing secret (optional)', hint: 'Bounce protection for Bitpify Email. In Resend → Webhooks, add <your shop>/api/cms/email/webhook with the events email.bounced and email.complained, then paste its signing secret (starts with whsec_).', check: re(/^whsec_[A-Za-z0-9+/=]{20,200}$/, 'A signing secret starts with whsec_.') },
    ],
  },
  {
    id: 'alerts', title: 'Email alerts', about: 'Sent through your Resend key above. Leave empty to email every owner account; enter up to five addresses to send them there instead, or off to stop email alerts.',
    fields: [
      { name: 'ALERT_EMAIL', label: 'Send alerts to (optional)', hint: 'Like you@example.com, or two addresses separated by a comma. off turns email alerts off.', optional: true, check: checkAlertEmail },
    ],
  },
  {
    id: 'ntfy', title: 'ntfy order pings', about: 'New order requests, paid orders and payment problems on your phone.',
    fields: [
      { name: 'NTFY_TOPIC_URL', label: 'Topic address', hint: 'For example https://ntfy.sh/your-long-random-topic. Anyone who knows it can read your pings, so make it hard to guess.', check: httpsUrl },
      { name: 'NTFY_TOKEN', optional: true, label: 'Access token (optional)', hint: 'Only for a protected topic.', check: re(/^[A-Za-z0-9_.-]{8,200}$/, 'That does not look like an ntfy token.') },
    ],
  },
  {
    id: 'telegram', title: 'Telegram alerts', about: 'The same alerts in a Telegram chat. Needs both fields.',
    fields: [
      { name: 'TELEGRAM_BOT_TOKEN', label: 'Bot token', hint: 'From @BotFather, like 123456789:AA…', check: re(/^\d{6,12}:[A-Za-z0-9_-]{30,60}$/, 'A bot token looks like 123456789:AAH…') },
      { name: 'TELEGRAM_CHAT_ID', label: 'Chat ID', hint: 'A number such as 123456789 or -1001234567890, or @channelname.', check: re(/^(-?\d{3,20}|@[A-Za-z0-9_]{4,32})$/, 'Use the numeric chat id, or @channelname.') },
    ],
  },
  {
    id: 'tracking', title: 'Parcel tracking: Nova Poshta', about: 'Refreshes the status of parcels shipped with the carrier id nova_poshta every 3 hours and records delivery. The same key makes waybills and asks for prices once you set the carrier up under Shipping and delivery → Carriers.',
    fields: [{ name: 'NP_API_KEY', label: 'Nova Poshta API key', hint: 'From your Nova Poshta business account → Settings → Security.', check: re(/^[A-Za-z0-9]{16,100}$/, 'A Nova Poshta key is letters and digits only.') }],
  },
  {
    id: 'inpost', title: 'Shipping labels: InPost', about: 'For labels and live prices with InPost in Poland. Tracking InPost parcels needs no key. Set the carrier up under Shipping and delivery → Carriers.',
    fields: [{ name: 'INPOST_TOKEN', label: 'InPost ShipX token', hint: 'In InPost Manager (manager.paczkomaty.pl): My account → API. The organization id next to it goes under Shipping and delivery → Carriers.', max: 4000, check: re(/^[A-Za-z0-9._-]{30,4000}$/, 'A ShipX token is a long string of letters, digits, dots, dashes and underscores.') }],
  },
  {
    id: 'ups', title: 'UPS', about: 'Labels, live prices and tracking with your UPS account. Set the carrier up under Shipping and delivery → Carriers.',
    fields: [
      { name: 'UPS_CLIENT_ID', label: 'UPS client id', hint: 'At developer.ups.com: add an app for your account with Authorization, Rating, Shipping and Tracking.', check: apiKey },
      { name: 'UPS_CLIENT_SECRET', label: 'UPS client secret', hint: 'Shown next to the client id.', check: apiKey },
    ],
  },
  {
    id: 'dhl_express', title: 'DHL Express', about: 'Labels, live prices and tracking with a DHL Express account (MyDHL API). Set the carrier up under Shipping and delivery → Carriers. Other DHL parcels use the key below.',
    fields: [
      { name: 'DHL_EXPRESS_USER', label: 'MyDHL API user name', hint: 'From your app for "DHL Express - MyDHL API" at developer.dhl.com. DHL sends the live one after its approval.', check: apiKey },
      { name: 'DHL_EXPRESS_PASSWORD', label: 'MyDHL API password', hint: 'Comes with the user name.', check: apiKey },
    ],
  },
  {
    id: 'dhl_paket', title: 'DHL Parcel Germany', about: 'Labels with a business customer account of DHL Paket in Germany. Set the carrier up under Shipping and delivery → Carriers. Tracking uses the DHL key below.',
    fields: [
      { name: 'DHL_PAKET_KEY', label: 'DHL Parcel Germany API key', hint: 'From your app for "Parcel DE Shipping (Post & Parcel Germany)" at developer.dhl.com. DHL approves the app for live labels.', check: apiKey },
      { name: 'DHL_PAKET_SECRET', label: 'DHL Parcel Germany API secret', hint: 'Shown next to the API key.', check: apiKey },
      { name: 'DHL_PAKET_USER', label: 'Business customer portal user', hint: 'Of the Post & DHL business customer portal (Geschäftskundenportal). Best a user made for this shop only. Not needed for test mode.', check: portal },
      { name: 'DHL_PAKET_PASSWORD', label: 'Business customer portal password', hint: 'Of that user. When you change it at DHL, change it here too.', check: portal },
    ],
  },
  {
    id: 'fedex', title: 'FedEx', about: 'Labels, live prices and tracking with your FedEx account. Set the carrier up under Shipping and delivery → Carriers.',
    fields: [
      { name: 'FEDEX_CLIENT_ID', label: 'FedEx API key', hint: 'From your project at developer.fedex.com. The test key and the production key are different.', check: apiKey },
      { name: 'FEDEX_CLIENT_SECRET', label: 'FedEx secret key', hint: 'Belongs to that API key.', check: apiKey },
    ],
  },
  {
    id: 'dhl', title: 'Parcel tracking: DHL', about: 'For parcels shipped with the carrier id dhl. DHL allows 250 lookups a day on a new key, so Bitpify asks about a few parcels every 30 minutes.',
    fields: [{ name: 'DHL_API_KEY', label: 'DHL API key', hint: 'Register an app for "Shipment Tracking - Unified" at developer.dhl.com and paste its Consumer Key.', check: re(/^[A-Za-z0-9]{20,64}$/, 'A DHL key is 20–64 letters and digits.') }],
  },
  {
    id: 'ukrposhta', title: 'Parcel tracking: Ukrposhta', about: 'For parcels shipped with the carrier id ukrposhta. Needs the status-tracking bearer from your Ukrposhta contract.',
    fields: [{ name: 'UKRPOSHTA_BEARER', label: 'StatusTracking bearer', hint: 'A UUID like 11111111-2222-3333-aaaa-bcdef1234567, from your Ukrposhta manager.', check: re(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i, 'A bearer is a UUID like 11111111-2222-3333-aaaa-bcdef1234567.') }],
  },
  {
    id: 'translate', title: 'Machine translation: Google', about: 'A "Translate with Google" button on each Translate page, and Translate missing text under Online store → Preferences → Languages. Only your shop\'s own text is sent to Google, never customer data. Google bills the project the key belongs to.',
    fields: [{ name: 'GOOGLE_TRANSLATE_API_KEY', label: 'Google Cloud Translation API key', hint: 'In Google Cloud: enable the Cloud Translation API for a project, then APIs & Services → Credentials → Create credentials → API key. Restrict the key to the Cloud Translation API. Starts with AIza.', check: re(/^AIza[0-9A-Za-z_-]{35}$/, 'A Google API key starts with AIza and is 39 characters long.') }],
  },
];

/** Rows the table may hold besides the generic fields: the BTCPay connection, written only by its own form (lib/btcpayConnect.ts). */
export const BTCPAY_ROW_NAMES: ReadonlySet<string> = new Set(['BTCPAY_URL', 'BTCPAY_STORE_ID', 'BTCPAY_API_KEY', 'BTCPAY_WEBHOOK_SECRET']);

export const SECRET_FIELDS: ReadonlyMap<string, SecretField> = new Map(SECRET_GROUPS.flatMap((g) => g.fields).map((f) => [f.name, f]));

// ── Encryption ──────────────────────────────────────────────────────────
const enc = new TextEncoder();
const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

async function aesKey(pepper: string): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', enc.encode(pepper), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: enc.encode('bitpify'), info: enc.encode('integration-secrets/v1') },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
  );
}

export async function sealSecret(pepper: string, name: string, value: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(name) }, await aesKey(pepper), enc.encode(value)));
  return `${b64u(iv)}.${b64u(ct)}`;
}

/** null when the row can't be opened (wrong pepper, tampered, moved to another name). */
export async function openSecret(pepper: string, name: string, stored: string): Promise<string | null> {
  try {
    const [iv, ct] = stored.split('.');
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64u(iv), additionalData: enc.encode(name) }, await aesKey(pepper), unb64u(ct));
    return new TextDecoder().decode(pt);
  } catch { return null; }
}

/** Why `value` can't be saved for `name`, or null. Never echoes the value. */
export async function checkSecret(name: string, value: string): Promise<string | null> {
  const f = SECRET_FIELDS.get(name);
  if (!f) return 'Unknown setting.';
  if (value !== value.trim() || /[\s\u0000-\u001f]/.test(value)) return 'Remove spaces and line breaks.';
  if (value.length > (f.max ?? 300)) return 'That is too long.';
  const bad = f.check(value);
  if (bad) return bad;
  const digest = PUBLISHED_PLACEHOLDER_SHA256[name];
  if (digest && timingSafeEqual(await sha256Hex(value), digest)) return 'That is the example value from the docs, not a real key.';
  return null;
}

// ── Reading ─────────────────────────────────────────────────────────────
const TTL_MS = 15_000;
let cache: { at: number; values: Record<string, string> } | null = null;

/** Call after a save or removal, so this isolate sees it at once (others within 15 s). */
export const forgetSecrets = () => { cache = null; };

/** Saved values by name. Rows that can't be opened are skipped. */
export async function savedSecrets(env: Pick<Env, 'DB' | 'PASSWORD_PEPPER'>): Promise<Record<string, string>> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.values;
  const values: Record<string, string> = {};
  if (env.PASSWORD_PEPPER) {
    let rows: { name: string; value: string }[] = [];
    try { rows = (await env.DB.prepare('SELECT name, value FROM integration_secrets').all<{ name: string; value: string }>()).results; }
    catch (e) {
      // Before the migration the table does not exist: nothing is saved. Any other failure must not send payments to
      // whatever the Worker config says (it can be another store): the connection reads as empty until the next try.
      if (!/no such table/i.test(String((e as Error)?.message ?? e))) return Object.fromEntries([...BTCPAY_ROW_NAMES].map((n) => [n, '']));
    }
    for (const r of rows) {
      const generic = SECRET_FIELDS.has(r.name);
      if (!generic && !BTCPAY_ROW_NAMES.has(r.name)) continue;
      const v = await openSecret(env.PASSWORD_PEPPER, r.name, r.value);
      if (v) values[r.name] = v;
      // A saved BTCPay value that cannot be opened (pepper rotated, row damaged) is not silently replaced by the Worker config: payments stay disconnected until the owner enters the connection again.
      else if (BTCPAY_ROW_NAMES.has(r.name)) values[r.name] = '';
    }
  }
  cache = { at: Date.now(), values };
  return values;
}

/** The Worker's env with saved values laid over it. */
export async function withSecrets<E extends Pick<Env, 'DB' | 'PASSWORD_PEPPER'>>(env: E): Promise<E> {
  const saved = await savedSecrets(env);
  return Object.keys(saved).length ? { ...env, ...saved } : env;
}
