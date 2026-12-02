// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Product reviews: the pure rules. The D1 work is in lib/reviews.ts.
 *
 * - Off by default (Settings → Product reviews). Off hides everything: the
 *   section, the stars, the structured data, the routes and the request emails.
 * - Nothing is shown before staff approve it.
 * - "Verified buyer" needs proof of the email: a review link signed for a
 *   delivered order, or a signed-in account whose email has a delivered order
 *   with the product. An email typed into the public form is never enough.
 * - Shown as first name and initial. No email or full name is stored.
 */
import { hmacSha256Hex, timingSafeEqual } from '../lib/crypto.ts';

export const MAX_TITLE = 100;
export const MAX_BODY = 2000;
export const MAX_REPLY = 1000;
export const MAX_NAME = 60;
/** Days after delivery for the request email: 0 = off. Under 30, because buyer details are erased 30 days after delivery. */
export const REQUEST_DAYS_RANGE: readonly [number, number] = [0, 25];
export const DEFAULT_REQUEST_DAYS = 7;
export const REVIEWS_PER_PAGE = 10;

export type ReviewStatus = 'pending' | 'approved' | 'rejected';
export type Review = {
  id: string; product_slug: string; rating: number; title: string; body: string; display_name: string;
  email_idx: string; order_id: string | null; verified: number; status: ReviewStatus; reply: string; reply_at: number | null;
  created_at: number; updated_at: number; moderated_at: number | null; moderated_by: string | null;
};
export type Rating = { avg: number; count: number };

/** "Mara Lindqvist" → "Mara L."; "mara" → "Mara"; nothing usable → "Customer". */
export function displayName(name: string): string {
  const words = String(name ?? '').normalize('NFC').replace(/[^\p{L}\p{M}\s'’-]/gu, ' ').split(/\s+/).filter(Boolean);
  if (!words.length) return 'Customer';
  const cap = (w: string) => w.charAt(0).toLocaleUpperCase() + w.slice(1);
  const first = cap(words[0]).slice(0, 30);
  const last = words.length > 1 ? words[words.length - 1].charAt(0).toLocaleUpperCase() : '';
  return last ? `${first} ${last}.` : first;
}

export type ReviewInput = { rating: number; title: string; body: string; name: string };

/** Checks what a shopper sent. Text is trimmed and collapsed; line breaks in the body stay (at most two in a row). */
export function parseReview(f: Record<string, unknown>): { ok: true; v: ReviewInput } | { ok: false; field: string; error: string } {
  const one = (x: unknown) => (Array.isArray(x) ? x[0] : x);
  const rating = Number(one(f.rating));
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return { ok: false, field: 'rating', error: 'Choose a rating from 1 to 5 stars.' };
  const title = String(one(f.title) ?? '').replace(/\s+/g, ' ').trim();
  if (title.length > MAX_TITLE) return { ok: false, field: 'title', error: `The title can be up to ${MAX_TITLE} characters.` };
  const body = String(one(f.body) ?? '').replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  if (body.length > MAX_BODY) return { ok: false, field: 'body', error: `The review can be up to ${MAX_BODY} characters.` };
  const name = String(one(f.name) ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
  if (!name) return { ok: false, field: 'name', error: 'Enter your name. Only your first name and initial are shown.' };
  return { ok: true, v: { rating, title, body, name } };
}

/** The review link in request emails and on the order page: signed for one order and one product. */
export async function reviewToken(secret: string, orderId: string, slug: string): Promise<string> {
  if (!secret) throw new Error('ORDER_LINK_SECRET not set');
  return (await hmacSha256Hex(secret, `review:${orderId}:${slug}`)).slice(0, 32);
}

export async function checkReviewToken(secret: string, orderId: string, slug: string, t: string | undefined | null): Promise<boolean> {
  if (!secret || !t || !/^[a-f0-9]{32}$/.test(t)) return false;
  return timingSafeEqual(await reviewToken(secret, orderId, slug), t);
}

export const reviewPath = (orderId: string, slug: string, t: string) => `/reviews/write/${encodeURIComponent(orderId)}/${encodeURIComponent(slug)}?t=${t}`;

/** Average to one decimal, the way it is shown and put in structured data. */
export const roundRating = (avg: number) => Math.round(avg * 10) / 10;

/** Stars to draw for a rating: full, half, empty (5 in all). */
export function starFill(avg: number): ('full' | 'half' | 'empty')[] {
  return [1, 2, 3, 4, 5].map((i) => (avg >= i - 0.25 ? 'full' : avg >= i - 0.75 ? 'half' : 'empty'));
}

export const ratingLabel = (r: Rating) => `Rated ${roundRating(r.avg).toFixed(1)} out of 5, from ${r.count} review${r.count === 1 ? '' : 's'}`;

/**
 * schema.org additions for the product: aggregateRating and a few reviews,
 * from approved reviews only (the caller passes only those).
 */
export function reviewsLd(r: Rating | null, list: Pick<Review, 'rating' | 'title' | 'body' | 'display_name' | 'created_at'>[]): Record<string, unknown> {
  if (!r || r.count < 1) return {};
  return {
    aggregateRating: { '@type': 'AggregateRating', ratingValue: roundRating(r.avg).toFixed(1), reviewCount: r.count, bestRating: '5', worstRating: '1' },
    review: list.slice(0, 5).map((x) => ({
      '@type': 'Review',
      reviewRating: { '@type': 'Rating', ratingValue: String(x.rating), bestRating: '5', worstRating: '1' },
      author: { '@type': 'Person', name: x.display_name },
      datePublished: new Date(x.created_at).toISOString().slice(0, 10),
      ...(x.title ? { name: x.title } : {}),
      ...(x.body ? { reviewBody: x.body } : {}),
    })),
  };
}
