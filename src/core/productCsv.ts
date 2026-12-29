// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Products as CSV: export, and a two-step import (plan, then apply).
 *
 * One row per variant (one row for a product without options). The columns
 * follow Shopify's idea, with Bitpify's own fields:
 *
 *   handle, title, status, description, type, tags, specs, price, sku,
 *   quantity, weight_g, edition_size, position, images,
 *   option1_name, option1_value, option2_name, option2_value, option3_name, option3_value,
 *   backorder_date, seo_title, seo_description, preorder_note, vendor,
 *   compare_at_price, cost_per_item, barcode, kind, publish_at, deposit_percent,
 *   min_quantity, case_size, max_quantity, company_only (yes or no)
 *
 * `kind` is physical (shipped) or digital (downloads; core/digital.ts). Files
 * and license keys are added on the product page, never through the file.
 * Product-level cells are read from a product's first row; later rows of the
 * same handle only carry a variant (option values, price, sku, quantity).
 *
 * Import rules:
 * - A product is matched by `handle` (its URL name). New handles create a
 *   product (draft unless `status` says otherwise); existing ones are updated.
 * - Only the columns present in the file are applied. Within a present column
 *   an empty cell clears the field, except `title`, `price` and `status`,
 *   which keep the current value when empty.
 * - `quantity` sets the pieces available now, with the same guard as the Stock
 *   page: a count changed by a checkout in the meantime is reported, not overwritten.
 * - Without the `option1_name` column, variants are left as they are. With it,
 *   the file defines the product's options and variants; variants missing from
 *   the file are removed (a variant that orders refer to keeps a stock row at 0).
 * - `backorder_date` (YYYY-MM-DD, per variant row) keeps an item selling once its stock is used up
 *   (core/backorders.ts); empty turns that off.
 * - `images` takes site paths (/images/x.png) and uploaded photos (media:…)
 *   that exist, separated by `|`. Nothing is ever downloaded from a URL.
 * - The shop's custom fields for products are columns named `field:<key>` (core/customFields.ts), read from the
 *   product's first row and checked like the product form; an empty cell clears the field.
 * - Bundles (core/bundles.ts) are set up on the product page, not in the file. A bundle's `quantity` and `backorder_date`
 *   are left empty and ignored. A change that would break a bundle (its own or one containing the product) is refused.
 * - Nothing is written unless the whole file is valid: the plan lists every
 *   problem by line first.
 */
import { clearLevels } from './locations.ts';
import { canBackorder, fillStatement, isShipDate } from './backorders.ts';
import { IMAGE_REF_RE, isValidSlug, MAX_OPTION_VALUES, MAX_OPTIONS, MAX_VARIANTS, PRODUCT_STATUSES, type Product, type ProductOption, type ProductStatus } from './catalog.ts';
import { newVariantId, parseSpecs, parseTags } from './productFields.ts';
import { fieldInputValue, fieldStatements, parseFieldValue, type FieldDef } from './customFields.ts';
import { cleanBarcode } from './pricing.ts';
import { DEPOSIT_PCT_RANGE } from './deposits.ts';
import { settingError, type QuantitySetting } from './quantityRules.ts';
import { publishAtFor, scheduleError } from './schedule.ts';
import { fromTzInput, toTzInput } from './time.ts';
import type { ProductKind } from './digital.ts';

type D1Database = import('@cloudflare/workers-types').D1Database;
type D1PreparedStatement = import('@cloudflare/workers-types').D1PreparedStatement;

export const CSV_COLUMNS = [
  'handle', 'title', 'status', 'description', 'type', 'tags', 'specs', 'price', 'sku', 'quantity', 'weight_g', 'edition_size', 'position', 'images',
  'option1_name', 'option1_value', 'option2_name', 'option2_value', 'option3_name', 'option3_value',
  'backorder_date', 'seo_title', 'seo_description', 'preorder_note', 'vendor', 'compare_at_price', 'cost_per_item', 'barcode', 'kind', 'publish_at', 'deposit_percent', 'min_quantity', 'case_size', 'max_quantity', 'company_only', 'variant_cost',
] as const;
export const MAX_CSV_BYTES = 1_000_000;
export const MAX_CSV_ROWS = 2000;
export const MAX_CSV_PRODUCTS = 300;
export const MAX_IMAGES = 12;
const MAX_QTY = 100_000;

// ── CSV text ────────────────────────────────────────────────────────────
/** RFC 4180: quoted cells, doubled quotes, CRLF or LF, embedded newlines. Throws on an unterminated quote. `sep` is for files other programs wrote. */
export function parseCsv(input: string, sep: ',' | ';' | '\t' = ','): string[][] {
  const text = input.replace(/^﻿/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let started = false; // anything seen in this row (to keep a lone "" cell)
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
      else cell += ch;
    } else if (ch === '"' && cell === '') { quoted = true; started = true; }
    else if (ch === sep) { row.push(cell); cell = ''; started = true; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      if (started || cell !== '') { row.push(cell); rows.push(row); }
      row = []; cell = ''; started = false;
    } else { cell += ch; started = true; }
  }
  if (quoted) throw new Error('A quoted cell is never closed.');
  if (started || cell !== '') { row.push(cell); rows.push(row); }
  return rows;
}

/** One CSV line. Cells that a spreadsheet would run as a formula get a leading apostrophe. */
export function csvLine(cells: readonly (string | number | null | undefined)[]): string {
  return cells.map((v) => {
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }).join(',');
}
/** The inverse of the formula guard above. */
const unguard = (s: string) => s.replace(/^'(?=[=+\-@\t\r])/, '');

const money = (cents: number) => (cents / 100).toFixed(2);

export const fieldColumn = (f: Pick<FieldDef, 'key'>) => `field:${f.key}`;

// ── Export ──────────────────────────────────────────────────────────────
/** `cost: false` leaves the cost columns out, for staff who may not see what products cost: empty cells would clear the costs when the file is imported. */
export function exportCsv(products: readonly Product[], stock: Record<string, number>, opts: { cost?: boolean; fields?: readonly FieldDef[]; values?: ReadonlyMap<string, Record<string, string>>; backorder?: Record<string, string>; time?: (ms: number) => string } = {}): string {
  const time = opts.time ?? ((ms: number) => toTzInput(ms));
  const withCost = opts.cost !== false;
  const fields = opts.fields ?? [];
  const columns: string[] = [...CSV_COLUMNS.filter((c) => withCost || (c !== 'cost_per_item' && c !== 'variant_cost')), ...fields.map(fieldColumn)];
  const lines = [csvLine(columns)];
  for (const p of products) {
    const head = (extra: Record<string, string | number>): (string | number)[] => {
      const row: Record<string, string | number> = { handle: p.slug, ...extra };
      return columns.map((c) => row[c] ?? '');
    };
    const values = opts.values?.get(p.slug) ?? {};
    const product = {
      ...Object.fromEntries(fields.map((f) => [fieldColumn(f), fieldInputValue(f.type, values[f.key])])),
      title: p.name, status: p.status, description: p.description, type: p.productType, tags: p.tags.join(', '),
      specs: p.specs.map((s) => `${s.label}: ${s.value}`).join('\n'), weight_g: p.weightG ?? '', edition_size: p.mintage ?? '',
      position: p.sortKey, images: p.images.join('|'), seo_title: p.seoTitle, seo_description: p.seoDescription, preorder_note: p.preorderNote, vendor: p.vendor, kind: p.kind, publish_at: p.publishAt ? time(p.publishAt) : '', deposit_percent: p.depositPct || '', min_quantity: p.minQty > 1 ? p.minQty : '', case_size: p.qtyStep > 1 ? p.qtyStep : '', max_quantity: p.maxQty ?? '', company_only: p.companyOnly ? 'yes' : '',
      cost_per_item: p.costCents == null ? '' : money(p.costCents),
    };
    if (!p.variants.length) {
      lines.push(csvLine(head({ ...product, price: money(p.priceCents), compare_at_price: p.compareAtCents == null ? '' : money(p.compareAtCents), barcode: p.barcode, quantity: p.bundle ? '' : stock[p.slug] ?? 0, backorder_date: p.bundle ? '' : opts.backorder?.[p.slug] ?? '' })));
      continue;
    }
    p.variants.forEach((v, i) => {
      const opt: Record<string, string> = {};
      p.options.forEach((o, k) => { opt[`option${k + 1}_name`] = o.name; opt[`option${k + 1}_value`] = v.options[k] ?? ''; });
      lines.push(csvLine(head({ ...(i === 0 ? product : {}), price: money(v.priceCents), compare_at_price: v.compareAtCents == null ? '' : money(v.compareAtCents), barcode: v.barcode, sku: v.sku, variant_cost: v.costCents == null ? '' : money(v.costCents), quantity: stock[v.key] ?? 0, backorder_date: opts.backorder?.[v.key] ?? '', ...opt })));
    });
  }
  return lines.join('\r\n') + '\r\n';
}

// ── Plan ────────────────────────────────────────────────────────────────
export interface PlannedVariant { id: string | null; options: string[]; priceCents: number; sku: string; qty: number | null; compareAtCents?: number | null; barcode?: string; backorder?: string | null; /** Its own cost; null for the product's. Undefined = as it is. */ costCents?: number | null }
export interface PlannedProduct {
  slug: string;
  isNew: boolean;
  line: number;
  name?: string;
  priceCents?: number;
  status?: ProductStatus;
  /** When a draft goes live; null for no date. Undefined = as it is. */
  publishAt?: number | null;
  description?: string;
  productType?: string;
  tags?: string[];
  specs?: { label: string; value: string }[];
  weightG?: number | null;
  mintage?: number | null;
  sortKey?: number;
  images?: string[];
  seoTitle?: string;
  seoDescription?: string;
  preorderNote?: string;
  depositPct?: number;
  quantity?: QuantitySetting;
  companyOnly?: boolean;
  vendor?: string;
  kind?: ProductKind;
  compareAtCents?: number | null;
  costCents?: number | null;
  barcode?: string;
  /** Ship date of a product without variants (null turns backorder off); absent column = unchanged. */
  backorder?: string | null;
  /** Custom fields to save (null clears); only the field columns present in the file. */
  fields?: Record<string, string | null>;
  /** Pieces available, for a product without variants; null = leave. */
  qty: number | null;
  /** null = leave options and variants alone. */
  options: ProductOption[] | null;
  variants: PlannedVariant[] | null;
  removedVariants: number;
}
export interface Plan {
  products: PlannedProduct[];
  errors: { line: number; message: string }[];
  warnings: string[];
  created: number;
  updated: number;
  removedVariants: number;
}

export function planImport(text: string, existing: ReadonlyMap<string, Product>, mediaExists: (ref: string) => boolean, fieldDefs: readonly FieldDef[] = [], parseTime: (v: string) => number | null = (v) => fromTzInput(v)): Plan {
  const plan: Plan = { products: [], errors: [], warnings: [], created: 0, updated: 0, removedVariants: 0 };
  const err = (line: number, message: string) => { plan.errors.push({ line, message }); };
  if (new TextEncoder().encode(text).length > MAX_CSV_BYTES) { err(1, `The file is larger than ${MAX_CSV_BYTES / 1000} KB. Split it.`); return plan; }
  let rows: string[][];
  try { rows = parseCsv(text); } catch (e) { err(1, e instanceof Error ? e.message : 'Not a CSV file.'); return plan; }
  if (!rows.length) { err(1, 'The file is empty.'); return plan; }
  // `edition_size` is the column name; `mintage` is the old name and still accepted.
  const header = rows[0].map((h) => { const x = unguard(h).trim().toLowerCase(); return x === 'edition_size' ? 'mintage' : x; });
  const col = new Map<string, number>();
  header.forEach((h, i) => { if (h && !col.has(h)) col.set(h, i); });
  if (!col.has('handle')) { err(1, 'The first row must be the column names, including "handle".'); return plan; }
  const unknown = header.filter((h) => h && ![...CSV_COLUMNS, 'mintage', ...fieldDefs.map(fieldColumn)].includes(h));
  if (unknown.length) plan.warnings.push(`Ignored columns: ${[...new Set(unknown)].join(', ')}.`);
  const data = rows.slice(1).map((cells, i) => ({ cells, line: i + 2 })).filter((r) => r.cells.some((c) => c.trim() !== ''));
  if (!data.length) { err(1, 'There are no product rows.'); return plan; }
  if (data.length > MAX_CSV_ROWS) { err(1, `At most ${MAX_CSV_ROWS} rows per file (this has ${data.length}).`); return plan; }

  const has = (name: string) => col.has(name);
  const cellOf = (r: { cells: string[] }, name: string): string | undefined => {
    const i = col.get(name);
    return i === undefined ? undefined : unguard(r.cells[i] ?? '').trim();
  };
  const raw = (r: { cells: string[] }, name: string): string | undefined => {
    const i = col.get(name);
    return i === undefined ? undefined : unguard(r.cells[i] ?? '');
  };

  // Group rows by handle, keeping file order.
  const groups = new Map<string, typeof data>();
  for (const r of data) {
    const h = (cellOf(r, 'handle') ?? '').toLowerCase();
    if (!h) { err(r.line, 'The handle is empty.'); continue; }
    groups.set(h, [...(groups.get(h) ?? []), r]);
  }
  if (groups.size > MAX_CSV_PRODUCTS) { err(1, `At most ${MAX_CSV_PRODUCTS} products per file (this has ${groups.size}).`); return plan; }

  // The stock keys bundles hold, by their product (core/bundles.ts).
  const inBundles = new Map<string, string[]>();
  for (const b of existing.values()) {
    for (const i of b.bundle?.items ?? []) {
      const of = i.key.split(':')[0];
      inBundles.set(of, [...(inBundles.get(of) ?? []), i.key]);
    }
  }

  const parseInt0 = (s: string) => (/^\d+$/.test(s) ? Number(s) : NaN);
  const parsePrice = (s: string): number | null => {
    const t = s.replace(',', '.').replace(/^[€$£]\s*/, '');
    if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
    const c = Math.round(parseFloat(t) * 100);
    return c <= 100_000_000 ? c : null;
  };

  for (const [slug, rowsOf] of groups) {
    const first = rowsOf[0];
    const old = existing.get(slug) ?? null;
    // CSV prices are in the store currency; a product priced in BTC is edited on its own page.
    if (old?.priceUnit === 'btc') { err(first.line, `“${slug}” is priced in BTC. Edit it in Products, or leave it out of the file.`); continue; }
    const before = plan.errors.length;
    if (!isValidSlug(slug) && !old) { err(first.line, `“${slug}” is not a valid handle: lowercase letters, digits and single hyphens, up to 80 characters, and not a name the shop uses.`); continue; }

    const p: PlannedProduct = { slug, isNew: !old, line: first.line, qty: null, options: null, variants: null, removedVariants: 0 };

    // ── Product fields, from the first row ──
    const title = cellOf(first, 'title');
    if (has('title')) {
      if (title) { if (title.length > 120) err(first.line, 'The title is limited to 120 characters.'); else p.name = title.replace(/\s+/g, ' '); }
      else if (!old) err(first.line, 'A new product needs a title.');
    } else if (!old) err(first.line, 'A new product needs a title (add the "title" column).');

    const status = cellOf(first, 'status')?.toLowerCase();
    if (status) { if (PRODUCT_STATUSES.includes(status as ProductStatus)) p.status = status as ProductStatus; else err(first.line, `Status must be ${PRODUCT_STATUSES.join(', ')}.`); }
    else if (!old) p.status = 'draft';
    if (has('publish_at')) {
      const when = cellOf(first, 'publish_at');
      const goes = p.status ?? old?.status ?? 'draft';
      const at = when ? parseTime(when) : null;
      const wrong = at === null ? null : scheduleError(at);
      if (when && at === null) err(first.line, 'publish_at must be a date and time like 2027-03-31T09:00, or empty.');
      else if (wrong) err(first.line, `publish_at: ${wrong}`);
      else if (at !== null && goes !== 'draft') err(first.line, `publish_at is for a draft: this product is ${goes}. Set status to draft, or empty the cell.`);
      else p.publishAt = at;
    }

    if (has('description')) {
      const d = (raw(first, 'description') ?? '').replace(/\r\n/g, '\n').trim();
      if (d.length > 5000) err(first.line, 'The description is limited to 5,000 characters.'); else p.description = d;
    }
    if (has('type')) p.productType = (cellOf(first, 'type') ?? '').replace(/\s+/g, ' ').slice(0, 60);
    if (has('tags')) p.tags = parseTags(cellOf(first, 'tags') ?? '');
    if (has('specs')) {
      const s = parseSpecs(raw(first, 'specs') ?? '');
      if (!s) err(first.line, 'Specs: one “Label: value” per line, up to 20 lines.'); else p.specs = s;
    }
    if (has('weight_g')) {
      const w = cellOf(first, 'weight_g') ?? '';
      if (w === '') p.weightG = null;
      else { const n = parseInt0(w); if (!Number.isInteger(n) || n > 10_000_000) err(first.line, 'Weight must be whole grams, or empty.'); else p.weightG = n; }
    }
    if (has('mintage')) {
      const m = cellOf(first, 'mintage') ?? '';
      if (m === '') p.mintage = null;
      else { const n = parseInt0(m); if (!Number.isInteger(n) || n < 1 || n > 10_000_000) err(first.line, 'Edition size must be a whole number above 0, or empty.'); else p.mintage = n; }
    }
    if (has('seo_title')) p.seoTitle = (cellOf(first, 'seo_title') ?? '').replace(/\s+/g, ' ').slice(0, 70);
    if (has('seo_description')) p.seoDescription = (raw(first, 'seo_description') ?? '').replace(/\s+/g, ' ').trim().slice(0, 600);
    if (has('cost_per_item')) {
      const s = cellOf(first, 'cost_per_item') ?? '';
      if (s === '') p.costCents = null;
      else { const c = parsePrice(s); if (c === null) err(first.line, `“${s.slice(0, 20)}” is not a cost like 12.50.`); else p.costCents = c; }
    }
    if (has('vendor')) p.vendor = (cellOf(first, 'vendor') ?? '').replace(/\s+/g, ' ').slice(0, 60);
    if (has('kind')) {
      const k = (cellOf(first, 'kind') ?? '').toLowerCase();
      if (k === '' || k === 'physical') p.kind = 'physical';
      else if (k === 'digital') p.kind = 'digital';
      else err(first.line, `Kind is physical or digital, not “${k.slice(0, 20)}”.`);
    }
    if (has('preorder_note')) p.preorderNote = (cellOf(first, 'preorder_note') ?? '').replace(/\s+/g, ' ').slice(0, 120);
    if (has('deposit_percent')) {
      const s = cellOf(first, 'deposit_percent') ?? '', n = s === '' ? 0 : Number(s);
      if (!Number.isInteger(n) || n < 0 || n > DEPOSIT_PCT_RANGE[1]) err(first.line, `deposit_percent is a whole number from ${DEPOSIT_PCT_RANGE[0]} to ${DEPOSIT_PCT_RANGE[1]}, or empty.`);
      else if (n && !(p.preorderNote ?? old?.preorderNote)) err(first.line, 'deposit_percent is for pre-orders: fill in preorder_note too, or empty the cell.');
      else if (n && (p.kind ?? old?.kind ?? 'physical') !== 'physical') err(first.line, 'deposit_percent is for products that ship.');
      else p.depositPct = n;
    }
    if (has('company_only')) {
      const s = (cellOf(first, 'company_only') ?? '').toLowerCase();
      if (!['', 'yes', 'no'].includes(s)) err(first.line, `company_only is yes, no or empty, not “${s.slice(0, 20)}”.`); else p.companyOnly = s === 'yes';
    }
    if (has('min_quantity') || has('case_size') || has('max_quantity')) {
      const cell = (k: string, now: number | null) => { if (!has(k)) return now; const s = cellOf(first, k) ?? ''; return s === '' ? null : /^\d{1,6}$/.test(s) ? Number(s) : NaN; };
      const q: QuantitySetting = { minQty: cell('min_quantity', old?.minQty ?? null) ?? 1, qtyStep: cell('case_size', old?.qtyStep ?? null) ?? 1, maxQty: cell('max_quantity', old?.maxQty ?? null) };
      const wrong = settingError(q, { giftCard: old?.giftCard, licenseKeys: old?.licenseKeys });
      if (wrong) err(first.line, wrong); else p.quantity = q;
    }
    if (has('position')) {
      const s = cellOf(first, 'position') ?? '';
      if (s !== '') { const n = Number(s); if (!Number.isInteger(n) || Math.abs(n) > 100_000) err(first.line, 'Position must be a whole number.'); else p.sortKey = n; }
      else if (!old) p.sortKey = 0;
    } else if (!old) p.sortKey = 0;
    if (has('images')) {
      const refs = (cellOf(first, 'images') ?? '').split('|').map((x) => x.trim()).filter(Boolean);
      if (refs.length > MAX_IMAGES) err(first.line, `At most ${MAX_IMAGES} images per product.`);
      else {
        const bad = refs.find((x) => !IMAGE_REF_RE.test(x) || (x.startsWith('media:') && !mediaExists(x)));
        if (bad) err(first.line, `Image “${bad.slice(0, 60)}” is not a site path like /images/bar.png or an uploaded photo that exists. Photos are not downloaded from links; upload them on the product page.`);
        else p.images = [...new Set(refs)];
      }
    }

    // ── Custom fields ──
    for (const f of fieldDefs) {
      if (!has(fieldColumn(f))) continue;
      const r = parseFieldValue(f.type, raw(first, fieldColumn(f)) ?? '', f.content?.choices);
      if (!r.ok) err(first.line, `${fieldColumn(f)} ${r.error}.`);
      else (p.fields ??= {})[f.key] = r.value;
    }

    // ── Variants ──
    const optionsDefined = has('option1_name');
    const names = [1, 2, 3].map((n) => cellOf(first, `option${n}_name`) ?? '').filter(Boolean);
    const priceOf = (r: { cells: string[]; line: number }, fallback: number | undefined): number | undefined => {
      const s = cellOf(r, 'price') ?? '';
      if (s === '') return fallback;
      const c = parsePrice(s);
      if (c === null) { err(r.line, `“${s.slice(0, 20)}” is not a price like 59.00.`); return fallback; }
      return c;
    };
    /** Compare-at price of a row: undefined = column absent (leave), null = empty (clear). */
    const compareOf = (r: { cells: string[]; line: number }, price: number | undefined): number | null | undefined => {
      if (!has('compare_at_price')) return undefined;
      const s = cellOf(r, 'compare_at_price') ?? '';
      if (s === '') return null;
      const c = parsePrice(s);
      if (c === null) { err(r.line, `“${s.slice(0, 20)}” is not a compare-at price like 79.00.`); return undefined; }
      if (price !== undefined && c <= price) { err(r.line, 'Compare-at price must be higher than the price, or empty.'); return undefined; }
      return c;
    };
    const backorderOf = (r: { cells: string[]; line: number }): string | null | undefined => {
      if (!has('backorder_date')) return undefined;
      const s = (cellOf(r, 'backorder_date') ?? '').trim();
      if (s === '') return null;
      if (!isShipDate(s)) { err(r.line, `“${s.slice(0, 20)}” is not a date like 2027-03-31.`); return undefined; }
      return s;
    };
    const barcodeOf = (r: { cells: string[] }): string | undefined => (has('barcode') ? cleanBarcode(cellOf(r, 'barcode') ?? '') : undefined);
    const costOf = (r: { cells: string[]; line: number }): number | null | undefined => {
      if (!has('variant_cost')) return undefined;
      const s = cellOf(r, 'variant_cost') ?? '', c = s === '' ? null : parsePrice(s);
      if (s !== '' && c === null) err(r.line, `“${s.slice(0, 20)}” is not a cost like 12.50.`);
      return c;
    };
    const lineHasError = (line: number) => plan.errors.some((e) => e.line === line);
    const qtyOf = (r: { cells: string[]; line: number }): number | null => {
      const s = cellOf(r, 'quantity') ?? '';
      if (s === '') return null;
      const n = parseInt0(s);
      if (!Number.isInteger(n) || n > MAX_QTY) { err(r.line, `Quantity must be a whole number from 0 to ${MAX_QTY}.`); return null; }
      return n;
    };

    if (optionsDefined && names.length) {
      if (new Set(names.map((n) => n.toLowerCase())).size !== names.length) err(first.line, 'Two options have the same name.');
      if (names.some((n) => n.length > 40)) err(first.line, 'Option names are limited to 40 characters.');
      const base = priceOf(first, old?.priceCents);
      if (base === undefined) { if (!lineHasError(first.line)) err(first.line, 'A new product needs a price.'); } else p.priceCents = base;
      const seen = new Set<string>();
      const variants: PlannedVariant[] = [];
      const optionValues: string[][] = names.map(() => []);
      for (const r of rowsOf) {
        const values = names.map((_, i) => (cellOf(r, `option${i + 1}_value`) ?? '').replace(/\s+/g, ' '));
        if (values.some((v) => !v)) { err(r.line, 'Every variant row needs a value for each option.'); continue; }
        if (values.some((v) => v.length > 40)) { err(r.line, 'Option values are limited to 40 characters.'); continue; }
        const k = JSON.stringify(values.map((v) => v.toLowerCase()));
        if (seen.has(k)) { err(r.line, `The variant ${values.join(' / ')} appears twice.`); continue; }
        seen.add(k);
        const price = priceOf(r, base);
        values.forEach((v, i) => { if (!optionValues[i].includes(v)) optionValues[i].push(v); });
        variants.push({ id: null, options: values, priceCents: price ?? 0, sku: (cellOf(r, 'sku') ?? '').slice(0, 60), qty: qtyOf(r), compareAtCents: compareOf(r, price), barcode: barcodeOf(r), backorder: backorderOf(r), costCents: costOf(r) });
      }
      if (variants.length > MAX_VARIANTS) err(first.line, `At most ${MAX_VARIANTS} variants per product (this has ${variants.length}).`);
      if (names.length > MAX_OPTIONS) err(first.line, `At most ${MAX_OPTIONS} options.`);
      p.options = names.map((name, i) => ({ name, values: optionValues[i].slice(0, MAX_OPTION_VALUES) }));
      if (optionValues.some((v) => v.length > MAX_OPTION_VALUES)) err(first.line, `At most ${MAX_OPTION_VALUES} values per option.`);
      // Keep the ids of variants that already exist (same option values).
      const oldByTuple = new Map((old?.variants ?? []).map((v) => [JSON.stringify(v.options), v.id]));
      for (const v of variants) v.id = oldByTuple.get(JSON.stringify(v.options)) ?? null;
      const kept = new Set(variants.map((v) => v.id).filter(Boolean));
      p.removedVariants = (old?.variants ?? []).filter((v) => !kept.has(v.id)).length;
      p.variants = variants;
    } else {
      if (rowsOf.length > 1) err(rowsOf[1].line, `The handle “${slug}” is on more than one row, but its first row has no option. Give each variant row option values, or merge the rows.`);
      const price = priceOf(first, old?.priceCents);
      if (price === undefined) { if (!lineHasError(first.line)) err(first.line, has('price') ? 'A new product needs a price.' : 'A new product needs a price (add the "price" column).'); } else if (has('price') || !old) p.priceCents = price;
      p.qty = qtyOf(first);
      const bo = backorderOf(first);
      if (bo !== undefined) p.backorder = bo;
      const cmp = compareOf(first, price ?? old?.priceCents);
      if (cmp !== undefined) p.compareAtCents = cmp;
      const bc = barcodeOf(first);
      if (bc !== undefined) p.barcode = bc;
      if (optionsDefined) { p.options = []; p.variants = []; p.removedVariants = old?.variants.length ?? 0; }
      if (has('sku') && (cellOf(first, 'sku') ?? '') !== '') plan.warnings.push(`Line ${first.line}: “sku” is only used on variants, so it was ignored for ${slug}.`);
    }

    // Digital products and gift cards are never backordered (bundles: below).
    if (!canBackorder({ kind: p.kind ?? old?.kind ?? 'physical' })) {
      if (p.backorder || p.variants?.some((v) => v.backorder)) plan.warnings.push(`Line ${first.line}: “${slug}” is digital, which can’t be backordered, so its ship date was ignored.`);
      p.backorder = undefined;
      for (const v of p.variants ?? []) v.backorder = undefined;
    }

    // ── Bundles ──
    if (old?.bundle) {
      if (p.variants?.length) err(first.line, `“${slug}” is a bundle, so it can’t have options.`);
      if (p.kind === 'digital') err(first.line, `“${slug}” is a bundle, so it can’t be digital.`);
      if (p.qty !== null) plan.warnings.push(`Line ${first.line}: “${slug}” is a bundle and has no stock of its own, so its quantity was ignored.`);
      if (p.backorder) plan.warnings.push(`Line ${first.line}: “${slug}” is a bundle, which can’t be backordered, so its ship date was ignored.`);
      p.backorder = undefined;
      p.qty = null;
    }
    const used = inBundles.get(slug);
    if (used) {
      if (p.kind === 'digital' || p.preorderNote) err(first.line, `“${slug}” is part of a bundle, so it can’t be digital or a pre-order.`);
      if (p.variants) {
        const stays = new Set(p.variants.length ? p.variants.filter((v) => v.id).map((v) => `${slug}:${v.id}`) : [slug]);
        if (used.some((k) => !stays.has(k))) err(first.line, `“${slug}” is part of a bundle, and these rows would remove the item the bundle holds. Change the bundle first.`);
      }
    }

    if (plan.errors.length === before) {
      plan.products.push(p);
      if (p.isNew) plan.created++; else plan.updated++;
      plan.removedVariants += p.removedVariants;
    }
  }
  return plan;
}

// ── Apply ───────────────────────────────────────────────────────────────
export interface ApplyResult { created: number; updated: number; failed: { slug: string; message: string }[]; stockConflicts: string[] }

export async function applyPlan(db: D1Database, plan: Plan, existing: ReadonlyMap<string, Product>, stockBefore: Record<string, number>, now = Date.now()): Promise<ApplyResult> {
  const out: ApplyResult = { created: 0, updated: 0, failed: [], stockConflicts: [] };
  const iso = new Date(now).toISOString();
  for (const p of plan.products) {
    const old = existing.get(p.slug) ?? null;
    const stmts: D1PreparedStatement[] = [];
    /** Statement index → stock key, for the updates guarded by the value we read. */
    const guarded = new Map<number, string>();
    const setStock = (key: string, qty: number | null, known: boolean) => {
      if (known) {
        if (qty === null) return;
        const was = stockBefore[key];
        if (was === undefined) { stmts.push(db.prepare('INSERT OR IGNORE INTO stock (slug, qty) VALUES (?1, ?2)').bind(key, qty)); return; }
        if (was === qty) return;
        guarded.set(stmts.length, key);
        stmts.push(db.prepare('UPDATE stock SET qty = ?1, updated_at = ?2 WHERE slug = ?3 AND qty = ?4').bind(qty, iso, key, was));
      } else {
        stmts.push(db.prepare('INSERT OR IGNORE INTO stock (slug, qty) VALUES (?1, ?2)').bind(key, qty ?? 0));
      }
    };

    if (!old) {
      stmts.push(db.prepare(
        `INSERT INTO products (slug, name, price_cents, description, status, sort_key, mintage, weight_g, specs, images, created_at, updated_at, tags, product_type, options, seo_title, seo_description, preorder_note, vendor, compare_at_cents, cost_cents, barcode, kind, publish_at, deposit_pct, min_qty, qty_step, max_qty, company_only)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28)`,
      ).bind(p.slug, p.name ?? p.slug, p.priceCents ?? 0, p.description ?? '', p.status ?? 'draft', p.sortKey ?? 0, p.mintage ?? null, p.weightG ?? null,
        JSON.stringify(p.specs ?? []), JSON.stringify(p.images ?? []), now, JSON.stringify(p.tags ?? []), p.productType ?? '', JSON.stringify(p.options ?? []), p.seoTitle ?? '', p.seoDescription ?? '', p.preorderNote ?? '', p.vendor ?? '', p.compareAtCents ?? null, p.costCents ?? null, p.barcode ?? '', p.kind ?? 'physical', publishAtFor(p.status ?? 'draft', p.publishAt), p.depositPct ?? 0, p.quantity?.minQty ?? 1, p.quantity?.qtyStep ?? 1, p.quantity?.maxQty ?? null, p.companyOnly ? 1 : 0));
    } else {
      const sets: [string, unknown][] = [];
      if (p.name !== undefined) sets.push(['name', p.name]);
      if (p.priceCents !== undefined) sets.push(['price_cents', p.priceCents]);
      if (p.description !== undefined) sets.push(['description', p.description]);
      if (p.status !== undefined) sets.push(['status', p.status]);
      if (p.status !== undefined || p.publishAt !== undefined) sets.push(['publish_at', publishAtFor(p.status ?? old.status, p.publishAt, old)]);
      if (p.sortKey !== undefined) sets.push(['sort_key', p.sortKey]);
      if (p.mintage !== undefined) sets.push(['mintage', p.mintage]);
      if (p.weightG !== undefined) sets.push(['weight_g', p.weightG]);
      if (p.specs !== undefined) sets.push(['specs', JSON.stringify(p.specs)]);
      if (p.images !== undefined) sets.push(['images', JSON.stringify(p.images)]);
      if (p.tags !== undefined) sets.push(['tags', JSON.stringify(p.tags)]);
      if (p.productType !== undefined) sets.push(['product_type', p.productType]);
      if (p.seoTitle !== undefined) sets.push(['seo_title', p.seoTitle]);
      if (p.seoDescription !== undefined) sets.push(['seo_description', p.seoDescription]);
      if (p.preorderNote !== undefined) sets.push(['preorder_note', p.preorderNote]);
      if (p.depositPct !== undefined) sets.push(['deposit_pct', p.depositPct]);
      if (p.companyOnly !== undefined) sets.push(['company_only', p.companyOnly ? 1 : 0]);
      if (p.quantity) sets.push(['min_qty', p.quantity.minQty], ['qty_step', p.quantity.qtyStep], ['max_qty', p.quantity.maxQty]);
      if (p.vendor !== undefined) sets.push(['vendor', p.vendor]);
      if (p.kind !== undefined) sets.push(['kind', p.kind]);
      if (p.compareAtCents !== undefined) sets.push(['compare_at_cents', p.compareAtCents]);
      if (p.costCents !== undefined) sets.push(['cost_cents', p.costCents]);
      if (p.barcode !== undefined) sets.push(['barcode', p.barcode]);
      if (p.options !== null) sets.push(['options', JSON.stringify(p.options)]);
      sets.push(['updated_at', now]);
      stmts.push(db.prepare(`UPDATE products SET ${sets.map(([c], i) => `${c} = ?${i + 1}`).join(', ')} WHERE slug = ?${sets.length + 1}`).bind(...sets.map(([, v]) => v as never), p.slug));
    }

    // After the stock row is written (or made).
    const setBackorder = (key: string, date: string | null | undefined) => {
      if (date !== undefined) stmts.push(db.prepare('UPDATE stock SET backorder_date = ?1 WHERE slug = ?2').bind(date, key));
    };

    if (p.variants) {
      const keep = new Set<string>();
      p.variants.forEach((v, position) => {
        if (v.id && old?.variants.some((x) => x.id === v.id)) {
          keep.add(v.id);
          stmts.push(db.prepare('UPDATE product_variants SET position = ?1, price_cents = ?2, sku = ?3, compare_at_cents = CASE WHEN ?6 THEN ?7 ELSE compare_at_cents END, barcode = CASE WHEN ?8 THEN ?9 ELSE barcode END, cost_cents = CASE WHEN ?10 THEN ?11 ELSE cost_cents END WHERE product_slug = ?4 AND id = ?5')
            .bind(position, v.priceCents, v.sku, p.slug, v.id, v.compareAtCents !== undefined ? 1 : 0, v.compareAtCents ?? null, v.barcode !== undefined ? 1 : 0, v.barcode ?? '', v.costCents !== undefined ? 1 : 0, v.costCents ?? null));
          setStock(`${p.slug}:${v.id}`, v.qty, true);
          setBackorder(`${p.slug}:${v.id}`, v.backorder);
        } else {
          const id = newVariantId();
          stmts.push(db.prepare('INSERT INTO product_variants (product_slug, id, position, option1, option2, option3, price_cents, sku, compare_at_cents, barcode, cost_cents) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)')
            .bind(p.slug, id, position, v.options[0], v.options[1] ?? null, v.options[2] ?? null, v.priceCents, v.sku, v.compareAtCents ?? null, v.barcode ?? '', v.costCents ?? null));
          setStock(`${p.slug}:${id}`, v.qty, false);
          setBackorder(`${p.slug}:${id}`, v.backorder);
        }
      });
      for (const v of old?.variants ?? []) {
        if (keep.has(v.id)) continue;
        stmts.push(
          db.prepare('DELETE FROM product_variants WHERE product_slug = ?1 AND id = ?2').bind(p.slug, v.id),
          db.prepare('UPDATE stock SET qty = 0 WHERE slug = ?1').bind(v.key),
          clearLevels(db, v.key),
          db.prepare('DELETE FROM stock WHERE slug = ?1 AND NOT EXISTS (SELECT 1 FROM order_lines WHERE slug = ?1)').bind(v.key),
        );
      }
      if (!p.variants.length) setStock(p.slug, p.qty, !!old && stockBefore[p.slug] !== undefined);
    } else {
      setStock(p.slug, p.qty, !!old && stockBefore[p.slug] !== undefined);
    }
    setBackorder(p.slug, p.backorder);

    if (p.fields) stmts.push(...fieldStatements(db, 'product', p.slug, p.fields, now));

    // Last: imported stock goes to waiting backorders first.
    stmts.push(fillStatement(db, now));

    try {
      const res = await db.batch(stmts);
      // A guarded update that matched no row lost a race with a checkout.
      for (const [i, key] of guarded) if (!res[i].meta.changes) out.stockConflicts.push(key);
      if (p.isNew) out.created++; else out.updated++;
    } catch (e) {
      out.failed.push({ slug: p.slug, message: e instanceof Error && /UNIQUE|PRIMARY/i.test(e.message) ? 'Already exists.' : 'Could not be saved.' });
    }
  }
  return out;
}
