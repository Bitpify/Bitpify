// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

// Storefront HTML caching (lib/htmlCache.ts, docs/html-caching.md). The rules here keep one visitor's page from ever
// reaching another, so each exclusion has its own test. npm test (test/run.mjs) checks the same against the real Worker.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import {
  bypassReason, cacheKey, CACHE_STATUS_HEADER, hasBitpifyCookie, htmlCache, htmlCacheTtl, HTML_CACHE_TTL, refuseToStore, servedCopy, storedCopy, type CacheMode,
} from '../src/lib/htmlCache.ts';
import { HTML_CACHE_VERSION_KEY } from '../src/core/htmlCacheVersion.ts';
import { applyMigrations } from './sql.ts';
import { seedCatalog } from '../src/core/catalog.ts';
import { createOrderId, ensureStockRows, recordReturn, reserveOrder, restoreOrder } from '../src/core/stock.ts';

const ON: CacheMode = { enabled: true, locked: false, suspended: false, editor: false };
const get = (path: string, headers: Record<string, string> = {}, method = 'GET') => new Request(`https://shop.example.com${path}`, { method, headers });
const why = (path: string, headers: Record<string, string> = {}, mode: Partial<CacheMode> = {}, method = 'GET') => bypassReason(get(path, headers, method), { ...ON, ...mode });

// ── Which requests may use the cache ─────────────────────────────────────
test('the public catalog and content pages may be cached', () => {
  for (const p of ['/', '/shop', '/shop/silver-bar-1oz', '/collections', '/collections/coins', '/pages/about', '/blogs/news', '/blogs/news/first-post', '/policies/refund-policy', '/pay-with-bitcoin', '/shop?page=2&sort=price-asc&available=1', '/shop/silver-bar-1oz?variant=a&reviews=2', '/blogs/news?tag=gold']) {
    assert.equal(why(p), null, p);
  }
});

test('off by default: nothing is looked up or stored', () => assert.equal(why('/', {}, { enabled: false }), 'off'));
test('never /admin or anything under it', () => { for (const p of ['/admin', '/admin/', '/admin/login', '/admin/products/x', '/admin/theme/frame']) assert.ok(why(p), p); });
test('never customer account pages', () => { for (const p of ['/account', '/account/login', '/account/orders/BP-20260101-aaaaaaaa', '/account/profile', '/account/subscriptions']) assert.ok(why(p), p); });
test('never the cart', () => assert.equal(why('/shop/cart'), 'private-path'));
test('never checkout', () => assert.equal(why('/shop/checkout'), 'private-path'));
test('never order pages', () => { for (const p of ['/shop/order/received', '/shop/order', '/shop/recover/abc']) assert.equal(why(p), 'private-path', p); });
test('never signed order links', () => assert.ok(why('/account/order/BP-20260101-aaaaaaaa?t=0123456789abcdef0123456789abcdef')));
test('never downloads', () => assert.ok(why('/download/BP-20260101-aaaaaaaa/file-1?t=x')));
test('never review links', () => assert.ok(why('/reviews/write/BP-20260101-aaaaaaaa/silver-bar-1oz?t=x')));
test('never the password page', () => assert.equal(why('/password'), 'private-path'));
test('never any page while the store is password protected', () => { for (const p of ['/', '/shop', '/shop/silver-bar-1oz', '/pages/about']) assert.equal(why(p, {}, { locked: true }), 'password-protected', p); });
test('never search', () => { assert.ok(why('/search')); assert.ok(why('/search?q=gold')); });
test('never /api or webhooks', () => { for (const p of ['/api/cms/me', '/api/cms/search?q=x', '/api/cms/btcpay/webhook', '/api/cms/email/webhook', '/email/c/x/1']) assert.ok(why(p), p); });
test('never /health', () => assert.ok(why('/health')));
test('never a suspended store', () => assert.equal(why('/', {}, { suspended: true }), 'suspended'));
test('never the theme editor preview', () => assert.equal(why('/', {}, { editor: true }), 'theme-editor'));
test('never a method other than GET', () => { for (const m of ['HEAD', 'POST', 'PUT', 'DELETE', 'PATCH']) assert.equal(why('/', {}, {}, m), 'method', m); });
test('never a request with an Authorization header', () => assert.equal(why('/', { authorization: 'Bearer x' }), 'authorization'));
test('never media, stylesheets, robots or the sitemap (not HTML pages)', () => { for (const p of ['/media/a.webp', '/css/store.x.css', '/robots.txt', '/sitemap.xml', '/blogs/news/feed.atom']) assert.ok(why(p), p); });
test('never a query parameter the page does not read, or one given twice', () => {
  for (const q of ['?next=/x', '?template=wide', '?review=sent', '?q=x', '?page=1&page=2', '?utm_source=x', `?page=${'1'.repeat(150)}`]) assert.equal(why(`/shop${q}`), 'query', q);
});
test('never a path with escapes, dot segments or double slashes (the router could read it as another page)', () => {
  for (const p of ['/shop/%63art', '/%61ccount/orders', '/shop/a%2Fb', '/pages/../account', '/shop//cart', '/shop/caf%C3%A9']) assert.ok(why(p), p);
});

// Every cookie the Worker sets: a request carrying any one of them never uses the cache.
const COOKIES = ['bp_sess', 'bp_admin', 'bp_flash', 'bp_storepass', 'bp_admin_2fa', 'bp_cust_2fa', 'bp_login_code', 'bp_device', 'bp_country'];
test('never a request carrying a session, cart, password-page, flash or admin cookie (every name the code sets)', () => {
  for (const base of COOKIES) {
    for (const name of [base, `__Host-${base}`, `__Secure-${base}`]) {
      assert.equal(why('/', { cookie: `${name}=x` }), 'cookie', name);
      assert.equal(why('/shop', { cookie: `theme=dark; ${name}=x; other=1` }), 'cookie', name);
    }
  }
  assert.equal(hasBitpifyCookie('cf_clearance=x; _ga=y'), false);
  assert.equal(why('/', { cookie: 'cf_clearance=x' }), null);
});

test('every cookie name in the code starts with bp_, so the cookie check above covers it', () => {
  const files: string[] = [];
  const walk = (d: string) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (/\.tsx?$/.test(f)) files.push(p); } };
  walk('src');
  let calls = 0;
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    calls += (src.match(/\bsetCookie\(/g) ?? []).length;
    if (/set-cookie/i.test(src)) assert.ok(['src/theme/preview.ts', 'src/lib/htmlCache.ts'].includes(f), `${f} writes a raw Set-Cookie header`);
    if (!/from 'hono\/cookie'/.test(src)) continue;
    // `${base}` in lib/auth.ts is one of its 'bp_…' literals, which the next loop checks.
    for (const m of src.matchAll(/'(__Host-|__Secure-)([^']*)'|`(__Host-|__Secure-)([^`]*)`/g)) assert.match(m[2] ?? m[4], /^(bp_|\$\{base\}$)/, `${f}: ${m[0]}`);
    for (const m of src.matchAll(/'bp_[a-z0-9_]+'/g)) assert.ok(COOKIES.includes(m[0].slice(1, -1)), `${f}: ${m[0]} is not in the cookie list of this test`);
  }
  // A new setCookie call must be added to COOKIES above (and named bp_…) before this count changes.
  assert.equal(calls, 8, 'number of setCookie calls in src/');
});

test('every stock or review write outside the admin also bumps the cache version', () => {
  const files: string[] = [];
  const walk = (d: string) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (/\.tsx?$/.test(f)) files.push(p); } };
  walk('src');
  for (const f of files) {
    // The admin bumps once per change (routes/admin/index.tsx); product CSV import and the bulk variant writes run
    // only from the admin.
    if (f.startsWith('src/routes/admin/') || f === 'src/core/productCsv.ts' || f === 'src/core/variants.ts') continue;
    const src = readFileSync(f, 'utf8');
    // Reviews show on product pages: a shopper editing one (back to pending) or deleting their account hides it.
    if (/UPDATE stock\b|DELETE FROM stock\b|(UPDATE|DELETE FROM) product_reviews\b/.test(src)) assert.match(src, /htmlCacheBump\(/, f);
  }
});

test('the admin bumps the version on every signed-in change', () => {
  const src = readFileSync('src/routes/admin/index.tsx', 'utf8');
  assert.match(src, /admin\.use\('\*', loadAdmin\);\n[\s\S]{0,1200}bumpHtmlCache\(c\.env\.DB\)/);
  assert.match(src, /c\.res\.status === 401 \|\| c\.res\.status === 403 \|\|[\s\S]{0,200}return;\n\s*await bumpHtmlCache/, 'a refused admin request does not bump');
});

// ── Which responses may be stored ────────────────────────────────────────
const html = (body = '<p>ok</p>', status = 200, headers: Record<string, string> = {}) => new Response(body, { status, headers: { 'content-type': 'text/html; charset=UTF-8', 'cache-control': 'no-store', ...headers } });
const ANON = { customer: null, flash: null, editor: false };

test('a response that sets a cookie is never stored', () => assert.equal(refuseToStore(html('x', 200, { 'set-cookie': 'bp_flash=; Max-Age=0' }), ANON), 'set-cookie'));
test('a non-200 response is never stored', () => { for (const s of [201, 204, 301, 302, 303, 304, 400, 401, 403, 404, 429, 500, 503]) assert.ok(refuseToStore(html(s === 204 || s === 304 ? null as any : 'x', s), ANON), String(s)); });
test('only HTML is stored', () => assert.equal(refuseToStore(new Response('{}', { headers: { 'content-type': 'application/json' } }), ANON), 'not-html'));
test('a response that varies on request headers is not stored', () => { assert.equal(refuseToStore(html('x', 200, { vary: 'Cookie' }), ANON), 'vary'); assert.equal(refuseToStore(html('x', 200, { vary: 'Accept-Encoding' }), ANON), null); });
test('a private response is not stored', () => assert.equal(refuseToStore(html('x', 200, { 'cache-control': 'private, max-age=0' }), ANON), 'private'));
test('a page rendered for a signed-in customer, with a flash message or in the editor is not stored', () => {
  assert.equal(refuseToStore(html(), { ...ANON, customer: { id: 'c1' } }), 'customer');
  assert.equal(refuseToStore(html(), { ...ANON, flash: { kind: 'ok', msg: 'hi' } }), 'flash');
  assert.equal(refuseToStore(html(), { ...ANON, editor: true }), 'theme-editor');
  assert.equal(refuseToStore(html(), ANON), null);
});

test('the TTL setting is an integer from 10 to 600 seconds, 60 by default', () => {
  assert.deepEqual([htmlCacheTtl(60), htmlCacheTtl(10), htmlCacheTtl(600), htmlCacheTtl(9), htmlCacheTtl(601), htmlCacheTtl(1.5), htmlCacheTtl('x'), htmlCacheTtl(undefined)], [60, 10, 600, 60, 60, 60, 60, 60]);
  assert.equal(HTML_CACHE_TTL.default, 60);
});

test('the key holds the version, the build, the exact path and query, and stays on the shop origin', () => {
  const k = cacheKey('https://shop.example.com/shop?page=2', 'v1', 'b1');
  assert.equal(k, 'https://shop.example.com/__bitpify-html-cache/v1/b1/shop?page=2');
  assert.notEqual(k, cacheKey('https://shop.example.com/shop?page=2', 'v2', 'b1'));
  assert.notEqual(k, cacheKey('https://shop.example.com/shop?page=2', 'v1', 'b2'));
  assert.notEqual(cacheKey('https://a.example.com/', 'v', 'b'), cacheKey('https://b.example.com/', 'v', 'b'));
});

test('a served copy carries no bookkeeping headers and keeps the page’s own cache-control', async () => {
  const stored = await storedCopy(html('<p>x</p>', 200, { 'content-security-policy': "default-src 'self'" }), 1000, 61_000);
  assert.equal(stored.headers.get('cache-control'), 'public, max-age=60');
  const served = servedCopy(stored, 2000, 60)!;
  assert.equal(served.headers.get('cache-control'), 'no-store');
  assert.equal(served.headers.get(CACHE_STATUS_HEADER), 'hit');
  assert.equal(served.headers.get('content-security-policy'), "default-src 'self'");
  for (const [k] of served.headers) assert.ok(!k.startsWith('x-bitpify-cache-'), k);
  assert.equal(await served.text(), '<p>x</p>');
  assert.equal(servedCopy(await storedCopy(html(), 1000, 61_000), 61_000, 60), null, 'expired');
  assert.equal(servedCopy(await storedCopy(html(), 1000, 61_000), 12_000, 10), null, 'older than a TTL lowered since');
  assert.equal(servedCopy(html(), 2000, 60), null, 'not one we stored');
});

// ── The middleware, with a fake cache and fake pages ─────────────────────
class FakeCache {
  entries = new Map<string, { body: ArrayBuffer; status: number; headers: [string, string][] }>();
  puts = 0;
  async match(req: Request) {
    const e = this.entries.get(req.url);
    return e ? new Response(e.body.slice(0), { status: e.status, headers: e.headers }) : undefined;
  }
  async put(req: Request, res: Response) {
    if (res.headers.has('set-cookie')) throw new Error('stored a Set-Cookie response');
    this.puts++;
    this.entries.set(req.url, { body: await res.arrayBuffer(), status: res.status, headers: [...res.headers] });
  }
}

type World = { settings: Record<string, unknown>; suspended: boolean; rate: number | null; now: number; renders: number; cache: FakeCache };

function app(w: World) {
  const a = new Hono<any>();
  a.use('*', async (c, next) => { c.set('settings', w.settings); await next(); });
  a.use('*', htmlCache({
    cache: () => w.cache as unknown as Cache,
    build: () => 'build-1',
    suspended: () => w.suspended,
    editor: (c) => c.req.header('x-test-editor') === '1',
    rateFreshUntil: async () => w.rate,
    now: () => w.now,
  }));
  // Like the real Worker: who is signed in comes from the cookie, and every page gets no-store unless it set one.
  a.use('*', async (c, next) => {
    c.set('customer', /bp_sess=/.test(c.req.header('cookie') ?? '') ? { id: 'cust-1', email: 'buyer@example.com' } : null);
    c.set('flash', null);
    await next();
    if (!c.res.headers.get('cache-control')) c.header('cache-control', 'no-store');
  });
  a.get('/', (c) => { w.renders++; return c.html(`<p>home ${w.renders}${c.var.customer ? ' for buyer@example.com' : ''}</p>`); });
  a.get('/shop/:slug', (c) => { w.renders++; c.header('set-cookie', 'bp_flash=; Max-Age=0; Path=/'); return c.html(`<p>product ${w.renders}</p>`); });
  a.get('/pages/:h', (c) => { w.renders++; return c.html('<p>gone</p>', 404); });
  return a;
}

const world = (over: Partial<World> = {}): World => ({ settings: { html_cache: 1, html_cache_ttl: 60, html_cache_version: 'v1', storefront_lock: 0 }, suspended: false, rate: null, now: 1_000_000, renders: 0, cache: new FakeCache(), ...over });
const fetchIt = async (a: Hono<any>, path: string, headers: Record<string, string> = {}) => {
  const r = await a.fetch(get(path, headers));
  return { status: r.status, text: await r.text(), cache: r.headers.get(CACHE_STATUS_HEADER), headers: r.headers };
};

test('an anonymous page is rendered once, then served from the cache', async () => {
  const w = world(); const a = app(w);
  const first = await fetchIt(a, '/');
  assert.equal(first.cache, 'miss');
  const second = await fetchIt(a, '/');
  assert.equal(second.cache, 'hit');
  assert.equal(second.text, '<p>home 1</p>');
  assert.equal(second.headers.get('cache-control'), 'no-store', 'browsers still keep nothing');
  assert.equal(w.renders, 1);
});

test('a cookie-bearing request is never served from the cache, and never stored', async () => {
  const w = world(); const a = app(w);
  await fetchIt(a, '/');
  for (const name of COOKIES) {
    const r = await fetchIt(a, '/', { cookie: `__Host-${name}=x` });
    assert.equal(r.cache, null, name);
  }
  const signedIn = await fetchIt(a, '/', { cookie: 'bp_sess=token' });
  assert.match(signedIn.text, /buyer@example\.com/);
  const anon = await fetchIt(a, '/');
  assert.equal(anon.cache, 'hit');
  assert.ok(!anon.text.includes('buyer@example.com'), 'the signed-in page never reached the cache');
  assert.equal(w.cache.puts, 1);
});

test('turning caching off stops serving cached pages at once', async () => {
  const w = world(); const a = app(w);
  await fetchIt(a, '/');
  assert.equal((await fetchIt(a, '/')).cache, 'hit');
  w.settings = { ...w.settings, html_cache: 0 };
  const r = await fetchIt(a, '/');
  assert.equal(r.cache, null);
  assert.equal(r.text, '<p>home 2</p>');
});

test('password protection and suspension stop serving cached pages at once', async () => {
  const w = world(); const a = app(w);
  await fetchIt(a, '/');
  w.settings = { ...w.settings, storefront_lock: 1 };
  assert.equal((await fetchIt(a, '/')).cache, null);
  w.settings = { ...w.settings, storefront_lock: 0 };
  w.suspended = true;
  assert.equal((await fetchIt(a, '/')).cache, null);
});

test('the theme editor preview is never served from the cache', async () => {
  const w = world(); const a = app(w);
  await fetchIt(a, '/');
  assert.equal((await fetchIt(a, '/', { 'x-test-editor': '1' })).cache, null);
});

test('a response with Set-Cookie is never stored', async () => {
  const w = world(); const a = app(w);
  await fetchIt(a, '/shop/silver');
  const r = await fetchIt(a, '/shop/silver');
  assert.equal(r.cache, null);
  assert.equal(w.cache.puts, 0);
  assert.equal(w.renders, 2);
});

test('a non-200 page is never stored', async () => {
  const w = world(); const a = app(w);
  await fetchIt(a, '/pages/missing');
  await fetchIt(a, '/pages/missing');
  assert.equal(w.cache.puts, 0);
});

test('a new version (any change) and a lower TTL take effect at once', async () => {
  const w = world(); const a = app(w);
  await fetchIt(a, '/');
  w.settings = { ...w.settings, html_cache_version: 'v2' };
  assert.equal((await fetchIt(a, '/')).cache, 'miss');
  w.now += 15_000;
  w.settings = { ...w.settings, html_cache_ttl: 10 };
  assert.equal((await fetchIt(a, '/')).cache, 'miss', 'a 15 s old copy is not served once the TTL is 10 s');
  w.now += 9_000;
  assert.equal((await fetchIt(a, '/')).cache, 'hit');
  w.now += 2_000;
  assert.equal((await fetchIt(a, '/')).cache, 'miss');
});

test('a page is kept no longer than the BTC rate stays fresh, and not at all while it is stale', async () => {
  const w = world({ rate: 1_000_000 + 5_000 }); const a = app(w);
  assert.equal((await fetchIt(a, '/')).cache, 'miss');
  w.now += 4_000;
  assert.equal((await fetchIt(a, '/')).cache, 'hit');
  w.now += 2_000;
  w.rate = 0; // stale: the rate cache is refreshing it
  assert.equal((await fetchIt(a, '/')).cache, null, 'rendered, not stored');
  assert.equal((await fetchIt(a, '/')).cache, null);
  w.rate = null; // no rate at all: store-currency prices only
  assert.equal((await fetchIt(a, '/')).cache, 'miss');
});

// ── The version moves with stock (D1) ────────────────────────────────────
test('placing, cancelling and returning an order each change the cache version', async () => {
  const mf = newMiniflare({ modules: true, script: 'export default { async fetch() { return new Response("ok"); } }', d1Databases: { DB: 'html-cache-unit' }, d1Persist: false });
  try {
    const db = await mf.getD1Database('DB');
    await applyMigrations(db);
    await seedCatalog(db as any);
    await ensureStockRows(db as any);
    await db.prepare("UPDATE stock SET qty = 50").run();
    const version = async () => (await db.prepare('SELECT value FROM cms_settings WHERE key = ?1').bind(HTML_CACHE_VERSION_KEY).first<{ value: string }>())?.value ?? null;
    const slug = (await db.prepare('SELECT slug FROM products ORDER BY slug LIMIT 1').first<{ slug: string }>())!.slug;
    const v0 = await version();
    const id = createOrderId();
    await reserveOrder(db as any, { id, buyerName: 'Test Buyer', buyerEmail: 'buyer@example.com', buyerCountry: 'Portugal', lines: [{ slug, quantity: 1 }] });
    const v1 = await version();
    assert.ok(v1 && v1 !== v0, 'placing an order');
    await restoreOrder(db as any, id, 'cancelled');
    const v2 = await version();
    assert.ok(v2 && v2 !== v1, 'cancelling it');
    const paid = createOrderId();
    await reserveOrder(db as any, { id: paid, buyerName: 'Test Buyer', buyerEmail: 'buyer@example.com', buyerCountry: 'Portugal', lines: [{ slug, quantity: 1 }] });
    await db.prepare("UPDATE orders SET status = 'paid' WHERE id = ?1").bind(paid).run();
    const v3 = await version();
    await recordReturn(db as any, paid, { lines: [{ slug, quantity: 1 }], reason: 'other', note: '', restock: true, refundCents: 0, author: 'test' });
    assert.notEqual(await version(), v3, 'a restocked return');
  } finally {
    await mf.dispose();
  }
});

test('filtered product lists are never served from, or stored in, the cache', () => {
  for (const q of ['min=10', 'max=10', 'o.Size=M', 'o.Size=M&o.Size=L', 'available=1&min=1']) {
    assert.equal(why(`/shop?${q}`), 'query', q);
    assert.equal(why(`/collections/coins?${q}`), 'query', q);
  }
});
