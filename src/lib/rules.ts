// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Runs the rules of core/rules.ts. What happened is queued in rule_events: orders where their webhooks are sent
 * (lib/ruleQueue.ts), low stock by a trigger in the database (migrations/0096). The every-minute job claims what waits,
 * checks each rule's conditions against the order as it is then, and emails or tags.
 *
 * - One email per rule and run, however many orders or items it is about. It has no buyer details.
 * - An event whose email fails is tried again, three times in all. Tags are only ever added, so a repeat changes nothing.
 */
import type { D1Database } from '@cloudflare/workers-types';
import { loadProducts, resolveKey, splitKey, type Product } from '../core/catalog';
import { countryCode, countryName } from '../core/countries';
import { alertRecipients } from '../core/notify';
import { matches, withTags, type OrderFacts, type Rule, type RuleDraft, type RuleEvent } from '../core/rules';
import type { Env, OrderView, Settings } from '../types';
import { esc, sendMail } from './mail';
import { addEvent, getLines, getOrder, ORDER_SELECT, orderValue } from './orders';
import { addOrderTags } from './orderTags';
import { openNote, sealNote } from './pii';
import { money } from './util';

type Row = { id: number; name: string; event: string; conditions: string; actions: string; stock_at: number | null; enabled: number; runs: number; last_run_at: number | null; last_error: string };
const parsed = (v: string) => { try { const x = JSON.parse(v); return x && typeof x === 'object' && !Array.isArray(x) ? x : null; } catch { return null; } };
const toRule = (r: Row): Rule => {
  const [when, then] = [parsed(r.conditions), parsed(r.actions)];
  // Damaged: nothing is done, rather than something for every order.
  return { id: r.id, name: r.name, event: r.event as RuleEvent, if: when ?? {}, then: when && then ? then : {}, stockAt: r.stock_at, enabled: r.enabled === 1, runs: r.runs, lastRunAt: r.last_run_at, lastError: r.last_error };
};

export const listRules = async (db: D1Database): Promise<Rule[]> => (await db.prepare('SELECT * FROM auto_rules ORDER BY name COLLATE NOCASE, id').all<Row>()).results.map(toRule);
export const getRule = async (db: D1Database, id: number): Promise<Rule | null> => { const r = await db.prepare('SELECT * FROM auto_rules WHERE id = ?1').bind(id).first<Row>(); return r && toRule(r); };

export async function saveRule(db: D1Database, id: number | null, r: RuleDraft, by: string): Promise<number | null> {
  const v = [r.name, r.event, JSON.stringify(r.if), JSON.stringify(r.then), r.stockAt] as const;
  if (id === null) return (await db.prepare('INSERT INTO auto_rules (name, event, conditions, actions, stock_at, created_by, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7) RETURNING id').bind(...v, by, Date.now()).first<{ id: number }>())?.id ?? null;
  const [res] = await db.batch<{ id: number }>([
    db.prepare("UPDATE auto_rules SET name = ?1, event = ?2, conditions = ?3, actions = ?4, stock_at = ?5, last_error = '' WHERE id = ?6 RETURNING id").bind(...v, id),
    // What waits was for the rule as it was.
    db.prepare('DELETE FROM rule_events WHERE rule_id = ?1').bind(id),
  ]);
  return res.results[0]?.id ?? null;
}
export const setRuleOn = (db: D1Database, id: number, on: boolean) => db.batch([
  db.prepare('UPDATE auto_rules SET enabled = ?2 WHERE id = ?1').bind(id, on ? 1 : 0),
  db.prepare('DELETE FROM rule_events WHERE rule_id = ?1').bind(id),
]);
export const deleteRule = (db: D1Database, id: number) => db.batch([db.prepare('DELETE FROM rule_events WHERE rule_id = ?1').bind(id), db.prepare('DELETE FROM auto_rules WHERE id = ?1').bind(id)]);

const codesOf = (o: OrderView): string[] => { const l = (() => { try { return JSON.parse(o.discount_lines ?? '[]'); } catch { return []; } })(); return Array.isArray(l) ? l.map((d) => d?.code).filter((c): c is string => typeof c === 'string' && !!c) : []; };

export async function orderFacts(db: D1Database, o: OrderView, slugs: readonly string[]): Promise<OrderFacts> {
  const paid = "x.status IN ('paid', 'shipped') AND x.balance_open = 0";
  const b = o.buyer_email_idx ? await db.prepare(
    `SELECT COALESCE(SUM(x.id <> ?2), 0) AS before, COUNT(*) AS orders, COALESCE(SUM(x.total_cents + COALESCE(m.shipping_cents, 0)), 0) AS spent
       FROM orders x LEFT JOIN cms_order_meta m ON m.order_id = x.id WHERE x.buyer_email_idx = ?1 AND ${paid}`,
  ).bind(o.buyer_email_idx, o.id).first<{ before: number; orders: number; spent: number }>() : null;
  return {
    totalCents: orderValue(o), country: countryCode(o.buyer_country), products: new Set(slugs.map((s) => splitKey(s).slug)), company: !!o.company_id, codes: codesOf(o),
    delivery: o.channel === 'pos' ? 'counter' : o.local_delivery != null ? 'local' : o.shipping_kind === 'pickup' || o.shipping_kind === 'locker' ? o.shipping_kind : 'ship',
    buyer: b && { before: b.before, orders: b.orders, spentCents: b.spent },
  };
}

/** The last orders this rule would have been for, as things are now. For trying a rule out: nothing is done. */
export async function tryRule(db: D1Database, r: Pick<Rule, 'if'>, n = 20): Promise<{ looked: number; hits: string[] }> {
  const orders = (await db.prepare(`${ORDER_SELECT} ORDER BY o.created_at DESC LIMIT ${n}`).all<OrderView>()).results, hits: string[] = [];
  for (const o of orders) if (matches(r.if, await orderFacts(db, o, (await getLines(db, o.id)).map((l) => l.slug)))) hits.push(o.id);
  return { looked: orders.length, hits };
}

/** Adds tags to the buyer's note, sealed like the rest of it. False: no buyer, nothing new, or no room. */
async function tagCustomer(db: D1Database, idx: string | null, tags: readonly string[], t: number): Promise<boolean> {
  if (!idx) return false;
  // Staff may be saving the note at this moment: only the row that was read is replaced.
  for (let i = 0; i < 3; i++) {
    const row = await db.prepare('SELECT * FROM cms_customer_notes WHERE email = ?1').bind(idx).first<{ email: string; note: string; tags: string; pii: string | null }>();
    const old = await openNote(row), next = withTags(old?.tags ?? '', tags);
    if (!next) return false;
    const pii = await sealNote(idx, old?.note ?? '', next);
    const res = row
      ? await db.prepare("UPDATE cms_customer_notes SET note = '', tags = '', updated_at = ?2, pii = ?3 WHERE email = ?1 AND pii IS ?4").bind(idx, t, pii, row.pii ?? null).run()
      : await db.prepare("INSERT OR IGNORE INTO cms_customer_notes (email, note, tags, updated_at, pii) VALUES (?1, '', '', ?2, ?3)").bind(idx, t, pii).run();
    if (res.meta.changes) return true;
  }
  return false;
}

type Item = { text: string; link: string };
function ruleEmail(s: Settings, r: Rule, items: Item[], base: string) {
  const what = r.event === 'stock.low' ? (items.length === 1 ? 'An item runs low' : `${items.length} items run low`) : items.length === 1 ? 'One order' : `${items.length} orders`;
  const foot = `You get this because of the rule “${r.name}” (Admin → Settings → Rules).`;
  return {
    subject: `${s.store_name}: ${r.name}${items.length > 1 ? ` (${items.length})` : ''}`.slice(0, 200),
    text: `${r.name}\n${r.then.note ? `\n${r.then.note}\n` : ''}\n${what}:\n${items.map((i) => `- ${i.text}\n  ${base}${i.link}`).join('\n')}\n\n${foot}`,
    html: `<div style="font-family:system-ui,sans-serif"><h2 style="font-size:18px">${esc(r.name)}</h2>${r.then.note ? `<p style="white-space:pre-line">${esc(r.then.note)}</p>` : ''}<p>${esc(what)}:</p><ul>${items.map((i) => `<li><a href="${esc(base + i.link)}">${esc(i.text)}</a></li>`).join('')}</ul><p style="color:#666;font-size:12px">${esc(foot)}</p></div>`,
  };
}

const NOBODY = 'nobody to email: the staff member is gone, or alerts are off';
const LEASE_MS = 5 * 60_000, MAX_ATTEMPTS = 3, PER_RUN = 25;

/** The every-minute job. Returns how many events were dealt with. */
export async function runRules(env: Env, s: Settings, t = Date.now(), send: typeof sendMail = sendMail): Promise<{ done: number; emails: number; failed: number }> {
  const db = env.DB, out = { done: 0, emails: 0, failed: 0 };
  const claimed = (await db.prepare(
    `UPDATE rule_events SET lease_until = ?1, attempts = attempts + 1 WHERE id IN (SELECT id FROM rule_events WHERE lease_until <= ?2 ORDER BY id LIMIT ${PER_RUN}) RETURNING id, rule_id, ref, attempts`,
  ).bind(t + LEASE_MS, t).all<{ id: number; rule_id: number; ref: string; attempts: number }>()).results;
  if (!claimed.length) return out;
  const base = env.PUBLIC_URL.replace(/\/$/, '');
  let products: Map<string, Product> | null = null;
  for (const id of new Set(claimed.map((e) => e.rule_id))) {
    const events = claimed.filter((e) => e.rule_id === id).sort((a, b) => a.id - b.id), drop = async (l: typeof events) => l.length && db.batch(l.map((e) => db.prepare('DELETE FROM rule_events WHERE id = ?1').bind(e.id)));
    try {
      const r = await getRule(db, id);
      if (!r?.enabled) { await drop(events); continue; }
      const items: (Item & { order: OrderView | null })[] = [];
      for (const e of events) {
        if (r.event === 'stock.low') {
          products ??= new Map((await loadProducts(db)).map((p) => [p.slug, p]));
          const p = products.get(splitKey(e.ref).slug), item = p && resolveKey(p, e.ref);
          const left = (await db.prepare('SELECT qty FROM stock WHERE slug = ?1').bind(e.ref).first<{ qty: number }>())?.qty;
          // Filled up meanwhile, no longer sold, or a bundle, whose items are counted instead.
          if (!p || !item || p.status === 'archived' || p.bundle || left === undefined || left > (r.stockAt ?? 0) || (r.if.products?.length && !r.if.products.includes(p.slug))) continue;
          items.push({ text: `${item.title ? `${p.name} — ${item.title}` : p.name}: ${left > 0 ? `${left} left` : 'sold out'}`, link: `/admin/products/${p.slug}`, order: null });
        } else {
          const o = await getOrder(db, e.ref);
          if (!o) continue;
          const lines = await getLines(db, o.id), f = await orderFacts(db, o, lines.map((l) => l.slug));
          if (!matches(r.if, f)) continue;
          const n = lines.reduce((a, l) => a + l.quantity, 0);
          items.push({ text: `${o.id}: ${money(f.totalCents)}, ${n} item${n === 1 ? '' : 's'}${f.country ? `, ${countryName(f.country)}` : ''}`, link: `/admin/orders/${o.id}`, order: o });
        }
      }
      if (!items.length) { await drop(events); out.done += events.length; continue; }
      const did = new Map<string, string[]>();
      for (const { order: o } of items) {
        if (!o) continue;
        const l: string[] = [];
        if (r.then.orderTags?.length && await addOrderTags(db, [o.id], r.then.orderTags)) l.push(`order tagged ${r.then.orderTags.join(', ')}`);
        if (r.then.customerTags?.length && await tagCustomer(db, o.buyer_email_idx, r.then.customerTags, t)) l.push(`customer tagged ${r.then.customerTags.join(', ')}`);
        did.set(o.id, l);
      }
      let error = '';
      if (r.then.owner || r.then.staff?.length) {
        const staff = r.then.staff?.length ? (await db.prepare('SELECT email FROM cms_admins WHERE id IN (SELECT value FROM json_each(?1))').bind(JSON.stringify(r.then.staff)).all<{ email: string }>()).results.map((a) => a.email) : [];
        const to = [...new Set([...(r.then.owner ? await alertRecipients(env) : []), ...staff].map((a) => a.toLowerCase()))];
        const mail = ruleEmail(s, r, items, base);
        let ok = 0;
        // The key makes a repeat after a crash harmless for whoever already got it.
        for (const a of to) { const res = await send(env, { to: a, ...mail, idempotencyKey: `rule/${id}/${events[0].id}/${events.length}/${a}`.slice(0, 250) }); if (res.ok || /^resend 409/.test(res.error ?? '')) ok++; else error = res.error ?? 'not sent'; }
        if (!to.length) error = NOBODY;
        out.emails += ok;
        // Said once: a repeat after an email that failed says it when it is through.
        if (ok && !(error && events.some((e) => e.attempts < MAX_ATTEMPTS))) for (const [oid, l] of did) did.set(oid, [...l, `emailed ${ok === 1 ? 'one person' : `${ok} people`}`]);
      }
      const again = error && error !== NOBODY ? events.filter((e) => e.attempts < MAX_ATTEMPTS) : [];
      for (const [oid, l] of did) if (l.length) await addEvent(db, oid, 'system', `Rule “${r.name}”: ${l.join('; ')}`);
      await drop(events.filter((e) => !again.includes(e)));
      await db.prepare('UPDATE auto_rules SET runs = runs + ?2, last_run_at = ?3, last_error = ?4 WHERE id = ?1').bind(id, again.length ? 0 : items.length, t, error.slice(0, 200)).run();
      if (error) out.failed += events.length; else out.done += events.length;
    } catch (e) {
      console.error('rule', id, e instanceof Error ? e.name : 'Error');
      await drop(events.filter((x) => x.attempts >= MAX_ATTEMPTS)).catch(() => undefined);
      out.failed += events.length;
    }
  }
  return out;
}
