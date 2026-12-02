// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import type { AppEnv } from '../../types';
import { flash } from '../../lib/auth';
import { fmtDate } from '../../lib/util';
import { MAX_REPLY, type Review, type ReviewStatus } from '../../core/reviews';
import { deleteReview, moderate, reviewsOn, setReply } from '../../lib/reviews';
import { Banner, EmptyState, PageHeader } from '../../views/ui';
import { logActivity, render } from './common';

/**
 * Products → Reviews (Products permission): the moderation queue. Nothing
 * reaches the storefront before it is approved here (core/reviews.ts).
 */
const r = new Hono<AppEnv>();
const PER_PAGE = 25;

const TABS: [ReviewStatus | 'all', string][] = [['pending', 'To review'], ['approved', 'Approved'], ['rejected', 'Rejected'], ['all', 'All']];
const STATUS_BADGE: Record<ReviewStatus, [string, string]> = { pending: ['b-warn', 'To review'], approved: ['b-ok', 'Approved'], rejected: ['', 'Rejected'] };
const who = (c: any) => c.var.admin?.email ?? 'staff';

const Stars = ({ n }: { n: number }) => <span class="mono" aria-label={`${n} out of 5 stars`} style="color:#f5a524;letter-spacing:1px">{'★'.repeat(n)}<span style="color:var(--text-3)">{'★'.repeat(5 - n)}</span></span>;

r.get('/', async (c) => {
  const tab = TABS.find((t) => t[0] === c.req.query('status')) ?? TABS[0];
  const pg = Math.max(1, parseInt(c.req.query('page') || '1', 10) || 1);
  const where = tab[0] === 'all' ? '1 = 1' : 'r.status = ?3';
  const { results } = await c.env.DB.prepare(
    `SELECT r.*, p.name AS product_name FROM product_reviews r LEFT JOIN products p ON p.slug = r.product_slug
      WHERE ${where} ORDER BY r.created_at ${tab[0] === 'pending' ? 'ASC' : 'DESC'}, r.id LIMIT ?1 OFFSET ?2`,
  ).bind(PER_PAGE + 1, (pg - 1) * PER_PAGE, ...(tab[0] === 'all' ? [] : [tab[0]])).all<Review & { product_name: string | null }>();
  const rows = (results ?? []).slice(0, PER_PAGE);
  const more = (results ?? []).length > PER_PAGE;
  const counts = await c.env.DB.prepare("SELECT SUM(status = 'pending') AS pending, SUM(status = 'approved') AS approved, SUM(status = 'rejected') AS rejected, COUNT(*) AS all_n FROM product_reviews")
    .first<{ pending: number | null; approved: number | null; rejected: number | null; all_n: number }>();
  const n = (k: string) => (k === 'all' ? counts?.all_n ?? 0 : (counts as any)?.[k] ?? 0);
  const href = (k: string, p = 1) => `/admin/products/reviews?${new URLSearchParams({ ...(k !== 'pending' ? { status: k } : {}), ...(p > 1 ? { page: String(p) } : {}) })}`;
  const back = encodeURIComponent(href(tab[0], pg));
  return render(c, 'Reviews', 'reviews', (
    <div class="page">
      <PageHeader title="Reviews" sub="Nothing appears on the storefront before you approve it. Reviewers show as first name and initial." />
      {!reviewsOn(c.var.settings) ? <Banner tone="info" title="Product reviews are off.">The storefront shows no reviews, stars or review forms. <a href="/admin/settings/reviews">Turn them on in Settings → Product reviews</a></Banner> : null}
      <div class="card card-flush">
        <nav class="tabs" aria-label="Review status">
          {TABS.map((t) => <a href={href(t[0])} class={t === tab ? 'on' : ''} aria-current={t === tab ? 'page' : undefined}>{t[1]} <span class="tab-n">{n(t[0])}</span></a>)}
        </nav>
        {rows.length ? rows.map((x) => (
          <div class="card-section" id={`rv-${x.id}`}>
            <div class="spread">
              <div class="hstack"><Stars n={x.rating} /> <b>{x.title || <span class="muted">No title</span>}</b></div>
              <span class={`badge ${STATUS_BADGE[x.status][0]}`}>{STATUS_BADGE[x.status][1]}</span>
            </div>
            <p class="muted m-0 mt-8">
              <a href={`/admin/products/${x.product_slug}`}>{x.product_name ?? x.product_slug}</a> · {x.display_name}
              {x.verified ? <> · <span class="badge b-ok plain">Verified buyer</span>{x.order_id ? <> (<a href={`/admin/orders/${x.order_id}`}>{x.order_id}</a>)</> : null}</> : <> · not verified</>} · {fmtDate(x.created_at)}
            </p>
            {x.body ? <p style="white-space:pre-line" class="mt-8">{x.body}</p> : <p class="muted mt-8">Rating only, no text.</p>}
            <div class="hstack mt-8">
              {x.status !== 'approved' ? <form class="inline" method="post" action={`/admin/products/reviews/${x.id}/approve?back=${back}`}><button class="btn btn-primary" type="submit">Approve</button></form> : null}
              {x.status !== 'rejected' ? <form class="inline" method="post" action={`/admin/products/reviews/${x.id}/reject?back=${back}`}><button class="btn" type="submit">{x.status === 'approved' ? 'Hide' : 'Reject'}</button></form> : null}
              <form class="inline right" method="post" action={`/admin/products/reviews/${x.id}/delete?back=${back}`} data-confirm="Delete this review for good?"><button class="btn btn-plain" type="submit">Delete</button></form>
            </div>
            <form method="post" action={`/admin/products/reviews/${x.id}/reply?back=${back}`} class="mt-8">
              <div class="field mb-8"><label for={`rp-${x.id}`}>Public reply {x.reply_at ? <span class="muted">· {fmtDate(x.reply_at)}</span> : null}</label>
                <textarea id={`rp-${x.id}`} name="reply" rows={2} maxlength={MAX_REPLY} placeholder="Shown under the review as a reply from the shop. Leave empty for none." data-no-dirty>{x.reply}</textarea></div>
              <button class="btn" type="submit">Save reply</button>
            </form>
          </div>
        )) : (
          <EmptyState title={tab[0] === 'pending' ? 'Nothing to review' : 'No reviews here'}>New reviews wait here until you approve them.</EmptyState>
        )}
        {pg > 1 || more ? (
          <div class="card-section hstack">
            {pg > 1 ? <a class="btn" href={href(tab[0], pg - 1)}>Previous</a> : null}
            {more ? <a class="btn" href={href(tab[0], pg + 1)}>Next</a> : null}
          </div>
        ) : null}
      </div>
    </div>
  ));
});

const backTo = (c: any) => {
  const b = String(c.req.query('back') ?? '');
  return b.startsWith('/admin/products/reviews') && !b.startsWith('//') ? b : '/admin/products/reviews';
};
const ID = /^[a-f0-9]{16}$/;

for (const [action, status, msg] of [['approve', 'approved', 'Review approved: it shows on the product page.'], ['reject', 'rejected', 'Review hidden from the storefront.']] as const) {
  r.post(`/:id/${action}`, async (c) => {
    const id = c.req.param('id');
    if (!ID.test(id) || !(await moderate(c.env.DB, id, status, who(c)))) return c.notFound();
    await logActivity(c, `review ${status}: ${id}`);
    flash(c, 'ok', msg);
    return c.redirect(backTo(c), 303);
  });
}

r.post('/:id/reply', async (c) => {
  const id = c.req.param('id');
  const reply = String((await c.req.parseBody()).reply ?? '').replace(/\r\n?/g, '\n').trim().slice(0, MAX_REPLY);
  if (!ID.test(id) || !(await setReply(c.env.DB, id, reply))) return c.notFound();
  await logActivity(c, `review reply ${reply ? 'saved' : 'removed'}: ${id}`);
  flash(c, 'ok', reply ? 'Reply saved. It shows under the review once the review is approved.' : 'Reply removed.');
  return c.redirect(backTo(c), 303);
});

r.post('/:id/delete', async (c) => {
  const id = c.req.param('id');
  if (!ID.test(id) || !(await deleteReview(c.env.DB, id))) return c.notFound();
  await logActivity(c, `review deleted: ${id}`);
  flash(c, 'ok', 'Review deleted.');
  return c.redirect(backTo(c), 303);
});

export default r;
