// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Online store content (migrations/0011_content.sql): pages, blogs and their
 * posts, and the store policies. Bodies are Markdown (core/markdown.ts).
 */
type D1Database = import('@cloudflare/workers-types').D1Database;
import { localize, localizeOne } from './translations.ts';

export type Page = { handle: string; title: string; body: string; status: 'published' | 'hidden'; seoTitle: string; seoDescription: string; template: string; createdAt: number; updatedAt: number };
export type Blog = { handle: string; title: string; createdAt: number };
export type Article = {
  id: number; blog: string; handle: string; title: string; body: string; excerpt: string; image: string | null; author: string; tags: string[];
  status: 'published' | 'hidden'; publishedAt: number | null; seoTitle: string; seoDescription: string; createdAt: number; updatedAt: number;
};

// On a storefront page in another language than the default, titles and text come back translated (core/translations.ts).
const byHandle = (x: { handle: string }) => x.handle;
const byId = (a: Article) => String(a.id);

/** Paths under /pages/ and /blogs/ that are not handles. */
export const RESERVED_HANDLES = new Set(['feed', 'tagged', 'new', 'all']);

const toPage = (r: any): Page => ({
  handle: r.handle, title: r.title, body: r.body, status: r.status, seoTitle: r.seo_title, seoDescription: r.seo_description, template: r.template ?? '', createdAt: r.created_at, updatedAt: r.updated_at,
});
const parseTags = (t: string) => { try { const v = JSON.parse(t); return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []; } catch { return []; } };
export const toArticle = (r: any): Article => ({
  id: r.id, blog: r.blog, handle: r.handle, title: r.title, body: r.body, excerpt: r.excerpt, image: r.image, author: r.author, tags: parseTags(r.tags),
  status: r.status, publishedAt: r.published_at, seoTitle: r.seo_title, seoDescription: r.seo_description, createdAt: r.created_at, updatedAt: r.updated_at,
});

export async function loadPages(db: D1Database, opts: { published?: boolean } = {}): Promise<Page[]> {
  const { results } = await db.prepare(`SELECT * FROM pages ${opts.published ? "WHERE status = 'published'" : ''} ORDER BY title COLLATE NOCASE`).all();
  return localize(db, 'page', (results ?? []).map(toPage), byHandle);
}
export async function getPage(db: D1Database, handle: string): Promise<Page | null> {
  const r = await db.prepare('SELECT * FROM pages WHERE handle = ?1').bind(handle).first();
  return localizeOne(db, 'page', r ? toPage(r) : null, byHandle);
}

export async function loadBlogs(db: D1Database): Promise<Blog[]> {
  const { results } = await db.prepare('SELECT * FROM blogs ORDER BY created_at, handle').all<any>();
  return localize(db, 'blog', (results ?? []).map((r): Blog => ({ handle: r.handle, title: r.title, createdAt: r.created_at })), byHandle);
}
export async function getBlog(db: D1Database, handle: string): Promise<Blog | null> {
  const r = await db.prepare('SELECT * FROM blogs WHERE handle = ?1').bind(handle).first<any>();
  return localizeOne<Blog>(db, 'blog', r ? { handle: r.handle, title: r.title, createdAt: r.created_at } : null, byHandle);
}

/** Live: published, with a publish date that has passed. */
export const isLive = (a: Pick<Article, 'status' | 'publishedAt'>, now = Date.now()) => a.status === 'published' && a.publishedAt !== null && a.publishedAt <= now;

/** Posts of a blog (or every blog), newest first. `live` keeps what shoppers can see. */
export async function loadArticles(db: D1Database, opts: { blog?: string; live?: boolean; tag?: string; limit?: number; offset?: number; now?: number } = {}): Promise<{ articles: Article[]; total: number }> {
  const where: string[] = [];
  const binds: unknown[] = [];
  if (opts.blog) { binds.push(opts.blog); where.push(`blog = ?${binds.length}`); }
  if (opts.live) { binds.push(opts.now ?? Date.now()); where.push(`status = 'published' AND published_at IS NOT NULL AND published_at <= ?${binds.length}`); }
  if (opts.tag) { binds.push(opts.tag.toLowerCase()); where.push(`EXISTS (SELECT 1 FROM json_each(articles.tags) WHERE value = ?${binds.length})`); }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const limit = Math.min(100, Math.max(1, opts.limit ?? 20));
  const [{ results }, count] = await Promise.all([
    db.prepare(`SELECT * FROM articles ${w} ORDER BY COALESCE(published_at, created_at) DESC, id DESC LIMIT ${limit} OFFSET ${Math.max(0, opts.offset ?? 0)}`).bind(...binds).all(),
    db.prepare(`SELECT COUNT(*) AS n FROM articles ${w}`).bind(...binds).first<{ n: number }>(),
  ]);
  return { articles: await localize(db, 'article', (results ?? []).map(toArticle), byId), total: count?.n ?? 0 };
}
export async function getArticle(db: D1Database, blog: string, handle: string): Promise<Article | null> {
  const r = await db.prepare('SELECT * FROM articles WHERE blog = ?1 AND handle = ?2').bind(blog, handle).first();
  return localizeOne(db, 'article', r ? toArticle(r) : null, byId);
}

// ── Policies (Shopify: Settings → Policies) ─────────────────────────────
export type PolicyKind = 'refund' | 'privacy' | 'terms' | 'shipping' | 'contact';
export const POLICIES: { kind: PolicyKind; path: string; title: string; hint: string }[] = [
  { kind: 'refund', path: 'refund-policy', title: 'Refund policy', hint: 'Returns, exchanges and how refunds are paid.' },
  { kind: 'privacy', path: 'privacy-policy', title: 'Privacy policy', hint: 'What you collect, why, and how long you keep it.' },
  { kind: 'terms', path: 'terms-of-service', title: 'Terms of service', hint: 'The terms of selling through this shop.' },
  { kind: 'shipping', path: 'shipping-policy', title: 'Shipping policy', hint: 'Where you ship, how long it takes, and what it costs.' },
  { kind: 'contact', path: 'contact-information', title: 'Contact information', hint: 'Business name, address and how to reach you. Required in some countries.' },
];
export const policyByPath = (path: string) => POLICIES.find((p) => p.path === path);

export type Policy = { kind: PolicyKind; path: string; title: string; body: string; updatedAt: number | null };

export async function loadPolicies(db: D1Database): Promise<Policy[]> {
  const { results } = await db.prepare('SELECT kind, body, updated_at FROM policies').all<{ kind: PolicyKind; body: string; updated_at: number }>();
  const by = new Map((results ?? []).map((r) => [r.kind, r]));
  const list = POLICIES.map((p) => ({ kind: p.kind, path: p.path, title: p.title, body: by.get(p.kind)?.body ?? '', updatedAt: by.get(p.kind)?.updated_at ?? null }));
  // A translation shows only where the policy has text in the default language: an empty policy stays unpublished.
  const shown = await localize(db, 'policy', list.filter((p) => p.body.trim()), (p) => p.kind);
  return list.map((p) => shown.find((x) => x.kind === p.kind) ?? p);
}
/** Paths and titles of the policies that have text: footer and checkout links. */
export async function policyLinks(db: D1Database): Promise<{ path: string; title: string }[]> {
  const { results } = await db.prepare("SELECT kind FROM policies WHERE length(trim(body)) > 0").all<{ kind: PolicyKind }>();
  const have = new Set((results ?? []).map((r) => r.kind));
  return POLICIES.filter((p) => have.has(p.kind)).map((p) => ({ path: `/policies/${p.path}`, title: p.title }));
}

/** Policies with text, for footers and the sitemap. */
export const publishedPolicies = async (db: D1Database) => (await loadPolicies(db)).filter((p) => p.body.trim());

/**
 * Starting points for each policy, filled with the shop's own facts. They are
 * templates to review, not legal advice.
 */
export function policyTemplate(kind: PolicyKind, f: { store: string; email: string; afterDeliveryDays: number; expiredInvoiceDays: number; invoiceHours: number }): string {
  switch (kind) {
    case 'refund':
      return `# Returns\n\nYou can return an unworn, undamaged item within **14 days** of delivery. Email ${f.email} with your order number before sending anything back.\n\n# Refunds\n\nWe pay refunds in bitcoin, to an address you give us, for the euro amount you paid. Network fees for the refund are on us.\n\n# Exceptions\n\n- Engraved or made-to-order items can't be returned unless they arrive damaged.\n- Return shipping is paid by the buyer unless the item was faulty.\n\n# Damaged or wrong items\n\nIf something arrives damaged or isn't what you ordered, email us within 7 days with photos and we'll make it right.`;
    case 'privacy':
      return `# What we collect\n\nTo ship your order we need your name, email, shipping address and phone number. We don't use advertising or tracking cookies.\n\nWe count visits without cookies and without storing IP addresses: each day a visitor is a one-way code that changes the next day, so visits can't be linked to you or across days.\n\n# How we protect it\n\n- Your details are encrypted before they are stored.\n- Our payment processor (BTCPay Server) receives only the order number and amount, never your name or address.\n- Payment is on-chain Bitcoin: we never see card or bank details.\n\n# How long we keep it\n\n${f.afterDeliveryDays > 0 ? `- Shipping details and email are erased **${f.afterDeliveryDays} days after delivery**.` : '- Shipping details and email are kept with the order for our records, for as long as the law requires us to keep them, then erased.'}\n- Order requests whose invoice ran out unpaid are erased after ${f.expiredInvoiceDays} days.\n- What the law requires us to keep for accounting (order numbers, amounts, dates) stays for as long as it requires, without your address.\n\n# Your rights\n\nYou can ask for a copy of your data, or for it to be erased, at any time: email ${f.email}.\n\n# Contact\n\n${f.store} — ${f.email}`;
    case 'terms':
      return `# Overview\n\nThese terms apply to every order placed with ${f.store}. By sending an order request you agree to them.\n\n# Orders and payment\n\n- An order request reserves the items; it is not yet a sale.\n- We confirm stock and email a Bitcoin invoice. The BTC amount is fixed for ${f.invoiceHours} hours.\n- The sale is complete once the invoice is paid and confirmed on-chain.\n\n# Prices\n\nPrices are in euros. The BTC amount on the invoice is what you pay; estimates on the site are only a guide.\n\n# Shipping and risk\n\nPieces are insured until delivery. See the [shipping policy](/policies/shipping-policy).\n\n# Returns\n\nSee the [refund policy](/policies/refund-policy).\n\n# Contact\n\n${f.email}`;
    case 'shipping':
      return `# Where we ship\n\n[List the countries you ship to.]\n\n# Costs\n\nShipping is quoted on the invoice, based on the destination and the items in the order.\n\n# Times\n\nOrders ship within [2 business days] of payment confirmation. You get a tracking number by email.\n\n# Customs\n\nOrders outside [your country] may be charged import duties and taxes by the destination country; these are paid by the buyer.`;
    case 'contact':
      return `**${f.store}**\n\n[Legal business name]\n[Street address]\n[Postal code, City, Country]\n\nEmail: ${f.email}\n[Phone]\n[Company or VAT number]`;
  }
}
