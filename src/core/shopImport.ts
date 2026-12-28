// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Reading a CSV exported from another shop (docs/importing.md): products, customers and URL redirects. Pure: it
 * recognises the file by its column names (or takes the owner's column mapping), and turns rows into records and
 * plans. Products are mapped into Bitpify's own CSV and planned by core/productCsv.ts, so there is one set of
 * rules and one writer for products. lib/shopImport.ts reads and writes the database.
 */
import { csvLine, MAX_IMAGES, parseCsv, planImport, type Plan, type PlannedProduct } from './productCsv.ts';
import { isValidSlug, type Product } from './catalog.ts';
import { htmlToMarkdown } from './htmlToMarkdown.ts';
import { normalizePath, validateRedirect } from './redirects.ts';
import { countryCode } from './countries.ts';

export const MAX_IMPORT_BYTES = 3_000_000;
export const MAX_IMPORT_ROWS = 10_000;
export const MAX_IMPORT_PRODUCTS = 2000;
export const MAX_IMPORT_CUSTOMERS = 5000;
export const MAX_IMPORT_REDIRECTS = 1000;

export type Kind = 'products' | 'customers' | 'redirects';
export const KINDS: readonly Kind[] = ['products', 'customers', 'redirects'];

// ── Columns ─────────────────────────────────────────────────────────────
/** field → [label, the column names that mean it (lowercase), in order of preference]. */
type Fields = Record<string, [string, ...string[]]>;

const option = (n: number): Fields => ({
  [`option${n}_name`]: [`Option ${n} name`, `option${n} name`],
  [`option${n}_value`]: [`Option ${n} value`, `option${n} value`],
});

export const FIELDS: Record<Kind, Fields> = {
  products: {
    handle: ['URL name (groups the rows of one product)', 'url handle', 'handle'],
    title: ['Title', 'title'],
    description: ['Description (HTML or text)', 'body (html)', 'description'],
    vendor: ['Vendor', 'vendor'],
    type: ['Type', 'type'],
    tags: ['Tags', 'tags'],
    published: ['Published', 'published on online store', 'published'],
    status: ['Status', 'status'],
    ...option(1), ...option(2), ...option(3),
    sku: ['SKU', 'sku', 'variant sku'],
    barcode: ['Barcode', 'barcodes', 'barcode', 'variant barcode'],
    price: ['Price', 'price', 'variant price'],
    compare_at: ['Compare-at price', 'compare-at price', 'variant compare at price'],
    cost: ['Cost per item', 'cost per item'],
    tracker: ['Stock tracker', 'inventory tracker', 'variant inventory tracker'],
    quantity: ['Quantity', 'inventory quantity', 'variant inventory qty'],
    oversell: ['Sell when out of stock', 'continue selling when out of stock', 'variant inventory policy'],
    weight_g: ['Weight in grams', 'weight value (grams)', 'variant grams'],
    image: ['Image address', 'product image url', 'image src'],
    image_position: ['Image position', 'image position'],
    variant_image: ['Variant image address', 'variant image url', 'variant image'],
    gift_card: ['Gift card', 'gift card'],
    seo_title: ['Search title', 'seo title'],
    seo_description: ['Search description', 'seo description'],
  },
  customers: {
    email: ['Email', 'email'],
    first_name: ['First name', 'first name', 'first_name'],
    last_name: ['Last name', 'last name', 'last_name'],
    name: ['Full name', 'name'],
    phone: ['Phone', 'phone'],
    address_phone: ['Address phone', 'default address phone'],
    company: ['Company', 'default address company', 'company'],
    address1: ['Address line 1', 'default address address1', 'address1'],
    address2: ['Address line 2', 'default address address2', 'address2'],
    city: ['City', 'default address city', 'city'],
    province: ['State or province', 'default address province code', 'province code', 'province'],
    country: ['Country', 'default address country code', 'country code', 'country'],
    zip: ['Postal code', 'default address zip', 'zip'],
    tags: ['Tags', 'tags'],
    note: ['Note', 'note'],
    consent: ['Agreed to marketing email (yes)', 'accepts email marketing', 'accepts marketing'],
  },
  redirects: {
    from: ['Old address', 'redirect from'],
    to: ['New address', 'redirect to'],
  },
};
export const REQUIRED: Record<Kind, readonly string[]> = { products: ['title'], customers: ['email'], redirects: ['from', 'to'] };

/** field → column number. */
export type Mapping = Record<string, number>;
export interface Table { header: string[]; rows: { line: number; cells: string[] }[] }

const unguard = (s: string) => s.replace(/^'(?=[=+\-@\t\r])/, '');

/** The separator the header line uses most, outside quotes. */
export function detectSeparator(text: string): ',' | ';' | '\t' {
  const count = { ',': 0, ';': 0, '\t': 0 };
  let quoted = false;
  for (const ch of text.slice(0, 5000)) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && (ch === '\n' || ch === '\r')) break;
    else if (!quoted && ch in count) count[ch as ',']++;
  }
  return count[';'] > count[','] && count[';'] >= count['\t'] ? ';' : count['\t'] > count[','] ? '\t' : ',';
}

export function readTable(input: string): Table | { error: string } {
  if (new TextEncoder().encode(input).length > MAX_IMPORT_BYTES) return { error: `The file is larger than ${MAX_IMPORT_BYTES / 1_000_000} MB. Split it.` };
  const text = input.replace(/^\uFEFF/, '');
  let all: string[][];
  try { all = parseCsv(text, detectSeparator(text)); } catch (e) { return { error: e instanceof Error ? e.message : 'Not a CSV file.' }; }
  if (!all.length) return { error: 'The file is empty.' };
  const header = all[0].map((h) => unguard(h).trim().slice(0, 100));
  const rows = all.slice(1).map((cells, i) => ({ cells, line: i + 2 })).filter((r) => r.cells.some((c) => c.trim() !== ''));
  if (!rows.length) return { error: 'The file has column names and no rows.' };
  if (rows.length > MAX_IMPORT_ROWS) return { error: `At most ${MAX_IMPORT_ROWS} rows per file (this has ${rows.length}). Split it.` };
  return { header, rows };
}

export function autoMapping(kind: Kind, header: readonly string[]): Mapping {
  const at = new Map<string, number>();
  header.forEach((h, i) => { const k = h.toLowerCase(); if (k && !at.has(k)) at.set(k, i); });
  const map: Mapping = {};
  for (const [field, [, ...names]] of Object.entries(FIELDS[kind])) {
    const name = names.find((n) => at.has(n));
    if (name) map[field] = at.get(name)!;
  }
  return map;
}

/** 'own-products' / 'own-customers' are Bitpify's files, which have their own import pages. null: map the columns by hand. */
export function detectKind(header: readonly string[]): Kind | 'own-products' | 'own-customers' | null {
  const h = new Set(header.map((x) => x.toLowerCase()));
  const any = (...names: string[]) => names.some((n) => h.has(n));
  if (h.has('redirect from') && h.has('redirect to')) return 'redirects';
  if (h.has('handle') && any('option1_name', 'weight_g', 'quantity', 'compare_at_price')) return 'own-products';
  if (h.has('email') && any('first_name', 'last_name')) return 'own-customers';
  if (h.has('email') && any('first name', 'last name', 'accepts email marketing', 'default address address1', 'total orders')) return 'customers';
  if (any('url handle', 'handle') && any('title', 'price', 'variant price', 'option1 name', 'image src', 'product image url')) return 'products';
  return null;
}

/** Columns of the file that nothing reads. */
export const unusedColumns = (header: readonly string[], map: Mapping) => {
  const used = new Set(Object.values(map));
  return header.filter((h, i) => h && !used.has(i));
};

type Get = (cells: string[], field: string) => string;
const getter = (map: Mapping): Get => (cells, field) => (map[field] === undefined ? '' : unguard(cells[map[field]] ?? '').trim());
const oneLine = (v: string, max: number) => v.replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const yes = (v: string) => /^(yes|true|1|y)$/i.test(v.trim());
const no = (v: string) => /^(no|false|0|n)$/i.test(v.trim());

/** "1,234.50", "1.234,50", "€ 12,5" → "1234.50". Anything unclear is returned as it was, so the planner refuses it. */
export function normalizeMoney(v: string): string {
  const s = v.replace(/[\s\u00A0]/g, '').replace(/^[€$£]|[€$£]$/g, '');
  if (/^\d+([.,]\d{1,2})?$/.test(s)) return s.replace(',', '.');
  if (/^\d{1,3}(,\d{3})+\.\d{1,2}$|^\d{1,3}(,\d{3}){2,}$/.test(s)) return s.replace(/,/g, '');
  if (/^\d{1,3}(\.\d{3})+,\d{1,2}$|^\d{1,3}(\.\d{3}){2,}$/.test(s)) return s.replace(/\./g, '').replace(',', '.');
  return v;
}

/** A product URL name from the file's handle (or title); deterministic, so a re-import finds the same product. */
export function toSlug(text: string): string {
  const s = text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 75).replace(/-+$/, '');
  if (!s) return '';
  return isValidSlug(s) ? s : `${s}-item`;
}

// ── Products ────────────────────────────────────────────────────────────
export interface SourceProduct { line: number; slug: string; handle: string; rows: string[][]; problem: string }

export function readProducts(table: Table, map: Mapping): SourceProduct[] {
  const get = getter(map);
  const groups = new Map<string, SourceProduct>();
  let last = '';
  for (const { cells, line } of table.rows) {
    const handle = get(cells, 'handle') || get(cells, 'title') || (map.handle === undefined ? last : '');
    if (!handle) { groups.set(`line ${line}`, { line, slug: '', handle: '', rows: [cells], problem: 'No URL name and no title.' }); continue; }
    last = handle;
    const g = groups.get(handle);
    if (g) g.rows.push(cells);
    else groups.set(handle, { line, handle, slug: toSlug(handle), rows: [cells], problem: '' });
  }
  const taken = new Map<string, number>();
  for (const g of groups.values()) {
    if (g.problem) continue;
    if (!g.slug) g.problem = 'The URL name has no letters or digits the shop can use.';
    else if (taken.has(g.slug)) g.problem = `Would get the same address /shop/${g.slug} as line ${taken.get(g.slug)}.`;
    else taken.set(g.slug, g.line);
  }
  return [...groups.values()];
}

export interface ProductChoices { update: boolean; publish: boolean; setStock: boolean }
export interface ImageWanted { url: string; variants: string[][] }
export interface ProductItem {
  line: number;
  slug: string;
  handle: string;
  name: string;
  action: 'create' | 'update' | 'skip';
  /** Why it is skipped. */
  reason: string;
  notes: string[];
  variants: number;
  plan: Plan | null;
  images: ImageWanted[];
}

/** True when the planned update would change nothing, so importing the same file twice writes nothing. */
function unchanged(p: PlannedProduct, old: Product, stock: Record<string, number>): boolean {
  const same = (a: unknown, b: unknown) => a === undefined || JSON.stringify(a) === JSON.stringify(b);
  const pairs: [unknown, unknown][] = [
    [p.name, old.name], [p.priceCents, old.priceCents], [p.description, old.description], [p.status, old.status], [p.productType, old.productType],
    [p.tags, old.tags], [p.weightG, old.weightG], [p.seoTitle, old.seoTitle], [p.seoDescription, old.seoDescription], [p.vendor, old.vendor],
    [p.compareAtCents, old.compareAtCents], [p.costCents, old.costCents], [p.barcode, old.barcode],
  ];
  if (!pairs.every(([a, b]) => same(a, b))) return false;
  if (p.qty !== null && p.qty !== stock[old.slug]) return false;
  if (p.options === null) return true;
  if (JSON.stringify(p.options) !== JSON.stringify(old.options) || p.removedVariants || (p.variants?.length ?? 0) !== old.variants.length) return false;
  return (p.variants ?? []).every((v, i) => {
    const o = old.variants[i];
    return v.id === o.id && v.priceCents === o.priceCents && v.sku === o.sku && same(v.compareAtCents, o.compareAtCents) && same(v.barcode, o.barcode) && same(v.costCents, o.costCents)
      && (v.qty === null || v.qty === stock[o.key]);
  });
}

export function planProduct(src: SourceProduct, map: Mapping, existing: ReadonlyMap<string, Product>, stock: Record<string, number>, choices: ProductChoices): ProductItem {
  const get = getter(map);
  const first = src.rows[0];
  const old = existing.get(src.slug) ?? null;
  const item: ProductItem = { line: src.line, slug: src.slug, handle: src.handle, name: oneLine(get(first, 'title'), 120) || old?.name || src.slug, action: 'skip', reason: src.problem, notes: [], variants: 0, plan: null, images: [] };
  const note = (n: string) => { if (!item.notes.includes(n)) item.notes.push(n); };
  if (item.reason) return item;
  if (old && !choices.update) { item.reason = 'Already in the shop.'; return item; }
  if (yes(get(first, 'gift_card'))) { item.reason = 'Gift cards can’t be imported.'; return item; }

  // ── Options and variant rows ──
  let names = [1, 2, 3].map((n) => get(first, `option${n}_name`)).filter(Boolean);
  const valuesOf = (r: string[]) => names.map((_, i) => get(r, `option${i + 1}_value`));
  // How the other shop writes "no options".
  if (names.length === 1 && /^(title|default title)$/i.test(names[0]) && src.rows.every((r) => /^(default title|title)?$/i.test(get(r, 'option1_value')))) names = [];
  // Rows that only carry an extra picture are not variants.
  const rows = names.length ? src.rows.filter((r) => valuesOf(r).some(Boolean) || get(r, 'price') || get(r, 'sku')) : [first];
  item.variants = names.length ? rows.length : 0;
  if (!names.length && src.rows.some((r, i) => i > 0 && (get(r, 'price') || get(r, 'sku')))) { item.reason = 'It has more than one variant row but no option names.'; return item; }

  // ── The Bitpify file for this one product. Empty columns are left out, so an update never clears a field. ──
  const head: Record<string, string> = { handle: src.slug };
  const set = (k: string, v: string) => { if (v !== '') head[k] = v; };
  if (get(first, 'title').length > 120) note('The title was cut to 120 characters.');
  set('title', oneLine(get(first, 'title'), 120));
  if (get(first, 'description')) {
    const d = htmlToMarkdown(get(first, 'description'));
    if (d.droppedImages) note('Pictures inside the description were left out.');
    if (d.droppedActive) note('Scripts, frames or media inside the description were left out.');
    if (d.markdown.length > 5000) note('The description was cut to 5,000 characters.');
    set('description', d.markdown.slice(0, 5000).trim());
  }
  set('vendor', oneLine(get(first, 'vendor'), 60));
  set('type', oneLine(get(first, 'type'), 60));
  set('tags', get(first, 'tags'));
  set('seo_title', get(first, 'seo_title'));
  set('seo_description', get(first, 'seo_description'));
  if (!old) {
    const status = get(first, 'status').toLowerCase();
    if (status === 'archived') head.status = 'archived';
    else if (choices.publish && (status === 'active' || (!status && yes(get(first, 'published')))) && !no(get(first, 'published'))) head.status = 'active';
    else head.status = 'draft';
  }
  const weight = (r: string[]) => { const w = get(r, 'weight_g').replace(/\.0+$/, ''); return /^\d{1,8}$/.test(w) ? w : ''; };
  set('weight_g', weight(first));
  if (rows.some((r) => weight(r) !== weight(rows[0]))) note('Variants have different weights; the first one is used for all.');

  const oldTuples = new Set((old?.variants ?? []).map((v) => JSON.stringify(v.options)));
  let untracked = false;
  const quantity = (r: string[]) => {
    const q = get(r, 'quantity').replace(/\.0+$/, '');
    if (map.tracker !== undefined && !get(r, 'tracker')) { untracked = true; return ''; }
    if (/^-\d+$/.test(q)) { note('Negative stock was imported as 0.'); return '0'; }
    return q;
  };
  const variantRow = (r: string[], values: string[]) => {
    const price = normalizeMoney(get(r, 'price'));
    let compare = normalizeMoney(get(r, 'compare_at'));
    const base = price || normalizeMoney(get(first, 'price'));
    if (compare && Number.isFinite(Number(compare)) && Number(compare) <= Number(base)) {
      if (Number(compare) > 0) note('A compare-at price that was not higher than the price was left out.');
      compare = '';
    }
    const known = old && (names.length ? oldTuples.has(JSON.stringify(values)) : true);
    if (/^(continue|true|yes)$/i.test(get(r, 'oversell'))) note('“Sell when out of stock” is not carried over: set a backorder date on the product.');
    const cells: Record<string, string> = { price, compare_at_price: compare, barcode: get(r, 'barcode').split(/[,;|]/)[0].trim(), quantity: known && !choices.setStock ? '' : quantity(r) };
    if (names.length) cells.sku = get(r, 'sku');
    else if (get(r, 'sku')) note('A SKU is only kept on products with options.');
    return cells;
  };
  const lines: Record<string, string>[] = names.length
    ? rows.map((r, i) => {
      const values = valuesOf(r).map((v) => v.replace(/\s+/g, ' '));
      return { ...(i === 0 ? head : { handle: src.slug }), ...variantRow(r, values), ...Object.fromEntries(names.flatMap((n, k) => [[`option${k + 1}_name`, n], [`option${k + 1}_value`, values[k]]])) };
    })
    : [{ ...head, ...variantRow(first, []) }];
  const cost = normalizeMoney(get(first, 'cost'));
  if (cost) lines[0].cost_per_item = cost;
  // A variant that costs something else than the first keeps its own cost.
  if (names.length) rows.forEach((r, i) => { const own = normalizeMoney(get(r, 'cost')); if (own && own !== cost) lines[i].variant_cost = own; });
  if (untracked) note('Stock is not tracked for this product in the file, so it starts at 0.');

  // A column that is empty on every row is left out. Within a column that is there, an update must not clear
  // another variant's value, so an empty compare-at, barcode or SKU cell takes what the variant already has.
  const columns = [...new Set(lines.flatMap((l) => Object.keys(l).filter((k) => l[k] !== '')))];
  if (old) {
    lines.forEach((l, i) => {
      const v = names.length ? old.variants.find((x) => JSON.stringify(x.options) === JSON.stringify(valuesOf(rows[i]))) : old;
      if (!v) return;
      if (columns.includes('compare_at_price') && !l.compare_at_price && v.compareAtCents != null && v.compareAtCents > Number(l.price) * 100) l.compare_at_price = (v.compareAtCents / 100).toFixed(2);
      if (columns.includes('barcode') && !l.barcode) l.barcode = v.barcode;
      if (columns.includes('sku') && !l.sku && 'sku' in v) l.sku = v.sku;
      if (columns.includes('variant_cost') && !l.variant_cost && names.length && v.costCents != null) l.variant_cost = (v.costCents / 100).toFixed(2);
    });
  }
  const csv = [csvLine(columns), ...lines.map((l) => csvLine(columns.map((c) => l[c] ?? '')))].join('\n');
  const plan = planImport(csv, existing, () => false);
  if (plan.errors.length || !plan.products.length) { item.reason = [...new Set(plan.errors.map((e) => e.message))].slice(0, 3).join(' ') || 'Nothing to import.'; return item; }

  // ── Images ──
  const found = new Map<string, { at: number; variants: string[][] }>();
  const add = (url: string, at: number, values?: string[]) => {
    if (!url) return;
    if (!/^https:\/\//i.test(url) || url.length > 2000) { note('An image whose address is not https:// was left out.'); return; }
    const g = found.get(url) ?? { at, variants: [] };
    g.at = Math.min(g.at, at);
    if (values?.length) g.variants.push(values);
    found.set(url, g);
  };
  src.rows.forEach((r, i) => add(get(r, 'image'), Number(get(r, 'image_position')) || 1000 + i));
  if (names.length) rows.forEach((r, i) => add(get(r, 'variant_image'), 2000 + i, valuesOf(r).map((v) => v.replace(/\s+/g, ' '))));
  const images = [...found].sort((a, b) => a[1].at - b[1].at).map(([url, g]) => ({ url, variants: g.variants }));
  if (images.length > MAX_IMAGES) note(`Only the first ${MAX_IMAGES} of ${images.length} images are copied.`);
  item.images = images.slice(0, MAX_IMAGES);
  // Pictures a product already has are not added to: the file's would likely be the same ones again.
  if (old?.images.length && item.images.length) { item.images = []; note('The product has images, so none are added.'); }

  const p = plan.products[0];
  if (old && unchanged(p, old, stock)) { item.reason = 'Already in the shop, and nothing differs.'; return item; }
  if (p.removedVariants) note(`${p.removedVariants} variant(s) not in the file are removed.`);
  item.plan = plan;
  item.action = old ? 'update' : 'create';
  return item;
}

// ── Customers ───────────────────────────────────────────────────────────
export interface SourceCustomer {
  line: number;
  email: string;
  firstName: string;
  lastName: string;
  phone: string;
  address: { name: string; phone: string; country: string; city: string; address: string; postal_code: string } | null;
  tags: string;
  note: string;
  consent: boolean;
  /** Why the row is skipped. */
  problem: string;
}

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;

export function readCustomers(table: Table, map: Mapping): SourceCustomer[] {
  const get = getter(map);
  const seen = new Map<string, number>();
  return table.rows.map(({ cells, line }) => {
    const email = oneLine(get(cells, 'email'), 254).toLowerCase();
    let firstName = oneLine(get(cells, 'first_name'), 60);
    let lastName = oneLine(get(cells, 'last_name'), 60);
    if (!firstName && !lastName) {
      const [a = '', ...b] = oneLine(get(cells, 'name'), 120).split(' ');
      firstName = a.slice(0, 60);
      lastName = b.join(' ').slice(0, 60);
    }
    // Spreadsheets keep a leading apostrophe on numbers so they stay text.
    const tel = (f: string) => oneLine(get(cells, f).replace(/^'/, ''), 30);
    const phone = tel('phone') || tel('address_phone');
    const street = [get(cells, 'address1'), get(cells, 'address2'), get(cells, 'company')].map((x) => oneLine(x, 200)).filter(Boolean).join(', ').slice(0, 300);
    const city = oneLine([get(cells, 'city'), get(cells, 'province')].filter(Boolean).join(', '), 80);
    const rawCountry = oneLine(get(cells, 'country'), 80);
    const address = street && city && rawCountry
      ? { name: `${firstName} ${lastName}`.trim() || email, phone: tel('address_phone') || phone, country: countryCode(rawCountry) ?? rawCountry, city, address: street, postal_code: oneLine(get(cells, 'zip').replace(/^'/, ''), 20) }
      : null;
    let problem = '';
    if (!email) problem = 'No email address: an account needs one.';
    else if (!EMAIL.test(email)) problem = 'Not a valid email address.';
    else if (seen.has(email)) problem = `The same email as line ${seen.get(email)}.`;
    else seen.set(email, line);
    return {
      line, email, firstName, lastName, phone, address,
      tags: oneLine(get(cells, 'tags'), 200), note: get(cells, 'note').replace(/\r\n/g, '\n').slice(0, 2000),
      consent: /^(yes|true|subscribed)$/i.test(get(cells, 'consent')), problem,
    };
  });
}

// ── Redirects ───────────────────────────────────────────────────────────
/** An old shop path → where that thing lives here. */
export function mapOldPath(path: string): string {
  const p = normalizePath(path);
  let m = /^(?:\/collections\/[^/]+)?\/products\/([^/]+)$/.exec(p);
  if (m) { let h = m[1]; try { h = decodeURIComponent(h); } catch { /* as written */ } return `/shop/${toSlug(h) || m[1]}`; }
  m = /^\/products$/.exec(p);
  return m || p === '/collections/all' ? '/shop' : p;
}

export interface SourceRedirect { line: number; from: string; to: string }

/** A full address of this shop is read as its path. */
function toPath(v: string, shopHost: string): string {
  if (!/^https?:\/\//i.test(v)) return v;
  try { const u = new URL(v); return u.hostname === shopHost ? u.pathname + u.search + u.hash : v; } catch { return v; }
}

export function readRedirects(table: Table, map: Mapping, shopHost: string): SourceRedirect[] {
  const get = getter(map);
  return table.rows.map(({ cells, line }) => {
    let from = get(cells, 'from');
    // The old address may be written in full; only its path is ever matched.
    if (/^https?:\/\//i.test(from)) { try { from = new URL(from).pathname; } catch { /* refused below */ } }
    // Requests are matched by their decoded path.
    try { from = decodeURI(from); } catch { /* kept as written */ }
    return { line, from, to: toPath(get(cells, 'to'), shopHost) };
  });
}

export interface RedirectItem { line: number; from: string; to: string; action: 'create' | 'skip'; reason: string }

/** Paths that are always a page of the shop. */
const ALWAYS_LIVE = /^\/(shop|shop\/(cart|checkout|order\/.*)|collections|collections\/all|search|contact|pay-with-bitcoin|password|robots\.txt|sitemap\.xml|health)$|^\/(policies|css|email|reviews|ucp|feeds|\.well-known)(\/|$)/;

const pathOf = (to: string) => normalizePath(to.split(/[?#]/)[0]);

/**
 * `existing` is the shop's redirects (from → to), `live` answers whether a path is a page today. A redirect is
 * only ever added, never changed, and only to a path of this shop.
 */
export function planRedirects(list: readonly SourceRedirect[], existing: ReadonlyMap<string, string>, live: (path: string) => boolean, max: number): RedirectItem[] {
  const all = new Map(existing);
  return list.map(({ line, from, to }) => {
    const item: RedirectItem = { line, from, to, action: 'skip', reason: '' };
    const skip = (reason: string) => ({ ...item, reason });
    if (/^https?:|^\/\/|^[a-z][a-z0-9+.-]*:/i.test(to)) return skip('Points to another site. Add it by hand under Redirects if you mean it.');
    const target = to.startsWith('/') && !/^\/[/\\]/.test(to) ? mapOldPath(pathOf(to)) + to.slice(to.split(/[?#]/)[0].length) : to;
    const v = validateRedirect({ from, to: target, status: '301' });
    if (!v.ok) return skip(v.error);
    Object.assign(item, { from: v.from, to: v.to });
    if (all.has(v.from)) return skip(all.get(v.from) === v.to ? 'Already there.' : `Already redirects to ${all.get(v.from)!.slice(0, 80)}; left as it is.`);
    if (ALWAYS_LIVE.test(v.from) || live(v.from)) return skip('A page of this shop already lives at the old address.');
    for (let next = pathOf(v.to), hops = 0; ; hops++) {
      if (next === v.from || hops > 50) return skip('Would send visitors in a circle.');
      const step = all.get(next);
      if (!step?.startsWith('/')) break;
      next = pathOf(step);
    }
    if (all.size >= max) return skip(`The shop keeps at most ${max} redirects.`);
    all.set(v.from, v.to);
    return { ...item, action: 'create' };
  });
}

/** The redirect an imported product needs: from the other shop's product address to this one's. */
export const productRedirect = (src: Pick<SourceProduct, 'line' | 'handle' | 'slug'>): SourceRedirect | null => (
  /^[^/?#\s]{1,180}$/.test(src.handle) ? { line: src.line, from: `/products/${src.handle}`, to: `/shop/${src.slug}` } : null
);
