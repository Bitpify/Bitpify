// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * The database side of Admin → Import: what is already there, and writing one step of a large file. A step is a
 * slice [offset, offset + size) of the file's records in file order, so it can be repeated: what an earlier step
 * (or an earlier import of the same file) wrote is found and skipped. Customer data is stored sealed (lib/pii.ts).
 */
import { loadProducts, type Product } from '../core/catalog.ts';
import { applyPlan } from '../core/productCsv.ts';
import { MAX_REDIRECTS } from '../core/redirects.ts';
import { readAllStock } from '../core/stock.ts';
import {
  planProduct, planRedirects, productRedirect,
  type Mapping, type ProductChoices, type ProductItem, type RedirectItem, type SourceCustomer, type SourceProduct, type SourceRedirect,
} from '../core/shopImport.ts';
import { newId, randomToken } from './crypto.ts';
import { queueImages } from './importImages.ts';
import { eidx, openCustomer, openNote, sealAddress, sealCustomer, sealNote, sealSubscriber } from './pii.ts';
import type { Customer } from '../types';

export const STEP = { products: 10, customers: 50, redirects: 100 } as const;

/** Rows matching a list of any length: one JSON parameter, so D1's 100-parameter limit is never reached. */
const inList = async <T>(db: D1Database, sql: string, values: readonly string[]) => (await db.prepare(sql).bind(JSON.stringify(values)).all<T>()).results;

// ── Products ────────────────────────────────────────────────────────────
export async function productContext(db: D1Database) {
  const [products, stock] = await Promise.all([loadProducts(db), readAllStock(db)]);
  return { existing: new Map<string, Product>(products.map((p) => [p.slug, p])), stock };
}

export async function previewProducts(db: D1Database, sources: readonly SourceProduct[], map: Mapping, choices: ProductChoices): Promise<ProductItem[]> {
  const { existing, stock } = await productContext(db);
  return sources.map((s) => planProduct(s, map, existing, stock, choices));
}

export interface ProductStep { created: number; updated: number; skipped: number; failed: string[]; redirects: number }

export async function applyProducts(db: D1Database, sources: readonly SourceProduct[], map: Mapping, choices: ProductChoices & { redirects: boolean }, offset: number, by: string, size: number = STEP.products): Promise<ProductStep> {
  const out: ProductStep = { created: 0, updated: 0, skipped: 0, failed: [], redirects: 0 };
  const { existing, stock } = await productContext(db);
  const wanted: SourceRedirect[] = [];
  for (const src of sources.slice(offset, offset + size)) {
    const item = planProduct(src, map, existing, stock, choices);
    let there = !!existing.get(src.slug) && !src.problem;
    if (!item.plan) out.skipped++;
    else {
      // Queued first: if this request dies, the rows are there for the product, and are dropped if it never appears.
      await queueImages(db, item.slug, item.images);
      const res = await applyPlan(db, item.plan, existing, stock);
      out.created += res.created;
      out.updated += res.updated;
      if (res.failed.length) out.failed.push(`${item.slug}: ${res.failed[0].message}`);
      else there = true;
      if (res.stockConflicts.length) out.failed.push(`${item.slug}: quantity not changed, a checkout changed it meanwhile`);
    }
    const redirect = there && choices.redirects ? productRedirect(src) : null;
    if (redirect) wanted.push(redirect);
  }
  if (wanted.length) out.redirects = await applyRedirects(db, await previewRedirects(db, wanted), by);
  return out;
}

// ── Redirects ───────────────────────────────────────────────────────────
/** Which of the old addresses are pages of the shop today. */
async function livePaths(db: D1Database): Promise<Set<string>> {
  const [p, c, pages, blogs, posts] = await db.batch<{ path: string }>([
    db.prepare("SELECT '/shop/' || slug AS path FROM products"),
    db.prepare("SELECT '/collections/' || handle AS path FROM collections"),
    db.prepare("SELECT '/pages/' || handle AS path FROM pages"),
    db.prepare("SELECT '/blogs/' || handle AS path FROM blogs"),
    db.prepare("SELECT '/blogs/' || b.handle || '/' || a.handle AS path FROM articles a JOIN blogs b ON b.handle = a.blog"),
  ]);
  return new Set([p, c, pages, blogs, posts].flatMap((r) => r.results.map((x) => x.path)));
}

export async function previewRedirects(db: D1Database, list: readonly SourceRedirect[]): Promise<RedirectItem[]> {
  const rows = (await db.prepare('SELECT from_path, to_url FROM redirects').all<{ from_path: string; to_url: string }>()).results;
  const live = await livePaths(db);
  return planRedirects(list, new Map(rows.map((r) => [r.from_path, r.to_url])), (path) => live.has(path), MAX_REDIRECTS);
}

export async function applyRedirects(db: D1Database, items: readonly RedirectItem[], by: string, now = Date.now()): Promise<number> {
  const add = items.filter((i) => i.action === 'create');
  if (!add.length) return 0;
  const res = await db.batch(add.map((i) => db.prepare('INSERT OR IGNORE INTO redirects (from_path, to_url, status, created_at, created_by) VALUES (?1, ?2, 301, ?3, ?4)').bind(i.from, i.to, now, by)));
  return res.reduce((n, r) => n + (r.meta.changes ?? 0), 0);
}

// ── Customers ───────────────────────────────────────────────────────────
export interface CustomerChoices { update: boolean; subscribe: boolean }
export interface CustomerItem {
  src: SourceCustomer;
  action: 'create' | 'update' | 'skip';
  reason: string;
  subscribe: boolean;
  /** What an update or create writes. */
  account?: { id: string; first_name: string; last_name: string; phone: string };
  note?: { note: string; tags: string };
  address: boolean;
}

/** A large preview only needs the counts, so it skips opening sealed records unless an update is asked for. */
export async function planCustomers(db: D1Database, sources: readonly SourceCustomer[], choices: CustomerChoices): Promise<{ key: string; item: CustomerItem }[]> {
  const list: { key: string; src: SourceCustomer }[] = [];
  for (const src of sources) list.push({ src, key: src.problem ? '' : await eidx(src.email) });
  const keys = list.map((x) => x.key).filter(Boolean);
  const accounts = new Map((await inList<Customer & { pii: string | null }>(db, 'SELECT * FROM cms_customers WHERE email IN (SELECT value FROM json_each(?1))', keys)).map((r) => [r.email, r]));
  const subscribers = new Set((await inList<{ email: string }>(db, 'SELECT email FROM cms_subscribers WHERE email IN (SELECT value FROM json_each(?1))', keys)).map((r) => r.email));
  const notes = new Map((await inList<{ email: string; note: string; tags: string; pii: string | null }>(db, 'SELECT * FROM cms_customer_notes WHERE email IN (SELECT value FROM json_each(?1))', keys)).map((r) => [r.email, r]));
  const withAddress = new Set((await inList<{ customer_id: string }>(db, 'SELECT DISTINCT customer_id FROM cms_addresses WHERE customer_id IN (SELECT value FROM json_each(?1))', [...accounts.values()].map((a) => a.id))).map((r) => r.customer_id));

  const out: { key: string; item: CustomerItem }[] = [];
  for (const { key, src } of list) {
    const item: CustomerItem = { src, action: 'skip', reason: src.problem, subscribe: false, address: false };
    out.push({ key, item });
    if (src.problem) continue;
    const row = accounts.get(key);
    const subscribe = choices.subscribe && src.consent && !subscribers.has(key);
    if (!row) {
      const note = !notes.has(key) && (src.tags || src.note) ? { note: src.note, tags: src.tags } : undefined;
      Object.assign(item, { action: 'create', subscribe, note, address: !!src.address, account: { id: '', first_name: src.firstName, last_name: src.lastName, phone: src.phone } });
      continue;
    }
    if (!choices.update) { item.reason = 'Already has an account.'; continue; }
    const cu = (await openCustomer(row))!;
    const account = { id: cu.id, first_name: src.firstName || cu.first_name, last_name: src.lastName || cu.last_name, phone: src.phone || cu.phone };
    const changed = account.first_name !== cu.first_name || account.last_name !== cu.last_name || account.phone !== cu.phone;
    const old = (await openNote(notes.get(key) ?? null)) ?? { note: '', tags: '' };
    const tags = [...new Set(`${old.tags},${src.tags}`.split(',').map((t) => t.trim()).filter(Boolean))].join(', ').slice(0, 200);
    // Staff notes are added to, never replaced.
    const note = !src.note || old.note.includes(src.note) ? old.note : [old.note, src.note].filter(Boolean).join('\n').slice(0, 2000);
    const noteChanged = (!!src.tags && tags !== old.tags) || note !== old.note;
    const address = !!src.address && !withAddress.has(cu.id);
    if (!changed && !noteChanged && !address && !subscribe) { item.reason = 'Already has an account, and nothing differs.'; continue; }
    Object.assign(item, { action: 'update', subscribe, address, account: changed ? account : { ...account, id: cu.id }, note: noteChanged ? { note, tags } : undefined });
  }
  return out;
}

export interface CustomerStep { created: number; updated: number; skipped: number; subscribed: number }

export async function applyCustomers(db: D1Database, sources: readonly SourceCustomer[], choices: CustomerChoices, offset: number, now = Date.now(), size: number = STEP.customers): Promise<CustomerStep> {
  const out: CustomerStep = { created: 0, updated: 0, skipped: 0, subscribed: 0 };
  for (const { key, item } of await planCustomers(db, sources.slice(offset, offset + size), choices)) {
    const { src, action } = item;
    if (action === 'skip') { out.skipped++; continue; }
    const stmts: D1PreparedStatement[] = [];
    const id = action === 'create' ? newId() : item.account!.id;
    const a = item.account!;
    const pii = await sealCustomer(id, { email: src.email, first_name: a.first_name, last_name: a.last_name, phone: a.phone });
    if (action === 'create') {
      // '!imported' never verifies as a password; the person sets one through "Forgot password".
      stmts.push(db.prepare("INSERT OR IGNORE INTO cms_customers(id, email, password_hash, first_name, last_name, created_at, updated_at, pii) VALUES (?,?,'!imported','','',?,?,?)")
        .bind(id, key, now, now, pii));
    } else {
      stmts.push(db.prepare("UPDATE cms_customers SET pii = ?, first_name = '', last_name = '', phone = '', updated_at = ? WHERE id = ?").bind(pii, now, id));
    }
    if (item.address && src.address) {
      const aid = newId();
      // Only if the account is there (a sign-up may have taken the email since the check) and has no address.
      stmts.push(db.prepare(
        `INSERT INTO cms_addresses(id, customer_id, name, phone, address, city, postal_code, country, is_default, created_at, pii)
         SELECT ?1, ?2, '', '', '', '', '', '', 1, ?3, ?4 WHERE EXISTS (SELECT 1 FROM cms_customers WHERE id = ?2) AND NOT EXISTS (SELECT 1 FROM cms_addresses WHERE customer_id = ?2)`,
      ).bind(aid, id, now, await sealAddress(aid, src.address)));
    }
    if (item.note) {
      stmts.push(db.prepare(
        `INSERT INTO cms_customer_notes(email, note, tags, updated_at, pii) VALUES (?, '', '', ?, ?)
         ON CONFLICT(email) DO ${action === 'update' ? "UPDATE SET note = '', tags = '', updated_at = excluded.updated_at, pii = excluded.pii" : 'NOTHING'}`,
      ).bind(key, now, await sealNote(key, item.note.note, item.note.tags)));
    }
    let subscribeAt = -1;
    if (item.subscribe) {
      // Never changes a record that is there: someone who unsubscribed stays unsubscribed. No email is sent.
      subscribeAt = stmts.length;
      stmts.push(db.prepare(
        "INSERT OR IGNORE INTO cms_subscribers(email, status, source, unsub_token, created_at, confirmed_at, updated_at, pii) VALUES (?, 'subscribed', 'import', ?, ?, ?, ?, ?)",
      ).bind(key, randomToken(18), now, now, now, await sealSubscriber(key, src.email)));
    }
    const res = await db.batch(stmts);
    if (!res[0].meta.changes) out.skipped++;
    else if (action === 'create') out.created++;
    else out.updated++;
    if (subscribeAt >= 0) out.subscribed += res[subscribeAt].meta.changes ?? 0;
  }
  return out;
}

