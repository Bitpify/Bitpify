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
import { build, filterText, listSaved, type Saved } from './reportBuilder';
import { addDays, periodOf, report, totals, type Column, type Period } from './reports';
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

/** Rows of a report staff built that its email shows. */
const EMAIL_ROWS = 20;

/** A report staff built themselves. It goes to owners only, so it has its cost figures. */
async function composeSaved(env: Env, settings: Settings, x: Saved, frequency: 'weekly' | 'monthly', period: Period, now: number) {
  const [b, narrowed] = await Promise.all([build(env.DB, x.spec, { period, cost: true, now }), filterText(env.DB, x.spec, money)]);
  const show = (c: Column, v: string | number | null | undefined) => (v === null || v === undefined ? '—' : c.kind === 'money' ? money(Number(v)) : c.kind === 'pct' ? `${v}%` : String(v));
  const columns = b.table.columns, rows = b.table.rows.slice(0, EMAIL_ROWS), figures = columns.filter((c) => c.key in b.totals);
  const lines = figures.map((c): [string, string] => { const d = c.kind === 'pct' ? null : change(Number(b.totals[c.key] ?? 0), Number(b.before[c.key] ?? 0)); return [c.label, `${show(c, b.totals[c.key])}${d === null ? '' : ` (${d > 0 ? '+' : ''}${d}% on the ${frequency === 'weekly' ? 'week' : 'period'} before)`}`]; });
  const title = `${x.name}, ${period.from} to ${period.to}`, link = `${env.PUBLIC_URL.replace(/\/$/, '')}/admin/analytics/reports/custom/${x.id}?range=custom&from=${period.from}&to=${period.to}`;
  const more = b.table.rows.length > rows.length ? `${b.table.rows.length - rows.length} more rows are in the report.` : '', only = narrowed.length ? `Only: ${narrowed.join('; ')}.` : '';
  const note = 'You get this because this report is sent by email (Admin → Analytics → Reports → Your reports).', grouped = columns.some((c) => c.kind === 'text') && rows.length > 0;
  const td = (c: Column, v: string, tag = 'td') => `<${tag} style="padding:3px 16px 3px 0;text-align:${c.kind === 'text' ? 'left' : 'right'}">${esc(v)}</${tag}>`;
  return {
    subject: `${settings.store_name}: ${title}`.replace(/[\r\n]+/g, ' ').slice(0, 200),
    text: [title, only, lines.map(([k, v]) => `${k}: ${v}`).join('\n'), grouped ? [columns.map((c) => c.label).join(' | '), ...rows.map((r) => columns.map((c) => show(c, r[c.key])).join(' | '))].join('\n') : '', more, link, note].filter(Boolean).join('\n\n'),
    html: `<div style="font-family:system-ui,sans-serif"><h2 style="font-size:18px">${esc(title)}</h2>${only ? `<p>${esc(only)}</p>` : ''}<table style="border-collapse:collapse;font-size:14px">${lines.map(([k, v]) => `<tr><td style="padding:3px 16px 3px 0">${esc(k)}</td><td style="padding:3px 0">${esc(v)}</td></tr>`).join('')}</table>${grouped ? `<table style="border-collapse:collapse;font-size:14px;margin-top:16px"><tr>${columns.map((c) => td(c, c.label, 'th')).join('')}</tr>${rows.map((r) => `<tr>${columns.map((c) => td(c, show(c, r[c.key]))).join('')}</tr>`).join('')}</table>` : ''}${more ? `<p>${more}</p>` : ''}<p><a href="${esc(link)}">Open the report</a></p><p style="color:#666;font-size:12px">${esc(note)}</p></div>`,
  };
}

/** Run by the cron: the summary, then each report staff built that is sent by email. Returns how many copies went out. */
export async function sendScheduledReport(env: Env, settings: Settings, now = Date.now(), send: typeof sendMail = sendMail): Promise<{ sent: number; failed: number }> {
  const out = { sent: 0, failed: 0 };
  // Without a way to send, nothing is claimed: the report goes out once email is set up.
  if (!env.RESEND_API_KEY && !devMailAllowed(env)) return out;
  const jobs: { frequency: 'weekly' | 'monthly'; key: string; mail: (period: Period) => ReturnType<typeof compose> }[] = [];
  const frequency = await reportFrequency(env.DB);
  if (frequency) jobs.push({ frequency, key: '', mail: (p) => compose(env, settings, frequency, p, now) });
  for (const x of await listSaved(env.DB)) { const f = x.email; if (f) jobs.push({ frequency: f, key: `:r${x.id}`, mail: (p) => composeSaved(env, settings, x, f, p, now) }); }
  // One that can't be read doesn't hold up the others.
  for (const job of jobs) await sendOne(env, job, now, send, out).catch((e) => { out.failed++; console.error('report email', job.key, e instanceof Error ? e.name : 'Error'); });
  return out;
}

async function sendOne(env: Env, job: { frequency: 'weekly' | 'monthly'; key: string; mail: (period: Period) => ReturnType<typeof compose> }, now: number, send: typeof sendMail, out: { sent: number; failed: number }): Promise<void> {
  const due = duePeriod(job.frequency, now), period = due.period, id = `${due.id}${job.key}`;
  const owners = (await env.DB.prepare(
    `SELECT a.id, a.email FROM cms_admins a LEFT JOIN report_sends s ON s.period = ?1 AND s.admin_id = a.id
      WHERE a.role = 'owner' AND (s.admin_id IS NULL OR (s.sent_at IS NULL AND s.claimed_at <= ?2 AND s.attempts < ?3))
      ORDER BY a.created_at LIMIT 10`,
  ).bind(id, now - LEASE_MS, MAX_ATTEMPTS).all<{ id: string; email: string }>()).results ?? [];
  if (!owners.length) return;
  // Claimed before the figures are read: a report that can't be made is tried again an hour later, five times, like a send that failed.
  const mine: typeof owners = [];
  for (const owner of owners) {
    const claim = await env.DB.prepare(
      `INSERT INTO report_sends (period, admin_id, claimed_at) VALUES (?1, ?2, ?3)
       ON CONFLICT (period, admin_id) DO UPDATE SET claimed_at = ?3, attempts = attempts + 1
         WHERE sent_at IS NULL AND claimed_at <= ?4 AND attempts < ?5
       RETURNING attempts`,
    ).bind(id, owner.id, now, now - LEASE_MS, MAX_ATTEMPTS).first();
    if (claim) mine.push(owner);
  }
  if (!mine.length) return;
  const mail = await job.mail(period);
  for (const owner of mine) {
    const res = await send(env, { to: owner.email, ...mail, idempotencyKey: `report/${id}/${owner.id}` });
    // 409: Resend already holds a request with this key, so an earlier try reached it.
    if (res.ok || /^resend 409/.test(res.error ?? '')) {
      await env.DB.prepare('UPDATE report_sends SET sent_at = ?3 WHERE period = ?1 AND admin_id = ?2').bind(id, owner.id, now).run();
      out.sent++;
    } else out.failed++;
  }
}
