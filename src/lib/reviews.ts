// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Product reviews: D1 work. The rules are in core/reviews.ts.
 *
 *   shopper ──▶ /shop/<slug>/reviews (public form, Turnstile)  ─┐
 *   buyer   ──▶ /reviews/write/<order>/<slug>?t= (signed link) ─┼─▶ pending ──▶ staff approve / reject / reply
 *   request email N days after delivery (cron) ─────────────────┘        └─▶ approved: shown, counted, in structured data
 */
import type { Env, Settings } from '../types';
import { displayName, REVIEWS_PER_PAGE, reviewPath, reviewToken, type Rating, type Review, type ReviewInput, type ReviewStatus } from '../core/reviews';
import { keySlugSql } from '../core/catalog';
import { onSaleSql } from '../core/schedule';
import { randomId } from '../core/digital';
import { now } from './util';
import { emitEvent } from './webhooks';
import { htmlCacheBump } from '../core/htmlCacheVersion';

export const reviewsOn = (s: Pick<Settings, 'reviews_enabled'> | null | undefined) => !!s && Number(s.reviews_enabled) === 1;

/** A delivered order: shipped and marked delivered (by tracking, by staff, or at payment for downloads). */
const DELIVERED = "o.status = 'shipped' AND m.delivered_at IS NOT NULL";

// ── Reading ──────────────────────────────────────────────────────────────
export async function ratingOf(db: D1Database, slug: string): Promise<Rating | null> {
  const r = await db.prepare("SELECT AVG(rating) AS avg, COUNT(*) AS n FROM product_reviews WHERE product_slug = ?1 AND status = 'approved'").bind(slug).first<{ avg: number | null; n: number }>();
  return r && r.n > 0 ? { avg: r.avg ?? 0, count: r.n } : null;
}

/** Ratings of many products at once, for product cards. Only products with approved reviews appear. */
export async function ratingsFor(db: D1Database, slugs: string[]): Promise<Record<string, Rating>> {
  const out: Record<string, Rating> = {};
  const list = [...new Set(slugs)].slice(0, 500);
  for (let i = 0; i < list.length; i += 90) {
    const part = list.slice(i, i + 90);
    const { results } = await db.prepare(
      `SELECT product_slug AS slug, AVG(rating) AS avg, COUNT(*) AS n FROM product_reviews
        WHERE status = 'approved' AND product_slug IN (${part.map((_, j) => `?${j + 1}`).join(',')}) GROUP BY product_slug`,
    ).bind(...part).all<{ slug: string; avg: number; n: number }>();
    for (const r of results ?? []) out[r.slug] = { avg: r.avg, count: r.n };
  }
  return out;
}

/** Puts each product's rating on it (Product.rating), when reviews are on. Returns the same array. */
export async function withRatings<T extends { slug: string; rating?: Rating | null }>(db: D1Database, s: Settings, products: T[]): Promise<T[]> {
  if (!reviewsOn(s) || !products.length) return products;
  const map = await ratingsFor(db, products.map((p) => p.slug));
  for (const p of products) p.rating = map[p.slug] ?? null;
  return products;
}

export async function approvedReviews(db: D1Database, slug: string, page = 1, per = REVIEWS_PER_PAGE): Promise<{ list: Review[]; more: boolean }> {
  const { results } = await db.prepare("SELECT * FROM product_reviews WHERE product_slug = ?1 AND status = 'approved' ORDER BY created_at DESC, id LIMIT ?2 OFFSET ?3")
    .bind(slug, per + 1, (Math.max(1, page) - 1) * per).all<Review>();
  return { list: (results ?? []).slice(0, per), more: (results ?? []).length > per };
}

// ── Proof of purchase ────────────────────────────────────────────────────
/** A delivered order with this product, bought with this email (blind index). */
export async function deliveredOrderFor(db: D1Database, emailIdx: string, slug: string): Promise<string | null> {
  const r = await db.prepare(
    `SELECT o.id FROM orders o JOIN cms_order_meta m ON m.order_id = o.id
      WHERE o.buyer_email_idx = ?1 AND ${DELIVERED}
        AND EXISTS (SELECT 1 FROM order_lines l WHERE l.order_id = o.id AND ${keySlugSql('l.slug')} = ?2)
      ORDER BY m.delivered_at DESC LIMIT 1`,
  ).bind(emailIdx, slug).first<{ id: string }>();
  return r?.id ?? null;
}

/** For a signed review link: the order is delivered and has the product. Returns its email index and first name. */
export async function reviewableOrder(db: D1Database, orderId: string, slug: string): Promise<{ emailIdx: string } | null> {
  const r = await db.prepare(
    `SELECT o.buyer_email_idx AS idx FROM orders o JOIN cms_order_meta m ON m.order_id = o.id
      WHERE o.id = ?1 AND ${DELIVERED} AND o.buyer_email_idx IS NOT NULL
        AND EXISTS (SELECT 1 FROM order_lines l WHERE l.order_id = o.id AND ${keySlugSql('l.slug')} = ?2)`,
  ).bind(orderId, slug).first<{ idx: string }>();
  return r ? { emailIdx: r.idx } : null;
}

// ── Writing ──────────────────────────────────────────────────────────────
export type SubmitResult = { ok: true; id: string; updated: boolean } | { ok: false; error: string };

/**
 * Saves a review as pending. `replace` (a signed link: the buyer proved the
 * email) lets them rewrite their review, which goes back to the queue; the
 * public form can't overwrite a review by typing someone's email.
 */
export async function submitReview(db: D1Database, o: { slug: string; input: ReviewInput; emailIdx: string; orderId: string | null; replace: boolean }): Promise<SubmitResult> {
  const t = now();
  const existing = await db.prepare('SELECT id FROM product_reviews WHERE product_slug = ?1 AND email_idx = ?2').bind(o.slug, o.emailIdx).first<{ id: string }>();
  const v = o.input;
  if (existing) {
    if (!o.replace) return { ok: false, error: 'There is already a review of this product from this email address.' };
    // Back to pending hides a published review, so cached product pages must stop showing it (core/htmlCacheVersion.ts).
    await db.batch([
      db.prepare(
        `UPDATE product_reviews SET rating = ?2, title = ?3, body = ?4, display_name = ?5, order_id = ?6, verified = ?7, status = 'pending',
           reply = '', reply_at = NULL, updated_at = ?8, moderated_at = NULL, moderated_by = NULL WHERE id = ?1`,
      ).bind(existing.id, v.rating, v.title, v.body, displayName(v.name), o.orderId, o.orderId ? 1 : 0, t),
      htmlCacheBump(db),
    ]);
    return { ok: true, id: existing.id, updated: true };
  }
  const id = randomId();
  const res = await db.prepare(
    `INSERT OR IGNORE INTO product_reviews (id, product_slug, rating, title, body, display_name, email_idx, order_id, verified, status, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'pending', ?10, ?10)`,
  ).bind(id, o.slug, v.rating, v.title, v.body, displayName(v.name), o.emailIdx, o.orderId, o.orderId ? 1 : 0, t).run();
  if (!res.meta.changes) return { ok: false, error: 'There is already a review of this product from this email address.' };
  return { ok: true, id, updated: false };
}

/** Webhook event for a review that was sent in: ids, product and stars only. Never the text, title or name. */
export async function announceReview(env: Pick<Env, 'DB'> & { PASSWORD_PEPPER?: string }, ctx: { waitUntil(p: Promise<unknown>): void } | null, r: { id: string; updated: boolean }, slug: string, rating: number, verified: boolean): Promise<void> {
  await emitEvent(env, 'review.submitted', { review: { id: r.id, product: slug, rating, verified, updated: r.updated } }, { ctx });
}

export async function moderate(db: D1Database, id: string, status: ReviewStatus, by: string): Promise<boolean> {
  return ((await db.prepare('UPDATE product_reviews SET status = ?2, moderated_at = ?3, moderated_by = ?4 WHERE id = ?1').bind(id, status, now(), by).run()).meta.changes ?? 0) > 0;
}

export async function setReply(db: D1Database, id: string, reply: string): Promise<boolean> {
  return ((await db.prepare('UPDATE product_reviews SET reply = ?2, reply_at = ?3 WHERE id = ?1').bind(id, reply, reply ? now() : null).run()).meta.changes ?? 0) > 0;
}

export async function deleteReview(db: D1Database, id: string): Promise<boolean> {
  return ((await db.prepare('DELETE FROM product_reviews WHERE id = ?1').bind(id).run()).meta.changes ?? 0) > 0;
}

/** The customer asked for erasure (account deleted): their reviews go, text and all, and cached pages stop showing them. */
export async function eraseReviewsOf(db: D1Database, emailIdx: string): Promise<number> {
  if (!emailIdx) return 0;
  const [del] = await db.batch([db.prepare('DELETE FROM product_reviews WHERE email_idx = ?1').bind(emailIdx), htmlCacheBump(db)]);
  return del.meta.changes ?? 0;
}

export async function pendingCount(db: D1Database): Promise<number> {
  return (await db.prepare("SELECT COUNT(*) AS n FROM product_reviews WHERE status = 'pending'").first<{ n: number }>())?.n ?? 0;
}

// ── Links for an order ───────────────────────────────────────────────────
/** One signed review link per product of a delivered order, for its products still for sale. */
export async function reviewLinks(env: Env, orderId: string): Promise<{ slug: string; name: string; url: string }[]> {
  const { results } = await env.DB.prepare(
    `SELECT DISTINCT p.slug, p.name FROM order_lines l JOIN products p ON p.slug = ${keySlugSql('l.slug')}
      WHERE l.order_id = ?1 AND ${onSaleSql('p')} ORDER BY p.name LIMIT 20`,
  ).bind(orderId).all<{ slug: string; name: string }>();
  const base = (env.PUBLIC_URL || '').replace(/\/$/, '');
  return Promise.all((results ?? []).map(async (p) => ({ ...p, url: `${base}${reviewPath(orderId, p.slug, await reviewToken(env.ORDER_LINK_SECRET, orderId, p.slug))}` })));
}

// ── Request emails (cron) ────────────────────────────────────────────────
/**
 * Asks buyers for a review `review_request_days` after delivery: once per
 * order, never to an email that unsubscribed, never after the order's buyer
 * details are erased. Only orders delivered in the week after the day count
 * qualify, so turning reviews on doesn't email old orders. Counter sales are left out: that email was given for the receipt.
 */
export async function sendReviewRequests(env: Env, s: Settings, at = now(), limit = 20): Promise<{ sent: number; skipped: number; failed: number }> {
  const out = { sent: 0, skipped: 0, failed: 0 };
  const days = Number(s.review_request_days);
  if (!reviewsOn(s) || !Number.isInteger(days) || days < 1) return out;
  const due = at - days * 86_400_000;
  const { getOrder, addEvent, orderLink } = await import('./orders');
  const { reviewRequestEmail, sendMail } = await import('./mail');
  const { results } = await env.DB.prepare(
    `SELECT o.id, o.buyer_email_idx AS idx FROM orders o JOIN cms_order_meta m ON m.order_id = o.id
      WHERE ${DELIVERED} AND COALESCE(o.channel, '') <> 'pos' AND m.pii_erased_at IS NULL AND m.delivered_at <= ?1 AND m.delivered_at > ?2
        AND NOT EXISTS (SELECT 1 FROM review_requests q WHERE q.order_id = o.id)
      ORDER BY m.delivered_at LIMIT ?3`,
  ).bind(due, due - 7 * 86_400_000, limit).all<{ id: string; idx: string | null }>();
  for (const row of results ?? []) {
    const mark = (result: string) => env.DB.prepare('INSERT OR IGNORE INTO review_requests (order_id, sent_at, result) VALUES (?1, ?2, ?3)').bind(row.id, at, result).run();
    const unsub = row.idx ? await env.DB.prepare("SELECT 1 AS x FROM cms_subscribers WHERE email = ?1 AND status = 'unsubscribed'").bind(row.idx).first() : null;
    const links = unsub ? [] : await reviewLinks(env, row.id);
    // Products the buyer already reviewed are left out.
    const reviewed = row.idx ? new Set(((await env.DB.prepare('SELECT product_slug AS slug FROM product_reviews WHERE email_idx = ?1').bind(row.idx).all<{ slug: string }>()).results ?? []).map((r) => r.slug)) : new Set<string>();
    const todo = links.filter((l) => !reviewed.has(l.slug));
    if (!todo.length) { await mark('skipped'); out.skipped++; continue; }
    const o = await getOrder(env.DB, row.id);
    if (!o || o.pii_erased_at) { await mark('skipped'); out.skipped++; continue; }
    const m = await sendMail(env, { to: o.buyer_email, ...reviewRequestEmail(s, o, todo, await orderLink(env, o.id)) });
    await mark(m.ok ? 'sent' : 'failed');
    await addEvent(env.DB, o.id, 'email', m.ok ? 'Review request emailed to the buyer' : `Review request email failed: ${m.error}`);
    if (m.ok) out.sent++; else out.failed++;
  }
  return out;
}
