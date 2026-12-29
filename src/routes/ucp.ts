// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * UCP for AI shopping assistants (docs/ucp.md): the catalog (core/ucp.ts), and carts and checkouts an assistant prepares
 * and the buyer finishes (core/agentCheckout.ts). Each has a setting of its own, both off by default.
 *
 * Mounted before the same-origin check: assistants call from their own servers, and nothing here reads a cookie. No
 * order is placed and no stock is held. It answers 404 while the feature is off or the store is password protected, and
 * 503 while the store is suspended, so it never shows more than a visitor could see. Requests are budgeted per IP.
 */
import { Hono, type Context } from 'hono';
import type { AppEnv } from '../types';
import { CURRENCY, loadProducts } from '../core/catalog';
import { readShopStock } from '../core/stock';
import { readCapped } from '../core/http';
import { countryCode } from '../core/countries';
import { currentMarket } from '../core/market.ts';
import { claimIpSlot } from '../core/placeOrder';
import { SHOP_URL } from '../core/store';
import { CAP_CART, CAP_CHECKOUT, CAP_LOOKUP, CAP_SEARCH, getProduct, lookup, MAX_LOOKUP_IDS, profile, search, UCP_PATH, UCP_VERSION, type Catalog } from '../core/ucp';
import { ipKey } from '../lib/auth';
import * as agents from '../lib/agentCheckout';
import { isLocalDev } from '../lib/devmode';
import { storeSuspended } from '../lib/managed';
import { readAgent, speaks } from '../lib/ucpAgents';
import { asVisitor, type Front } from '../lib/visitorView';
import { withRatings } from '../lib/reviews';

const ucp = new Hono<AppEnv>();
const PER_MIN = 60;
const MAX_BODY = 32 * 1024;
const HEADERS = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex' };

/** Off, password protected or suspended: say nothing about the catalog. */
function closed(c: Context<AppEnv>): Response | null {
  if (storeSuspended(c.env)) return c.json({ error: 'store_suspended' }, 503, { ...HEADERS, 'retry-after': '3600' });
  if (!c.var.settings.ucp_catalog || c.var.settings.storefront_lock) return c.json({ error: 'not_found' }, 404, HEADERS);
  return null;
}

/** True for the requests this router answers, so index.tsx skips loading the theme for them (and only them). */
export const isUcpCall = (method: string, path: string) =>
  ((method === 'GET' || method === 'HEAD') && path === '/.well-known/ucp')
  || (method === 'POST' && /^\/ucp\/(?:catalog\/(?:search|lookup|product)|carts|checkout-sessions|carts\/[^/]+\/cancel|checkout-sessions\/[^/]+\/(?:cancel|complete))$/.test(path))
  || (['GET', 'HEAD', 'PUT'].includes(method) && /^\/ucp\/(?:carts|checkout-sessions)\/[^/]+$/.test(path));

ucp.get('/.well-known/ucp', (c) => closed(c) ?? c.json(profile(isLocalDev(c.env, c.req.url, c.req.header('host')) ? new URL(c.req.url).origin : SHOP_URL, !!c.var.settings.ucp_checkout), 200, { ...HEADERS, 'cache-control': 'public, max-age=60', 'access-control-allow-origin': '*' }));

/** A transport error (HTTP 4xx) in the UCP envelope. */
const transportError = (c: Context<AppEnv>, cap: string, status: 400 | 429, code: string, content: string) =>
  c.json({ ucp: { version: UCP_VERSION, status: 'error', capabilities: { [cap]: [{ version: UCP_VERSION }] } }, messages: [{ type: 'error', code, content, severity: 'unrecoverable' }] }, status, HEADERS);

/**
 * The catalog, kept in this isolate for a few seconds so a burst of agent calls costs one load. The key is the shop's
 * change version (core/htmlCacheVersion.ts), which every admin change, stock move and review edit replaces, so a
 * change shows at once; the short life bounds how long a BTC rate is reused. The global middleware has seeded it.
 */
const CATALOG_MS = 10_000;
const kept = new Map<string, { at: number; cat: Catalog }>();
/** In the language and at the prices of the buyer's country, as `context` says them: the same as in a checkout for there. */
async function catalog(c: Context<AppEnv>, f: Front): Promise<Catalog> {
  const db = c.env.DB, now = Date.now(), m = currentMarket(), key = `${f.version}:${f.lang}:${m?.id ?? 0}:${m?.rate ?? ''}`, had = kept.get(key);
  if (had && f.version && now - had.at < CATALOG_MS) return had.cat;
  // loadProducts converts BTC-priced products at the current rate, or marks them unpriced (core/catalog.ts withBtcPrices).
  const products = await withRatings(db, c.var.settings, await loadProducts(db, { status: 'active' }));
  const stock = await readShopStock(db, products);
  const cat = { products, stock: stock.bySlug, backorder: stock.backorder, shopUrl: f.site.base, prefix: f.site.prefix, currency: CURRENCY };
  if (kept.size >= 6) kept.clear();
  kept.set(key, { at: now, cat });
  return cat;
}

function handler(cap: string, run: (body: unknown, cat: Catalog) => object) {
  return async (c: Context<AppEnv>) => {
    const shut = closed(c);
    if (shut) return shut;
    // UCP-Agent and Request-Id are required on every REST call (rest.openapi.json).
    if (!c.req.header('ucp-agent') || !c.req.header('request-id')) return transportError(c, cap, 400, 'invalid_request', 'The UCP-Agent and Request-Id headers are required.');
    if (!(await claimIpSlot(c.env.DB, await ipKey(c, 'ucp'), PER_MIN, Date.now(), 60_000))) return transportError(c, cap, 429, 'rate_limited', 'Too many requests. Try again in a minute.');
    const text = await readCapped(c.req.raw, MAX_BODY);
    if (text === null) return transportError(c, cap, 400, 'request_too_large', 'The request body is too large.');
    let body: unknown;
    try { body = JSON.parse(text || '{}'); } catch { return transportError(c, cap, 400, 'invalid_request', 'The body is not valid JSON.'); }
    const ctx = (body as { context?: { address_country?: unknown; language?: unknown } } | null)?.context, said = (v: unknown) => (typeof v === 'string' ? v.slice(0, 80) : null);
    const out = (await asVisitor(c, { country: countryCode(said(ctx?.address_country)), lang: said(ctx?.language)?.toLowerCase().split('-')[0] }, async (front) => run(body, await catalog(c, front)))) as Record<string, unknown>;
    if ('tooLarge' in out) return transportError(c, cap, 400, 'request_too_large', `At most ${MAX_LOOKUP_IDS} ids per request.`);
    if ('bad' in out) return transportError(c, cap, 400, 'invalid_request', String(out.bad));
    const rid = c.req.header('request-id')!.slice(0, 200);
    return c.json(out, 200, { ...HEADERS, 'request-id': rid });
  };
}

ucp.post(`${UCP_PATH}/catalog/search`, handler(CAP_SEARCH, search));
ucp.post(`${UCP_PATH}/catalog/lookup`, handler(CAP_LOOKUP, lookup));
ucp.post(`${UCP_PATH}/catalog/product`, handler(CAP_LOOKUP, getProduct));

// ── Carts and checkouts (lib/agentCheckout.ts) ───────────────────────────

type Operation = 'create' | 'read' | 'update' | 'complete' | 'cancel';
const PATHS = { cart: 'carts', checkout: 'checkout-sessions' } as const;
function session(kind: 'cart' | 'checkout', op: Operation) {
  const cap = kind === 'cart' ? CAP_CART : CAP_CHECKOUT, changes = op !== 'read';
  return async (c: Context<AppEnv>) => {
    const shut = closed(c);
    if (shut) return shut;
    if (!c.var.settings.ucp_checkout) return c.json({ error: 'not_found' }, 404, HEADERS);
    const rid = c.req.header('request-id')?.slice(0, 200);
    const fail = (status: 400 | 409 | 422 | 424 | 429, code: string, content: string) => {
      if (status === 429) c.header('retry-after', '60');
      return c.json({ ucp: { version: UCP_VERSION, status: 'error', capabilities: { [cap]: [{ version: UCP_VERSION }] } }, code, content, messages: [{ type: 'error', code, content, severity: 'unrecoverable' }] }, status, HEADERS);
    };
    if (!rid) return fail(400, 'invalid_request', 'The UCP-Agent and Request-Id headers are required.');
    if (!(await claimIpSlot(c.env.DB, await ipKey(c, 'ucpco'), PER_MIN, Date.now(), 60_000))) return fail(429, 'rate_limited', 'Too many requests. Try again in a minute.');
    const agent = await readAgent(c.env.DB, c.req.header('ucp-agent'), { caller: await ipKey(c, 'ucpwho'), local: isLocalDev(c.env, c.req.url, c.req.header('host')) });
    if (!agent.ok) return fail(agent.status, agent.code, agent.content);
    // The platform has to understand what it is asking for, or it could not read the answer.
    if (!agent.can.has(cap)) return c.json({ ucp: { version: UCP_VERSION, status: 'error', capabilities: {} }, messages: [{ type: 'error', code: 'capabilities_incompatible', content: `The profile of the platform does not list ${cap} at version ${UCP_VERSION}.`, severity: 'unrecoverable' }], continue_url: SHOP_URL }, 200, { ...HEADERS, 'request-id': rid });
    let text = '', body: unknown = {};
    if (changes) {
      const sent = await readCapped(c.req.raw, MAX_BODY);
      if (sent === null) return fail(400, 'request_too_large', 'The request body is too large.');
      text = sent;
      try { body = JSON.parse(text || '{}'); } catch { return fail(400, 'invalid_request', 'The body is not valid JSON.'); }
    }
    const id = c.req.param('id') ?? '', sentKey = changes ? c.req.header('idempotency-key')?.trim() : undefined;
    if (sentKey && sentKey.length > 200) return fail(400, 'invalid_request', 'The Idempotency-Key is too long.');
    const call = { kind, speaks: speaks(agent.can), key: sentKey ? await agents.requestKey(c.env, agent.profile, `${kind}/${op}/${id}`, sentKey) : null, bodyHash: await agents.bodyKey(c.env, text) };
    const out = op === 'create' ? await agents.create(c, body, call) : op === 'update' ? await agents.update(c, id, body, call) : op === 'cancel' ? await agents.cancel(c, id, call) : op === 'complete' ? await agents.complete(c, id, call) : await agents.read(c, id, call);
    return 'code' in out ? fail(out.status, out.code, out.content) : c.json(out.body, out.status, { ...HEADERS, 'request-id': rid });
  };
}
for (const kind of ['cart', 'checkout'] as const) {
  const at = `${UCP_PATH}/${PATHS[kind]}`;
  ucp.post(at, session(kind, 'create'));
  ucp.get(`${at}/:id`, session(kind, 'read'));
  ucp.put(`${at}/:id`, session(kind, 'update'));
  ucp.post(`${at}/:id/cancel`, session(kind, 'cancel'));
}
ucp.post(`${UCP_PATH}/${PATHS.checkout}/:id/complete`, session('checkout', 'complete'));

export default ucp;
