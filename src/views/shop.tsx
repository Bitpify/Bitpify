// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { EntryBody, FieldList } from './customFields';
import { entryPath, entryText, typePath, type ContentType, type ShownEntry } from '../core/contentTypes';
import type { FieldValue } from '../core/customFields';
import { EAGER_CARDS, imageSrcSet, SIZES } from '../core/images';
import type { PublicPlan } from '../core/subscriptions';
import { fitQuantity, hasQuantityRule, quantityRule, type QuantityRule } from '../core/quantityRules';
import type { Offer } from '../core/priceRules';
import type { FC } from 'hono/jsx';
import { Stars } from './reviews';
import { raw } from 'hono/html';
import { inline, renderMarkdown } from '../core/markdown';
import { partKey, PART_LIMITS, type Part, type Place } from '../core/checkoutParts';
import { saleOf } from '../core/pricing';
import type { Product, Variant } from '../core/catalog';
import type { Collection, CollectionSort } from '../core/collections';
import { pageWindow } from '../core/paging';
import { currentMarket, currentMoney, marketJson, type MarketJson, shownOf } from '../core/market.ts';
import { formatMoney, CURRENCY, productImageUrl } from '../core/catalog';
import { isNarrowed, priceValue, type Facets, type Filters } from '../core/filters';
import { LIMITS } from '../core/orderLimits';
import { overpaymentThresholdLabel, paymentPolicy } from '../core/paymentPolicy';
import { stockLabel } from '../core/stock';
import { fmtDate, money } from '../lib/util';
import { dueDate } from '../core/terms';
import { OPTIONAL_ACK, PAY_INFO_PATH, PHONE_POLICY, REASSURANCE, STORE_NAME, TAGLINE } from '../core/store';
import { LIVE_RETENTION } from '../core/retentionPolicy';
import { centsToSats, formatBtc, isRateExpired, satsToInput, type BtcRate } from '../lib/btcRate';
import { centsToInput } from '../lib/util';
import { publicAddons, type PublicAddon } from '../core/addons';
import { PWYW_HARD_MAX, type PwywTerms, type TipSettings } from '../core/pwyw';
import { Icon } from './ui';
import type { SearchResult } from '../core/search';
import { MAX_QUERY } from '../core/search';
import { COMPACT_ABOVE, packedOf, type PackedProduct } from '../core/packedVariants';
import { plainText } from '../core/markdown';
import { dateLocale, numberLocale, t, tj } from '../i18n/index.ts';
import { formatShipDate } from '../core/backorders';

/**
 * Storefront pages, rendered by the Worker. Browser code lives in
 * public/js/shop.js and reads its data from the #shop-data JSON block, so
 * prices shown in the browser are the server's, never recomputed from input.
 */

export { COMPACT_ABOVE };

/** The currency a visitor reads and types amounts in. */
const shownCurrency = () => currentMoney()?.currency ?? CURRENCY;

export type ShopData = {
  currency: string;
  maxPerPiece: number;
  rate: BtcRate | null;
  invoiceHours: number;
  /** By stock key: a slug, or `<slug>:<variant id>` for each variant. */
  /** Products with more than COMPACT_ABOVE variants, packed (shop.js unpacks them into `products`). */
  packed?: Record<string, PackedProduct>;
  products: Record<string, { /** How many a buyer can order (core/quantityRules.ts); left out: 1 up to maxPerPiece. */ rule?: QuantityRule; name: string; variant: string | null; options: string[] | null; product: string; priceCents: number; wasCents?: number; /** Exact price in sats when the product is priced in BTC. */ priceSats?: number; wasSats?: number; image: string; stock: number | null; /** Ship date when the item can be backordered (core/backorders.ts). */ backorder?: string; preorder?: string; /** Percent of a pre-order paid at checkout (core/deposits.ts). */ deposit?: number; /** Pay what you want (core/pwyw.ts): the bounds and suggestion, in the product's price unit. The server checks them again. */ pwyw?: PwywTerms }>;
  /** What can be added to a product (core/addons.ts), by its slug. */
  addons?: Record<string, PublicAddon[]>;
  /** The visitor's market (core/market.ts): how store cents read in its currency. */
  market?: MarketJson;
};

export function shopData(products: readonly Product[], stock: Record<string, number | null>, rate: BtcRate | null, backorder: Record<string, string> = {}): ShopData {
  const bo = (key: string) => (backorder[key] ? { backorder: backorder[key] } : {});
  const ruled = (p: Product) => (hasQuantityRule(p) ? { rule: quantityRule(p) } : {});
  const market = currentMarket();
  return {
    currency: CURRENCY,
    ...(market ? { market: marketJson(market) } : {}),
    maxPerPiece: LIMITS.maxPerPiece,
    rate: rate && !isRateExpired(rate) ? rate : null,
    invoiceHours: paymentPolicy.invoiceExpiryHours,
    // A BTC-priced product without a rate can't be bought, so the browser doesn't get it.
    products: Object.fromEntries(products.filter((p) => !p.unpriced && p.variants.length <= COMPACT_ABOVE).flatMap((p): [string, ShopData['products'][string]][] => (p.variants.length
      ? p.variants.map((v) => [v.key, { name: p.name, variant: v.title, options: v.options, product: p.slug, priceCents: v.priceCents, ...(v.priceSats !== null ? { priceSats: v.priceSats } : {}), ...(saleOf(v.priceCents, v.compareAtCents) ? { wasCents: v.compareAtCents!, ...(v.compareAtSats !== null ? { wasSats: v.compareAtSats } : {}) } : {}), image: productImageUrl(v.image ?? p.image), stock: stock[v.key] ?? null, ...ruled(p), ...bo(v.key), ...(p.preorderNote ? { preorder: p.preorderNote, ...(p.depositPct ? { deposit: p.depositPct } : {}) } : {}) }])
      : [[p.slug, { name: p.name, variant: null, options: null, product: p.slug, priceCents: p.priceCents, ...(p.priceSats !== null ? { priceSats: p.priceSats } : {}), ...(saleOf(p.priceCents, p.compareAtCents) ? { wasCents: p.compareAtCents!, ...(p.compareAtSats !== null ? { wasSats: p.compareAtSats } : {}) } : {}), image: productImageUrl(p.image), stock: stock[p.slug] ?? null, ...ruled(p), ...bo(p.slug), ...(p.preorderNote ? { preorder: p.preorderNote, ...(p.depositPct ? { deposit: p.depositPct } : {}) } : {}), ...(p.pwyw ? { pwyw: p.pwyw } : {}) }]]))),
 
    ...packedOf(products.filter((p) => !p.unpriced && p.variants.length > COMPACT_ABOVE), stock, backorder),
    ...(products.some((p) => !p.unpriced && p.addons?.length) ? { addons: Object.fromEntries(products.filter((p) => !p.unpriced && p.addons?.length).map((p) => [p.slug, publicAddons(p)])) } : {}),
  };
}

/** JSON for a <script type="application/json"> block: `<` can't close the tag. */
export const ShopDataScript: FC<{ data: ShopData }> = ({ data }) => (
  <script type="application/json" id="shop-data">{raw(JSON.stringify(data).replace(/</g, '\\u003c'))}</script>
);

// Counts in the page language (the English text is the key, so each form is written out).
const hoursText = (n: number) => (n === 1 ? t('1 hour') : t('{n} hours', { n }));
const confirmationsText = (n: number) => (n === 1 ? t('1 on-chain confirmation') : t('{n} on-chain confirmations', { n }));
const confirmationsShort = (n: number) => (n === 1 ? t('1 confirmation') : t('{n} confirmations', { n }));

const estimateNote = () => t('Approximate. The invoiced BTC amount is fixed for {hours} after the invoice is created.', { hours: hoursText(paymentPolicy.invoiceExpiryHours) });

/**
 * A price, BTC first: the BTC amount on top and the store-currency value
 * below it, small. Products priced in BTC pass `sats` (exact); others are
 * converted at the shop rate. Without a fresh rate a fiat-priced product shows
 * its store-currency price only. shop.js `paintPrice` renders the same markup.
 */
export const Price: FC<{ cents: number; sats?: number | null; rate: BtcRate | null; size?: 'card' | 'product' | 'total'; note?: boolean; from?: boolean; was?: number | null; wasSats?: number | null; sale?: boolean; unpriced?: boolean }> = ({ cents, sats: exact, rate, size = 'card', note, from, was, wasSats, sale, unpriced }) => {
  const live = rate && !isRateExpired(rate) ? rate : null;
  const sats = exact ?? (live ? centsToSats(cents, live.perBtc) : null);
  const wasBtc = was ? (wasSats ?? (live ? centsToSats(was, live.perBtc) : null)) : null;
  const btc = sats !== null;
  const main = btc ? formatBtc(sats) : formatMoney(cents);
  const wasText = was ? (btc ? (wasBtc !== null ? formatBtc(wasBtc) : null) : formatMoney(was)) : null;
  // Under a BTC price: the store-currency value (≈ when it is the converted one).
  const sub = btc && !unpriced && (exact == null || live) ? `${exact != null ? '≈ ' : ''}${formatMoney(cents)}` : '';
  return (
    <div class={`sf-price price-${size}${btc ? '' : ' no-btc'}`} data-price data-cents={String(cents)} data-sats={exact != null ? String(exact) : undefined}>
      <span class="price-line">
        {sale ? <s class="price-was" data-price-was hidden={!wasText}>{wasText ? <><span class="sr-only">{t('Regular price')} </span>{wasText}</> : null}</s> : null}
        <span class="price-main" data-price-main>{from ? t('From') + ' ' : ''}{sale && wasText ? <span class="sr-only">{t('Sale price')} </span> : null}{main}</span>
        {sale ? <span class="sale-pill" data-sale-pill hidden={!was}>{was ? t('Save {percent}%', { percent: saleOf(cents, was)?.percentOff ?? 0 }) : ''}</span> : null}
      </span>
      <span class="price-sub" data-price-sub hidden={!sub}>{sub}</span>
      {note && btc && exact == null ? <span class="price-note">{estimateNote()}</span> : null}
    </div>
  );
};

/** The lowest BTC price of a BTC-priced product (variants included), or null. */
export const minSats = (p: Product): number | null => {
  if (p.priceUnit !== 'btc') return null;
  const list = p.variants.length ? p.variants.map((v) => v.priceSats ?? 0) : [p.priceSats ?? 0];
  return Math.min(...list);
};

const StockBadge: FC<{ qty: number | null; backorder?: string }> = ({ qty, backorder }) => {
  const waiting = !!backorder && qty !== null && qty <= 0;
  return <span id="stock-badge" class={`stock-badge ${qty === null ? 'unknown' : qty <= 0 && !waiting ? 'out' : 'in'}`}>{waiting ? t('On backorder') : stockLabel(qty, 'short')}</span>;
};

/** What the product page says under an item that can be backordered; shop.js rewrites it for the picked variant. */
const backorderText = (qty: number | null, date: string) =>
  qty !== null && qty <= 0 ? t('You pay now; we ship by {date}.', { date: formatShipDate(date, dateLocale()) }) : t('Orders beyond the stock shown ship by {date}.', { date: formatShipDate(date, dateLocale()) });

export const ProductCard: FC<{ p: Product; stock: number | null; backorder?: boolean; rate: BtcRate | null; eager?: boolean }> = ({ p, stock, backorder, rate, eager }) => (
  <a class="p-card" href={`/shop/${p.slug}`}>
    <div class="p-img">
      {p.image ? <img src={productImageUrl(p.image)} srcset={imageSrcSet(productImageUrl(p.image)) || undefined} sizes={SIZES.card} alt="" loading={eager ? 'eager' : 'lazy'} decoding={eager ? undefined : 'async'} /> : <Icon name="image" />}
      {p.images[1] ? <img class="p-img2" src={productImageUrl(p.images[1])} srcset={imageSrcSet(productImageUrl(p.images[1])) || undefined} sizes={SIZES.card} alt="" aria-hidden="true" loading="lazy" decoding="async" /> : null}
      {stock !== null && stock <= 0 ? backorder ? <span class="p-pre">{t('Backorder')}</span> : <span class="p-sold">{t('Sold out')}</span> : p.preorderNote ? <span class="p-pre">{t('Pre-order')}</span> : !p.variants.length && saleOf(p.priceCents, p.compareAtCents) ? <span class="p-pre p-sale">{t('Sale')}</span> : null}
    </div>
    <div class="p-body">
      <h3>{p.name}</h3>
      <Price cents={p.minPriceCents} sats={minSats(p)} unpriced={p.unpriced} rate={rate} from={!!p.pwyw || p.minPriceCents !== p.maxPriceCents || (minSats(p) !== null && p.variants.some((x) => x.priceSats !== minSats(p)))} wasSats={p.variants.length ? null : p.compareAtSats} was={p.variants.length ? null : saleOf(p.priceCents, p.compareAtCents)?.wasCents} sale={!p.variants.length && !!saleOf(p.priceCents, p.compareAtCents)} />
      {p.rating ? <Stars r={p.rating} small /> : null}
      {p.mintage ? <span class="p-meta">{t('Limited to {n}', { n: p.mintage.toLocaleString(numberLocale()) })}</span> : null}
    </div>
  </a>
);

// ── All products ────────────────────────────────────────────────────────
const paragraphs = (text: string) => text.split(/\n{2,}/).map((t) => t.trim()).filter(Boolean);

export const SORT_OPTIONS: { value: CollectionSort; label: string }[] = [
  { value: 'manual', label: 'Featured' }, { value: 'best-selling', label: 'Best selling' }, { value: 'title', label: 'Alphabetically, A–Z' },
  { value: 'price-asc', label: 'Price, low to high' }, { value: 'price-desc', label: 'Price, high to low' }, { value: 'newest', label: 'Date, new to old' },
];

/** All products, or one collection: heading, sort and an in-stock filter, product grid. */
export type GridLayout = { columns: string; showDescription: boolean; showImage: boolean; showFilters: boolean; showFields?: boolean };
export type ProductLayout = { gallery: 'left' | 'right'; breadcrumb: boolean; description: boolean; specs: boolean; fields?: boolean };
export type PageLayout = { width: 'narrow' | 'wide'; alignment: 'left' | 'center'; showTitle: boolean };
const GRID_DEFAULT: GridLayout = { columns: 'auto', showDescription: true, showImage: true, showFilters: true };
const PRODUCT_DEFAULT: ProductLayout = { gallery: 'left', breadcrumb: true, description: true, specs: true };

/** Numbered page links, server-rendered, so they work without JavaScript. `base` already holds sort and filter. */
export const Pagination: FC<{ page: number; pages: number; base: string }> = ({ page, pages, base }) => {
  const href = (p: number) => `${base}${base.includes('?') ? '&' : '?'}${p > 1 ? `page=${p}` : ''}`.replace(/[?&]$/, '') || '?';
  return (
    <nav class="pagination" aria-label={t('Pagination')}>
      {page > 1 ? <a class="btn" rel="prev" href={href(page - 1)}>{t('← Previous')}</a> : <span class="btn is-off" aria-disabled="true">{t('← Previous')}</span>}
      <ul>
        {pageWindow(page, pages).map((p) => p === null
          ? <li class="gap" aria-hidden="true">…</li>
          : <li>{p === page ? <span class="btn btn-primary" aria-current="page"><span class="sr-only">{t('Page')} </span>{p}</span> : <a class="btn" href={href(p)}><span class="sr-only">{t('Page')} </span>{p}</a>}</li>)}
      </ul>
      {page < pages ? <a class="btn" rel="next" href={href(page + 1)}>{t('Next →')}</a> : <span class="btn is-off" aria-disabled="true">{t('Next →')}</span>}
    </nav>
  );
};

const NO_FACETS: Facets = { options: [], price: false };
const NO_FILTERS: Filters = { available: false, min: null, max: null, options: {} };

/**
 * One drop-down per product option, and one for the price. They are <details> with their own
 * Apply button, so several values can be ticked before the page reloads, with or without script.
 */
const FilterMenus: FC<{ facets: Facets; filters: Filters }> = ({ facets, filters }) => {
  const priced = filters.min !== null || filters.max !== null;
  return (
    <>
      {facets.options.map((o) => {
        const chosen = filters.options[o.name] ?? [];
        return (
          <details class="facet" name="facet">
            <summary>{o.label}{chosen.length ? ` (${chosen.length})` : ''}</summary>
            <div class="facet-panel">
              {o.values.map((v, i) => <label class="check"><input type="checkbox" name={`o.${o.name}`} value={v} checked={chosen.includes(v)} /> {o.labels[i]}</label>)}
              <button class="btn" type="submit">{t('Apply')}</button>
            </div>
          </details>
        );
      })}
      {facets.price || priced ? (
        <details class="facet" name="facet">
          <summary>{t('Price')}{priced ? ' (1)' : ''}</summary>
          <div class="facet-panel">
            <label>{t('Minimum price')} ({shownCurrency()})<input type="number" name="min" min="0" step="0.01" inputmode="decimal" value={priceValue(filters.min)} /></label>
            <label>{t('Maximum price')} ({shownCurrency()})<input type="number" name="max" min="0" step="0.01" inputmode="decimal" value={priceValue(filters.max)} /></label>
            <button class="btn" type="submit">{t('Apply')}</button>
          </div>
        </details>
      ) : null}
    </>
  );
};

export const ShopIndexPage: FC<{
  products: Product[]; stock: Record<string, number | null>; backorder?: Record<string, string>; rate: BtcRate | null;
  title?: string; description?: string; image?: string | null; sort?: CollectionSort; facets?: Facets; filters?: Filters; total?: number; layout?: GridLayout;
  /** Which page of `count` products this is, and the URL (with sort and filter) the page links build on. */
  paging?: { page: number; pages: number; count: number; base: string };
  /** The collection's custom fields (core/customFields.ts). */
  fields?: FieldValue[];
}> = ({ products, stock, backorder = {}, rate, title = 'Shop', description, image: image0, sort = 'manual', facets = NO_FACETS, filters = NO_FILTERS, total, layout = GRID_DEFAULT, paging, fields = [] }) => {
  const count = paging?.count ?? products.length;
  const image = layout.showImage ? image0 : null;
  const { available } = filters;
  const narrowed = isNarrowed(filters);
  // Clearing keeps the sort order.
  const clear = sort === 'manual' ? '?' : `?sort=${sort}`;
  return (
  <section class="section">
    {layout.showDescription ? (
    <div class={`page-title${image ? ' with-image' : ''}`}>
      {image ? <img class="collection-image" src={productImageUrl(image)} alt="" /> : null}
      <div>
        <h1>{title}</h1>
        {description ? paragraphs(description).map((t) => <p class="muted">{t}</p>) : <p class="muted">{t('Prices in {currency}, paid in bitcoin.', { currency: shownCurrency() })}{rate ? ' ' + t('BTC amounts are estimates until your invoice.') : ''}</p>}
      </div>
    </div>
    ) : <h1 class="sr-only">{title}</h1>}
    {layout.showFields !== false && fields.some((f) => f.show) ? <div class="collection-fields"><FieldList fields={fields.filter((f) => f.show)} /></div> : null}
    {layout.showFilters ? (
    <form class="facets" method="get" data-autosubmit>
      <label class="check"><input type="checkbox" name="available" value="1" checked={available} /> {t('In stock only')}</label>
      <FilterMenus facets={facets} filters={filters} />
      <span class="muted">{total !== undefined && total !== count ? t('{n} of {total} products', { n: count, total }) : count === 1 ? t('1 product') : t('{n} products', { n: count })}</span>
      {narrowed ? <a href={clear}>{t('Clear filters')}</a> : null}
      <label class="facet-sort">{t('Sort by')}
        <select name="sort">{SORT_OPTIONS.map((o) => <option value={o.value} selected={o.value === sort}>{t(o.label)}</option>)}</select>
      </label>
      <noscript><button class="btn" type="submit">{t('Apply')}</button></noscript>
    </form>
    ) : null}
    {products.length
      ? <div class={`p-grid${layout.columns !== 'auto' ? ` cols-${layout.columns}` : ''}`}>{products.map((x, i) => <ProductCard p={x} stock={stock[x.slug] ?? null} backorder={!!backorder[x.slug]} rate={rate} eager={i < EAGER_CARDS} />)}</div>
      : narrowed
        ? <div class="card empty"><b>{t('No products match these filters')}</b><a href={clear}>{t('Clear filters')}</a></div>
        : <div class="card empty"><b>{available ? t('Nothing in stock here right now') : t('Nothing for sale yet')}</b>{available ? <a href="?">{t('Show sold-out items too')}</a> : t('Check back soon.')}</div>}
    {paging && paging.pages > 1 ? <Pagination page={paging.page} pages={paging.pages} base={paging.base} /> : null}
  </section>
  );
};

/** /info/<type>: every published entry of a content type that has pages. */
export const EntriesPage: FC<{ type: ContentType; entries: ShownEntry[] }> = ({ type, entries }) => (
  <section class="section">
    <div class="page-title"><div><h1>{type.name}</h1>{type.description ? <p class="muted">{type.description}</p> : null}</div></div>
    {entries.length ? (
      <div class="p-grid">
        {entries.map((e, i) => (
          <a class="p-card" href={entryPath(e.type, e.handle)}>
            <div class="p-img">{e.image ? <img src={productImageUrl(e.image)} srcset={imageSrcSet(productImageUrl(e.image)) || undefined} sizes={SIZES.card} alt="" loading={i < EAGER_CARDS ? 'eager' : 'lazy'} decoding="async" /> : <Icon name="image" />}</div>
            <div class="p-body"><h3>{e.title}</h3></div>
          </a>
        ))}
      </div>
    ) : <div class="card empty"><b>{t('Nothing here yet')}</b><a href="/shop">{t('See all products →')}</a></div>}
  </section>
);

/** /info/<type>/<entry>: what it says, and the products it is used on. */
export const EntryPage: FC<{ e: ShownEntry; products: Product[]; stock: Record<string, number | null>; backorder?: Record<string, string>; rate: BtcRate | null }> = ({ e, products, stock, backorder = {}, rate }) => (
  <section class="section">
    <nav class="crumbs" aria-label={t('Breadcrumb')}><a href={typePath(e.type)}>{e.of.name}</a></nav>
    <article class="entry-page">
      {e.image ? <img class="entry-img" src={productImageUrl(e.image)} srcset={imageSrcSet(productImageUrl(e.image)) || undefined} sizes={SIZES.card} alt="" /> : null}
      <div class="page-title"><h1>{e.title}</h1></div>
      <EntryBody e={e} />
    </article>
    {products.length ? <><h2 class="entry-products">{t('Products')}</h2><div class="p-grid">{products.map((x) => <ProductCard p={x} stock={stock[x.slug] ?? null} backorder={!!backorder[x.slug]} rate={rate} />)}</div></> : null}
  </section>
);

export const CollectionsPage: FC<{ items: { c: Collection; count: number; image: string | null }[] }> = ({ items }) => (
  <section class="section">
    <div class="page-title"><h1>{t('Collections')}</h1></div>
    {items.length ? (
      <div class="p-grid">
        {items.map(({ c, count, image }, i) => (
          <a class="p-card" href={`/collections/${c.handle}`}>
            <div class="p-img">{image ? <img src={productImageUrl(image)} srcset={imageSrcSet(productImageUrl(image)) || undefined} sizes={SIZES.card} alt="" loading={i < EAGER_CARDS ? 'eager' : 'lazy'} decoding="async" /> : <Icon name="image" />}</div>
            <div class="p-body"><h3>{c.title}</h3><span class="p-meta">{count === 1 ? t('1 product') : t('{n} products', { n: count })}</span></div>
          </a>
        ))}
      </div>
    ) : <div class="card empty"><b>{t('No collections yet')}</b><a href="/shop">{t('See all products →')}</a></div>}
  </section>
);

// ── Product ─────────────────────────────────────────────────────────────

/** An amount in a price unit's minor units, as typed in the field: "12.50" or "0.0005". */
const amountInput = (t: Pick<PwywTerms, 'unit'>, n: number) => (t.unit === 'btc' ? satsToInput(n) : centsToInput(currentMoney() ? shownOf(currentMoney()!, n) : n));
const amountText = (t: Pick<PwywTerms, 'unit'>, n: number) => (t.unit === 'btc' ? formatBtc(n) : formatMoney(n));

/**
 * Pay what you want (core/pwyw.ts): the buyer types their price, prefilled with the suggestion (or the minimum).
 * shop.js checks the bounds for a quick answer and sends the amount with the line; the server prices it.
 */
const PwywField: FC<{ t: PwywTerms }> = ({ t: w }) => (
  <div class="field pwyw-field" data-pwyw data-pwyw-unit={w.unit} data-pwyw-min={String(w.min)} data-pwyw-max={String(w.max)}>
    <label for="pwyw-amount">{t('Name your price ({unit})', { unit: w.unit === 'btc' ? 'BTC' : shownCurrency() })}</label>
    <input id="pwyw-amount" type="text" inputmode="decimal" autocomplete="off" value={amountInput(w, w.suggested ?? w.min)} aria-describedby="pwyw-hint pwyw-error" />
    <p class="hint" id="pwyw-hint">{w.max < PWYW_HARD_MAX[w.unit] ? t('Pay what you want: at least {min}, up to {max} for each item.', { min: amountText(w, w.min), max: amountText(w, w.max) }) : t('Pay what you want: at least {min} for each item.', { min: amountText(w, w.min) })}{w.suggested !== null ? ' ' + t('Suggested: {amount}.', { amount: amountText(w, w.suggested) }) : ''}</p>
    <p class="field-error" id="pwyw-error" role="alert" hidden></p>
  </div>
);

/**
 * What the buyer can add (core/addons.ts): engraving text, a choice, a paid extra. shop.js keeps the answers with the
 * cart line; the server checks and prices them.
 */
const AddonFields: FC<{ p: Product }> = ({ p }) => {
  const list = publicAddons(p);
  if (!list.length || p.unpriced) return null;
  const plus = (x: { priceCents: number; priceSats?: number }) => (x.priceCents || x.priceSats ? ` (+${x.priceSats !== undefined ? formatBtc(x.priceSats) : formatMoney(x.priceCents)})` : '');
  return (
    <fieldset class="addon-fields" data-addons>
      <legend>{t('Extras')}</legend>
      {list.map((a, i) => {
        const id = `addon-${a.id}`, help = p.addons![i].help;
        const about = [help || a.kind === 'text' ? `${id}-hint` : '', `addon-error-${a.id}`].filter(Boolean).join(' ');
        const hint = [help, a.kind === 'text' ? t('Up to {n} characters.', { n: a.max }) : ''].filter(Boolean).join(' · ');
        return (
          <div class="field">
            {a.kind === 'check' ? (
              <label class="po-opt" for={id}><input id={id} type="checkbox" data-addon={a.id} aria-describedby={about} /><span>{a.name}{plus(a)}{a.required ? <span class="muted"> {t('(required)')}</span> : null}</span></label>
            ) : (
              <label for={id}>{a.name}{a.kind === 'text' ? plus(a) : ''} <span class="muted">{a.required ? t('(required)') : t('(optional)')}</span></label>
            )}
            {a.kind === 'text' ? <input id={id} type="text" autocomplete="off" maxlength={a.max * 2} data-addon={a.id} aria-describedby={about} /> : null}
            {a.kind === 'choice' ? (
              <select id={id} data-addon={a.id} aria-describedby={about}>
                <option value="">{a.required ? t('Choose…') : t('None')}</option>
                {a.choices.map((c) => <option value={c.id}>{c.label}{plus(c)}</option>)}
              </select>
            ) : null}
            {hint ? <p class="hint" id={`${id}-hint`}>{hint}</p> : null}
            <p class="field-error" id={`addon-error-${a.id}`} role="alert" hidden></p>
          </div>
        );
      })}
      <p class="hint strong" id="addons-total" role="status" aria-live="polite" hidden></p>
    </fieldset>
  );
};

/**
 * The variant a product page opens on: ?variant=<id> if it exists, else the
 * first one in stock, else the first.
 */
export function initialVariant(p: Product, stock: Record<string, number | null>, wanted?: string | null, backorder: Record<string, string> = {}): Variant | null {
  if (!p.variants.length) return null;
  return p.variants.find((v) => v.id === wanted) ?? p.variants.find((v) => (stock[v.key] ?? 1) > 0) ?? p.variants.find((v) => !!backorder[v.key]) ?? p.variants[0];
}

/** What a bundle contains, for its product page: names in the page's language, linked where the item is on sale. */
export type BundleContent = { name: string; quantity: number; href: string | null };

export const ProductPage: FC<{ contents?: BundleContent[]; p: Product; stock: Record<string, number | null>; backorder?: Record<string, string>; rate: BtcRate | null; variant?: string | null; layout?: ProductLayout; plans?: PublicPlan[]; signedIn?: boolean; fields?: FieldValue[]; offers?: Offer[] }> = ({ contents = [], p, stock: stockBy, backorder = {}, rate, variant: wanted, layout = PRODUCT_DEFAULT, plans = [], signedIn = false, fields = [], offers = [] }) => {
  const v = initialVariant(p, stockBy, wanted, backorder);
  const key = v ? v.key : p.slug;
  const stock = stockBy[key] ?? null;
  const date = backorder[key];
  const allSoldOut = (stockBy[p.slug] ?? null) !== null && (stockBy[p.slug] ?? 0) <= 0 && !backorder[p.slug];
  const soldOut = stock !== null && stock <= 0 && !date;
  const rule = quantityRule(p);
  const cap = fitQuantity(rule, rule.max, date ? null : stock) || rule.min;
  const terms = [rule.step > 1 ? t('Sold in cases of {n}.', { n: rule.step }) : '', rule.min > rule.step ? t('Minimum order: {n}.', { n: rule.min }) : '', p.maxQty !== null ? t('At most {n} per order.', { n: rule.max }) : ''].filter(Boolean).join(' ');
  const mainImage = v?.image ?? p.image;
  return (
    <section class="section product" data-slug={key} data-product={p.slug}>
      {layout.breadcrumb ? <nav class="crumbs" aria-label={t('Breadcrumb')}><a href="/">{t('Home')}</a><span>/</span><a href="/shop">{t('Shop')}</a><span>/</span><span aria-current="page">{p.name}</span></nav> : null}
      <div class={`product-grid${layout.gallery === 'right' ? ' gallery-right' : ''}`}>
        <div class="gallery">
          <div class="gallery-main">
            {mainImage ? <img id="gallery-main" src={productImageUrl(mainImage)} srcset={imageSrcSet(productImageUrl(mainImage)) || undefined} sizes={SIZES.gallery} alt={p.name} fetchpriority="high" decoding="async" /> : <Icon name="image" />}
          </div>
          {p.images.length > 1 ? (
            <div class="gallery-thumbs" role="list">
              {p.images.map((ref, i) => (
                <button type="button" class={`thumb-btn${ref === mainImage ? ' on' : ''}`} data-src={productImageUrl(ref)} data-srcset={imageSrcSet(productImageUrl(ref)) || undefined} data-alt={t('{name}, photo {n} of {total}', { name: p.name, n: i + 1, total: p.images.length })} aria-label={t('Show photo {n} of {total}', { n: i + 1, total: p.images.length })} aria-pressed={ref === mainImage ? 'true' : 'false'}>
                  <img src={productImageUrl(ref)} srcset={imageSrcSet(productImageUrl(ref)) || undefined} sizes={SIZES.thumb} alt="" loading="lazy" decoding="async" />
                </button>
              ))}
            </div>
          ) : null}
        </div>
        <div class="buy">
          {p.vendor ? <p class="p-vendor">{p.vendor}</p> : null}
          <h1>{p.name}</h1>
          {p.rating ? <a class="p-rating" href="#reviews"><Stars r={p.rating} /></a> : null}
          <div id="product-price"><Price cents={v ? v.priceCents : p.priceCents} sats={v ? v.priceSats : p.priceSats} wasSats={v ? v.compareAtSats : p.compareAtSats} unpriced={p.unpriced} rate={rate} size="product" note from={!!p.pwyw} sale={!p.pwyw} was={p.pwyw ? null : saleOf(v ? v.priceCents : p.priceCents, v ? v.compareAtCents : p.compareAtCents)?.wasCents} /></div>
          {offers.map((o) => (
            <div class="price-breaks">
              <p><b>{o.title}</b>{o.minOrderCents > 0 ? <span class="muted"> · {t('On orders of {amount} or more', { amount: money(o.minOrderCents) })}</span> : null}</p>
              <ul>
                {o.tiers.map((x) => (
                  <li>{'percent' in x ? t('{qty} or more: {percent}% off each', { qty: x.qty, percent: x.percent }) : t('{qty} or more: {price} each', { qty: x.qty, price: money(x.cents) })}</li>
                ))}
              </ul>
            </div>
          ))}
          <StockBadge qty={stock} backorder={date} />
          {contents.length ? (
            <div class="bundle-contents">
              <p><b>{t('This bundle contains')}</b></p>
              <ul>{contents.map((x) => <li>{x.quantity} × {x.href ? <a href={x.href}>{x.name}</a> : x.name}</li>)}</ul>
            </div>
          ) : null}
          {allSoldOut ? (
            <p class="muted">{t('Sold out. Join the newsletter at the bottom of the page to hear about restocks.')}</p>
          ) : (
            <div class="buy-box">
              {p.options.map((o, i) => (
                <fieldset class="variant-opt">
                  <legend>{o.label ?? o.name}<span class="muted" data-opt-value={String(i)}>{v ? `: ${o.valueLabels?.[o.values.indexOf(v.options[i])] ?? v.options[i]}` : ''}</span></legend>
                  <div class="opt-values">
                    {o.values.map((val, k) => (
                      <label class="opt-pill">
                        <input type="radio" name={`opt${i}`} value={val} checked={v?.options[i] === val} data-opt={String(i)} />
                        <span>{o.valueLabels?.[k] ?? val}</span>
                      </label>
                    ))}
                  </div>
                </fieldset>
              ))}
              {plans.length && !p.preorderNote ? (
                <fieldset class="purchase-opts">
                  <legend>{t('Purchase options')}</legend>
                  <label class="po-opt"><input type="radio" name="purchase" value="0" checked /><span>{t('One-time purchase')}</span></label>
                  {plans.map((pl) => (
                    <label class="po-opt"><input type="radio" name="purchase" value={String(pl.id)} data-plan-label={pl.label} /><span>{pl.label}</span></label>
                  ))}
                  <p class="hint">{t('Subscribe and we email a Bitcoin invoice before each delivery. Pause, skip or cancel any time from your account.')}{signedIn ? null : <> {tj('Subscribing needs an account: {signIn} or {register}.', { signIn: <a href={`/account/login?next=/shop/${p.slug}`}>{t('sign in')}</a>, register: <a href="/account/register">{t('create one')}</a> })}</>}</p>
                </fieldset>
              ) : null}
              {p.pwyw && !p.unpriced ? <PwywField t={p.pwyw} /> : null}
              <AddonFields p={p} />
              <div class="qty-row">
                <label for="qty">{t('Quantity')}</label>
                <div class="stepper">
                  <button type="button" data-step="-1" aria-label={t('Fewer')}>−</button>
                  <input id="qty" type="number" inputmode="numeric" min={String(rule.min)} step={String(rule.step)} max={String(cap)} value={String(rule.min)} aria-describedby={terms ? 'qty-terms' : undefined} />
                  <button type="button" data-step="1" aria-label={t('More')}>+</button>
                </div>
                {terms ? <p class="hint qty-terms" id="qty-terms">{terms}</p> : null}
              </div>
              <div class="buy-actions">
                <button type="button" class="btn btn-primary sf-lg" data-buy-now={key} data-buy-label={p.preorderNote ? t('Pre-order') : t('Buy now')} disabled={soldOut}>{soldOut ? t('Sold out') : p.preorderNote ? t('Pre-order') : t('Buy now')}</button>
                <button type="button" class="btn sf-lg" data-add-to-cart={key} disabled={soldOut}>{t('Add to cart')}</button>
              </div>
              {backorder[p.slug] ? <p class="notice preorder-note backorder-note" id="backorder-note" hidden={!date}><b>{t('Backorder.')}</b> <span data-backorder-text>{date ? backorderText(stock, date) : ''}</span></p> : null}
              {p.preorderNote ? <p class="notice preorder-note"><b>{t('Pre-order.')}</b> {p.depositPct ? t('{date}. Pay {percent}% now and the rest when it is ready, or everything now.', { date: p.preorderNote, percent: p.depositPct }) : t('{date}. You pay now; we ship when it is ready.', { date: p.preorderNote })}</p> : null}
              {p.kind === 'digital' ? <p class="hint digital-note"><b>{t('Digital download.')}</b> {p.licenseKeys ? t('Nothing ships: your download link and license key arrive by email once the payment confirms.') : t('Nothing ships: your download link arrives by email once the payment confirms.')}</p> : null}
              <p class="hint" id="add-status" role="status" aria-live="polite"></p>
              <p class="hint">{t('Buy now opens checkout. You pay an on-chain Bitcoin invoice; if it cannot be opened straight away, we email it and keep the items reserved.')}</p>
            </div>
          )}
          {layout.description && p.description ? <div class="sf-desc rte">{raw(renderMarkdown(p.description))}</div> : null}
          {layout.specs && (p.specs.length || p.mintage) ? (
            <dl class="specs">
              {p.mintage ? <div><dt>{t('Edition size')}</dt><dd>{p.mintage.toLocaleString(numberLocale())}</dd></div> : null}
              {p.specs.map((s) => <div><dt>{s.label}</dt><dd>{s.value}</dd></div>)}
            </dl>
          ) : null}
          {layout.fields !== false ? <FieldList fields={fields.filter((f) => f.show)} /> : null}
        </div>
      </div>
    </section>
  );
};

// ── Cart ────────────────────────────────────────────────────────────────
/** Price filled in by shop.js: BTC, with the store-currency value below. */
const JsPrice: FC<{ id?: string; size?: 'line' | 'total' }> = ({ id, size = 'line' }) => (
  <div id={id} class={`sf-price inline price-${size}`} data-price>
    <span class="price-line"><span class="price-main" data-price-main></span></span><span class="price-sub" data-price-sub hidden></span>
  </div>
);

const CartLineTemplate: FC = () => (
  <template id="line-template">
    <article class="sf-line cart-line" data-line>
      <img class="line-img" data-line-image alt="" />
      <div class="line-main">
        <h3 data-line-name></h3>
        <p class="line-variant" data-line-variant hidden></p>
        <p class="line-each"><span data-line-each></span> {t('each')}</p>
        <p class="line-stock" data-line-stock></p>
        <p class="line-error" data-line-error role="alert" hidden></p>
      </div>
      <div class="line-side">
        <div class="qty-box">
          <button type="button" data-line-step="-1" aria-label={t('Fewer')}>-</button>
          <input type="number" inputmode="numeric" min="0" data-line-qty-input aria-label={t('Quantity')} />
          <button type="button" data-line-step="1" aria-label={t('More')}>+</button>
        </div>
        <div class="line-total">
          <b data-line-total></b>
          <button type="button" class="link-btn" data-line-remove>{t('Remove')}</button>
        </div>
      </div>
    </article>
  </template>
);

const Check = () => (
  <span class="why-tick" aria-hidden="true">
    <svg viewBox="0 0 20 20" fill="currentColor"><path fill-rule="evenodd" d="M16.7 5.3a1 1 0 0 1 0 1.4l-8 8a1 1 0 0 1-1.4 0l-4-4a1 1 0 1 1 1.4-1.4L8 12.6l7.3-7.3a1 1 0 0 1 1.4 0z" clip-rule="evenodd" /></svg>
  </span>
);

function reassurance() {
  if (REASSURANCE.length) return REASSURANCE;
  const p = paymentPolicy;
  return [
    { title: t('Private by design'), text: LIVE_RETENTION.afterDeliveryDays > 0
      ? t('Your name and address are encrypted before they are stored, and erased {days} days after delivery.', { days: LIVE_RETENTION.afterDeliveryDays })
      : t('Your name and address are encrypted before they are stored.') },
    { title: t('Bitcoin invoice'), text: t('Checkout opens an on-chain Bitcoin invoice. If it cannot be opened immediately, we email it and keep the items reserved.'), link: { href: PAY_INFO_PATH, label: t('Pay with Bitcoin') } },
    { title: t('Tracked shipping'), text: t('Once your payment has {confirmations}, we ship your order with tracking where available.', { confirmations: confirmationsText(p.confirmationsBeforeShipment) }) },
  ];
}

export const CartPage: FC = () => (
  <section class="section" data-page="cart">
    <header class="sf-head">
      <p class="kicker">{STORE_NAME}</p>
      <h1>{t('Your cart')}</h1>
    </header>
    <div class="cart-grid">
      <div class="card cart-card">
        <div class="cart-status">
          <div>
            <p class="eyebrow">{t('Cart status')}</p>
            <h2 id="cart-status">{t('Your cart')}</h2>
          </div>
          <span id="cart-pill" class="pill">{t('On this device')}</span>
        </div>
        <p class="notice" id="cart-message" role="status" hidden></p>
        <p class="muted" id="cart-loading">{t('Loading your cart…')}</p>
        <div class="cart-empty" id="cart-empty" hidden>
          <span class="cart-empty-icon"><Icon name="bag" /></span>
          <div><b>{t('Your cart is empty')}</b><p class="muted">{t('Add an item from the shop, then continue to checkout.')}</p></div>
          <a class="btn btn-soft" href="/shop" data-back-to-front>{t('Browse the shop')}</a>
        </div>
        <div id="cart-lines" class="sf-lines"></div>
      </div>
      <aside class="sf-side">
        <div class="card summary">
          <div class="spread"><h3>{t('Summary')}</h3><span class="muted" id="cart-count">{t('0 items')}</span></div>
          <div class="discount-box">
            <div class="discount-entry" id="cart-code-entry">
              <label class="sr-only" for="cart-code">{t('Discount code')}</label>
              <input id="cart-code" type="text" autocomplete="off" autocapitalize="characters" spellcheck={false} maxlength={40} placeholder={t('Discount code')} />
              <button type="button" class="btn" id="cart-code-apply">{t('Apply')}</button>
            </div>
            <p class="field-error" id="cart-code-error" role="alert" hidden></p>
            <div class="discount-tags" id="cart-code-tag" hidden></div>
          </div>
          <div id="cart-discount" hidden></div>
          <div class="spread summary-total"><span>{t('Total')}</span><b id="cart-total">{formatMoney(0)}</b></div>
          <p class="hint free-ship" id="free-shipping" hidden></p>
          <a id="checkout-btn" class="btn btn-primary sf-block" href="/shop/checkout" aria-disabled="true">{t('Checkout')}</a>
          <a class="btn btn-plain sf-block" href="/shop" data-back-to-front>{t('Continue shopping')}</a>
        </div>
        <div class="card why">
          <h3>{t('Why shop with us')}</h3>
          <ul>
            {reassurance().map((r) => (
              <li>
                <Check />
                <div>
                  <b>{r.title}</b>
                  <p>{r.text}{r.link ? <> <a href={r.link.href}>{r.link.label}</a></> : null}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </aside>
    </div>
    <CartLineTemplate />
  </section>
);

// ── Checkout ───────────────────────────────────────────────────────────
const CheckoutLineTemplate: FC = () => (
  <template id="line-template">
    <article class="sf-line checkout-line" data-line>
      <img class="line-img" data-line-image alt="" />
      <div class="line-main">
        <h3 data-line-name></h3>
        <p class="line-variant" data-line-variant hidden></p>
        <p class="muted">{t('Quantity')} <span data-line-qty></span></p>
        <div class="line-unit" data-line-unit hidden>
          <p class="eyebrow">{t('Each')}</p>
          <JsPrice />
        </div>
        <p class="line-error" data-line-error role="alert" hidden></p>
      </div>
      <div class="line-total"><JsPrice /></div>
    </article>
  </template>
);

const Field: FC<{ id: string; label: string; name: string; type?: string; auto?: string; mode?: string; optional?: boolean; maxlength?: number }> = ({ id, label, name, type = 'text', auto, mode, optional, maxlength }) => (
  <div class="field">
    <label for={id}>{label}{optional ? null : <span class="req" aria-hidden="true"> *</span>}</label>
    <input id={id} name={name} type={type} autocomplete={auto} required={!optional} maxlength={maxlength} inputmode={mode as any} />
    <p id={`${id}-error`} class="field-error" role="alert" hidden></p>
  </div>
);

const CountrySelect: FC<{ countries: { code: string; name: string }[] }> = ({ countries }) => (
  <div class="field">
    <label for="f-country">{t('Country')}<span class="req" aria-hidden="true"> *</span></label>
    <select id="f-country" name="country" autocomplete="country-name" required>
      <option value="">{t('Select a country')}</option>
      {countries.map((c) => <option value={c.name} data-code={c.code}>{c.name}</option>)}
    </select>
    <p id="f-country-error" class="field-error" role="alert" hidden></p>
  </div>
);

/**
 * Tips at checkout (core/pwyw.ts), when the shop turned them on: no tip by default, the offered percentages, and a
 * custom amount. shop.js sends the choice with the totals preview and the order; the server prices it.
 */
const TipBox: FC<{ t: TipSettings }> = ({ t: tips }) => (
  <fieldset class="tip-box" id="tip-box">
    <legend>{t('Add a tip')}</legend>
    <div class="opt-values">
      <label class="opt-pill"><input type="radio" name="tip" value="none" checked /><span>{t('No tip')}</span></label>
      {tips.percents.map((p) => <label class="opt-pill"><input type="radio" name="tip" value={`p${p}`} /><span>{p}%</span></label>)}
      {tips.custom ? <label class="opt-pill"><input type="radio" name="tip" value="custom" /><span>{t('Other amount')}</span></label> : null}
    </div>
    {tips.custom ? (
      <div class="field" id="tip-custom-field" hidden>
        <label for="tip-custom">{t('Tip ({currency})', { currency: shownCurrency() })}</label>
        <input id="tip-custom" type="text" inputmode="decimal" autocomplete="off" placeholder="2.00" aria-describedby="tip-error" />
      </div>
    ) : null}
    <p class="hint">{t('Optional. A percentage is of the items after discounts; a tip can be up to {percent}% of them. It is added to the invoice, with no tax or shipping on it.', { percent: tips.maxPercent })}</p>
    <p class="field-error" id="tip-error" role="alert" hidden></p>
  </fieldset>
);

/** Links in a text of the shop's open next to checkout, so what was typed is not lost. */
const nextTo = (html: string) => html.replace(/<a href="([^"]*)"(?: rel="[^"]*")?>/g, '<a href="$1" target="_blank" rel="noopener">');
/**
 * What the shop adds to checkout itself (core/checkoutParts.ts), at one place of the page. Each is on the page from the start;
 * shop.js shows those the order sees, as the server says. Those with a condition start hidden.
 */
export type ShownPart = Part & { say?: (text: string) => string };
const Blocks: FC<{ all: readonly ShownPart[]; at: Place }> = ({ all, at }) => (
  <>
    {all.filter((p) => p.content.place === at).map((p) => {
      const k = partKey(p), id = `cb-${k}`, c = p.content, attrs = { 'data-part': k, 'data-kind': p.kind, ...(c.required ? { 'data-required': '' } : {}), hidden: Object.keys(p.if).length > 0 };
      const error = <p id={`${id}-error`} class="field-error" role="alert" hidden></p>, limit = c.input === 'long' ? PART_LIMITS.long : PART_LIMITS.line, hint = c.help ? { 'aria-describedby': `${id}-hint` } : {};
      if (p.kind === 'text') return <div class={c.notice ? 'notice co-block rte' : 'co-block rte'} {...attrs}>{raw(nextTo(renderMarkdown(c.text ?? '')))}</div>;
      if (p.kind === 'tick') return <div class="co-block" {...attrs}><div class="sf-check"><input id={id} type="checkbox" required={!!c.required} /><label for={id} data-label>{raw(nextTo(inline(c.label ?? '')))}{c.required ? null : <span class="muted"> {t('(optional)')}</span>}</label></div>{error}</div>;
      return (
        <div class="field co-block" {...attrs}>
          <label for={id}><span data-label>{c.label}</span>{c.required ? <span class="req" aria-hidden="true"> *</span> : <span class="muted"> {t('(optional)')}</span>}</label>
          {c.input === 'long' ? <textarea id={id} rows={3} maxlength={limit} required={!!c.required} {...hint}></textarea>
            : c.input === 'choice' ? <select id={id} required={!!c.required} {...hint}><option value="">{t('Choose')}</option>{(c.choices ?? []).map((x) => <option value={x}>{p.say?.(x) ?? x}</option>)}</select>
            : <input id={id} type={c.input === 'date' ? 'date' : 'text'} maxlength={c.input === 'date' ? undefined : limit} required={!!c.required} autocomplete="off" {...hint} />}
          {c.help ? <span class="hint" id={`${id}-hint`}>{c.help}</span> : null}
          {error}
        </div>
      );
    })}
  </>
);

export const CheckoutPage: FC<{ /** The shop's own blocks, in the page's language. */ blocks?: readonly ShownPart[]; siteKey: string; turnstileSkipped: boolean; paymentsReady?: boolean; saveCheckout?: boolean; reminder?: boolean; contact: string; policies?: { path: string; title: string }[]; countries?: { code: string; name: string }[] | null; tips?: TipSettings | null; credit?: number; giftCard?: boolean; business?: boolean; /** The company the signed-in buyer orders for (lib/companies.ts). */ company?: { name: string; vatId: string; /** The days it has to pay (core/terms.ts). */ termsDays: number | null } | null }> = ({ blocks = [], siteKey, turnstileSkipped, paymentsReady = true, saveCheckout = false, reminder = false, contact, policies = [], countries = null, tips = null, credit = 0, giftCard = false, business = false, company = null }) => (
  <section class="section" data-page="checkout" data-turnstile={siteKey ? 'on' : turnstileSkipped ? 'skip' : 'off'} data-payments={paymentsReady ? 'on' : 'off'} data-abandoned={saveCheckout ? 'on' : 'off'} data-phone={PHONE_POLICY}>
    <header class="sf-head">
      <p class="kicker">{STORE_NAME}</p>
      <h1>{t('Checkout')}</h1>
      <p class="muted">{t('Check the items, then send an order request. Payment is an on-chain Bitcoin invoice we email you. Nothing is charged on this page.')}</p>
    </header>
    <div class="checkout-grid">
      <section class="card" aria-labelledby="summary-title">
        <div class="spread card-head"><h2 id="summary-title">{t('Your order')}</h2><a class="edit-link" href="/shop/cart">{t('Edit cart')}</a></div>
        <p class="muted" id="cart-loading">{t('Loading your cart…')}</p>
        <div class="cart-empty" id="cart-empty" hidden>
          <div><b>{t('Your cart is empty')}</b><p class="muted">{t('Add an item from the shop, then come back here.')}</p></div>
          <a class="btn btn-soft" href="/shop" data-back-to-front>{t('Browse the shop')}</a>
        </div>
        <div id="cart-lines" class="sf-lines"></div>
        <p class="field-error" id="lines-error" role="alert" hidden></p>
        <div id="cart-filled" class="total-row" hidden>
          <div class="discount-box">
            <div class="discount-entry">
              <label class="sr-only" for="discount-code">{t('Discount code')}</label>
              <input id="discount-code" type="text" autocomplete="off" autocapitalize="characters" spellcheck={false} maxlength={40} placeholder={t('Discount code')} />
              <button type="button" class="btn" id="discount-apply">{t('Apply')}</button>
            </div>
            <p class="field-error" id="discount-error" role="alert" hidden></p>
            <div class="discount-tags" id="discount-tag" hidden></div>
          </div>
          {tips?.enabled ? <TipBox t={tips} /> : null}
          {giftCard ? (
            <div class="discount-box" id="gift-box">
              <div class="discount-entry">
                <label class="sr-only" for="gift-code">{t('Gift card code')}</label>
                <input id="gift-code" type="text" autocomplete="off" autocapitalize="characters" spellcheck={false} maxlength={40} placeholder={t('Gift card code')} />
                <button type="button" class="btn" id="gift-apply">{t('Apply')}</button>
              </div>
              <p class="field-error" id="gift-error" role="alert" hidden></p>
              <p class="discount-tag" id="gift-tag" hidden><span id="gift-tag-code"></span><button type="button" class="link-btn" id="gift-remove" aria-label={t('Remove the gift card')}>{t('Remove')}</button></p>
            </div>
          ) : null}
          {credit > 0 ? <label class="check" id="credit-box"><input type="checkbox" id="use-credit" /> <span id="credit-label" data-cents={String(credit)}>{t('Use my store credit ({amount})', { amount: money(credit) })}</span></label> : null}
          <div class="sub-lines" id="discount-lines" hidden>
            <div class="spread"><span class="muted">{t('Subtotal')}</span><span id="subtotal-fiat"></span></div>
            <div id="discount-row"></div>
            <div class="spread" id="tip-row" hidden><span class="muted">{t('Tip')}</span><span id="tip-fiat"></span></div>
            <div class="spread" id="duty-row" hidden><span class="muted">{t('Import duties and taxes')}</span><span id="duty-fiat"></span></div>
            <div class="spread" id="shipping-row" hidden><span class="muted" id="shipping-label">{t('Shipping')}</span><span id="shipping-fiat"></span></div>
            <div class="spread" id="tax-row" hidden><span class="muted" id="tax-label">{t('Includes VAT')}</span><span id="tax-fiat"></span></div>
            {/* One row per VAT rate, or what reverse charge takes off (shop.js). */}
            <div id="tax-rows"></div>
            {giftCard ? <div class="spread" id="gift-row" hidden><span class="muted">{t('Gift card')}</span><span id="gift-fiat"></span></div> : null}
            {credit > 0 ? <div class="spread" id="credit-row" hidden><span class="muted">{t('Store credit')}</span><span id="credit-fiat"></span></div> : null}
            {giftCard || credit > 0 ? <div class="spread" id="due-row" hidden><span class="muted">{t('To pay in Bitcoin')}</span><span id="due-fiat"></span></div> : null}
          </div>
          <p class="hint free-ship" id="free-shipping" hidden></p>
          <div class="total-line">
            <span class="muted">{t('Total')}</span>
            <div>
              <JsPrice id="cart-total" size="total" />
              <p class="price-note" id="estimate-note" hidden>{estimateNote()}</p>
              <p class="price-note" id="billed-note" hidden></p>
              <p class="price-note" id="duty-note" role="status" hidden></p>
              <p class="price-note" id="market-note" role="status" hidden></p>
            </div>
          </div>
          <p class="hint" id="shipping-note">{t('Shipping is quoted with the invoice.')}</p>
          <Blocks all={blocks} at="summary" />
          {/* A pre-order that takes a deposit (core/deposits.ts); shop.js fills in what the server worked out. */}
          <fieldset class="field pay-split" id="deposit-box" hidden>
            <legend>{t('How to pay')}</legend>
            <label class="po-opt"><input type="radio" name="paysplit" value="deposit" checked /><span><b id="deposit-now"></b><br /><span class="muted" id="deposit-later"></span></span></label>
            <label class="po-opt"><input type="radio" name="paysplit" value="full" /><span id="deposit-full"></span></label>
          </fieldset>
          {/* A company with payment terms (core/terms.ts); shop.js shows it, or says why this order is paid now. */}
          {company?.termsDays ? (
            <fieldset class="field pay-split" id="terms-box" hidden>
              <legend>{t('When to pay')}</legend>
              <div id="terms-options" class="pay-split" style="margin:0">
                <label class="po-opt"><input type="radio" name="payterms" value="later" checked /><span><b>{t('Pay by {date}', { date: fmtDate(dueDate(Date.now(), company.termsDays), false) })}</b><br /><span class="muted">{t('Your company has {days} days to pay. Your order ships first, and you pay it in Bitcoin from your order page.', { days: company.termsDays })}</span></span></label>
                <label class="po-opt"><input type="radio" name="payterms" value="now" /><span>{t('Pay now')}</span></label>
              </div>
              <p class="hint m-0" id="terms-note" role="status" hidden></p>
            </fieldset>
          ) : null}
        </div>
      </section>
      <form id="order-form" class="card" novalidate>
        <h2>{t('Your details')}</h2>
        <Blocks all={blocks} at="top" />
        {/* Shown by shop.js when an AI assistant prepared this order (lib/agentCheckout.ts). */}
        <div class="notice" data-agent-note role="note" hidden><p class="m-0">{t('An AI assistant filled this in. Check the items, your email and the address before you send the order.')}</p></div>
        {company ? (
          <div class="notice company-note" id="company-note" data-company={company.name}>
            <p><b>{t('You are ordering for {company}.', { company: company.name })}</b> {company.vatId ? t('VAT number: {number}', { number: company.vatId }) : null}</p>
            <p>{t('The order is made out to the company, and its managers can see it.')}</p>
            {business && company.vatId ? <p id="vat-note" role="status"></p> : null}
          </div>
        ) : null}
        <div class="fields">
          <Field id="f-name" label={t('Name')} name="name" auto="name" />
          <Field id="f-email" label={t('Email')} name="email" type="email" auto="email" mode="email" />
          {saveCheckout ? <p class="hint" id="f-email-saved" style="margin-top:-8px">{reminder ? t('We save your cart with this email for 30 days, so you can come back to it, and may send you one reminder.') : t('We save your cart with this email for 30 days, so you can come back to it.')}</p> : null}
          {company ? (
            <div class="field" id="company-address-box" hidden>
              <label for="company-address">{t('Deliver to')}</label>
              <select id="company-address"><option value="">{t('Another address')}</option></select>
            </div>
          ) : null}
          {countries ? <CountrySelect countries={countries} /> : <Field id="f-country" label={t('Country')} name="country" auto="country-name" />}
          {business && !company ? (
            <div id="business-box" class="fields">
              <label class="check"><input type="checkbox" id="f-business" /> {t('Buying for a business')}</label>
              <div id="business-fields" class="fields" hidden>
                <Field id="f-company" label={t('Company name')} name="company" auto="organization" />
                <Field id="f-vat" label={t('VAT number (optional)')} name="vatId" auto="off" optional />
                <p class="hint" id="vat-note" role="status" style="margin-top:-8px">{t('With its country letters, like DE123456789.')}</p>
              </div>
            </div>
          ) : null}
          {/* Hidden by shop.js when every item is digital: nothing ships, so no address or phone is asked for. */}
          <div id="ship-fields" class="fields">
            {/* The shipping option picks which of these are asked (shop.js): an address, a locker id, or nothing for a pickup. */}
            <div id="address-fields" class="fields">
              <Field id="f-address" label={t('Street address')} name="address" auto="street-address" />
              <div class="row">
                <Field id="f-city" label={t('City')} name="city" auto="address-level2" />
                <Field id="f-postal" label={t('Postal code')} name="postalCode" auto="postal-code" />
              </div>
            </div>
            <div id="locker-fields" class="fields" hidden>
              <Field id="f-locker" label={t('Locker or parcel shop id')} name="locker" auto="off" />
              <p class="hint" style="margin-top:-8px">{t('The id of the parcel locker or parcel shop where you collect the parcel. We need no street address.')}</p>
            </div>
            <p class="hint" id="pickup-note" hidden></p>
            {PHONE_POLICY !== 'off' ? <Field id="f-phone" label={PHONE_POLICY === 'optional' ? 'Phone (optional)' : 'Phone'} name="phone" type="tel" auto="tel" optional={PHONE_POLICY === 'optional'} /> : null}
          </div>
          <p class="hint" id="digital-note" hidden>{t('Everything in your cart is a download, so there is nothing to ship. Your download links arrive by email once the payment confirms.')}</p>
          {company ? <Field id="f-po" label={t('Your order number (optional)')} name="poNumber" auto="off" optional maxlength={40} /> : null}
          <div class="field">
            <label for="f-note">{t('Note (optional)')}</label>
            <textarea id="f-note" name="note" rows={3} maxlength={1000}></textarea>
            <span class="hint">{t('Delivery notes or special requests.')}</span>
          </div>
          <Blocks all={blocks} at="details" />
          <fieldset class="field ship-box" id="shipping-box" hidden>
            <legend>{t('Shipping')}</legend>
            <div id="shipping-options" class="ship-options"></div>
            <p class="field-error" id="shipping-error" role="alert" hidden></p>
            <div class="field" id="delivery-box" hidden>
              <label for="f-delivery">{t('Delivery time')}<span class="req" aria-hidden="true"> *</span></label>
              <select id="f-delivery"></select>
              <p class="field-error" id="f-delivery-error" role="alert" hidden></p>
            </div>
          </fieldset>
          <Blocks all={blocks} at="delivery" />
        </div>
        <fieldset class="acks">
          <legend>{t('Before you send')}</legend>
          <div>
            <label class="sf-check" for="f-ack-pay"><input id="f-ack-pay" type="checkbox" required /><span>{t('I\'ll pay the exact amount on the emailed invoice')}</span></label>
            <p id="f-ack-pay-error" class="field-error" role="alert" hidden></p>
          </div>
          <div>
            <div class="sf-check"><input id="f-ack-read" type="checkbox" required /><label for="f-ack-read">{tj('I\'ve read {link}', { link: <a href={PAY_INFO_PATH} target="_blank" rel="noopener">{t('how paying with Bitcoin works')}</a> })}</label></div>
            <p id="f-ack-read-error" class="field-error" role="alert" hidden></p>
          </div>
          {OPTIONAL_ACK ? <label class="sf-check" for="f-ack-optional"><input id="f-ack-optional" type="checkbox" /><span>{OPTIONAL_ACK}</span></label> : null}
          <Blocks all={blocks} at="send" />
        </fieldset>
        <div class="field">
          <p class="lbl" id="ts-label">{t('Check that you are a person')}</p>
          <div id="turnstile" class={siteKey ? 'ts-box cf-turnstile' : 'ts-box ts-empty'} data-sitekey={siteKey || undefined} data-theme="dark" aria-labelledby="ts-label">
            {siteKey ? null : turnstileSkipped ? <span>{t('Skipped in local development.')}</span> : null}
          </div>
          <span class="hint">{t('The check loads here.')}</span>
          <p id="turnstile-error" class="field-error" role="alert" hidden></p>
        </div>
        <div class="honeypot" aria-hidden="true"><label for="website">{t('Website')}</label><input id="website" name="website" type="text" tabindex={-1} autocomplete="off" /></div>
        {/* Why the shop's own rules stop this order; filled in by shop.js. */}
        <p id="order-stops" class="form-error" role="status" hidden></p>
        <p id="form-error" class="form-error" role="alert" hidden></p>
        <p id="not-taking-orders" class="unavailable" role="status" hidden={paymentsReady}>{t('This shop isn’t taking orders yet.')} {tj('{link} and we’ll let you know when it opens.', { link: <a href={`mailto:${contact}?subject=${encodeURIComponent('Order request')}`}>{t('Email us')}</a> })}</p>
        <p id="unavailable" class="unavailable" role="status" hidden>{t('Ordering is temporarily unavailable.')} <a href={`mailto:${contact}?subject=${encodeURIComponent('Order request')}`}>{t('Email us')}</a>.</p>
        <button id="submit" class="btn btn-primary sf-pill sf-block" type="submit" disabled={!paymentsReady}>
          <span data-label>{t('Send order request')}</span><span data-sending hidden>{t('Sending…')}</span>
        </button>
      </form>
    </div>
    {policies.length ? <nav class="policy-links" aria-label={t('Policies')}>{policies.map((p) => <a href={p.path} target="_blank" rel="noopener">{p.title}<span class="sr-only"> {t('(opens in a new tab)')}</span></a>)}</nav> : null}
    <CheckoutLineTemplate />
    {siteKey ? <script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script> : null}
  </section>
);

// ── Order received ──────────────────────────────────────────────────────
export const ReceivedPage: FC<{ contact: string }> = ({ contact }) => {
  const p = paymentPolicy;
  return (
    <section class="section narrow" data-page="received">
      <p class="kicker">{t('Order request')}</p>
      <h1>{t('Request received')}</h1>
      <div class="card">
        <p class="lbl">{t('Order reference')}</p>
        <p class="ref mono" id="order-ref">—</p>
        <p class="muted" id="summary-loading">{t('Loading your order…')}</p>
        <p class="muted" id="summary-fallback" hidden>{t('We got your order. Check your email for the invoice.')}</p>
        <div id="summary" hidden>
          <ul id="summary-lines" class="summary-lines"></ul>
          <div class="spread total-row"><span>{t('Total')}</span><div id="summary-total" class="sf-price price-total" data-price><span class="price-line"><span class="price-main" data-price-main></span></span><span class="price-sub" data-price-sub hidden></span></div></div>
          <p class="hint">{t('Shipping is added on the invoice.')}</p>
        </div>
      </div>
      <div class="card">
        <h2>{t('What happens next')}</h2>
        <ol class="next">
          <li>{t('We email you an on-chain Bitcoin invoice, with shipping included.')}</li>
          <li>{t('Pay the exact amount in that email. The estimate on the site is not the invoice.')}</li>
          <li>{t('The invoice expires {hours} after we send it.', { hours: hoursText(p.invoiceExpiryHours) })}</li>
          <li>{t('We ship after {confirmations}, with tracking.', { confirmations: confirmationsText(p.confirmationsBeforeShipment) })}</li>
        </ol>
        <p class="muted">{t('Questions?')} <a href={`mailto:${contact}`}>{contact}</a> · <a href={PAY_INFO_PATH}>{t('How paying with Bitcoin works')}</a></p>
        <a class="btn" href="/shop" data-back-to-front="ordered">{t('Back to the shop')}</a>
      </div>
    </section>
  );
};

// ── How paying with Bitcoin works ───────────────────────────────────────
export const PayInfoPage: FC<{ contact: string }> = ({ contact }) => {
  const p = paymentPolicy;
  return (
    <section class="section narrow sf-prose">
      <p class="kicker">{t('Payments')}</p>
      <h1>{t('How paying with Bitcoin works')}</h1>
      <p>{t('We only accept bitcoin, paid on-chain. Lightning, cards and bank transfers are not accepted.')}</p>
      <h2>{t('1. Send an order request')}</h2>
      <p>{t('Add items to your cart and send your details at checkout. Nothing is charged. Your items are set aside for you while you wait for the invoice.')}</p>
      <h2>{t('2. Pay the invoice we email you')}</h2>
      <p>{t('We email you an invoice from our own payment server, with shipping included. The BTC amount on it is fixed for {hours}. Prices on the site show an estimate only.', { hours: hoursText(p.invoiceExpiryHours) })}</p>
      <p>{t('Pay the exact amount, in one transaction if you can. If you pay too much by {amount} or more, we will get in touch to send the difference back, less the network fee. If you pay too little, we will get in touch about the rest.', { amount: overpaymentThresholdLabel() })}</p>
      <h2>{t('3. We ship')}</h2>
      <p>{t('Once your payment has {confirmations}, your order ships and we email you the tracking number.', { confirmations: confirmationsShort(p.confirmationsBeforeShipment) })}</p>
      <h2>{t('Your details')}</h2>
      <p>{LIVE_RETENTION.afterDeliveryDays === 30
        ? t('Your name, address and email are encrypted before they\'re stored, and erased 30 days after delivery.')
        : LIVE_RETENTION.afterDeliveryDays > 0
          ? t('Your name and address are encrypted before they are stored, and erased {days} days after delivery.', { days: LIVE_RETENTION.afterDeliveryDays })
          : t('Your name and address are encrypted before they are stored.')}</p>
      <p>{tj('Questions? Email {email}.', { email: <a href={`mailto:${contact}`}>{contact}</a> })}</p>
    </section>
  );
};

/** /search: one form, then products as cards and everything else as a list. */
export const SearchPage: FC<{ q: string; r: SearchResult | null; stock: Record<string, number | null>; backorder?: Record<string, string>; rate: BtcRate | null }> = ({ q, r, stock, backorder = {}, rate }) => {
  const others = r ? [
    ...r.collections.map((c) => ({ kind: t('Collection'), title: c.title, href: `/collections/${c.handle}`, text: plainText(c.description, 160) })),
    ...r.pages.map((p) => ({ kind: t('Page'), title: p.title, href: `/pages/${p.handle}`, text: p.seoDescription || plainText(p.body, 160) })),
    ...r.entries.map((e) => ({ kind: e.of.name, title: e.title, href: entryPath(e.type, e.handle), text: e.seoDescription || plainText(entryText(e, e.of), 160) })),
    ...r.articles.map((a) => ({ kind: t('Blog post'), title: a.title, href: `/blogs/${a.blog}/${a.handle}`, text: a.excerpt.trim() || plainText(a.body, 160) })),
  ] : [];
  const total = r ? r.products.length + others.length : 0;
  return (
    <section class="section">
      <div class="page-title"><div><h1>{t('Search')}</h1></div></div>
      <form class="search-form" action="/search" method="get" role="search">
        <Icon name="search" />
        <input type="search" name="q" value={q} placeholder={t('Search products, pages and posts')} aria-label={t('Search the store')} maxlength={MAX_QUERY} autocomplete="off" />
        <button class="btn btn-primary" type="submit">{t('Search')}</button>
      </form>
      {r && r.terms.length ? (
        total
          ? <p class="muted search-count" role="status">{total === 1 ? t('1 result for “{query}”', { query: q.trim() }) : t('{n} results for “{query}”', { n: total, query: q.trim() })}</p>
          : <div class="card empty" role="status"><b>{t('No results for “{query}”', { query: q.trim() })}</b>{tj('Check the spelling, try fewer words, or {link}.', { link: <a href="/shop">{t('browse all products')}</a> })}</div>
      ) : null}
      {r?.products.length ? <>
        <h2 class="search-h">{t('Products')}</h2>
        <div class="p-grid">{r.products.map((x) => <ProductCard p={x} stock={stock[x.slug] ?? null} backorder={!!backorder[x.slug]} rate={rate} />)}</div>
      </> : null}
      {others.length ? <>
        <h2 class="search-h">{t('Pages and posts')}</h2>
        <ul class="search-list">{others.map((o) => (
          <li><a href={o.href}><span class="search-kind">{o.kind}</span><b>{o.title}</b>{o.text ? <span class="muted">{o.text}</span> : null}</a></li>
        ))}</ul>
      </> : null}
    </section>
  );
};
