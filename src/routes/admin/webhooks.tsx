// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { AppEnv } from '../../types';
import { flash } from '../../lib/auth';
import { fmtDate, str } from '../../lib/util';
import { notifyOwner } from '../../core/notify';
import { checkWebhookUrl, MAX_WEBHOOK_ENDPOINTS, parseEvents, WEBHOOK_EVENTS } from '../../core/webhooks';
import { createEndpoint, sendTestWebhook } from '../../lib/webhooks';
import { Banner, PageHeader } from '../../views/ui';
import { logAccess, render } from './common';
import { reauth } from './settings';
import { ConfirmPassword } from './common';

/** Settings → Webhooks. Owner only (lib/permissions.ts sends unknown settings paths to the owner). */
const r = new Hono<AppEnv>();
const HOME = '/admin/settings/webhooks';

type Ep = { id: string; url: string; events: string; enabled: number; include_buyer: number; created_at: number; ok: number; failed: number; pending: number };
type Dl = { id: string; endpoint_id: string; event: string; status: string; attempts: number; last_code: number | null; last_error: string; created_at: number; url: string };

async function page(c: Context<AppEnv>, shownSecret?: { url: string; secret: string }) {
  const eps = (await c.env.DB.prepare(
    `SELECT e.id, e.url, e.events, e.enabled, e.include_buyer, e.created_at,
       (SELECT COUNT(*) FROM webhook_deliveries d WHERE d.endpoint_id = e.id AND d.status = 'ok') AS ok,
       (SELECT COUNT(*) FROM webhook_deliveries d WHERE d.endpoint_id = e.id AND d.status = 'failed') AS failed,
       (SELECT COUNT(*) FROM webhook_deliveries d WHERE d.endpoint_id = e.id AND d.status = 'pending') AS pending
     FROM webhook_endpoints e WHERE e.app_id IS NULL ORDER BY e.created_at`).all<Ep>()).results;
  const recent = (await c.env.DB.prepare(
    'SELECT d.id, d.endpoint_id, d.event, d.status, d.attempts, d.last_code, d.last_error, d.created_at, e.url FROM webhook_deliveries d JOIN webhook_endpoints e ON e.id = d.endpoint_id WHERE e.app_id IS NULL ORDER BY d.created_at DESC LIMIT 15').all<Dl>()).results;
  const sealed = !!c.env.PASSWORD_PEPPER;
  return render(c, 'Webhooks', 'settings', (
    <div class="page-narrow">
      <PageHeader title="Webhooks" back="/admin/settings" sub="Send events to your own systems (accounting, a warehouse, Slack): orders, payment issues, subscriptions and reviews. Payloads hold ids, amounts, country and items, and never names or addresses. The buyer's email is added to order events only if you tick it for a webhook." />
      {shownSecret ? (
        <div class="card">
          <h2 class="mb-8">Signing secret for {shownSecret.url}</h2>
          <p class="mt-0">Copy it now. It is not shown again.</p>
          <p><code class="mono" style="word-break:break-all">{shownSecret.secret}</code></p>
          <p class="hint m-0">Each request has a <code>Bitpify-Signature: t=…,v1=…</code> header: the hex HMAC-SHA256 of <code>t + "." + body</code> with this secret. Reject requests whose <code>t</code> is more than a few minutes old.</p>
        </div>
      ) : null}
      {eps.map((e) => (
        <div class="card">
          <div class="card-h"><h2 class="mono fs-12" style="word-break:break-all">{e.url}</h2>{e.enabled ? <span class="badge b-ok">On</span> : <span class="badge">Off</span>}</div>
          <p class="muted mt-0">{e.events === '*' ? 'All events' : e.events.split(',').join(', ')} · {e.ok} delivered, {e.pending} waiting, {e.failed} failed · added {fmtDate(e.created_at, false)}{e.include_buyer ? ' · sends the buyer\'s email' : ''}</p>
          <div class="hstack">
            <form class="inline" method="post" action={`${HOME}/${e.id}/test`}><button class="btn" type="submit">Send test</button></form>
            <form class="inline" method="post" action={`${HOME}/${e.id}/toggle`}><button class="btn" type="submit">{e.enabled ? 'Turn off' : 'Turn on'}</button></form>
            <form class="inline" method="post" action={`${HOME}/${e.id}/delete`} data-confirm="Remove this webhook? Waiting deliveries are dropped."><button class="btn btn-critical" type="submit">Remove</button></form>
          </div>
        </div>
      ))}
      {eps.length < MAX_WEBHOOK_ENDPOINTS ? (
        <form class="card" method="post" action={`${HOME}/new`} autocomplete="off">
          <h2 class="mb-8">Add a webhook</h2>
          {!sealed ? <Banner tone="err" title="Webhooks can't be added yet.">The Worker needs its password pepper secret (PASSWORD_PEPPER) to store signing secrets. See the README, "After the first deploy".</Banner> : null}
          <div class="field"><label for="wh-url">Address</label><input id="wh-url" type="url" name="url" placeholder="https://example.com/hooks/bitpify" maxlength={500} required /><span class="hint">https:// and a public host name.</span></div>
          <fieldset class="perm-grid"><legend>Events</legend>
            {Object.entries(WEBHOOK_EVENTS).map(([k, d]) => <label class="check"><input type="checkbox" name="events" value={k} /><span><b class="mono">{k}</b><span class="hint" style="display:block">{d}</span></span></label>)}
            <p class="hint" style="margin:6px 0 0">Tick none to receive all of them.</p>
          </fieldset>
          <label class="check"><input type="checkbox" name="include_buyer" value="1" /><span><b>Include the buyer's email in order events</b><span class="hint" style="display:block">Off by default. Only for a system you run and trust: the receiver gets a customer's email address. It is added when the event is sent and is never kept in the delivery log. You can't change this later; remove the webhook and add it again.</span></span></label>
          <ConfirmPassword c={c} id="wh-pw" button="Add webhook" disabled={!sealed} about="A webhook sends order events to another system, so adding one needs your password. Its signing secret is shown once." />
        </form>
      ) : <p class="hint">The limit is {MAX_WEBHOOK_ENDPOINTS} webhooks.</p>}
      {recent.length ? (
        <div class="card card-flush">
          <table class="tbl">
            <thead><tr><th>When</th><th>Event</th><th>Address</th><th>Result</th></tr></thead>
            <tbody>{recent.map((d) => (
              <tr><td class="muted nowrap">{fmtDate(d.created_at)}</td><td class="mono">{d.event}</td><td class="muted" style="word-break:break-all">{d.url}</td>
                <td>{d.status === 'ok' ? <span class="badge b-ok">{d.last_code ?? 'OK'}</span> : d.status === 'pending' ? <span class="badge b-warn">Retrying · {d.last_error || 'queued'}</span> : <span class="badge b-crit">Failed · {d.last_error}</span>}</td></tr>
            ))}</tbody>
          </table>
        </div>
      ) : null}
    </div>
  ));
}

r.get('/', (c) => page(c));

r.post('/new', async (c) => {
  const f = await c.req.parseBody({ all: true });
  const bad = await reauth(c, Array.isArray(f.current) ? f.current[0] : f.current);
  if (bad) { flash(c, 'err', bad, { field: 'current' }); return c.redirect(HOME, 303); }
  if (!c.env.PASSWORD_PEPPER) { flash(c, 'err', 'The Worker is missing its password pepper secret (PASSWORD_PEPPER), so this can\'t be stored. See the README, "After the first deploy".'); return c.redirect(HOME, 303); }
  const url = str(Array.isArray(f.url) ? f.url[0] : f.url, 500);
  const why = checkWebhookUrl(url);
  if (why) { flash(c, 'err', why, { field: 'url' }); return c.redirect(HOME, 303); }
  const n = (await c.env.DB.prepare('SELECT COUNT(*) AS n FROM webhook_endpoints WHERE app_id IS NULL').first<{ n: number }>())?.n ?? 0;
  if (n >= MAX_WEBHOOK_ENDPOINTS) { flash(c, 'err', `The limit is ${MAX_WEBHOOK_ENDPOINTS} webhooks.`); return c.redirect(HOME, 303); }
  const withBuyer = (Array.isArray(f.include_buyer) ? f.include_buyer[0] : f.include_buyer) === '1';
  const made = await createEndpoint(c.env, url, parseEvents(f.events), c.var.admin!.email, { includeBuyer: withBuyer });
  await logAccess(c, 'Added a webhook', new URL(url).host + (withBuyer ? ' (sends the buyer\'s email)' : ''));
  try { await notifyOwner(c.env, { title: '🔔 Webhook added', body: `${new URL(url).host}\nBy ${c.var.admin!.email}` }, { ctx: c.executionCtx }); } catch { /* no ctx in tests */ }
  return page(c, { url, secret: made.secret });
});

r.post('/:id/test', async (c) => {
  const res = await sendTestWebhook(c.env, c.req.param('id'));
  if (!res) return c.notFound();
  flash(c, res.ok ? 'ok' : 'err', res.ok ? `The receiver answered ${res.code}.` : `The test failed: ${res.error}.`);
  return c.redirect(HOME, 303);
});

r.post('/:id/toggle', async (c) => {
  await c.env.DB.prepare('UPDATE webhook_endpoints SET enabled = 1 - enabled WHERE id = ?1 AND app_id IS NULL').bind(c.req.param('id')).run();
  return c.redirect(HOME, 303);
});

r.post('/:id/delete', async (c) => {
  await c.env.DB.prepare('DELETE FROM webhook_deliveries WHERE endpoint_id = (SELECT id FROM webhook_endpoints WHERE id = ?1 AND app_id IS NULL)').bind(c.req.param('id')).run();
  await c.env.DB.prepare('DELETE FROM webhook_endpoints WHERE id = ?1 AND app_id IS NULL').bind(c.req.param('id')).run();
  await logAccess(c, 'Removed a webhook', c.req.param('id'));
  return c.redirect(HOME, 303);
});

export default r;
