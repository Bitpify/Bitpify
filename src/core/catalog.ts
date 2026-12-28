// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Products live in D1 (`products`, migrations/0006_products.sql) and are
 * edited in Admin → Products. store.config.ts `catalog` only seeds the table
 * the first time it is empty. Stock lives in the `stock` table.
 */
import { inCatalog } from './catalogView.ts';
import { currentMoney, formatIn, inMarket } from './market.ts';
import config from 'bitpify-store-config';
import type { ProductSpec } from './config.ts';
import type { ProductKind } from './digital.ts';
import { parseAddons, type Addon } from './addons.ts';
import { checkAmount, termsOf, type PwywTerms } from './pwyw.ts';
import { numberLocale } from '../i18n/index.ts';
import { localize } from './translations.ts';
import { localizeCatalogTexts } from './textTranslations.ts';
import { contentLang, contentShowsMachine } from '../i18n/index.ts';
import { loadBundles, type Bundle } from './bundles.ts';
import { MAX_DUE_PER_RUN } from './schedule.ts';
import { HTML_CACHE_BUMP_SQL } from './htmlCacheVersion.ts';

type D1Database = import('@cloudflare/workers-types').D1Database;

export type ProductStatus = 'active' | 'draft' | 'archived';
export const PRODUCT_STATUSES: readonly ProductStatus[] = ['active', 'draft', 'archived'];

/** `label` and `valueLabels` (in the order of `values`): the same in the page's language (core/textTranslations.ts). Variants are found by `values`. */
export type ProductOption = { name: string; values: string[]; label?: string; valueLabels?: string[] };

/** One purchasable combination of a product's options. */
export type Variant = {
  id: string;
  /** Stock key: `<slug>:<id>`. Order lines and the cart use it. */
  key: string;
  /** One value per option, in option order. */
  options: string[];
  /** "Proof / 1 oz", in the page's language. */
  title: string;
  /** Price in the store currency (converted at the current rate when the product is priced in BTC). */
  priceCents: number;
  /** Price it was before (shown struck through); null for none. */
  compareAtCents: number | null;
  /** The stored BTC price in sats when the product is priced in BTC; null otherwise. */
  priceSats: number | null;
  compareAtSats: number | null;
  sku: string;
  barcode: string;
  image: string | null;
  /** What one costs the shop, in the store currency; null: what the product costs. Never sent to a buyer. */
  costCents: number | null;
};

export type PriceUnit = 'fiat' | 'btc';

export type Product = {
  slug: string;
  name: string;
  /** Set when `name` is a translation (core/translations.ts): the name in the default language, for collection rules. */
  sourceName?: string;
  /**
   * 'fiat': prices are set in the store currency. 'btc': prices are set in
   * BTC (sats in priceSats / compareAtSats) and priceCents is the store-currency
   * value at the current rate, so carts, discounts, VAT and invoices work as usual.
   */
  priceUnit: PriceUnit;
  /** True when the product is priced in BTC and there is no usable rate: it can't be bought. */
  unpriced: boolean;
  priceCents: number;
  /** Price it was before (shown struck through); null for none. */
  compareAtCents: number | null;
  priceSats: number | null;
  compareAtSats: number | null;
  /** What one costs the merchant. Admin only, never sent to the shop. */
  costCents: number | null;
  barcode: string;
  description: string;
  status: ProductStatus;
  /** A draft with a date goes on sale by itself then. Null once it has, and on any other status. */
  publishAt?: number | null;
  sortKey: number;
  mintage: number | null;
  /** Weight in grams; null = not weighed (counts as 0 toward weight brackets). */
  weightG: number | null;
  specs: ProductSpec[];
  /** Image references: `media:<R2 key>` or a site path starting with `/`. */
  images: string[];
  /** The first image, or null. */
  image: string | null;
  /** Lowercase tags, used by automated collections. */
  tags: string[];
  /** Product type, e.g. "Bar" or "Chip". */
  productType: string;
  /** Brand or maker, shown on the product page. */
  vendor: string;
  /** Search-result title and description set by the merchant; '' = derive from name and description. */
  seoTitle: string;
  seoDescription: string;
  /** Pre-order: when set ("Ships in March 2027"), the product is sold ahead of shipping and the button says Pre-order. */
  preorderNote: string;
  /** Percent of a pre-order paid at checkout (core/deposits.ts); 0: all of it. */
  depositPct: number;
  /** The fewest of one item per order, the case size, and the most (null: the shop's limit). core/quantityRules.ts. */
  minQty: number;
  qtyStep: number;
  maxQty: number | null;
  /** Only for companies whose catalog has it (core/catalogView.ts). */
  companyOnly: boolean;
  /** 'digital': sold as downloads (and license keys), with no shipping and no weight (core/digital.ts). */
  kind: ProductKind;
  /** A gift card (lib/giftcards.ts): digital, and its price is what the card is worth. */
  giftCard?: boolean;
  /** Digital: days a paid order can download for (0 = no end), and downloads per order (0 = no limit). */
  downloadDays: number;
  downloadLimit: number;
  /** Digital: each unit sold gets a license key from the product's pool. */
  licenseKeys: boolean;
  /** Approved reviews (lib/reviews.ts withRatings), on storefront pages while reviews are on. */
  rating?: { avg: number; count: number } | null;
  /** Up to 3 options. Empty: the product has no variants and sells under its slug. */
  options: ProductOption[];
  variants: Variant[];
  /**
   * Pay what you want (core/pwyw.ts): the buyer names the price, from `min` up to `max`, in the product's price unit
   * (priceCents / priceSats are the minimum). Null for a fixed price, and always null on a product with variants.
   */
  pwyw: PwywTerms | null;
  /** What a buyer can add to one (core/addons.ts): engraving, a gift box. Empty for most products. */
  addons?: Addon[];
  /** products.addons as stored: what orders are priced from, never translated. */
  addonsRaw?: string;
  /** Set for a bundle (core/bundles.ts): what it contains. It has no stock of its own. */
  bundle?: Bundle | null;
  /** The BTC rate this product's store-currency prices were converted at (BTC-priced products), else null. */
  perBtc: number | null;
  /** Lowest and highest price a buyer can pay (equal without variants). */
  minPriceCents: number;
  maxPriceCents: number;
  createdAt: number;
  updatedAt: number;
};

/** Kept for older call sites: a product as the order code sees it. */
export type CatalogProduct = Product;

export const CURRENCY = config.currency;

/** a-z, 0-9 and single hyphens; not a word the storefront uses for its own pages. */
export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const RESERVED_SLUGS = new Set(['cart', 'checkout', 'order', 'orders', 'new', 'search', 'all', 'import', 'export']);
export const isValidSlug = (slug: string) => slug.length <= 80 && SLUG_RE.test(slug) && !RESERVED_SLUGS.has(slug);

/** What the cart, checkout, stock and order lines use: a slug, or `<slug>:<variant id>`. */
export const STOCK_KEY_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*(?::[a-f0-9]{8})?$/;
export const VARIANT_ID_RE = /^[a-f0-9]{8}$/;
export const MAX_OPTIONS = 3;
export const MAX_VARIANTS = 500;
export const MAX_OPTION_VALUES = 100;
export function splitKey(key: string): { slug: string; variantId: string | null } {
  const i = key.indexOf(':');
  return i < 0 ? { slug: key, variantId: null } : { slug: key.slice(0, i), variantId: key.slice(i + 1) };
}
/** SQL: the product slug of an order_lines.slug / stock.slug column holding a stock key. */
export const keySlugSql = (col: string) => `CASE WHEN instr(${col}, ':') > 0 THEN substr(${col}, 1, instr(${col}, ':') - 1) ELSE ${col} END`;
/** The stock keys a product sells under. */
export const purchaseKeys = (p: Pick<Product, 'slug' | 'variants'>) => (p.variants.length ? p.variants.map((v) => v.key) : [p.slug]);
/** A product line or variant by stock key. */
export function resolveKey(p: Product, key: string): { key: string; title: string | null; priceCents: number; image: string | null; sku: string } | null {
  const { slug, variantId } = splitKey(key);
  if (slug !== p.slug || p.unpriced) return null;
  if (!p.variants.length) return variantId ? null : { key: p.slug, title: null, priceCents: p.priceCents, image: p.image, sku: '' };
  const v = variantId ? p.variants.find((x) => x.id === variantId) : null;
  return v ? { key: v.key, title: v.title, priceCents: v.priceCents, image: v.image ?? p.image, sku: v.sku } : null;
}

/**
 * The store-currency price of one item of a pay-what-you-want product at the amount the buyer chose (in the
 * product's price unit), or why it is refused. A fixed-price product never takes an amount. A BTC amount is
 * converted at the rate the product was loaded with and must be worth at least one minor unit.
 */
export function chosenPrice(p: Product, key: string, amount: unknown):
  { ok: true; unitCents: number; chosen: { amount: number; unit: PriceUnit; min: number; max: number } } | { ok: false; error: string } {
  if (!p.pwyw || p.variants.length || splitKey(key).variantId) return { ok: false, error: 'This item has a fixed price.' };
  if (p.unpriced) return { ok: false, error: 'This item can’t be bought right now.' };
  const checked = checkAmount(p.pwyw, amount);
  if (!checked.ok) return checked;
  const unitCents = p.pwyw.unit === 'btc' ? (p.perBtc ? satsToCents(checked.amount, p.perBtc) : 0) : checked.amount;
  if (!Number.isSafeInteger(unitCents) || unitCents < 1) return { ok: false, error: 'That amount is too small to pay.' };
  return { ok: true, unitCents, chosen: { amount: checked.amount, unit: p.pwyw.unit, min: p.pwyw.min, max: p.pwyw.max } };
}

/**
 * An image reference that is safe to render: an uploaded file (lib/media.ts
 * key shape), or a same-origin site path: no `//` (protocol-relative URL to
 * another host) and no `..`.
 */
export const IMAGE_REF_RE = /^(?:media:(?:products\/[a-z0-9-]{1,80}|theme)\/[a-f0-9]{16}\.(?:png|jpg|webp|gif|avif)|\/(?!\/)(?!.*\/\/)(?!.*\.\.)[A-Za-z0-9/_.-]{1,200})$/;

type VariantRow = {
  product_slug: string;
  id: string;
  position: number;
  option1: string;
  option2: string | null;
  option3: string | null;
  price_cents: number;
  compare_at_cents?: number | null;
  sku: string;
  barcode?: string;
  image: string | null;
  cost_cents?: number | null;
};

type ProductRow = {
  options?: string;
  tags?: string;
  product_type?: string;
  vendor?: string;
  compare_at_cents?: number | null;
  cost_cents?: number | null;
  barcode?: string;
  seo_title?: string;
  seo_description?: string;
  preorder_note?: string;
  deposit_pct?: number;
  min_qty?: number;
  qty_step?: number;
  max_qty?: number | null;
  company_only?: number;
  price_unit?: string;
  kind?: string;
  gift_card?: number;
  publish_at?: number | null;
  addons?: string;
  download_days?: number;
  download_limit?: number;
  license_keys?: number;
  pwyw?: number;
  pwyw_suggested?: number | null;
  pwyw_max?: number | null;
  slug: string;
  name: string;
  price_cents: number;
  description: string;
  status: ProductStatus;
  sort_key: number;
  mintage: number | null;
  weight_g: number | null;
  specs: string;
  images: string;
  created_at: number;
  updated_at: number;
};

function parseJsonArray(text: string): unknown[] {
  try {
    const v = JSON.parse(text);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

export function rowToProduct(row: ProductRow, now = Date.now()): Product {
  // The date decides, not the job that later writes 'active' into the row: on sale to the second, and if the job is late too.
  const due = row.status === 'draft' && row.publish_at != null && row.publish_at <= now;
  const images = parseJsonArray(row.images).filter((x): x is string => typeof x === 'string' && IMAGE_REF_RE.test(x));
  const specs = parseJsonArray(row.specs).flatMap((s) => {
    if (!s || typeof s !== 'object') return [];
    const { label, value } = s as Record<string, unknown>;
    return typeof label === 'string' && typeof value === 'string' ? [{ label, value }] : [];
  });
  const options = parseJsonArray(row.options ?? '[]').flatMap((o) => {
    if (!o || typeof o !== 'object') return [];
    const { name, values } = o as Record<string, unknown>;
    if (typeof name !== 'string' || !Array.isArray(values)) return [];
    const vals = values.filter((v): v is string => typeof v === 'string' && v.length > 0);
    return vals.length ? [{ name, values: vals }] : [];
  }).slice(0, MAX_OPTIONS);
  return {
    slug: row.slug,
    name: row.name,
    options,
    tags: parseJsonArray(row.tags ?? '[]').filter((t): t is string => typeof t === 'string'),
    productType: row.product_type ?? '',
    vendor: row.vendor ?? '',
    seoTitle: row.seo_title ?? '',
    seoDescription: row.seo_description ?? '',
    preorderNote: row.preorder_note ?? '',
    depositPct: row.deposit_pct ?? 0,
    minQty: row.min_qty ?? 1,
    qtyStep: row.qty_step ?? 1,
    maxQty: row.max_qty ?? null,
    companyOnly: row.company_only === 1,
    kind: row.kind === 'digital' ? 'digital' : 'physical',
    giftCard: row.kind === 'digital' && row.gift_card === 1,
    downloadDays: row.download_days ?? 30,
    downloadLimit: row.download_limit ?? 5,
    licenseKeys: row.license_keys === 1,
    pwyw: termsOf(row),
    addons: row.gift_card === 1 ? [] : parseAddons(row.addons),
    addonsRaw: row.gift_card === 1 ? '[]' : row.addons ?? '[]',
    perBtc: null,
    variants: [],
    priceUnit: row.price_unit === 'btc' ? 'btc' : 'fiat',
    unpriced: false,
    priceSats: row.price_unit === 'btc' ? row.price_cents : null,
    compareAtSats: row.price_unit === 'btc' ? (row.compare_at_cents ?? null) : null,
    minPriceCents: row.price_cents,
    maxPriceCents: row.price_cents,
    priceCents: row.price_cents,
    compareAtCents: row.compare_at_cents ?? null,
    costCents: row.cost_cents ?? null,
    barcode: row.barcode ?? '',
    description: row.description,
    status: due ? 'active' : row.status,
    publishAt: row.status === 'draft' && !due ? row.publish_at ?? null : null,
    sortKey: row.sort_key,
    mintage: row.mintage,
    weightG: row.weight_g ?? null,
    specs,
    images,
    image: images[0] ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function rowToVariant(r: VariantRow): Variant {
  const options = [r.option1, r.option2, r.option3].filter((x): x is string => typeof x === 'string');
  return {
    id: r.id, key: `${r.product_slug}:${r.id}`, options, title: options.join(' / '), priceCents: r.price_cents, compareAtCents: r.compare_at_cents ?? null, priceSats: null, compareAtSats: null, sku: r.sku, barcode: r.barcode ?? '',
    image: r.image && IMAGE_REF_RE.test(r.image) ? r.image : null, costCents: r.cost_cents ?? null,
  };
}

/** Attaches variants (and price range) to products that have options. */
async function withVariants(db: D1Database, products: Product[]): Promise<Product[]> {
  const withOpts = products.filter((p) => p.options.length);
  if (!withOpts.length) return products;
  // One JSON parameter: D1 allows 100 bound parameters, and a shop can have more products with options than that.
  const { results } = await db
    .prepare('SELECT * FROM product_variants WHERE product_slug IN (SELECT value FROM json_each(?1)) ORDER BY position, id')
    .bind(JSON.stringify(withOpts.map((p) => p.slug)))
    .all<VariantRow>();
  const by = new Map<string, Variant[]>();
  for (const r of results ?? []) {
    const list = by.get(r.product_slug) ?? [];
    list.push(rowToVariant(r));
    by.set(r.product_slug, list);
  }
  for (const p of withOpts) {
    // Only variants whose values match the current options count.
    p.variants = (by.get(p.slug) ?? []).filter((v) => v.options.length === p.options.length && v.options.every((val, i) => p.options[i].values.includes(val)));
    // Pay what you want is for products without variants (the admin refuses both together): a variant always has its own price.
    if (p.variants.length) p.pwyw = null;
    if (p.priceUnit === 'btc') for (const v of p.variants) { v.priceSats = v.priceCents; v.compareAtSats = v.compareAtCents; }
    if (p.variants.length) {
      const prices = p.variants.map((v) => v.priceCents);
      p.minPriceCents = Math.min(...prices);
      p.maxPriceCents = Math.max(...prices);
    }
  }
  return products;
}

/** Attaches the contents to the products that are bundles. */
async function withBundles(db: D1Database, products: Product[], all = false): Promise<Product[]> {
  if (!products.length) return products;
  const bundles = await loadBundles(db, all ? undefined : products.map((p) => p.slug));
  if (bundles.size) for (const p of products) p.bundle = bundles.get(p.slug) ?? null;
  return products;
}

/** Sats → minor units of the store currency at `perBtc`, rounded half up. */
export const satsToCents = (sats: number, perBtc: number) => Math.round((sats * perBtc) / 1e6);

/**
 * BTC-priced products: fills priceCents (and compare-at, min/max) from the
 * stored sats at the current rate. Without a usable rate the product is
 * marked `unpriced` and resolveKey refuses it, so it can't be bought.
 * Pass `perBtc` to convert at a known rate (tests); otherwise the cached shop rate is used.
 */
export async function withBtcPrices(products: Product[], perBtc?: number | null): Promise<Product[]> {
  const btc = products.filter((p) => p.priceUnit === 'btc');
  if (!btc.length) return products;
  let rate = perBtc;
  if (rate === undefined) {
    // Loaded lazily: lib/btcRate imports this module.
    const { getBtcRate, isRateExpired } = await import('../lib/btcRate.ts');
    const r = await getBtcRate().catch(() => null);
    rate = r && !isRateExpired(r) ? r.perBtc : null;
  }
  for (const p of btc) {
    // No rate: 0 in the store currency (never shown as a price; the shop shows the BTC price only).
    if (!rate) p.unpriced = true;
    p.perBtc = rate || null;
    const cents = (s: number) => (rate ? satsToCents(s, rate) : 0);
    p.priceCents = cents(p.priceSats ?? 0);
    p.compareAtCents = p.compareAtSats === null ? null : cents(p.compareAtSats);
    for (const v of p.variants) {
      v.priceCents = cents(v.priceSats ?? 0);
      v.compareAtCents = v.compareAtSats === null ? null : cents(v.compareAtSats);
    }
    const prices = p.variants.length ? p.variants.map((v) => v.priceCents) : [p.priceCents];
    p.minPriceCents = Math.min(...prices);
    p.maxPriceCents = Math.max(...prices);
  }
  return products;
}

// On a storefront page in another language than the default, names and descriptions come back translated (core/translations.ts).
const bySlug = (p: Product) => p.slug;
const byDisplayOrder = (a: Product, b: Product) => a.sortKey - b.sortKey || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0);

/** Names and long texts, then options, add-ons and details, in the page's language. */
async function inPageLanguage(db: D1Database, products: Product[]): Promise<Product[]> {
  const lang = contentLang();
  if (!lang || !products.length) return products;
  return localizeCatalogTexts(db, await localize(db, 'product', products, bySlug), lang, !contentShowsMachine());
}

/** Every product (any status), in display order. */
export async function loadProducts(db: D1Database, opts: { status?: ProductStatus } = {}): Promise<Product[]> {
  // A scheduled draft may be on sale already (rowToProduct), so both ask for the dated drafts and let the row decide.
  const stmt = opts.status === 'active'
    ? db.prepare("SELECT * FROM products WHERE status = 'active' OR (status = 'draft' AND publish_at IS NOT NULL)")
    : opts.status
      ? db.prepare('SELECT * FROM products WHERE status = ?1').bind(opts.status)
      : db.prepare('SELECT * FROM products');
  const { results } = await stmt.all<ProductRow>();
  const now = Date.now();
  const rows = (results ?? []).map((x) => rowToProduct(x, now)).filter((p) => !opts.status || p.status === opts.status);
  return inPageLanguage(db, inMarket(await withBtcPrices(inCatalog(await withBundles(db, await withVariants(db, rows.sort(byDisplayOrder)), true)))));
}

export async function getProduct(db: D1Database, slug: string): Promise<Product | null> {
  if (!SLUG_RE.test(slug)) return null;
  const row = await db.prepare('SELECT * FROM products WHERE slug = ?1').bind(slug).first<ProductRow>();
  return row ? (await inPageLanguage(db, inMarket(await withBtcPrices(inCatalog(await withBundles(db, await withVariants(db, [rowToProduct(row)])))))))[0] ?? null : null;
}

/** Products by slug, for the given slugs only. */
export async function getProducts(db: D1Database, slugs: readonly string[]): Promise<Map<string, Product>> {
  const wanted = [...new Set(slugs.map((s) => splitKey(s).slug))].filter((s) => SLUG_RE.test(s));
  if (!wanted.length) return new Map();
  const { results } = await db
    .prepare('SELECT * FROM products WHERE slug IN (SELECT value FROM json_each(?1))')
    .bind(JSON.stringify(wanted))
    .all<ProductRow>();
  const list = await inPageLanguage(db, inMarket(await withBtcPrices(inCatalog(await withBundles(db, await withVariants(db, (results ?? []).map((x) => rowToProduct(x))))))));
  return new Map(list.map((p) => [p.slug, p]));
}

/**
 * Makes scheduled products whose time has come active in the table (every minute, src/index.tsx). The shop already
 * sells them by then; this writes it down, logs it, and drops cached pages. Safe to run twice: the date goes with the change.
 */
export async function publishDueProducts(db: D1Database, now = Date.now()): Promise<string[]> {
  const { results } = await db.prepare("SELECT slug, publish_at FROM products WHERE status = 'draft' AND publish_at IS NOT NULL AND publish_at <= ?1 ORDER BY publish_at LIMIT ?2")
    .bind(now, MAX_DUE_PER_RUN).all<{ slug: string; publish_at: number }>();
  if (!results?.length) return [];
  const done: string[] = [];
  const CHUNK = 25;
  for (let i = 0; i < results.length; i += CHUNK) {
    const part = results.slice(i, i + CHUNK);
    const res = await db.batch([
      ...part.flatMap((x) => [
        // Only if nobody changed the date or the status since it was read.
        db.prepare("UPDATE products SET status = 'active', publish_at = NULL, updated_at = ?3 WHERE slug = ?1 AND status = 'draft' AND publish_at = ?2").bind(x.slug, x.publish_at, now),
        db.prepare("INSERT INTO cms_activity (at, admin_id, admin, what) SELECT ?1, 'system', 'Schedule', ?2 WHERE changes() = 1").bind(now, `product went live: ${x.slug}`),
      ]),
      db.prepare(HTML_CACHE_BUMP_SQL),
    ]);
    part.forEach((x, k) => { if (res[k * 2].meta.changes) done.push(x.slug); });
  }
  return done;
}

/**
 * Copies store.config.ts `catalog` into `products` (as active, with a qty-0
 * stock row each) once per database, marked by cms_settings.catalog_seeded.
 * After one run has finished, every later call in the same Worker isolate
 * returns at once without touching D1 (index.tsx still invokes it per
 * request). `fresh` skips the latch so tests can seed another database.
 * A marker, not "the table is empty": a shop that deletes every sample
 * product must not get them back on the next cold start.
 *
 * The latch is a plain flag set after a run succeeds, never a stored promise:
 * the Workers runtime refuses to wait on a promise that another request
 * created ("handle_cross_request_promise_resolution"), which turned every
 * storefront page into an error. Two requests that arrive together may both
 * run the check; that is safe because the seed is INSERT OR IGNORE.
 */
let seeded = false;

async function seedCatalogNow(db: D1Database): Promise<void> {
  const MARK = db.prepare("INSERT OR IGNORE INTO cms_settings (key, value) VALUES ('catalog_seeded', '1')");
  const [mark, row] = await db.batch<{ n: number }>([
    db.prepare("SELECT COUNT(*) AS n FROM cms_settings WHERE key = 'catalog_seeded'"),
    db.prepare('SELECT COUNT(*) AS n FROM products'),
  ]);
  if ((mark.results[0]?.n ?? 0) > 0) return;
  if ((row.results[0]?.n ?? 0) > 0 || !config.catalog.length) { await MARK.run(); return; }
  const t = Date.now();
  await db.batch([
    MARK,
    ...config.catalog.flatMap((p, i) => [
      db.prepare(
        `INSERT OR IGNORE INTO products (slug, name, price_cents, description, status, sort_key, mintage, specs, images, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, 'active', ?5, ?6, ?7, ?8, ?9, ?9)`,
      ).bind(
        p.slug, p.name, p.priceCents, p.description ?? '', p.sortKey ?? i + 1, p.mintage ?? null,
        JSON.stringify(p.specs ?? []), JSON.stringify(p.images.filter((x) => IMAGE_REF_RE.test(x))), t,
      ),
      db.prepare('INSERT OR IGNORE INTO stock (slug, qty) VALUES (?1, 0)').bind(p.slug),
    ]),
  ]);
}

export async function seedCatalog(db: D1Database, fresh = false): Promise<void> {
  if (fresh) return seedCatalogNow(db);
  if (seeded) return;
  await seedCatalogNow(db);
  seeded = true;
}

/** Drops the in-isolate latch. Tests use this to measure a cold seed. */
export function resetCatalogSeedForTests(): void {
  seeded = false;
}

/** Without a currency: the store's, or what the buyer reads it in (core/market.ts inMoney). */
export function formatMoney(cents: number, currency?: string): string {
  const shown = currency ? null : currentMoney();
  if (shown) return formatIn(shown, cents, numberLocale());
  return new Intl.NumberFormat(numberLocale(), { style: 'currency', currency: currency ?? CURRENCY }).format(cents / 100);
}

/** URL for an image reference: uploads are served from /media/…, site paths as they are. */
export function productImageUrl(image: string | null | undefined): string {
  if (!image || !IMAGE_REF_RE.test(image)) return '';
  return image.startsWith('media:') ? `/media/${image.slice(6)}` : image;
}

/** Absolute image URL, for emails. */
export const absoluteImageUrl = (image: string | null | undefined, origin: string) => {
  const u = productImageUrl(image);
  return u ? `${origin.replace(/\/+$/, '')}${u}` : '';
};
