// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { asCustomer } from '../../lib/catalogs';
import { Hono } from 'hono';
import type { AppEnv } from '../../types';
import { flash } from '../../lib/auth';
import { fmtDate, money, now, publicUrl, relTime } from '../../lib/util';
import { productImageUrl } from '../../core/catalog';
import { mailConfigured, recoveryEmail, sendMail } from '../../lib/mail';
import { ABANDONED_AFTER_MS, CHECKOUT_KEEP_DAYS, newRecoveryToken, openCheckoutPii, priceLines, savedLines, type CheckoutRow } from '../../lib/checkouts';
import { Banner, EmptyState, PageHeader, Amount } from '../../views/ui';
import { logAccess, logActivity, render } from './common';
import { abandonedReminder } from '../../lib/email';

/**
 * Orders → Abandoned checkouts (Orders permission): checkouts where the
 * shopper typed an email but sent no order within an hour, and the ones that
 * were recovered after a recovery email. Staff can email the shopper a link
 * that puts the cart back. See lib/checkouts.ts.
 */
const r = new Hono<AppEnv>();
const PER_PAGE = 50;

const TABS: [string, string, string][] = [
  ['all', 'All', '(c.completed_at IS NULL OR c.recovered = 1)'],
  ['open', 'Not recovered', 'c.completed_at IS NULL'],
  ['recovered', 'Recovered', 'c.recovered = 1'],
];
const shortId = (id: string) => `#${id.slice(2, 8).toUpperCase()}`;

const RecoveryBadge = ({ x }: { x: CheckoutRow }) =>
  x.recovered ? <span class="badge b-ok">Recovered</span> : x.completed_at ? <span class="badge">Completed</span> : <span class="badge b-warn">Not recovered</span>;
const EmailBadge = ({ x }: { x: CheckoutRow }) =>
  x.recovery_sent_at ? <span class="badge b-info" title={fmtDate(x.recovery_sent_at)}>Sent{x.recovery_count > 1 ? ` ×${x.recovery_count}` : ''}</span> : <span class="badge">Not sent</span>;

r.get('/', async (c) => {
  const tab = TABS.find((t) => t[0] === c.req.query('status')) ?? TABS[0];
  const pg = Math.max(1, parseInt(c.req.query('page') || '1', 10) || 1);
  const cutoff = now() - ABANDONED_AFTER_MS;
  // An open checkout counts as abandoned after an hour without an order.
  const where = `${tab[2]} AND (c.completed_at IS NOT NULL OR c.updated_at < ?1)`;
  const { results } = await c.env.DB.prepare(`SELECT c.* FROM checkouts c WHERE ${where} ORDER BY c.updated_at DESC LIMIT ?2 OFFSET ?3`)
    .bind(cutoff, PER_PAGE + 1, (pg - 1) * PER_PAGE).all<CheckoutRow>();
  const more = results.length > PER_PAGE;
  const rows = await Promise.all(results.slice(0, PER_PAGE).map(async (x) => ({ x, pii: await openCheckoutPii(x) })));
  const counts = await c.env.DB.prepare(
    `SELECT SUM(CASE WHEN completed_at IS NULL THEN 1 ELSE 0 END) AS open, SUM(recovered) AS recovered FROM checkouts WHERE completed_at IS NOT NULL OR updated_at < ?`,
  ).bind(cutoff).first<{ open: number | null; recovered: number | null }>();
  const n = (k: string) => (k === 'open' ? counts?.open ?? 0 : k === 'recovered' ? counts?.recovered ?? 0 : (counts?.open ?? 0) + (counts?.recovered ?? 0));
  const reminder = await abandonedReminder(c.env.DB);
  const href = (k: string, p = 1) => `/admin/orders/abandoned?${new URLSearchParams({ ...(k !== 'all' ? { status: k } : {}), ...(p > 1 ? { page: String(p) } : {}) })}`;
  return render(c, 'Abandoned checkouts', 'abandoned', (
    <div class="page">
      <PageHeader title="Abandoned checkouts" sub={`Shoppers who entered their email at checkout but didn't send the order within an hour. Kept for ${CHECKOUT_KEEP_DAYS} days.`} />
      {!c.var.settings.abandoned_checkouts ? (
        <Banner tone="info" title="Checkouts aren't being saved.">New abandoned checkouts won't appear here. <a href="/admin/settings/checkout-text">Turn it on in Settings → Checkout text</a></Banner>
      ) : null}
      <p class="muted mt-0">{reminder
        ? <>Automatic recovery email: <b>on</b>, {reminder.hours} hour{reminder.hours === 1 ? '' : 's'} after the shopper leaves, to {reminder.audience === 'subscribers' ? 'email subscribers' : 'everyone'}. <a href="/admin/newsletter/automations/abandoned">Edit</a></>
        : <>Automatic recovery email: off. <a href="/admin/newsletter/automations/abandoned">Turn it on in Email → Automations</a></>}</p>
      <div class="card card-flush">
        <nav class="tabs" aria-label="Recovery status">
          {TABS.map((t) => <a href={href(t[0])} class={t === tab ? 'on' : ''} aria-current={t === tab ? 'page' : undefined}>{t[1]} <span class="tab-n">{n(t[0])}</span></a>)}
        </nav>
        {rows.length ? (
          <table class="tbl">
            <thead><tr><th>Checkout</th><th>Date</th><th>Placed by</th><th>Email status</th><th>Recovery status</th><th class="num">Total</th></tr></thead>
            <tbody>
              {rows.map(({ x, pii }) => (
                <tr class="click" data-href={`/admin/orders/abandoned/${x.id}`}>
                  <td><a class="strong mono" href={`/admin/orders/abandoned/${x.id}`}>{shortId(x.id)}</a></td>
                  <td class="nowrap" title={fmtDate(x.updated_at)}>{relTime(x.updated_at)}</td>
                  <td>{pii ? <>{pii.name || pii.email}{pii.name ? <div class="subtle">{pii.email}</div> : null}</> : <span class="subtle">{x.order_id ? `Order ${x.order_id}` : '—'}</span>}</td>
                  <td><EmailBadge x={x} /></td>
                  <td><RecoveryBadge x={x} /></td>
                  <td class="num"><Amount cents={x.subtotal_cents} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <EmptyState title={tab[0] === 'recovered' ? 'No recovered checkouts yet' : 'No abandoned checkouts'}>
            {tab[0] === 'recovered' ? 'A checkout counts as recovered when the shopper sends the order after you emailed them.' : 'When a shopper enters their email at checkout and leaves without sending the order, it shows up here after an hour.'}
          </EmptyState>
        )}
      </div>
      {pg > 1 || more ? (
        <div class="hstack mt-12">
          {pg > 1 ? <a class="btn" href={href(tab[0], pg - 1)}>← Previous</a> : null}
          {more ? <a class="btn" href={href(tab[0], pg + 1)}>Next →</a> : null}
        </div>
      ) : null}
    </div>
  ));
});

async function load(c: any): Promise<CheckoutRow | null> {
  const id = c.req.param('id');
  if (!/^c_[A-Za-z0-9_-]{8,40}$/.test(id)) return null;
  return c.env.DB.prepare('SELECT * FROM checkouts WHERE id = ?').bind(id).first();
}

r.get('/:id', async (c) => {
  const x = await load(c);
  if (!x) return c.notFound();
  const pii = await openCheckoutPii(x);
  const priced = await asCustomer(c.env.DB, x.customer_id, () => priceLines(c.env.DB, savedLines(x, pii)));
  const canEmail = !x.completed_at && !!pii && mailConfigured(c.env);
  return render(c, `Checkout ${shortId(x.id)}`, 'abandoned', (
    <div class="page">
      <PageHeader title={<>Checkout {shortId(x.id)} <RecoveryBadge x={x} /></>} back="/admin/orders/abandoned" sub={`Started ${fmtDate(x.created_at)} · last change ${fmtDate(x.updated_at)}`} />
      <div class="cols">
        <div>
          <div class="card card-flush">
            <div class="card-h" style="padding:16px 16px 12px"><h2>Cart</h2><span class="muted">Today’s prices</span></div>
            <table class="tbl">
              <tbody>
                {priced.lines.map((l) => (
                  <tr>
                    <td style="width:56px"><img class="thumb" src={productImageUrl(l.image)} alt="" /></td>
                    <td>{l.name}{l.variant ? <span class="muted"> — {l.variant}</span> : null}{l.planLabel ? <div class="subtle">Subscription: {l.planLabel}</div> : null}{l.extras ? <div class="subtle">{l.extras}</div> : null}{l.available ? null : <div class="subtle">No longer available</div>}</td>
                    <td class="num nowrap"><Amount cents={l.priceCents} /> × {l.quantity}</td>
                    <td class="num">{l.available ? <Amount cents={l.lineCents} /> : <span class="subtle">—</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div class="spread" style="padding:12px 16px"><b>Subtotal</b><b><Amount cents={priced.subtotalCents} /></b></div>
            {x.discount_code ? <p class="muted" style="padding:0 16px 12px;margin:0">Discount code entered: <span class="mono">{x.discount_code.replaceAll(',', ', ')}</span></p> : null}
          </div>
          {x.order_id ? <div class="card"><p class="m-0">This checkout became <a href={`/admin/orders/${x.order_id}`}>order {x.order_id}</a>{x.recovered ? ' after a recovery email' : ''}.</p></div> : null}
        </div>
        <div>
          <div class="card">
            <h2 class="mb-12">Customer</h2>
            {pii ? (
              <>
                {pii.name ? <div>{pii.name}</div> : null}
                <div><a href={`mailto:${pii.email}`}>{pii.email}</a></div>
                {x.country ? <div class="muted">{x.country}</div> : null}
                {x.customer_id ? <div class="mt-8"><a href={`/admin/customers/${x.customer_id}`}>Customer account →</a></div> : null}
              </>
            ) : <p class="muted m-0">Erased when the order was sent.</p>}
          </div>
          {!x.completed_at ? (
            <div class="card">
              <h2 class="mb-8">Recovery email</h2>
              <p class="muted mt-0">{x.recovery_sent_at ? `Sent ${x.recovery_count} time${x.recovery_count === 1 ? '' : 's'}, last ${fmtDate(x.recovery_sent_at)}. Sending again makes a new link; the old one stops working.` : 'Email the shopper a link that puts these items back in their cart.'}</p>
              {canEmail ? (
                <form method="post" action={`/admin/orders/abandoned/${x.id}/email`} data-confirm={`Email ${pii!.email} a link back to this cart?`}><button class="btn btn-primary" type="submit">Send a cart recovery email</button></form>
              ) : !mailConfigured(c.env) ? <p class="hint m-0">Set up email in <a href="/admin/settings/notifications">Settings → Notifications</a> to send it.</p> : null}
              <p class="hint mb-0">The wording is in <a href="/admin/settings/emails">Settings → Email templates → Cart recovery</a>.</p>
            </div>
          ) : null}
          <form method="post" action={`/admin/orders/abandoned/${x.id}/delete`} data-confirm="Delete this checkout? Its email and cart are removed for good." class="mt-12"><button class="btn btn-plain" type="submit">Delete checkout</button></form>
        </div>
      </div>
    </div>
  ));
});

r.post('/:id/email', async (c) => {
  const x = await load(c);
  if (!x) return c.notFound();
  const back = `/admin/orders/abandoned/${x.id}`;
  const pii = await openCheckoutPii(x);
  if (x.completed_at || !pii) { flash(c, 'err', 'This checkout is already an order.'); return c.redirect(back, 303); }
  if (!mailConfigured(c.env)) { flash(c, 'err', 'Set up email first, in Settings → Notifications.'); return c.redirect(back, 303); }
  if (x.recovery_sent_at && now() - x.recovery_sent_at < 10 * 60_000) { flash(c, 'err', 'A recovery email was sent less than 10 minutes ago.'); return c.redirect(back, 303); }
  const priced = await asCustomer(c.env.DB, x.customer_id, () => priceLines(c.env.DB, savedLines(x, pii)));
  const lines = priced.lines.filter((l) => l.available);
  if (!lines.length) { flash(c, 'err', 'None of these items are on sale any more, so there is nothing to bring back.'); return c.redirect(back, 303); }
  const token = await newRecoveryToken(c.env.DB, x.id, now());
  const sent = await sendMail(c.env, { to: pii.email, ...recoveryEmail(c.var.settings, pii.name, lines, publicUrl(c, `/shop/recover/${token}`)) });
  if (!sent.ok) { flash(c, 'err', 'The email could not be sent. Try again in a moment.'); return c.redirect(back, 303); }
  await logAccess(c, 'Emailed a cart recovery link', `checkout ${x.id}`);
  await logActivity(c, `Cart recovery email sent: checkout ${x.id}`);
  flash(c, 'ok', `Recovery email sent to ${pii.email}.`);
  return c.redirect(back, 303);
});

r.post('/:id/delete', async (c) => {
  const x = await load(c);
  if (!x) return c.notFound();
  await c.env.DB.prepare('DELETE FROM checkouts WHERE id = ?').bind(x.id).run();
  await logActivity(c, `Abandoned checkout deleted: ${x.id}`);
  flash(c, 'ok', 'Checkout deleted.');
  return c.redirect('/admin/orders/abandoned', 303);
});

export default r;
