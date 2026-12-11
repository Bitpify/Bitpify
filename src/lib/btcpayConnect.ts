// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * The BTCPay connection the owner can change in Admin → Settings → Payments, and the checks that make that safe.
 *
 * Who is paid depends on four values: server, store id, API key and webhook secret. So:
 * - they are validated hard (https, a public host name, no credentials, no redirects, no IP literals) so the
 *   "Test connection" request cannot be turned into a scanner of the Worker's network;
 * - a change is only saved after the new server answered as this store with an API key that can do what Bitpify needs;
 * - the test shows only fixed messages (plus permission names of the shape btcpay.x.y, never anything else the server sent);
 * - saving needs the owner's password, is logged, and is announced to every owner by email and alert (routes/admin/settings.tsx).
 */
import { PUBLISHED_PLACEHOLDER_SHA256 } from './devmode';
import { sha256Hex, timingSafeEqual } from './crypto';
import { holdsPermission, paymentAppById, type PaymentAppId } from '../core/paymentApps';

export const BTCPAY_NAMES = ['BTCPAY_URL', 'BTCPAY_STORE_ID', 'BTCPAY_API_KEY', 'BTCPAY_WEBHOOK_SECRET'] as const;
export type BtcpayName = (typeof BTCPAY_NAMES)[number];

/** What Bitpify does with the key: create invoices, read their status, and cancel (mark invalid) an invoice. */
export const REQUIRED_PERMISSIONS = ['btcpay.store.cancreateinvoice', 'btcpay.store.canviewinvoices', 'btcpay.store.canmodifyinvoices'] as const;
/** Anything beyond the above that would let a stolen key do more than take invoices. */
const RISKY = /^btcpay\.(server\.|user\.|store\.canmodifystoresettings|store\.canviewstoresettings|store\.canmanagepullpayments|store\.canmanagepayouts|store\.canviewpayouts|store\.canuselightningnode|store\.canuseinternallightningnode|store\.cancreatelightninginvoice)/;

type Ok<T> = { ok: true; value: T };
type Bad = { ok: false; error: string };

const PRIVATE_SUFFIX = /\.(local|localhost|internal|lan|home|home\.arpa|intranet|corp|private)$/;

/** A server address Bitpify will call: the origin, https, a public-looking host name. `loopbackOk` is local development only. */
export function checkServer(raw: string, opts: { loopbackOk?: boolean; ownHost?: string } = {}): Ok<string> | Bad {
  const v = raw.trim();
  if (!v || v.length > 200 || /[\s\u0000-\u001f]/.test(v)) return { ok: false, error: 'Enter the server address, like https://pay.yourshop.com.' };
  let u: URL;
  try { u = new URL(v); } catch { return { ok: false, error: 'Enter a full address starting with https://.' }; }
  const host = u.hostname.toLowerCase();
  if (host.endsWith('.')) return { ok: false, error: 'Remove the dot at the end of the host name.' };
  const loopback = host === 'localhost' || host === '127.0.0.1';
  if (loopback && opts.loopbackOk) {
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, error: 'Use http or https.' };
    return { ok: true, value: u.origin };
  }
  if (u.protocol !== 'https:') return { ok: false, error: 'The address must start with https://.' };
  if (u.username || u.password) return { ok: false, error: 'Leave a user name and password out of the address.' };
  if (u.search || u.hash || (u.pathname !== '/' && u.pathname !== '')) return { ok: false, error: 'Use only the server address, without a path.' };
  if (u.port && u.port !== '443') return { ok: false, error: 'Use the standard port (no :port in the address).' };
  if (host.length > 253 || !host.includes('.') || /^[\d.]+$/.test(host) || host.includes(':') || host.startsWith('[') || PRIVATE_SUFFIX.test(host)) {
    return { ok: false, error: 'Use your BTCPay server\'s public host name, not an IP address or a private name.' };
  }
  if (opts.ownHost && host === opts.ownHost.toLowerCase()) return { ok: false, error: 'That is this shop\'s own address, not your BTCPay server.' };
  return { ok: true, value: u.origin };
}

export const checkStoreId = (v: string): string | null =>
  /^[A-Za-z0-9]{16,64}$/.test(v) ? null : 'A store id is 16–64 letters and digits (BTCPay → Store → Settings → General → Store ID).';
export const checkApiKey = (v: string): string | null =>
  /^[A-Za-z0-9]{20,100}$/.test(v) ? null : 'An API key is 20–100 letters and digits (BTCPay → Account → Manage account → API keys).';
export const checkWebhookSecret = (v: string): string | null =>
  /^[\x21-\x7e]{16,200}$/.test(v) ? null : 'The webhook secret is 16–200 characters with no spaces.';

export const BTCPAY_CHECKS: Record<Exclude<BtcpayName, 'BTCPAY_URL'>, (v: string) => string | null> = {
  BTCPAY_STORE_ID: checkStoreId,
  BTCPAY_API_KEY: checkApiKey,
  BTCPAY_WEBHOOK_SECRET: checkWebhookSecret,
};

/** The published example values are never a real connection. */
export async function isPublishedExample(name: BtcpayName, value: string): Promise<boolean> {
  const digest = PUBLISHED_PLACEHOLDER_SHA256[name];
  return !!digest && timingSafeEqual(await sha256Hex(value), digest);
}

/** The shape checks for each field of one app's connection. The server address check is the same for both. */
export function connectionChecks(app: PaymentAppId): Record<Exclude<BtcpayName, 'BTCPAY_URL'>, (v: string) => string | null> {
  const a = paymentAppById(app);
  return { BTCPAY_STORE_ID: a.checkStoreId, BTCPAY_API_KEY: a.checkApiKey, BTCPAY_WEBHOOK_SECRET: checkWebhookSecret };
}

/**
 * BTCPay Server releases older than this were used in wallet thefts (August and November 2026). Raise it when a newer
 * security fix ships. The connection test only reports it: an old server is still saved, because stopping a shop from
 * selling is the owner's call, not ours.
 */
export const BTCPAY_MIN_SAFE_VERSION: readonly [number, number, number] = [2, 4, 2];

/** Reads "2.4.7" or "v2.4.7-beta" into numbers. Anything else is null, so odd server text is never shown. */
export function parseServerVersion(v: unknown): [number, number, number] | null {
  const m = typeof v === 'string' ? /^v?(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?!\d)/.exec(v.trim()) : null;
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** True when the version is readable and older than {@link BTCPAY_MIN_SAFE_VERSION}. */
export function isOldServer(v: unknown): boolean {
  const got = parseServerVersion(v);
  if (!got) return false;
  for (let i = 0; i < 3; i++) if (got[i] !== BTCPAY_MIN_SAFE_VERSION[i]) return got[i] < BTCPAY_MIN_SAFE_VERSION[i];
  return false;
}

/**
 * One fixed-wording note about the server's version. Only numbers we parsed ourselves are repeated back. Kept short:
 * the banner that shows these notes is cut at 300 characters, so an old server's note goes first (see testConnection).
 */
export function versionNote(v: unknown): string {
  const min = BTCPAY_MIN_SAFE_VERSION.join('.');
  const got = parseServerVersion(v);
  if (!got) return `Could not read the server's version. Keep BTCPay Server on ${min} or newer.`;
  if (isOldServer(v)) return `BTCPay Server ${got.join('.')} is older than ${min}, which was used in wallet thefts in 2026. Update it now.`;
  return `BTCPay Server ${got.join('.')}: keep it on the latest release.`;
}

export type ConnectionReport = { ok: boolean; problems: string[]; notes: string[] };

/** Reads at most 256 KB of the body, then gives up: a server the owner typed must not be able to make the Worker buffer more. */
async function readJson(res: Response): Promise<any | null> {
  try {
    if (!res.body) return null;
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > 262_144) { await reader.cancel().catch(() => undefined); return null; }
      chunks.push(value);
    }
    const buf = new Uint8Array(total);
    let o = 0;
    for (const c of chunks) { buf.set(c, o); o += c.byteLength; }
    return JSON.parse(new TextDecoder().decode(buf));
  } catch { return null; }
}

/**
 * OpenTill returns a buyer to the shop only to an address on the store's list (Settings → Return addresses). Without it
 * an invoice is still created, but the buyer is not led back, so the owner should know before the first order.
 */
async function returnAddressNote(get: (path: string) => Promise<Response>, storeId: string, shopOrigin: string): Promise<string> {
  const how = `Add ${shopOrigin} in the OpenTill dashboard → Settings → Return addresses, so buyers are led back to the shop after they pay.`;
  try {
    const r = await get(`/api/v1/stores/${encodeURIComponent(storeId)}/checkout-redirects`);
    if (!r.ok) return `Could not read OpenTill's list of return addresses (the key may not read store settings). ${how}`;
    const body = await readJson(r);
    const origins: unknown[] = Array.isArray(body?.origins) ? body.origins : [];
    return origins.some((o) => o === shopOrigin) ? 'This shop is on OpenTill\'s list of return addresses.' : `This shop is not on OpenTill's list of return addresses yet. ${how}`;
  } catch { return `Could not read OpenTill's list of return addresses. ${how}`; }
}

/**
 * Asks the payment app's server whether this key belongs to this store and may take invoices. Read-only requests, no
 * redirects, 8 s each. Only fixed messages come back: nothing the server said is shown or stored.
 *
 * `app` only changes the words and one extra check: OpenTill sends a buyer back to the shop after paying only to an
 * address its owner listed, so the test says whether this shop's address is on that list (when the key may read it).
 */
export async function testConnection(
  c: { url: string; storeId: string; apiKey: string },
  opts: { webhookUrl: string; fetchImpl?: typeof fetch; app?: PaymentAppId; shopOrigin?: string },
): Promise<ConnectionReport> {
  const f = opts.fetchImpl ?? fetch;
  const app = paymentAppById(opts.app ?? 'btcpay');
  const name = app.short;
  const headers = { Authorization: `token ${c.apiKey}`, Accept: 'application/json' };
  const get = (path: string) => f(`${c.url}${path}`, { headers, redirect: 'manual', signal: AbortSignal.timeout(8000) });
  const problems: string[] = [];
  const notes: string[] = [];

  let key: Response;
  try { key = await get('/api/v1/api-keys/current'); } catch { return { ok: false, problems: ['The server did not answer. Check the address and that it is online.'], notes }; }
  if (key.status >= 300 && key.status < 400) return { ok: false, problems: ['The server redirected the request. Use the final address (the one you reach after any redirect).'], notes };
  if (key.status === 401 || key.status === 403) return { ok: false, problems: ['The server did not accept this API key.'], notes };
  if (!key.ok) return { ok: false, problems: [`The server answered with an error (${key.status}). Is this ${app.id === 'opentill' ? 'an' : 'a'} ${app.label} address?`], notes };
  const info = await readJson(key);
  const perms: string[] = Array.isArray(info?.permissions) ? info.permissions.filter((p: unknown): p is string => typeof p === 'string') : [];
  if (!perms.length) problems.push(`The server did not list the key's permissions. Is this ${app.id === 'opentill' ? 'an' : 'a'} ${app.label} address?`);
  const has = (p: string) => holdsPermission(perms, p, c.storeId);
  const missing = REQUIRED_PERMISSIONS.filter((p) => !has(p));
  if (perms.length && missing.length) problems.push(`The API key is missing: ${missing.join(', ')}. Create a key with those permissions for this store.`);
  // Only permission names of the expected shape are ever repeated back: nothing else the server sent is shown.
  const risky = perms.filter((p) => RISKY.test(p) && /^btcpay\.[a-z.]{1,60}$/.test(p));
  if (risky.length) notes.push(`This key can do more than Bitpify needs (${risky.slice(0, 4).join(', ')}). A key limited to the three invoice permissions is safer if it leaks.`);
  try {
    const st = await get(`/api/v1/stores/${encodeURIComponent(c.storeId)}`);
    if (st.status === 404) problems.push('The server has no store with this id (or the key cannot see it).');
    else if (st.status === 401 || st.status === 403) problems.push('The key cannot read this store.');
    else if (!st.ok) problems.push(`The store lookup failed (${st.status}).`);
    else {
      const body = await readJson(st);
      if (!body || body.id !== c.storeId) problems.push('The server answered for a different store than the id you entered.');
    }
  } catch { problems.push('The store lookup did not answer in time.'); }

  if (!problems.length) {
    let serverVersion: unknown = null;
    if (app.id === 'btcpay') {
      try { const si = await get('/api/v1/server/info'); serverVersion = si.ok ? (await readJson(si))?.version : null; } catch { /* unreadable: the note says so */ }
    }
    try {
      const wh = await get(`/api/v1/stores/${encodeURIComponent(c.storeId)}/webhooks`);
      if (wh.ok) {
        const list = await readJson(wh);
        const found = Array.isArray(list) && list.some((w) => w && w.enabled !== false && typeof w.url === 'string' && w.url.replace(/\/$/, '') === opts.webhookUrl.replace(/\/$/, ''));
        notes.push(found ? `${name} has a webhook pointing at this shop.` : `No enabled webhook points at ${opts.webhookUrl}. Add one in ${app.id === 'opentill' ? 'the OpenTill dashboard → Settings → Webhooks' : 'BTCPay → Store → Webhooks'}, for all invoice events, with the webhook secret you enter here.`);
      } else notes.push(`Could not check the webhook (the key has no permission to list webhooks). Make sure ${name} has one pointing at this shop.`);
    } catch { notes.push('Could not check the webhook.'); }
    if (app.id === 'opentill' && opts.shopOrigin) notes.push(await returnAddressNote(get, c.storeId, opts.shopOrigin));
    if (app.id === 'btcpay') { if (isOldServer(serverVersion)) notes.unshift(versionNote(serverVersion)); else notes.push(versionNote(serverVersion)); }
  }
  return { ok: problems.length === 0, problems, notes };
}
