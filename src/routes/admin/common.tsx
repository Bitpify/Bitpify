// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import type { Context } from 'hono';
import type { AppEnv, OrderView } from '../../types';
import { invoiceTotal } from '../../lib/orders';
import { fmtDate, money, relTime } from '../../lib/util';
import { splitTagList } from '../../core/orderTags';
import { AdminLayout, SettingsShell, EmptyState, FulBadge, PayBadge, Amount } from '../../views/ui';
import { confirmedRecently } from '../../lib/auth';
import { settingsKeyOf, visibleSettings } from '../../lib/settingsNav';

export async function render(c: Context<AppEnv>, title: string, active: string, body: any) {
  const r = await c.env.DB.prepare(
    "SELECT COUNT(*) AS n FROM orders WHERE status = 'reserved' OR (status = 'paid' AND (balance_open = 0 OR terms_days IS NOT NULL))",
  ).first<{ n: number }>();
  const admin = c.var.admin!;
  return c.html(
    <AdminLayout title={title} active={active} admin={admin} settings={c.var.settings} flash={c.var.flash} counts={{ toFulfill: r?.n ?? 0 }}>
      {active === 'settings' ? <SettingsShell items={visibleSettings(admin)} current={settingsKeyOf(c.req.path)}>{body}</SettingsShell> : body}
    </AdminLayout>,
  );
}

export const who = (c: Context<AppEnv>) => c.var.admin?.name || c.var.admin?.email || 'staff';

/**
 * Access log for customer data (SECURITY.md): every view, edit, export or
 * erase of personal data by staff. The subject is an order id or an account
 * id, never a name or email, so the log itself holds no customer data.
 */
export async function logAccess(c: Context<AppEnv>, action: string, subject = '') {
  const a = c.var.admin;
  if (!a) return;
  await c.env.DB.prepare('INSERT INTO cms_pii_access(at, admin_id, admin, action, subject) VALUES (?, ?, ?, ?, ?)')
    .bind(Date.now(), a.id, a.email, action, subject.slice(0, 200)).run();
}

/**
 * Activity log: what staff changed, in one line ("product edited: silver-bar"), with handles and ids, never
 * customer data. Shown to the owner in Settings → Activity log and kept like the access log.
 */
export async function logActivity(c: Context<AppEnv>, what: string) {
  const a = c.var.admin;
  console.log(`${what} by ${who(c)}`);
  if (!a) return;
  try {
    await c.env.DB.prepare('INSERT INTO cms_activity(at, admin_id, admin, what) VALUES (?, ?, ?, ?)').bind(Date.now(), a.id, a.email, what.slice(0, 300)).run();
  } catch { /* the log never blocks the change itself */ }
}

export const PAGE_SIZE = 50;
export const pageNum = (c: Context<AppEnv>) => Math.max(1, parseInt(c.req.query('page') || '1', 10) || 1);

/** Escape LIKE wildcards in user search input. */
export const like = (q: string) => `%${q.replace(/[\\%_]/g, (m) => '\\' + m)}%`;

/** `compact` (narrow cards: dashboard, customer page) stacks payment and fulfillment in one column. */
export const OrderTable = ({ orders, compact = false, select }: { orders: OrderView[]; compact?: boolean; select?: string }) =>
  orders.length ? (
    <table class="tbl">
      <thead><tr>{select ? <th style="width:32px"><input type="checkbox" data-select-all aria-label="Select all orders on this page" /></th> : null}<th>Order</th><th>Date</th><th>Customer</th>{compact ? <th>Status</th> : <><th>Payment</th><th>Fulfillment</th></>}<th class="num">Total</th></tr></thead>
      <tbody>
        {orders.map((o) => (
          <tr class="click" data-href={`/admin/orders/${o.id}`}>
            {select ? <td><input type="checkbox" name="ids" value={o.id} form={select} aria-label={`Select ${o.id}`} /></td> : null}
            <td class="nowrap"><a class="strong mono" href={`/admin/orders/${o.id}`}>{o.id}</a>{o.source === 'admin' ? <span class="subtle" style="font-size:11px;margin-left:6px">manual</span> : null}{o.preorder_note ? <div class="tag-row"><span class="chip" title={o.preorder_note}>Pre-order</span></div> : null}{o.backorder_units ? <div class="tag-row"><span class="chip">Backorder</span></div> : null}{o.tag_list ? <div class="tag-row">{splitTagList(o.tag_list).map((t) => <a class="chip" href={`/admin/orders?tag=${encodeURIComponent(t)}`}>{t}</a>)}</div> : null}</td>
            <td class="muted nowrap" title={fmtDate(o.created_ms)}>{relTime(o.created_ms)}</td>
            <td>{o.buyer_name || (o.channel === 'pos' ? 'Counter sale' : '')}<div class="subtle fs-12">{o.buyer_country}</div></td>
            {compact
              ? <td><div class="badge-stack"><PayBadge o={o} /><FulBadge o={o} /></div></td>
              : <><td><PayBadge o={o} /></td><td><FulBadge o={o} /></td></>}
            <td class="num"><Amount cents={invoiceTotal(o)} />{o.shipping_cents == null ? <div class="subtle" style="font-size:11px">+ shipping</div> : null}</td>
          </tr>
        ))}
      </tbody>
    </table>
  ) : <EmptyState title="No orders here" action={{ label: 'Create order', href: '/admin/orders/new' }}>Order requests from the shop checkout show up here.</EmptyState>;

/**
 * The one way the admin asks for the password before a sensitive change: a red-bordered box at the end of the form,
 * with the reason, the password field and the save button. Within 10 minutes of a confirmation in this session the
 * field may stay empty (lib/auth.ts CONFIRM_WINDOW). admin.js shows a notice at the top as soon as the form changes.
 */
export const ConfirmPassword = (p: {
  c: Context<AppEnv>; id: string; about: string; button?: string; danger?: boolean; disabled?: boolean; children?: any; actions?: any;
}) => {
  const recent = confirmedRecently(p.c);
  return (
    <div class="confirm-box" role="group" aria-labelledby={`${p.id}-h`} data-confirm-box>
      <h3 id={`${p.id}-h`}>Confirm with your password</h3>
      <p class="hint">{p.about}</p>
      {p.children}
      <div class="field">
        <label for={p.id}>Your password</label>
        <input id={p.id} type="password" name="current" autocomplete="current-password" required={!recent} disabled={p.disabled} aria-describedby={recent ? `${p.id}-recent` : undefined} />
        {recent ? <span class="hint" id={`${p.id}-recent`}>You confirmed it a few minutes ago, so you can leave it empty.</span> : null}
      </div>
      {p.actions ?? <button class={`btn ${p.danger ? 'btn-danger' : 'btn-primary'}`} type="submit" disabled={p.disabled}>{p.button}</button>}
    </div>
  );
};
