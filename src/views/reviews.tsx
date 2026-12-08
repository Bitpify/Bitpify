// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
/**
 * Product reviews on the storefront: stars, the list, the form (core/reviews.ts, lib/reviews.ts).
 * Everything here is drawn only while reviews are on; the caller decides.
 */
import type { FC } from 'hono/jsx';
import { MAX_BODY, MAX_NAME, MAX_TITLE, roundRating, starFill, type Rating, type Review } from '../core/reviews';
import { dateLocale, t } from '../i18n/index.ts';

export const Stars: FC<{ r: Rating; count?: boolean; small?: boolean }> = ({ r, count = true, small }) => (
  <span class={`stars${small ? ' sm' : ''}`} role="img" aria-label={r.count === 1 ? t('Rated {avg} out of 5, from 1 review', { avg: roundRating(r.avg).toFixed(1) }) : t('Rated {avg} out of 5, from {n} reviews', { avg: roundRating(r.avg).toFixed(1), n: r.count })}>
    {starFill(r.avg).map((f) => <span class={`star ${f}`} aria-hidden="true">★</span>)}
    {count ? <span class="stars-n" aria-hidden="true">{roundRating(r.avg).toFixed(1)} ({r.count})</span> : null}
  </span>
);

const fmtDay = (ms: number) => new Date(ms).toLocaleDateString(dateLocale(), { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

export const ReviewItem: FC<{ x: Review; store: string }> = ({ x, store }) => (
  <article class="review">
    <div class="review-h">
      <span class="stars" role="img" aria-label={t('Rated {n} out of 5', { n: x.rating })}>{[1, 2, 3, 4, 5].map((i) => <span class={`star ${i <= x.rating ? 'full' : 'empty'}`} aria-hidden="true">★</span>)}</span>
      {x.title ? <h3 class="review-t">{x.title}</h3> : null}
    </div>
    <div class="review-by">
      <b>{x.display_name}</b>
      {x.verified ? <span class="review-badge">{t('✓ Verified buyer')}</span> : null}
      <span class="muted">· {fmtDay(x.created_at)}</span>
    </div>
    {x.body ? x.body.split(/\n{2,}/).map((p) => <p>{p}</p>) : null}
    {x.reply ? <div class="review-reply"><b>{t('Reply from {store}', { store })}</b><p>{x.reply}</p></div> : null}
  </article>
);

export type ReviewFormProps = {
  action: string;
  siteKey: string;
  /** The email is known (signed-in account, or a signed review link): no email field. */
  knownEmail: boolean;
  verified: boolean;
  values?: Partial<Record<'rating' | 'title' | 'body' | 'name' | 'email', string>>;
  error?: { field: string; text: string } | null;
  submit?: string;
};

export const ReviewForm: FC<ReviewFormProps> = ({ action, siteKey, knownEmail, verified, values = {}, error = null, submit }) => {
  const err = (f: string) => (error && error.field === f ? <span class="field-error" id={`rv-${f}-err`}>{error.text}</span> : null);
  return (
    <form class="review-form" method="post" action={action} novalidate>
      {error && !['rating', 'title', 'body', 'name', 'email'].includes(error.field) ? <p class="notice err" role="alert">{error.text}</p> : null}
      <fieldset class="rv-rating">
        <legend>{t('Your rating')}</legend>
        <div class="rv-stars">
          {[5, 4, 3, 2, 1].map((n) => (
            <>
              <input type="radio" id={`rv-r${n}`} name="rating" value={String(n)} checked={values.rating === String(n)} required />
              <label for={`rv-r${n}`} title={`${n} star${n === 1 ? '' : 's'}`}><span aria-hidden="true">★</span><span class="sr-only">{n} star{n === 1 ? '' : 's'}</span></label>
            </>
          ))}
        </div>
        {err('rating')}
      </fieldset>
      <div class="field"><label for="rv-title">{t('Title')} <span class="muted">{t('(optional)')}</span></label><input id="rv-title" name="title" type="text" maxlength={MAX_TITLE} value={values.title ?? ''} />{err('title')}</div>
      <div class="field"><label for="rv-body">{t('Your review')} <span class="muted">{t('(optional)')}</span></label><textarea id="rv-body" name="body" rows={5} maxlength={MAX_BODY}>{values.body ?? ''}</textarea>{err('body')}</div>
      <div class="row">
        <div class="field"><label for="rv-name">{t('Name')}</label><input id="rv-name" name="name" type="text" maxlength={MAX_NAME} autocomplete="given-name" value={values.name ?? ''} required /><span class="hint">{t('Shown as your first name and initial.')}</span>{err('name')}</div>
        {knownEmail ? null : <div class="field"><label for="rv-email">{t('Email')}</label><input id="rv-email" name="email" type="email" autocomplete="email" maxlength={254} value={values.email ?? ''} required /><span class="hint">{t('Never shown. One review per product per email.')}</span>{err('email')}</div>}
      </div>
      {/* Bots fill every field; people never see this one. */}
      <div class="honeypot" aria-hidden="true"><label for="rv-website">{t('Website')}</label><input id="rv-website" name="website" type="text" tabindex={-1} autocomplete="off" /></div>
      {siteKey ? <div class="cf-turnstile" data-sitekey={siteKey} data-theme="auto" style="margin:4px 0 12px"></div> : null}
      <p class="hint">{verified ? t('Your review will carry a verified-buyer badge.') + ' ' : ''}{t('Reviews appear once the shop has read them.')}</p>
      <button class="btn" type="submit">{submit ?? t('Send review')}</button>
      {siteKey ? <script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script> : null}
    </form>
  );
};

/** What the product template's reviews section needs (shop.tsx fills it while reviews are on). */
export type ReviewsCtx = {
  slug: string;
  rating: Rating | null;
  list: Review[];
  page: number;
  more: boolean;
  store: string;
  form: ReviewFormProps | null;
  /** After sending: a thank-you, or why it didn't go. */
  sent?: boolean;
};
