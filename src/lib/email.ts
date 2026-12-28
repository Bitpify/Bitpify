// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Bitpify Email: rendering campaigns and automations for sending, counting
 * clicks, and bounce/complaint protection.
 *
 * Privacy (the owner's choice): clicks are counted per link, through the
 * shop's own redirect, and nothing records who clicked. There is no open
 * pixel. Automation sends are remembered by the email's blind index only so
 * that nobody gets the same automation twice.
 */
import { withCatalog } from '../core/catalogView';
import { asCustomer } from './catalogs';
import type { Env, Settings } from '../types';
import { formatMoney, loadProducts, productImageUrl } from '../core/catalog';
import {
  AUTOMATION_DEFAULTS, collectLinks, parseBlocks, renderBlocks, safeHref, utmName, withUtm,
  type Block, type RenderCtx, type RenderProduct,
} from '../core/emailBlocks';
import { svixVerify } from '../core/svix';
import { cartReminderEmail, marketingEmail, sendMail } from './mail';
import { newRecoveryToken, openCheckoutPii, priceLines, savedLines, type CheckoutRow } from './checkouts';
import { eidx, subscriberEmail } from './pii';
import { PEOPLE } from './people';
import { now } from './util';

export type AutomationKey = 'welcome' | 'winback' | 'abandoned';
export type Automation = {
  key: AutomationKey; enabled: number; subject: string; preheader: string; blocks: string;
  days: number; hours: number; audience: 'everyone' | 'subscribers'; enabled_at: number | null; sent_count: number; updated_at: number;
};

const base = (env: Env) => env.PUBLIC_URL.replace(/\/$/, '');

/** Active products, priced and linked as the email shows them. */
export async function productLookup(env: Env): Promise<(slug: string) => RenderProduct | null> {
  // As everyone sees the shop: nothing that is for companies only.
  const products = new Map((await withCatalog(null, () => loadProducts(env.DB, { status: 'active' }))).map((p) => [p.slug, p]));
  return (slug) => {
    const p = products.get(slug);
    if (!p) return null;
    const img = productImageUrl(p.image);
    const from = p.variants.length > 1 && p.variants.some((v) => v.priceCents !== p.minPriceCents);
    return {
      name: p.name,
      priceText: `${from ? 'From ' : ''}${formatMoney(p.variants.length ? p.minPriceCents : p.priceCents)}`,
      image: img ? (img.startsWith('/') ? base(env) + img : img) : null,
      href: `${base(env)}/shop/${p.slug}`,
    };
  };
}

/**
 * Registers the links of an email under `owner` and returns their ids. A link
 * keeps its id (and its click count) when the same email is rendered again.
 */
async function registerLinks(db: D1Database, owner: string, links: { url: string; label: string }[]): Promise<Map<string, number>> {
  const { results } = await db.prepare('SELECT id, url FROM cms_email_links WHERE owner = ?').bind(owner).all<{ id: number; url: string }>();
  const ids = new Map(results.map((r) => [r.url, r.id]));
  let next = results.reduce((m, r) => Math.max(m, r.id), 0);
  const fresh = links.filter((l) => !ids.has(l.url)).slice(0, 200);
  for (const l of fresh) ids.set(l.url, ++next);
  if (fresh.length) {
    await db.batch(fresh.map((l) => db.prepare('INSERT OR IGNORE INTO cms_email_links (owner, id, url, label) VALUES (?, ?, ?, ?)').bind(owner, ids.get(l.url), l.url, l.label.slice(0, 120))));
  }
  return ids;
}

/**
 * The email body for a block list. With `owner`, links go through the click
 * counter; without (previews and test sends) they point straight at the page.
 */
export async function renderEmail(env: Env, blocks: Block[], opts: { owner?: string; utm?: string | null }): Promise<{ html: string; text: string }> {
  const ctx: RenderCtx = { base: base(env), product: await productLookup(env) };
  const tag = (url: string) => (opts.utm ? withUtm(url, base(env), opts.utm) : url);
  if (!opts.owner) return renderBlocks(blocks, { ...ctx, link: (url) => tag(url) });
  const links = collectLinks(blocks, ctx).map((l) => ({ url: tag(l.url), label: l.label }));
  const ids = await registerLinks(env.DB, opts.owner, links);
  const path = opts.owner.startsWith('c:') ? `c/${encodeURIComponent(opts.owner.slice(2))}` : `a/${opts.owner.slice(2)}`;
  return renderBlocks(blocks, { ...ctx, link: (url) => { const id = ids.get(tag(url)); return id ? `${base(env)}/email/${path}/${id}` : tag(url); } });
}

/** A click: count it and say where to go. Unknown links go to the shop's home page. */
export async function click(env: Env, owner: string, id: number): Promise<string> {
  if (!Number.isInteger(id) || id < 1) return '/';
  const row = await env.DB.prepare('UPDATE cms_email_links SET clicks = clicks + 1 WHERE owner = ? AND id = ? RETURNING url').bind(owner, id).first<{ url: string }>();
  // Stored when the email was rendered, from links that passed safeHref: https, or the shop itself.
  if (!row) return '/';
  return row.url.startsWith(`${base(env)}/`) || safeHref(row.url, base(env)) ? row.url : '/';
}

export async function linkStats(db: D1Database, owner: string) {
  const { results } = await db.prepare('SELECT id, url, label, clicks FROM cms_email_links WHERE owner = ? ORDER BY clicks DESC, id').bind(owner).all<{ id: number; url: string; label: string; clicks: number }>();
  return { links: results, total: results.reduce((n, l) => n + l.clicks, 0) };
}

// ── Campaigns ────────────────────────────────────────────────────────────
/** Freezes a campaign's email when sending starts (blocks campaigns only). */
export async function freezeCampaign(env: Env, cp: { id: string; subject: string; blocks: string | null; utm: number }) {
  if (!cp.blocks) return;
  const r = await renderEmail(env, parseBlocks(cp.blocks), { owner: `c:${cp.id}`, utm: cp.utm ? utmName(cp.subject) : null });
  await env.DB.prepare('UPDATE cms_campaigns SET rendered_html = ?, rendered_text = ? WHERE id = ?').bind(r.html, r.text, cp.id).run();
}

// ── Automations ──────────────────────────────────────────────────────────
export async function loadAutomations(db: D1Database): Promise<Record<AutomationKey, Automation>> {
  const t = now();
  await db.batch((Object.keys(AUTOMATION_DEFAULTS) as AutomationKey[]).map((k) => db.prepare(
    'INSERT OR IGNORE INTO cms_email_automations (key, subject, preheader, blocks, updated_at) VALUES (?, ?, ?, ?, ?)',
  ).bind(k, AUTOMATION_DEFAULTS[k].subject, AUTOMATION_DEFAULTS[k].preheader, JSON.stringify(AUTOMATION_DEFAULTS[k].blocks), t)));
  const { results } = await db.prepare('SELECT * FROM cms_email_automations').all<Automation>();
  return Object.fromEntries(results.map((a) => [a.key, a])) as Record<AutomationKey, Automation>;
}

/** The abandoned-checkout reminder, when it is on (the checkout page and Orders → Abandoned checkouts mention it). */
export async function abandonedReminder(db: D1Database): Promise<{ hours: number; audience: string } | null> {
  return db.prepare("SELECT hours, audience FROM cms_email_automations WHERE key = 'abandoned' AND enabled = 1").first<{ hours: number; audience: string }>().catch(() => null);
}

const BATCH = 20;

/**
 * Every minute: welcome emails for subscribers who confirmed after the
 * automation was switched on; win-back emails for subscribed past buyers whose
 * last order passed the threshold after it was switched on (so switching it on
 * doesn't email the whole back catalogue at once).
 */
export async function runAutomations(env: Env, s: Settings, t = now()): Promise<number> {
  const autos = await loadAutomations(env.DB);
  let sent = 0;
  for (const a of Object.values(autos)) {
    if (!a.enabled || !a.enabled_at) continue;
    if (a.key === 'abandoned') {
      sent += await runAbandoned(env, s, a, t);
      await env.DB.prepare('UPDATE cms_email_automations SET sent_count = (SELECT COUNT(*) FROM cms_automation_sends WHERE key = ?1) WHERE key = ?1').bind(a.key).run();
      continue;
    }
    let rows: { k: string; unsub_token: string; pii: string | null }[];
    if (a.key === 'welcome') {
      rows = (await env.DB.prepare(
        `SELECT s.email AS k, s.unsub_token, s.pii, s.email FROM cms_subscribers s
          WHERE s.status = 'subscribed' AND s.confirmed_at >= ?1
            AND NOT EXISTS (SELECT 1 FROM cms_automation_sends x WHERE x.key = 'welcome' AND x.email = s.email)
          LIMIT ${BATCH}`,
      ).bind(a.enabled_at).all<any>()).results;
    } else {
      const day = 86400_000;
      const before = new Date(t - a.days * day).toISOString();
      const since = new Date(a.enabled_at - a.days * day).toISOString();
      rows = (await env.DB.prepare(
        `SELECT p.k, s.unsub_token, s.pii, s.email FROM (${PEOPLE}) p JOIN cms_subscribers s ON s.email = p.k
          WHERE p.nl = 'subscribed' AND p.n_paid > 0 AND p.last_order < ?1 AND p.last_order >= ?2
            AND NOT EXISTS (SELECT 1 FROM cms_automation_sends x WHERE x.key = 'winback' AND x.email = p.k)
          LIMIT ${BATCH}`,
      ).bind(before, since).all<any>()).results;
    }
    if (!rows.length) continue;
    const r = await renderEmail(env, parseBlocks(a.blocks), { owner: `a:${a.key}`, utm: a.key });
    for (const row of rows) {
      // Claim first: a second overlapping run can't send it again.
      const claim = await env.DB.prepare('INSERT OR IGNORE INTO cms_automation_sends (key, email, sent_at) VALUES (?, ?, ?)').bind(a.key, row.k, t).run();
      if (claim.meta.changes !== 1) continue;
      const unsub = `${base(env)}/account/newsletter/unsubscribe?u=${encodeURIComponent(row.unsub_token)}`;
      const res = await sendMail(env, { to: await subscriberEmail(row as any), ...marketingEmail(s, { subject: a.subject, preheader: a.preheader, ...r }, unsub) });
      if (res.ok) sent++;
      else await env.DB.prepare('DELETE FROM cms_automation_sends WHERE key = ? AND email = ?').bind(a.key, row.k).run();
    }
    await env.DB.prepare('UPDATE cms_email_automations SET sent_count = (SELECT COUNT(*) FROM cms_automation_sends WHERE key = ?1) WHERE key = ?1').bind(a.key).run();
  }
  return sent;
}

/**
 * The abandoned-checkout reminder: once per checkout, `hours` after the shopper's last change, for checkouts left
 * after the automation was switched on and not older than 3 days. Skipped when: the checkout became an order; staff
 * already sent a recovery email; the same address ordered since or got this reminder in the last 7 days; the address
 * bounced, complained or unsubscribed; or, with audience "subscribers", it isn't subscribed. The claim row is keyed by
 * the checkout id, so overlapping runs send it once.
 */
async function runAbandoned(env: Env, s: Settings, a: Automation, t: number): Promise<number> {
  if (!s.abandoned_checkouts) return 0;
  const hour = 3600_000, day = 86400_000;
  const { results } = await env.DB.prepare(
    `SELECT c.*, sub.unsub_token, sub.status AS sub_status FROM checkouts c
       LEFT JOIN cms_subscribers sub ON sub.email = c.email_idx
      WHERE c.completed_at IS NULL AND c.pii IS NOT NULL AND c.email_idx IS NOT NULL AND c.recovery_sent_at IS NULL
        AND c.updated_at <= ?1 AND c.updated_at >= ?2 AND c.updated_at >= ?3
        AND (sub.email IS NULL OR (sub.suppressed IS NULL AND sub.status != 'unsubscribed'))
        AND (?4 = 'everyone' OR sub.status = 'subscribed')
        AND NOT EXISTS (SELECT 1 FROM cms_automation_sends x WHERE x.key = 'abandoned' AND x.email = c.id)
        AND NOT EXISTS (SELECT 1 FROM checkouts o WHERE o.email_idx = c.email_idx AND o.id != c.id AND o.recovery_sent_at > ?5)
        AND NOT EXISTS (SELECT 1 FROM orders od WHERE od.buyer_email_idx = c.email_idx AND od.created_at >= strftime('%Y-%m-%dT%H:%M:%fZ', c.created_at / 1000.0, 'unixepoch'))
      ORDER BY c.updated_at LIMIT ${BATCH}`,
  ).bind(t - a.hours * hour, a.enabled_at! - a.hours * hour, t - 3 * day, a.audience, t - 7 * day).all<CheckoutRow & { unsub_token: string | null; sub_status: string | null }>();
  if (!results.length) return 0;
  const body = await renderEmail(env, parseBlocks(a.blocks), { owner: 'a:abandoned', utm: 'abandoned' });
  let sent = 0;
  for (const c of results) {
    const claim = await env.DB.prepare('INSERT OR IGNORE INTO cms_automation_sends (key, email, sent_at) VALUES (?, ?, ?)').bind('abandoned', c.id, t).run();
    if (claim.meta.changes !== 1) continue;
    const pii = await openCheckoutPii(c);
    const lines = (await asCustomer(env.DB, c.customer_id, () => priceLines(env.DB, savedLines(c, pii)))).lines.filter((l) => l.available);
    if (!pii || !lines.length) continue;
    const token = await newRecoveryToken(env.DB, c.id, t);
    const unsub = c.sub_status === 'subscribed' && c.unsub_token ? `${base(env)}/account/newsletter/unsubscribe?u=${encodeURIComponent(c.unsub_token)}` : null;
    const res = await sendMail(env, { to: pii.email, ...cartReminderEmail(s, { subject: a.subject, preheader: a.preheader, ...body }, lines, `${base(env)}/shop/recover/${token}`, unsub) });
    if (res.ok) sent++;
    else await env.DB.batch([
      env.DB.prepare('DELETE FROM cms_automation_sends WHERE key = ? AND email = ?').bind('abandoned', c.id),
      env.DB.prepare('UPDATE checkouts SET recovery_hash = NULL, recovery_sent_at = NULL, recovery_count = MAX(recovery_count - 1, 0) WHERE id = ?').bind(c.id),
    ]);
  }
  return sent;
}

// ── Bounces and complaints (Resend webhook) ─────────────────────────────
/**
 * POST /api/cms/email/webhook. Signed by Resend (Svix format) with the
 * RESEND_WEBHOOK_SECRET from Settings. A hard bounce or a spam complaint
 * unsubscribes the address, so no more marketing email goes to it.
 */
export async function resendWebhook(env: Env, req: Request): Promise<Response> {
  const secret = env.RESEND_WEBHOOK_SECRET;
  if (!secret) return new Response(null, { status: 404 });
  if (Number(req.headers.get('content-length')) > 64_000) return new Response(null, { status: 413 });
  const body = await req.text();
  if (body.length > 64_000) return new Response(null, { status: 413 });
  const ok = await svixVerify(secret, { id: req.headers.get('svix-id'), timestamp: req.headers.get('svix-timestamp'), signature: req.headers.get('svix-signature') }, body);
  if (!ok) return new Response(null, { status: 401 });
  let ev: any;
  try { ev = JSON.parse(body); } catch { return new Response(null, { status: 400 }); }
  const kind = ev?.type === 'email.complained' ? 'complaint'
    : ev?.type === 'email.bounced' && !/transient|temporary|soft/i.test(String(ev?.data?.bounce?.type ?? '')) ? 'bounce' : null;
  if (!kind) return new Response(null, { status: 204 });
  const to: string[] = (Array.isArray(ev?.data?.to) ? ev.data.to : [ev?.data?.to]).filter((x: unknown): x is string => typeof x === 'string').slice(0, 50);
  for (const addr of to) {
    const m = addr.match(/<([^>]+)>/);
    const email = (m ? m[1] : addr).trim().toLowerCase();
    if (!email.includes('@')) continue;
    await suppress(env.DB, await eidx(email), kind);
  }
  return new Response(null, { status: 204 });
}

export async function suppress(db: D1Database, key: string, kind: 'bounce' | 'complaint') {
  await db.prepare("UPDATE cms_subscribers SET status = 'unsubscribed', suppressed = ?, updated_at = ? WHERE email = ?").bind(kind, now(), key).run();
}
