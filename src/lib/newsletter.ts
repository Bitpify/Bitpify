// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import type { Env, Settings } from '../types';
import { issueToken } from './auth';
import { randomToken } from './crypto';
import { campaignEmail, marketingEmail, newsletterConfirmEmail, sendMail } from './mail';
import { freezeCampaign } from './email';
import { now } from './util';
import { eidx, sealSubscriber, subscriberEmail } from './pii';
import { PEOPLE } from './people';
import { parseStored, segmentWhere } from '../core/segments';

/**
 * Double opt-in by default. `confirmed` skips the email step — only use it when
 * the address is already proven (a verified, logged-in customer).
 * Rows are keyed by the email's blind index; the address itself is sealed.
 */
export async function subscribe(env: Env, s: Settings, email: string, source: string, confirmed: boolean) {
  const t = now();
  const key = await eidx(email);
  const pii = await sealSubscriber(key, email);
  const existing = await env.DB.prepare('SELECT status FROM cms_subscribers WHERE email = ?').bind(key).first<{ status: string }>();
  if (existing?.status === 'subscribed') return 'already';
  if (confirmed) {
    await env.DB.prepare(
      `INSERT INTO cms_subscribers(email, status, source, unsub_token, created_at, confirmed_at, updated_at, pii) VALUES (?, 'subscribed', ?, ?, ?, ?, ?, ?)
       ON CONFLICT(email) DO UPDATE SET status = 'subscribed', suppressed = NULL, confirmed_at = excluded.confirmed_at, updated_at = excluded.updated_at, pii = excluded.pii`,
    ).bind(key, source, randomToken(18), t, t, t, pii).run();
    return 'subscribed';
  }
  await env.DB.prepare(
    `INSERT INTO cms_subscribers(email, status, source, unsub_token, created_at, updated_at, pii) VALUES (?, 'pending', ?, ?, ?, ?, ?)
     ON CONFLICT(email) DO UPDATE SET status = CASE WHEN status = 'subscribed' THEN status ELSE 'pending' END, updated_at = excluded.updated_at, pii = excluded.pii`,
  ).bind(key, source, randomToken(18), t, t, pii).run();
  // One confirmation email per address per 24 h, however often the form is
  // posted: stops the signup form being used to flood someone's inbox.
  const recent = await env.DB.prepare("SELECT 1 FROM cms_tokens WHERE kind = 'nl_confirm' AND subject = ? AND expires_at > ? LIMIT 1")
    .bind(key, t + 6 * 86400_000).first();
  if (recent) return 'pending';
  const token = await issueToken(env.DB, 'nl_confirm', key, 7 * 86400_000);
  await sendMail(env, { to: email, ...newsletterConfirmEmail(s, `${env.PUBLIC_URL.replace(/\/$/, '')}/account/newsletter/confirm?t=${token}`) });
  return 'pending';
}

/** `key` = the email's blind index (eidx). */
export async function unsubscribe(db: D1Database, key: string) {
  await db.prepare("UPDATE cms_subscribers SET status = 'unsubscribed', updated_at = ? WHERE email = ?").bind(now(), key).run();
}

/** `key` = the email's blind index (eidx). */
export async function subscriberStatus(db: D1Database, key: string): Promise<string | null> {
  return (await db.prepare('SELECT status FROM cms_subscribers WHERE email = ?').bind(key).first<{ status: string }>())?.status ?? null;
}

/**
 * Snapshot the audience, then the cron sends in batches. A campaign with a
 * segment goes only to the confirmed subscribers who match it; if that segment
 * has been deleted the campaign is not started (never widened to everyone).
 */
export async function startCampaign(env: Env, campaignId: string): Promise<boolean> {
  const db = env.DB;
  const t = now();
  const cp = await db.prepare("SELECT id, subject, blocks, utm, segment_id FROM cms_campaigns WHERE id = ? AND status = 'draft'").bind(campaignId).first<{ id: string; subject: string; blocks: string | null; utm: number; segment_id: string | null }>();
  if (!cp) return false;
  let from = "SELECT ?, email FROM cms_subscribers WHERE status = 'subscribed'";
  let binds: (string | number)[] = [campaignId];
  let segName: string | null = null;
  if (cp.segment_id) {
    const seg = await db.prepare('SELECT name, filters FROM customer_segments WHERE id = ?').bind(cp.segment_id).first<{ name: string; filters: string }>();
    if (!seg) return false;
    segName = seg.name;
    const w = segmentWhere(parseStored(seg.filters), t);
    from = `SELECT ?, k FROM (${PEOPLE}) WHERE nl = 'subscribed' AND ${w.sql}`;
    binds = [campaignId, ...w.binds];
  }
  // The email is rendered once, with its click-counting links, before anyone gets it.
  await freezeCampaign(env, cp);
  await db.batch([
    db.prepare(`INSERT OR IGNORE INTO cms_campaign_sends(campaign_id, email) ${from}`).bind(...binds),
    db.prepare(
      `UPDATE cms_campaigns SET status = 'sending', scheduled_at = NULL, started_at = ?, segment_name = ?, total = (SELECT COUNT(*) FROM cms_campaign_sends WHERE campaign_id = ?) WHERE id = ? AND status = 'draft'`,
    ).bind(t, segName, campaignId, campaignId),
  ]);
  return true;
}

/** Confirmed subscribers a campaign would reach right now (for the confirm prompt). */
export async function audienceSize(db: D1Database, segmentId: string | null): Promise<number | null> {
  if (!segmentId) return (await db.prepare("SELECT COUNT(*) AS n FROM cms_subscribers WHERE status = 'subscribed'").first<{ n: number }>())?.n ?? 0;
  const seg = await db.prepare('SELECT filters FROM customer_segments WHERE id = ?').bind(segmentId).first<{ filters: string }>();
  if (!seg) return null;
  const w = segmentWhere(parseStored(seg.filters));
  return (await db.prepare(`SELECT COUNT(*) AS n FROM (${PEOPLE}) WHERE nl = 'subscribed' AND ${w.sql}`).bind(...w.binds).first<{ n: number }>())?.n ?? 0;
}

/** Scheduled drafts whose time has come start sending (the batch below then sends them). */
export async function startScheduled(env: Env, t = now()): Promise<number> {
  const { results } = await env.DB.prepare("SELECT id FROM cms_campaigns WHERE status = 'draft' AND scheduled_at IS NOT NULL AND scheduled_at <= ? LIMIT 5").bind(t).all<{ id: string }>();
  let n = 0;
  for (const r of results) {
    if (await startCampaign(env, r.id)) n++;
    // A segment deleted in the meantime: unschedule, so it isn't retried every minute.
    else await env.DB.prepare("UPDATE cms_campaigns SET scheduled_at = NULL WHERE id = ? AND status = 'draft'").bind(r.id).run();
  }
  return n;
}

export async function sendCampaignBatch(env: Env, s: Settings, batch = 40) {
  await startScheduled(env);
  const camp = await env.DB.prepare("SELECT * FROM cms_campaigns WHERE status = 'sending' ORDER BY started_at LIMIT 1").first<any>();
  if (!camp) return 0;
  const { results } = await env.DB.prepare(
    `SELECT cs.email, sub.unsub_token, sub.status, sub.pii FROM cms_campaign_sends cs JOIN cms_subscribers sub ON sub.email = cs.email
      WHERE cs.campaign_id = ? AND cs.sent_at IS NULL AND cs.error IS NULL LIMIT ?`,
  ).bind(camp.id, batch).all<{ email: string; unsub_token: string; status: string; pii: string | null }>();
  let sent = 0;
  for (const r of results) {
    if (r.status !== 'subscribed') {
      await env.DB.prepare('UPDATE cms_campaign_sends SET error = ? WHERE campaign_id = ? AND email = ?').bind('unsubscribed', camp.id, r.email).run();
      continue;
    }
    const unsub = `${env.PUBLIC_URL.replace(/\/$/, '')}/account/newsletter/unsubscribe?u=${encodeURIComponent(r.unsub_token)}`;
    const mail = camp.rendered_html
      ? marketingEmail(s, { subject: camp.subject, preheader: camp.preheader ?? '', html: camp.rendered_html, text: camp.rendered_text ?? '' }, unsub)
      : campaignEmail(s, camp.subject, camp.body, unsub);
    const res = await sendMail(env, { to: await subscriberEmail(r), ...mail });
    await env.DB.prepare('UPDATE cms_campaign_sends SET sent_at = ?, error = ? WHERE campaign_id = ? AND email = ?')
      .bind(res.ok ? now() : null, res.ok ? null : (res.error || 'error').slice(0, 200), camp.id, r.email).run();
    if (res.ok) sent++;
  }
  await env.DB.prepare(
    `UPDATE cms_campaigns SET sent_count = (SELECT COUNT(*) FROM cms_campaign_sends WHERE campaign_id = ?1 AND sent_at IS NOT NULL),
       status = CASE WHEN (SELECT COUNT(*) FROM cms_campaign_sends WHERE campaign_id = ?1 AND sent_at IS NULL AND error IS NULL) = 0 THEN 'sent' ELSE status END,
       sent_at = CASE WHEN (SELECT COUNT(*) FROM cms_campaign_sends WHERE campaign_id = ?1 AND sent_at IS NULL AND error IS NULL) = 0 THEN ?2 ELSE sent_at END
     WHERE id = ?1`,
  ).bind(camp.id, now()).run();
  return sent;
}
