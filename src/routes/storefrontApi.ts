// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * The Storefront API (core/storefrontApi.ts, docs/storefront-api.md): the shop for a front end of your own. Off by default.
 *
 * It reads what any visitor sees and prices a cart; the buyer orders on the shop's own checkout, which a link opens with
 * that cart. Nothing here reads a cookie, knows who is asking, keeps a cart or takes buyer data, so it needs no key:
 * one in the code of a web page would be public anyway. Browsers get an answer only on the addresses the owner listed.
 * Mounted before the same-origin check for that reason. It answers 404 while it is off or the shop is password
 * protected, and 503 while the shop is suspended. Every call counts against a budget per IP.
 */
import { Hono, type Context } from 'hono';
import type { AppEnv } from '../types';
import { getProducts, loadProducts, splitKey, CURRENCY, type Product } from '../core/catalog';
import { collectionProducts, loadCollections, sortProducts, SORTS, unitsSold, type Collection, type CollectionSort } from '../core/collections';
import { getArticle, getBlog, getPage, isLive, loadArticles, loadBlogs, loadPages, publishedPolicies } from '../core/content';
import { CONTENT_LIMITS, loadTypes, shownEntries } from '../core/contentTypes';
import { countryCode } from '../core/countries';
import { entityFields } from '../core/customFields';
import { cartLines } from '../core/discounts';
import { applyFilters, facetsOf, parseFilters } from '../core/filters';
import { readCapped } from '../core/http';
import { currentMarket, inMoney, withMarket, type MarketView, type MoneyView } from '../core/market.ts';
import { paginate } from '../core/paging';
import { claimIpSlot } from '../core/placeOrder';
import { loadPriceRules, productOffers } from '../core/priceRules';
import { relatedProducts } from '../core/related';
import { REVIEWS_PER_PAGE } from '../core/reviews';
import { MAX_QUERY, queryTerms, searchStore } from '../core/search';
import { productSeo } from '../core/seo';
import { readShopStock } from '../core/stock';
import { SHOP_URL, STORE_DESCRIPTION } from '../core/store';
import { planLabel, type Plan } from '../core/subscriptions';
import { cleanPicks, MAX_CART_BYTES } from '../core/addons';
import * as out from '../core/storefrontApi';
import { shopLanguages, withLang } from '../i18n/index.ts';
import { prefixFor } from '../i18n/routing.ts';
import { ipKey } from '../lib/auth';
import { getBtcRate, isRateExpired } from '../lib/btcRate';
import { previewCart } from '../lib/cartPreview';
import { isLocalDev } from '../lib/devmode';
import { cleanLines, priceLines } from '../lib/checkouts';
import { storeSuspended } from '../lib/managed';
import { choose, EVERYWHERE, liveMarkets, siteAt, viewOf } from '../lib/markets';
import { approvedReviews, reviewsOn, withRatings } from '../lib/reviews';
import { shippingZones } from '../lib/shipping';
import { shippableCountries } from '../core/shipping';
import { localizeTheme } from '../theme/texts';
import { loadLiveTheme } from '../theme/store';
import type { Link } from '../theme/schema';

const READS_PER_MIN = 120, CARTS_PER_MIN = 60;
/** How long a browser may reuse an answer, and this isolate the catalog behind it (at most; any change in the admin ends it at once here). */
const FRESH_SECONDS = 30, CATALOG_MS = 10_000;
const HEADERS = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex', vary: 'Origin' };

/** What was asked for, worked out once per call: `shown` sets it. */
type FrontEnv = AppEnv & { Variables: { front: { site: out.Site; country: string | null; lang: string; version: string } } };
type Ctx = Context<FrontEnv>;
const r = new Hono<FrontEnv>();

const fail = (c: Ctx, status: 400 | 403 | 404 | 429 | 503, error: string, message: string, extra: object = {}) => c.json({ error, message, ...extra }, status);
const notFound = (c: Ctx, what: string) => fail(c, 404, 'not_found', `There is no such ${what}.`);
const give = (c: Ctx, body: object) => c.json(body, 200, { 'cache-control': `public, max-age=${FRESH_SECONDS}` });

r.use('*', async (c, next) => {
  for (const [k, v] of Object.entries(HEADERS)) c.header(k, v);
  const s = c.var.settings, origin = c.req.header('origin');
  if (storeSuspended(c.env)) { c.header('retry-after', '3600'); return fail(c, 503, 'store_suspended', 'This shop is closed.'); }
  if (!s.storefront_api || s.storefront_lock) return notFound(c, 'address');
  // A page on an address that is not listed gets no permission to read the answer. Programs on a server send no Origin.
  if (origin !== undefined) {
    if (!out.originsOf(s.storefront_origins).includes(origin)) return fail(c, 403, 'origin_not_allowed', 'This address is not on the list in Online store → Preferences → Storefront API.');
    c.header('access-control-allow-origin', origin);
    c.header('access-control-expose-headers', 'content-language, retry-after');
  }
  if (c.req.method === 'OPTIONS') return c.body(null, 204, { 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '600' });
  const cart = c.req.method === 'POST';
  if (!(await claimIpSlot(c.env.DB, await ipKey(c as unknown as Context<AppEnv>, cart ? 'sfcart' : 'sfread'), cart ? CARTS_PER_MIN : READS_PER_MIN, Date.now(), 60_000))) {
    c.header('retry-after', '60');
    return fail(c, 429, 'rate_limited', 'Too many requests. Wait a minute.');
  }
  await next();
});

/** Runs `fn` in the language and with the prices asked for: `?lang=fr&country=DE`. Neither: the shop's own language, and the prices of a country no market names. */
async function shown(c: Ctx, asked: string | null, fn: () => Promise<Response>): Promise<Response> {
  const s = c.var.settings, { def, others } = shopLanguages(s), lang = [def, ...others].find((l) => l === c.req.query('lang')) ?? def;
  const country = asked && asked !== EVERYWHERE ? countryCode(asked) : null;
  if (asked && asked !== EVERYWHERE && !country) return fail(c, 400, 'invalid_request', 'country: a code of two letters, such as DE.');
  const live = s.markets_on ? await liveMarkets(c.env.DB) : null, pick = live && choose(live, country), at = live ? siteAt(live, pick?.market.domain ?? '', s) : null;
  // While somebody builds a front against a shop on their own computer, links stay on that shop.
  const here = isLocalDev(c.env, c.req.url, c.req.header('host')) ? new URL(c.req.url).origin : null;
  c.set('front', { site: { base: here ?? at?.base ?? SHOP_URL, prefix: prefixFor(lang, at?.def ?? def) }, country, lang, version: s.html_cache_version ?? '' });
  c.header('content-language', lang);
  return withLang(lang, async () => withMarket(await viewOf(c.env.DB, pick), fn), lang === def ? null : lang, !s.machine_translation_approval);
}
const read = (path: string, fn: (c: Ctx) => Promise<Response>) => r.get(path, (c) => shown(c as Ctx, c.req.query('country')?.trim() || null, () => fn(c as Ctx)));

type Shelf = out.Shelf & { products: Product[] };
/** The catalog as a visitor sees it, kept for a few seconds under the shop's change version, as for the agent catalog (routes/ucp.ts). */
const kept = new Map<string, { at: number; shelf: Shelf }>();
async function catalog(c: Ctx): Promise<Shelf> {
  const f = c.var.front, m = currentMarket(), key = `${f.version}:${f.lang}:${m?.id ?? 0}:${m?.rate ?? ''}`, had = kept.get(key), now = Date.now();
  if (had && f.version && now - had.at < CATALOG_MS) { for (const [k, v] of (had.shelf as Shelf & { shown?: Map<number, number> }).shown ?? []) m?.shown.set(k, v); return had.shelf; }
  const products = await withRatings(c.env.DB, c.var.settings, await loadProducts(c.env.DB, { status: 'active' })), stock = await readShopStock(c.env.DB, products);
  // The market's own prices as it shows them go with the catalog (core/market.ts).
  const shelf = { products, stock: stock.bySlug, backorder: stock.backorder, shown: new Map(m?.shown ?? []) };
  if (kept.size >= 6) kept.clear();
  kept.set(key, { at: now, shelf });
  return shelf;
}

// ── The shop ────────────────────────────────────────────────────────────
read('/shop', async (c) => {
  const s = c.var.settings, f = c.var.front, m = currentMarket(), { def, others } = shopLanguages(s);
  const [own, rate, zones] = await Promise.all([
    loadLiveTheme(c.env.DB, s).then((t) => localizeTheme(c.env.DB, t, STORE_DESCRIPTION)),
    getBtcRate((p) => { try { c.executionCtx.waitUntil(p); } catch { /* no ctx in tests */ } }), shippingZones(c.env.DB, s),
  ]);
  const node = (group: string) => own.theme.groups[group]?.find((n) => n.type === group), links = (x: unknown): Link[] => (Array.isArray(x) ? x : []);
  const plain = (l: Link): Link => ({ label: l.label, url: l.url, ...(l.links?.length ? { links: l.links.map(plain) } : {}) });
  return give(c, {
    name: s.store_name, description: own.description, url: f.site.base + (f.site.prefix || '/'), logo: out.imageUrl(f.site, own.theme.settings.logo || null), contact: s.contact_email || null,
    currency: CURRENCY, languages: [def, ...others], language: f.lang, country: f.country, localCurrency: m && m.currency !== CURRENCY ? m.currency : null,
    // Store currency for one bitcoin: for "about 0.0012 BTC" next to a price. The invoice fixes the amount to pay.
    bitcoin: rate && !isRateExpired(rate) ? { price: rate.perBtc, at: rate.fetchedAt } : null,
    shipsTo: zones.length ? shippableCountries(zones) : null, reviews: reviewsOn(s),
    menus: { header: links(node('header')?.settings.menu).map(plain), footer: (node('footer')?.blocks ?? []).filter((b) => b.type === 'links' && !b.hidden).map((b) => ({ heading: String(b.settings.heading ?? ''), links: links(b.settings.links).map(plain) })) },
  });
});

// ── Products ────────────────────────────────────────────────────────────
const sizeOf = (c: Ctx) => Math.min(out.PAGE_SIZE.max, Math.max(1, Math.floor(Number(c.req.query('limit'))) || out.PAGE_SIZE.default));
const listed = <T>(c: Ctx, all: T[]) => { const p = paginate(all, c.req.query('page'), sizeOf(c)); return { items: p.items, paging: { page: p.page, pages: p.pages, total: p.total } }; };
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

read('/products', async (c) => {
  const q = (k: string) => (c.req.query(k) ?? '').trim(), shelf = await catalog(c);
  let list = shelf.products, sort: CollectionSort | '' = '';
  if (q('sort')) {
    sort = SORTS.find((x) => x.value === q('sort'))?.value ?? '';
    if (!sort) return fail(c, 400, 'invalid_request', `sort: one of ${SORTS.map((x) => x.value).join(', ')}.`);
  }
  if (q('collection')) {
    const col = (await loadCollections(c.env.DB, { status: 'active' })).find((x) => x.handle === q('collection'));
    if (!col) return notFound(c, 'collection');
    const by = sort || col.sort;
    list = collectionProducts(col, list, shelf.stock, by === 'best-selling' ? await unitsSold(c.env.DB) : {}, by);
  } else if (sort) list = sortProducts(list, sort, sort === 'best-selling' ? await unitsSold(c.env.DB) : {});
  if (q('q')) { const hits = searchStore(q('q').slice(0, MAX_QUERY), { products: list }).products; list = sort ? list.filter((p) => hits.includes(p)) : hits; }
  if (q('handles')) { const wanted = q('handles').split(',').slice(0, out.PAGE_SIZE.max); list = wanted.flatMap((h) => list.find((p) => p.slug === h) ?? []); }
  if (q('type')) list = list.filter((p) => same(p.productType, q('type')));
  if (q('vendor')) list = list.filter((p) => same(p.vendor, q('vendor')));
  if (q('tag')) list = list.filter((p) => p.tags.some((t) => same(t, q('tag'))));
  const facets = facetsOf(list), found = applyFilters(list, shelf.stock, parseFilters(new URL(c.req.url).searchParams, facets)), { items, paging } = listed(c, found);
  return give(c, { products: items.map((p) => out.productCard(p, shelf, c.var.front.site)), ...paging, filters: { options: facets.options.map((o) => ({ name: o.name, label: o.label, values: o.values, labels: o.labels })), price: facets.price } });
});

read('/products/:handle', async (c) => {
  const shelf = await catalog(c), db = c.env.DB, p = shelf.products.find((x) => x.slug === c.req.param('handle'));
  if (!p) return notFound(c, 'product');
  const rules = p.pwyw || p.giftCard ? [] : (await loadPriceRules(db)).filter((x) => x.segmentId === null);
  const [fields, plans, line] = await Promise.all([
    entityFields(db, 'product', p.slug),
    p.pwyw ? [] : db.prepare('SELECT * FROM subscription_plans WHERE product_slug = ?1 AND active = 1 ORDER BY interval DESC, interval_count, id').bind(p.slug).all<Plan>().then((x) => x.results),
    rules.length ? cartLines(db, [{ slug: p.slug, quantity: 1, unitPriceCents: p.priceCents }], [p], rules).then((x) => x[0]) : null,
  ]);
  // Nothing of a bundle is listed while one of its items is not on sale, as on the shop's page.
  const items = (p.bundle?.items ?? []).map((i) => { const { slug, variantId } = splitKey(i.key), x = shelf.products.find((y) => y.slug === slug), v = x?.variants.find((y) => y.id === variantId); return x && { quantity: i.quantity, name: v ? `${x.name} — ${v.title}` : x.name, handle: slug }; });
  const inStock = (x: Product) => (x.variants.length ? x.variants.map((v) => v.key) : [x.slug]).some((k) => (shelf.stock[k] ?? 1) > 0 || !!shelf.backorder[k]);
  return give(c, {
    product: out.productDetail(p, shelf, c.var.front.site, {
      fields, plans: plans.map((x) => ({ id: x.id, label: planLabel(x), discountPct: x.discount_pct })), offers: line ? productOffers(line, rules, new Set()) : [],
      contents: items.every((x) => !!x) ? items.flatMap((x) => x ?? []) : [], related: relatedProducts(p, shelf.products, inStock).map((x) => x.slug), seo: productSeo(p, STORE_DESCRIPTION),
    }),
  });
});

read('/products/:handle/reviews', async (c) => {
  if (!reviewsOn(c.var.settings)) return notFound(c, 'address');
  const p = (await catalog(c)).products.find((x) => x.slug === c.req.param('handle')), page = Math.min(500, Math.max(1, Math.floor(Number(c.req.query('page'))) || 1));
  if (!p) return notFound(c, 'product');
  const { list, more } = await approvedReviews(c.env.DB, p.slug, page, REVIEWS_PER_PAGE);
  return give(c, {
    rating: p.rating ? { average: p.rating.avg, count: p.rating.count } : null, page, more,
    reviews: list.map((x) => ({ rating: x.rating, title: x.title, body: x.body, name: x.display_name, verified: !!x.verified, createdAt: x.created_at, reply: x.reply || null })),
  });
});

const heldBy = (col: Collection, shelf: Shelf) => { const list = collectionProducts(col, shelf.products, shelf.stock); return { n: list.length, image: col.image ?? list[0]?.image ?? null }; };
read('/collections', async (c) => {
  const shelf = await catalog(c), all = await loadCollections(c.env.DB, { status: 'active' });
  return give(c, { collections: all.map((x) => { const h = heldBy(x, shelf); return out.collectionOut(x, h.n, h.image, c.var.front.site); }) });
});
read('/collections/:handle', async (c) => {
  const shelf = await catalog(c), x = (await loadCollections(c.env.DB, { status: 'active' })).find((y) => y.handle === c.req.param('handle'));
  if (!x) return notFound(c, 'collection');
  const h = heldBy(x, shelf);
  return give(c, { collection: out.collectionDetail(x, h.n, h.image, await entityFields(c.env.DB, 'collection', x.handle), c.var.front.site) });
});

// ── Everything else a shop shows ────────────────────────────────────────
read('/search', async (c) => {
  const q = (c.req.query('q') ?? '').slice(0, MAX_QUERY), site = c.var.front.site, n = sizeOf(c), db = c.env.DB;
  if (!queryTerms(q).length) return give(c, { q, products: [], collections: [], pages: [], articles: [], entries: [] });
  const [shelf, collections, pages, posts, entries] = await Promise.all([
    catalog(c), loadCollections(db, { status: 'active' }), loadPages(db, { published: true }), loadArticles(db, { live: true, limit: 100 }), shownEntries(db, { withPages: true, limit: CONTENT_LIMITS.searched }),
  ]);
  const hit = searchStore(q, { products: shelf.products, collections, pages, articles: posts.articles, entries });
  return give(c, {
    q, products: hit.products.slice(0, n).map((p) => out.productCard(p, shelf, site)), collections: hit.collections.slice(0, n).map((x) => { const h = heldBy(x, shelf); return out.collectionOut(x, h.n, h.image, site); }),
    pages: hit.pages.slice(0, n).map((x) => out.pageOut(x, site)), articles: hit.articles.slice(0, n).map((x) => out.articleOut(x, site)),
    entries: hit.entries.slice(0, n).map((x) => ({ type: x.type, handle: x.handle, title: x.title })),
  });
});

read('/pages', async (c) => give(c, { pages: (await loadPages(c.env.DB, { published: true })).map((p) => out.pageOut(p, c.var.front.site)) }));
read('/pages/:handle', async (c) => {
  const p = await getPage(c.env.DB, c.req.param('handle') ?? '');
  return p?.status === 'published' ? give(c, { page: out.pageDetail(p, c.var.front.site) }) : notFound(c, 'page');
});
read('/blogs', async (c) => give(c, { blogs: (await loadBlogs(c.env.DB)).map((b) => out.blogOut(b, c.var.front.site)) }));
read('/blogs/:blog', async (c) => {
  const blog = await getBlog(c.env.DB, c.req.param('blog') ?? '');
  if (!blog) return notFound(c, 'blog');
  const n = sizeOf(c), page = Math.min(1000, Math.max(1, Math.floor(Number(c.req.query('page'))) || 1));
  const { articles, total } = await loadArticles(c.env.DB, { blog: blog.handle, live: true, tag: c.req.query('tag')?.trim().slice(0, 40) || undefined, limit: n, offset: (page - 1) * n });
  return give(c, { blog: out.blogOut(blog, c.var.front.site), articles: articles.map((a) => out.articleOut(a, c.var.front.site)), page, pages: Math.max(1, Math.ceil(total / n)), total });
});
read('/blogs/:blog/:handle', async (c) => {
  const a = await getArticle(c.env.DB, c.req.param('blog') ?? '', c.req.param('handle') ?? '');
  return a && isLive(a) ? give(c, { article: out.articleDetail(a, c.var.front.site) }) : notFound(c, 'article');
});
read('/policies', async (c) => give(c, { policies: (await publishedPolicies(c.env.DB)).map((p) => out.policyOut(p, c.var.front.site)) }));
read('/policies/:handle', async (c) => {
  const p = (await publishedPolicies(c.env.DB)).find((x) => x.path === c.req.param('handle'));
  return p ? give(c, { policy: out.policyDetail(p, c.var.front.site) }) : notFound(c, 'policy');
});
// Published entries of every type, also of one without pages of its own: a front has no other way to show those. Preferences says so.
read('/content', async (c) => {
  const [types, entries] = await Promise.all([loadTypes(c.env.DB), shownEntries(c.env.DB, {})]), names = new Map(entries.map((e) => [e.type, e.of]));
  return give(c, { types: types.filter((t) => names.has(t.handle)).map((t) => out.typeOut(names.get(t.handle)!, entries.filter((e) => e.type === t.handle).length)) });
});
read('/content/:type', async (c) => {
  const entries = await shownEntries(c.env.DB, { type: c.req.param('type') ?? '' });
  if (!entries.length) return notFound(c, 'content type');
  const { items, paging } = listed(c, entries);
  return give(c, { type: out.typeOut(entries[0]!.of, entries.length), entries: items.map((e) => out.entryOut(e, c.var.front.site)), ...paging });
});
read('/content/:type/:handle', async (c) => {
  const [e] = await shownEntries(c.env.DB, { wanted: [{ type: c.req.param('type') ?? '', handle: c.req.param('handle') ?? '' }] });
  return e ? give(c, { entry: out.entryOut(e, c.var.front.site) }) : notFound(c, 'entry');
});

// ── The cart ────────────────────────────────────────────────────────────
/**
 * Prices the lines the front end keeps, exactly as the shop's own cart does (previewCart), and gives the links that
 * open the shop with them. Nothing is saved, so there is no cart id to lose and no abandoned cart to clean up.
 */
r.post('/cart', async (c) => {
  if (!(c.req.header('content-type') ?? '').includes('application/json')) return fail(c, 400, 'invalid_request', 'Send JSON, with the content type application/json.');
  const text = await readCapped(c.req.raw, MAX_CART_BYTES);
  if (text === null) return fail(c, 400, 'invalid_request', 'This cart is too large.');
  let b: any;
  try { b = JSON.parse(text); } catch { b = null; }
  if (!b || typeof b !== 'object' || !Array.isArray(b.lines)) return fail(c, 400, 'invalid_request', 'lines: a list of { item, quantity }.');
  if (b.lines.length > out.MAX_LINES) return fail(c, 400, 'invalid_request', `lines: at most ${out.MAX_LINES}.`);
  // The shop calls the item of a line its slug.
  const lines = cleanLines(b.lines.map((l: any) => ({ slug: l?.item, quantity: l?.quantity, plan: l?.plan, amount: l?.amount, addons: l?.addons })));
  if (lines.length !== b.lines.length) return fail(c, 400, 'invalid_request', 'lines: each needs an item (a product’s handle, or the item of a variant) and a whole quantity from 1.');
  // A choice that was not understood is never left out in silence: the buyer would get the item without it.
  const lost = b.lines.findIndex((l: any, i: number) => (l.plan != null && lines[i]!.plan === undefined) || (l.amount != null && lines[i]!.amount === undefined) || (l.addons != null && !cleanPicks(l.addons)));
  if (lost !== -1) return fail(c, 400, 'invalid_request', `lines[${lost}]: plan and amount are whole numbers from 1, addons is an object of add-on ids with the text, the id of the choice, or true.`);
  const codes = b.codes === undefined ? [] : b.codes;
  if (!Array.isArray(codes) || codes.length > 5 || !codes.every((x) => typeof x === 'string' && /^[A-Za-z0-9_-]{3,40}$/.test(x))) return fail(c, 400, 'invalid_request', 'codes: up to 5 discount codes.');
  let returnUrl: string | null = null;
  if (b.returnUrl !== undefined) {
    returnUrl = out.cleanReturnUrl(b.returnUrl, out.originsOf(c.var.settings.storefront_origins));
    if (!returnUrl) return fail(c, 400, 'invalid_request', 'returnUrl: a page on one of the addresses listed in Preferences → Storefront API.');
  }
  const country = typeof b.country === 'string' && b.country.trim() ? b.country.trim() : c.req.query('country')?.trim() || null;
  return shown(c as Ctx, country, () => { const m = currentMarket(); return inMoney(m, () => priced(c as Ctx, { ...b, codes }, lines, returnUrl, m)); });
});

type Line = ReturnType<typeof cleanLines>[number];
async function priced(c: Ctx, b: any, lines: Line[], returnUrl: string | null, market: MarketView | null): Promise<Response> {
  const db = c.env.DB, { site, country } = c.var.front;
  const res = await previewCart(c as unknown as Context<AppEnv>, {
    lines: lines.map((l) => ({ slug: l.slug, qty: l.quantity, plan: l.plan, amount: l.amount, addons: l.addons })), codes: b.codes, tip: b.tip,
    country: country ?? '', postalCode: b.postalCode, city: b.city, shippingRate: b.shippingRate,
  }, market);
  const q: any = await res.json();
  if (!res.ok) return fail(c, res.status === 429 ? 429 : 400, q.error === 'rate_limited' ? 'rate_limited' : 'invalid_request', q.codeError ?? 'This cart can’t be priced.');
  const [own, products] = await Promise.all([priceLines(db, lines), getProducts(db, lines.map((l) => l.slug))]), stock = await readShopStock(db, [...products.values()]);
  const sold = new Map<string, number>();
  for (const l of lines) sold.set(l.slug, (sold.get(l.slug) ?? 0) + l.quantity);
  const problem = (l: Line, at: (typeof own.lines)[number]): object | null => {
    const p = products.get(splitKey(l.slug).slug);
    if (!p || p.status !== 'active' || (p.variants.length > 0 && !p.variants.some((v) => v.key === l.slug))) return { code: 'not_found', message: 'This item is not on sale.' };
    if (p.unpriced) return { code: 'no_price', message: 'This item can’t be bought right now.' };
    const wrong = q.lineErrors.find((x: any) => x.slug === l.slug);
    if (wrong) return { code: wrong.rule ? 'quantity' : wrong.addon !== undefined ? 'addons' : 'amount', message: wrong.message, ...(wrong.rule ? { rule: wrong.rule } : {}), ...(wrong.addon ? { addon: wrong.addon } : {}) };
    const n = stock.bySlug[l.slug] ?? null;
    if (n !== null && n < sold.get(l.slug)! && !stock.backorder[l.slug]) return { code: 'out_of_stock', message: n > 0 ? `Only ${n} left.` : 'Sold out.', stock: Math.max(0, n) };
    return at.available ? null : { code: 'unavailable', message: 'This choice is not offered any more.' };
  };
  const rows = own.lines.map((x, i) => {
    const l = lines[i]!, bad = problem(l, x), known = products.get(splitKey(l.slug).slug)?.status === 'active';
    return {
      item: l.slug, quantity: l.quantity, name: known ? x.name : null, variant: known ? x.variant : null, image: known ? out.imageUrl(site, x.image) : null,
      ...(l.plan ? { plan: l.plan, planLabel: known ? x.planLabel : null } : {}), ...(l.amount !== undefined ? { amount: l.amount } : {}), ...(l.addons ? { addons: l.addons, addonsText: known ? x.extras ?? null : null } : {}),
      price: bad ? null : out.money(x.priceCents, market), total: bad ? null : { ...out.money(x.lineCents, market), ...(market && market.currency !== CURRENCY ? { local: { amount: out.money(x.priceCents, market).local!.amount * l.quantity, currency: market.currency } } : {}) }, problem: bad,
    };
  });
  // Sums read as the shop shows them: each the sum of what stands above it, also in the currency of a market.
  const view: MoneyView | null = market && { currency: market.currency, rate: market.rate, shown: new Map(q.shown ?? []) }, sum = (cents: number) => out.money(cents, view);
  const link = (to: 'cart' | 'checkout') => out.cartLink(site.base + site.prefix, { to, lines, ...(b.codes.length ? { codes: b.codes } : {}), ...(country ? { country } : {}), ...(returnUrl ? { returnUrl } : {}) });
  const ready = rows.length > 0 && rows.every((x) => !x.problem) && !q.minOrderCents && !q.tipError
    // No delivery to this country. A postal code still missing is asked for at checkout.
    && !(q.shipping?.error && !q.shipping.asksPostal);
  return c.json({
    ready, lines: rows, subtotal: sum(q.subtotalCents), discount: sum(q.discountCents), discounts: q.discounts.map((d: any) => ({ title: d.title, subscription: d.subscription, amount: sum(d.amountCents) })),
    codes: { applied: q.codes, errors: q.codeErrors }, freeShipping: q.freeShipping, tip: sum(q.tipCents), tipError: q.tipError, minimumOrder: q.minOrderCents ? sum(q.minOrderCents) : null,
    shipping: q.shipping && { selected: q.shipping.selected, error: q.shipping.error, needsPostalCode: !!q.shipping.asksPostal, rates: q.shipping.rates.map((x: any) => ({ id: x.id, name: x.name, kind: x.local ? 'local_delivery' : x.kind, area: x.area || null, price: sum(x.priceCents) })) },
    needsShipping: !q.digitalOnly, tax: q.tax && { rate: q.tax.rate, amount: sum(q.tax.vatCents), included: !q.tax.added, reverseCharge: !!q.tax.reverse }, duty: q.duty ? { mode: q.duty.mode, amount: sum(q.duty.cents) } : null, deposit: q.deposit ? { now: sum(q.deposit.nowCents), later: sum(q.deposit.laterCents) } : null,
    // Without a country: the goods, with nothing for shipping yet.
    total: sum(q.grandTotalCents), links: rows.length ? { cart: link('cart'), checkout: link('checkout') } : null,
  });
}

r.all('*', (c) => notFound(c as Ctx, 'address'));

export default r;
