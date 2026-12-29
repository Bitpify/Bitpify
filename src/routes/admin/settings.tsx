// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { maxStaff } from '../../lib/limits';
import { visibleSettings } from '../../lib/settingsNav';
import { MAX_TIP_PERCENTS, parseTipPercents, TIP_PERCENT_RANGE, tipSettings } from '../../core/pwyw';
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { Admin, AppEnv } from '../../types';
import { accessConfigured } from '../../lib/access';
import { confirmationChoices, CURRENCY, invoiceExpiryMinutes, overpaymentThresholdLabel, paymentPolicy, speedPolicy, storeConfig, supportedConfirmations } from '../../lib/site';
import { browserLabel, clearFailures, confirmedRecently, flash, issueToken, markConfirmed, listSessions, revokeOtherSessions, revokeSession, recordFailure, revokeAllSessions, startSession, tooManyAttempts } from '../../lib/auth';
import { hashPassword, newId, verifyPassword } from '../../lib/crypto';
import { saveSettings } from '../../lib/settings';
import type { Settings } from '../../types';
import { cleanEmailLogo, emailStyle } from '../../core/emailLook';
import { LIMIT_RANGES } from '../../core/orderLimits';
import { PAYMENT_RANGES } from '../../core/paymentPolicy';
import { MAIL, validMailFrom } from '../../core/liveMail';
import { FILE_OPTIONAL_ACK, parsePhonePolicy, PHONE_POLICIES, parseReassurance, REASSURANCE_MAX, type ReassuranceItem } from '../../core/store';
import { isIanaTimeZone } from '../../core/time';
import { centsToInput, fmtDate, int, isEmail, money, now, parseMoney, publicUrl, str } from '../../lib/util';
import { parseExplorerTemplate } from '../../lib/txid';
import { Banner, Icon, PageHeader, Pager, Annotated } from '../../views/ui';
import { ConfirmPassword, like, logAccess, logActivity, PAGE_SIZE, pageNum, render } from './common';
import { listPasskeys, registerPasskey, registrationOptions } from '../../lib/passkeys';
import { beginTotp, confirmTotp, groupSecret, hasTotp, issueRecoveryCodes, otpauthUri, pendingTotpSecret, recoveryLeft, removeTotp } from '../../lib/totp';
import { qrSvg } from '../../lib/qr';
import { BREACHED_MESSAGE, passwordBreached } from '../../lib/pwned';
import { canOpen, DEFAULT_STAFF, isViewable, parsePermissions, PERMISSIONS, serializePermissions, type Grant } from '../../lib/permissions';
import { raw } from 'hono/html';
import { RETENTION } from '../../lib/retention';
import { RETENTION_DEFAULTS, RETENTION_MAX_DAYS, RETENTION_SETTINGS, retentionPolicy, type RetentionSettingKey } from '../../core/retentionPolicy';
import { eidx, piiKeyId } from '../../lib/pii';
import { mailConfigured, securityNoticeEmail, sendMail, staffResetEmail } from '../../lib/mail';
import { checkSecret, forgetSecrets, savedSecrets, sealSecret, SECRET_FIELDS, SECRET_GROUPS, type SecretGroup } from '../../lib/secrets';
import { notifyOwner } from '../../core/notify';
import { BTCPAY_NAMES, checkServer, connectionChecks, isPublishedExample, testConnection, type BtcpayName } from '../../lib/btcpayConnect';
import { isPaymentAppId, PAYMENT_APPS, paymentAppOf } from '../../core/paymentApps';
import { isLocalDev } from '../../lib/devmode';
import { verifyTotpLogin } from '../../lib/totp';
import { REQUEST_DAYS_RANGE } from '../../core/reviews';
import { BODY_MAX, fill, parseCustom, SUBJECT_MAX, TEMPLATE_KEYS, TEMPLATES, unknownPlaceholders, type Custom } from '../../core/emailTemplates';
import { isOrderId } from '../../core/stock';
import { outstandingCredit } from '../../lib/credit';
import { outstandingGiftCards } from '../../lib/giftcards';
import { MIN_BITCOIN_REMAINDER_CENTS } from '../../core/ledger';
import { INDEX_CHECK, shopLink } from '../../core/store';

const r = new Hono<AppEnv>();

r.get('/', (c) =>
  render(c, 'Settings', 'settings', (
    <div class="page-narrow">
      <PageHeader title="Settings" />
      <div class="card card-flush">
        {visibleSettings(c.var.admin!).map(([k, t, d], i) => (
          <a href={`/admin/settings/${k}`} class="spread" style={`padding:14px 16px;color:var(--text);${i ? 'border-top:1px solid var(--border)' : ''}`}>
            <div><div class="fw-6">{t}</div><div class="muted">{d}</div></div>
            <span class="muted">›</span>
          </a>
        ))}
      </div>
    </div>
  )),
);

/** A settings page in Shopify's annotated layout: what the setting is for on the left, the form on the right. */
const Section = (p: { title: string; action: string; about?: string; children: any }) => (
  <form class="page" method="post" action={p.action}>
    <PageHeader title={p.title} back="/admin/settings" />
    <section class="set-sec">
      <div class="set-about"><h2>{p.title}</h2>{p.about ? <p>{p.about}</p> : null}</div>
      <div class="card">{p.children}</div>
    </section>
    <div class="save-bar"><button class="btn btn-primary" type="submit">Save</button></div>
  </form>
);

const timeZones = (): string[] => {
  try { return (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? []; } catch { return []; }
};

r.get('/general', (c) => {
  const s = c.var.settings;
  return render(c, 'Store details', 'settings', (
    <Section title="Store details" action="/admin/settings/general" about="How your store is named and reached, what search engines show, and the clock the admin and analytics use.">
      <div class="field"><label for="store-name">Store name</label><input id="store-name" type="text" name="store_name" value={s.store_name} required /><span class="hint">Shown in emails and the admin.</span></div>
      <div class="field"><label for="contact-email">Contact email</label><input id="contact-email" type="email" name="contact_email" value={s.contact_email} required /></div>
      <div class="field"><label for="store-description">Search engine description</label><textarea id="store-description" name="store_description" rows={3} maxlength={320}>{s.store_description}</textarea><span class="hint">Shown under your store in search results, and used for pages that have no description of their own. Up to 320 characters; about 155 show in full.</span></div>
      <div class="field"><label for="time-zone">Time zone</label><input id="time-zone" type="text" name="time_zone" value={s.time_zone} list="time-zones" required autocomplete="off" /><datalist id="time-zones">{timeZones().map((z) => <option value={z} />)}</datalist><span class="hint">An IANA name such as Europe/Kyiv. It decides the day for analytics and the dates you see in the admin; stored times do not change.</span></div>
      <p class="hint" style="margin:-4px 0 14px">The logo, announcement bar, menus, colors and fonts are in <a href="/admin/theme">Online store → Themes</a>. Shipping rates are under Shipping, and the currency is set in <span class="mono">store.config.ts</span> because it cannot change once there are orders.</p>
      <div class="field"><label for="low-stock-alert-at">Low-stock alert at</label><input id="low-stock-alert-at" type="number" name="low_stock_threshold" value={String(s.low_stock_threshold)} min="0" /></div>
    </Section>
  ));
});

r.post('/general', async (c) => {
  const f = await c.req.parseBody();
  const email = str(f.contact_email, 254);
  const tz = str(f.time_zone, 64);
  if (!isEmail(email)) { flash(c, 'err', 'Enter a contact email like shop@example.com.', { field: 'contact_email' }); return c.redirect('/admin/settings/general', 303); }
  if (!isIanaTimeZone(tz)) { flash(c, 'err', 'Unknown time zone. Use an IANA name such as Europe/Kyiv or UTC.', { field: 'time_zone' }); return c.redirect('/admin/settings/general', 303); }
  const before = c.var.settings;
  const patch = {
    store_name: str(f.store_name, 60) || storeConfig.store.name, contact_email: email,
    store_description: str(f.store_description, 320), time_zone: tz,
    low_stock_threshold: Math.max(0, int(f.low_stock_threshold, 5)),
  };
  await saveSettings(c.env.DB, patch);
  const changed = (Object.keys(patch) as (keyof typeof patch)[]).filter((k) => String(patch[k]) !== String(before[k]));
  if (changed.length) await logActivity(c, `Store details changed: ${changed.join(', ')}`);
  flash(c, 'ok', 'Saved.');
  return c.redirect('/admin/settings/general', 303);
});

// Order limits: the same guard rails as store.config.ts, now editable. Each has a range so no value can switch a limit off.
r.get('/limits', (c) => {
  const s = c.var.settings;
  const R = LIMIT_RANGES;
  return render(c, 'Order limits', 'settings', (
    <Section title="Order limits" action="/admin/settings/limits" about="Order requests reserve stock before they are paid. These limits keep one buyer from holding a whole drop.">
      <p class="muted mt-0">Order requests reserve stock before they are paid, so these keep one buyer from holding a whole drop. They apply to the next order.</p>
      <div class="field"><label for="lim-piece">Most of one item per order</label><input id="lim-piece" type="number" name="max_per_piece" value={String(s.max_per_piece)} min={R.maxPerPiece[0]} max={R.maxPerPiece[1]} required /><span class="hint">{R.maxPerPiece[0]}–{R.maxPerPiece[1]}. Also caps "Buy again".</span></div>
      <div class="field"><label for="lim-open">Unpaid order requests per email</label><input id="lim-open" type="number" name="max_open_orders" value={String(s.max_open_orders)} min={R.maxOpenOrdersPerEmail[0]} max={R.maxOpenOrdersPerEmail[1]} required /><span class="hint">{R.maxOpenOrdersPerEmail[0]}–{R.maxOpenOrdersPerEmail[1]}. Requests that are reserved or waiting for payment.</span></div>
      <div class="field"><label for="lim-ip">New order requests per IP address per hour</label><input id="lim-ip" type="number" name="orders_per_ip_hour" value={String(s.orders_per_ip_hour)} min={R.maxOrdersPerIpPerHour[0]} max={R.maxOrdersPerIpPerHour[1]} required /><span class="hint">{R.maxOrdersPerIpPerHour[0]}–{R.maxOrdersPerIpPerHour[1]}. Stops many addresses holding stock from one place.</span></div>
    </Section>
  ));
});

r.post('/limits', async (c) => {
  const f = await c.req.parseBody();
  const R = LIMIT_RANGES;
  const v = { max_per_piece: int(f.max_per_piece, NaN), max_open_orders: int(f.max_open_orders, NaN), orders_per_ip_hour: int(f.orders_per_ip_hour, NaN) };
  const bad = (n: number, [lo, hi]: readonly [number, number]) => !Number.isInteger(n) || n < lo || n > hi;
  if (bad(v.max_per_piece, R.maxPerPiece) || bad(v.max_open_orders, R.maxOpenOrdersPerEmail) || bad(v.orders_per_ip_hour, R.maxOrdersPerIpPerHour)) {
    flash(c, 'err', 'A limit is outside its allowed range.');
    return c.redirect('/admin/settings/limits', 303);
  }
  const before = c.var.settings;
  await saveSettings(c.env.DB, v);
  const changed = (Object.keys(v) as (keyof typeof v)[]).filter((k) => v[k] !== before[k]);
  if (changed.length) await logActivity(c, `Order limits changed: ${changed.map((k) => `${k} ${before[k]} → ${v[k]}`).join(', ')}`);
  flash(c, 'ok', 'Saved. The new limits apply to the next order.');
  return c.redirect('/admin/settings/limits', 303);
});

type LogRow = { at: number; admin: string; what: string; subject?: string };

/** Shared reader for the two logs: filters by staff member and text, 50 a page, newest first. */
async function readLog(c: Context<AppEnv>, table: 'cms_pii_access' | 'cms_activity') {
  const who = (c.req.query('who') || '').slice(0, 120);
  const q = (c.req.query('q') || '').trim().slice(0, 120);
  const page = pageNum(c);
  const cols = table === 'cms_activity' ? 'at, admin, what' : 'at, admin, action AS what, subject';
  const where: string[] = [];
  const args: string[] = [];
  if (who) { where.push('admin = ?'); args.push(who); }
  if (q) { where.push(table === 'cms_activity' ? "what LIKE ? ESCAPE '\\'" : "(action LIKE ? ESCAPE '\\' OR subject LIKE ? ESCAPE '\\')"); args.push(like(q)); if (table !== 'cms_activity') args.push(like(q)); }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const { results } = await c.env.DB.prepare(`SELECT ${cols} FROM ${table} ${w} ORDER BY at DESC, id DESC LIMIT ? OFFSET ?`)
    .bind(...args, PAGE_SIZE + 1, (page - 1) * PAGE_SIZE).all<LogRow>();
  const { results: names } = await c.env.DB.prepare(`SELECT DISTINCT admin FROM ${table} ORDER BY admin LIMIT 200`).all<{ admin: string }>();
  return { rows: results.slice(0, PAGE_SIZE), hasNext: results.length > PAGE_SIZE, page, who, q, names: names.map((n) => n.admin) };
}

const LogFilters = ({ action, who, q, names }: { action: string; who: string; q: string; names: string[] }) => (
  <form method="get" action={action} class="row" style="padding:0 16px 12px;gap:8px;align-items:end">
    <div class="field" style="margin:0">
      <label for="log-who">Staff member</label>
      <select id="log-who" name="who">
        <option value="">Everyone</option>
        {names.map((n) => <option value={n} selected={n === who}>{n}</option>)}
      </select>
    </div>
    <div class="field" style="margin:0">
      <label for="log-q">Search</label>
      <input id="log-q" type="search" name="q" value={q} maxlength={120} />
    </div>
    <button class="btn" type="submit">Filter</button>
  </form>
);

const qs = (who: string, q: string) => {
  const p = new URLSearchParams();
  if (who) p.set('who', who);
  if (q) p.set('q', q);
  const t = p.toString();
  return t ? `?${t}` : '';
};

r.get('/privacy', async (c) => {
  const s = c.var.settings;
  const rp = retentionPolicy(s);
  const log = await readLog(c, 'cms_pii_access');
  const base = `/admin/settings/privacy${qs(log.who, log.q)}`;
  return render(c, 'Privacy & data', 'settings', (
    <div class="page">
    <form method="post" action="/admin/settings/privacy">
      <PageHeader title="Privacy & data" back="/admin/settings" />
      <Annotated id="pv-del" title="What is deleted, and when" about="An hourly job removes the buyer's name, address, phone, note and email. The order id, date, items, amounts and country stay as an anonymous sales record.">
      <div class="card">
        <ul style="margin:0;padding-left:18px;line-height:1.7">
          <li>{rp.afterDeliveryDays ? `${rp.afterDeliveryDays} days after delivery` : 'Delivered orders: kept until you erase them'}, {rp.afterShippingNoScanDays ? `or ${rp.afterShippingNoScanDays} days after shipping when there is no delivery scan` : 'and orders shipped without a delivery scan are kept until you erase them'}.</li>
          <li>When an order closes unpaid (cancelled, expired, or a request never invoiced): the address and phone about an hour later; {rp.contactAfterCloseDays ? `the name and email ${rp.contactAfterCloseDays} days after that, so you can still contact the buyer` : 'the name and email at the same time'}.</li>
          <li>{rp.expiredInvoiceDays} days after an invoice runs out unpaid, the order is closed and its stock returns.</li>
          <li>Accounts and newsletter signups never confirmed: after {RETENTION.unconfirmedDays} days{mailConfigured(c.env) ? '' : ' (paused until email is set up, since nobody can confirm without it)'}.</li>
          <li>This access log and the activity log: after {rp.accessLogDays} days.</li>
        </ul>
      </div>
      </Annotated>
      <Annotated id="pv-keep" title="How long to keep buyer details" about="The defaults keep as little as a shop needs. If your accounting or tax rules make you keep order records longer, set the periods here. Keep them no longer than the law requires.">
      <div class="card">
        <div class="field">
          <label for="retain-delivered">After delivery (days)</label>
          <input id="retain-delivered" type="number" name="retain_delivered_days" value={String(rp.afterDeliveryDays)} min="0" max={String(RETENTION_MAX_DAYS)} />
          <span class="hint">Default {RETENTION_DEFAULTS.afterDeliveryDays}. 0 keeps them until you erase them by hand. Up to {RETENTION_MAX_DAYS} (10 years).</span>
        </div>
        <div class="field mt-12">
          <label for="retain-shipped">After shipping, with no delivery scan (days)</label>
          <input id="retain-shipped" type="number" name="retain_shipped_days" value={String(rp.afterShippingNoScanDays)} min="0" max={String(RETENTION_MAX_DAYS)} />
          <span class="hint">Default {RETENTION_DEFAULTS.afterShippingNoScanDays}. 0 keeps them until you erase them by hand.</span>
        </div>
        <div class="field mt-12">
          <label for="retain-contact">Name and email after an unpaid order closes (days)</label>
          <input id="retain-contact" type="number" name="retain_closed_contact_days" value={String(rp.contactAfterCloseDays)} min="0" max={String(RETENTION_MAX_DAYS)} />
          <span class="hint">Default {RETENTION_DEFAULTS.contactAfterCloseDays}, so you can still write to a buyer whose order slipped through. 0 erases them with the address.</span>
        </div>
        <div class="field mt-12">
          <label for="retain-invoice">Close orders whose invoice ran out after (days)</label>
          <input id="retain-invoice" type="number" name="retain_expired_invoice_days" value={String(rp.expiredInvoiceDays)} min="1" max="90" />
          <span class="hint">Default {RETENTION_DEFAULTS.expiredInvoiceDays}. From 1 to 90.</span>
        </div>
        <div class="field mt-12">
          <label for="retain-log">Access and activity logs (days)</label>
          <input id="retain-log" type="number" name="retain_log_days" value={String(rp.accessLogDays)} min="30" max={String(RETENTION_MAX_DAYS)} />
          <span class="hint">Default {RETENTION_DEFAULTS.accessLogDays}. From 30 to {RETENTION_MAX_DAYS}.</span>
        </div>
      </div>
      </Annotated>
      <Annotated id="pv-exp" title="Unpaid order requests" about="Requests that never get an invoice hold stock and personal data. Expiring them returns both.">
      <div class="card">
        <div class="field">
          <label for="expire-order-requests-not-invoiced-within-hours">Expire order requests not invoiced within (hours)</label>
          <input id="expire-order-requests-not-invoiced-within-hours" type="number" name="reserved_expiry_hours" value={String(s.reserved_expiry_hours)} min="0" max="720" />
          <span class="hint">Default 48 hours. 0 turns it off, and unpaid requests then hold their stock until you cancel them. Expired requests return their stock and are erased as above.</span>
        </div>
      </div>
      </Annotated>
      <div class="save-bar"><button class="btn btn-primary" type="submit">Save</button></div>
    </form>
      <div class="card card-flush mt-16">
        <div class="card-h" style="padding:14px 16px 10px"><h2>Data access log</h2><span class="muted">Views, edits, exports and erasures of customer data</span></div>
        <LogFilters action="/admin/settings/privacy" who={log.who} q={log.q} names={log.names} />
        {log.rows.length ? (
          <table class="tbl">
            <thead><tr><th>When</th><th>Who</th><th>What</th><th>Subject</th></tr></thead>
            <tbody>
              {log.rows.map((l) => (
                <tr>
                  <td class="nowrap">{fmtDate(l.at)}</td>
                  <td>{l.admin}</td>
                  <td>{l.what}</td>
                  <td class="mono">{l.subject && isOrderId(l.subject) ? <a href={`/admin/orders/${l.subject}`}>{l.subject}</a> : l.subject}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <div class="empty" style="padding:16px">{log.who || log.q ? 'Nothing matches.' : 'Nothing logged yet.'}</div>}
      </div>
      <Pager page={log.page} hasNext={log.hasNext} base={base} />
    </div>
  ));
});

r.get('/activity', async (c) => {
  const log = await readLog(c, 'cms_activity');
  const base = `/admin/settings/activity${qs(log.who, log.q)}`;
  return render(c, 'Activity log', 'settings', (
    <div class="page-narrow">
      <PageHeader title="Activity log" back="/admin/settings" />
      <div class="card card-flush">
        <div class="card-h" style="padding:14px 16px 10px"><h2>Changes</h2><span class="muted">Edits to products, discounts, collections, content, shipping and the theme · kept {retentionPolicy(c.var.settings).accessLogDays} days</span></div>
        <LogFilters action="/admin/settings/activity" who={log.who} q={log.q} names={log.names} />
        {log.rows.length ? (
          <table class="tbl">
            <thead><tr><th>When</th><th>Who</th><th>What</th></tr></thead>
            <tbody>
              {log.rows.map((l) => (
                <tr><td class="nowrap">{fmtDate(l.at)}</td><td>{l.admin}</td><td>{l.what}</td></tr>
              ))}
            </tbody>
          </table>
        ) : <div class="empty" style="padding:16px">{log.who || log.q ? 'Nothing matches.' : 'Nothing logged yet.'}</div>}
      </div>
      <Pager page={log.page} hasNext={log.hasNext} base={base} />
    </div>
  ));
});

r.post('/privacy', async (c) => {
  const f = await c.req.parseBody();
  const hours = Math.min(720, Math.max(0, int(f.reserved_expiry_hours, 0)));
  const before = retentionPolicy(c.var.settings);
  const patch: Partial<Settings> = { reserved_expiry_hours: hours };
  for (const [key, [field, min, max]] of Object.entries(RETENTION_SETTINGS) as [RetentionSettingKey, (typeof RETENTION_SETTINGS)[RetentionSettingKey]][]) {
    if (f[key] === undefined) continue;
    patch[key] = Math.min(max, Math.max(min, int(f[key], before[field])));
  }
  await saveSettings(c.env.DB, patch);
  await logAccess(c, 'Changed order-request expiry', hours ? `${hours} h` : 'off');
  const after = retentionPolicy({ ...c.var.settings, ...patch });
  const changed = (Object.keys(after) as (keyof typeof after)[]).filter((k) => after[k] !== before[k]).map((k) => `${k} ${before[k]} → ${after[k]}`);
  if (changed.length) await logAccess(c, 'Changed retention periods', changed.join(', '));
  flash(c, 'ok', 'Saved.');
  return c.redirect('/admin/settings/privacy', 303);
});

r.get('/checkout', async (c) => {
  const p = paymentPolicy;
  const s = c.var.settings;
  const R = PAYMENT_RANGES;
  const savedNames = Object.keys(await savedSecrets(c.env));
  const fromAdmin = BTCPAY_NAMES.some((n) => savedNames.includes(n));
  const connected = !!(c.env.BTCPAY_URL && c.env.BTCPAY_STORE_ID && c.env.BTCPAY_API_KEY && c.env.BTCPAY_WEBHOOK_SECRET);
  const app = paymentAppOf(s.payment_app, c.env.BTCPAY_API_KEY);
  const webhookUrl = `${(c.env.PUBLIC_URL || new URL(c.req.url).origin).replace(/\/$/, '')}/api/cms/btcpay/webhook`;
  const isOwner = c.var.admin!.role === 'owner';
  const unpaid = isOwner ? await unpaidInvoices(c) : 0;
  const needsCode = isOwner && (await hasTotp(c.env.DB, c.var.admin!.id));
  const ok = (b: boolean) => (b ? <span class="badge b-ok">Set</span> : <span class="badge b-bad">Missing</span>);
  return render(c, 'Payments', 'settings', (
    <div class="page">
      <PageHeader title="Payments" back="/admin/settings" />
      <Annotated id="pay-terms" title="Payment terms" about={<>Invoices and the pages that explain them follow these terms. A change applies to the next invoice; invoices already open keep the terms they were created with. Defaults come from <span class="mono">store.config.ts</span>.</>}>
      {c.var.admin!.role === 'owner' ? (
        <form class="card" method="post" action="/admin/settings/checkout">
          <label class="check"><input type="checkbox" name="pay_signed_off" value="1" checked={!!s.pay_signed_off} /> I have reviewed these terms</label>
          <p class="hint">Shown below as "signed off". Leave it off while the numbers are still samples.</p>
          <div class="field"><label for="pay-conf">Confirmations before shipping</label><select id="pay-conf" name="pay_confirmations">{confirmationChoices(s.payment_app).map((n) => <option value={String(n)} selected={supportedConfirmations(s.pay_confirmations, s.payment_app) === n}>{n}</option>)}</select><span class="hint">On-chain confirmations before a paid order may ship. {s.payment_app === 'opentill' ? <>{app.short} waits for the number its own dashboard shows (Settings → Confirmations), and for more on large amounts. Choose the same number here, so your shop tells buyers the truth.</> : <>These are the counts the payment app can wait for. Now: speed policy <span class="mono">{speedPolicy()}</span>.</>}</span></div>
          <div class="field"><label for="pay-hours">Invoice window (hours)</label><input id="pay-hours" type="number" name="pay_invoice_hours" value={String(s.pay_invoice_hours)} min={R.invoiceHours[0]} max={R.invoiceHours[1]} required /><span class="hint">The BTC amount is fixed for this long. {R.invoiceHours[0]}–{R.invoiceHours[1]}.</span></div>
          <div class="field"><label for="pay-over">Return overpayments from</label><input id="pay-over" type="text" inputmode="decimal" name="pay_overpay" value={centsToInput(s.pay_overpay_cents)} required /><span class="hint">In {CURRENCY}. An overpayment at or above this is returned minus the network fee, by hand (in BTCPay, or from your wallet with Bitpify Payments).</span></div>
          <label class="check"><input type="checkbox" name="pay_auto_invoice" value="1" checked={!!s.pay_auto_invoice} /> Create the invoice at checkout</label>
          <p class="hint">Off means you approve each order by hand: checkout takes order requests even before a payment app (Bitpify Payments or BTCPay Server) is connected, the buyer is emailed at once that the request arrived (nothing is charged), and in Orders you approve it (quote shipping, create the invoice) or decline it (the buyer is emailed). Requests nobody approves release their stock after the expiry set in Settings → Privacy &amp; data.</p>
          <div class="field"><label for="pay-exp">When an unpaid invoice expires</label><select id="pay-exp" name="pay_expiry_stock"><option value="release" selected={s.pay_expiry_stock !== 'hold'}>Give the stock back after the grace period</option><option value="hold" selected={s.pay_expiry_stock === 'hold'}>Keep the stock reserved and flag the order</option></select><span class="hint">A partial payment is never released automatically.</span></div>
          <div class="field"><label for="pay-grace">Grace period (minutes)</label><input id="pay-grace" type="number" name="pay_grace_minutes" value={String(s.pay_grace_minutes)} min={R.graceMinutes[0]} max={R.graceMinutes[1]} required /><span class="hint">Wait this long after expiry before releasing stock, so a payment that lands as the invoice expires still completes. 0 releases at once.</span></div>
          <div class="field"><label for="pay-rem">Reminder after (hours)</label><input id="pay-rem" type="number" name="pay_reminder_hours" value={String(s.pay_reminder_hours)} min={R.reminderHours[0]} max={R.reminderHours[1]} required /><span class="hint">One reminder email to an unpaid buyer. 0 turns it off; it must be shorter than the invoice window.</span></div>
          <button class="btn btn-primary" type="submit">Save payment terms</button>
          <p class="hint mt-8">Status: {p.signedOff ? <span class="badge b-ok">Signed off</span> : <span class="badge b-bad">Not signed off</span>} · invoice expiry in the payment app: {invoiceExpiryMinutes()} min · overpayments returned from {overpaymentThresholdLabel()}. Underpayments are flagged "Needs attention"; cancelling restores stock.</p>
        </form>
      ) : (
        <div class="card">
          <p class="muted mt-0">Only the owner can change them.</p>
          <dl class="kv">
            <dt>Signed off</dt><dd>{p.signedOff ? <span class="badge b-ok">Yes</span> : <span class="badge b-bad">No</span>}</dd>
            <dt>Invoice window</dt><dd>{p.invoiceExpiryHours} h → payment app expiration {invoiceExpiryMinutes()} min</dd>
            <dt>Confirmations</dt><dd>{p.confirmationsBeforeShipment}{s.payment_app === 'opentill' ? null : <> → payment app speed policy <span class="mono">{speedPolicy()}</span></>}</dd>
            <dt>Overpayment</dt><dd>returned from {overpaymentThresholdLabel()} (minus network fee)</dd>
          </dl>
        </div>
      )}
      </Annotated>
      <Annotated id="pay-btcpay" title="Payment app" about="The app that creates invoices and tells the shop when they are paid. Bitpify Payments and BTCPay Server work side by side: choose the one you run. Changing it needs your password, is tested against the server first, and every owner is emailed.">
      <div class="card">
        <p class="mt-0">{connected ? <>{app.label}: <span class="badge b-ok">Connected</span> {fromAdmin ? <span class="badge b-info">Saved here</span> : <span class="badge">Worker config</span>}</> : <span class="badge b-bad">Not connected: checkout cannot create invoices yet</span>}</p>
        {/* The cards are the choice itself: radios of the owner's form below, which holds the fields for the chosen app. */}
        <fieldset class="row" style="border:0;padding:0;margin:0 0 12px;align-items:stretch" disabled={!isOwner}>
          <legend class="sr-only">Payment app</legend>
          {PAYMENT_APPS.map((a) => (
            <label class="radio-card" style="flex:1 1 240px;margin:0">
              <input type="radio" name="app" value={a.id} form="pay-app" checked={a.id === app.id} />
              <div><b>{a.label}</b>{connected && a.id === app.id ? <> <span class="badge b-ok">In use</span></> : null}<div class="muted">{a.about}</div></div>
            </label>
          ))}
        </fieldset>
        <dl class="kv">
          <dt>Server</dt><dd class="mono">{c.env.BTCPAY_URL || '—'}</dd>
          <dt>Store ID</dt><dd class="mono">{c.env.BTCPAY_STORE_ID || '—'}</dd>
          <dt>API key</dt><dd>{ok(!!c.env.BTCPAY_API_KEY)}</dd>
          <dt>Webhook secret</dt><dd>{ok(!!c.env.BTCPAY_WEBHOOK_SECRET)}</dd>
          <dt>Webhook URL</dt><dd class="mono">{webhookUrl}</dd>
          <dt>Payment methods</dt><dd>{c.env.BTCPAY_PAYMENT_METHODS ? <span class="mono">{c.env.BTCPAY_PAYMENT_METHODS}</span> : <span class="muted">store default — keep Lightning off (policy is on-chain only)</span>}</dd>
        </dl>
        {c.var.admin!.role === 'owner' ? (
          <form id="pay-app" method="post" action="/admin/settings/checkout/btcpay" class="mt-16" autocomplete="off" aria-label="Payment app connection">
            <p class="hint mt-0">To switch app, select it above and enter its server address, store id, API key and webhook secret here. The old values belong to the other app.</p>
            <p class="hint mt-0">Leave a field empty to keep its current value (a new server address needs its API key and webhook secret entered again). Before anything is saved, Bitpify asks the server whether the key belongs to this store and may create, read and cancel invoices. Keys are stored encrypted and never shown again. Every owner is emailed when this changes.</p>
            <div class="field"><label for="bp-url">Server address</label><input id="bp-url" type="text" name="BTCPAY_URL" placeholder="https://pay.yourshop.com" maxlength={200} /></div>
            <div class="field"><label for="bp-store">Store ID</label><input id="bp-store" type="text" name="BTCPAY_STORE_ID" maxlength={64} /><span class="hint">{PAYMENT_APPS.map((a) => `${a.short}: ${a.where.store}`).join(' ')}</span></div>
            <div class="field"><label for="bp-key">API key</label><input id="bp-key" type="password" name="BTCPAY_API_KEY" maxlength={130} /><span class="hint">{PAYMENT_APPS.map((a) => `${a.short}: ${a.where.key}`).join(' ')}</span></div>
            <div class="field"><label for="bp-wh">Webhook secret</label><input id="bp-wh" type="password" name="BTCPAY_WEBHOOK_SECRET" maxlength={200} /><span class="hint">The secret of the webhook in your payment app that points at the Webhook URL above, for all invoice events. The app cannot confirm it for us: if it is wrong, webhooks are refused and payments are picked up by the periodic check instead.</span></div>
            {unpaid ? <label class="check"><input type="checkbox" name="ack" value="1" /> {unpaid} unpaid {unpaid === 1 ? 'invoice was' : 'invoices were'} created on the current store. If I change the server or the store id, their payments will not update here and I will handle them in the payment app.</label> : null}
            <ConfirmPassword c={c} id="bp-pw" about="This decides where buyers pay. Every owner is emailed when it changes, and the change is logged without the values."
              actions={<div class="row" style="gap:8px"><button class="btn btn-primary" type="submit" name="action" value="save">Test and save</button><button class="btn" type="submit" name="action" value="test">Test only</button></div>}>
              {needsCode ? <div class="field"><label for="bp-code">Authenticator code</label><input id="bp-code" type="text" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength={12} /><span class="hint">Needed to save. Not needed for "Test only".</span></div> : null}
            </ConfirmPassword>
          </form>
        ) : <p class="hint mt-8">Only the owner can change the connection.</p>}
        {c.var.admin!.role === 'owner' && fromAdmin ? (
          <form method="post" action="/admin/settings/checkout/btcpay/reset" class="mt-16">
            <p class="hint mt-0">Go back to the values in the Worker configuration (the saved ones are deleted).</p>
            {unpaid ? <label class="check"><input type="checkbox" name="ack" value="1" /> {unpaid} unpaid {unpaid === 1 ? 'invoice was' : 'invoices were'} created on the current store; I will handle {unpaid === 1 ? 'it' : 'them'} in the payment app.</label> : null}
            <ConfirmPassword c={c} id="bp-pw2" about="Buyers will pay through the payment app set in the Worker configuration again."
              actions={<button class="btn btn-danger" type="submit" data-confirm="Delete the saved connection and use the Worker configuration again?">Use the Worker configuration</button>}>
              {needsCode ? <div class="field"><label for="bp-code2">Authenticator code</label><input id="bp-code2" type="text" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength={12} /></div> : null}
            </ConfirmPassword>
          </form>
        ) : null}
        <p class="hint mt-8">The accepted payment methods (<span class="mono">BTCPAY_PAYMENT_METHODS</span>) stay in the Worker configuration. They apply to BTCPay Server only: Bitpify Payments takes on-chain Bitcoin.</p>
      </div>
      </Annotated>
      {isOwner ? (
        <Annotated id="pay-txid" title="Transaction link for buyers" about="Off by default. Show the buyer the Bitcoin transaction of their payment, on the order page and in the payment email, with a link to a block explorer you choose.">
          <form class="card" method="post" action="/admin/settings/checkout/txid">
            <div class="field">
              <label for="txid_explorer">Explorer link</label>
              <input id="txid_explorer" type="url" name="txid_explorer" value={s.txid_explorer} placeholder="https://explorer.example.com/tx/{txid}" maxlength={300} />
              <span class="hint">Must start with https:// and contain <span class="mono">{'{txid}'}</span>. Leave empty to show nothing. Clicking the link tells that explorer someone looked up the transaction, so pick one you trust (or run your own). The transaction id is always kept for you in the order's payment details.</span>
            </div>
            <button class="btn btn-primary" type="submit">Save</button>
          </form>
        </Annotated>
      ) : null}
    </div>
  ));
});

r.post('/checkout/txid', async (c) => {
  if (c.var.admin!.role !== 'owner') return c.text('Forbidden', 403);
  const f = await c.req.parseBody();
  const raw = typeof f.txid_explorer === 'string' ? f.txid_explorer.trim() : '';
  const link = parseExplorerTemplate(raw);
  if (raw && !link) { flash(c, 'err', 'The explorer link must start with https:// and contain {txid}.'); return c.redirect('/admin/settings/checkout', 303); }
  await saveSettings(c.env.DB, { txid_explorer: link });
  await logActivity(c, link ? 'Transaction link for buyers turned on' : 'Transaction link for buyers turned off');
  flash(c, 'ok', link ? 'Saved. Buyers now see the transaction of their payment.' : 'Saved. Buyers no longer see the transaction.');
  return c.redirect('/admin/settings/checkout', 303);
});

/** A fresh authenticator code for the most sensitive changes, when the owner has an authenticator app. A stolen session plus a guessed or leaked password is then not enough. */
async function stepUp(c: Context<AppEnv>, code: unknown): Promise<string | null> {
  const me = c.var.admin!;
  if (!(await hasTotp(c.env.DB, me.id))) return null;
  if (await tooManyAttempts(c, 'admin2fa', me.id)) return 'Too many attempts — wait 15 minutes.';
  const v = str(code, 12);
  if (/^\d{3}\s?\d{3}$/.test(v) && (await verifyTotpLogin(c.env.DB, c.env.PASSWORD_PEPPER ?? '', me.id, v))) { await clearFailures(c, 'admin2fa', me.id); return null; }
  await recordFailure(c, 'admin2fa', me.id);
  return 'Enter the current 6-digit code from your authenticator app.';
}

const unpaidInvoices = async (c: Context<AppEnv>) =>
  (await c.env.DB.prepare("SELECT (SELECT COUNT(*) FROM orders o JOIN cms_order_meta m ON m.order_id = o.id WHERE o.status = 'awaiting_payment' AND m.btcpay_invoice_id IS NOT NULL) + (SELECT COUNT(*) FROM order_edits WHERE status = 'pending' AND invoice_id IS NOT NULL) AS n").first<{ n: number }>())?.n ?? 0;

// ── Payment app connection (Bitpify Payments or BTCPay Server) ──────────────────────────────────────────────────────
// Whoever controls these four values controls where buyers pay, so: owner only, password re-check, tested against the
// real server before anything is saved, throttled, logged without the values, and announced to every owner.
async function announceBtcpay(c: Context<AppEnv>, summary: string) {
  const me = c.var.admin!;
  const owners = (await c.env.DB.prepare("SELECT email FROM cms_admins WHERE role = 'owner'").all<{ email: string }>()).results;
  const what = `The payment app connection of your shop was changed (${summary}) by ${me.email}. Buyers pay through it, so if this was not you, sign in and check Settings → Payments, then reset your password.`;
  const sends = owners.map((o) => sendMail(c.env, { to: o.email, ...securityNoticeEmail(c.var.settings, what) }).catch(() => undefined));
  try { c.executionCtx.waitUntil(Promise.all(sends)); } catch { await Promise.all(sends); }
  try { await notifyOwner(c.env, { title: '⚠️ Payment app connection changed', body: `${summary}\nBy ${me.email}` }, { ctx: c.executionCtx }); } catch { /* no ctx in tests */ }
}

r.post('/checkout/btcpay', async (c) => {
  const me = c.var.admin!;
  const back = '/admin/settings/checkout';
  if (me.role !== 'owner') return c.text('Forbidden', 403);
  if (!c.env.PASSWORD_PEPPER) { flash(c, 'err', 'The Worker is missing its password pepper secret (PASSWORD_PEPPER), so this can\'t be stored. See the README, "After the first deploy".'); return c.redirect(back, 303); }
  const f = await c.req.parseBody();
  const err = await reauth(c, f.current);
  if (err) { flash(c, 'err', err, { field: 'current' }); return c.redirect(back, 303); }

  const local = isLocalDev(c.env, c.req.url, c.req.header('host'));
  const field = (n: string) => (typeof f[n] === 'string' ? (f[n] as string).trim() : '');
  const cur = { BTCPAY_URL: c.env.BTCPAY_URL ?? '', BTCPAY_STORE_ID: c.env.BTCPAY_STORE_ID ?? '', BTCPAY_API_KEY: c.env.BTCPAY_API_KEY ?? '', BTCPAY_WEBHOOK_SECRET: c.env.BTCPAY_WEBHOOK_SECRET ?? '' };
  const next = { ...cur };
  const changed: BtcpayName[] = [];
  const fail = (msg: string) => { flash(c, 'err', `${msg} Nothing was saved.`); return c.redirect(back, 303); };
  // Which app this connection is for. Unchanged unless the form names the other one.
  const curApp = paymentAppOf(c.var.settings.payment_app, cur.BTCPAY_API_KEY);
  const chosen = field('app');
  if (chosen && !isPaymentAppId(chosen)) return fail('Choose Bitpify Payments or BTCPay Server.');
  const nextApp = chosen && isPaymentAppId(chosen) ? paymentAppOf(chosen, '') : curApp;
  const appChanged = nextApp.id !== curApp.id;
  const checks = connectionChecks(nextApp.id);
  for (const name of BTCPAY_NAMES) {
    const v = field(name);
    if (!v) continue;
    let value = v;
    if (name === 'BTCPAY_URL') {
      const r2 = checkServer(v, { loopbackOk: local, ownHost: new URL(c.req.url).hostname });
      if (!r2.ok) return fail(r2.error);
      value = r2.value;
    } else {
      const bad = local ? null : checks[name](v); // local development talks to a mock with short keys
      if (bad) return fail(bad);
    }
    if (!local && (await isPublishedExample(name, value))) return fail('That is the example value from the docs, not a real one.');
    if (value !== cur[name]) { next[name] = value; changed.push(name); }
  }
  const action = f.action === 'test' ? 'test' : 'save';
  // The old server, store, key and secret belong to the other app, so none of them carries over.
  if (appChanged && (!field('BTCPAY_URL') || !field('BTCPAY_STORE_ID') || !field('BTCPAY_API_KEY') || (action === 'save' && !field('BTCPAY_WEBHOOK_SECRET')))) {
    return fail(`Switching to ${nextApp.label} needs its server address, store id, API key${action === 'save' ? ' and webhook secret' : ''} entered too.`);
  }
  // The saved key and secret only ever go to the server they were saved for. A new address needs them typed again,
  // so "Test only" with a stolen session cannot send the live API key to a server of the attacker's choosing.
  if (changed.includes('BTCPAY_URL') && (!field('BTCPAY_API_KEY') || (action === 'save' && !field('BTCPAY_WEBHOOK_SECRET')))) {
    return fail(action === 'save' ? 'A new server address needs its API key and webhook secret entered too.' : 'A new server address needs its API key entered too.');
  }
  if (action === 'save') { const e2 = await stepUp(c, f.code); if (e2) return fail(e2); }
  if (action === 'save' && !changed.length && !appChanged) return fail('Nothing to change.');
  if (!next.BTCPAY_URL || !next.BTCPAY_STORE_ID || !next.BTCPAY_API_KEY) return fail('Enter the server address, store id and API key to connect.');

  const identityChanged = changed.includes('BTCPAY_URL') || changed.includes('BTCPAY_STORE_ID') || appChanged;
  // Moving payments to another server or store is the change a stolen session would want most. Once a connection exists it
  // needs an authenticator app on the account, so the step-up code below always applies (a passkey alone cannot be re-checked in a form).
  if (action === 'save' && identityChanged && cur.BTCPAY_URL && cur.BTCPAY_STORE_ID && !local && !(await hasTotp(c.env.DB, me.id))) {
    return fail('To move payments to another server or store, first add an authenticator app in Settings → Staff (it asks for a code here).');
  }
  if (action === 'save' && identityChanged && f.ack !== '1') {
    const n = await unpaidInvoices(c);
    if (n) return fail(`${n} unpaid ${n === 1 ? 'invoice was' : 'invoices were'} created on the current store: tick the box to confirm you will handle ${n === 1 ? 'it' : 'them'} in the payment app.`);
  }

  // Every outbound test counts (6 per 15 minutes); check and record sit together, right before the request leaves.
  if (await tooManyAttempts(c, 'btcpay', me.id)) return fail('Too many tests — wait 15 minutes.');
  await recordFailure(c, 'btcpay', me.id);
  const webhookUrl = `${(c.env.PUBLIC_URL || new URL(c.req.url).origin).replace(/\/$/, '')}/api/cms/btcpay/webhook`;
  const rep = await testConnection({ url: next.BTCPAY_URL, storeId: next.BTCPAY_STORE_ID, apiKey: next.BTCPAY_API_KEY }, { webhookUrl, app: nextApp.id, shopOrigin: new URL(webhookUrl).origin });
  const short = (t: string) => (t.length > 700 ? `${t.slice(0, 697)}…` : t);
  if (!rep.ok) { flash(c, 'err', short(`${rep.problems.join(' ')} Nothing was saved.`)); return c.redirect(back, 303); }
  if (action === 'test') { flash(c, 'ok', short(`The server accepted the connection. ${rep.notes.join(' ')}`)); return c.redirect(back, 303); }

  const t = now();
  const stmts = [];
  for (const n of changed) {
    stmts.push(c.env.DB.prepare('INSERT INTO integration_secrets(name, value, updated_at, updated_by) VALUES (?, ?, ?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by')
      .bind(n, await sealSecret(c.env.PASSWORD_PEPPER, n, next[n]), t, me.id));
  }
  await c.env.DB.batch(stmts);
  forgetSecrets();
  await saveSettings(c.env.DB, { payment_app: nextApp.id });
  const label = (n: BtcpayName) => ({ BTCPAY_URL: 'server', BTCPAY_STORE_ID: 'store id', BTCPAY_API_KEY: 'API key', BTCPAY_WEBHOOK_SECRET: 'webhook secret' })[n];
  const host = (u: string) => { try { return new URL(u).host; } catch { return '?'; } };
  const summary = [...(appChanged ? [`app ${curApp.label} → ${nextApp.label}`] : []), ...changed.map((n) => (n === 'BTCPAY_URL' ? `server ${host(cur.BTCPAY_URL) || 'none'} → ${host(next.BTCPAY_URL)}` : `${label(n)} replaced`))].join(', ');
  await logAccess(c, 'Changed the payment app connection', summary);
  await logActivity(c, `Payment app connection changed: ${summary}`);
  await announceBtcpay(c, summary);
  flash(c, 'ok', short(`Saved and tested. ${rep.notes.join(' ')}`));
  return c.redirect(back, 303);
});

r.post('/checkout/btcpay/reset', async (c) => {
  const me = c.var.admin!;
  if (me.role !== 'owner') return c.text('Forbidden', 403);
  const f = await c.req.parseBody();
  const err = await reauth(c, f.current);
  if (err) { flash(c, 'err', err, { field: 'current' }); return c.redirect('/admin/settings/checkout', 303); }
  const e2 = await stepUp(c, f.code);
  if (e2) { flash(c, 'err', e2); return c.redirect('/admin/settings/checkout', 303); }
  const open = await unpaidInvoices(c);
  if (open && f.ack !== '1') { flash(c, 'err', `${open} unpaid ${open === 1 ? 'invoice was' : 'invoices were'} created on the current store: tick the box to confirm you will handle ${open === 1 ? 'it' : 'them'} in the payment app.`); return c.redirect('/admin/settings/checkout', 303); }
  await c.env.DB.prepare(`DELETE FROM integration_secrets WHERE name IN (${BTCPAY_NAMES.map(() => '?').join(',')})`).bind(...BTCPAY_NAMES).run();
  forgetSecrets();
  await saveSettings(c.env.DB, { payment_app: '' });
  await logAccess(c, 'Changed the payment app connection', 'saved values removed, Worker configuration in use');
  await logActivity(c, 'Payment app connection reset to the Worker configuration');
  await announceBtcpay(c, 'saved values removed; the Worker configuration is in use again');
  flash(c, 'ok', 'The Worker configuration is in use again.');
  return c.redirect('/admin/settings/checkout', 303);
});

r.post('/checkout', async (c) => {
  if (c.var.admin!.role !== 'owner') return c.text('Forbidden', 403);
  const f = await c.req.parseBody();
  const R = PAYMENT_RANGES;
  const cents = parseMoney(f.pay_overpay);
  const v = {
    pay_signed_off: f.pay_signed_off === '1' ? 1 : 0,
    pay_confirmations: int(f.pay_confirmations, NaN),
    pay_invoice_hours: int(f.pay_invoice_hours, NaN),
    pay_overpay_cents: cents ?? NaN,
    pay_auto_invoice: f.pay_auto_invoice === '1' ? 1 : 0,
    pay_expiry_stock: f.pay_expiry_stock === 'hold' ? 'hold' : 'release',
    pay_grace_minutes: int(f.pay_grace_minutes, NaN),
    pay_reminder_hours: int(f.pay_reminder_hours, NaN),
  };
  const out = (n: number, [lo, hi]: readonly [number, number]) => !Number.isInteger(n) || n < lo || n > hi;
  const choices = confirmationChoices(c.var.settings.payment_app);
  const problem = !choices.includes(v.pay_confirmations) ? `Choose ${choices.slice(0, -1).join(', ')} or ${choices[choices.length - 1]} confirmations.`
    : out(v.pay_invoice_hours, R.invoiceHours) ? 'The invoice window is outside its range.'
    : out(v.pay_overpay_cents, R.overpayCents) ? 'Enter the overpayment threshold as an amount, such as 5.00.'
    : out(v.pay_grace_minutes, R.graceMinutes) ? 'The grace period is outside its range.'
    : out(v.pay_reminder_hours, R.reminderHours) ? 'The reminder time is outside its range.'
    : v.pay_reminder_hours >= v.pay_invoice_hours && v.pay_reminder_hours !== 0 ? 'The reminder must come before the invoice expires (or be 0 for none).'
    : null;
  if (problem) { flash(c, 'err', problem); return c.redirect('/admin/settings/checkout', 303); }
  const before = c.var.settings;
  await saveSettings(c.env.DB, v);
  const changed = (Object.keys(v) as (keyof typeof v)[]).filter((k) => String(v[k]) !== String(before[k]));
  if (changed.length) await logActivity(c, `Payment terms changed: ${changed.map((k) => `${k} ${before[k]} → ${v[k]}`).join(', ')}`);
  flash(c, 'ok', 'Saved. The new terms apply to the next invoice.');
  return c.redirect('/admin/settings/checkout', 303);
});

// Product reviews (core/reviews.ts): off by default.
r.get('/reviews', (c) => {
  const s = c.var.settings;
  const [lo, hi] = REQUEST_DAYS_RANGE;
  return render(c, 'Product reviews', 'settings', (
    <Section title="Product reviews" action="/admin/settings/reviews" about="Star ratings and written reviews on product pages. Nothing appears before you approve it in Products → Reviews.">
      <label class="check mb-12"><input type="checkbox" name="reviews_enabled" value="1" checked={!!s.reviews_enabled} /> Show product reviews</label>
      <p class="hint mt-0">Turns on the Product reviews section of the product template, the review form, stars on product cards, and the rating in the product's structured data for search engines. All of it counts approved reviews only. Off hides all of it; saved reviews are kept.</p>
      <div class="field"><label for="rv-days">Ask buyers for a review</label>
        <div class="hstack"><input id="rv-days" type="number" name="review_request_days" min={lo} max={hi} step="1" value={String(s.review_request_days)} style="max-width:110px" /> <span>days after delivery</span></div>
        <span class="hint">One email per order, with a link for each product that gives the review a verified-buyer badge. 0 sends none. Never sent to people who unsubscribed, and at most {hi} days, because buyer details are erased 30 days after delivery. An order counts as delivered when tracking says so, when you mark it delivered, or at payment for downloads.</span>
      </div>
      <p class="hint">Verified buyer: the reviewer proved the email of a delivered order with the product, through the emailed link, the order page, or their signed-in account. An email typed into the public form never earns the badge. Reviews show the first name and initial, and are deleted when the customer deletes their account.</p>
    </Section>
  ));
});

r.post('/reviews', async (c) => {
  const f = await c.req.parseBody();
  const days = Number(f.review_request_days);
  const [lo, hi] = REQUEST_DAYS_RANGE;
  if (!Number.isInteger(days) || days < lo || days > hi) { flash(c, 'err', `Days after delivery: a whole number from ${lo} to ${hi}.`); return c.redirect('/admin/settings/reviews', 303); }
  const v = { reviews_enabled: f.reviews_enabled === '1' ? 1 : 0, review_request_days: days };
  const before = c.var.settings;
  await saveSettings(c.env.DB, v);
  if (before.reviews_enabled !== v.reviews_enabled || before.review_request_days !== v.review_request_days) await logActivity(c, `Product reviews: ${v.reviews_enabled ? 'on' : 'off'}, request after ${v.review_request_days} days`);
  flash(c, 'ok', 'Saved.');
  return c.redirect('/admin/settings/reviews', 303);
});

// Store credit (lib/credit.ts). Owner only: it is money the shop owes.
r.get('/store-credit', async (c) => {
  const owed = await outstandingCredit(c.env.DB);
  return render(c, 'Store credit', 'settings', (
    <Section title="Store credit" action="/admin/settings/store-credit" about="A balance per customer account that pays part or all of an order. Off until you turn it on.">
      <label class="check mb-12"><input type="checkbox" name="store_credit" value="1" checked={!!c.var.settings.store_credit} /> Offer store credit</label>
      <p class="hint mt-0">Customers with a verified email see their balance and can use it at checkout; the Bitcoin invoice is for the rest (at least {money(MIN_BITCOIN_REMAINDER_CENTS)}). Add or remove credit on a customer’s page; an order’s page can refund to credit. Off hides all of it from customers; balances are kept.</p>
      <p>Outstanding now: <b>{money(owed)}</b></p>
      <p class="hint">Outstanding credit is money you owe your customers. Ask your accountant how to book it, and check the rules on expiry and cash refunds where you sell: Bitpify sets no expiry.</p>
    </Section>
  ));
});

r.post('/store-credit', async (c) => {
  const f = await c.req.parseBody();
  const v = { store_credit: f.store_credit === '1' ? 1 : 0 };
  const before = c.var.settings.store_credit;
  await saveSettings(c.env.DB, v);
  if (before !== v.store_credit) await logActivity(c, `Store credit: ${v.store_credit ? 'on' : 'off'}`);
  flash(c, 'ok', 'Saved.');
  return c.redirect('/admin/settings/store-credit', 303);
});

// Gift cards (lib/giftcards.ts). Owner only, like store credit.
r.get('/gift-cards', async (c) => {
  const owed = await outstandingGiftCards(c.env.DB);
  return render(c, 'Gift cards', 'settings', (
    <Section title="Gift cards" action="/admin/settings/gift-cards" about="A product whose code, emailed once the order is paid, pays at checkout. Off until you turn it on.">
      <label class="check mb-12"><input type="checkbox" name="gift_cards" value="1" checked={!!c.var.settings.gift_cards} /> Sell gift cards</label>
      <p class="hint mt-0">Then set a product’s <b>Delivery</b> to <b>Gift card</b>; its price, or its variants’ prices, are the values on sale. Gift cards are paid in bitcoin, get no discount and no VAT when sold (VAT applies to what they later buy). Turning this off stops sales; cards already sold can still be spent.</p>
      <p>Outstanding now: <b>{money(owed)}</b> · <a href="/admin/gift-cards">All gift cards</a></p>
      <p class="hint">Outstanding cards are money you owe their holders. Ask your accountant how to book them, and check the rules on expiry where you sell: Bitpify sets no expiry.</p>
    </Section>
  ));
});

r.post('/gift-cards', async (c) => {
  const f = await c.req.parseBody();
  const v = { gift_cards: f.gift_cards === '1' ? 1 : 0 };
  const before = c.var.settings.gift_cards;
  await saveSettings(c.env.DB, v);
  if (before !== v.gift_cards) await logActivity(c, `Gift cards: ${v.gift_cards ? 'on' : 'off'}`);
  flash(c, 'ok', 'Saved.');
  return c.redirect('/admin/settings/gift-cards', 303);
});

// Checkout text: the optional checkbox and the "Why shop with us" card beside the cart.
r.get('/checkout-text', (c) => {
  const s = c.var.settings;
  const items = parseReassurance(s.reassurance) ?? [];
  const rows = Array.from({ length: REASSURANCE_MAX }, (_, i) => items[i] ?? { title: '', text: '' } as ReassuranceItem);
  return render(c, 'Checkout text', 'settings', (
    <Section title="Checkout text" action="/admin/settings/checkout-text" about="An optional checkbox buyers can tick, and the short points beside the cart that answer common doubts.">
      <label class="check mb-12"><input type="checkbox" name="abandoned_checkouts" value="1" checked={!!s.abandoned_checkouts} /> Save checkouts that aren't completed</label>
      <p class="hint mt-0">Once a shopper types their email at checkout, the cart is saved so you can see it in <a href="/admin/orders/abandoned">Orders → Abandoned checkouts</a> and email them a link back to it. The checkout page says so under the email field. Saved checkouts are deleted after 30 days, and as soon as the order is sent.</p>
      <div class="field"><label for="phone-policy">Phone number</label>
        <select id="phone-policy" name="phone_policy">
          <option value="required" selected={s.phone_policy === 'required' || !PHONE_POLICIES.includes(s.phone_policy as any)}>Required for orders that ship</option>
          <option value="optional" selected={s.phone_policy === 'optional'}>Optional</option>
          <option value="off" selected={s.phone_policy === 'off'}>Don't ask</option>
        </select>
        <span class="hint">Applies to checkout and saved addresses for orders that ship. With "Don't ask", no phone number is collected or kept. Some carriers need one for delivery (a courier may call), so check yours first. Carts of only downloads never ask.</span></div>
      <h2 class="mb-8 mt-16">Tips</h2>
      <label class="check mb-12"><input type="checkbox" name="tips_enabled" value="1" checked={!!s.tips_enabled} /> Offer a tip at checkout</label>
      <p class="hint mt-0">Off by default. Buyers see "No tip" first and can add one of your percentages or their own amount. A percentage is of the items after discounts. The tip is added to the invoice as its own line, with no VAT or shipping on it, and shows on the order.</p>
      <div class="row">
        <div class="field"><label for="tip-pcts">Suggested percentages</label><input id="tip-pcts" type="text" name="tip_percents" value={s.tip_percents} maxlength={20} placeholder="5, 10, 15" /><span class="hint">Up to {MAX_TIP_PERCENTS} whole numbers, separated by commas. Leave empty to offer only a custom amount.</span></div>
        <div class="field"><label for="tip-max">Largest tip</label><div class="hstack"><input id="tip-max" type="number" name="tip_max_percent" min={TIP_PERCENT_RANGE[0]} max={TIP_PERCENT_RANGE[1]} step="1" value={String(s.tip_max_percent)} style="max-width:110px" /> <span>% of the items</span></div><span class="hint">A cap on every tip, custom amounts included.</span></div>
      </div>
      <label class="check mb-12"><input type="checkbox" name="tip_custom" value="1" checked={!!s.tip_custom} /> Let buyers type their own tip amount</label>
      <div class="field"><label for="ack">Optional checkout checkbox</label><input id="ack" type="text" name="checkout_ack" value={s.checkout_ack} maxlength={300} /><span class="hint">A tick-box buyers may leave empty, for something you want them to confirm. Leave empty for none{FILE_OPTIONAL_ACK ? '; empty here uses the text from store.config.ts' : ''}. Orders record whether it was ticked.</span></div>
      <h2 class="mb-8 mt-16">"Why shop with us" card</h2>
      <p class="hint mt-0">Up to {REASSURANCE_MAX} short points beside the cart. Leave all empty for the built-in three (private by design, Bitcoin invoice, tracked shipping).</p>
      {rows.map((it, i) => (
        <fieldset class="card" style="margin:0 0 12px;padding:12px">
          <legend class="fw-6">Point {i + 1}</legend>
          <div class="field"><label for={`r-t-${i}`}>Title</label><input id={`r-t-${i}`} type="text" name={`title_${i}`} value={it.title} maxlength={60} /></div>
          <div class="field"><label for={`r-x-${i}`}>Text</label><textarea id={`r-x-${i}`} name={`text_${i}`} rows={2} maxlength={240}>{it.text}</textarea></div>
          <div class="row">
            <div class="field"><label for={`r-l-${i}`}>Link text (optional)</label><input id={`r-l-${i}`} type="text" name={`label_${i}`} value={it.link?.label ?? ''} maxlength={40} /></div>
            <div class="field"><label for={`r-h-${i}`}>Link address</label><input id={`r-h-${i}`} type="text" name={`href_${i}`} value={it.link?.href ?? ''} placeholder="/pay-with-bitcoin or https://…" maxlength={300} /></div>
          </div>
        </fieldset>
      ))}
    </Section>
  ));
});

r.post('/checkout-text', async (c) => {
  const f = await c.req.parseBody();
  const items: ReassuranceItem[] = [];
  for (let i = 0; i < REASSURANCE_MAX; i++) {
    const title = str(f[`title_${i}`], 60), text = str(f[`text_${i}`], 240), label = str(f[`label_${i}`], 40), href = str(f[`href_${i}`], 300);
    if (!title && !text && !label && !href) continue;
    items.push({ title, text, ...(label || href ? { link: { href, label } } : {}) });
  }
  const json = items.length ? JSON.stringify(items) : '';
  if (json && !parseReassurance(json)) { flash(c, 'err', 'Each point needs a title and text, and a link needs both its text and an address starting with / or https://.'); return c.redirect('/admin/settings/checkout-text', 303); }
  // Tips (core/pwyw.ts): checked here so the saved offer is exactly what checkout will price. A post without the
  // tip fields (an older form) leaves them as they are.
  const tipForm = f.tip_max_percent !== undefined;
  const tipText = tipForm ? str(f.tip_percents, 40) : c.var.settings.tip_percents;
  const percents = parseTipPercents(tipText);
  const tipMax = tipForm ? Number(f.tip_max_percent) : c.var.settings.tip_max_percent;
  const tokens = tipText.split(/[\s,;]+/).filter(Boolean);
  const tipProblem = !Number.isInteger(tipMax) || tipMax < TIP_PERCENT_RANGE[0] || tipMax > TIP_PERCENT_RANGE[1] ? `Largest tip: a whole number from ${TIP_PERCENT_RANGE[0]} to ${TIP_PERCENT_RANGE[1]}.`
    : tokens.length > MAX_TIP_PERCENTS || percents.length !== tokens.length ? `Suggested percentages: up to ${MAX_TIP_PERCENTS} different whole numbers from 1 to 100, like 5, 10, 15.`
    : percents.some((x) => x > tipMax) ? 'A suggested percentage is above the largest tip.'
    : tipForm && f.tips_enabled === '1' && !percents.length && f.tip_custom !== '1' ? 'To offer tips, add a percentage or let buyers type their own amount.'
    : null;
  if (tipProblem) { flash(c, 'err', tipProblem); return c.redirect('/admin/settings/checkout-text', 303); }
  const tipsBefore = tipSettings(c.var.settings);
  const tips = tipForm
    ? { tips_enabled: f.tips_enabled === '1' ? 1 : 0, tip_percents: percents.join(','), tip_custom: f.tip_custom === '1' ? 1 : 0, tip_max_percent: tipMax }
    : {};
  await saveSettings(c.env.DB, { checkout_ack: str(f.checkout_ack, 300), reassurance: json, abandoned_checkouts: f.abandoned_checkouts === '1' ? 1 : 0, phone_policy: parsePhonePolicy(f.phone_policy), ...tips });
  const tipsAfter = tipSettings({ ...c.var.settings, ...tips });
  if (JSON.stringify(tipsBefore) !== JSON.stringify(tipsAfter)) await logActivity(c, `Tips at checkout: ${tipsAfter.enabled ? `on (${tipsAfter.percents.map((x) => `${x}%`).join(', ') || 'no percentages'}${tipsAfter.custom ? ', custom amount' : ''}, at most ${tipsAfter.maxPercent}%)` : 'off'}`);
  await logActivity(c, 'Checkout text changed');
  flash(c, 'ok', 'Saved.');
  return c.redirect('/admin/settings/checkout-text', 303);
});

/** The key forms are grouped by what they do, so the page reads as three cards, not one per vendor. */
const KEY_CATEGORIES: { title: string; about: string; groups: string[] }[] = [
  { title: 'Email', about: 'Invoices, payment and shipping notices, account emails and the newsletter.', groups: ['email'] },
  { title: 'Order alerts', about: 'Emails to you when an order request arrives, is paid or has a payment problem. They go out once Email (Resend) is connected; ntfy and Telegram are optional extra channels.', groups: ['alerts', 'ntfy', 'telegram'] },
  { title: 'Parcel tracking and labels', about: 'Bitpify checks the carrier and records delivery. A parcel is tracked when it ships with that carrier id. Tracking InPost needs no key: use the carrier id inpost.', groups: ['tracking', 'dhl', 'ukrposhta', 'inpost', 'ups', 'dhl_express', 'dhl_paket', 'fedex'] },
  { title: 'Translation', about: 'Drafts of your products, pages and policies in the other languages the shop sells in. Each draft is marked as a machine translation until someone checks it.', groups: ['translate'] },
];

/** All integration keys in one form: one card per category and a single password confirmation. Saved values are never shown back. */
const IntegrationForms = ({ c, saved }: { c: Context<AppEnv>; saved: string[] }) => {
  const sealed = !!c.env.PASSWORD_PEPPER;
  const env = c.env as unknown as Record<string, unknown>;
  const set = (n: string) => saved.includes(n);
  const have = (n: string) => set(n) || !!env[n];
  return (
    <Annotated id="int-keys" title="Integration keys" about="Paste a key here instead of editing config files. Keys are stored encrypted, never shown again, and win over the Worker variable of the same name. Fill in only what you want to change.">
    <form method="post" action="/admin/settings/integrations" autocomplete="off">
      {!sealed ? <Banner tone="err" title="Keys can't be saved yet.">The Worker needs its password pepper secret (PASSWORD_PEPPER) to encrypt them. See the README, "After the first deploy".</Banner> : null}
      {KEY_CATEGORIES.map((cat) => (
        <div class="card" style="margin-bottom:12px">
          <h3 class="fw-6" style="margin:0">{cat.title}</h3>
          <div class="hint">{cat.about}</div>
          {cat.groups.map((id) => SECRET_GROUPS.find((g) => g.id === id)).filter((g): g is NonNullable<typeof g> => !!g).map((g) => {
            // Email alerts need nothing of their own: they are on once the Resend key is.
            const connected = g.id === 'alerts' ? have('RESEND_API_KEY') : g.fields.filter((f) => !f.optional).every((f) => have(f.name));
            return (
              <fieldset class="key-group">
                <legend><span class="fw-6">{g.title}</span> {connected ? <span class="badge b-ok">Connected</span> : <span class="badge">Not set</span>}</legend>
                <div class="hint">{g.about}</div>
                {g.fields.map((f) => (
                  <div class="field mt-12">
                    <label for={`k-${f.name}`}>{f.label}</label>
                    <input id={`k-${f.name}`} name={f.name} type="password" autocomplete="off" spellcheck={false} maxlength={f.max ?? 300}
                      placeholder={set(f.name) ? 'Saved here — type to replace' : have(f.name) ? 'Set in the Worker config — type to override' : ''} disabled={!sealed} />
                    <div class="hint">{f.hint}</div>
                    {set(f.name) ? <label class="check"><input type="checkbox" name={`clear_${f.name}`} value="1" /> Remove the saved value{env[f.name] ? ' (falls back to the Worker config)' : ''}</label> : null}
                  </div>
                ))}
              </fieldset>
            );
          })}
        </div>
      ))}
      <ConfirmPassword c={c} id="pw-keys" button="Save keys" disabled={!sealed}
        about="Keys decide where order alerts and customer emails go, so changing them needs your password. It applies to everything above, and each change is written to the access log and sent to your other alert channels." />
    </form>
    </Annotated>
  );
};

/** Saves the keys of the given groups. Shared by the one-form page and the per-group endpoint. */
async function saveKeys(c: Context<AppEnv>, groups: SecretGroup[], title: string) {
  const me = c.var.admin!;
  const back = '/admin/settings/notifications';
  if (me.role !== 'owner') return c.text('Forbidden', 403);
  if (!c.env.PASSWORD_PEPPER) { flash(c, 'err', 'The Worker is missing its password pepper secret (PASSWORD_PEPPER), so this can\'t be stored. See the README, "After the first deploy".'); return c.redirect(back, 303); }
  const f = await c.req.parseBody();
  const err = await reauth(c, f.current);
  if (err) { flash(c, 'err', err, { field: 'current' }); return c.redirect(back, 303); }

  const changes: { name: string; value: string | null }[] = [];
  for (const field of groups.flatMap((g) => g.fields)) {
    const v = typeof f[field.name] === 'string' ? (f[field.name] as string) : '';
    if (f[`clear_${field.name}`]) { changes.push({ name: field.name, value: null }); continue; }
    if (!v) continue;
    const bad = await checkSecret(field.name, v);
    if (bad) { flash(c, 'err', `${field.label}: ${bad} Nothing was saved.`); return c.redirect(back, 303); }
    changes.push({ name: field.name, value: v });
  }
  if (!changes.length) { flash(c, 'err', 'Nothing to save: paste a key, or tick "Remove".'); return c.redirect(back, 303); }

  const t = now();
  const stmts = [];
  for (const ch of changes) {
    stmts.push(ch.value === null
      ? c.env.DB.prepare('DELETE FROM integration_secrets WHERE name = ?').bind(ch.name)
      : c.env.DB.prepare('INSERT INTO integration_secrets(name, value, updated_at, updated_by) VALUES (?, ?, ?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by')
        .bind(ch.name, await sealSecret(c.env.PASSWORD_PEPPER, ch.name, ch.value), t, me.id));
  }
  await c.env.DB.batch(stmts);
  forgetSecrets();
  const summary = changes.map((x) => `${x.name} ${x.value === null ? 'removed' : 'saved'}`).join(', ');
  await logAccess(c, 'Changed integration keys', summary);
  // Tell the owner on the channels that were already set up, so a stolen session can't change them silently.
  // c.env still holds the channels as they were before this change.
  try { await notifyOwner(c.env, { title: '🔑 Integration keys changed', body: `${summary}\nBy ${me.email}` }, { ctx: c.executionCtx }); } catch { /* no ctx in tests */ }
  flash(c, 'ok', `${title}: updated. A new key is used within seconds.`);
  return c.redirect(back, 303);
}

r.post('/integrations', (c) => saveKeys(c, SECRET_GROUPS, 'Integration keys'));
r.post('/integrations/:group', async (c) => {
  const group = SECRET_GROUPS.find((g) => g.id === c.req.param('group'));
  return group ? await saveKeys(c, [group], group.title) : c.text('Forbidden', 403);
});

r.get('/notifications', async (c) => {
  // Does the shop seal with the same keys this Worker opens with?
  const mine = { seal: piiKeyId(), index: (await eidx(INDEX_CHECK)).slice(0, 12) };
  const external = !!storeConfig.store.storefrontSeals;
  const shop = external
    ? await fetch(shopLink('/api/pii-check')).then((r) => r.json() as Promise<{ seal: string | null; index: string | null }>).catch(() => null)
    : null;
  const keysMatch = !!shop && shop.seal === mine.seal && shop.index === mine.index;
  const row = (label: string, ok: boolean, hint: string) => (
    <div class="spread" style="padding:10px 0;border-bottom:1px solid var(--border)">
      <div><div class="fw-6">{label}</div><div class="hint">{hint}</div></div>
      {ok ? <span class="badge b-ok">Connected</span> : <span class="badge">Not set</span>}
    </div>
  );
  return render(c, 'Notifications', 'settings', (
    <div class="page">
      <PageHeader title="Notifications & integrations" back="/admin/settings" />
      {c.var.admin!.role === 'owner' ? <IntegrationForms c={c} saved={Object.keys(await savedSecrets(c.env))} /> : <Annotated title="Integration keys"><p class="hint card">Only the owner can enter integration keys.</p></Annotated>}
      {c.var.admin!.role === 'owner' ? (
        <Annotated id="mail-sender" title="Email sender" about="The address every email comes from. Its domain must be verified with your email provider.">
        <form class="card" method="post" action="/admin/settings/notifications/sender">
          <p class="muted mt-0">Currently <span class="mono">{MAIL.from || c.env.MAIL_FROM || 'not set'}</span>{MAIL.from ? '' : ' (from the Worker setting MAIL_FROM)'}.</p>
          <div class="field"><label for="mail-from">Sender address</label><input id="mail-from" type="text" name="mail_from" value={c.var.settings.mail_from} placeholder="Your Shop <orders@yourshop.com>" maxlength={200} /><span class="hint">Like <span class="mono">orders@yourshop.com</span> or <span class="mono">Your Shop &lt;orders@yourshop.com&gt;</span>. The domain must be verified with your email provider (Resend → Domains), or the provider refuses to send. Leave empty to use the Worker setting.</span></div>
          <ConfirmPassword c={c} id="mail-pw" button="Save sender" about="Every email the shop sends uses this address, so changing it needs your password. The change is logged." />
        </form>
        </Annotated>
      ) : null}
      <Annotated id="worker-cfg" title="Worker configuration" about="Set where the shop is deployed, not here. Shown so you can check that each protection is on.">
      <div class="card">
        {row('Cloudflare Access on /admin', accessConfigured(c.env), 'Every admin request must also carry a valid Access JWT. CF_ACCESS_TEAM_DOMAIN / CF_ACCESS_AUD')}
        {row('Turnstile on checkout, sign-up and password reset', !!c.env.TURNSTILE_SECRET_KEY, 'Required: without it these forms refuse. PUBLIC_TURNSTILE_SITE_KEY / TURNSTILE_SECRET_KEY')}
        {row('Customer-data encryption', !!piiKeyId(), `Names, addresses, phones and emails are stored sealed; only this Worker can open them. Key ${piiKeyId() ?? 'not loaded'}. PII_SEAL_PUBLIC_KEY / PII_SEAL_PRIVATE_KEY / PII_INDEX_KEY`)}
        {external ? row('Storefront uses the same keys', keysMatch, shop ? `Shop: seal ${shop.seal ?? 'none'}, index ${shop.index ?? 'none'} · this Worker: seal ${mine.seal}, index ${mine.index}. They must match, or orders can't be read or matched to accounts.` : 'Could not reach the storefront at /api/pii-check.') : null}
        {row('Password pepper', !!c.env.PASSWORD_PEPPER, 'Secret mixed into every password hash, so a stolen database alone cannot be brute-forced. Old hashes upgrade at the next login. PASSWORD_PEPPER')}
      </div>
      </Annotated>
    </div>
  ));
});

r.post('/notifications/sender', async (c) => {
  if (c.var.admin!.role !== 'owner') return c.text('Forbidden', 403);
  const f = await c.req.parseBody();
  const err = await reauth(c, f.current);
  if (err) { flash(c, 'err', err, { field: 'current' }); return c.redirect('/admin/settings/notifications', 303); }
  const from = str(f.mail_from, 200);
  if (from && !validMailFrom(from)) { flash(c, 'err', 'Use an address like orders@yourshop.com or Your Shop <orders@yourshop.com>.', { field: 'mail_from' }); return c.redirect('/admin/settings/notifications', 303); }
  await saveSettings(c.env.DB, { mail_from: from });
  await logActivity(c, `Email sender ${from ? `set to ${from}` : 'reset to the Worker setting'}`);
  flash(c, 'ok', from ? 'Sender saved. Make sure its domain is verified with your email provider.' : 'Using the Worker setting again.');
  return c.redirect('/admin/settings/notifications', 303);
});

const SAMPLE = { order: 'BP-1234', store: 'Your Store', rate_hold: 'The exchange rate is held for 30 minutes.', time_left: '3 hours', carrier: 'DHL', tracking: 'JD0146000000', amount: '€25.00' };

r.get('/emails', async (c) => {
  const custom = parseCustom(c.var.settings.email_templates);
  const vars = { ...SAMPLE, store: c.var.settings.store_name };
  return render(c, 'Email templates', 'settings', (
    <form class="page" method="post" action="/admin/settings/emails">
      <PageHeader title="Email templates" back="/admin/settings" sub="Reword what buyers read. The order table, pay and tracking buttons and links are always included." />
      <Annotated id="tpl-look" title="Look" about="Applies to every email the shop sends: order emails, account emails and Bitpify Email campaigns.">
      <div class="card">
        <div class="field"><label for="email-logo">Logo in the top bar</label><input id="email-logo" type="text" name="email_logo" maxlength={500} value={c.var.settings.email_logo} placeholder="/site/logo.png" />
          <span class="hint">A picture on your site (/site/… or /media/…) or an https address. The top bar is black, so use a light logo. PNG works in every inbox; some desktop mail apps don't show WebP. Leave empty to show the shop's name.</span></div>
        <div class="field mt-12"><label for="email-style">Colours</label><select id="email-style" name="email_style">
          <option value="light" selected={emailStyle(c.var.settings.email_style) === 'light'}>Light: white card on grey</option>
          <option value="dark" selected={emailStyle(c.var.settings.email_style) === 'dark'}>Dark: black, light text, orange headings</option>
        </select><span class="hint">Most inboxes show it as set. A few apps may still adjust colours in their own dark mode.</span></div>
      </div>
      </Annotated>
      {TEMPLATE_KEYS.map((k) => {
        const t = TEMPLATES[k];
        const mine = custom[k];
        return (
          <Annotated id={`tpl-${k}`} title={t.label} about={t.when}>
          <div class="card">
            <div class="mb-8">{mine ? <span class="badge b-info">Customised</span> : <span class="badge">Default</span>}</div>
            <div class="field"><label for={`s-${k}`}>Subject</label><input id={`s-${k}`} type="text" name={`${k}_subject`} maxlength={SUBJECT_MAX} value={mine?.subject ?? ''} placeholder={t.subject} /></div>
            <div class="field"><label for={`b-${k}`}>Opening text</label><textarea id={`b-${k}`} name={`${k}_body`} rows={4} maxlength={BODY_MAX} placeholder={t.body}>{mine?.body ?? ''}</textarea>
              <span class="hint">Leave a box empty to use the default. Blank line = new paragraph. You can use {Object.keys(t.vars).map((v) => `{${v}}`).join(' ')}.</span></div>
            <div class="card-section"><div class="fw-6 fs-12">Preview</div>
              <div class="muted">{fill(mine?.subject || t.subject, vars)}</div>
              <div>{fill(mine?.body || t.body, vars)}</div></div>
          </div>
          </Annotated>
        );
      })}
      <div class="save-bar"><button class="btn btn-primary" type="submit">Save</button></div>
    </form>
  ));
});

r.post('/emails', async (c) => {
  const f = await c.req.parseBody();
  const logo = cleanEmailLogo(f.email_logo);
  if (logo === null) { flash(c, 'err', 'Logo: use a picture on your site (/site/… or /media/…) or an https address.'); return c.redirect('/admin/settings/emails', 303); }
  const out: Custom = {};
  for (const k of TEMPLATE_KEYS) {
    const subject = str(f[`${k}_subject`], SUBJECT_MAX).replace(/[\r\n]+/g, ' ').trim();
    const body = str(f[`${k}_body`], BODY_MAX).replace(/\r\n/g, '\n').trim();
    const bad = [...unknownPlaceholders(k, subject), ...unknownPlaceholders(k, body)];
    if (bad.length) { flash(c, 'err', `${TEMPLATES[k].label}: {${bad[0]}} is not available here. Use ${Object.keys(TEMPLATES[k].vars).map((v) => `{${v}}`).join(' ')}.`); return c.redirect('/admin/settings/emails', 303); }
    if (subject === TEMPLATES[k].subject && !body) continue;
    if (subject || body) out[k] = { ...(subject ? { subject } : {}), ...(body ? { body } : {}) };
  }
  const style = emailStyle(f.email_style);
  const s0 = c.var.settings;
  await saveSettings(c.env.DB, { email_templates: Object.keys(out).length ? JSON.stringify(out) : '', email_logo: logo, email_style: style });
  if (s0.email_logo !== logo || emailStyle(s0.email_style) !== style) await logActivity(c, `Email look: ${style}${logo ? ', with a logo' : ', no logo'}`);
  flash(c, 'ok', 'Email templates saved. New emails use them straight away.');
  return c.redirect('/admin/settings/emails', 303);
});

/** The owner ticks what a staff member can open (lib/permissions.ts). */
const PermissionBoxes = ({ checked }: { checked: readonly string[] }) => (
  <fieldset class="perm-grid">
    <legend>What they can open</legend>
    {PERMISSIONS.map(([k, t, d]) => (
      isViewable(k) ? (
        <div class="perm-level">
          <label for={`perm-${k}`}><b>{t}</b><span class="hint" style="display:block">{d}</span></label>
          <select id={`perm-${k}`} name="perm">
            <option value="" selected={!checked.includes(k) && !checked.includes(`${k}:view`)}>No access</option>
            <option value={`${k}:view`} selected={!checked.includes(k) && checked.includes(`${k}:view`)}>View only</option>
            <option value={k} selected={checked.includes(k)}>Can edit</option>
          </select>
        </div>
      ) : (
        <label class="check"><input type="checkbox" name="perm" value={k} checked={checked.includes(k)} /><span><b>{t}</b><span class="hint" style="display:block">{d}</span></span></label>
      )
    ))}
    <p class="hint" style="margin:6px 0 0">Everyone can open Home, search and their own password and passkeys, and sees only what their areas allow. Managing staff and custom CSS stay with the owner.</p>
  </fieldset>
);

const accessSummary = (a: Admin) => {
  if (a.role === 'owner') return 'Everything';
  const ps: string[] = parsePermissions(a.permissions);
  if (!ps.length) return 'Nothing yet';
  if (PERMISSIONS.every(([k]) => ps.includes(k))) return 'All areas';
  return PERMISSIONS.flatMap(([k, t]) => (ps.includes(k) ? [t] : ps.includes(`${k}:view`) ? [`${t} (view)`] : [])).join(', ');
};

const formPermissions = (f: Record<string, unknown>): Grant[] => parsePermissions(f.perm ?? []);

r.get('/staff', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT * FROM cms_admins ORDER BY created_at').all<Admin>();
  const me = c.var.admin!;
  const keys = await listPasskeys(c.env.DB, me.id);
  const totpOn = await hasTotp(c.env.DB, me.id);
  const codesLeft = totpOn ? await recoveryLeft(c.env.DB, me.id) : 0;
  const sessions = await listSessions(c, 'admin', me.id);
  return render(c, 'Staff', 'settings', (
    <div class="page">
      <PageHeader title="Staff" back={me.must_change_password ? undefined : '/admin/settings'} />
      {me.must_change_password ? <div class="flash flash-err"><b>Choose your own password.</b> You signed in with a temporary one. Use "Change your password" below; the rest of the admin opens after that.</div> : null}
      <div class="card card-flush">
        <table class="tbl">
          <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Can open</th><th>Added</th><th></th></tr></thead>
          <tbody>
            {results.map((a) => (
              <tr>
                <td>{a.name || '—'}{a.id === me.id ? <span class="subtle"> (you)</span> : null}</td>
                <td>{a.email}</td>
                <td><span class={`badge ${a.role === 'owner' ? 'b-info' : ''}`}>{a.role}</span></td>
                <td class="muted" style="max-width:260px">{accessSummary(a)}</td>
                <td class="muted">{fmtDate(a.created_at, false)}</td>
                <td class="num nowrap">{me.role === 'owner' && a.id !== me.id ? <>
                  <a class="btn btn-plain" href={`/admin/settings/staff/${a.id}`}>Edit access</a>
                  <form class="inline" method="post" action={`/admin/settings/staff/${a.id}/reset-link`} data-confirm={`Email ${a.email} a link to choose a new password?`}><button class="btn btn-plain">Send reset link</button></form>
                  <form class="inline" method="post" action={`/admin/settings/staff/${a.id}/reset-2fa`} data-confirm={`Remove every passkey, authenticator app and recovery code of ${a.email} and sign them out? Use this when they lost their device.`}><button class="btn btn-plain">Reset two-step</button></form>
                  <form class="inline" method="post" action={`/admin/settings/staff/${a.id}/delete`} data-confirm={`Remove ${a.email}?`}><button class="btn btn-plain">Remove</button></form>
                </> : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div class="card card-flush mt-16" style="margin-bottom:24px">
        <div class="card-h" style="padding:14px 16px 10px"><h2>Where you're signed in</h2><span class="muted">Signed out automatically after 2 hours without use</span></div>
        <table class="tbl">
          <thead><tr><th>Browser</th><th>Country</th><th>Signed in</th><th>Last used</th><th></th></tr></thead>
          <tbody>
            {sessions.map((x) => (
              <tr>
                <td>{browserLabel(x.ua)}{x.current ? <> <span class="badge b-ok">This browser</span></> : null}</td>
                <td>{x.country || '—'}</td>
                <td class="nowrap">{fmtDate(x.created_at)}</td>
                <td class="nowrap">{fmtDate(x.last_seen ?? x.created_at)}</td>
                <td class="num">{x.current ? null : <form method="post" action={`/admin/settings/sessions/${x.id}/revoke`}><button class="btn btn-plain" type="submit">Sign out</button></form>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {sessions.length > 1 ? (
          <form method="post" action="/admin/settings/sessions/revoke-others" style="padding:12px 16px">
            <button class="btn" type="submit" data-confirm="Sign out every other browser?">Sign out everywhere else</button>
          </form>
        ) : null}
      </div>
      {me.role === 'owner' ? (
        <Annotated id="st-policy" title="Two-step sign-in for everyone" about="Make a passkey or an authenticator app part of every staff sign-in, so a leaked password alone opens nothing.">
        <form class="card" method="post" action="/admin/settings/staff/policy">
          {c.env.ADMIN_REQUIRE_2FA === '1' ? (
            <>
              <label class="check"><input type="checkbox" checked disabled /> Every staff member needs a passkey or an authenticator app</label>
              <p class="hint">Your host requires this for every store, so it cannot be switched off here.</p>
            </>
          ) : (
            <>
              <label class="check"><input type="checkbox" name="require" value="1" checked={!!c.var.settings.require_staff_2fa} /> Every staff member needs a passkey or an authenticator app</label>
              <p class="hint">Anyone without one is taken to this page until they add one. Add yours first so you are not locked out of anything else.</p>
              <button class="btn" type="submit">Save</button>
            </>
          )}
        </form>
        </Annotated>
      ) : null}
      {me.role === 'owner' ? (
        <Annotated id="st-add" title="Add staff" about="Each person gets their own sign-in and only the areas you tick. You can change their access later.">
        <form class="card" method="post" action="/admin/settings/staff/add">
          <div class="row3">
            <div class="field"><label for="name">Name</label><input id="name" type="text" name="name" /></div>
            <div class="field"><label for="email">Email</label><input id="email" type="email" name="email" required /></div>
            <div class="field"><label for="temporary-password">Temporary password</label><input id="temporary-password" type="password" name="password" required minlength={12} /></div>
          </div>
          <PermissionBoxes checked={DEFAULT_STAFF} />
          <button class="btn" type="submit"><Icon name="plus" />Add staff member</button>
          <p class="hint mt-8">Share the password privately. They must choose their own at first sign-in, and should add a passkey or an authenticator app.</p>
        </form>
        </Annotated>
      ) : null}
      <Annotated id="st-passkeys" title="Your passkeys" about={<>With a passkey, signing in needs your password <b>and</b> your phone, security key or computer. Add two (for example a phone and a hardware key), so losing one doesn't lock you out.</>}>
      <div class="card">
        <div class="mb-8">{keys.length ? <span class="badge b-ok">Required at sign-in</span> : <span class="badge b-warn">Password only</span>}</div>
        {keys.length ? (
          <table class="tbl mb-12">
            <thead><tr><th>Name</th><th>Added</th><th>Last used</th><th></th></tr></thead>
            <tbody>
              {keys.map((k) => (
                <tr>
                  <td>{k.name}</td>
                  <td class="muted">{fmtDate(k.created_at, false)}</td>
                  <td class="muted">{k.last_used_at ? fmtDate(k.last_used_at) : 'Never'}</td>
                  <td class="num">
                    <a class="btn btn-plain" href={`/admin/settings/passkeys/${encodeURIComponent(k.id)}/delete`}>Remove</a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
        <form data-passkey-form>
          <div class="row">
            <div class="field"><label for="name-for-the-new-passkey">Name for the new passkey</label><input id="name-for-the-new-passkey" type="text" name="name" maxlength={60} placeholder="iPhone, YubiKey, MacBook…" /></div>
          </div>
          <p class="flash flash-err" data-passkey-msg hidden></p>
          <button class="btn" type="button" data-passkey="add"><Icon name="plus" />Add a passkey</button>
        </form>
        <script src="/js/passkey.js" defer></script>
      </div>
      </Annotated>
      <Annotated id="st-totp" title="Authenticator app" about="A 6-digit code from an app such as Google Authenticator, 1Password, Authy or Duo Mobile, asked for after your password. It works on any phone and needs no hardware key. Keep your recovery codes somewhere safe: they are the way in if you lose the phone.">
      <div class="card">
        <div class="mb-8">{totpOn ? <span class="badge b-ok">Required at sign-in</span> : <span class="badge">Off</span>}</div>
        {totpOn ? (
          <>
            <p class="mt-0">{codesLeft ? <><b>{codesLeft}</b> recovery code{codesLeft === 1 ? '' : 's'} left.</> : <span class="badge b-warn">No recovery codes left</span>}</p>
            <form class="inline-form" method="post" action="/admin/settings/totp/recovery">
              <ConfirmPassword c={c} id="pw-recovery" button="Get new recovery codes" about="New codes replace the old ones, which stop working." />
            </form>
            <form class="inline-form mt-16" method="post" action="/admin/settings/totp/disable" data-confirm="Turn off the authenticator app? Sign-in will need only your password (and any passkey).">
              <ConfirmPassword c={c} id="pw-off" danger button="Turn off authenticator app" about="Sign-in will then need only your password (and any passkey)." />
            </form>
          </>
        ) : (
          <a class="btn" href="/admin/settings/totp/setup"><Icon name="plus" />Set up an authenticator app</a>
        )}
      </div>
      </Annotated>
      <Annotated id="st-pw" title="Change your password" about="At least 12 characters. Passwords found in public breaches are refused.">
      <form class="card" method="post" action="/admin/settings/staff/password">
        <div class="row">
          <div class="field"><label for="current-password">Current password</label><input id="current-password" type="password" name="current" required /></div>
          <div class="field"><label for="new-password">New password</label><input id="new-password" type="password" name="password" required minlength={12} /></div>
        </div>
        <button class="btn" type="submit">Update password</button>
      </form>
      </Annotated>
    </div>
  ));
});

r.post('/passkeys/options', async (c) => c.json(await registrationOptions(c.env, c.var.admin!)));

r.post('/passkeys/verify', async (c) => {
  const body: any = await c.req.json().catch(() => ({}));
  const ok = body?.response ? await registerPasskey(c.env, c.var.admin!, body.response, str(body.name, 60)).catch(() => false) : false;
  if (!ok) return c.json({ error: 'The passkey could not be verified. Try again.' }, 400);
  await logAccess(c, 'Added a passkey', str(body.name, 60) || 'Passkey');
  flash(c, 'ok', 'Passkey added. It is now required when you sign in.');
  return c.json({ ok: true });
});

/**
 * Weakening sign-in needs the password again, so a stolen or unattended
 * session can't quietly turn the second factor off. Throttled like sign-in.
 */
/**
 * Password re-check for sensitive settings. An empty field is accepted for 10 minutes after a confirmation in this
 * session (`strict` turns that off: changing the password always asks). A typed password is always checked.
 */
export async function reauth(c: Context<AppEnv>, current: unknown, opts: { strict?: boolean } = {}): Promise<string | null> {
  const me = c.var.admin!;
  const typed = String(current || '').slice(0, 200);
  if (!typed && !opts.strict && confirmedRecently(c)) return null;
  if (await tooManyAttempts(c, 'adminpw', me.id)) return 'Too many attempts — wait 15 minutes.';
  if (!typed) return 'Enter your password to confirm.';
  if (!(await verifyPassword(typed, me.password_hash, c.env.PASSWORD_PEPPER))) {
    await recordFailure(c, 'adminpw', me.id);
    return 'Current password is wrong.';
  }
  await clearFailures(c, 'adminpw', me.id);
  await markConfirmed(c);
  return null;
}

// ── Authenticator app (TOTP) and recovery codes ─────────────────────────
const noStore = (c: Context<AppEnv>) => c.header('Cache-Control', 'no-store');

const RecoveryCodes = ({ codes, title }: { codes: string[]; title: string }) => (
  <div class="page-narrow">
    <PageHeader title={title} />
    <div class="card">
      <p class="mt-0"><b>Save these codes now.</b> Each one signs you in once if you can't use your authenticator app, and they are not shown again. Keep them in a password manager or print them and store them safely.</p>
      <ol class="mono recovery-codes">{codes.map((x) => <li>{x}</li>)}</ol>
      <p class="hint">Anyone who has a code and your password can sign in as you, so don't leave them in a shared note.</p>
      <a class="btn btn-primary" href="/admin/settings/staff">I saved them</a>
    </div>
  </div>
);

r.get('/totp/setup', async (c) => {
  const me = c.var.admin!;
  if (await hasTotp(c.env.DB, me.id)) return c.redirect('/admin/settings/staff', 303);
  if (!c.env.PASSWORD_PEPPER) { flash(c, 'err', 'The Worker is missing its password pepper secret (PASSWORD_PEPPER), so this can\'t be stored. See the README, "After the first deploy".'); return c.redirect('/admin/settings/staff', 303); }
  // Reloading the page keeps the same secret, so a half-scanned code doesn't go stale.
  const secret = (await pendingTotpSecret(c.env.DB, c.env.PASSWORD_PEPPER, me.id)) ?? (await beginTotp(c.env.DB, c.env.PASSWORD_PEPPER, me.id));
  const uri = otpauthUri(secret, storeConfig.store.name, me.email);
  noStore(c);
  return render(c, 'Authenticator app', 'settings', (
    <div class="page-narrow">
      <PageHeader title="Set up an authenticator app" back="/admin/settings/staff" />
      <div class="card">
        <ol class="setup-steps">
          <li><b>Install an authenticator app</b> on your phone, such as Google Authenticator, 1Password, Authy or Duo Mobile.</li>
          <li><b>Scan this code</b> with the app, or type the key under it.
            <div class="qr-box">{raw(qrSvg(uri, 'Authenticator app setup code'))}</div>
            <div class="hint">Can't scan? Enter this key by hand (time-based, 6 digits):</div>
            <div class="mono qr-key">{groupSecret(secret)}</div>
          </li>
          <li><b>Enter the 6-digit code</b> the app shows.
            <form method="post" action="/admin/settings/totp/enable" autocomplete="off" class="mt-12">
              <div class="field" style="max-width:220px"><label for="totp-code">6-digit code</label><input id="totp-code" type="text" class="mono" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]{6,7}" maxlength={7} placeholder="123 456" required /></div>
              <ConfirmPassword c={c} id="totp-pw" about="Turning on two-step sign-in changes how you sign in, so it is confirmed with your password."
                actions={<div class="row" style="gap:8px"><button class="btn btn-primary" type="submit">Turn on</button><a class="btn btn-plain" href="/admin/settings/staff">Cancel</a></div>} />
            </form>
          </li>
        </ol>
      </div>
    </div>
  ));
});

r.post('/totp/enable', async (c) => {
  const me = c.var.admin!;
  const f = await c.req.parseBody();
  const err = await reauth(c, f.current);
  if (err) { flash(c, 'err', err, { field: 'current' }); return c.redirect('/admin/settings/totp/setup', 303); }
  if (await tooManyAttempts(c, 'admintotp', me.id)) { flash(c, 'err', 'Too many attempts — wait 15 minutes.'); return c.redirect('/admin/settings/totp/setup', 303); }
  if (!c.env.PASSWORD_PEPPER || !(await confirmTotp(c.env.DB, c.env.PASSWORD_PEPPER, me.id, str(f.code, 12)))) {
    await recordFailure(c, 'admintotp', me.id);
    flash(c, 'err', 'That code is not right. Check the app and try again (the phone clock must be on automatic time).', { field: 'code' });
    return c.redirect('/admin/settings/totp/setup', 303);
  }
  await clearFailures(c, 'admintotp', me.id);
  const codes = await issueRecoveryCodes(c.env.DB, me.id);
  await logAccess(c, 'Turned on the authenticator app', '');
  noStore(c);
  return render(c, 'Recovery codes', 'settings', <RecoveryCodes codes={codes} title="Authenticator app is on" />);
});

r.post('/totp/recovery', async (c) => {
  const me = c.var.admin!;
  const err = await reauth(c, (await c.req.parseBody()).current);
  if (err) { flash(c, 'err', err, { field: 'current' }); return c.redirect('/admin/settings/staff', 303); }
  if (!(await hasTotp(c.env.DB, me.id))) return c.redirect('/admin/settings/staff', 303);
  const codes = await issueRecoveryCodes(c.env.DB, me.id);
  await logAccess(c, 'Made new recovery codes', '');
  noStore(c);
  return render(c, 'Recovery codes', 'settings', <RecoveryCodes codes={codes} title="Your new recovery codes" />);
});

r.post('/totp/disable', async (c) => {
  const me = c.var.admin!;
  const err = await reauth(c, (await c.req.parseBody()).current);
  if (err) { flash(c, 'err', err, { field: 'current' }); return c.redirect('/admin/settings/staff', 303); }
  await removeTotp(c.env.DB, me.id);
  await logAccess(c, 'Turned off the authenticator app', '');
  flash(c, 'ok', 'Authenticator app turned off.');
  return c.redirect('/admin/settings/staff', 303);
});

r.get('/passkeys/:id/delete', async (c) => {
  const me = c.var.admin!;
  const keys = await listPasskeys(c.env.DB, me.id);
  const k = keys.find((x) => x.id === c.req.param('id'));
  if (!k) return c.redirect('/admin/settings/staff', 303);
  return render(c, 'Remove passkey', 'settings', (
    <form class="page-narrow" method="post" action={`/admin/settings/passkeys/${encodeURIComponent(k.id)}/delete`}>
      <PageHeader title={`Remove ${k.name || 'passkey'}`} back="/admin/settings/staff" />
      <ConfirmPassword c={c} id="pk-pw" danger button="Remove passkey"
        about={keys.length === 1 ? 'This is your only passkey: sign-in goes back to your password (and authenticator app, if you have one).' : 'You can no longer sign in with this passkey.'} />
    </form>
  ));
});

r.post('/passkeys/:id/delete', async (c) => {
  const me = c.var.admin!;
  const err = await reauth(c, (await c.req.parseBody()).current);
  if (err) { flash(c, 'err', err, { field: 'current' }); return c.redirect('/admin/settings/staff', 303); }
  const r2 = await c.env.DB.prepare('DELETE FROM cms_admin_passkeys WHERE id = ? AND admin_id = ?').bind(c.req.param('id'), me.id).run();
  if (r2.meta.changes) await logAccess(c, 'Removed a passkey', '');
  flash(c, 'ok', 'Passkey removed.');
  return c.redirect('/admin/settings/staff', 303);
});

r.post('/staff/add', async (c) => {
  if (c.var.admin!.role !== 'owner') return c.text('Forbidden', 403);
  const f = await c.req.parseBody({ all: true });
  const email = str(f.email, 254).toLowerCase();
  const pw = String(f.password || '');
  if (!isEmail(email) || pw.length < 12) { flash(c, 'err', 'Valid email and 12+ character password required.'); return c.redirect('/admin/settings/staff', 303); }
  const cap = maxStaff(c.env);
  if (cap !== null) {
    const n = (await c.env.DB.prepare("SELECT COUNT(*) AS n FROM cms_admins WHERE role != 'owner'").first<{ n: number }>())?.n ?? 0;
    if (n >= cap) {
      flash(c, 'err', cap === 0 ? 'Your plan does not include staff accounts. Move to a larger plan to add staff.' : `Your plan includes ${cap} staff account${cap === 1 ? '' : 's'}, and all are in use. Remove one, or move to a larger plan.`);
      return c.redirect('/admin/settings/staff', 303);
    }
  }
  const perms = serializePermissions(formPermissions(f));
  try {
    const id = newId();
    await c.env.DB.prepare("INSERT INTO cms_admins(id, email, name, password_hash, role, permissions, created_at, must_change_password) VALUES (?,?,?,?, 'staff', ?, ?, 1)")
      .bind(id, email, str(f.name, 80), await hashPassword(pw, c.env.PASSWORD_PEPPER), perms, now()).run();
    await logAccess(c, 'Added staff', `${id}: ${perms || 'no access'}`);
    flash(c, 'ok', `Added ${email}.`);
  } catch {
    flash(c, 'err', 'That email is already staff.');
  }
  return c.redirect('/admin/settings/staff', 303);
});

r.get('/staff/:id', async (c) => {
  const a = await c.env.DB.prepare("SELECT * FROM cms_admins WHERE id = ? AND role = 'staff'").bind(c.req.param('id')).first<Admin>();
  if (!a) return c.notFound();
  return render(c, `Access · ${a.email}`, 'settings', (
    <form class="page" method="post" action={`/admin/settings/staff/${a.id}`}>
      <PageHeader title={a.name || a.email} sub={a.email} back="/admin/settings/staff" />
      <Annotated id="acc-h" title="Access" about="The areas this person can open. Main areas can be view-only. Managing staff and custom CSS stay with the owner.">
        <div class="card"><PermissionBoxes checked={parsePermissions(a.permissions)} /></div>
      </Annotated>
      <div class="save-bar"><button class="btn btn-primary" type="submit">Save access</button></div>
    </form>
  ));
});

// Before '/staff/:id': otherwise "password" would be taken for a staff id and the form would 404.
r.post('/staff/policy', async (c) => {
  if (c.env.ADMIN_REQUIRE_2FA === '1') {
    flash(c, 'err', 'Your host requires two-step sign-in, so it cannot be switched off here.');
    return c.redirect('/admin/settings/staff', 303);
  }
  const on = (await c.req.parseBody()).require === '1';
  await saveSettings(c.env.DB, { require_staff_2fa: on ? 1 : 0 });
  await logAccess(c, on ? 'Required two-step sign-in for staff' : 'Stopped requiring two-step sign-in');
  flash(c, 'ok', on ? 'Two-step sign-in is now required for every staff member.' : 'Two-step sign-in is optional again.');
  return c.redirect('/admin/settings/staff', 303);
});

r.post('/sessions/revoke-others', async (c) => {
  const n = await revokeOtherSessions(c, 'admin', c.var.admin!.id);
  await logAccess(c, 'Signed out other sessions', `${n}`);
  flash(c, 'ok', n ? `Signed out ${n} other ${n === 1 ? 'browser' : 'browsers'}.` : 'There were no other sessions.');
  return c.redirect('/admin/settings/staff', 303);
});

r.post('/sessions/:id/revoke', async (c) => {
  const id = Number(c.req.param('id'));
  const done = Number.isInteger(id) && (await revokeSession(c, 'admin', c.var.admin!.id, id));
  if (done) await logAccess(c, 'Signed out a session');
  flash(c, done ? 'ok' : 'err', done ? 'Signed out.' : 'That session is already gone.');
  return c.redirect('/admin/settings/staff', 303);
});

r.post('/staff/password', async (c) => {
  const me = c.var.admin!;
  const f = await c.req.parseBody();
  const pw = String(f.password || '');
  const err = await reauth(c, f.current, { strict: true });
  if (err) { flash(c, 'err', err, { field: 'current' }); return c.redirect('/admin/settings/staff', 303); }
  if (pw.length < 12) { flash(c, 'err', 'Use 12+ characters.'); return c.redirect('/admin/settings/staff', 303); }
  if (await passwordBreached(c, pw)) { flash(c, 'err', BREACHED_MESSAGE); return c.redirect('/admin/settings/staff', 303); }
  await c.env.DB.prepare('UPDATE cms_admins SET password_hash = ?, must_change_password = 0 WHERE id = ?').bind(await hashPassword(pw, c.env.PASSWORD_PEPPER), me.id).run();
  await revokeAllSessions(c.env.DB, 'admin', me.id);
  await startSession(c, 'admin', me.id);
  flash(c, 'ok', 'Password updated; other sessions signed out.');
  return c.redirect('/admin/settings/staff', 303);
});

// Owner-only recovery for a staff member who is locked out (the owner has no Cloudflare access to fall back on).
// Neither sets a password for them: they choose their own from the emailed link.
r.post('/staff/:id/reset-link', async (c) => {
  if (c.var.admin!.role !== 'owner') return c.text('Forbidden', 403);
  const a = await c.env.DB.prepare("SELECT id, email FROM cms_admins WHERE id = ? AND role = 'staff'").bind(c.req.param('id')).first<{ id: string; email: string }>();
  if (!a) return c.notFound();
  if (!mailConfigured(c.env)) { flash(c, 'err', 'Email is not set up yet: add the Resend key in Settings → Notifications & integrations first.'); return c.redirect('/admin/settings/staff', 303); }
  const token = await issueToken(c.env.DB, 'admin_reset', a.id, 24 * 3600_000);
  await sendMail(c.env, { to: a.email, ...staffResetEmail(c.var.settings, publicUrl(c, `/admin/login/reset/${token}`)) }).catch(() => undefined);
  await logAccess(c, 'Sent a password reset link to staff', a.id);
  flash(c, 'ok', `Sent a reset link to ${a.email}. It works for 24 hours.`);
  return c.redirect('/admin/settings/staff', 303);
});

r.post('/staff/:id/reset-2fa', async (c) => {
  if (c.var.admin!.role !== 'owner') return c.text('Forbidden', 403);
  const a = await c.env.DB.prepare("SELECT id, email FROM cms_admins WHERE id = ? AND role = 'staff'").bind(c.req.param('id')).first<{ id: string; email: string }>();
  if (!a) return c.notFound();
  await c.env.DB.prepare('DELETE FROM cms_admin_passkeys WHERE admin_id = ?').bind(a.id).run();
  await removeTotp(c.env.DB, a.id);
  await revokeAllSessions(c.env.DB, 'admin', a.id);
  await logAccess(c, 'Reset two-step sign-in of staff', a.id);
  await sendMail(c.env, { to: a.email, ...securityNoticeEmail(c.var.settings, 'The owner removed the passkeys and authenticator app of your admin account and signed you out. Add new ones after you sign in.') }).catch(() => undefined);
  flash(c, 'ok', `Two-step sign-in cleared for ${a.email}; they are signed out.`);
  return c.redirect('/admin/settings/staff', 303);
});

r.post('/staff/:id', async (c) => {
  const id = c.req.param('id');
  const perms = serializePermissions(formPermissions(await c.req.parseBody({ all: true })));
  const res = await c.env.DB.prepare("UPDATE cms_admins SET permissions = ? WHERE id = ? AND role = 'staff'").bind(perms, id).run();
  if (!res.meta.changes) return c.notFound();
  await logAccess(c, 'Changed staff access', `${id}: ${perms || 'no access'}`);
  flash(c, 'ok', 'Access saved. It applies to their next click.');
  return c.redirect('/admin/settings/staff', 303);
});

r.post('/staff/:id/delete', async (c) => {
  const me = c.var.admin!;
  if (me.role !== 'owner' || c.req.param('id') === me.id) return c.text('Forbidden', 403);
  await revokeAllSessions(c.env.DB, 'admin', c.req.param('id'));
  await c.env.DB.prepare("DELETE FROM cms_admins WHERE id = ? AND role != 'owner'").bind(c.req.param('id')).run();
  flash(c, 'ok', 'Removed.');
  return c.redirect('/admin/settings/staff', 303);
});

export default r;
