// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { shownBlocks } from '../lib/checkoutParts';
import { CSP_STOREFRONT } from '../lib/csp';
import { tipSettings } from '../core/pwyw';
import { Hono } from 'hono';
import { planLabel, type Plan } from '../core/subscriptions';
import type { Context } from 'hono';
import type { AppEnv } from '../types';
import { CURRENCY, getProduct, getProducts, loadProducts, productImageUrl, seedCatalog, splitKey, type Product } from '../core/catalog';
import { currentMoney } from '../core/market.ts';
import { paginate } from '../core/paging';
import { applyFilters, facetsOf, filterParams, isNarrowed, parseFilters, type Filters } from '../core/filters';
import { breadcrumbLd, organizationLd, productLd, productSeo, websiteLd } from '../core/seo';
import { currentCatalog, outsideCatalog } from '../core/catalogView';
import { readShopStock } from '../core/stock';
import { cartLines } from '../core/discounts';
import { customerSegments, loadPriceRules, productOffers } from '../core/priceRules';
import { relatedProducts } from '../core/related';
import { SHOP_URL } from '../core/store';
import { getBtcRate, type BtcRate } from '../lib/btcRate';
import { serveMedia } from '../lib/media';
import { skipTurnstile } from '../lib/devmode';
import { checkoutOpen } from '../lib/autoInvoice';
import { creditBalance, creditOn } from '../lib/credit';
import { anyCardWithBalance, giftCardsOn } from '../lib/giftcards';
import { claimIpSlot } from '../core/placeOrder';
import { clientIp } from '../lib/util';
import { escapeHtml } from '../core/markdown';
import { shopLanguages, t } from '../i18n/index.ts';
import { alternates, listedInLanguages } from '../i18n/routing.ts';
import { grantStorefrontPass, hasStorefrontPass, passwordMatches, safeNext, storefrontPassword, upgradeStorefrontPassword } from '../lib/storefrontLock';
import { PasswordPage } from '../views/password';
import { abandonedReminder } from '../lib/email';
import { adoptCheckout, checkoutForRecovery, openCheckoutPii, priceLines, savedLines } from '../lib/checkouts';
import { EMAIL_RE, isEmail, now } from '../lib/util';
import { announceReview, approvedReviews, deliveredOrderFor, ratingOf, reviewableOrder, reviewsOn, submitReview, withRatings } from '../lib/reviews';
import { checkReviewToken, parseReview, reviewsLd } from '../core/reviews';
import { ReviewForm, type ReviewFormProps, type ReviewsCtx } from '../views/reviews';
import { flash, recordFailure, tooManyAttempts, verifyTurnstile } from '../lib/auth';
import { contactFormEmail, sendMail } from '../lib/mail';
import { ContactForm, MAX_CONTACT_MESSAGE, MAX_CONTACT_NAME } from '../views/contact';
import { eidx } from '../lib/pii';
import {
  CartPage, CheckoutPage, CollectionsPage, EntriesPage, EntryPage, PayInfoPage, SORT_OPTIONS, ProductPage, type BundleContent, ReceivedPage, SearchPage, shopData, ShopDataScript, ShopIndexPage,
  type GridLayout, type PageLayout, type ProductLayout,
} from '../views/shop';
import type { Theme } from '../theme/schema';
import { StoreLayout } from '../views/ui';
import { GroupSections, type RenderCtx } from '../theme/render';
import { collectionProducts, getCollection, loadCollections, sortProducts, unitsSold, type CollectionSort } from '../core/collections';
import { getArticle, getBlog, getPage, isLive, loadArticles, loadBlogs, loadPages, loadPolicies, policyByPath, publishedPolicies } from '../core/content';
import { plainText } from '../core/markdown';
import { CONTENT_LIMITS, entryPath, entryText, linkedEntries, shownEntries, shownType, typePath, usersOf } from '../core/contentTypes';
import { entityFields } from '../core/customFields';
import { MAX_QUERY, searchStore, type SearchResult } from '../core/search';
import { shippableCountries } from '../core/shipping';
import { shippingZones } from '../lib/shipping';
import { ArticlePage, atomFeed, BlogPage, ContentPage, excerptOf, pageDescription } from '../views/content';

/**
 * The storefront: home, all products, product pages, cart, checkout and the
 * order-received page. Orders go to POST /api/cms/orders (core/placeOrder.ts).
 */
const shop = new Hono<AppEnv>();

/** The address this page is read at: the shop's, or that of a market with a domain (lib/markets.ts). */
const siteUrl = (c: Context<AppEnv>) => c.var.site?.base ?? SHOP_URL;

type Loaded = { products: Product[]; stock: Record<string, number | null>; backorder: Record<string, string>; rate: BtcRate | null };

async function load(c: Context<AppEnv>): Promise<Loaded> {
  const db = c.env.DB;
  await seedCatalog(db);
  const products = await withRatings(db, c.var.settings, await loadProducts(db, { status: 'active' }));
  const [stock, rate] = await Promise.all([
    readShopStock(db, products),
    getBtcRate((p) => { try { c.executionCtx.waitUntil(p); } catch { /* no ctx in tests */ } }),
  ]);
  return { products, stock: stock.bySlug, backorder: stock.backorder, rate };
}

const page = async (c: Context<AppEnv>, title: string, body: any, opts: { description?: string; image?: string; noindex?: boolean; canonicalQuery?: string; jsonLd?: object[]; ogType?: string; active?: 'home' | 'shop' | 'cart' | 'search'; status?: number; turnstile?: boolean; sections?: boolean } = {}) => {
  const layout = (
    <StoreLayout policies={c.var.policies} title={title} settings={c.var.settings} customer={c.var.customer ?? null} flash={c.var.flash} theme={c.var.theme} editor={c.var.themeEditor}
      description={opts.description} image={opts.image} noindex={opts.noindex ?? false} canonical={`${siteUrl(c)}${c.req.path === '/' ? '' : c.req.path}${opts.canonicalQuery ?? ''}`} ogType={opts.ogType} jsonLd={opts.jsonLd} active={opts.active} sections={opts.sections}>
      {body}
    </StoreLayout>
  );
  // toString() returns a promise when a component in the tree is async, so await the call, not the node.
  const html = await layout!.toString();
  // A page without the bot check also refuses HTML written from strings. Turnstile is not known to work under that rule.
  if (!c.var.themeEditor && !html.includes('turnstile/v0/api.js')) c.header('content-security-policy', CSP_STOREFRONT);
  return c.html(html, (opts.status ?? 200) as any);
};

/** The bot-check key for storefront forms; none where the check is skipped (local development). */
const turnstileKey = (c: Context<AppEnv>) => (skipTurnstile(c.env, c.req.url, c.req.header('host')) ? '' : (c.env.PUBLIC_TURNSTILE_SITE_KEY ?? ''));

/** The form's address answers only while the live theme shows a contact form somewhere. */
const hasContactForm = (theme: Theme) => Object.values(theme.groups).some((nodes) => nodes?.some((n) => n.type === 'contact-form' && !n.hidden));

/** The settings of a template's main section (product, product grid, page content). */
const mainOf = (theme: Theme, group: string, type: string): Record<string, any> => theme.groups[group]?.find((n) => n.type === type)?.settings ?? {};

/** The entries the Content sections of a template show. */
async function sectionEntries(c: Context<AppEnv>, group: string) {
  const types = [...new Set((c.var.theme.groups[group] ?? []).filter((n) => n.type === 'content-list' && n.settings.content).map((n) => String(n.settings.content)))];
  return (await Promise.all(types.map((type) => shownEntries(c.env.DB, { type })))).flat();
}

/**
 * What a template's extra sections need (products, collections, blog posts).
 * Loaded only when the template holds more than its main section.
 */
async function templateCtx(c: Context<AppEnv>, d: Loaded, group: string): Promise<RenderCtx> {
  const nodes = c.var.theme.groups[group] ?? [];
  const has = (...types: string[]) => nodes.some((n) => types.includes(n.type));
  const collections = has('featured-products', 'collection-list') ? await loadCollections(c.env.DB, { status: 'active' }) : [];
  const [blogs, posts] = has('blog-posts') ? await Promise.all([loadBlogs(c.env.DB), loadArticles(c.env.DB, { live: true, limit: 50 })]) : [[], { articles: [] }];
  return {
    theme: c.var.theme, settings: c.var.settings, customer: c.var.customer ?? null, editor: c.var.themeEditor, products: d.products, stock: d.stock, backorder: d.backorder, rate: d.rate, collections,
    blogs, articles: posts.articles, entries: await sectionEntries(c, group), turnstileKey: turnstileKey(c),
  };
}

const gridLayout = (theme: Theme): GridLayout => {
  const m = mainOf(theme, 'collection', 'collection-main');
  return { columns: String(m.columns ?? 'auto'), showDescription: m.show_description !== false, showImage: m.show_image !== false, showFilters: m.show_filters !== false, showFields: m.show_custom_fields !== false };
};

shop.get('/media/*', serveMedia);

shop.get('/', async (c) => {
  const d = await load(c);
  const collections = await loadCollections(c.env.DB, { status: 'active' });
  const wantsPosts = c.var.theme.groups.home.some((n) => n.type === 'blog-posts');
  const [blogs, posts] = wantsPosts ? await Promise.all([loadBlogs(c.env.DB), loadArticles(c.env.DB, { live: true, limit: 50 })]) : [[], { articles: [] }];
  const ctx = {
    theme: c.var.theme, settings: c.var.settings, customer: c.var.customer ?? null, editor: c.var.themeEditor, products: d.products, stock: d.stock, backorder: d.backorder, rate: d.rate, collections,
    blogs, articles: posts.articles, entries: await sectionEntries(c, 'home'), turnstileKey: turnstileKey(c),
  };
  return page(c, c.var.settings.store_name, <>
    <GroupSections group="home" ctx={ctx} />
    <ShopDataScript data={shopData(d.products, d.stock, d.rate, d.backorder)} />
  </>, {
    description: c.var.storeDescription, active: 'home', sections: true,
    jsonLd: [organizationLd({ name: c.var.settings.store_name, url: siteUrl(c), email: c.var.settings.contact_email || undefined }), websiteLd({ name: c.var.settings.store_name, url: siteUrl(c) })],
  });
});

/** The list's own URL with its sort and filters, which the page links build on. */
const listBase = (c: Context<AppEnv>, sort: CollectionSort, fallbackSort: CollectionSort, filters: Filters) => {
  const q = new URLSearchParams([...(sort !== fallbackSort ? [['sort', sort]] : []), ...filterParams(filters)]).toString();
  return `${c.req.path}${q ? `?${q}` : ''}`;
};

/** The filters in the address, among what this list can be filtered on. */
const filtersOf = (c: Context<AppEnv>, list: Product[]) => {
  const facets = facetsOf(list);
  return { facets, filters: parseFilters(new URL(c.req.url).searchParams, facets) };
};

const sortOf = (c: Context<AppEnv>, fallback: CollectionSort): CollectionSort => (SORT_OPTIONS.find((o) => o.value === c.req.query('sort'))?.value ?? fallback);

shop.get('/shop', async (c) => {
  const d = await load(c);
  const sort = sortOf(c, 'manual');
  const { facets, filters } = filtersOf(c, d.products);
  const list = applyFilters(sortProducts(d.products, sort, sort === 'best-selling' ? await unitsSold(c.env.DB) : {}), d.stock, filters);
  const ctx = await templateCtx(c, d, 'collection');
  const pg = paginate(list, c.req.query('page'));
  const main = <ShopIndexPage products={pg.items} stock={d.stock} backorder={d.backorder} rate={d.rate} sort={sort} facets={facets} filters={filters} total={d.products.length} layout={gridLayout(c.var.theme)} paging={{ page: pg.page, pages: pg.pages, count: pg.total, base: listBase(c, sort, 'manual', filters) }} />;
  return page(c, pg.page > 1 ? t('Shop · Page {n}', { n: pg.page }) : t('Shop'), <>
    <GroupSections group="collection" ctx={{ ...ctx, main }} />
    <ShopDataScript data={shopData(d.products, d.stock, d.rate, d.backorder)} />
  </>, { description: c.var.storeDescription, active: 'shop', noindex: c.req.query('sort') !== undefined || filters.available || isNarrowed(filters), canonicalQuery: pg.page > 1 ? `?page=${pg.page}` : '', sections: true });
});

shop.get('/collections', async (c) => {
  const d = await load(c);
  const cols = await loadCollections(c.env.DB, { status: 'active' });
  const items = cols.map((col) => {
    const list = collectionProducts(col, d.products, d.stock);
    return { c: col, count: list.length, image: col.image ?? list[0]?.image ?? null };
  });
  return page(c, t('Collections'), <CollectionsPage items={items} />, { description: c.var.storeDescription, active: 'shop' });
});

shop.get('/collections/all', (c) => c.redirect('/shop', 301));

/** Everything a visitor may see, searched in memory (core/search.ts). */
export async function storeSearch(c: Context<AppEnv>, q: string): Promise<{ d: Loaded; r: SearchResult }> {
  const d = await load(c);
  const [collections, pages, posts, entries] = await Promise.all([
    loadCollections(c.env.DB, { status: 'active' }),
    loadPages(c.env.DB, { published: true }),
    loadArticles(c.env.DB, { live: true, limit: 100 }),
    shownEntries(c.env.DB, { withPages: true, limit: CONTENT_LIMITS.searched }),
  ]);
  return { d, r: searchStore(q, { products: d.products, collections, pages, articles: posts.articles, entries }) };
}

shop.get('/search', async (c) => {
  const q = (c.req.query('q') ?? '').slice(0, MAX_QUERY);
  if (!q.trim()) {
    return page(c, t('Search'), <SearchPage q="" r={null} stock={{}} rate={null} />, { noindex: true, active: 'search' });
  }
  const { d, r } = await storeSearch(c, q);
  return page(c, t('Search: {q}', { q: q.trim() }), <>
    <SearchPage q={q} r={r} stock={d.stock} backorder={d.backorder} rate={d.rate} />
    <ShopDataScript data={shopData(d.products, d.stock, d.rate, d.backorder)} />
  </>, { noindex: true, active: 'search' });
});

shop.get('/collections/:handle', async (c) => {
  const col = await getCollection(c.env.DB, c.req.param('handle'));
  if (!col || (col.status !== 'active' && !c.var.themeEditor)) return c.notFound();
  const d = await load(c);
  const sort = sortOf(c, col.sort);
  const sales = sort === 'best-selling' ? await unitsSold(c.env.DB) : {};
  const all = collectionProducts(col, d.products, d.stock, sales, sort);
  const { facets, filters } = filtersOf(c, all);
  const list = applyFilters(all, d.stock, filters);
  const ctx = await templateCtx(c, d, 'collection');
  const pg = paginate(list, c.req.query('page'));
  const fields = await entityFields(c.env.DB, 'collection', col.handle);
  const main = <ShopIndexPage fields={fields} products={pg.items} stock={d.stock} backorder={d.backorder} rate={d.rate} title={col.title} description={col.description} image={col.image} sort={sort} facets={facets} filters={filters} total={all.length} layout={gridLayout(c.var.theme)} paging={{ page: pg.page, pages: pg.pages, count: pg.total, base: listBase(c, sort, col.sort, filters) }} />;
  return page(c, `${col.seoTitle || col.title}${pg.page > 1 ? ` · ${t('Page {n}', { n: pg.page })}` : ''}`, <>
    <GroupSections group="collection" ctx={{ ...ctx, main, fields: { resource: 'collection', values: fields } }} />
    <ShopDataScript data={shopData(d.products, d.stock, d.rate, d.backorder)} />
  </>, {
    sections: true,
    description: col.seoDescription || col.description.split('\n')[0]?.slice(0, 200) || c.var.storeDescription,
    image: col.image ? `${siteUrl(c)}${productImageUrl(col.image)}` : undefined,
    active: 'shop', noindex: c.req.query('sort') !== undefined || filters.available || isNarrowed(filters), canonicalQuery: pg.page > 1 ? `?page=${pg.page}` : '',
  });
});

shop.get('/shop/cart', async (c) => {
  const d = await load(c);
  return page(c, t('Cart'), <><CartPage /><ShopDataScript data={shopData(d.products, d.stock, d.rate, d.backorder)} /></>, { noindex: true, active: 'cart' });
});

// The cart of a shop front of the owner's own (core/storefrontApi.ts cartLink), or of an AI assistant. It, or its key, is in the part of the address that no
// server is sent, so shop.js reads it, asks POST /api/cms/cart/open what of it is on sale, and goes on to the cart.
shop.get('/shop/cart/open', (c) => {
  if (!c.var.settings.storefront_api && !(c.var.settings.ucp_catalog && c.var.settings.ucp_checkout)) return c.notFound();
  c.header('referrer-policy', 'no-referrer');
  return page(c, t('Your cart'), <div class="section narrow card empty" data-open-cart>
    <b data-opening role="status">{t('Loading your cart…')}</b>
    <div data-open-failed role="alert" hidden><b>{t('This cart can’t be opened')}</b><p class="muted">{t('Nothing in it is on sale any more, or the link is not complete.')}</p><a href="/shop" data-back-to-front>{t('Back to the shop →')}</a></div>
    <noscript><p class="muted">{t('Turn on JavaScript in your browser to open this cart.')}</p></noscript>
  </div>, { noindex: true });
});

shop.get('/shop/checkout', async (c) => {
  const zones = await shippingZones(c.env.DB, c.var.settings);
  const d = await load(c);
  const siteKey = c.env.PUBLIC_TURNSTILE_SITE_KEY ?? '';
  const reminder = c.var.settings.abandoned_checkouts ? await abandonedReminder(c.env.DB) : null;
  const skipped = skipTurnstile(c.env, c.req.url, c.req.header('host'));
  const cu = c.var.customer;
  const credit = creditOn(c.var.settings) && cu?.email_verified_at ? await creditBalance(c.env.DB, cu.id) : 0;
  // Cards already sold stay spendable after the setting is turned off.
  const giftBox = giftCardsOn(c.var.settings) || await anyCardWithBalance(c.env.DB);
  return page(c, t('Checkout'), <>
    <CheckoutPage blocks={await shownBlocks(c.env.DB)} siteKey={siteKey} turnstileSkipped={skipped} paymentsReady={checkoutOpen(c.env)} saveCheckout={!!c.var.settings.abandoned_checkouts} reminder={!!reminder} contact={c.var.settings.contact_email} policies={c.var.policies} countries={zones.length ? shippableCountries(zones) : null} tips={tipSettings(c.var.settings)} credit={credit} giftCard={giftBox} business={!!c.var.settings.tax_business} company={c.var.company?.company ?? null} />
    <ShopDataScript data={shopData(d.products, d.stock, d.rate, d.backorder)} />
  </>, { noindex: true, active: 'cart' });
});

shop.get('/shop/order/received', async (c) => {
  const d = await load(c);
  return page(c, t('Request received'), <>
    <ReceivedPage contact={c.var.settings.contact_email} />
    <ShopDataScript data={shopData(d.products, d.stock, d.rate, d.backorder)} />
  </>, { noindex: true });
});

/** The review form's state after a failed send: what was typed, and why it didn't go. */
type ReviewAttempt = { values: ReviewFormProps['values']; error: { field: string; text: string } };

/**
 * The reviews block of a product page (views/reviews.tsx), or null while reviews are off.
 * A signed-in customer with a verified email writes without an email field, and gets the
 * verified badge when that email has a delivered order with the product.
 */
async function reviewsCtx(c: Context<AppEnv>, slug: string, attempt?: ReviewAttempt): Promise<ReviewsCtx | null> {
  if (!reviewsOn(c.var.settings)) return null;
  const db = c.env.DB;
  const page = Math.min(500, Math.max(1, parseInt(c.req.query('reviews') || '1', 10) || 1));
  const cu = c.var.customer?.email_verified_at ? c.var.customer : null;
  const [rating, { list, more }, verifiedOrder] = await Promise.all([
    ratingOf(db, slug), approvedReviews(db, slug, page), cu ? deliveredOrderFor(db, cu.email_key ?? await eidx(cu.email), slug) : Promise.resolve(null),
  ]);
  const skip = skipTurnstile(c.env, c.req.url, c.req.header('host'));
  return {
    slug, rating, list, page, more, store: c.var.settings.store_name, sent: c.req.query('review') === 'sent',
    form: {
      action: `/shop/${slug}/reviews`, siteKey: skip ? '' : (c.env.PUBLIC_TURNSTILE_SITE_KEY ?? ''), knownEmail: !!cu, verified: !!verifiedOrder,
      values: attempt?.values ?? { name: cu?.first_name ?? '' }, error: attempt?.error ?? null,
    },
  };
}

shop.get('/shop/:slug', (c) => productPage(c));

/**
 * A review from the product page. Everyone passes Turnstile and the attempt
 * limit; a typed email only stops a second review, it never earns the badge.
 */
shop.post('/shop/:slug/reviews', async (c) => {
  if (!reviewsOn(c.var.settings)) return c.notFound();
  const db = c.env.DB;
  const p = await getProduct(db, c.req.param('slug'));
  if (!p || p.status !== 'active') return c.notFound();
  const f = await c.req.parseBody();
  const one = (x: unknown) => String(Array.isArray(x) ? x[0] : x ?? '');
  const values = { rating: one(f.rating), title: one(f.title).slice(0, 200), body: one(f.body).slice(0, 4000), name: one(f.name).slice(0, 100), email: one(f.email).trim().slice(0, 254) };
  const fail = (field: string, text: string, status = 400) => productPage(c, { values, error: { field, text } }, status);
  if (one(f.website)) return c.redirect(`/shop/${p.slug}?review=sent#reviews`, 303); // bots: say thanks, save nothing
  const cu = c.var.customer?.email_verified_at ? c.var.customer : null;
  if (!cu && !EMAIL_RE.test(values.email)) return fail('email', t('Enter the email address you can be reached at. It is never shown.'));
  const emailIdx = cu ? cu.email_key ?? await eidx(cu.email) : await eidx(values.email);
  if (await tooManyAttempts(c, 'review', emailIdx)) return fail('form', t('Too many reviews from here just now. Try again in a while.'), 429);
  if (!(await verifyTurnstile(c, one(f['cf-turnstile-response'])))) return fail('form', t('The bot check didn’t pass. Try again.'));
  await recordFailure(c, 'review', emailIdx); // counts every send toward the limit
  const parsed = parseReview(f);
  if (!parsed.ok) return fail(parsed.field, parsed.error);
  const orderId = cu ? await deliveredOrderFor(db, emailIdx, p.slug) : null;
  const r = await submitReview(db, { slug: p.slug, input: parsed.v, emailIdx, orderId, replace: !!cu });
  if (!r.ok) return fail('form', r.error, 409);
  await announceReview(c.env, (() => { try { return c.executionCtx; } catch { return null; } })(), r, p.slug, parsed.v.rating, !!orderId);
  return c.redirect(`/shop/${p.slug}?review=sent#reviews`, 303);
});

async function productPage(c: Context<AppEnv>, attempt?: ReviewAttempt, status = 200) {
  const db = c.env.DB;
  await seedCatalog(db);
  const p = await getProduct(db, c.req.param('slug') ?? '');
  if (!p || p.status !== 'active') return c.notFound();
  const reviews = await reviewsCtx(c, p.slug, attempt);
  if (reviews) p.rating = reviews.rating;
  // A template with only its main section needs just this product; extra sections (featured products…) need the catalog.
  const extra = (c.var.theme.groups.product?.length ?? 0) > 1;
  const d = extra ? await load(c) : null;
  const [stock, rate] = d ? [{ bySlug: d.stock, backorder: d.backorder }, d.rate] : await Promise.all([
    readShopStock(db, [p]),
    getBtcRate((x) => { try { c.executionCtx.waitUntil(x); } catch { /* no ctx */ } }),
  ]);
  const m = mainOf(c.var.theme, 'product', 'product-main');
  const layout: ProductLayout = { gallery: m.gallery_position === 'right' ? 'right' : 'left', breadcrumb: m.show_breadcrumb !== false, description: m.show_description !== false, specs: m.show_specs !== false, fields: m.show_custom_fields !== false };
  const ctx: RenderCtx = d ? await templateCtx(c, d, 'product') : { theme: c.var.theme, settings: c.var.settings, customer: c.var.customer ?? null, editor: c.var.themeEditor, turnstileKey: turnstileKey(c) };
  const { results: planRows } = await db.prepare('SELECT * FROM subscription_plans WHERE product_slug = ?1 AND active = 1 ORDER BY interval DESC, interval_count, id').bind(p.slug).all<Plan>();
  const plans = planRows.map((x) => ({ id: x.id, label: planLabel(x), discountPct: x.discount_pct }));
  const fields = await entityFields(db, 'product', p.slug);
  // Quantity and wholesale prices (core/priceRules.ts). Segment rules show only to a signed-in member, whose page is never cached.
  const priceRules = p.pwyw || p.giftCard ? [] : await loadPriceRules(db);
  let offers: ReturnType<typeof productOffers> = [];
  if (priceRules.length) {
    const [[line], segments] = await Promise.all([
      cartLines(db, [{ slug: p.slug, quantity: 1, unitPriceCents: p.priceCents }], [p], priceRules),
      customerSegments(db, c.var.customer?.email_verified_at ? c.var.customer.id : null, priceRules),
    ]);
    offers = productOffers(line, priceRules, segments);
  }
  // A bundle lists its items (core/bundles.ts).
  let contents: BundleContent[] = [];
  if (p.bundle) {
    const items = await getProducts(db, p.bundle.items.map((i) => i.key));
    // Nothing is listed while an item is unpublished: its name is not the public's yet (or any more).
    const listed = p.bundle.items.every((i) => items.get(splitKey(i.key).slug)?.status === 'active');
    contents = (listed ? p.bundle.items : []).map((i) => {
      const { slug, variantId } = splitKey(i.key);
      const item = items.get(slug);
      const v = variantId ? item?.variants.find((x) => x.id === variantId) : null;
      return {
        quantity: i.quantity,
        name: item ? `${item.name}${v ? ` — ${v.title}` : ''}` : i.name,
        href: `/shop/${slug}${v ? `?variant=${v.id}` : ''}`,
      };
    });
  }
  const main = <ProductPage contents={contents} offers={offers} fields={fields} p={p} stock={stock.bySlug} backorder={stock.backorder} rate={rate} variant={c.req.query('variant')} layout={layout} plans={p.pwyw || currentCatalog() ? [] : plans} signedIn={!!c.var.customer?.email_verified_at} />;
  // Automatic related products (core/related.ts): from the full catalog, with their own stock.
  const catalog = d ? d.products : await loadProducts(db, { status: 'active' });
  const rel = d ? stock : await readShopStock(db, catalog);
  const relStock = rel.bySlug;
  const related = await withRatings(db, c.var.settings, relatedProducts(p, catalog, (x) => (x.variants.length ? x.variants.map((vv) => vv.key) : [x.slug]).some((k) => (relStock[k] ?? 1) > 0 || !!rel.backorder[k])));
  const seo = productSeo(p, c.var.storeDescription);
  const url = `${siteUrl(c)}/shop/${p.slug}`;
  const image = p.image ? `${siteUrl(c)}${productImageUrl(p.image)}` : undefined;
  const inStock = (p.variants.length ? p.variants.map((v) => v.key) : [p.slug]).some((k) => (stock.bySlug[k] ?? 1) > 0);
  const onBackorder = !inStock && !!stock.backorder[p.slug];
  return page(c, seo.title, <>
    <GroupSections group="product" ctx={{ ...ctx, main, related, reviews, fields: { resource: 'product', values: fields }, stock: { ...ctx.stock, ...relStock }, backorder: { ...ctx.backorder, ...rel.backorder } }} />
    <ShopDataScript data={shopData(d ? d.products : [p, ...related], { ...stock.bySlug, ...relStock }, rate, { ...stock.backorder, ...rel.backorder })} />
  </>, {
    description: seo.description, image, ogType: 'product',
    jsonLd: [
      // Ratings and reviews only from approved reviews, and only while reviews are on.
      { ...productLd(p, { url, image, currency: currentMoney()?.currency ?? CURRENCY, inStock, backorder: onBackorder, description: seo.description }), ...(reviews ? reviewsLd(reviews.rating, reviews.page === 1 ? reviews.list : (await approvedReviews(db, p.slug, 1)).list) : {}) },
      breadcrumbLd([{ name: t('Home'), url: siteUrl(c) }, { name: t('Shop'), url: `${siteUrl(c)}/shop` }, { name: p.name, url }]),
    ],
    active: 'shop', sections: true, status,
  });
}

// ── Review links (signed for one delivered order and one product) ────────
/**
 * The link in review request emails and on the order page. It proves the
 * buyer's email, so the review is verified and can be rewritten (back to the
 * queue). No Turnstile: the signed link already keeps bots out.
 */
async function reviewLinkPage(c: Context<AppEnv>, attempt?: ReviewAttempt, status = 200) {
  if (!reviewsOn(c.var.settings)) return c.notFound();
  const db = c.env.DB;
  const orderId = c.req.param('order') ?? '', slug = c.req.param('slug') ?? '';
  const bad = (msg: string) => page(c, t('Write a review'), <section class="section narrow"><h1>{t('Write a review')}</h1><p class="muted">{msg}</p><p><a href="/shop">{t('Back to the shop')}</a></p></section>, { noindex: true, status: 404 });
  if (!(await checkReviewToken(c.env.ORDER_LINK_SECRET, orderId, slug, c.req.query('t')))) return bad(t('This review link isn’t valid. Use the link from your email or your order page.'));
  // They bought it, so they can review it, whoever may buy it now.
  const [p, ord] = await Promise.all([outsideCatalog(() => getProduct(db, slug)), reviewableOrder(db, orderId, slug)]);
  if (!p || p.status !== 'active' || !ord) return bad(t('This product can be reviewed once your order has been delivered.'));
  const existing = await db.prepare('SELECT rating, title, body, display_name FROM product_reviews WHERE product_slug = ?1 AND email_idx = ?2').bind(slug, ord.emailIdx).first<{ rating: number; title: string; body: string; display_name: string }>();
  let name = existing?.display_name ?? '';
  if (!name) { const { getOrder } = await import('../lib/orders'); const o = await getOrder(db, orderId); name = (o && !o.pii_erased_at ? o.buyer_name : '').split(/\s+/)[0] ?? ''; }
  const values = attempt?.values ?? (existing ? { rating: String(existing.rating), title: existing.title, body: existing.body, name } : { name });
  return page(c, t('Review {name}', { name: p.name }), (
    <section class="section narrow">
      <h1>{t('Review {name}', { name: p.name })}</h1>
      <p class="muted">{existing ? t('You reviewed this product before. Sending again replaces your review, and it is read again before it appears.') : t('Thank you for your order. Your review will carry a verified-buyer badge.')}</p>
      <ReviewForm action={`/reviews/write/${encodeURIComponent(orderId)}/${encodeURIComponent(slug)}?t=${c.req.query('t')}`} siteKey="" knownEmail verified values={values} error={attempt?.error ?? null} submit={existing ? t('Update review') : t('Send review')} />
    </section>
  ), { noindex: true, status });
}

shop.get('/reviews/write/:order/:slug', (c) => reviewLinkPage(c));

shop.post('/reviews/write/:order/:slug', async (c) => {
  if (!reviewsOn(c.var.settings)) return c.notFound();
  const db = c.env.DB;
  const orderId = c.req.param('order'), slug = c.req.param('slug');
  if (!(await checkReviewToken(c.env.ORDER_LINK_SECRET, orderId, slug, c.req.query('t')))) return reviewLinkPage(c);
  const ord = await reviewableOrder(db, orderId, slug);
  const p = await outsideCatalog(() => getProduct(db, slug));
  if (!ord || !p || p.status !== 'active') return reviewLinkPage(c);
  const f = await c.req.parseBody();
  const one = (x: unknown) => String(Array.isArray(x) ? x[0] : x ?? '');
  const values = { rating: one(f.rating), title: one(f.title).slice(0, 200), body: one(f.body).slice(0, 4000), name: one(f.name).slice(0, 100) };
  if (one(f.website)) return c.redirect(`/shop/${slug}?review=sent#reviews`, 303);
  if (await tooManyAttempts(c, 'review', ord.emailIdx)) return reviewLinkPage(c, { values, error: { field: 'form', text: t('Too many reviews from here just now. Try again in a while.') } }, 429);
  await recordFailure(c, 'review', ord.emailIdx);
  const parsed = parseReview(f);
  if (!parsed.ok) return reviewLinkPage(c, { values, error: { field: parsed.field, text: parsed.error } }, 400);
  const r = await submitReview(db, { slug, input: parsed.v, emailIdx: ord.emailIdx, orderId, replace: true });
  if (!r.ok) return reviewLinkPage(c, { values, error: { field: 'form', text: r.error } }, 409);
  await announceReview(c.env, (() => { try { return c.executionCtx; } catch { return null; } })(), r, slug, parsed.v.rating, !!orderId);
  return page(c, t('Thank you'), (
    <section class="section narrow">
      <h1>{t('Thank you for your review')}</h1>
      <p class="muted">{t('It will appear on the product page once the shop has read it.')}</p>
      <p><a class="btn" href={`/shop/${slug}`}>{t('Back to {name}', { name: p.name })}</a></p>
    </section>
  ), { noindex: true });
});

shop.get('/pay-with-bitcoin', (c) =>
  page(c, t('How paying with Bitcoin works'), <PayInfoPage contact={c.var.settings.contact_email} />, { description: t('On-chain Bitcoin payments: how ordering, invoices and shipping work.') }));

// ── Contact form (theme section "Contact form"; views/contact.tsx) ──────
/**
 * Emails a shopper's message to the store's contact address. Nothing is stored. It passes the
 * attempt limit and Turnstile, and can only ever reach the merchant, so it is no mail relay.
 * A failed send shows the form again with what was typed.
 */
shop.post('/contact', async (c) => {
  if (!hasContactForm(c.var.theme)) return c.notFound();
  const f = await c.req.parseBody();
  const one = (x: unknown) => String(Array.isArray(x) ? x[0] : x ?? '');
  const values = {
    name: one(f.name).replace(/[\u0000-\u001F\u007F]+/g, ' ').trim().slice(0, MAX_CONTACT_NAME),
    email: one(f.email).trim().slice(0, 254),
    message: one(f.message).replace(/\r\n?/g, '\n').trim().slice(0, MAX_CONTACT_MESSAGE),
  };
  // Where to go afterwards. A form shown again after an error posts from /contact itself, so it carries the first page along.
  const returnTo = (() => {
    let path = one(f.back);
    if (!path) {
      try {
        const u = new URL(c.req.header('referer') ?? '');
        if (u.origin === new URL(c.req.url).origin) path = u.pathname + u.search;
      } catch { /* no referrer */ }
    }
    path = safeNext(path);
    // Only the form's own address (also under a language prefix): a page called /pages/contact is a fine place to return to.
    return /^(\/[a-z]{2})?\/contact\/?(\?|$)/.test(path) ? '/' : path;
  })();
  const fail = (field: 'email' | 'message' | 'form', text: string, status = 400) =>
    page(c, t('Contact us'), (
      <section class="section t-contact">
        <div class="page-title"><h1>{t('Contact us')}</h1></div>
        <ContactForm siteKey={turnstileKey(c)} attempt={{ values, back: returnTo, error: { field, text } }} />
      </section>
    ), { noindex: true, status, sections: true });
  const sent = () => { flash(c, 'ok', t('Thanks, your message has been sent.')); return c.redirect(returnTo, 303); };
  if (one(f.website)) return sent(); // bots: say thanks, send nothing
  if (!isEmail(values.email)) return fail('email', t('Enter the email address we can answer you at.'));
  if (!values.message) return fail('message', t('Write a message first.'));
  const who = values.email.toLowerCase();
  if (await tooManyAttempts(c, 'contact', who)) return fail('form', t('Too many messages from here just now. Try again in a while.'), 429);
  if (!(await verifyTurnstile(c, one(f['cf-turnstile-response'])))) return fail('form', t('The bot check didn’t pass. Try again.'));
  await recordFailure(c, 'contact', who); // counts every send toward the limit
  const to = c.var.settings.contact_email;
  const r = await sendMail(c.env, { to, ...contactFormEmail(c.var.settings, values) });
  if (!r.ok) return fail('form', t('Your message couldn’t be sent. Please write to {email} instead.', { email: to }), 502);
  return sent();
});

// ── Pages, blogs, policies (core/content.ts) ────────────────────────────
shop.get('/pages/:handle', async (c) => {
  const p = await getPage(c.env.DB, c.req.param('handle'));
  if (!p || p.status !== 'published') return c.notFound();
  // The page's own template, if the live theme still has it. The theme editor can preview another with ?template=<id> (or `default`).
  const override = c.var.themeEditor ? c.req.query('template') : undefined;
  const wanted = override !== undefined ? (override === 'default' ? '' : override) : p.template;
  const group = wanted && c.var.theme.groups[`page-${wanted}`] ? `page-${wanted}` : 'page';
  const d = (c.var.theme.groups[group]?.length ?? 0) > 1 ? await load(c) : null;
  const ctx: RenderCtx = d ? await templateCtx(c, d, group) : { theme: c.var.theme, settings: c.var.settings, customer: c.var.customer ?? null, editor: c.var.themeEditor, turnstileKey: turnstileKey(c) };
  const m = mainOf(c.var.theme, group, 'page-content');
  const layout: PageLayout = { width: m.width === 'wide' ? 'wide' : 'narrow', alignment: m.alignment === 'center' ? 'center' : 'left', showTitle: m.show_title !== false };
  return page(c, p.seoTitle || p.title, <>
    <GroupSections group={group as any} ctx={{ ...ctx, main: <ContentPage title={p.title} body={p.body} layout={layout} /> }} />
    {d ? <ShopDataScript data={shopData(d.products, d.stock, d.rate, d.backorder)} /> : null}
  </>, { description: pageDescription(p), noindex: false, sections: true });
});

// ── Content types with pages (core/contentTypes.ts) ─────────────────────
shop.get('/info/:type', async (c) => {
  const type = await shownType(c.env.DB, c.req.param('type'));
  if (!type) return c.notFound();
  const entries = await shownEntries(c.env.DB, { type: type.handle });
  return page(c, type.name, <EntriesPage type={type} entries={entries} />, { description: type.description.slice(0, 300) || c.var.storeDescription, noindex: !entries.length });
});
shop.get('/info/:type/:entry', async (c) => {
  const { type, entry } = c.req.param(), [e] = await shownEntries(c.env.DB, { wanted: [{ type, handle: entry }], withPages: true });
  if (!e) return c.notFound();
  const used = new Set((await usersOf(c.env.DB, type, entry)).filter((x) => x.resource === 'product').map((x) => x.id)), d = used.size ? await load(c) : null, products = d ? d.products.filter((p) => used.has(p.slug)) : [];
  return page(c, e.title, <>
    <EntryPage e={e} products={products} stock={d?.stock ?? {}} backorder={d?.backorder} rate={d?.rate ?? null} />
    {d ? <ShopDataScript data={shopData(d.products, d.stock, d.rate, d.backorder)} /> : null}
  </>, { description: e.seoDescription || plainText(entryText(e, e.of), 200) || c.var.storeDescription, image: e.image ? `${siteUrl(c)}${productImageUrl(e.image)}` : undefined });
});

const PER_PAGE = 12;
shop.get('/blogs/:blog', async (c) => {
  const blog = await getBlog(c.env.DB, c.req.param('blog'));
  if (!blog) return c.notFound();
  const tag = (c.req.query('tag') ?? '').trim().toLowerCase().slice(0, 40) || null;
  const n = Math.max(1, Math.min(1000, parseInt(c.req.query('page') ?? '1', 10) || 1));
  const { articles, total } = await loadArticles(c.env.DB, { blog: blog.handle, live: true, tag: tag ?? undefined, limit: PER_PAGE, offset: (n - 1) * PER_PAGE });
  const { results } = await c.env.DB.prepare(
    `SELECT DISTINCT j.value AS tag FROM articles a, json_each(a.tags) j
     WHERE a.blog = ?1 AND a.status = 'published' AND a.published_at <= ?2 ORDER BY j.value LIMIT 30`,
  ).bind(blog.handle, Date.now()).all<{ tag: string }>();
  return page(c, tag ? `${blog.title} · ${tag}` : blog.title,
    <BlogPage blog={blog} articles={articles} page={n} pages={Math.max(1, Math.ceil(total / PER_PAGE))} tag={tag} tags={(results ?? []).map((r) => r.tag)} />,
    { description: `${blog.title} from ${c.var.settings.store_name}.`, noindex: !!tag || n > 1 });
});

shop.get('/blogs/:blog/feed.atom', async (c) => {
  const blog = await getBlog(c.env.DB, c.req.param('blog'));
  if (!blog) return c.notFound();
  const { articles } = await loadArticles(c.env.DB, { blog: blog.handle, live: true, limit: 20 });
  return c.body(atomFeed(siteUrl(c), c.var.settings.store_name, blog, articles), 200, { 'content-type': 'application/atom+xml; charset=utf-8', 'cache-control': 'public, max-age=600' });
});

shop.get('/blogs/:blog/:handle', async (c) => {
  const blog = await getBlog(c.env.DB, c.req.param('blog'));
  const a = blog ? await getArticle(c.env.DB, blog.handle, c.req.param('handle')) : null;
  if (!blog || !a || !isLive(a)) return c.notFound();
  return page(c, a.seoTitle || a.title, <ArticlePage blog={blog} a={a} />, {
    description: a.seoDescription || excerptOf(a, 160), image: a.image ? `${siteUrl(c)}${productImageUrl(a.image)}` : undefined, noindex: false,
  });
});

shop.get('/policies/:path', async (c) => {
  const def = policyByPath(c.req.param('path'));
  if (!def) return c.notFound();
  const p = (await loadPolicies(c.env.DB)).find((x) => x.kind === def.kind);
  if (!p || !p.body.trim()) return c.notFound();
  return page(c, p.title, <ContentPage title={p.title} body={p.body} updated={p.updatedAt} />, { description: plainText(p.body, 160), noindex: false });
});

// ── Cart recovery link (Orders → Abandoned checkouts → Send a recovery email) ──
shop.get('/shop/recover/:token', async (c) => {
  const row = await checkoutForRecovery(c.env.DB, c.req.param('token'), now());
  const notFound = () => page(c, t('Cart link'), <div class="section narrow card empty"><b>{t('This link has expired')}</b><p class="muted">{t('Your cart may have been ordered already, or the link is older than 30 days.')}</p><a href="/shop">{t('Back to the shop →')}</a></div>, { noindex: true });
  if (!row) return notFound();
  const pii = await openCheckoutPii(row);
  const priced = await priceLines(c.env.DB, savedLines(row, pii));
  const lines = priced.lines.filter((l) => l.available).map((l) => ({
    slug: l.slug, quantity: l.quantity,
    ...(l.plan ? { plan: l.plan, planLabel: l.planLabel } : {}),
    // Pay what you want: the amount the shopper chose comes back with the cart (checked again at checkout).
    ...(l.amount !== undefined ? { amount: l.amount } : {}),
    ...(l.addons ? { addons: l.addons } : {}),
  }));
  if (!lines.length) return notFound();
  const token = await adoptCheckout(c.env.DB, row.id);
  const data = JSON.stringify({ lines, token, email: pii?.email ?? '' });
  c.header('referrer-policy', 'no-referrer');
  return page(c, t('Your cart'), <div class="section narrow card empty" data-recover={data}><b>{t('Restoring your cart…')}</b><a href="/shop/checkout">{t('Continue to checkout →')}</a></div>, { noindex: true });
});

// ── Password page (lib/storefrontLock.ts) ─────────────────────────────────
const PASSWORD_TRIES = 10;
const PASSWORD_WINDOW = 15 * 60_000;
const passwordPage = (c: Context<AppEnv>, next: string, error?: string, status: 200 | 401 | 429 = 200) =>
  c.html(<PasswordPage settings={c.var.settings} theme={c.var.theme} next={next} error={error} editor={c.var.themeEditor} flash={c.var.flash} />, status, { 'x-robots-tag': 'noindex, nofollow' });

shop.get('/password', async (c) => {
  const next = safeNext(c.req.query('next'));
  // The theme editor previews the page whether or not protection is on.
  if (c.var.themeEditor) return passwordPage(c, next);
  if (!c.var.settings.storefront_lock) return c.redirect(next, 302);
  if (await hasStorefrontPass(c, await storefrontPassword(c.env.DB))) return c.redirect(next, 302);
  return passwordPage(c, next);
});

shop.post('/password', async (c) => {
  const body = await c.req.parseBody();
  const next = safeNext(body.next);
  if (!c.var.settings.storefront_lock) return c.redirect(next, 303);
  // Per-IP budget in the shared attempts table: guessing stays slow.
  if ((await claimIpSlot(c.env.DB, `spw:${clientIp(c)}`, PASSWORD_TRIES, Date.now(), PASSWORD_WINDOW)) == null) {
    return passwordPage(c, next, t('Too many tries. Please wait 15 minutes.'), 429);
  }
  let stored = await storefrontPassword(c.env.DB);
  const input = typeof body.password === 'string' ? body.password.slice(0, 200) : '';
  if (!(await passwordMatches(input, stored, c.env.PASSWORD_PEPPER))) return passwordPage(c, next, t('That password isn’t right.'), 401);
  // A plain-text password saved before 1.6.0 is hashed now, if the every-minute job has not done it yet.
  const up = await upgradeStorefrontPassword(c.env.DB, c.env.PASSWORD_PEPPER, stored);
  // Someone else changed the row in the meantime (the owner saved a new password, or the job hashed it): the cookie
  // is only for what is stored now, so the typed password must match that too.
  if (!up.changed && up.value !== stored && !(await passwordMatches(input, up.value, c.env.PASSWORD_PEPPER))) {
    return passwordPage(c, next, t('That password isn’t right.'), 401);
  }
  stored = up.value;
  await grantStorefrontPass(c, stored);
  return c.redirect(next, 303);
});

shop.get('/robots.txt', (c) =>
  c.text(`User-agent: *\nDisallow: /admin\nDisallow: /account\nDisallow: /api/\nDisallow: /shop/cart\nDisallow: /shop/checkout\nDisallow: /shop/order/\nDisallow: /search\nSitemap: ${siteUrl(c)}/sitemap.xml\n`, 200, { 'cache-control': 'public, max-age=3600' }));

shop.get('/sitemap.xml', async (c) => {
  await seedCatalog(c.env.DB);
  const products = await loadProducts(c.env.DB, { status: 'active' });
  const cols = await loadCollections(c.env.DB, { status: 'active' });
  const [pages, blogs, posts, policies, entries] = await Promise.all([
    loadPages(c.env.DB, { published: true }), loadBlogs(c.env.DB), loadArticles(c.env.DB, { live: true, limit: 100 }), publishedPolicies(c.env.DB), linkedEntries(c.env.DB),
  ]);
  const urls = [
    '/', '/shop', '/collections', '/pay-with-bitcoin', ...cols.map((x) => `/collections/${x.handle}`), ...products.map((p) => `/shop/${p.slug}`),
    ...pages.map((p) => `/pages/${p.handle}`), ...blogs.map((b) => `/blogs/${b.handle}`), ...posts.articles.map((a) => `/blogs/${a.blog}/${a.handle}`),
    ...policies.map((p) => `/policies/${p.path}`), ...new Set(entries.map((e) => typePath(e.type))), ...entries.map((e) => entryPath(e.type, e.handle)),
  ];
  // With more than one language: every page in every language, each entry listing the others (hreflang).
  const { def, others } = c.var.site ?? shopLanguages(c.var.settings);
  const entry = (u: string) => {
    if (!others.length || !listedInLanguages(u)) return `  <url><loc>${siteUrl(c)}${u}</loc></url>`;
    const alt = alternates(siteUrl(c), u, def, others);
    const links = alt.map((a) => `<xhtml:link rel="alternate" hreflang="${a.lang}" href="${escapeHtml(a.href)}"/>`).join('');
    return alt.filter((a) => a.lang !== 'x-default').map((a) => `  <url><loc>${escapeHtml(a.href)}</loc>${links}</url>`).join('\n');
  };
  const ns = others.length ? ' xmlns:xhtml="http://www.w3.org/1999/xhtml"' : '';
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"${ns}>\n${urls.map(entry).join('\n')}\n</urlset>\n`;
  return c.body(xml, 200, { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'public, max-age=3600' });
});

export default shop;
