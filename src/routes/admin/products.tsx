// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import { MAX_DISCOUNT_PCT, MAX_INTERVAL_COUNT, MAX_PLANS_PER_PRODUCT, parsePlanForm, planLabel, type Plan as SubPlan } from '../../core/subscriptions';
import type { Context } from 'hono';
import type { AppEnv } from '../../types';
import { flash } from '../../lib/auth';
import { scheduleError } from '../../core/schedule';
import {
  getProduct, IMAGE_REF_RE, isValidSlug, loadProducts, MAX_OPTION_VALUES, MAX_OPTIONS, MAX_VARIANTS, PRODUCT_STATUSES, RESERVED_SLUGS, seedCatalog, SLUG_RE,
  CURRENCY, type PriceUnit, type Product, type ProductOption, type ProductStatus,
} from '../../core/catalog';
import { getBtcRate, isRateExpired, parseBtc, satsToInput } from '../../lib/btcRate';
import { readAllStock } from '../../core/stock';
import { readBackorderDates } from '../../core/backorders';
import { parseSpecs, parseTags } from '../../core/productFields';
import { comboCount, filterVariants, optionStatements, planOptions, skuFrom, stockSet, variantUpdate, VARIANTS_PER_PAGE, type VariantEdit } from '../../core/variants';
import { loadLocations } from '../../core/locations';
import { fillStatement } from '../../core/backorders';
import { can, canOpen } from '../../lib/permissions';
import { allFieldValues, fieldStatements, fieldValuesOf, loadFieldDefs, parseFieldForm, type FieldDef } from '../../core/customFields';
import { CustomFieldsCard } from './customFields';
import { applyPlan, CSV_COLUMNS, fieldColumn, exportCsv, MAX_CSV_BYTES, planImport, type Plan } from '../../core/productCsv';
import { MEDIA_KEY_RE } from '../../lib/media';
import { formatBytes, MAX_DOWNLOAD_DAYS, MAX_DOWNLOAD_LIMIT, MAX_FILE_BYTES, MAX_FILES_PER_PRODUCT, MAX_KEYS_PER_ADD, parseKeys, type ProductKind } from '../../core/digital';
import { addKeys, deleteFile, deleteProductDigital, fillPendingKeys, listFiles, poolCounts, removeUnassignedKeys, storeFile, unassignedKeys, type PoolCounts, type ProductFile } from '../../lib/digital';
import { orderLink } from '../../lib/orders';

import { loadCollections } from '../../core/collections';
import { productLink, SHOP_TZ } from '../../core/store';
import { deleteProductImage, MAX_IMAGES_PER_PRODUCT, MAX_UPLOAD_BYTES, mediaConfigured, storeProductImage } from '../../lib/media';
import { productImageUrl } from '../../lib/site';
import { giftCardsOn } from '../../lib/giftcards';
import { centsToInput, fmtDate, fromTzInput, money, parseMoney, slugify, str, toTzInput } from '../../lib/util';
import { cleanBarcode, marginOf } from '../../core/pricing';
import { DEPOSIT_PCT_RANGE } from '../../core/deposits';
import { LIMITS } from '../../core/orderLimits';
import { MAX_ORDER_QTY, quantityText, settingError, type QuantitySetting } from '../../core/quantityRules';
import { PWYW_HARD_MAX, validateTerms, type PwywTerms } from '../../core/pwyw';
import { bundleNames, bundlesUsing, MAX_BUNDLE_ITEM_QTY, MAX_BUNDLE_ITEMS, saveBundle } from '../../core/bundles';

/** products.pwyw_max: null when the product takes the built-in ceiling. */
const pwywMaxColumn = (t: PwywTerms | null) => (t && t.max < PWYW_HARD_MAX[t.unit] ? t.max : null);
import { Amount, Icon, PageHeader, ProductBadge } from '../../views/ui';
import { AppLinks } from './apps';
import { TranslateButton } from './translations';
import { render, who, logActivity } from './common';
import { parseAddons } from '../../core/addons';
import { AddonsCard } from './productAddons';
import { TaxClassCard } from './taxSetup';
import { COUNTRIES } from '../../core/countries';
import { readyCarriers } from '../../lib/parcels';
import { productCustoms, setProductCustoms, type ProductCustoms } from '../../lib/parcels/customs';
import { parseCarrierSettings } from '../../lib/parcels/settings';
import { productTaxClass, setProductTaxClass } from '../../lib/taxClasses';

/**
 * Products: name, price, status, photos, description and specs. The slug is
 * set once: stock rows and order lines refer to it. Quantities stay on the
 * Stock page.
 */
const r = new Hono<AppEnv>();

const MAX_QTY = 100_000;
const STATUS_LABEL: Record<ProductStatus, string> = { active: 'Active', draft: 'Draft', archived: 'Archived' };

/** Price column for a product priced in BTC: its exact BTC price (or range). */
const BtcPriceRange = ({ p }: { p: Product }) => {
  const sats = p.variants.length ? p.variants.map((v) => v.priceSats ?? 0) : [p.priceSats ?? 0];
  const lo = Math.min(...sats), hi = Math.max(...sats);
  return lo === hi ? <Amount cents={p.minPriceCents} sats={lo} /> : <><Amount cents={p.minPriceCents} sats={lo} /> – <Amount cents={p.maxPriceCents} sats={hi} /></>;
};

const specsToText = (p: Pick<Product, 'specs'>) => p.specs.map((s) => `${s.label}: ${s.value}`).join('\n');

type Form = { companyOnly?: boolean; minQty?: string; qtyStep?: string; maxQty?: string; deposit?: string; publishAt?: string; publishWas?: string; costWas?: string; pwyw?: boolean; pwywSuggested?: string; pwywMax?: string; kind?: string; downloadDays?: string; downloadLimit?: string; licenseKeys?: boolean; termsSent?: boolean; name: string; slug: string; price: string; unit?: string; status: string; sort: string; mintage: string; weight: string; description: string; specs: string; tags: string; ptype: string; seoTitle?: string; seoDescription?: string; preorder?: string; vendor?: string; compareAt?: string; cost?: string; barcode?: string; collections?: string[]; collectionsSent?: boolean; custom?: Record<string, unknown> };

export { parseTags };

function validate(f: Form, isNew: boolean): { ok: true; v: { companyOnly: boolean; quantity: QuantitySetting; publishAt: number | null; pwyw: PwywTerms | null; kind: ProductKind; giftCard: boolean; downloadDays: number; downloadLimit: number; licenseKeys: boolean; preorderNote: string; depositPct: number; seoTitle: string; seoDescription: string; name: string; slug: string; priceCents: number; status: ProductStatus; sortKey: number; mintage: number | null; weightG: number | null; description: string; specs: { label: string; value: string }[]; tags: string[]; productType: string; vendor: string; compareAtCents: number | null; costCents: number | null; barcode: string; priceUnit: PriceUnit } } | { ok: false; error: string } {
  const name = f.name.replace(/\s+/g, ' ').trim();
  if (!name || name.length > 120) return { ok: false, error: 'Name is required (up to 120 characters).' };
  const slug = f.slug.trim();
  if (isNew && !isValidSlug(slug)) {
    return { ok: false, error: RESERVED_SLUGS.has(slug) ? `“${slug}” is reserved by the shop; pick another URL name.` : 'URL name: lowercase letters, digits and single hyphens, up to 80 characters.' };
  }
  // Priced in BTC: price and compare-at are stored in sats (see migrations/0047_btc_prices.sql).
  const priceUnit: PriceUnit = f.unit === 'btc' ? 'btc' : 'fiat';
  const btc = priceUnit === 'btc';
  const parse = (x: string) => (btc ? parseBtc(x) : parseMoney(x));
  const max = btc ? 21e14 : 100_000_000;
  const priceCents = parse(f.price);
  if (priceCents === null || priceCents > max || (btc && priceCents < 1)) return { ok: false, error: btc ? 'Enter a BTC price like 0.0042 (up to 8 decimals).' : 'Enter a price like 59.00.' };
  // 'scheduled' is a draft with a go-live time (core/schedule.ts); any other status has none.
  let publishAt: number | null = null;
  if (f.status === 'scheduled') {
    publishAt = fromTzInput(f.publishAt);
    if (publishAt === null) return { ok: false, error: 'Pick the date and time the product goes live, or another status.' };
    const wrong = scheduleError(publishAt);
    if (wrong) return { ok: false, error: wrong };
  }
  const status = f.status === 'scheduled' ? 'draft' : f.status as ProductStatus;
  if (!PRODUCT_STATUSES.includes(status)) return { ok: false, error: 'Pick a status.' };
  const compareAtCents = (f.compareAt ?? '').trim() === '' ? null : parse(f.compareAt ?? '');
  if (compareAtCents !== null && (compareAtCents > max || compareAtCents <= priceCents)) return { ok: false, error: 'Compare-at price must be higher than the price, or empty.' };
  if ((f.compareAt ?? '').trim() !== '' && compareAtCents === null) return { ok: false, error: btc ? 'Enter a compare-at price like 0.005, or leave it empty.' : 'Enter a compare-at price like 79.00, or leave it empty.' };
  const costCents = (f.cost ?? '').trim() === '' ? null : parseMoney(f.cost ?? '');
  if ((f.cost ?? '').trim() !== '' && (costCents === null || costCents > 100_000_000)) return { ok: false, error: 'Enter a cost per item like 25.00, or leave it empty.' };
  const sortKey = f.sort.trim() === '' ? 0 : Number(f.sort);
  if (!Number.isInteger(sortKey) || Math.abs(sortKey) > 100_000) return { ok: false, error: 'Position must be a whole number.' };
  const mintage = f.mintage.trim() === '' ? null : Number(f.mintage);
  if (mintage !== null && (!Number.isInteger(mintage) || mintage < 1 || mintage > 10_000_000)) return { ok: false, error: 'Edition size must be a whole number above 0, or empty.' };
  // A gift card is a digital product whose price is its value: no BTC price (it would change) and no pay what you want.
  const giftCard = f.kind === 'gift';
  if (giftCard && priceUnit === 'btc') return { ok: false, error: 'A gift card has a fixed value in the store currency: price it in that, not in BTC.' };
  if (giftCard && f.pwyw) return { ok: false, error: 'A gift card has fixed values: turn off Pay what you want, or offer variants.' };
  const kind: ProductKind = f.kind === 'digital' || giftCard ? 'digital' : 'physical';
  // A digital product weighs nothing: shipping never counts it.
  const weightG = kind === 'digital' || f.weight.trim() === '' ? null : Number(f.weight);
  if (weightG !== null && (!Number.isInteger(weightG) || weightG < 0 || weightG > 10_000_000)) return { ok: false, error: 'Weight must be whole grams, or empty.' };
  const downloadDays = (f.downloadDays ?? '').trim() === '' ? 30 : Number(f.downloadDays);
  if (!Number.isInteger(downloadDays) || downloadDays < 0 || downloadDays > MAX_DOWNLOAD_DAYS) return { ok: false, error: `Download period: whole days from 0 (no end) to ${MAX_DOWNLOAD_DAYS}.` };
  const downloadLimit = (f.downloadLimit ?? '').trim() === '' ? 5 : Number(f.downloadLimit);
  if (!Number.isInteger(downloadLimit) || downloadLimit < 0 || downloadLimit > MAX_DOWNLOAD_LIMIT) return { ok: false, error: `Download limit: a whole number from 0 (no limit) to ${MAX_DOWNLOAD_LIMIT}.` };
  const description = f.description.replace(/\r\n/g, '\n').trim();
  if (description.length > 5000) return { ok: false, error: 'Description is limited to 5,000 characters.' };
  const specs = parseSpecs(f.specs);
  if (!specs) return { ok: false, error: 'Specs: one “Label: value” per line, up to 20 lines.' };
  const productType = f.ptype.replace(/\s+/g, ' ').trim().slice(0, 60);
  const vendor = (f.vendor ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
  const seoTitle = (f.seoTitle ?? '').replace(/\s+/g, ' ').trim().slice(0, 70);
  const seoDescription = (f.seoDescription ?? '').replace(/\s+/g, ' ').trim().slice(0, 320);
  const preorderNote = (f.preorder ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
  // A deposit is a share of a pre-order's price (core/deposits.ts).
  const pct = (f.deposit ?? '').trim();
  const depositPct = pct === '' ? 0 : Number(pct);
  if (pct !== '' && (!Number.isInteger(depositPct) || depositPct < DEPOSIT_PCT_RANGE[0] || depositPct > DEPOSIT_PCT_RANGE[1])) return { ok: false, error: `The deposit is a whole percentage from ${DEPOSIT_PCT_RANGE[0]} to ${DEPOSIT_PCT_RANGE[1]}, or empty.` };
  if (depositPct && !preorderNote) return { ok: false, error: 'A deposit is for pre-orders: fill in Pre-order too, or empty the deposit.' };
  if (depositPct && kind !== 'physical') return { ok: false, error: 'A deposit is for products that ship: a download or gift card is delivered when it is paid.' };
  // Pay what you want (core/pwyw.ts): the price is the minimum; a suggestion and a maximum are optional.
  let pwyw: PwywTerms | null = null;
  if (f.pwyw) {
    const opt = (x: string | undefined) => ((x ?? '').trim() === '' ? null : parse(x ?? '') ?? NaN);
    const suggested = opt(f.pwywSuggested), top = opt(f.pwywMax);
    if (Number.isNaN(suggested) || Number.isNaN(top)) return { ok: false, error: btc ? 'Enter the suggested and maximum prices in BTC, like 0.005, or leave them empty.' : 'Enter the suggested and maximum prices like 25.00, or leave them empty.' };
    if (compareAtCents !== null) return { ok: false, error: 'A pay-what-you-want product has no compare-at price: leave it empty.' };
    const t = validateTerms(priceUnit, priceCents, suggested, top);
    if (!t.ok) return { ok: false, error: t.error };
    pwyw = t.terms;
  }
  // How many buyers can order at once (core/quantityRules.ts).
  const count = (x: string | undefined) => { const n = (x ?? '').trim(); return n === '' ? null : /^\d{1,6}$/.test(n) ? Number(n) : NaN; };
  const quantity: QuantitySetting = { minQty: count(f.minQty) ?? 1, qtyStep: count(f.qtyStep) ?? 1, maxQty: count(f.maxQty) };
  const badQuantity = settingError(quantity, { giftCard, licenseKeys: kind === 'digital' && !!f.licenseKeys });
  if (badQuantity) return { ok: false, error: badQuantity };
  return { ok: true, v: { companyOnly: !!f.companyOnly, quantity, publishAt, pwyw, kind, giftCard, downloadDays, downloadLimit, licenseKeys: kind === 'digital' && !giftCard && !!f.licenseKeys, preorderNote, depositPct, seoTitle, seoDescription, name, slug, priceCents, status, sortKey, mintage, weightG, description, specs, tags: parseTags(f.tags), productType, vendor, compareAtCents, costCents, barcode: cleanBarcode(f.barcode ?? ''), priceUnit } };
}

const readForm = async (c: Context<AppEnv>): Promise<Form & { photos: File[]; custom: Record<string, string> }> => {
  const f = await c.req.parseBody({ all: true });
  const one = (v: unknown) => (Array.isArray(v) ? v[v.length - 1] : v);
  return {
    name: str(one(f.name), 200), slug: str(one(f.slug), 100), price: str(one(f.price), 20), unit: str(one(f.price_unit), 10), status: str(one(f.status), 20), publishAt: str(one(f.publish_at), 30), publishWas: str(one(f.publish_was), 30), costWas: f.cost_was === undefined ? undefined : str(one(f.cost_was), 20),
    sort: str(one(f.sort), 10), mintage: str(one(f.mintage), 12), weight: str(one(f.weight), 12), description: String(one(f.description) ?? '').slice(0, 6000), specs: String(one(f.specs) ?? '').slice(0, 4000),
    tags: String(one(f.tags) ?? '').slice(0, 1500), ptype: str(one(f.ptype), 80), vendor: str(one(f.vendor), 80), compareAt: str(one(f.compare_at), 20), cost: str(one(f.cost), 20), barcode: str(one(f.barcode), 60),
    pwyw: one(f.pwyw) === '1', pwywSuggested: str(one(f.pwyw_suggested), 20), pwywMax: str(one(f.pwyw_max), 20),
    seoTitle: str(one(f.seo_title), 120), seoDescription: String(one(f.seo_description) ?? '').slice(0, 600), preorder: str(one(f.preorder), 200), deposit: str(one(f.deposit), 5), minQty: str(one(f.min_qty), 8), qtyStep: str(one(f.qty_step), 8), maxQty: str(one(f.max_qty), 8), companyOnly: one(f.visible_to) === 'companies',
    kind: str(one(f.kind), 20), downloadDays: str(one(f.download_days), 10), downloadLimit: str(one(f.download_limit), 10), licenseKeys: one(f.license_keys) === '1', termsSent: one(f.terms_sent) === '1',
    collections: ([] as unknown[]).concat(f.collections ?? []).filter((x): x is string => typeof x === 'string').slice(0, 200),
    collectionsSent: one(f.collections_sent) === '1',
    custom: Object.fromEntries(Object.entries(f).filter(([k]) => k.startsWith('cf_')).map(([k, v]) => [k, (Array.isArray(v) ? v.map(String).join(',') : String(v ?? '')).slice(0, 6000)])),
    photos: ([] as unknown[]).concat(f.photos ?? []).filter((x): x is File => x instanceof File && x.size > 0),
  };
};

/** Puts the product in exactly these manual collections (automated ones follow their rules). */
async function syncCollections(db: D1Database, slug: string, handles: string[]): Promise<void> {
  const [manualRows, haveRows] = await db.batch<{ handle: string }>([
    db.prepare("SELECT handle FROM collections WHERE kind = 'manual'"),
    db.prepare('SELECT handle FROM collection_products WHERE product_slug = ?1').bind(slug),
  ]);
  const manual = manualRows.results.map((x) => x.handle);
  const want = new Set(handles.filter((h) => manual.includes(h)));
  const have = new Set(haveRows.results.map((x) => x.handle));
  const stmts = [
    ...manual.filter((h) => have.has(h) && !want.has(h)).map((h) => db.prepare('DELETE FROM collection_products WHERE handle = ?1 AND product_slug = ?2').bind(h, slug)),
    ...manual.filter((h) => want.has(h) && !have.has(h)).map((h) => db.prepare('INSERT INTO collection_products (handle, product_slug, position) VALUES (?1, ?2, (SELECT COALESCE(MAX(position), -1) + 1 FROM collection_products WHERE handle = ?1))').bind(h, slug)),
  ];
  if (stmts.length) await db.batch(stmts);
}

/** Stores photos sent with the product form. Returns a message for the admin and the refs added. */
async function addPhotos(c: Context<AppEnv>, slug: string, existing: string[], files: File[]): Promise<{ refs: string[]; errors: string[] }> {
  const refs: string[] = [];
  const errors: string[] = [];
  const room = MAX_IMAGES_PER_PRODUCT - existing.length;
  if (files.length > room) return { refs, errors: [`A product can have ${MAX_IMAGES_PER_PRODUCT} photos; there is room for ${Math.max(0, room)} more. The product was saved without the new photos.`] };
  // Uploaded side by side (each is one R2 write); the order of the files is kept.
  const results = await Promise.all(files.map((file) => storeProductImage(c.env, slug, file)));
  for (const res of results) { if ('ref' in res) refs.push(res.ref); else errors.push(res.error); }
  return { refs, errors };
}

/** One upload request is buffered in memory: refuse a body over the cap before reading it. */
const tooLarge = (c: Context<AppEnv>) => Number(c.req.header('content-length') ?? 0) > MAX_UPLOAD_BYTES;

// ── The product form ─────────────────────────────────────────────────────
// Like Shopify's product page: cards in a main column (title and description, media, pricing,
// inventory, search listing) and a sidebar (status, organization). Every field belongs to the one
// form `pform` through its `form` attribute, so the cards can sit between other forms (options,
// variants, photo actions) and still save together, with the unsaved-changes bar tracking them all.
const FORM = 'pform';
const PHOTO_TYPES = 'image/png,image/jpeg,image/webp,image/gif,image/avif';

const TitleCard = ({ p, isNew }: { p: Partial<Form>; isNew: boolean }) => (
  <div class="card">
    <div class="field"><label for="p-name">Title</label><input id="p-name" form={FORM} type="text" name="name" value={p.name ?? ''} required maxlength={120} placeholder="Silver bar, 1 oz" /></div>
    {isNew ? (
      <div class="field">
        <label for="p-slug">URL handle</label>
        <input id="p-slug" form={FORM} type="text" name="slug" value={p.slug ?? ''} maxlength={80} pattern={SLUG_RE.source} placeholder="silver-bar-1oz" data-slug-from="p-name" />
        <span class="hint">The address is /shop/<b>url-handle</b>. Filled from the title if you leave it empty. It can't change later: stock and orders refer to it.</span>
      </div>
    ) : null}
    <div class="field">
      <label for="p-desc">Description</label>
      <div class="md-bar" role="toolbar" aria-label="Formatting" data-md-for="p-desc" hidden>
        <button type="button" class="btn btn-plain" data-md="bold" aria-label="Bold" title="Bold"><b>B</b></button>
        <button type="button" class="btn btn-plain" data-md="italic" aria-label="Italic" title="Italic"><i>I</i></button>
        <button type="button" class="btn btn-plain" data-md="heading" aria-label="Heading" title="Heading">H</button>
        <button type="button" class="btn btn-plain" data-md="list" aria-label="Bulleted list" title="Bulleted list">• List</button>
        <button type="button" class="btn btn-plain" data-md="link" aria-label="Link" title="Link">Link</button>
      </div>
      <textarea id="p-desc" form={FORM} name="description" rows={8} maxlength={5000}>{p.description ?? ''}</textarea>
      <span class="hint">Formatting uses Markdown: **bold**, *italic*, lists and links. A blank line starts a new paragraph. Plain text works too.</span>
    </div>
  </div>
);

const MediaCard = ({ slug, name, images, media }: { slug?: string; name: string; images: string[]; media: boolean }) => (
  <div class="card">
    <div class="card-h"><h2>Media</h2><span class="muted">{images.length}/{MAX_IMAGES_PER_PRODUCT}</span></div>
    {images.length ? (
      <div class="media-grid" style="margin-bottom:12px">
        {images.map((ref, i) => (
          <figure class="media-item">
            <img src={productImageUrl(ref)} alt={i === 0 ? `${name}, main photo` : `${name}, photo ${i + 1}`} />
            <figcaption>
              {i === 0 ? <span class="badge b-info plain">Main</span> : (
                <form method="post" action={`/admin/products/${slug}/images/main`} class="inline">
                  <input type="hidden" name="ref" value={ref} /><button class="btn btn-plain" type="submit">Make main</button>
                </form>
              )}
              <form method="post" action={`/admin/products/${slug}/images/remove`} class="inline" data-confirm="Remove this photo?">
                <input type="hidden" name="ref" value={ref} /><button class="btn btn-plain" type="submit" aria-label={`Remove photo ${i + 1}`}><Icon name="x" /></button>
              </form>
            </figcaption>
          </figure>
        ))}
      </div>
    ) : null}
    {media ? (
      <div class="dropzone" data-dropzone>
        <input id="p-photos" class="dz-input" form={FORM} type="file" name="photos" accept={PHOTO_TYPES} multiple />
        <label class="btn" for="p-photos">Add files</label>
        <span class="muted">or drop files to upload</span>
        <ul class="dz-list" data-dz-list aria-live="polite"></ul>
      </div>
    ) : <p class="hint">Uploads are off: bind an R2 bucket as <span class="mono">MEDIA</span> in wrangler.toml.</p>}
    <span class="hint">PNG, JPEG, WebP, GIF or AVIF, up to 8 MB each and 32 MB per save. The first photo is the main one in the shop. Square photos look best. They upload when you save.</span>
  </div>
);

const PricingCard = ({ p, hasVariants, showCost }: { p: Partial<Form>; hasVariants?: boolean; showCost?: boolean }) => {
  const btc = p.unit === 'btc';
  const price = btc ? null : parseMoney(p.price ?? '');
  const cost = (p.cost ?? '').trim() === '' ? null : parseMoney(p.cost ?? '');
  const m = price !== null && cost !== null ? marginOf(price, cost) : null;
  return (
    <div class="card">
      <div class="card-h"><h2>Pricing</h2></div>
      <div class="field"><label for="p-unit">Price set in</label>
        <select id="p-unit" form={FORM} name="price_unit" data-price-unit>
          <option value="fiat" selected={!btc}>{CURRENCY}: the BTC price follows the BTC rate</option>
          <option value="btc" selected={btc}>BTC: the price stays fixed in BTC</option>
        </select>
        <span class="hint">Prices always show in BTC in the shop, with the {CURRENCY} value below. Set them in {CURRENCY} to keep their {CURRENCY} value when BTC moves, or in BTC to keep the BTC amount. Switching converts the prices{hasVariants ? ' (variants included)' : ''} at today’s rate when you save. Cost per item stays in {CURRENCY}.</span>
      </div>
      <div class="row">
        <div class="field"><label for="p-price">{hasVariants ? 'Default price' : 'Price'}</label><input id="p-price" form={FORM} type="text" inputmode="decimal" name="price" value={p.price ?? ''} required placeholder={btc ? '0.0042' : '59.00'} data-margin-price />{hasVariants ? <span class="hint">New variants start at this price. Each variant has its own price below.</span> : <span class="hint">{btc ? 'In BTC, up to 8 decimals. The invoice converts the order at the rate of the moment, so the amount paid can differ slightly.' : `In ${CURRENCY}. The BTC price follows the rate; the invoice fixes the BTC amount at checkout.`}</span>}</div>
        <div class="field"><label for="p-compare">Compare-at price</label><input id="p-compare" form={FORM} type="text" inputmode="decimal" name="compare_at" value={p.compareAt ?? ''} placeholder={btc ? '0.005' : '79.00'} /><span class="hint">{hasVariants ? 'For products without variants. ' : ''}The old price, shown struck through next to the price with a Sale badge. Must be higher than the price. Nothing is discounted: buyers pay the price.</span></div>
      </div>
      {hasVariants ? <p class="hint">Pay what you want is for products without options.</p> : (
        <div class="field">
          <label class="check"><input type="checkbox" form={FORM} name="pwyw" value="1" checked={!!p.pwyw} /> Pay what you want</label>
          <span class="hint">The buyer types their own price, at least the price above (the minimum, above 0). Codes and automatic discounts don't lower it, and it can't be sold as a subscription.</span>
          <div class="row">
            <div class="field"><label for="p-pwyw-s">Suggested price</label><input id="p-pwyw-s" form={FORM} type="text" inputmode="decimal" name="pwyw_suggested" value={p.pwywSuggested ?? ''} placeholder={btc ? '0.005' : '25.00'} /><span class="hint">The amount the product page starts with. Empty: the minimum.</span></div>
            <div class="field"><label for="p-pwyw-m">Maximum</label><input id="p-pwyw-m" form={FORM} type="text" inputmode="decimal" name="pwyw_max" value={p.pwywMax ?? ''} placeholder={btc ? '1' : '1000000.00'} /><span class="hint">The most a buyer can enter for one item. Empty: {btc ? '1 BTC' : `1,000,000.00 ${CURRENCY}`}.</span></div>
          </div>
        </div>
      )}
      {showCost ? <div class="row">
        <div class="field"><label for="p-cost">Cost per item</label><input form={FORM} type="hidden" name="cost_was" value={p.costWas ?? p.cost ?? ''} /><input id="p-cost" form={FORM} type="text" inputmode="decimal" name="cost" value={p.cost ?? ''} placeholder="25.00" data-margin-cost /><span class="hint">What one costs you. Customers never see it.</span></div>
        <div class="field"><span class="label" id="p-margin-l">Margin</span><div class="margin-out" aria-labelledby="p-margin-l" aria-live="polite" data-margin-out>{m ? `${centsToInput(m.profitCents)} profit · ${m.marginPercent}%` : '—'}</div><span class="hint">Price minus cost, and that as a share of the price.</span></div>
      </div> : null}
    </div>
  );
};

const InventoryCard = ({ p, hasVariants, gift }: { p: Partial<Form>; hasVariants?: boolean; gift?: boolean }) => (
  <div class="card">
    <div class="card-h"><h2>Inventory and shipping</h2></div>
    <div class="field"><label for="p-kind">Delivery</label>
      <select id="p-kind" form={FORM} name="kind">
        <option value="physical" selected={p.kind !== 'digital'}>Physical: shipped to the buyer</option>
        <option value="digital" selected={p.kind === 'digital'}>Digital: files to download, license keys</option>
        {gift || p.kind === 'gift' ? <option value="gift" selected={p.kind === 'gift'}>Gift card: a code emailed after payment</option> : null}
      </select>
      <span class="hint">A digital product has no weight and no shipping. Buyers download its files after the payment confirms; a cart of only digital products asks for no address. Files and keys are added on the product page after saving.{gift ? ' A gift card’s price is its value; use variants to offer several values.' : ''}</span>
    </div>
    <div class="row">
      <div class="field"><label for="p-weight">Weight (g)</label><input id="p-weight" form={FORM} type="number" name="weight" value={p.weight ?? ''} min="0" max="10000000" step="1" placeholder="Not weighed" /><span class="hint">Whole grams, for weight-based shipping rates. Leave empty to ignore weight.</span></div>
      <div class="field"><label for="p-mintage">Edition size</label><input id="p-mintage" form={FORM} type="number" name="mintage" value={p.mintage ?? ''} min="1" max="10000000" step="1" placeholder="Unlimited" /><span class="hint">For a limited edition: the most that will ever be made. Shown as "Limited to N".</span></div>
    </div>
    <div class="row3">
      <div class="field"><label for="p-min-qty">Minimum quantity</label><input id="p-min-qty" form={FORM} type="number" name="min_qty" value={p.minQty ?? ''} min="1" max={String(MAX_ORDER_QTY)} step="1" placeholder="1" /></div>
      <div class="field"><label for="p-qty-step">Case size</label><input id="p-qty-step" form={FORM} type="number" name="qty_step" value={p.qtyStep ?? ''} min="1" max={String(MAX_ORDER_QTY)} step="1" placeholder="1" /></div>
      <div class="field"><label for="p-max-qty">Maximum quantity</label><input id="p-max-qty" form={FORM} type="number" name="max_qty" value={p.maxQty ?? ''} min="1" max={String(MAX_ORDER_QTY)} step="1" placeholder={String(LIMITS.maxPerPiece)} /></div>
    </div>
    <p class="hint" style="margin-top:-6px;margin-bottom:14px">How many a buyer can order at once. A case size of 12 sells 12, 24, 36 and so on. {hasVariants ? 'Each variant counts by itself. ' : ''}An empty maximum uses the shop's limit ({LIMITS.maxPerPiece}, in <a href="/admin/settings">Settings → Order limits</a>); a number here can be higher. Orders you create yourself and sales at the counter can be for fewer.</p>
    <div class="field"><label for="p-barcode">Barcode (ISBN, UPC, GTIN, etc.)</label><input id="p-barcode" form={FORM} type="text" name="barcode" value={p.barcode ?? ''} maxlength={40} /><span class="hint">Spaces and dashes are removed. {hasVariants ? 'Each variant has its own barcode below. ' : ''}A valid 8, 12, 13 or 14 digit GTIN goes into the product's structured data.</span></div>
    <div class="field"><label for="p-preorder">Pre-order</label><input id="p-preorder" form={FORM} type="text" name="preorder" value={p.preorder ?? ''} maxlength={120} placeholder="Ships in March 2027" /><span class="hint">Leave empty for a normal sale. A note here sells the product ahead of shipping: the button says Pre-order and buyers see this text in the cart, checkout and emails. Stock still limits how many can be ordered, unless the item takes backorders. Quantities and backorder ship dates are on the <a href="/admin/stock">Stock</a> page.</span></div>
    <div class="field"><label for="p-deposit">Pre-order deposit (%)</label><input id="p-deposit" form={FORM} type="number" name="deposit" value={p.deposit ?? ''} min={DEPOSIT_PCT_RANGE[0]} max={DEPOSIT_PCT_RANGE[1]} step="1" placeholder="Paid in full" style="max-width:180px" /><span class="hint">The share of the price a buyer pays when they pre-order. You ask for the rest, with shipping, from the order when the item is ready; it ships once that is paid. Buyers can also pay everything at once.</span></div>
  </div>
);

const SearchCard = ({ p, slug }: { p: Partial<Form>; slug: string }) => (
  <div class="card">
    <div class="card-h"><h2>Search engine listing</h2></div>
    <div class="serp" data-serp data-url-base={productLink('')} aria-label="Search result preview">
      <div class="serp-url" data-serp-url>{productLink(slug || 'url-handle')}</div>
      <div class="serp-title" data-serp-title>{p.seoTitle || p.name || 'Product name'}</div>
      <div class="serp-desc" data-serp-desc>{p.seoDescription || p.description?.split('\n').find((l) => l.trim()) || 'The start of the description appears here.'}</div>
    </div>
    <div class="field"><label for="p-seo-title">Page title</label><input id="p-seo-title" form={FORM} type="text" name="seo_title" value={p.seoTitle ?? ''} maxlength={70} placeholder={p.name || 'Product name'} data-serp-in="title" /><span class="hint">Up to 70 characters. Blank uses the title.</span></div>
    <div class="field"><label for="p-seo-desc">Meta description</label><textarea id="p-seo-desc" form={FORM} name="seo_description" rows={3} maxlength={320} data-serp-in="desc">{p.seoDescription ?? ''}</textarea><span class="hint">Shown under the title in search results and link previews. Blank uses the start of the description.</span></div>
    <div class="field"><label for="p-specs">Specifications</label><textarea id="p-specs" form={FORM} name="specs" rows={5} placeholder={'Metal: Silver .999\nWeight: 31.1 g'}>{p.specs ?? ''}</textarea><span class="hint">One “Label: value” per line, shown as a table on the product page.</span></div>
  </div>
);

const StatusCard = ({ p }: { p: Partial<Form> }) => (
  <div class="card">
    <div class="card-h"><h2>Status</h2></div>
    <div class="field">
      <label class="sr-only" for="p-status">Status</label>
      <select id="p-status" form={FORM} name="status">
        {(['active', 'scheduled', 'draft', 'archived'] as const).map((s) => <option value={s} selected={(p.status ?? 'draft') === s}>{s === 'scheduled' ? 'Scheduled' : STATUS_LABEL[s]}</option>)}
      </select>
      <span class="hint">Only active products show in the shop. Draft products are hidden; archived ones leave the shop but stay in old orders.</span>
    </div>
    <div class="field" data-when="p-status" data-when-value="scheduled">
      <label for="p-publish">Goes live on</label>
      <input id="p-publish" form={FORM} type="datetime-local" name="publish_at" value={p.publishAt ?? ''} />
      {p.publishAt ? <input form={FORM} type="hidden" name="publish_was" value={p.publishAt} /> : null}
      <span class="hint">In the shop’s time zone ({SHOP_TZ}), for the Scheduled status. The product stays hidden until then, and goes on sale by itself.</span>
    </div>
    <div class="field"><label for="p-visible">Who can see it</label><select id="p-visible" form={FORM} name="visible_to"><option value="">Everyone</option><option value="companies" selected={!!p.companyOnly}>Only companies with it in their catalog</option></select><span class="hint">For wholesale-only items. Everyone else gets “page not found”. See <a href="/admin/catalogs">Catalogs</a>.</span></div>
    <div class="field"><label for="p-sort">Position</label><input id="p-sort" form={FORM} type="number" name="sort" value={p.sort ?? '0'} /><span class="hint">Lower numbers show first in the shop.</span></div>
  </div>
);

const OrganizationCard = ({ p, collections, selected }: { p: Partial<Form>; collections: { handle: string; title: string }[]; selected: string[] }) => (
  <div class="card">
    <div class="card-h"><h2>Product organization</h2></div>
    <div class="field"><label for="p-type">Product type</label><input id="p-type" form={FORM} type="text" name="ptype" value={p.ptype ?? ''} maxlength={60} placeholder="Chip" /></div>
    <div class="field"><label for="p-vendor">Vendor</label><input id="p-vendor" form={FORM} type="text" name="vendor" value={p.vendor ?? ''} maxlength={60} placeholder="Example Mint" /><span class="hint">The brand or maker. Shown above the title in the shop and used in search.</span></div>
    <fieldset class="field coll-pick" data-coll-pick>
      <legend>Collections</legend>
      <input type="hidden" form={FORM} name="collections_sent" value="1" />
      {collections.length ? (
        <>
          {collections.length > 6 ? <input type="search" class="coll-filter" placeholder="Search for collections" aria-label="Search for collections" data-no-dirty data-coll-filter /> : null}
          <div class="coll-list">
            {collections.map((x) => <label class="check"><input form={FORM} type="checkbox" name="collections" value={x.handle} checked={selected.includes(x.handle)} /> <span>{x.title}</span></label>)}
          </div>
        </>
      ) : <span class="hint">No collections yet. <a href="/admin/collections/new">Create one</a>.</span>}
      <span class="hint">Add the product to a collection so it's easy to find in your shop. Automated collections pick it up by their rules.</span>
    </fieldset>
    <div class="field"><label for="p-tags">Tags</label><input id="p-tags" form={FORM} type="text" name="tags" value={p.tags ?? ''} maxlength={1500} placeholder="silver, limited" /><span class="hint">Separate with commas. Used by search and automated collections.</span></div>
  </div>
);

const saveBar = (label: string) => (
  <form id={FORM} method="post" enctype="multipart/form-data" data-unsaved="Unsaved product">
    <div class="save-bar"><button class="btn btn-primary" type="submit">{label}</button></div>
  </form>
);

// ── Bundle (core/bundles.ts) ────────────────────────────────────────────
/**
 * What this product contains. Its own form, one row per item with a few empty ones: it works without JavaScript.
 * Shown open for a bundle, folded away for a product that could become one.
 */
const BundleCard = ({ p, all, available }: { p: Product; all: Product[]; available: number }) => {
  const choices = all
    .filter((x) => x.slug !== p.slug && !x.bundle && x.status === 'active' && x.kind === 'physical' && !x.pwyw && !x.preorderNote)
    .flatMap((x) => (x.variants.length ? x.variants.map((v) => ({ key: v.key, label: `${x.name} — ${v.title}` })) : [{ key: x.slug, label: x.name }]));
  const items = p.bundle?.items ?? [];
  const rows = [...items, ...Array.from({ length: Math.max(0, Math.min(3, MAX_BUNDLE_ITEMS - items.length)) }, () => null)];
  return (
    <section class="card" id="bundle" aria-labelledby="bundle-h">
      <div class="card-h"><h2 id="bundle-h">Bundle</h2>{p.bundle ? <span class="muted">{available} available</span> : null}</div>
      {p.bundle && !p.bundle.sellable ? <div class="flash flash-err" role="alert">This bundle can’t be sold right now: an item is not active, removed or no longer fit for a bundle. Change it below.</div> : null}
      <details open={!!p.bundle}>
        <summary>{p.bundle ? 'Items in one bundle' : 'Make this product a bundle'}</summary>
        <p class="hint">A bundle is sold at its own price and has no stock of its own: selling one takes these quantities out of each item’s stock.{p.bundle ? ' Leave the bundle’s weight empty to ship it at its items’ weights together.' : ' Saving a bundle sets this product’s own stock to 0.'} Orders keep the items they were placed with.</p>
        <form method="post" action={`/admin/products/${p.slug}/bundle`}>
          {rows.map((row, i) => (
            <div class="row">
              <div class="field"><label for={`bi-${i}`}>Item {i + 1}</label>
                <select id={`bi-${i}`} name={`item_${i}`}>
                  <option value="">None</option>
                  {row && !choices.some((x) => x.key === row.key) ? <option value={row.key} selected>{row.name} (can’t be sold in a bundle)</option> : null}
                  {choices.map((x) => <option value={x.key} selected={row?.key === x.key}>{x.label}</option>)}
                </select>
              </div>
              <div class="field"><label for={`bq-${i}`}>Quantity</label><input id={`bq-${i}`} type="number" name={`qty_${i}`} min="1" max={MAX_BUNDLE_ITEM_QTY} step="1" value={row ? String(row.quantity) : ''} placeholder="1" /></div>
            </div>
          ))}
          <p class="hint">Up to {MAX_BUNDLE_ITEMS} different items. Save to get more empty rows. Set every item to None to make this an ordinary product again.</p>
          <button class="btn" type="submit">Save bundle</button>
        </form>
      </details>
    </section>
  );
};

r.post('/:slug/bundle', async (c) => {
  const p = await getProduct(c.env.DB, c.req.param('slug'));
  if (!p) return c.notFound();
  const back = `/admin/products/${p.slug}#bundle`;
  const f = await c.req.parseBody();
  const items: { key: string; quantity: number }[] = [];
  for (let i = 0; i < MAX_BUNDLE_ITEMS; i++) {
    const key = str(f[`item_${i}`], 120);
    if (!key) continue;
    const q = str(f[`qty_${i}`], 6);
    items.push({ key, quantity: q === '' ? 1 : Number(q) });
  }
  const res = await saveBundle(c.env.DB, p.slug, items);
  if (!res.ok) { flash(c, 'err', res.error); return c.redirect(back, 303); }
  // The product's own count is set to 0 (core/bundles.ts): say and log what it was.
  const dropped = res.droppedStock ? `its own stock of ${res.droppedStock} set to 0` : '';
  await logActivity(c, items.length ? `bundle saved: ${p.slug} (${items.map((i) => `${i.quantity}× ${i.key}`).join(', ')})${dropped ? `; ${dropped}` : ''}` : `bundle removed: ${p.slug}`);
  flash(c, 'ok', items.length ? `Bundle saved.${dropped ? ` A bundle has no stock of its own, so ${dropped}.` : ''}` : p.bundle ? 'No longer a bundle. Set its stock on the Stock page.' : 'No changes.');
  return c.redirect(back, 303);
});

// ── List ────────────────────────────────────────────────────────────────
r.get('/', async (c) => {
  const db = c.env.DB;
  await seedCatalog(db);
  const [all, stock] = await Promise.all([loadProducts(db), readAllStock(db)]);
  // Like Shopify's product list: All, Active, Scheduled, Draft and Archived tabs above the table, with a count each.
  const tab = (['active', 'scheduled', 'draft', 'archived'] as const).find((x) => x === c.req.query('status')) ?? 'all';
  const stateOf = (p: Product) => (p.publishAt ? 'scheduled' : p.status);
  const products = tab === 'all' ? all : all.filter((p) => stateOf(p) === tab);
  const count = (st: string) => all.filter((p) => stateOf(p) === st).length;
  const STATUS_TABS: [string, string, number][] = [['all', 'All', all.length], ['active', 'Active', count('active')], ['scheduled', 'Scheduled', count('scheduled')], ['draft', 'Draft', count('draft')], ['archived', 'Archived', count('archived')]];
  return render(c, 'Products', 'products', (
    <div class="page">
      <PageHeader title="Products" sub="What the shop sells. Quantities are on the Inventory page.">
        <a class="btn" href="/admin/products/import">Import</a>
        <a class="btn" href="/admin/products/export.csv">Export</a>
        {canOpen(c.var.admin!, '/admin/import') ? <a class="btn" href="/admin/import">Import from another shop</a> : null}
        <a class="btn btn-primary" href="/admin/products/new"><Icon name="plus" />Add product</a>
      </PageHeader>
      <div class="card card-flush">
        <nav class="tabs" aria-label="Product status">
          {STATUS_TABS.map(([id, label, n]) => <a href={id === 'all' ? '/admin/products' : `/admin/products?status=${id}`} class={id === tab ? 'on' : ''} aria-current={id === tab ? 'page' : undefined}>{label} <span class="tab-n">{n}</span></a>)}
        </nav>
        {products.length ? (
          <table class="tbl">
            <thead><tr><th></th><th>Product</th><th>Status</th><th class="num">Price</th><th class="num">Available</th></tr></thead>
            <tbody>
              {products.map((p) => (
                <tr>
                  <td style="width:56px">{p.image ? <img class="thumb" src={productImageUrl(p.image)} alt="" /> : <div class="thumb"><Icon name="image" /></div>}</td>
                  <td class="nowrap"><a class="strong" href={`/admin/products/${p.slug}`}>{p.name}</a><div class="subtle mono fs-12">/shop/{p.slug}</div></td>
                  <td><ProductBadge status={stateOf(p)} />{p.publishAt ? <div class="subtle fs-12 nowrap">{fmtDate(p.publishAt)}</div> : null}{p.companyOnly ? <div class="subtle fs-12 nowrap">Companies only</div> : null}</td>
                  <td class="num">{p.priceUnit === 'btc' ? <BtcPriceRange p={p} /> : p.minPriceCents === p.maxPriceCents ? <Amount cents={p.minPriceCents} /> : <><Amount cents={p.minPriceCents} /> – <Amount cents={p.maxPriceCents} /></>}{p.variants.length ? <div class="subtle fs-12">{p.variants.length} variants</div> : null}{p.pwyw ? <div class="subtle fs-12">Pay what you want, from this</div> : null}{p.bundle ? <div class="subtle fs-12">Bundle</div> : null}</td>
                  <td class="num">{p.variants.length ? p.variants.reduce((n, v) => n + (stock[v.key] ?? 0), 0) : stock[p.slug] ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : tab !== 'all'
          ? <div class="empty"><b>No {tab} products</b><a href="/admin/products">Show all products</a></div>
          : <div class="empty"><b>No products yet</b><a class="btn btn-primary mt-12" href="/admin/products/new">Add your first product</a></div>}
      </div>
    </div>
  ));
});

// ── CSV export and import ───────────────────────────────────────────────
r.get('/export.csv', async (c) => {
  await seedCatalog(c.env.DB);
  const [products, stock, fields, values] = await Promise.all([loadProducts(c.env.DB), readAllStock(c.env.DB), loadFieldDefs(c.env.DB, 'product'), allFieldValues(c.env.DB, 'product')]);
  await logActivity(c, `products exported: ${products.length}`);
  return c.body(exportCsv(products, stock, { cost: can(c.var.admin!, 'cost'), fields, values, backorder: await readBackorderDates(c.env.DB), time: toTzInput }), 200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="products.csv"' });
});

r.get('/import-template.csv', async (c) => {
  // The shop's custom fields are extra, empty columns at the end of each row.
  const fields = await loadFieldDefs(c.env.DB, 'product');
  const rows = [
    'example-bar,Example bar,draft,"A short description.",Bar,"silver, bar","Metal: Silver .999",59.00,,10,31,,0,,,,,,,,,,',
    'example-chip,Example chip,draft,"Sold in two finishes.",Chip,chip,,25.00,CHIP-PROOF,5,,,1,,Finish,Proof,,,,,,,',
    'example-chip,,,,,,,28.00,CHIP-MATTE,8,,,,,Finish,Matte,,,,,,,',
  ];
  const head = [...CSV_COLUMNS, ...fields.map(fieldColumn)].join(',');
  // The rows above stop before the last columns, as a CSV reader allows.
  return c.body([head, ...rows].join('\r\n') + '\r\n', 200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="products-template.csv"' });
});

/** The uploaded photos a file refers to that really exist in R2. */
async function mediaIn(c: Context<AppEnv>, text: string): Promise<Set<string>> {
  const found = new Set<string>();
  if (!c.env.MEDIA) return found;
  const refs = [...new Set(text.match(/media:[A-Za-z0-9/._-]{1,120}/g) ?? [])].slice(0, 200);
  for (const ref of refs) {
    const key = ref.slice(6);
    if (MEDIA_KEY_RE.test(key) && (await c.env.MEDIA.head(key))) found.add(ref);
  }
  return found;
}

const ImportForm = ({ error }: { error?: string }) => (
  <form class="page-narrow" method="post" action="/admin/products/import" enctype="multipart/form-data" data-nosavebar>
    <PageHeader title="Import products" back="/admin/products" sub="Add or update products from a CSV file. You see a preview before anything is saved." />
    {error ? <div class="flash flash-err" role="alert">{error}</div> : null}
    <div class="card">
      <div class="field"><label for="csv-file">CSV file</label><input id="csv-file" type="file" name="file" accept=".csv,text/csv" required /><span class="hint">Up to {MAX_CSV_BYTES / 1000} KB, UTF-8. <a href="/admin/products/import-template.csv">Download a template</a> or <a href="/admin/products/export.csv">export your products</a> to edit them.</span></div>
      <details>
        <summary>How the file works</summary>
        <ul class="hint" style="margin:8px 0 0 18px">
          <li>One row per variant; a product without options is one row. Later rows of the same <code>handle</code> only carry a variant.</li>
          <li><code>handle</code> is the product's URL name. A new handle adds a product (as a draft unless <code>status</code> says otherwise); an existing one is updated.</li>
          <li>Only the columns in your file are applied. An empty cell clears a field, except <code>title</code>, <code>price</code> and <code>status</code>, which keep their value.</li>
          <li><code>quantity</code> is the items available now. Without the <code>option1_name</code> column, variants are left alone; with it, the file defines them and any variant missing from it is removed.</li>
          <li><code>images</code> takes <code>/images/…</code> paths or already-uploaded photos, separated by <code>|</code>. Photos are never downloaded from links: upload them on the product page.</li>
          <li><code>publish_at</code> is when a draft goes live by itself, like <code>2027-03-31T09:00</code>, in the shop’s time zone ({SHOP_TZ}). Empty = no date.</li>
          <li><code>kind</code> is <code>physical</code> or <code>digital</code> (empty = physical). Files and license keys of digital products are added on the product page.</li>
          <li>Your <a href="/admin/settings/custom-fields">custom fields</a> for products are columns named <code>field:key</code>. Yes/no fields take <code>yes</code> or <code>no</code>, dates <code>2027-03-31</code>, numbers a dot for decimals.</li>
          <li>Columns: <span class="mono">{CSV_COLUMNS.join(', ')}</span></li>
        </ul>
      </details>
    </div>
    <div class="save-bar"><button class="btn btn-primary" type="submit">Preview</button></div>
  </form>
);

r.get('/import', (c) => render(c, 'Import products', 'products', <ImportForm />));

const Preview = ({ plan, csv, existing }: { plan: Plan; csv: string; existing: ReadonlyMap<string, Product> }) => (
  <div class="page-narrow">
    <PageHeader title="Review the import" back="/admin/products/import" />
    {plan.errors.length ? (
      <div class="card">
        <div class="flash flash-err" role="alert"><b>Nothing was imported.</b> Fix {plan.errors.length === 1 ? 'this problem' : `these ${plan.errors.length} problems`} in the file and upload it again.</div>
        <table class="tbl"><thead><tr><th style="width:70px">Line</th><th>Problem</th></tr></thead>
          <tbody>{plan.errors.slice(0, 50).map((e) => <tr><td class="num">{e.line}</td><td>{e.message}</td></tr>)}</tbody></table>
        {plan.errors.length > 50 ? <p class="hint">…and {plan.errors.length - 50} more.</p> : null}
      </div>
    ) : (
      <form method="post" action="/admin/products/import/apply" data-nosavebar>
        <div class="card">
          <p style="margin:0 0 8px"><b>{plan.created}</b> product{plan.created === 1 ? '' : 's'} to add · <b>{plan.updated}</b> to update{plan.removedVariants ? <> · <b>{plan.removedVariants}</b> variant{plan.removedVariants === 1 ? '' : 's'} to remove</> : null}</p>
          {plan.warnings.map((w) => <p class="hint" style="margin:0 0 4px">{w}</p>)}
        </div>
        <div class="card card-flush mt-12">
          <table class="tbl">
            <thead><tr><th></th><th>Product</th><th>Variants</th><th class="num">Quantity</th></tr></thead>
            <tbody>
              {plan.products.slice(0, 200).map((p) => (
                <tr>
                  <td><span class={`badge ${p.isNew ? 'b-ok' : ''}`}>{p.isNew ? 'New' : 'Update'}</span></td>
                  <td class="nowrap"><span class="strong">{p.name ?? existing.get(p.slug)?.name ?? p.slug}</span><div class="subtle mono fs-12">{p.slug}</div></td>
                  <td>{p.variants ? `${p.variants.length}${p.removedVariants ? ` (−${p.removedVariants})` : ''}` : '—'}</td>
                  <td class="num">{p.variants ? p.variants.reduce((n, v) => n + (v.qty ?? 0), 0) : p.qty ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {plan.products.length > 200 ? <p class="hint" style="padding:0 16px">…and {plan.products.length - 200} more.</p> : null}
        </div>
        <textarea name="csv" hidden aria-hidden="true" tabindex={-1}>{csv}</textarea>
        <div class="save-bar"><button class="btn btn-primary" type="submit">Import {plan.products.length} product{plan.products.length === 1 ? '' : 's'}</button></div>
      </form>
    )}
  </div>
);

async function planFrom(c: Context<AppEnv>, csv: string) {
  const existing = new Map((await loadProducts(c.env.DB)).map((p) => [p.slug, p]));
  const media = await mediaIn(c, csv);
  const plan = planImport(csv, existing, (ref) => media.has(ref), await loadFieldDefs(c.env.DB, 'product'), fromTzInput);
  // Cost per item is for those with the Cost permission: for everyone else the column is ignored, never applied.
  if (!can(c.var.admin!, 'cost')) {
    if (plan.products.some((p) => p.costCents !== undefined || p.variants?.some((v) => v.costCents !== undefined))) plan.warnings.push('The cost columns were ignored: you do not have the Cost per item permission.');
    for (const p of plan.products) { delete p.costCents; for (const v of p.variants ?? []) delete v.costCents; }
  }
  return { existing, plan };
}

r.post('/import', async (c) => {
  const f = await c.req.parseBody();
  const file = f.file;
  if (!(file instanceof File) || !file.size) return render(c, 'Import products', 'products', <ImportForm error="Choose a CSV file." />);
  if (file.size > MAX_CSV_BYTES) return render(c, 'Import products', 'products', <ImportForm error={`That file is larger than ${MAX_CSV_BYTES / 1000} KB. Split it.`} />);
  let csv: string;
  try { csv = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer()).replace(/^﻿/, ''); }
  catch { return render(c, 'Import products', 'products', <ImportForm error="The file is not UTF-8 text. In your spreadsheet, save as “CSV UTF-8”." />); }
  const { plan, existing } = await planFrom(c, csv);
  return render(c, 'Review the import', 'products', <Preview plan={plan} csv={csv} existing={existing} />);
});

r.post('/import/apply', async (c) => {
  const csv = String((await c.req.parseBody()).csv ?? '');
  if (!csv) { flash(c, 'err', 'Nothing to import.'); return c.redirect('/admin/products/import', 303); }
  // Plan again from the same text: the shop may have changed since the preview.
  const { plan, existing } = await planFrom(c, csv);
  if (plan.errors.length || !plan.products.length) { flash(c, 'err', 'The file no longer passes the checks. Upload it again.'); return c.redirect('/admin/products/import', 303); }
  const res = await applyPlan(c.env.DB, plan, existing, await readAllStock(c.env.DB));
  await logActivity(c, `products imported: ${res.created} created, ${res.updated} updated, ${res.failed.length} failed`);
  const bits = [`${res.created} added`, `${res.updated} updated`];
  if (res.failed.length) bits.push(`${res.failed.length} failed (${res.failed.slice(0, 5).map((x) => `${x.slug}: ${x.message}`).join('; ')})`);
  if (res.stockConflicts.length) bits.push(`quantity not changed for ${res.stockConflicts.slice(0, 5).join(', ')} because a checkout changed it meanwhile`);
  flash(c, res.failed.length || res.stockConflicts.length ? 'err' : 'ok', `Import done: ${bits.join(', ')}.`);
  return c.redirect('/admin/products', 303);
});

// ── Create ──────────────────────────────────────────────────────────────
const NewPage = ({ p, collections, selected, media, error, showCost, gift, fieldDefs }: { fieldDefs: FieldDef[]; gift?: boolean; showCost?: boolean; p: Partial<Form>; collections: { handle: string; title: string }[]; selected: string[]; media: boolean; error?: string }) => (
  <div class="page">
    <PageHeader title="Add product" back="/admin/products" sub="Saved as a draft unless you make it active." />
    {error ? <div class="flash flash-err" role="alert">{error}</div> : null}
    <div class="cols">
      <div>
        <TitleCard p={p} isNew />
        <MediaCard name={p.name || 'Product'} images={[]} media={media} />
        <PricingCard p={p} showCost={showCost} />
        <InventoryCard p={p} gift={gift} />
        <CustomFieldsCard defs={fieldDefs} values={p.custom} formId={FORM} />
        <SearchCard p={p} slug={p.slug ?? ''} />
      </div>
      <div>
        <StatusCard p={p} />
        <OrganizationCard p={p} collections={collections} selected={selected} />
      </div>
    </div>
    {saveBar('Save')}
  </div>
);

const collectionChoices = async (c: Context<AppEnv>) => (await loadCollections(c.env.DB)).filter((x) => x.kind === 'manual').map((x) => ({ handle: x.handle, title: x.title }));

r.get('/new', async (c) => render(c, 'Add product', 'products', (
  <NewPage fieldDefs={await loadFieldDefs(c.env.DB, 'product')} gift={giftCardsOn(c.var.settings)} showCost={can(c.var.admin!, 'cost')} p={{ status: 'draft', sort: '0' }} collections={await collectionChoices(c)} selected={[]} media={mediaConfigured(c.env)} />
)));

r.post('/new', async (c) => {
  if (tooLarge(c)) { flash(c, 'err', `Upload up to ${MAX_UPLOAD_BYTES / 1024 / 1024} MB at a time; send large photos in a few batches.`); return c.redirect('/admin/products/new', 303); }
  const f = await readForm(c);
  if (!f.slug) f.slug = slugify(f.name);
  const res = validate(f, true);
  const fieldDefs = await loadFieldDefs(c.env.DB, 'product');
  const custom = parseFieldForm(fieldDefs, f.custom);
  if (!res.ok || !custom.ok) {
    const error = !res.ok ? res.error : !custom.ok ? custom.error : '';
    return render(c, 'Add product', 'products', (
      <NewPage fieldDefs={fieldDefs} gift={giftCardsOn(c.var.settings)} showCost={can(c.var.admin!, 'cost')} p={f} collections={await collectionChoices(c)} selected={f.collections ?? []} media={mediaConfigured(c.env)} error={`${error}${f.photos.length ? ' Choose the photos again.' : ''}`} />
    ));
  }
  // Without the Cost permission a new product starts with no cost.
  const v = can(c.var.admin!, 'cost') ? res.v : { ...res.v, costCents: null };
  const t = Date.now();
  try {
    await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT INTO products (slug, name, price_cents, description, status, sort_key, mintage, weight_g, specs, images, created_at, updated_at, tags, product_type, seo_title, seo_description, preorder_note, vendor, compare_at_cents, cost_cents, barcode, price_unit, kind, download_days, download_limit, license_keys, pwyw, pwyw_suggested, pwyw_max, gift_card, publish_at, deposit_pct, min_qty, qty_step, max_qty, company_only)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?12, ?8, '[]', ?9, ?9, ?10, ?11, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28, ?29, ?30, ?31, ?32, ?33, ?34)`,
      ).bind(v.slug, v.name, v.priceCents, v.description, v.status, v.sortKey, v.mintage, JSON.stringify(v.specs), t, JSON.stringify(v.tags), v.productType, v.weightG, v.seoTitle, v.seoDescription, v.preorderNote, v.vendor, v.compareAtCents, v.costCents, v.barcode, v.priceUnit, v.kind, v.downloadDays, v.downloadLimit, v.licenseKeys ? 1 : 0,
        v.pwyw ? 1 : 0, v.pwyw?.suggested ?? null, pwywMaxColumn(v.pwyw), v.giftCard ? 1 : 0, v.publishAt, v.depositPct, v.quantity.minQty, v.quantity.qtyStep, v.quantity.maxQty, v.companyOnly ? 1 : 0),
      c.env.DB.prepare('INSERT OR IGNORE INTO stock (slug, qty) VALUES (?1, 0)').bind(v.slug),
      ...fieldStatements(c.env.DB, 'product', v.slug, custom.values),
    ]);
  } catch {
    flash(c, 'err', `A product at /shop/${v.slug} already exists.`);
    return c.redirect('/admin/products/new', 303);
  }
  if (f.collectionsSent) await syncCollections(c.env.DB, v.slug, f.collections ?? []);
  const up = await addPhotos(c, v.slug, [], f.photos);
  if (up.refs.length) await saveImages(c, v.slug, up.refs);
  await logActivity(c, `product created: ${v.slug}`);
  if (up.errors.length) flash(c, 'err', `Product saved, but: ${up.errors.join(' ')}`);
  else flash(c, 'ok', v.publishAt ? `Product saved. It goes live on ${fmtDate(v.publishAt)}. Set its stock before then.` : 'Product saved. Set its stock next.');
  return c.redirect(`/admin/products/${v.slug}`, 303);
});

// ── Edit ────────────────────────────────────────────────────────────────
r.get('/:slug', async (c) => {
  const slug = c.req.param('slug');
  // The four reads do not depend on each other: one round trip's time instead of four.
  const [p, allStock, collections, selectedRows, planRows, files, pool, freeKeys, fieldDefs, fieldValues, within] = await Promise.all([
    getProduct(c.env.DB, slug),
    readAllStock(c.env.DB),
    collectionChoices(c),
    c.env.DB.prepare('SELECT handle FROM collection_products WHERE product_slug = ?1').bind(slug).all<{ handle: string }>(),
    c.env.DB.prepare(
      `SELECT p.*, (SELECT COUNT(*) FROM subscriptions s WHERE s.plan_id = p.id AND s.status IN ('active','paused','pending')) AS subs
         FROM subscription_plans p WHERE p.product_slug = ?1 AND p.active = 1 ORDER BY p.interval DESC, p.interval_count, p.id`,
    ).bind(slug).all<SubPlan & { subs: number }>(),
    listFiles(c.env.DB, slug),
    poolCounts(c.env.DB, slug),
    unassignedKeys(c.env.DB, slug, 20),
    loadFieldDefs(c.env.DB, 'product'),
    fieldValuesOf(c.env.DB, 'product', slug),
    bundlesUsing(c.env.DB, slug),
  ]);
  if (!p) return c.notFound();
  const locations = await loadLocations(c.env.DB);
  const taxClass = await productTaxClass(c.env.DB, slug);
  // Only a shop with a worldwide carrier, or with something already saved, sees the customs card.
  const customs = p.kind === 'digital' ? null : (await productCustoms(c.env.DB, [slug])).get(slug) ?? null;
  const customsCard = customs && (customs.hsCode || customs.origin || await c.env.DB.prepare('SELECT 1 FROM duty_rules LIMIT 1').first() || readyCarriers(c.env, parseCarrierSettings(c.var.settings.carrier_settings)).some((x) => !x.country));
  // A card to bundle items only where one is possible: physical, fixed price, no variants or plans, not itself an item.
  const bundleCard = !!p.bundle || (!p.options.length && p.kind === 'physical' && !p.pwyw && !planRows.results.length && !within.length);
  // Every product is read only when there is a picker to fill.
  const all = bundleCard ? await loadProducts(c.env.DB) : [];
  const stock = p.variants.length ? p.variants.reduce((n, v) => n + (allStock[v.key] ?? 0), 0) : allStock[p.slug];
  const media = mediaConfigured(c.env);
  const selected = selectedRows.results.map((x) => x.handle);
  const form: Partial<Form> = {
    name: p.name, unit: p.priceUnit, price: p.priceUnit === 'btc' ? satsToInput(p.priceSats) : centsToInput(p.priceCents), status: p.publishAt ? 'scheduled' : p.status, publishAt: toTzInput(p.publishAt), sort: String(p.sortKey),
    mintage: p.mintage === null ? '' : String(p.mintage), weight: p.weightG === null || p.weightG === undefined ? '' : String(p.weightG), description: p.description, specs: specsToText(p),
    kind: p.giftCard ? 'gift' : p.kind, downloadDays: String(p.downloadDays), downloadLimit: String(p.downloadLimit), licenseKeys: p.licenseKeys,
    tags: p.tags.join(', '), ptype: p.productType, vendor: p.vendor, compareAt: p.priceUnit === 'btc' ? satsToInput(p.compareAtSats) : p.compareAtCents === null ? '' : centsToInput(p.compareAtCents), cost: p.costCents === null ? '' : centsToInput(p.costCents), barcode: p.barcode, seoTitle: p.seoTitle, seoDescription: p.seoDescription, preorder: p.preorderNote, slug: p.slug,
    pwyw: !!p.pwyw, deposit: p.depositPct ? String(p.depositPct) : '', minQty: p.minQty > 1 ? String(p.minQty) : '', qtyStep: p.qtyStep > 1 ? String(p.qtyStep) : '', maxQty: p.maxQty === null ? '' : String(p.maxQty), companyOnly: p.companyOnly,
    pwywSuggested: p.pwyw?.suggested != null ? (p.priceUnit === 'btc' ? satsToInput(p.pwyw.suggested) : centsToInput(p.pwyw.suggested)) : '',
    pwywMax: p.pwyw && p.pwyw.max < PWYW_HARD_MAX[p.pwyw.unit] ? (p.priceUnit === 'btc' ? satsToInput(p.pwyw.max) : centsToInput(p.pwyw.max)) : '',
  };
  return render(c, p.name, 'products', (
    <div class="page">
      <PageHeader title={p.name} back="/admin/products" sub={`/shop/${p.slug}`}>
        {p.status === 'active' ? <a class="btn" href={productLink(p.slug)} target="_blank" rel="noopener"><Icon name="ext" />View in shop</a> : null}
        <TranslateButton c={c} entity="product" id={p.slug} />
      </PageHeader>
      <div class="cols">
        <div>
          <TitleCard p={form} isNew={false} />
          <MediaCard slug={p.slug} name={p.name} images={p.images} media={media} />
          <PricingCard p={form} hasVariants={p.variants.length > 0} showCost={can(c.var.admin!, 'cost')} />
          <InventoryCard p={form} hasVariants={p.variants.length > 0} gift={giftCardsOn(c.var.settings)} />
          {p.kind === 'digital' && !p.giftCard ? <DigitalCard p={p} form={form} files={files} pool={pool} freeKeys={freeKeys} media={media} stock={stock ?? 0} /> : null}
          <OptionsCard p={p} />
          {p.variants.length ? <VariantsCard p={p} stock={allStock} q={(c.req.query('vq') ?? '').slice(0, 100)} page={Number(c.req.query('vpage')) || 1} stockHere={!locations.length} showCost={can(c.var.admin!, 'cost')} /> : null}
          {bundleCard ? <BundleCard p={p} all={all} available={stock ?? 0} /> : null}
          {p.giftCard ? null : <AddonsCard p={p} />}
          <PurchaseOptionsCard p={p} plans={planRows.results} />
          {p.giftCard ? null : <TaxClassCard slug={p.slug} {...taxClass} />}
          {customs && customsCard ? <CustomsCard slug={p.slug} v={customs} bundle={!!p.bundle} /> : null}
          <CustomFieldsCard defs={fieldDefs} stored={fieldValues} formId={FORM} />
          <SearchCard p={form} slug={p.slug} />
        </div>
        <div>
          <StatusCard p={form} />
          <OrganizationCard p={form} collections={collections} selected={selected} />
          <AppLinks c={c} place="product" id={p.slug} />
          <div class="card">
            <div class="card-h"><h2>Stock</h2></div>
            {p.bundle
              ? <p class="m-0">{stock ?? 0} available, from the stock of its <a href="#bundle">items</a>.</p>
              : <p class="m-0">{stock ?? 0} available. <a href="/admin/stock">Change on the Stock page →</a></p>}
            {within.length ? <p class="muted">Part of {bundleNames(within)}.</p> : null}
          </div>
          <div class="card">
            <div class="card-h"><h2>Delete</h2></div>
            <p class="muted mt-0">Only products that were never ordered can be deleted. Archive the others: they leave the shop, and old orders keep their name.</p>
            <form method="post" action={`/admin/products/${p.slug}/delete`} data-confirm={`Delete ${p.name}? This can't be undone.`}>
              <button class="btn btn-danger" type="submit">Delete product</button>
            </form>
          </div>
        </div>
      </div>
      {saveBar('Save')}
    </div>
  ));
});

r.post('/:slug', async (c) => {
  const p = await getProduct(c.env.DB, c.req.param('slug'));
  if (!p) return c.notFound();
  if (tooLarge(c)) { flash(c, 'err', `Upload up to ${MAX_UPLOAD_BYTES / 1024 / 1024} MB at a time; send large photos in a few batches.`); return c.redirect(`/admin/products/${p.slug}`, 303); }
  const f = await readForm(c);
  f.slug = p.slug;
  // Switching between store-currency and BTC pricing converts at today's rate:
  // the variant prices always, and the price and compare-at when they weren't retyped.
  let factor: number | null = null;
  const unit: PriceUnit = f.unit === 'btc' ? 'btc' : 'fiat';
  if (unit !== p.priceUnit) {
    const rate = await getBtcRate().catch(() => null);
    if (!rate || isRateExpired(rate)) { flash(c, 'err', 'There is no BTC rate right now, so the price currency can’t be switched. Try again in a minute.'); return c.redirect(`/admin/products/${p.slug}`, 303); }
    const k = unit === 'btc' ? 1e6 / rate.perBtc : rate.perBtc / 1e6;
    factor = k;
    const oldIn = (cents: number | null, sats: number | null) => (p.priceUnit === 'btc' ? satsToInput(sats) : cents === null ? '' : centsToInput(cents));
    const conv = (n: number | null) => (n === null ? '' : unit === 'btc' ? satsToInput(Math.round(n * k)) : centsToInput(Math.round(n * k)));
    const stored = (cents: number | null, sats: number | null) => (p.priceUnit === 'btc' ? sats : cents);
    if (f.price.trim() === oldIn(p.priceCents, p.priceSats)) f.price = conv(stored(p.priceCents, p.priceSats));
    if ((f.compareAt ?? '').trim() === oldIn(p.compareAtCents, p.compareAtSats)) f.compareAt = conv(stored(p.compareAtCents, p.compareAtSats));
    // Pay what you want: the suggestion and the maximum convert the same way (stored in the product's unit).
    const was = p.pwyw;
    if (was && was.suggested !== null && (f.pwywSuggested ?? '').trim() === oldIn(was.suggested, was.suggested)) f.pwywSuggested = conv(was.suggested);
    if (was && was.max < PWYW_HARD_MAX[was.unit] && (f.pwywMax ?? '').trim() === oldIn(was.max, was.max)) f.pwywMax = conv(was.max);
  }
  // The product went live while this form was open: an untouched date means it stays on sale, not that a new one is missing.
  const untouched = f.status === 'scheduled' && !!f.publishWas && f.publishAt === f.publishWas;
  if (untouched && p.status === 'active' && (fromTzInput(f.publishAt) ?? Infinity) <= Date.now()) f.status = 'active';
  // Without the download terms on the page, the stored license-key setting stays (below), and limits the quantities too.
  if (!f.termsSent) f.licenseKeys = p.licenseKeys;
  const res = validate(f, false);
  if (!res.ok) { flash(c, 'err', res.error); return c.redirect(`/admin/products/${p.slug}`, 303); }
  const custom = parseFieldForm(await loadFieldDefs(c.env.DB, 'product'), f.custom);
  if (!custom.ok) { flash(c, 'err', custom.error); return c.redirect(`/admin/products/${p.slug}`, 303); }
  if (res.v.pwyw) {
    // Pay what you want and fixed prices per variant, or a subscription, can't go together (core/pwyw.ts).
    if (p.options.length) { flash(c, 'err', 'Pay what you want is for products without options. Remove the options first.'); return c.redirect(`/admin/products/${p.slug}`, 303); }
    const plans = await c.env.DB.prepare("SELECT (SELECT COUNT(*) FROM subscription_plans WHERE product_slug = ?1 AND active = 1) AS plans, (SELECT COUNT(*) FROM subscriptions s JOIN subscription_plans sp ON sp.id = s.plan_id WHERE sp.product_slug = ?1 AND s.status IN ('active','paused','pending')) AS subs")
      .bind(p.slug).first<{ plans: number; subs: number }>();
    if ((plans?.plans ?? 0) > 0 || (plans?.subs ?? 0) > 0) {
      flash(c, 'err', 'Pay what you want can’t be combined with subscriptions: a renewal has nobody to choose its price. Remove the subscription plans first (current subscribers must cancel or finish before you switch).');
      return c.redirect(`/admin/products/${p.slug}`, 303);
    }
  }
  if (res.v.giftCard && !p.giftCard) {
    // A renewal at a subscription discount would issue a full card for less than its value.
    const used = await c.env.DB.prepare("SELECT (SELECT COUNT(*) FROM subscription_plans WHERE product_slug = ?1 AND active = 1) + (SELECT COUNT(*) FROM subscriptions s JOIN subscription_plans sp ON sp.id = s.plan_id WHERE sp.product_slug = ?1 AND s.status IN ('active','paused','pending')) AS n")
      .bind(p.slug).first<{ n: number }>();
    if ((used?.n ?? 0) > 0) { flash(c, 'err', 'A gift card can’t be sold as a subscription. Remove the subscription plans first (current subscribers must cancel or finish before you switch).'); return c.redirect(`/admin/products/${p.slug}`, 303); }
  }
  if (res.v.giftCard && !p.giftCard && p.addonsRaw && p.addonsRaw !== '[]') { flash(c, 'err', 'A gift card can’t have add-ons. Remove them first.'); return c.redirect(`/admin/products/${p.slug}`, 303); }
  // Combinations a bundle can't take, in both directions (core/bundles.ts).
  if (p.bundle && (res.v.kind === 'digital' || res.v.pwyw)) {
    flash(c, 'err', 'A bundle can’t be digital, a gift card or pay what you want. Empty the bundle first.');
    return c.redirect(`/admin/products/${p.slug}`, 303);
  }
  const within = await bundlesUsing(c.env.DB, p.slug);
  if (within.length && (res.v.kind === 'digital' || res.v.pwyw || res.v.preorderNote)) {
    flash(c, 'err', `This product is part of ${bundleNames(within)}, so it can’t be digital, a gift card, pay what you want or a pre-order. Take it out of the bundle first.`);
    return c.redirect(`/admin/products/${p.slug}`, 303);
  }
  // The field has no seconds; a date set through the API keeps its own when it isn't changed.
  if (untouched && p.publishAt && res.v.publishAt && toTzInput(p.publishAt) === f.publishAt) res.v.publishAt = p.publishAt;
  // Without the Cost permission the saved cost stays as it is. So does one nobody touched: goods received meanwhile may have averaged it.
  const v = can(c.var.admin!, 'cost') && (f.costWas === undefined || f.costWas !== f.cost) ? res.v : { ...res.v, costCents: p.costCents };
  if (factor !== null) {
    await c.env.DB.prepare('UPDATE product_variants SET price_cents = CAST(ROUND(price_cents * ?1) AS INTEGER), compare_at_cents = CAST(ROUND(compare_at_cents * ?1) AS INTEGER) WHERE product_slug = ?2').bind(factor, p.slug).run();
    const addons = parseAddons(p.addonsRaw), at = (n: number) => Math.round(n * factor);
    if (addons.length) await c.env.DB.prepare('UPDATE products SET addons = ?2 WHERE slug = ?1').bind(p.slug, JSON.stringify(addons.map((a) => ({ ...a, price: at(a.price), choices: a.choices.map((x) => ({ ...x, price: at(x.price) })) })))).run();
  }
  // The download terms are only on the page of a digital product: without them the stored terms stay.
  const terms = f.termsSent ? v : { ...v, downloadDays: p.downloadDays, downloadLimit: p.downloadLimit, licenseKeys: v.kind === 'digital' && p.licenseKeys };
  await c.env.DB.prepare('UPDATE products SET kind = ?1, download_days = ?2, download_limit = ?3, license_keys = ?4, pwyw = ?6, pwyw_suggested = ?7, pwyw_max = ?8, gift_card = ?9, deposit_pct = ?10, min_qty = ?11, qty_step = ?12, max_qty = ?13, company_only = ?14 WHERE slug = ?5')
    .bind(v.kind, terms.downloadDays, terms.downloadLimit, terms.licenseKeys && !v.giftCard ? 1 : 0, p.slug, v.pwyw ? 1 : 0, v.pwyw?.suggested ?? null, pwywMaxColumn(v.pwyw), v.giftCard ? 1 : 0, v.depositPct, v.quantity.minQty, v.quantity.qtyStep, v.quantity.maxQty, v.companyOnly ? 1 : 0).run();
  await c.env.DB.prepare(
    `UPDATE products SET price_unit = ?20, vendor = ?16, compare_at_cents = ?17, cost_cents = ?18, barcode = ?19, name = ?1, price_cents = ?2, description = ?3, status = ?4, publish_at = ?21, sort_key = ?5, mintage = ?6, weight_g = ?12, specs = ?7, updated_at = ?8, tags = ?10, product_type = ?11, seo_title = ?13, seo_description = ?14, preorder_note = ?15 WHERE slug = ?9`,
  ).bind(v.name, v.priceCents, v.description, v.status, v.sortKey, v.mintage, JSON.stringify(v.specs), Date.now(), p.slug, JSON.stringify(v.tags), v.productType, v.weightG, v.seoTitle, v.seoDescription, v.preorderNote, v.vendor, v.compareAtCents, v.costCents, v.barcode, v.priceUnit, v.publishAt).run();
  const customStmts = fieldStatements(c.env.DB, 'product', p.slug, custom.values);
  if (customStmts.length) await c.env.DB.batch(customStmts);
  if (f.collectionsSent) await syncCollections(c.env.DB, p.slug, f.collections ?? []);
  const up = await addPhotos(c, p.slug, p.images, f.photos);
  if (up.refs.length) await saveImages(c, p.slug, [...p.images, ...up.refs]);
  const before = p.priceUnit === 'btc' ? `${p.priceSats} sats` : String(p.priceCents), after = v.priceUnit === 'btc' ? `${v.priceCents} sats` : String(v.priceCents);
  const changed = [before !== after && `price ${before} → ${after}`, p.status !== v.status && `status ${p.status} → ${v.status}`, (p.publishAt ?? null) !== v.publishAt && (v.publishAt ? `goes live ${fmtDate(v.publishAt)}` : p.publishAt ? 'schedule removed' : ''), !!p.pwyw !== !!v.pwyw && `pay what you want ${v.pwyw ? 'on' : 'off'}`, quantityText(p) !== quantityText(v.quantity) && `quantity ${quantityText(p)} → ${quantityText(v.quantity)}`, p.companyOnly !== v.companyOnly && (v.companyOnly ? 'for companies only' : 'for everyone')].filter(Boolean);
  await logActivity(c, `product edited: ${p.slug}${changed.length ? ` (${changed.join(', ')})` : ''}`);
  if (up.errors.length) flash(c, 'err', `Saved, but: ${up.errors.join(' ')}`);
  else flash(c, 'ok', up.refs.length ? `Saved. ${up.refs.length} photo${up.refs.length === 1 ? '' : 's'} added.` : 'Saved.');
  return c.redirect(`/admin/products/${p.slug}`, 303);
});

// ── Options and variants ────────────────────────────────────────────────
/**
 * Purchase options: one-time (always offered) plus "Subscribe and save"
 * plans. Archiving a plan hides it from the shop; existing subscriptions keep
 * the terms they were sold with (lib/subscriptions.ts).
 */
const PurchaseOptionsCard = ({ p, plans }: { p: Product; plans: (SubPlan & { subs: number })[] }) => (
  <section class="card" aria-labelledby="po-h" style="margin-top:16px">
    <div class="card-h"><h2 id="po-h">Purchase options</h2><a class="muted" href="/admin/subscriptions">Subscriptions →</a></div>
    <p class="muted mt-0">One-time purchase is always offered. Add plans to let signed-in shoppers subscribe; each delivery is a new order with its own Bitcoin invoice.</p>
    {plans.length ? (
      <ul class="plan-list">
        {plans.map((x) => (
          <li>
            <span><b>{planLabel(x)}</b>{x.subs ? <span class="subtle"> · {x.subs} subscriber{x.subs === 1 ? '' : 's'}</span> : null}</span>
            <form class="inline" method="post" action={`/admin/products/${p.slug}/plans/${x.id}/archive`} data-confirm={x.subs ? 'Remove this plan from the shop? Current subscribers keep it until they cancel.' : undefined}>
              <button class="btn btn-plain" type="submit">Remove</button>
            </form>
          </li>
        ))}
      </ul>
    ) : null}
    {plans.length < MAX_PLANS_PER_PRODUCT ? (
      <form method="post" action={`/admin/products/${p.slug}/plans`} class="plan-add">
        <div class="field"><label for="po-count">Deliver every</label><input id="po-count" type="number" name="interval_count" min="1" max={MAX_INTERVAL_COUNT} value="1" required /></div>
        <div class="field"><label for="po-interval">Period</label>
          <select id="po-interval" name="interval"><option value="week">Weeks</option><option value="month" selected>Months</option></select>
        </div>
        <div class="field"><label for="po-pct">Discount %</label><input id="po-pct" type="number" name="discount_pct" min="0" max={MAX_DISCOUNT_PCT} placeholder="0" /></div>
        <button class="btn" type="submit">Add plan</button>
      </form>
    ) : <p class="hint">Up to {MAX_PLANS_PER_PRODUCT} plans per product.</p>}
  </section>
);

const CustomsCard = ({ slug, v, bundle }: { slug: string; v: ProductCustoms; bundle: boolean }) => (
  <form class="card" method="post" action={`/admin/products/${slug}/customs`} style="margin-top:16px">
    <h2 class="mb-8">Customs</h2>
    <p class="muted mt-0">For the customs papers of parcels sent abroad, and for <a href="/admin/settings/taxes#tax-duties">import duties</a> with a rate per HS code. Not shown in the shop.{bundle ? ' A bundle goes on them as one item, with the code given here.' : ''}</p>
    <div class="row">
      <div class="field"><label for="p-hs">HS code</label><input id="p-hs" type="text" name="hs_code" maxlength={20} value={v.hsCode} placeholder="6109.10" autocomplete="off" /><span class="hint">6 to 12 digits. You are responsible for the right code.</span></div>
      <div class="field"><label for="p-origin">Country of origin</label><select id="p-origin" name="origin_country"><option value="">Not set</option>{COUNTRIES.map((x) => <option value={x.code} selected={x.code === v.origin}>{x.name}</option>)}</select><span class="hint">Where it was made, not where you send it from.</span></div>
    </div>
    <button class="btn" type="submit">Save customs details</button>
  </form>
);

r.post('/:slug/customs', async (c) => {
  const slug = c.req.param('slug');
  const f = await c.req.parseBody();
  const error = await setProductCustoms(c.env.DB, slug, str(f.hs_code, 20), str(f.origin_country, 2));
  if (!error) await logActivity(c, `customs details changed: ${slug}`);
  flash(c, error ? 'err' : 'ok', error ?? 'Customs details saved.');
  return c.redirect(`/admin/products/${encodeURIComponent(slug)}`, 303);
});

r.post('/:slug/tax-class', async (c) => {
  const slug = c.req.param('slug');
  const f = await c.req.parseBody();
  if (await setProductTaxClass(c.env.DB, slug, str(f.tax_class, 40))) {
    await logActivity(c, `tax class changed: ${slug}`);
    flash(c, 'ok', 'Tax class saved. It applies to new orders.');
  } else flash(c, 'err', 'That tax class does not exist any more. Reload the page and pick another.');
  return c.redirect(`/admin/products/${encodeURIComponent(slug)}`, 303);
});

r.post('/:slug/plans', async (c) => {
  const p = await getProduct(c.env.DB, c.req.param('slug'));
  if (!p) return c.notFound();
  if (p.giftCard) { flash(c, 'err', 'A gift card can’t be sold as a subscription.'); return c.redirect(`/admin/products/${p.slug}#po-h`, 303); }
  if (p.bundle) { flash(c, 'err', 'A bundle can’t be sold as a subscription.'); return c.redirect(`/admin/products/${p.slug}#po-h`, 303); }
  if (p.pwyw) { flash(c, 'err', 'A pay-what-you-want product can’t be sold as a subscription: a renewal has nobody to choose its price. Turn off Pay what you want first.'); return c.redirect(`/admin/products/${p.slug}#po-h`, 303); }
  const v = parsePlanForm(await c.req.parseBody());
  if ('error' in v) { flash(c, 'err', v.error, { field: v.field }); return c.redirect(`/admin/products/${p.slug}#po-h`, 303); }
  const n = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM subscription_plans WHERE product_slug = ? AND active = 1').bind(p.slug).first<{ n: number }>();
  if ((n?.n ?? 0) >= MAX_PLANS_PER_PRODUCT) { flash(c, 'err', `A product can have up to ${MAX_PLANS_PER_PRODUCT} plans.`); return c.redirect(`/admin/products/${p.slug}#po-h`, 303); }
  const dup = await c.env.DB.prepare('SELECT 1 FROM subscription_plans WHERE product_slug = ? AND active = 1 AND interval = ? AND interval_count = ?').bind(p.slug, v.interval, v.count).first();
  if (dup) { flash(c, 'err', 'This product already has a plan with that schedule. Remove it first to change its discount.'); return c.redirect(`/admin/products/${p.slug}#po-h`, 303); }
  await c.env.DB.prepare('INSERT INTO subscription_plans (product_slug, interval, interval_count, discount_pct, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(p.slug, v.interval, v.count, v.pct, Date.now()).run();
  await logActivity(c, `subscription plan added: ${p.slug}`);
  flash(c, 'ok', 'Plan added.');
  return c.redirect(`/admin/products/${p.slug}#po-h`, 303);
});

r.post('/:slug/plans/:id/archive', async (c) => {
  const res = await c.env.DB.prepare('UPDATE subscription_plans SET active = 0 WHERE id = ? AND product_slug = ?').bind(Number(c.req.param('id')), c.req.param('slug')).run();
  if (!res.meta.changes) return c.notFound();
  await logActivity(c, `subscription plan removed: ${c.req.param('slug')}`);
  flash(c, 'ok', 'Plan removed.');
  return c.redirect(`/admin/products/${c.req.param('slug')}#po-h`, 303);
});

const OptionsCard = ({ p }: { p: Product }) => {
  const rows = [...p.options, ...Array.from({ length: MAX_OPTIONS - p.options.length }, () => ({ name: '', values: [] as string[] }))];
  return (
    <form class="card" method="post" action={`/admin/products/${p.slug}/options`} style="margin-top:16px">
      <div class="card-h"><h2>Options</h2><span class="muted">Up to {MAX_OPTIONS}, like Finish or Size</span></div>
      {rows.map((o, i) => (
        <div class="row" style="grid-template-columns:1fr 2fr">
          <div class="field"><label for={`o-name-${i}`}>Option {i + 1}</label><input id={`o-name-${i}`} type="text" name={`name_${i}`} value={o.name} maxlength={40} placeholder={i === 0 ? 'Finish' : ''} /></div>
          <div class="field"><label for={`o-values-${i}`}>Values</label><input id={`o-values-${i}`} type="text" name={`values_${i}`} value={o.values.join(', ')} maxlength={4200} placeholder={i === 0 ? 'Proof, Matte' : ''} /></div>
        </div>
      ))}
      <p class="hint" style="margin:-4px 0 12px">Separate values with commas. Each combination becomes a variant with its own price, stock, SKU and photo (up to {MAX_VARIANTS}). Renaming a value creates a new variant, so set its stock again. Leave every option empty to sell the product without variants.</p>
      <button class="btn" type="submit">Save options</button>
    </form>
  );
};

const pageHref = (slug: string, q: string, page: number) => `/admin/products/${slug}?${new URLSearchParams({ ...(q ? { vq: q } : {}), ...(page > 1 ? { vpage: String(page) } : {}) })}#variants`;

/**
 * The variants table, a page at a time, with a filter. Saving writes only the rows on the page. "Change many" applies
 * one change to every variant the filter matches. `stockHere` is off when stock is kept by location: the Inventory page has it.
 */
const VariantsCard = ({ p, stock, q, page, stockHere, showCost }: { p: Product; stock: Record<string, number>; q: string; page: number; stockHere: boolean; showCost: boolean }) => {
  const matching = filterVariants(p.variants, q);
  const pages = Math.max(1, Math.ceil(matching.length / VARIANTS_PER_PAGE));
  const at = Math.min(Math.max(1, page), pages);
  const rows = matching.slice((at - 1) * VARIANTS_PER_PAGE, at * VARIANTS_PER_PAGE);
  const long = p.variants.length > VARIANTS_PER_PAGE;
  const btc = p.priceUnit === 'btc';
  return (
    <section class="card card-flush" id="variants" style="margin-top:16px" aria-labelledby="variants-h">
      <div class="card-h" style="padding:16px 16px 10px"><h2 id="variants-h">Variants</h2><span class="muted">{p.variants.length}{stockHere ? null : <> · stock on the <a href="/admin/stock">Stock</a> page</>}</span></div>
      {long ? (
        <form method="get" action={`/admin/products/${p.slug}`} class="hstack" data-nosavebar style="padding:0 16px 10px">
          <label class="sr-only" for="vq">Filter variants</label>
          <input id="vq" type="search" name="vq" value={q} placeholder="Filter by option or SKU" data-no-dirty />
          <button class="btn" type="submit">Filter</button>
          <span class="muted">{matching.length ? `${(at - 1) * VARIANTS_PER_PAGE + 1}–${(at - 1) * VARIANTS_PER_PAGE + rows.length} of ${matching.length}` : 'No variants match'}{q ? <> · <a href={pageHref(p.slug, '', 1)}>Show all</a></> : null}</span>
        </form>
      ) : null}
      <form method="post" action={`/admin/products/${p.slug}/variants`}>
        <input type="hidden" name="vq" value={q} /><input type="hidden" name="vpage" value={String(at)} />
        <table class="tbl">
          <thead><tr><th>Variant</th><th style="width:100px">Price</th><th style="width:100px">Compare-at</th>{showCost ? <th style="width:100px">Cost</th> : null}<th style="width:120px">SKU</th><th style="width:130px">Barcode</th><th style="width:150px">Photo</th><th class="num">Stock</th></tr></thead>
          <tbody>
            {rows.map((v) => (
              <tr>
                <td class="nowrap strong">{v.title}</td>
                <td><input type="text" inputmode="decimal" name={`price_${v.id}`} value={btc ? satsToInput(v.priceSats) : centsToInput(v.priceCents)} aria-label={`${v.title} price${btc ? ' in BTC' : ''}`} required /></td>
                <td><input type="text" inputmode="decimal" name={`compare_${v.id}`} value={btc ? satsToInput(v.compareAtSats) : v.compareAtCents === null ? '' : centsToInput(v.compareAtCents)} aria-label={`${v.title} compare-at price`} placeholder="—" /></td>
                {showCost ? <td><input type="hidden" name={`was_cost_${v.id}`} value={centsToInput(v.costCents)} /><input type="text" inputmode="decimal" name={`cost_${v.id}`} value={centsToInput(v.costCents)} placeholder={p.costCents == null ? '—' : centsToInput(p.costCents)} aria-label={`${v.title} cost`} /></td> : null}
                <td><input type="text" name={`sku_${v.id}`} value={v.sku} maxlength={60} aria-label={`${v.title} SKU`} /></td>
                <td><input type="text" name={`barcode_${v.id}`} value={v.barcode} maxlength={40} aria-label={`${v.title} barcode`} /></td>
                <td>
                  <select name={`image_${v.id}`} aria-label={`${v.title} photo`}>
                    <option value="">Main photo</option>
                    {p.images.map((ref, i) => <option value={ref} selected={v.image === ref}>Photo {i + 1}</option>)}
                  </select>
                </td>
                <td class="num">{stockHere ? (
                  <><input type="hidden" name={`was_${v.id}`} value={String(stock[v.key] ?? 0)} /><input type="number" name={`qty_${v.id}`} value={String(stock[v.key] ?? 0)} min="0" max={MAX_QTY} style="width:90px" aria-label={`${v.title} stock`} /></>
                ) : stock[v.key] ?? 0}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div class="hstack" style="padding:12px 16px">
          <button class="btn" type="submit">Save variants</button>
          {pages > 1 ? (
            <nav class="hstack" aria-label="Variant pages">
              {at > 1 ? <a class="btn btn-plain" href={pageHref(p.slug, q, at - 1)}>Previous</a> : null}
              <span class="muted">Page {at} of {pages}</span>
              {at < pages ? <a class="btn btn-plain" href={pageHref(p.slug, q, at + 1)}>Next</a> : null}
            </nav>
          ) : null}
        </div>
      </form>
      {matching.length > 1 ? (
        <details class="card-section" style="padding:0 16px 14px">
          <summary>Change many variants at once</summary>
          <form method="post" action={`/admin/products/${p.slug}/variants/bulk`} data-nosavebar data-confirm={`Change ${matching.length} variants? Every variant ${q ? 'the filter matches' : 'of this product'} gets the new value.`}>
            <input type="hidden" name="vq" value={q} />
            <div class="row">
              <div class="field"><label for="bulk-what">Change</label>
                <select id="bulk-what" name="what" data-no-dirty>
                  <option value="price">Price</option>
                  <option value="percent">Price by percent</option>
                  <option value="compare">Compare-at price</option>
                  {showCost ? <option value="cost">Cost per item</option> : null}
                  <option value="sku">SKU</option>
                  {stockHere ? <option value="stock">Stock</option> : null}
                </select>
              </div>
              <div class="field"><label for="bulk-value">New value</label><input id="bulk-value" type="text" name="value" maxlength={60} data-no-dirty /><span class="hint">Percent: -10 takes a tenth off. Compare-at: empty removes it. SKU: {'{1} {2} {3}'} are the option values and {'{n}'} the variant's number, as in BAR-{'{1}'}-{'{n}'}.</span></div>
            </div>
            <button class="btn" type="submit">Change {matching.length} variants</button>
          </form>
        </details>
      ) : null}
    </section>
  );
};

/** "Proof, Matte, Proof" → ["Proof", "Matte"]: trimmed, de-duplicated, at most 20. */
function parseValues(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(',')) {
    const v = raw.replace(/\s+/g, ' ').trim().slice(0, 40);
    if (v && !out.some((x) => x.toLowerCase() === v.toLowerCase())) out.push(v);
  }
  return out;
}
r.post('/:slug/options', async (c) => {
  const p = await getProduct(c.env.DB, c.req.param('slug'));
  if (!p) return c.notFound();
  const f = await c.req.parseBody();
  const back = (tone: 'ok' | 'err', text: string) => { flash(c, tone, text); return c.redirect(`/admin/products/${p.slug}`, 303); };
  const anyOption = Array.from({ length: MAX_OPTIONS }, (_, i) => str(f[`name_${i}`], 40) || String(f[`values_${i}`] ?? '').trim()).some(Boolean);
  if (p.pwyw && anyOption) return back('err', 'Pay what you want is for products without options. Turn it off first to add options.');
  const options: ProductOption[] = [];
  for (let i = 0; i < MAX_OPTIONS; i++) {
    const name = str(f[`name_${i}`], 40);
    const values = parseValues(String(f[`values_${i}`] ?? '').slice(0, 4200));
    if (!name && !values.length) continue;
    if (!name || !values.length) return back('err', `Option ${i + 1} needs a name and at least one value.`);
    if (options.some((o) => o.name.toLowerCase() === name.toLowerCase())) return back('err', `Two options are called “${name}”.`);
    if (values.length > MAX_OPTION_VALUES) return back('err', `“${name}” has ${values.length} values; the limit is ${MAX_OPTION_VALUES} per option.`);
    options.push({ name, values });
  }
  if (comboCount(options) > MAX_VARIANTS) return back('err', `That makes ${comboCount(options)} variants; the limit is ${MAX_VARIANTS}.`);
  if (p.bundle && options.length) return back('err', 'A bundle can’t have options or variants. Empty the bundle first.');

  // Keep variants whose values still exist (same id, price, SKU, photo, stock).
  const db = c.env.DB;
  const { results } = await db.prepare('SELECT id, option1, option2, option3 FROM product_variants WHERE product_slug = ?1').bind(p.slug)
    .all<{ id: string; option1: string; option2: string | null; option3: string | null }>();
  const plan = planOptions(options, results.map((v) => ({ id: v.id, options: [v.option1, v.option2, v.option3].filter((x): x is string => x !== null) })));
  const count = plan.keep.length + plan.add.length;
  // A key a bundle holds must stay on sale under that name.
  const stays = new Set(count ? plan.keep.map((v) => `${p.slug}:${v.id}`) : [p.slug]);
  const lost = (await bundlesUsing(db, p.slug)).filter((b) => !stays.has(b.key));
  if (lost.length) return back('err', `This would remove an item of ${bundleNames(lost)}. Change the bundle first.`);
  await db.batch(optionStatements(db, p.slug, options, plan, (p.priceUnit === 'btc' ? p.priceSats : p.priceCents) ?? 0));
  const removed = plan.remove.length;
  await logActivity(c, `product options edited: ${p.slug} (${count} variants${removed ? `, ${removed} removed` : ''})`);
  return back('ok', options.length ? `Options saved: ${count} variant${count === 1 ? '' : 's'}.${removed ? ` ${removed} removed.` : ''}` : 'Options removed. The product sells without variants.');
});

/** Writes variant rows and counts in one batch. New units go to waiting backorders first. */
async function saveVariants(c: Context<AppEnv>, p: Product, edits: VariantEdit[], counts: { slug: string; qty: number; was: number }[]): Promise<{ missed: number }> {
  if (!edits.length && !counts.length) return { missed: 0 };
  const db = c.env.DB;
  const stmts: D1PreparedStatement[] = [db.prepare('UPDATE products SET updated_at = ?1 WHERE slug = ?2').bind(Date.now(), p.slug)];
  if (edits.length) stmts.push(variantUpdate(db, p.slug, edits));
  let at = -1;
  if (counts.length) {
    stmts.push(db.prepare("INSERT OR IGNORE INTO stock (slug, qty) SELECT json_extract(value, '$.slug'), 0 FROM json_each(?1)").bind(JSON.stringify(counts)));
    at = stmts.length;
    stmts.push(stockSet(db, counts), fillStatement(db));
  }
  const res = await db.batch(stmts);
  return { missed: at < 0 ? 0 : counts.length - res[at].results.length };
}

/** A count typed into the form: a whole number from 0 to MAX_QTY. */
const countOf = (x: unknown) => { const s = str(x, 7); const n = Number(s); return /^\d+$/.test(s) && n <= MAX_QTY ? n : null; };

/** The columns of a variant as stored: sats for a product priced in BTC. */
const editOf = (p: Product, v: Product['variants'][number]): VariantEdit => ({
  id: v.id, priceCents: (p.priceUnit === 'btc' ? v.priceSats : v.priceCents) ?? 0, compareAtCents: p.priceUnit === 'btc' ? v.compareAtSats : v.compareAtCents, sku: v.sku, barcode: v.barcode, image: v.image, costCents: v.costCents,
});
const changed = (a: VariantEdit, b: VariantEdit) => (Object.keys(a) as (keyof VariantEdit)[]).some((k) => a[k] !== b[k]);

r.post('/:slug/variants', async (c) => {
  const p = await getProduct(c.env.DB, c.req.param('slug'));
  if (!p) return c.notFound();
  const f = await c.req.parseBody();
  const back = pageHref(p.slug, str(f.vq, 100), Number(str(f.vpage, 4)) || 1);
  const fail = (text: string) => { flash(c, 'err', text); return c.redirect(back, 303); };
  // A product priced in BTC keeps its variant prices in sats.
  const btc = p.priceUnit === 'btc';
  const parse = (x: string) => (btc ? parseBtc(x) : parseMoney(x));
  const max = btc ? 21e14 : 100_000_000;
  const stockHere = !(await loadLocations(c.env.DB)).length;
  const stock = stockHere ? await readAllStock(c.env.DB) : {};
  const edits: VariantEdit[] = [];
  const counts: { slug: string; qty: number; was: number }[] = [];
  // Only the rows the form holds: the table shows a page at a time.
  for (const v of p.variants) {
    if (f[`price_${v.id}`] === undefined) continue;
    const price = parse(str(f[`price_${v.id}`], 20));
    if (price === null || price > max || (btc && price < 1)) return fail(`Enter a price like ${btc ? '0.0042' : '59.00'} for ${v.title}.`);
    const compareRaw = str(f[`compare_${v.id}`], 20);
    const compareAt = compareRaw === '' ? null : parse(compareRaw);
    if (compareRaw !== '' && (compareAt === null || compareAt > max || compareAt <= price)) return fail(`The compare-at price for ${v.title} must be higher than its price, or empty.`);
    // Staff without the cost permission don't get the field: the cost stays.
    // Nor does a cost nobody touched: goods received meanwhile may have averaged it.
    const costRaw = can(c.var.admin!, 'cost') && f[`cost_${v.id}`] !== undefined && f[`cost_${v.id}`] !== f[`was_cost_${v.id}`] ? str(f[`cost_${v.id}`], 20) : null;
    const cost = costRaw === null ? v.costCents : costRaw === '' ? null : parseMoney(costRaw);
    if (costRaw && (cost === null || cost > 100_000_000)) return fail(`Enter a cost like 12.50 for ${v.title}, or leave it empty.`);
    const img = str(f[`image_${v.id}`], 300);
    const edit: VariantEdit = { id: v.id, priceCents: price, compareAtCents: compareAt, sku: str(f[`sku_${v.id}`], 60), barcode: cleanBarcode(str(f[`barcode_${v.id}`], 60)), image: img && p.images.includes(img) ? img : null, costCents: cost };
    if (changed(editOf(p, v), edit)) edits.push(edit);
    if (stockHere && f[`qty_${v.id}`] !== undefined) {
      const qty = countOf(f[`qty_${v.id}`]), was = countOf(f[`was_${v.id}`]);
      if (qty === null || was === null) return fail(`Stock for ${v.title} is a whole number from 0 to ${MAX_QTY}.`);
      // Only a count changed on this page is written, so one a checkout moved meanwhile stays.
      if (qty !== was && stock[v.key] !== qty) counts.push({ slug: v.key, qty, was });
    }
  }
  const { missed } = await saveVariants(c, p, edits, counts);
  if (edits.length || counts.length) await logActivity(c, `variants edited: ${p.slug} (${edits.length}${counts.length ? `, stock of ${counts.length - missed}` : ''})`);
  flash(c, missed ? 'err' : 'ok', missed ? `${missed} count(s) changed by a checkout while you edited, so they were not saved. Check and try again.` : edits.length || counts.length ? 'Variants saved.' : 'No changes.');
  return c.redirect(back, 303);
});

/** One change for every variant the filter matches. */
r.post('/:slug/variants/bulk', async (c) => {
  const p = await getProduct(c.env.DB, c.req.param('slug'));
  if (!p) return c.notFound();
  const f = await c.req.parseBody();
  const q = str(f.vq, 100);
  const back = pageHref(p.slug, q, 1);
  const fail = (text: string) => { flash(c, 'err', text); return c.redirect(back, 303); };
  const what = str(f.what, 10), value = str(f.value, 60);
  const btc = p.priceUnit === 'btc';
  const parse = (x: string) => (btc ? parseBtc(x) : parseMoney(x));
  const max = btc ? 21e14 : 100_000_000;
  const list = filterVariants(p.variants, q);
  if (!list.length) return fail('No variants match the filter.');
  const edits: VariantEdit[] = [];
  const counts: { slug: string; qty: number; was: number }[] = [];
  if (what === 'stock') {
    if ((await loadLocations(c.env.DB)).length) return fail('Stock is kept by location: change it on the Inventory page.');
    const qty = countOf(value);
    if (qty === null) return fail(`Stock is a whole number from 0 to ${MAX_QTY}.`);
    const stock = await readAllStock(c.env.DB);
    for (const v of list) if (stock[v.key] !== qty) counts.push({ slug: v.key, qty, was: stock[v.key] ?? 0 });
  } else {
    if (what === 'cost' && !can(c.var.admin!, 'cost')) return fail('You can’t change what items cost.');
    const number = what === 'price' || what === 'compare' ? parse(value) : what === 'cost' ? parseMoney(value) : null;
    if (what === 'cost' && value !== '' && (number === null || number > 100_000_000)) return fail('Enter a cost like 12.50, or leave it empty.');
    if (what === 'price' && (number === null || number > max || (btc && number < 1))) return fail(`Enter a price like ${btc ? '0.0042' : '59.00'}.`);
    if (what === 'compare' && value !== '' && (number === null || number > max)) return fail(`Enter a compare-at price like ${btc ? '0.005' : '79.00'}, or leave it empty.`);
    const percent = Number(value);
    if (what === 'percent' && (!/^-?\d{1,3}(\.\d{1,2})?$/.test(value) || percent <= -100 || percent > 500)) return fail('Enter a percent from -99 to 500, such as -10.');
    if (what === 'sku' && !value) return fail('Enter a SKU or a pattern such as BAR-{1}-{n}.');
    if (!['price', 'percent', 'compare', 'cost', 'sku'].includes(what)) return fail('Pick what to change.');
    const position = new Map(p.variants.map((v, i) => [v.id, i + 1]));
    for (const v of list) {
      const now = editOf(p, v);
      const edit = { ...now };
      if (what === 'price') edit.priceCents = number!;
      else if (what === 'percent') edit.priceCents = Math.min(max, Math.max(btc ? 1 : 0, Math.round(now.priceCents * (1 + percent / 100))));
      else if (what === 'compare') edit.compareAtCents = value === '' ? null : number;
      else if (what === 'cost') edit.costCents = value === '' ? null : number;
      else edit.sku = skuFrom(value, v.options, position.get(v.id)!);
      // A compare-at price only means something above the price: one that no longer is goes.
      if (edit.compareAtCents !== null && edit.compareAtCents <= edit.priceCents) {
        if (what === 'compare') return fail(`The compare-at price must be higher than the price of ${v.title}.`);
        edit.compareAtCents = null;
      }
      if (changed(now, edit)) edits.push(edit);
    }
  }
  const { missed } = await saveVariants(c, p, edits, counts);
  const n = edits.length + counts.length - missed;
  if (edits.length || counts.length) await logActivity(c, `variants edited in bulk: ${p.slug} (${what}, ${n})`);
  flash(c, missed ? 'err' : 'ok', missed ? `${n} variant(s) changed. ${missed} count(s) were moved by a checkout meanwhile: try again.` : n ? `${n} variant${n === 1 ? '' : 's'} changed.` : 'No changes.');
  return c.redirect(back, 303);
});

// ── Photos ──────────────────────────────────────────────────────────────
const saveImages = (c: Context<AppEnv>, slug: string, images: string[]) =>
  c.env.DB.prepare('UPDATE products SET images = ?1, updated_at = ?2 WHERE slug = ?3').bind(JSON.stringify(images), Date.now(), slug).run();

r.post('/:slug/images', async (c) => {
  const p = await getProduct(c.env.DB, c.req.param('slug'));
  if (!p) return c.notFound();
  // The whole form is buffered in memory (Workers get 128 MB), so cap one upload.
  const length = Number(c.req.header('content-length') ?? NaN);
  if (!Number.isFinite(length) || length > MAX_UPLOAD_BYTES) {
    flash(c, 'err', `Upload up to ${MAX_UPLOAD_BYTES / 1024 / 1024} MB at a time; send large photos in a few batches.`);
    return c.redirect(`/admin/products/${p.slug}`, 303);
  }
  const body = await c.req.parseBody({ all: true });
  const files = ([] as unknown[]).concat(body.photos ?? []).filter((x): x is File => x instanceof File && x.size > 0);
  if (!files.length) { flash(c, 'err', 'Choose at least one photo.'); return c.redirect(`/admin/products/${p.slug}`, 303); }
  const room = MAX_IMAGES_PER_PRODUCT - p.images.length;
  if (files.length > room) { flash(c, 'err', `A product can have ${MAX_IMAGES_PER_PRODUCT} photos; there is room for ${Math.max(0, room)} more.`); return c.redirect(`/admin/products/${p.slug}`, 303); }
  const added: string[] = [];
  const errors: string[] = [];
  for (const file of files) {
    const res = await storeProductImage(c.env, p.slug, file);
    if ('ref' in res) added.push(res.ref); else errors.push(res.error);
  }
  if (added.length) await saveImages(c, p.slug, [...p.images, ...added]);
  flash(c, errors.length ? 'err' : 'ok', errors.length ? errors.join(' ') : `${added.length} photo${added.length === 1 ? '' : 's'} added.`);
  return c.redirect(`/admin/products/${p.slug}`, 303);
});

r.post('/:slug/images/main', async (c) => {
  const p = await getProduct(c.env.DB, c.req.param('slug'));
  if (!p) return c.notFound();
  const ref = str((await c.req.parseBody()).ref, 300);
  if (IMAGE_REF_RE.test(ref) && p.images.includes(ref)) await saveImages(c, p.slug, [ref, ...p.images.filter((x) => x !== ref)]);
  return c.redirect(`/admin/products/${p.slug}`, 303);
});

r.post('/:slug/images/remove', async (c) => {
  const p = await getProduct(c.env.DB, c.req.param('slug'));
  if (!p) return c.notFound();
  const ref = str((await c.req.parseBody()).ref, 300);
  if (!p.images.includes(ref)) return c.redirect(`/admin/products/${p.slug}`, 303);
  await saveImages(c, p.slug, p.images.filter((x) => x !== ref));
  await c.env.DB.prepare('UPDATE product_variants SET image = NULL WHERE product_slug = ?1 AND image = ?2').bind(p.slug, ref).run();
  await deleteProductImage(c.env, ref);
  flash(c, 'ok', 'Photo removed.');
  return c.redirect(`/admin/products/${p.slug}`, 303);
});

// ── Digital: files, download terms, license keys ────────────────────────
/**
 * Files are stored privately (lib/digital.ts) and only ever reach a buyer
 * through a signed, counted download link. Uploads stream to R2: admin.js
 * sends the file as the raw request body; without JavaScript the form posts
 * it as multipart, within the usual upload cap.
 */
const DigitalCard = ({ p, form, files, pool, freeKeys, media, stock }: { p: Product; form: Partial<Form>; files: ProductFile[]; pool: PoolCounts; freeKeys: { id: string; hint: string }[]; media: boolean; stock: number }) => (
  <section class="card" aria-labelledby="dg-h">
    <div class="card-h"><h2 id="dg-h">Digital delivery</h2><span class="muted">{files.length}/{MAX_FILES_PER_PRODUCT} files</span></div>
    <input type="hidden" form={FORM} name="terms_sent" value="1" />
    <div class="row">
      <div class="field"><label for="p-dl-days">Download period (days)</label><input id="p-dl-days" form={FORM} type="number" name="download_days" min="0" max={MAX_DOWNLOAD_DAYS} step="1" value={form.downloadDays ?? '30'} /><span class="hint">Counted from the payment. 0 = links never expire.</span></div>
      <div class="field"><label for="p-dl-limit">Downloads per order</label><input id="p-dl-limit" form={FORM} type="number" name="download_limit" min="0" max={MAX_DOWNLOAD_LIMIT} step="1" value={form.downloadLimit ?? '5'} /><span class="hint">All files of the product together. 0 = no limit.</span></div>
    </div>
    <label class="check"><input form={FORM} type="checkbox" name="license_keys" value="1" checked={!!form.licenseKeys} /> <span>Give each unit sold a license key from this product's pool</span></label>
    <p class="hint">Terms apply to orders paid from now on; paid orders keep the terms they were sold with. Stock still limits sales ({stock} available): set it on the <a href="/admin/stock">Stock page</a>{p.licenseKeys ? ', for example to the number of keys' : ''}.</p>

    <div class="card-section">
      <h3 class="mb-8">Files</h3>
      {files.length ? (
        <ul class="plan-list">
          {files.map((f) => (
            <li>
              <span><b>{f.name}</b> <span class="subtle">· {formatBytes(f.size)}</span></span>
              <form class="inline" method="post" action={`/admin/products/${p.slug}/files/${f.id}/delete`} data-confirm={`Remove ${f.name}? Buyers can no longer download it.`}>
                <button class="btn btn-plain" type="submit" aria-label={`Remove ${f.name}`}><Icon name="x" /></button>
              </form>
            </li>
          ))}
        </ul>
      ) : <p class="muted mt-0">No files yet. Buyers of this product get links to every file here.</p>}
      {media ? (
        files.length < MAX_FILES_PER_PRODUCT ? (
          <form method="post" action={`/admin/products/${p.slug}/files`} enctype="multipart/form-data" class="hstack" data-digital-upload>
            <label class="sr-only" for="dg-file">File</label>
            <input id="dg-file" type="file" name="file" required data-no-dirty />
            <button class="btn" type="submit">Upload</button>
            <span class="muted" data-upload-status aria-live="polite"></span>
          </form>
        ) : null
      ) : <p class="hint">Uploads are off: bind an R2 bucket as <span class="mono">MEDIA</span> in wrangler.toml.</p>}
      <span class="hint">Any file type, up to {MAX_FILE_BYTES / 1024 / 1024} MB. Files are private: they are never shown in the shop, and only paid orders get links.</span>
    </div>

    {p.licenseKeys ? (
      <div class="card-section" id="keys">
        <h3 class="mb-8">License keys</h3>
        <p class="m-0"><b>{pool.available}</b> available · {pool.assigned} given to orders</p>
        {freeKeys.length ? <p class="muted">Next in the pool: {freeKeys.map((k) => <span class="mono">…{k.hint} </span>)}{pool.available > freeKeys.length ? '…' : ''}</p> : null}
        <form method="post" action={`/admin/products/${p.slug}/keys`} class="mt-8">
          <div class="field"><label for="dg-keys">Add keys</label><textarea id="dg-keys" name="keys" rows={4} placeholder={'ABCD-1234-EFGH\nIJKL-5678-MNOP'} data-no-dirty></textarea><span class="hint">One per line, up to {MAX_KEYS_PER_ADD} at a time. Keys already in the pool are skipped. Orders waiting for a key get one first, by email.</span></div>
          <button class="btn" type="submit">Add keys</button>
        </form>
        {pool.available ? (
          <form method="post" action={`/admin/products/${p.slug}/keys/clear`} class="mt-8" data-confirm={`Remove the ${pool.available} keys not given to any order?`}>
            <button class="btn btn-plain" type="submit">Remove unassigned keys</button>
          </form>
        ) : null}
        <p class="hint">Keys are stored encrypted. Staff see only their last characters; the buyer sees each key in their email, in their account, and once on the order link.</p>
      </div>
    ) : null}
  </section>
);

r.post('/:slug/files', async (c) => {
  const p = await getProduct(c.env.DB, c.req.param('slug'));
  if (!p) return c.notFound();
  const back = `/admin/products/${p.slug}#dg-h`;
  const type = c.req.header('content-type') ?? '';
  const length = Number(c.req.header('content-length') ?? NaN);
  if (!type.startsWith('multipart/form-data')) {
    // admin.js: the file is the request body, streamed to R2 as it arrives.
    let name = '';
    try { name = decodeURIComponent(c.req.header('x-file-name') ?? ''); } catch { /* bad encoding: default name */ }
    if (!Number.isFinite(length) || !c.req.raw.body) return c.json({ ok: false, error: 'The upload has no length. Try again.' }, 411);
    const res = await storeFile(c.env, p.slug, name, c.req.raw.body, length);
    if ('error' in res) return c.json({ ok: false, error: res.error }, 400);
    await logActivity(c, `product file added: ${p.slug} (${res.file.name})`);
    flash(c, 'ok', `${res.file.name} uploaded.`);
    return c.json({ ok: true });
  }
  // Without JavaScript the form is multipart, buffered in memory: the photo upload cap applies.
  if (!Number.isFinite(length) || length > MAX_UPLOAD_BYTES) { flash(c, 'err', `Without JavaScript, files can be up to ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.`); return c.redirect(back, 303); }
  const body = await c.req.parseBody();
  const file = body.file instanceof File && body.file.size > 0 ? body.file : null;
  if (!file) { flash(c, 'err', 'Choose a file.'); return c.redirect(back, 303); }
  const res = await storeFile(c.env, p.slug, file.name, await file.arrayBuffer(), file.size);
  if ('error' in res) { flash(c, 'err', res.error); return c.redirect(back, 303); }
  await logActivity(c, `product file added: ${p.slug} (${res.file.name})`);
  flash(c, 'ok', `${res.file.name} uploaded.`);
  return c.redirect(back, 303);
});

r.post('/:slug/files/:id/delete', async (c) => {
  const p = await getProduct(c.env.DB, c.req.param('slug'));
  if (!p) return c.notFound();
  if (await deleteFile(c.env, p.slug, c.req.param('id'))) { await logActivity(c, `product file removed: ${p.slug}`); flash(c, 'ok', 'File removed.'); }
  return c.redirect(`/admin/products/${p.slug}#dg-h`, 303);
});

r.post('/:slug/keys', async (c) => {
  const p = await getProduct(c.env.DB, c.req.param('slug'));
  if (!p) return c.notFound();
  const back = `/admin/products/${p.slug}#keys`;
  const parsed = parseKeys(String((await c.req.parseBody()).keys ?? '').slice(0, (MAX_KEYS_PER_ADD + 1) * 210));
  if (parsed.error) { flash(c, 'err', parsed.error); return c.redirect(back, 303); }
  if (!parsed.keys.length) { flash(c, 'err', 'Paste at least one key.'); return c.redirect(back, 303); }
  const r = await addKeys(c.env.DB, p.slug, parsed.keys);
  await logActivity(c, `license keys added: ${p.slug} (${r.added})`);
  const filled = r.added ? await fillPendingKeys(c.env, c.var.settings, p.slug, (id) => orderLink(c.env, id)) : 0;
  flash(c, 'ok', `${r.added} key${r.added === 1 ? '' : 's'} added${r.duplicates ? `, ${r.duplicates} already in the pool skipped` : ''}${filled ? `. ${filled} waiting order${filled === 1 ? '' : 's'} got ${filled === 1 ? 'its' : 'their'} keys by email` : ''}.`);
  return c.redirect(back, 303);
});

r.post('/:slug/keys/clear', async (c) => {
  const p = await getProduct(c.env.DB, c.req.param('slug'));
  if (!p) return c.notFound();
  const n = await removeUnassignedKeys(c.env.DB, p.slug, 'all');
  await logActivity(c, `license keys removed: ${p.slug} (${n})`);
  flash(c, 'ok', `${n} unassigned key${n === 1 ? '' : 's'} removed.`);
  return c.redirect(`/admin/products/${p.slug}#keys`, 303);
});

// ── Delete (never ordered only) ─────────────────────────────────────────
r.post('/:slug/delete', async (c) => {
  const p = await getProduct(c.env.DB, c.req.param('slug'));
  if (!p) return c.notFound();
  const within = await bundlesUsing(c.env.DB, p.slug);
  if (within.length) { flash(c, 'err', `This product is part of ${bundleNames(within)}. Take it out of the bundle first.`); return c.redirect(`/admin/products/${p.slug}`, 303); }
  const used = await c.env.DB.prepare("SELECT 1 AS x FROM order_lines WHERE slug = ?1 OR slug LIKE ?1 || ':%' UNION ALL SELECT 1 FROM order_line_components WHERE slug = ?1 OR slug LIKE ?1 || ':%' LIMIT 1").bind(p.slug).first();
  if (used) { flash(c, 'err', 'This product has orders, so it can only be archived.'); return c.redirect(`/admin/products/${p.slug}`, 303); }
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM bundle_items WHERE bundle_slug = ?1').bind(p.slug),
    // Images an import found for it, copied or not: importing it again starts over.
    c.env.DB.prepare('DELETE FROM import_images WHERE product_slug = ?1').bind(p.slug),
    c.env.DB.prepare("DELETE FROM stock WHERE slug = ?1 OR slug LIKE ?1 || ':%'").bind(p.slug),
    c.env.DB.prepare('DELETE FROM product_variants WHERE product_slug = ?1').bind(p.slug),
    c.env.DB.prepare('DELETE FROM products WHERE slug = ?1').bind(p.slug),
  ]);
  for (const ref of p.images) await deleteProductImage(c.env, ref);
  await deleteProductDigital(c.env, p.slug);
  await logActivity(c, `product deleted: ${p.slug}`);
  flash(c, 'ok', `${p.name} deleted.`);
  return c.redirect('/admin/products', 303);
});

export default r;
