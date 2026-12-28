// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * The scheduled report email: a summary of the last full week (Monday to Sunday) or calendar month, to the owner
 * accounts. Off unless the owner turns it on (cms_settings `report_email`: 'weekly' or 'monthly'). Each owner's copy of
 * a period is claimed in report_sends before it is sent, so two cron runs send it once, and a send that fails is tried
 * again an hour later, at most five times. Totals only: nothing about a buyer.
 */
import type { Env, Settings } from '../types';
import { change, dayOf } from '../core/analytics';
import { devMailAllowed } from './devmode';
import { sendMail } from './mail';
import { addDays, periodOf, report, totals, type Period } from './reports';
import { money } from './util';

type D1Database = import('@cloudflare/workers-types').D1Database;

export type Frequency = '' | 'weekly' | 'monthly';
const LEASE_MS = 3600_000;
const MAX_ATTEMPTS = 5;

export async function reportFrequency(db: D1Database): Promise<Frequency> {
  const r = await db.prepare("SELECT value FROM cms_settings WHERE key = 'report_email'").first<{ value: string }>();
  return r?.value === 'weekly' || r?.value === 'monthly' ? r.value : '';
}

export async function setReportFrequency(db: D1Database, value: string): Promise<Frequency> {
  const v: Frequency = value === 'weekly' || value === 'monthly' ? value : '';
  await db.prepare("INSERT INTO cms_settings (key, value) VALUES ('report_email', ?1) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(v).run();
  return v;
}

/** The last full week or month before today, in the shop's time zone. */
export function duePeriod(frequency: 'weekly' | 'monthly', now = Date.now()): { id: string; period: Period } {
  const today = dayOf(now);
  let from: string, to: string;
  if (frequency === 'weekly') {
    to = addDays(today, -(new Date(`${today}T12:00:00Z`).getUTCDay() || 7));
    from = addDays(to, -6);
  } else {
    to = addDays(`${today.slice(0, 7)}-01`, -1);
    from = `${to.slice(0, 7)}-01`;
  }
  return { id: `${frequency}:${from}`, period: periodOf({ range: 'custom', from, to }, now) };
}

const esc = (s: string) => s.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]!);

async function compose(env: Env, settings: Settings, frequency: 'weekly' | 'monthly', period: Period, now: number) {
  const [t, prev, products] = await Promise.all([
    totals(env.DB, period, now),
    totals(env.DB, { from: period.prevFrom, to: period.prevTo }, now),
    report(env.DB, 'product', { period, now }),
  ]);
  const delta = (a: number, b: number) => { const c = change(a, b); return c === null ? '' : ` (${c > 0 ? '+' : ''}${c}% on the ${frequency === 'weekly' ? 'week' : 'period'} before)`; };
  const lines: [string, string][] = [
    ['Sales', `${money(t.sales)}${delta(t.sales, prev.sales)}`],
    ['Paid orders', `${t.orders}${delta(t.orders, prev.orders)}`],
    ['Average order', money(t.orders ? Math.round(t.sales / t.orders) : 0)],
    ['Refunds issued', money(t.refunds)],
  ];
  const top = products.rows.slice(0, 5).map((r): [string, string] => [String(r.name), `${r.units} sold, ${money(Number(r.sales))}`]);
  const title = `${frequency === 'weekly' ? 'Weekly' : 'Monthly'} report, ${period.from} to ${period.to}`;
  const link = `${env.PUBLIC_URL.replace(/\/$/, '')}/admin/analytics/reports?range=custom&from=${period.from}&to=${period.to}`;
  const note = 'Sales are paid orders by payment date, with shipping, tips and import duties, without gift card sales, VAT added on top or refunds taken off. You get this because scheduled reports are on (Admin → Analytics → Reports).';
  const table = (rows: [string, string][]) => `<table style="border-collapse:collapse;font-size:14px">${rows.map(([a, b]) => `<tr><td style="padding:3px 16px 3px 0">${esc(a)}</td><td style="padding:3px 0">${esc(b)}</td></tr>`).join('')}</table>`;
  return {
    subject: `${settings.store_name}: ${title}`.slice(0, 200),
    text: `${title}\n\n${lines.map(([a, b]) => `${a}: ${b}`).join('\n')}\n${top.length ? `\nTop products\n${top.map(([a, b]) => `${a}: ${b}`).join('\n')}\n` : ''}\n${link}\n\n${note}`,
    html: `<div style="font-family:system-ui,sans-serif"><h2 style="font-size:18px">${esc(title)}</h2>${table(lines)}${top.length ? `<h3 style="font-size:15px">Top products</h3>${table(top)}` : ''}<p><a href="${esc(link)}">Open the report</a></p><p style="color:#666;font-size:12px">${esc(note)}</p></div>`,
  };
}

/** Run by the cron. Returns how many copies went out. */
export async function sendScheduledReport(env: Env, settings: Settings, now = Date.now(), send: typeof sendMail = sendMail): Promise<{ sent: number; failed: number }> {
  const out = { sent: 0, failed: 0 };
  const frequency = await reportFrequency(env.DB);
  // Without a way to send, nothing is claimed: the report goes out once email is set up.
  if (!frequency || (!env.RESEND_API_KEY && !devMailAllowed(env))) return out;
  const { id, period } = duePeriod(frequency, now);
  const owners = (await env.DB.prepare(
    `SELECT a.id, a.email FROM cms_admins a LEFT JOIN report_sends s ON s.period = ?1 AND s.admin_id = a.id
      WHERE a.role = 'owner' AND (s.admin_id IS NULL OR (s.sent_at IS NULL AND s.claimed_at <= ?2 AND s.attempts < ?3))
      ORDER BY a.created_at LIMIT 10`,
  ).bind(id, now - LEASE_MS, MAX_ATTEMPTS).all<{ id: string; email: string }>()).results ?? [];
  if (!owners.length) return out;
  const mail = await compose(env, settings, frequency, period, now);
  for (const owner of owners) {
    const claim = await env.DB.prepare(
      `INSERT INTO report_sends (period, admin_id, claimed_at) VALUES (?1, ?2, ?3)
       ON CONFLICT (period, admin_id) DO UPDATE SET claimed_at = ?3, attempts = attempts + 1
         WHERE sent_at IS NULL AND claimed_at <= ?4 AND attempts < ?5
       RETURNING attempts`,
    ).bind(id, owner.id, now, now - LEASE_MS, MAX_ATTEMPTS).first();
    if (!claim) continue;
    const res = await send(env, { to: owner.email, ...mail, idempotencyKey: `report/${id}/${owner.id}` });
    // 409: Resend already holds a request with this key, so an earlier try reached it.
    if (res.ok || /^resend 409/.test(res.error ?? '')) {
      await env.DB.prepare('UPDATE report_sends SET sent_at = ?3 WHERE period = ?1 AND admin_id = ?2').bind(id, owner.id, now).run();
      out.sent++;
    } else out.failed++;
  }
  return out;
}
