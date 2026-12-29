// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { entryPath } from '../core/contentTypes';
import { shopLanguages, withLang } from '../i18n/index';
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { Address, AppEnv } from '../types';
import { flash, ipKey, recordFailure, tooManyAttempts } from '../lib/auth';
import { handleBtcpayWebhook } from '../lib/btcpayWebhook';
import { subscribe } from '../lib/newsletter';
import { eidx, openAddress, piiKeyId } from '../lib/pii';
import { localDevOrderIpLimit, skipTurnstile } from '../lib/devmode';
import { checkoutOpen } from '../lib/autoInvoice';
import { cleanLines, completeCheckout, isCheckoutToken, saveCheckout } from '../lib/checkouts';
import { clientIp, isEmail, now, str } from '../lib/util';
import { INDEX_CHECK } from '../core/store';
import { MAX_CART_BYTES } from '../core/addons';
import { claimIpSlot, placeOrder } from '../core/placeOrder';
import { getProducts, STOCK_KEY_RE } from '../core/catalog';
import { readOrderSummary } from '../core/orderSummary';
import { cleanHit, recordHit } from '../core/analytics';
import { shippingZones } from '../lib/shipping';
import { storeSearch } from './shop';
import { addressesOf } from '../lib/companies';
import { readShopStock } from '../core/stock';
import { getBtcRate } from '../lib/btcRate';
import { shopData } from '../views/shop';
import { MAX_QUERY, queryTerms } from '../core/search';
import { countryCode } from '../core/countries';
import { currentMarket, inMoney, parseSeenMarket, sameMarket, withMarket } from '../core/market.ts';
import { choice, choose, EVERYWHERE, viewOf } from '../lib/markets';
import { CURRENCY, productImageUrl } from '../core/catalog';
import { previewCart } from '../lib/cartPreview';
import { openSentCart } from '../lib/sentCart';
import { markOrdered } from '../lib/agentCheckout';

const api = new Hono<AppEnv>();

/** True when `url` is on this exact origin (a prefix match would also accept https://shop.example.com.evil.example). */
const sameOriginUrl = (url: string, origin: string) => { try { return new URL(url).origin === origin; } catch { return false; } };

// Unauthenticated per-IP budgets for endpoints that do D1 work per request:
// the analytics beacon writes rows, store search loads the catalog (and the
// BTC rate), and a code-less discount preview reads products and discounts.
// Without a budget, a script could spend the day's D1 rows — and checkout
// goes down with them — at line rate. Each accepted call claims one keyed
// throttle row (a keyed hash, never the IP; pruned after a day), the same
// claim as the per-IP order limit. The code-guessing throttle on previews
// (lib/routes: "discount" scope) is separate and stricter.
const BEACON_PER_MIN = 60;
const SEARCH_PER_MIN = 60;
const PREVIEW_PER_MIN = 60;
const CART_LINES_PER_MIN = 60;

/**
 * For the storefront checkout: who is signed in and their default shipping
 * details, so OrderForm can prefill. Same-origin only (cookie, no CORS).
 */
api.get('/me', async (c) => {
  c.header('cache-control', 'no-store');
  const cu = c.var.customer;
  if (!cu) return c.json({ signedIn: false });
  const a = await openAddress(await c.env.DB.prepare('SELECT * FROM cms_addresses WHERE customer_id = ? ORDER BY is_default DESC, created_at LIMIT 1')
    .bind(cu.id).first<Address>());
  return c.json({
    signedIn: true,
    email: cu.email,
    name: `${cu.first_name} ${cu.last_name}`.trim(),
    address: a ? { name: a.name, phone: a.phone, country: a.country, city: a.city, address: a.address, postalCode: a.postal_code } : null,
    // The addresses of the company they buy for (lib/companies.ts), the default first.
    companyAddresses: c.var.company ? (await addressesOf(c.env.DB, c.var.company.company.id)).map((x) => ({ label: x.label, name: x.name, phone: x.phone, country: x.country, city: x.city, address: x.address, postalCode: x.postal_code })) : [],
  });
});

/**
 * Checkout: the storefront POSTs the cart and buyer details here (JSON,
 * same origin). Prices come from store.config.ts, never the client; buyer
 * data is sealed before it touches the database. See core/placeOrder.ts.
 */
api.post('/orders', async (c) => {
  // No BTCPay connection yet (a new shop, or a saved one that can't be opened): no order is reserved, so no stock is held
  // for an invoice that can't be made. The checkout page says the same before the buyer fills it in.
  // With the invoice step off (staff approve by hand), no connection is needed to take the order request.
  if (!checkoutOpen(c.env)) return c.json({ error: 'payments_not_connected' }, 503);
  await shippingZones(c.env.DB, c.var.settings);
  const res = await placeOrder({
    request: c.req.raw,
    env: c.env,
    ctx: c.executionCtx,
    // Same rule as account forms (lib/auth.ts): no Turnstile secret is only allowed
    // on a local-dev request. A public host never skips, even when DEV=1.
    skipTurnstile: skipTurnstile(c.env, c.req.url, c.req.header('host')),
    // Tests only: wrangler.test.toml raises the per-IP cap (one IP places every test order).
    ipLimitPerHour: localDevOrderIpLimit(c.env, c.req.url, c.req.header('host')),
    customer: c.var.customer ? { id: c.var.customer.id, verified: !!c.var.customer.email_verified_at } : null,
    company: c.var.company?.company ?? null,
    markets: c.var.markets ?? null,
  });
  // The checkout this browser saved (Abandoned checkouts) is now an order.
  const token = c.req.header('x-bp-checkout');
  if (res.status === 201 && isCheckoutToken(token)) {
    const orderId = await res.clone().json().then((b: any) => (typeof b?.orderId === 'string' ? b.orderId : '')).catch(() => '');
    if (orderId) await completeCheckout(c.env.DB, token, orderId, now()).catch(() => console.warn('checkout completion failed'));
  }
  // Prepared by an AI assistant (lib/agentCheckout.ts): it may hear that the order was placed.
  const prepared = c.req.header('x-bp-agent');
  if (res.status === 201 && prepared) {
    const orderId = await res.clone().json().then((b: any) => (typeof b?.orderId === 'string' ? b.orderId : '')).catch(() => '');
    if (orderId) await markOrdered(c.env.DB, prepared, orderId).catch(() => console.warn('assistant checkout completion failed'));
  }
  return res;
});

/**
 * Abandoned checkouts (lib/checkouts.ts): the checkout page sends the cart and
 * the email once the email is valid, and again when the cart or details
 * change. Always 204, so the page learns nothing from it.
 */
api.post('/checkouts', async (c) => {
  if (!c.var.settings.abandoned_checkouts) return c.body(null, 204);
  if (!(c.req.header('content-type') || '').includes('application/json') || Number(c.req.header('content-length')) > MAX_CART_BYTES) return c.body(null, 204);
  if ((await claimIpSlot(c.env.DB, `ck:${clientIp(c)}`, 120, Date.now())) == null) return c.body(null, 204);
  const b: any = await c.req.json().catch(() => null);
  if (!b || !isCheckoutToken(b.token)) return c.body(null, 204);
  await saveCheckout(c.env, {
    token: b.token, email: str(b.email, 254), name: str(b.name, 200), country: str(b.country, 80),
    lines: cleanLines(b.lines), discountCode: str(b.discountCode, 220), customerId: c.var.customer?.id ?? null, at: now(),
  }).catch((e) => console.warn('checkout save failed', e instanceof Error ? e.name : 'Error'));
  return c.body(null, 204);
});

/**
 * Analytics beacon (core/analytics.ts): no cookies, no IP stored. Always 204,
 * so it tells a caller nothing; anything malformed or cross-site is dropped.
 */
api.post('/v', async (c) => {
  const origin = c.req.header('origin');
  const host = new URL(c.req.url).host;
  let sameSite = false;
  try { sameSite = !!origin && new URL(origin).host === host; } catch { /* malformed */ }
  if (!sameSite) return c.body(null, 204);
  if (!(await claimIpSlot(c.env.DB, await ipKey(c, 'beacon'), BEACON_PER_MIN, Date.now(), 60_000))) return c.body(null, 204);
  // Refuse oversized bodies before buffering them.
  if (Number(c.req.header('content-length')) > 2000) return c.body(null, 204);
  const text = await c.req.text().catch(() => '');
  if (text.length > 2000) return c.body(null, 204);
  let body: unknown;
  try { body = JSON.parse(text); } catch { return c.body(null, 204); }
  const hit = cleanHit(body, new URL(c.req.url).hostname);
  if (hit) {
    const cf = (c.req.raw as { cf?: { country?: string } }).cf;
    await recordHit(c.env.DB, hit, { ip: clientIp(c), ua: (c.req.header('user-agent') ?? '').slice(0, 400), country: cf?.country ?? null, now: Date.now() })
      .catch((e) => console.warn('analytics', e instanceof Error ? e.message : e));
  }
  return c.body(null, 204, { 'cache-control': 'no-store' });
});

/** Public order summary for the thank-you page: needs the one-time receipt token (?t=), shows no buyer data. */
/**
 * Cart and checkout: what the lines would cost after discounts (automatic
 * ones, plus the codes given: `codes`, or a single `code`). Each wrong code
 * counts against the visitor's IP, like a failed sign-in, so codes can't be
 * guessed in bulk.
 */
api.post('/discounts/preview', async (c) => {
  c.header('cache-control', 'no-store');
  if (Number(c.req.header('content-length')) > MAX_CART_BYTES) return c.json({ error: 'invalid' }, 400);
  if (!(await claimIpSlot(c.env.DB, await ipKey(c, 'preview'), PREVIEW_PER_MIN, Date.now(), 60_000))) {
    return c.json({ error: 'rate_limited', codeError: 'Too many tries. Wait a few minutes.' }, 429);
  }
  let body: any;
  try { body = await c.req.json(); } catch { return c.json({ error: 'invalid' }, 400); }
  // The delivery country decides the prices, as at checkout. A page that shows others loads the right ones first.
  // One typed by hand that is no country gets the prices for everywhere else, there and here.
  const typed = typeof body?.country === 'string' && !!body.country.trim();
  const market = c.var.markets ? (typed ? await viewOf(c.env.DB, choose(c.var.markets, countryCode(body.country))) : currentMarket()) : null;
  const seen = parseSeenMarket(body?.market);
  if (seen === 'bad') return c.json({ error: 'invalid' }, 400);
  if (seen !== undefined && !sameMarket(seen, market)) return c.json({ marketChanged: true });
  return withMarket(market, () => inMoney(market, () => previewCart(c, body, market)));
});

/**
 * The cart drawer shows on any page, but a page only knows its own products.
 * This returns the public price, name, image and stock of the active products
 * behind the given cart keys (`slug` or `slug:variant`), in the same shape as
 * the page's own #shop-data. Only what a visitor can already see; drafts and
 * archived products are left out.
 */
/** The shop's own text in the language of the page that asks (`?lang=`), when that language is on; as stored otherwise. */
const inAskedLang = <T>(c: Context<AppEnv>, fn: () => Promise<T>): Promise<T> => {
  const lang = shopLanguages(c.var.settings).others.find((l) => l === c.req.query('lang'));
  return lang ? withLang(lang, fn, lang, !c.var.settings.machine_translation_approval) : fn();
};

/**
 * A cart that a shop front of the owner's own sends along (core/storefrontApi.ts cartLink): the page /shop/cart/open
 * reads it from its address and asks here what of it can go in the browser's cart. Names, prices and plan labels are
 * the shop's; the lines are checked and priced again at every later step, as always.
 */
api.post('/cart/open', (c) => openSentCart(c));

api.get('/cart-lines', async (c) => {
  c.header('cache-control', 'no-store');
  const keys = [...new Set((c.req.query('keys') ?? '').split(',').filter((k) => STOCK_KEY_RE.test(k)))].slice(0, 20);
  if (!keys.length) return c.json(shopData([], {}, null));
  if (!(await claimIpSlot(c.env.DB, await ipKey(c, 'cartlines'), CART_LINES_PER_MIN, Date.now(), 60_000))) return c.json({ error: 'rate_limited' }, 429);
  // The market a page shows: by its id, or by the delivery country just picked at checkout.
  const country = c.req.query('country')?.trim() ? countryCode(c.req.query('country')) ?? EVERYWHERE : null, id = Number(c.req.query('market') ?? NaN), all = c.var.markets?.all ?? [];
  const market = !c.var.markets ? null : country ? await viewOf(c.env.DB, choose(c.var.markets, country))
    : c.req.query('market') === '0' ? null : all.some((m) => m.id === id) ? await viewOf(c.env.DB, choice(c.var.markets, all.find((m) => m.id === id)!)) : currentMarket();
  return withMarket(market, () => cartLinesFor(c, keys));
});
async function cartLinesFor(c: Context<AppEnv>, keys: string[]): Promise<Response> {
  const products = [...(await inAskedLang(c, () => getProducts(c.env.DB, keys))).values()].filter((p) => p.status === 'active');
  const [stock, rate] = await Promise.all([
    readShopStock(c.env.DB, products),
    getBtcRate((p) => { try { c.executionCtx.waitUntil(p); } catch { /* no ctx in tests */ } }),
  ]);
  return c.json(shopData(products, stock.bySlug, rate, stock.backorder));
}

/**
 * Store search as JSON, for a storefront hosted elsewhere (or a search-as-you-
 * type box). Same rules as /search: only what visitors can already see.
 */
api.get('/search', async (c) => {
  const q = (c.req.query('q') ?? '').slice(0, MAX_QUERY);
  const limit = Math.min(50, Math.max(1, Number(c.req.query('limit')) || 20));
  if (!queryTerms(q).length) return c.json({ q, products: [], collections: [], pages: [], articles: [], entries: [] });
  if (!(await claimIpSlot(c.env.DB, await ipKey(c, 'search'), SEARCH_PER_MIN, Date.now(), 60_000))) return c.json({ error: 'rate_limited' }, 429);
  const { d, r } = await storeSearch(c, q);
  return c.json({
    q,
    products: r.products.slice(0, limit).map((p) => ({
      slug: p.slug, name: p.name, url: `/shop/${p.slug}`, image: p.image ? productImageUrl(p.image) : null,
      minPriceCents: p.minPriceCents, maxPriceCents: p.maxPriceCents, currency: CURRENCY,
      available: (d.stock[p.slug] ?? 1) > 0 || !!d.backorder[p.slug],
    })),
    collections: r.collections.slice(0, limit).map((x) => ({ handle: x.handle, title: x.title, url: `/collections/${x.handle}` })),
    pages: r.pages.slice(0, limit).map((x) => ({ handle: x.handle, title: x.title, url: `/pages/${x.handle}` })),
    articles: r.articles.slice(0, limit).map((x) => ({ blog: x.blog, handle: x.handle, title: x.title, url: `/blogs/${x.blog}/${x.handle}`, publishedAt: x.publishedAt })),
    entries: r.entries.slice(0, limit).map((x) => ({ type: x.type, typeName: x.of.name, handle: x.handle, title: x.title, url: entryPath(x.type, x.handle) })),
  }, 200, { 'cache-control': 'no-store' });
});

api.get('/orders/:id/summary', (c) => inAskedLang(c, () => readOrderSummary(c.env.DB, c.req.param('id'), c.req.query('t') ?? '')));

/** Key fingerprints: lets you confirm every sealing service uses the same keys. No key material. */
api.get('/pii-check', async (c) => {
  c.header('cache-control', 'no-store');
  return c.json({ seal: piiKeyId(), index: (await eidx(INDEX_CHECK)).slice(0, 12) });
});

/** Newsletter signup (form post from the account footer, or JSON from the storefront). Double opt-in. */
api.post('/newsletter', async (c) => {
  const isJson = (c.req.header('content-type') || '').includes('application/json');
  const body: any = isJson ? await c.req.json().catch(() => ({})) : await c.req.parseBody();
  const email = str(body.email, 254).toLowerCase();
  const cu = c.var.customer;
  // Per-IP and per-address throttle (shared login-attempt table, "nl" scope).
  if (isEmail(email) && (await tooManyAttempts(c, 'nl', email))) {
    if (isJson) return c.json({ error: 'rate_limited' }, 429);
    flash(c, 'err', 'Too many attempts — try again in 15 minutes.');
    return c.redirect('/account', 303);
  }
  if (isEmail(email)) await recordFailure(c, 'nl', email);
  const ok = isEmail(email);
  // An email signup section can tag its sign-ups (theme setting "Tag sign-ups as"), e.g. a waitlist.
  const tag = typeof body.tag === 'string' && /^[a-z0-9-]{1,24}$/.test(body.tag) ? body.tag : '';
  const r = ok ? await subscribe(c.env, c.var.settings, email, tag ? `form:${tag}` : 'form', !!(cu?.email_verified_at && cu.email.toLowerCase() === email)) : null;
  if (isJson) return ok ? c.json({ ok: true, status: r }) : c.json({ error: 'invalid_email' }, 400);
  flash(c, ok ? 'ok' : 'err', !ok ? 'Please enter a valid email.' : r === 'pending' ? 'Almost done — check your inbox to confirm.' : 'You’re subscribed.');
  const ref = c.req.header('referer');
  return c.redirect(ref && sameOriginUrl(ref, new URL(c.req.url).origin) ? ref : '/account', 303);
});

/**
 * BTCPay webhook. The body only says WHICH invoice changed; the state always
 * comes from a fresh GET to BTCPay, so forged/replayed deliveries can't mark
 * anything paid.
 */
export const btcpayWebhook = async (c: Context<AppEnv>) => {
  const raw = await c.req.arrayBuffer();
  return handleBtcpayWebhook({ env: c.env, settings: c.var.settings, raw, signature: c.req.header('btcpay-sig') });
};

export default api;
