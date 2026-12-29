// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { runRules } from './lib/rules';
import { Hono, type Context } from 'hono';
import { policyLinks } from './core/content';
import type { AppEnv, Env, OrderView } from './types';
import { loadCompany, loadCustomer, loadFlash, sameOrigin } from './lib/auth';
import { sendCampaignBatch } from './lib/newsletter';
import { runBalances } from './lib/balances';
import { runTerms } from './lib/terms';
import { refreshChanges } from './lib/orderEdits';
import { retryAutoInvoices, releaseInvoicesPastGrace } from './lib/autoInvoice';
import { fillBackorders } from './lib/backorders';
import { ORDER_SELECT, refreshFromBtcpay } from './lib/orders';
import { loadSettings } from './lib/settings';
import { refreshTracking } from './lib/tracking';
import { PROVIDERS } from './lib/carriers';
import { RETENTION_CRON, runRetention } from './lib/retention';
import { initPii, openOrders, piiFailure } from './lib/pii';
import { sealBacklog } from './lib/backlog';
import { backgroundDevMode, devFlagOn, isLocalDev, noteDevRequest, runtimeConfigError } from './lib/devmode';
import { setLocalRateSource } from './lib/btcRate';
import { now } from './lib/util';
import { StoreLayout } from './views/ui';
import { renderAccountPage } from './views/shell';
import { withCatalog } from './core/catalogView';
import { catalogView } from './lib/catalogs';
import companyAccount from './routes/companyAccount';
import account from './routes/account';
import admin from './routes/admin';
import api, { btcpayWebhook } from './routes/api';
import shop from './routes/shop';
import { publishDueProducts, seedCatalog } from './core/catalog';
import { IMAGE_ORIGINS, SHOP_URL, STORE_DESCRIPTION } from './core/store';
import { loadLiveTheme } from './theme/store';
import { localizeTheme } from './theme/texts';
import { previewOf, setPreviewApp } from './theme/preview';

import { CSP, withFormTargets } from './lib/csp';
import { withSecrets } from './lib/secrets';
import { withShopAddress } from './lib/setupAfterDeploy';
import { STORE_CSS_URL, stylesheet } from './views/assets';
import { sendOrderEmails } from './lib/orderEmails';
import { runSubscriptions } from './lib/subscriptions';
import { issuePendingGiftCards } from './lib/giftcards';
import { runPos } from './lib/posPaid';
import { click, resendWebhook, runAutomations } from './lib/email';
import { sendReviewRequests } from './lib/reviews';
import { sendScheduledReport } from './lib/reportEmail';
import { deliverDueWebhooks } from './lib/webhooks';
import { renewApps } from './lib/apps';
import { checkWithdrawn } from './lib/directory';
import { findRedirect } from './core/redirects';
import { storefrontLock, upgradeStorefrontPassword } from './lib/storefrontLock';
import { storeSuspended, suspendedStore } from './lib/managed';
import ucp, { isUcpCall } from './routes/ucp';
import storefrontApi from './routes/storefrontApi';
import { STOREFRONT_API } from './core/storefrontApi';
import productFeed, { isFeedCall } from './routes/productFeed';
import adminApi from './routes/adminApi';
import { API_BASE } from './lib/apiTokens';
import { htmlCache } from './lib/htmlCache';
import { shopLanguages, t, withLang, type Lang } from './i18n/index.ts';
import { alternates, listedInLanguages, localizable, localizeAbsolute, localizeHref, prefixFor, splitLangPath, switcherHtml } from './i18n/routing.ts';
import { localizeHtml } from './i18n/rewrite.ts';
import { escapeHtml } from './core/markdown';
import { rateFreshUntil } from './lib/btcRate';
import { inMoney, withMarket } from './core/market.ts';
import { baseOf, choice, choose, EVERYWHERE, liveMarkets, marketAlternates, siteAt, viewOf } from './lib/markets';
import { setMarketHosts } from './core/turnstile';
import { refreshFx, setLocalFxSource } from './lib/fx';
import marketRoute, { chosenCountry, marketSwitcher } from './routes/market';
import { visitorCountry } from './lib/util';

// Serves the whole shop host: storefront (/, /shop…), /account*, /admin*,
// /api/cms/*. Static files in public/ are served before the Worker runs.
const app = new Hono<AppEnv>();

// Stylesheets (views/assets.ts). Registered first: no settings, session or theme work is needed to serve them.
// Speculation Rules: when a shopper hovers or starts to tap a storefront link, the browser fetches that page ahead of
// time (prefetch only: nothing runs until the click). Never for the cart, checkout, account, admin or API.
const SPECULATION = JSON.stringify({ prefetch: [{ where: { and: [{ href_matches: '/*' }, { not: { href_matches: ['/admin*', '/account*', '/api/*', '/shop/cart*', '/shop/checkout*', '/*\\?*'] } }] }, eagerness: 'moderate' }] });
app.get('/speculationrules.json', (c) => c.body(SPECULATION, 200, { 'content-type': 'application/speculationrules+json', 'cache-control': 'public, max-age=86400', 'x-content-type-options': 'nosniff' }));

app.get('/css/:file', (c) => {
  const body = stylesheet(c.req.path);
  if (body === null) return c.text('Not found', 404, { 'cache-control': 'no-store' });
  return c.body(body, 200, { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' });
});

// No customer-data keys = no service: nothing may read or write customer
// data in the clear (lib/pii.ts). Example secrets and a missing production
// config refuse first (lib/devmode.ts), before any of that runs.
app.use('*', async (c, next) => {
  const local = isLocalDev(c.env, c.req.url, c.req.header('host'));
  let blocked: string | null;
  try {
    // The check reads the Worker's own config. Saved values are laid over it afterwards: a saved BTCPay value that cannot
    // be opened reads as "not connected" (checkout stops), and must not take the whole shop, admin included, offline.
    blocked = await runtimeConfigError(c.env, local);
  } catch {
    console.error('configuration check failed');
    return c.text('Refusing to serve: configuration check failed.', 503);
  }
  // Record the host even when this request is refused, so one public request
  // keeps cron from treating the isolate as local dev afterwards.
  noteDevRequest(c.env, c.req.url, c.req.header('host'));
  // Tests only: a local-dev request may read the BTC rate from the mock server instead of mempool.space.
  setLocalRateSource(local ? c.env.BTC_RATE_URL ?? null : null);
  setLocalFxSource(local ? c.env.FX_RATE_URL ?? null : null);
  if (blocked) {
    console.error(blocked);
    c.header('cache-control', 'no-store');
    c.header('x-content-type-options', 'nosniff');
    return c.text(blocked, 503);
  }
  if (!(await initPii(c.env))) {
    console.error('customer-data keys:', piiFailure());
    return c.text('Temporarily unavailable.', 503);
  }
  // Keys saved in Settings lay over the Worker's variables (lib/secrets.ts).
  c.env = await withShopAddress(await withSecrets(c.env));
  c.set('settings', await loadSettings(c.env.DB));
  // Once per isolate: the first call copies store.config.ts into D1, later calls await that same promise (core/catalog.ts).
  await seedCatalog(c.env.DB);
  await next();
});

// Every visitor sees the public shop, see below. The admin, its API and payment notices work with all products.
const BACK_ROOM = /^\/(?:admin|api\/admin|api\/cms\/btcpay|api\/cms\/email)(?:\/|$)/;
// The market of this visitor: on the address of a market, that one; else the country in a link (the product feed's), the
// one they picked, or the one they connect from. Only what a cached page's key needs; its own prices are read further
// down, for pages that are rendered. Not for the feed, the Storefront API or the agent catalog, which say themselves whose prices they give.
const NO_MARKET = /^\/(?:ucp|api\/storefront|\.well-known|health|media|css|email|download|product-feed\.xml|speculationrules\.json)(?:\/|$)/;
/** Only at the shop's own address: Cloudflare Access and passkeys are set up for that one. */
const HOME_ONLY = /^\/(?:admin|api\/admin|api\/storefront|ucp|\.well-known)(?:\/|$)/;
app.use('*', async (c, next) => {
  if (!c.var.settings.markets_on) { setMarketHosts([]); return next(); }
  if (previewOf(c.req.raw)) return next();
  const url = new URL(c.req.url), away = url.hostname !== new URL(SHOP_URL).hostname, apart = BACK_ROOM.test(c.req.path) || NO_MARKET.test(c.req.path);
  if (apart && !away) return next();
  const live = await liveMarkets(c.env.DB), site = siteAt(live, url.hostname, c.var.settings);
  if (site.home && HOME_ONLY.test(c.req.path)) return c.text('Not found', 404, { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  if (apart) return next();
  const reading = c.req.method === 'GET' || c.req.method === 'HEAD', asked = reading && !c.req.path.startsWith('/api/') ? url.searchParams.get('country') : null;
  const linked = asked === EVERYWHERE ? EVERYWHERE : asked && /^[A-Z]{2}$/.test(asked) ? asked : null;
  const country = [linked, chosenCountry(c), visitorCountry(c)].find((x) => x && (!site.home || site.home.countries.includes(x))) ?? site.home?.countries[0] ?? null;
  c.set('markets', live);
  c.set('site', site);
  c.set('country', country);
  c.set('market', site.home ? choice(live, site.home) : choose(live, country));
  setMarketHosts(live.all.flatMap((m) => (m.domain ? [m.domain] : [])));
  await next();
});

// Storefront language (i18n/, docs/i18n.md). The fetch handler below took any /<code>/ prefix off the URL before
// routing, so every route keeps its plain path; here the prefix is checked against the shop's languages, t() and the
// formatters get the page language for the rest of the request, and a page in another language than the default is
// rewritten (links, canonical, hreflang, switcher). The admin, API, webhooks, media, the agent catalog and the product feed stay out of it.
/** This page in every language, and at the address of every market that has one: for search engines (hreflang). */
const pagesElsewhere = (c: Context<AppEnv>, path: string) => {
  const { def, others } = shopLanguages(c.var.settings);
  return [...alternates(SHOP_URL, path, def, others), ...(c.var.markets ? marketAlternates(c.var.markets, path, c.var.settings) : [])];
};
const BACK_OFFICE = /^\/(?:admin|api|health|ucp|\.well-known|email|media|download|css|speculationrules\.json|product-feed\.xml)(?:\/|$)/;
app.use('*', async (c, next) => {
  const asked = prefixedLang.get(c.req.raw) ?? null;
  const path = c.req.path;
  // On the address of a market: its language has no prefix. The stored text is in the shop's own default language.
  const { def, others } = c.var.site ?? shopLanguages(c.var.settings), stored = shopLanguages(c.var.settings).def;
  if (asked) {
    const search = new URL(c.req.url).search;
    if (asked === def && localizable(path) && c.req.method === 'GET') return c.redirect(path + search, 301);
    // Not a page in a language that is on (/de/… on a shop without German, /fr/admin): route the address as it was
    // typed, so the redirects manager (a link from a previous shop) and the usual 404 page still answer it.
    if (asked === def || !others.includes(asked) || !localizable(path)) {
      // Only reads are routed again: the body of anything else already moved into the unprefixed request, and no
      // form posts to a language that is off. A plain 404, before any route runs.
      if (c.req.method !== 'GET' && c.req.method !== 'HEAD') return c.text('Not found', 404, { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      let ctx: typeof c.executionCtx | undefined;
      try { ctx = c.executionCtx; } catch { /* none in some test runners */ }
      return app.fetch(originalOf.get(c.req.raw) ?? c.req.raw, c.env, ctx);
    }
  }
  if (!asked && BACK_OFFICE.test(path)) return next();
  const lang = asked ?? def;
  c.set('lang', lang);
  // Content translations (core/translations.ts) only on pages that are read: a POST under a prefix (account and
  // subscription actions, review forms) builds orders and emails from the stored text, never a translation.
  const reading = c.req.method === 'GET' || c.req.method === 'HEAD';
  await withLang(lang, () => next(), lang !== stored && reading ? lang : null, !c.var.settings.machine_translation_approval);
  if (!asked && !others.length && !c.var.markets) return;
  const prefix = prefixFor(lang, def);
  const res = c.res;
  const loc = res.headers.get('location');
  if (prefix && loc && res.status >= 300 && res.status < 400) {
    const origin = new URL(c.req.url).origin;
    const to = loc.startsWith('/') ? localizeHref(loc, prefix) : localizeAbsolute(localizeAbsolute(loc, origin, prefix), c.var.site?.base ?? SHOP_URL, prefix);
    // In place: Hono's c.res setter copies the old response's headers over a new one, Location included.
    if (to !== loc) {
      try { res.headers.set('location', to); } catch { const h = new Headers(res.headers); h.set('location', to); c.res = undefined as unknown as Response; c.res = new Response(res.body, { status: res.status, headers: h }); }
    }
    return;
  }
  if (c.req.method !== 'GET' || !(res.headers.get('content-type') ?? '').startsWith('text/html')) return;
  // Pages write canonical links from the shop's configured address (core/store.ts), so alternates use it too.
  const base = c.var.site?.base ?? SHOP_URL;
  const multi = others.length > 0;
  const head = (multi || c.var.markets?.all.some((m) => m.domain)) && res.status === 200 && listedInLanguages(path)
    ? pagesElsewhere(c, path).map((a) => `<link rel="alternate" hreflang="${a.lang}" href="${escapeHtml(a.href)}">`).join('')
    : '';
  const switcher = multi && c.var.settings.language_switcher && !c.var.themeEditor
    // Only a storefront path links to itself in each language. Any other address (a 404 for //host or /\host, which
    // browsers read as another site) links to each language's home page instead.
    ? switcherHtml(lang, def, others, localizable(path) ? path + new URL(c.req.url).search : '/', t('Language', undefined, lang))
    : '';
  // Where to deliver, which decides the prices and the currency (core/market.ts).
  const back = localizable(path) ? localizeHref(path + new URL(c.req.url).search, prefix) : '/';
  const country = c.var.markets && !c.var.themeEditor && !path.startsWith('/account') ? marketSwitcher(c.var.markets.all, c.var.country ?? null, back, lang) : '';
  if (!prefix && !head && !switcher && !country) return;
  // The picker can lead to another market's address, or back to the shop's.
  const csp = res.headers.get('content-security-policy'), away = c.var.markets ? [...new Set([SHOP_URL, ...c.var.markets.all.map(baseOf)])].filter((x) => x !== base) : [];
  if (country && csp && away.length) res.headers.set('content-security-policy', withFormTargets(csp, away));
  c.res = localizeHtml(res, { prefix, origin: base, head, switcher: country + switcher });
});

// Every visitor sees the public shop: products for companies only are not there (core/catalogView.ts). That includes
// the feed, the agent catalog and the sitemap. The admin, its API and payment notices work with all products.
app.use('*', (c, next) => (BACK_ROOM.test(c.req.path) ? next() : withCatalog(null, () => next())));

// Storefront HTML caching, off by default (lib/htmlCache.ts, docs/html-caching.md). After the settings, before the
// theme and every page's own reads, so a cached page costs only the configuration and settings reads above. It wraps
// everything registered below, so the copy it stores carries their headers.
app.use('*', htmlCache({
  cache: () => (globalThis as { caches?: { default?: Cache } }).caches?.default,
  // The language is part of the key: /fr/shop and /shop share a path once the prefix is taken off. So are the market and its rate.
  build: (c) => `${STORE_CSS_URL}:${c.env.CORE_VERSION ?? ''}:${c.var.lang ?? ''}${c.var.market ? `:${c.var.market.market.id}:${c.var.market.rate}` : ''}`,
  suspended: (c) => storeSuspended(c.env),
  editor: (c) => !!previewOf(c.req.raw),
  rateFreshUntil: () => rateFreshUntil(),
}));

app.use('*', async (c, next) => {
  // Storefront pages render with the live theme, or with the editor's theme
  // when the admin's theme editor renders them as a preview (routes/admin/theme.tsx).
  const preview = previewOf(c.req.raw);
  c.set('themeEditor', !!preview);
  c.set('storeDescription', STORE_DESCRIPTION);
  if (preview) c.set('theme', preview.theme);
  else if (!(/^\/(admin|api|health)(\/|$)/.test(c.req.path) || isUcpCall(c.req.method, c.req.path) || isFeedCall(c.req.method, c.req.path))) {
    const own = await localizeTheme(c.env.DB, await loadLiveTheme(c.env.DB, c.var.settings), STORE_DESCRIPTION);
    c.set('theme', own.theme);
    c.set('storeDescription', own.description);
  }
  c.set('policies', preview || !(/^\/(admin|api|health)(\/|$)/.test(c.req.path) || isUcpCall(c.req.method, c.req.path) || isFeedCall(c.req.method, c.req.path)) ? await policyLinks(c.env.DB) : []);
  await next();
});

// Health check for whoever runs this store (managed hosting): the database answers, and whether the store is suspended.
// After the configuration check above, so a store that cannot serve reports that too (503). Nothing private in it.
app.get('/health', async (c) => {
  const headers = { 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow', 'x-content-type-options': 'nosniff' };
  try {
    await c.env.DB.prepare('SELECT 1').first();
  } catch {
    return c.json({ ok: false }, 503, headers);
  }
  return c.json({ ok: true, suspended: storeSuspended(c.env), version: c.env.CORE_VERSION ?? null }, 200, headers);
});

// Server-to-server, HMAC-signed: no cookies, no origin check.
app.post('/api/cms/btcpay/webhook', btcpayWebhook);
// Resend's bounce and complaint events: signed, so no same-origin check (lib/email.ts).
app.post('/api/cms/email/webhook', (c) => resendWebhook(c.env, c.req.raw));
// Bitpify Email click counter: counts the click on that link, never who clicked.
app.get('/email/:kind{[ca]}/:owner/:id', async (c) => {
  const owner = `${c.req.param('kind')}:${c.req.param('owner')}`.slice(0, 80);
  const to = await click(c.env, owner, Number(c.req.param('id')));
  return c.redirect(to, 302);
});

// UCP catalog for AI shopping agents (routes/ucp.ts): server-to-server, read-only, no cookies, so no origin check.
// It answers 404 while off or password protected and 503 while suspended, itself.
app.route('/', ucp);
// The product feed for shopping services (routes/productFeed.ts): public and read-only, closed the same way.
app.route('/', productFeed);

// The admin API (routes/adminApi.ts, docs/api.md): bearer tokens only, no cookies, so no origin check either. It
// answers 404 while off, and every request under it ends there.
app.route(API_BASE, adminApi);
// The Storefront API (routes/storefrontApi.ts): for a shop front on another address. No cookies either; it checks the caller's address itself.
app.route(STOREFRONT_API, storefrontApi);

app.use('*', sameOrigin);
// Online store password (Online store → Preferences). After the webhooks and email links above, which stay open.
// A suspended store (STORE_SUSPENDED=1) is closed to visitors; the admin, the webhooks above and paid downloads stay open.
app.use('*', suspendedStore);
app.use('*', storefrontLock);
app.use('*', loadFlash);
app.use('*', loadCustomer);
app.use('*', loadCompany);
// A buyer of a company with a catalog sees its products and prices from here on (core/catalogView.ts). The admin sees everything.
app.use('*', (c, next) => (c.var.company?.company.catalogId && !BACK_ROOM.test(c.req.path)
  ? catalogView(c.env.DB, c.var.company.company.catalogId).then((view) => withCatalog(view, () => next()))
  : next()));
// The prices of the visitor's market (core/market.ts). What they read is in its currency too, except in the account and
// on an order, where each order shows in the currency it was placed in. The API answers in store cents.
app.use('*', async (c, next) => {
  if (!c.var.market) return next();
  const view = await viewOf(c.env.DB, c.var.market);
  const page = (c.req.method === 'GET' || c.req.method === 'HEAD') && !/^\/(?:account|api)(?:\/|$)/.test(c.req.path);
  await withMarket(view, () => (page ? inMoney(view, () => next()) : next()));
});
// Webhook events queued by a payment notice or an admin action go out right away instead of waiting for the next cron minute.
app.use('*', async (c, next) => {
  await next();
  if (c.req.method === 'POST' && (c.req.path === '/api/cms/btcpay/webhook' || c.req.path.startsWith('/admin/'))) {
    try { c.executionCtx.waitUntil(deliverDueWebhooks(c.env).catch(() => {})); } catch { /* no ctx in tests */ }
  }
});
app.use('*', async (c, next) => {
  await next();
  c.header('x-content-type-options', 'nosniff');
  if (/^\/(admin|account|api)(\/|$)/.test(c.req.path)) c.header('x-robots-tag', 'noindex, nofollow');
  else if (c.req.method === 'GET' && (c.res.headers.get('content-type') ?? '').startsWith('text/html')) c.header('speculation-rules', '"/speculationrules.json"');
  if (!c.res.headers.get('referrer-policy')) c.header('referrer-policy', 'same-origin');
  c.header('permissions-policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  if (!c.res.headers.get('content-security-policy')) c.header('content-security-policy', CSP);
  c.header('strict-transport-security', 'max-age=31536000');
  c.header('cross-origin-opener-policy', 'same-origin');
  if (!c.res.headers.get('x-frame-options')) c.header('x-frame-options', 'DENY');
  if (!c.res.headers.get('cache-control')) c.header('cache-control', 'no-store');
});

app.route('/api/cms', api);
app.route('/admin', admin);
app.route('/', account);
app.route('/', companyAccount);
app.route('/', marketRoute);
app.route('/', shop);

app.notFound(async (c) => {
  if ((c.req.method === 'GET' || c.req.method === 'HEAD') && !c.req.path.startsWith('/admin')) {
    const hit = await findRedirect(c.env.DB, c.req.path).catch(() => null);
    if (hit) return c.redirect(hit.to, hit.status);
  }
  if (c.req.path.startsWith('/api/')) return c.json({ error: 'not_found' }, 404);
  if (c.req.path.startsWith('/account')) {
    return renderAccountPage(c, {
      title: t('Not found'),
      body: <div class="page-narrow card empty"><b>{t('Page not found')}</b><a href="/account">{t('Back to your account →')}</a></div>,
      status: 404,
    });
  }
  return c.html(
    <StoreLayout policies={c.var.policies} title={t('Not found')} settings={c.var.settings} customer={c.var.customer ?? null} theme={c.var.theme ?? await loadLiveTheme(c.env.DB, c.var.settings)} editor={c.var.themeEditor}>
      <div class="section narrow card empty"><b>{t('Page not found')}</b><a href="/shop">{t('Back to the shop →')}</a></div>
    </StoreLayout>,
    404,
  );
});

app.onError((err, c) => {
  console.error(err);
  return c.text('Something went wrong. Please try again.', 500);
});

// ── Cron (every minute) ──────────────────────────────────────────────────
async function scheduled(ev: ScheduledController, env: Env) {
  let blocked: string | null;
  try {
    blocked = await runtimeConfigError(env, backgroundDevMode(env));
  } catch {
    console.error('cron skipped: configuration check failed');
    return;
  }
  if (blocked) { console.error('cron skipped:', blocked); return; }
  if (!(await initPii(env))) { console.error('cron skipped, customer-data keys:', piiFailure()); return; }
  env = await withShopAddress(await withSecrets(env));
  const s = await loadSettings(env.DB);
  // Hourly retention has its own trigger (wrangler.toml), so it never shares
  // a run with the every-minute payment and newsletter work.
  if (ev.cron === RETENTION_CRON) {
    const done = await runRetention(env, s);
    if (Object.values(done).some((n) => n > 0)) console.log('retention', JSON.stringify(done));
    return;
  }
  const minute = new Date(ev.scheduledTime).getUTCMinutes();
  const t = now();

  const sealed = await sealBacklog(env).catch((e) => { console.error('seal backlog', e); return null; });
  if (sealed && Object.values(sealed).some((n) => n > 0)) console.log('sealed', JSON.stringify(sealed));
  // A store password saved in plain text before 1.6.0 is replaced by its hash (once; one read a minute afterwards).
  await upgradeStorefrontPassword(env.DB, env.PASSWORD_PEPPER).catch(() => console.error('store password upgrade failed'));

  // Products scheduled to go on sale (core/schedule.ts).
  const live = await publishDueProducts(env.DB, t).catch((e) => { console.error('scheduled products', e instanceof Error ? e.name : 'Error'); return []; });
  if (live.length) console.log('products went live', live.length);

  // A suspended store sends no marketing, no review requests and starts no subscription orders; payments, webhooks and mail for orders already placed go on.
  const suspended = storeSuspended(env);
  if (!suspended) await sendCampaignBatch(env, s).catch((e) => console.error('campaign', e));
  if (!suspended) await runAutomations(env, s, now()).catch((e) => console.error('email automations', e instanceof Error ? e.name : 'Error'));
  // Review requests (lib/reviews.ts), every 15 minutes: a few days late or early doesn't matter, and it stays out of most runs.
  if (!suspended && minute % 15 === 7) {
    const rq = await sendReviewRequests(env, s).catch((e) => { console.error('review requests', e instanceof Error ? e.name : 'Error'); return null; });
    if (rq && rq.sent + rq.failed > 0) console.log('review requests', JSON.stringify(rq));
  }

  // The scheduled report email (lib/reportEmail.ts), every 10 minutes: off unless the owner turned it on.
  if (!suspended && minute % 10 === 3) await sendScheduledReport(env, s, t).catch((e) => console.error('report email', e instanceof Error ? e.name : 'Error'));

  // Missed-webhook self-heal: each open invoice re-checked at most every 4 min. An invoice held for the owner's
  // decision is checked for as long as it is held (the hold can outlast the three days).
  const { results: open } = await env.DB.prepare(
    `${ORDER_SELECT} WHERE o.status = 'awaiting_payment' AND m.btcpay_invoice_id IS NOT NULL
       AND (m.invoice_checked_at IS NULL OR m.invoice_checked_at < ?) AND (m.updated_at > ? OR (m.invoice_hold = 'pending' AND m.invoice_status = 'New' AND COALESCE(m.flag, '') <> 'needs_attention')) ORDER BY m.invoice_checked_at LIMIT 25`,
  ).bind(t - 4 * 60_000, t - 3 * 86400_000).all<OrderView>();
  for (const o of await openOrders(open)) await refreshFromBtcpay(env, s, o, 0);

  // Invoices for the difference of a changed paid order (lib/orderEdits.ts), the same way.
  await refreshChanges(env, s).catch((e) => console.error('order changes', e instanceof Error ? e.name : 'Error'));

  // The rest of pre-orders paid with a deposit (lib/balances.ts): missed webhooks and reminders.
  await runBalances(env, s, t).catch((e) => console.error('balances', e instanceof Error ? e.name : 'Error'));
  await runTerms(env, s, t).catch((e) => console.error('payment terms', e instanceof Error ? e.name : 'Error'));

  // Checkout invoices that BTCPay refused, then stock whose expiry grace has elapsed.
  await retryAutoInvoices(env, s).catch((e) => console.error('invoice retry', e instanceof Error ? e.name : 'Error'));
  const released = await releaseInvoicesPastGrace(env, t).catch((e) => {
    console.error('stock release', e instanceof Error ? e.name : 'Error');
    return 0;
  });
  if (released > 0) console.log('released stock for expired invoices', released);
  // Stock freed by cancellations, returns or expiry goes to backorders that wait for it.
  await fillBackorders(env.DB).catch((e) => console.error('backorders', e instanceof Error ? e.name : 'Error'));
  await runPos(env, s, t).catch((e) => console.error('point of sale', e instanceof Error ? e.name : 'Error'));
  await issuePendingGiftCards(env, s).catch((e) => console.error('gift cards', e instanceof Error ? e.name : 'Error'));
  if (!suspended) await runSubscriptions(env, s, t).catch((e) => console.error('subscriptions', e instanceof Error ? e.name : 'Error'));
  await runRules(env, s, t).catch((e) => console.error('rules', e instanceof Error ? e.name : 'Error'));
  await deliverDueWebhooks(env).catch((e) => console.error('webhooks', e instanceof Error ? e.name : 'Error'));
  if (minute === 37 && new Date(t).getUTCHours() === 4) await checkWithdrawn(env, { local: devFlagOn(env), now: t }).catch((e) => console.error('directory', e instanceof Error ? e.name : 'Error'));
  if (minute === 7) await renewApps(env, t).catch((e) => console.error('apps', e instanceof Error ? e.name : 'Error'));
  if (minute % 5 === 0) await sendOrderEmails(env, s, t).catch((e) => console.error('order emails', e instanceof Error ? e.name : 'Error'));

  // Exchange rates for markets: the bank publishes once a day, asked again every few hours (lib/fx.ts).
  if (s.markets_on && minute % 30 === 11) await refreshFx(env.DB, t).catch((e) => console.error('exchange rates', e instanceof Error ? e.name : 'Error'));

  if (minute % 30 === 0) {
    // Live tracking, one carrier at a time so each keeps its own quota and spacing.
    for (const p of Object.values(PROVIDERS)) {
      if (!p.configured(env)) continue;
      const { results } = await env.DB.prepare(
        `${ORDER_SELECT} WHERE o.status = 'shipped' AND m.tracking_carrier = ? AND m.tracking_number != ''
           AND m.delivered_at IS NULL AND (m.tracking_checked_at IS NULL OR m.tracking_checked_at < ?)
         ORDER BY m.tracking_checked_at IS NOT NULL, m.tracking_checked_at LIMIT ?`,
      ).bind(p.id, t - Math.max(3 * 3600_000, p.minAgeMs), Math.min(100, p.maxPerRun)).all<OrderView>();
      if (results.length) await refreshTracking(env, await openOrders(results));
    }
  }

  if (minute === 17) {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM cms_sessions WHERE expires_at < ?').bind(t),
      env.DB.prepare('DELETE FROM cms_tokens WHERE expires_at < ?').bind(t - 86400_000),
      env.DB.prepare('DELETE FROM cms_login_attempts WHERE at < ?').bind(t - 86400_000),
      env.DB.prepare('DELETE FROM cms_webhook_deliveries WHERE received_at < ?').bind(t - 30 * 86400_000),
    ]);
  }
}

setPreviewApp(app);

// /<code>/… → the same route without the prefix; the language travels with the new request (checked in the middleware above).
const prefixedLang = new WeakMap<Request, Lang>();
const originalOf = new WeakMap<Request, Request>();
function fetchWithLang(req: Request, env: Env, ctx: ExecutionContext) {
  const url = new URL(req.url);
  const split = splitLangPath(url.pathname);
  if (!split) return app.fetch(req, env, ctx);
  url.pathname = split.rest;
  const inner = new Request(url, req);
  prefixedLang.set(inner, split.lang);
  originalOf.set(inner, req);
  return app.fetch(inner, env, ctx);
}

export default {
  fetch: fetchWithLang,
  scheduled: (ev: ScheduledController, env: Env, ctx: ExecutionContext) => ctx.waitUntil(scheduled(ev, env)),
};
