// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { Hono, type Context } from 'hono';
import type { AppEnv } from '../../types';
import { API_AREAS, API_BASE, createToken, EXPIRY_DAYS, listTokens, MAX_NAME, recentLog, revokeToken, type ApiToken } from '../../lib/apiTokens';
import { clearFailures, flash, recordFailure, tooManyAttempts } from '../../lib/auth';
import { mailConfigured, securityNoticeEmail, sendMail } from '../../lib/mail';
import { saveSettings } from '../../lib/settings';
import { hasTotp, verifyTotpLogin } from '../../lib/totp';
import { fmtDate, str } from '../../lib/util';
import { SHOP_URL } from '../../core/store';
import { notifyOwner } from '../../core/notify';
import { PageHeader } from '../../views/ui';
import { logActivity, render } from './common';
import { reauth } from './settings';
import { API_BUYERS_PER_DAY } from '../adminApi';

/**
 * Settings → API access (owner only: lib/permissions.ts treats this path as owner-only, and every route checks the role
 * again). Turning the API on and making a token ask for the password each time; turning it off and revoking do not.
 */
const r = new Hono<AppEnv>();
const BACK = '/admin/settings/api';

r.use('*', async (c, next) => {
  if (c.var.admin?.role !== 'owner') return c.text('Forbidden', 403);
  await next();
});

/** The password, and a fresh authenticator code when the owner has one. A token outlives the session that made it. */
export async function confirm(c: Context<AppEnv>, f: Record<string, unknown>): Promise<string | null> {
  const err = await reauth(c, f.current, { strict: true });
  if (err) return err;
  const me = c.var.admin!;
  if (!(await hasTotp(c.env.DB, me.id))) return null;
  if (await tooManyAttempts(c, 'admin2fa', me.id)) return 'Too many attempts — wait 15 minutes.';
  const code = str(f.code, 12);
  if (/^\d{3}\s?\d{3}$/.test(code) && (await verifyTotpLogin(c.env.DB, c.env.PASSWORD_PEPPER ?? '', me.id, code))) { await clearFailures(c, 'admin2fa', me.id); return null; }
  await recordFailure(c, 'admin2fa', me.id);
  return 'Enter the current 6-digit code from your authenticator app.';
}

/** Every owner hears about a new token, without the token. */
async function announce(c: Context<AppEnv>, summary: string, scopes: readonly string[]) {
  const me = c.var.admin!;
  const what = `An API token was created (${summary}) by ${me.email}. ${scopes.includes('buyers:read') ? 'It can read the names and addresses of your buyers.' : 'It gives a program access to your shop.'} If this was not you, sign in, revoke it under Settings → API access, and reset your password.`;
  if (mailConfigured(c.env)) {
    const owners = (await c.env.DB.prepare("SELECT email FROM cms_admins WHERE role = 'owner'").all<{ email: string }>()).results;
    const sends = Promise.all(owners.map((o) => sendMail(c.env, { to: o.email, ...securityNoticeEmail(c.var.settings, what) }).catch(() => undefined)));
    try { c.executionCtx.waitUntil(sends); } catch { await sends; }
  }
  try { await notifyOwner(c.env, { title: 'API token created', body: `${summary}\nBy ${me.email}` }, { ctx: c.executionCtx }); } catch { /* no ctx in tests */ }
}

const when = (ms: number | null) => (ms === null ? 'Never' : fmtDate(ms));
const stateOf = (t: ApiToken, now: number) => (t.revokedAt !== null ? ['Revoked', 'b-off'] : t.expiresAt <= now ? ['Expired', 'b-off'] : !t.ownerStillThere ? ['No owner', 'b-bad'] : ['Live', 'b-ok']);
const access = (t: ApiToken) => API_AREAS.flatMap(([area, label]) => (t.scopes.includes(`${area}:write` as never) ? [`${label}: read and write`] : t.scopes.includes(`${area}:read` as never) ? [`${label}: read`] : [])).join(' · ');

async function page(c: Context<AppEnv>, fresh?: { token: string; name: string }, typed: Record<string, unknown> = {}) {
  const on = !!c.var.settings.api_enabled;
  const me = c.var.admin!;
  const [tokens, log, totp] = await Promise.all([listTokens(c.env.DB), recentLog(c.env.DB, { limit: 100 }), hasTotp(c.env.DB, me.id)]);
  const now = Date.now();
  const Password = ({ id }: { id: string }) => (
    <>
      <div class="field"><label for={id}>Your password</label><input id={id} type="password" name="current" autocomplete="current-password" required /></div>
      {totp ? <div class="field"><label for={`${id}-code`}>Authenticator code</label><input id={`${id}-code`} type="text" name="code" inputmode="numeric" autocomplete="one-time-code" required /></div> : null}
    </>
  );
  return render(c, 'API access', 'settings', (
    <div class="page-narrow">
      <PageHeader title="API access" back="/admin/settings" sub="Lets your own programs read and change products, stock and orders, with a token instead of your password. Off until you turn it on." />

      {fresh ? (
        <div class="card" role="status">
          <div class="card-h"><h2>Copy the token now</h2></div>
          <p class="mt-0">This is the only time <b>{fresh.name}</b> is shown. Keep it in your program’s secret store, not in code or email.</p>
          <div class="field"><label for="new-token">Token</label><input id="new-token" type="text" class="mono" readonly value={fresh.token} autocomplete="off" spellcheck={false} /></div>
          <button class="btn" type="button" data-copy={fresh.token}>Copy</button>
        </div>
      ) : null}

      <div class="card">
        <div class="card-h"><h2>Admin API</h2><span class={`badge ${on ? 'b-ok' : 'b-off'}`}>{on ? 'On' : 'Off'}</span></div>
        <p class="mt-0">Address: <span class="mono">{SHOP_URL}{API_BASE}</span></p>
        <p class="hint">No token can reach settings, staff, secrets, customer accounts, store credit or gift cards, or make a refund. Buyers’ names and addresses need an access of their own.{c.env.CF_ACCESS_AUD ? ' Cloudflare Access protects /admin, not this address: the token is what protects it.' : ''}</p>
        {on ? (
          <form method="post" action={`${BACK}/off`} data-nosavebar>
            <button class="btn" type="submit">Turn the API off</button>
            <p class="hint mb-0">Every token stops working at once. They work again if you turn it back on; revoke a token to end it for good.</p>
          </form>
        ) : (
          <form method="post" action={`${BACK}/on`} data-nosavebar>
            <Password id="on-password" />
            <button class="btn btn-primary" type="submit">Turn the API on</button>
          </form>
        )}
      </div>

      <div class="card card-flush">
        <div class="card-h" style="padding:16px 16px 0"><h2>Tokens</h2></div>
        {tokens.length ? (
          <table class="tbl">
            <thead><tr><th>Token</th><th>Expires</th><th>Last used</th><th></th></tr></thead>
            <tbody>
              {tokens.map((t) => {
                const [label, cls] = stateOf(t, now);
                return (
                  <tr>
                    <td><b>{t.name}</b> <span class={`badge ${cls}`}>{label}</span>
                      <div class="subtle fs-12">{access(t)}</div>
                      <div class="subtle fs-12 mono">…{t.hint}</div></td>
                    <td>{when(t.expiresAt)}</td>
                    <td>{when(t.lastUsedAt)}</td>
                    <td class="num">{t.revokedAt === null ? (
                      <form method="post" action={`${BACK}/${t.id}/revoke`} data-confirm={`Revoke “${t.name}”? Programs using it stop working at once.`} data-nosavebar>
                        <button class="btn btn-danger" type="submit" aria-label={`Revoke ${t.name}`}>Revoke</button>
                      </form>
                    ) : null}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : <p class="muted" style="padding:0 16px 16px">No tokens yet.</p>}
      </div>

      {on ? (
        <form class="card" method="post" action={BACK} data-nosavebar autocomplete="off">
          <div class="card-h"><h2>New token</h2></div>
          <div class="field"><label for="t-name">Name</label><input id="t-name" type="text" name="name" value={str(typed.name, MAX_NAME)} required maxlength={MAX_NAME} placeholder="Stock sync" /><span class="hint">What uses it, so you know which one to revoke.</span></div>
          <div class="row">
            {API_AREAS.map(([area, label, write]) => (
              <div class="field"><label for={`s-${area}`}>{label}</label>
                <select id={`s-${area}`} name={`scope_${area}`}>
                  <option value="">No access</option>
                  <option value="read" selected={typed[`scope_${area}`] === 'read'}>Read</option>
                  {write ? <option value="write" selected={typed[`scope_${area}`] === 'write'}>Read and write</option> : null}
                </select>
              </div>
            ))}
          </div>
          <div class="field"><label for="t-days">Expires after</label>
            <select id="t-days" name="days">{EXPIRY_DAYS.map((d) => <option value={String(d)} selected={String(d) === (str(typed.days, 4) || '30')}>{d} days</option>)}</select></div>
          <p class="hint">Give it only what it needs. Whoever holds a token with write access to products can change your prices, and with write access to orders can mark them as shipped or cancel them.</p>
          <p class="hint"><b>Buyer details</b> are the names, emails, phone numbers and addresses on your orders. Pick it only for a program that ships for you. Each order it opens is in the access log, and it can open {API_BUYERS_PER_DAY} a day.</p>
          <Password id="new-password-confirm" />
          <button class="btn btn-primary" type="submit">Create token</button>
        </form>
      ) : null}

      <div class="card card-flush">
        <div class="card-h" style="padding:16px 16px 0"><h2>Recent requests</h2><span class="muted">the last 100</span></div>
        {log.length ? (
          <table class="tbl">
            <thead><tr><th>When</th><th>Token</th><th>Request</th><th class="num">Answer</th></tr></thead>
            <tbody>
              {log.map((l) => (
                <tr>
                  <td class="nowrap">{fmtDate(l.at)}</td>
                  <td>{l.token_name}</td>
                  <td><span class="mono fs-12">{l.method} {l.path.slice(API_BASE.length) || '/'}</span>{l.change ? <div class="fs-12">{l.change}</div> : null}</td>
                  <td class="num">{l.status || 'Not finished'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <p class="muted" style="padding:0 16px 16px">Nothing yet.</p>}
      </div>
      <p class="hint mt-12">Changes are also in the <a href="/admin/settings/activity">activity log</a>. Requests that only read are kept for 30 days, changes for a year.</p>
    </div>
  ));
}

r.get('/', (c) => page(c));

r.post('/on', async (c) => {
  const f = await c.req.parseBody();
  const err = await confirm(c, f);
  if (err) { flash(c, 'err', err, { field: 'current' }); return c.redirect(BACK, 303); }
  await saveSettings(c.env.DB, { api_enabled: 1 });
  await logActivity(c, 'Admin API: on');
  flash(c, 'ok', 'The API is on.');
  return c.redirect(BACK, 303);
});

r.post('/off', async (c) => {
  await saveSettings(c.env.DB, { api_enabled: 0 });
  await logActivity(c, 'Admin API: off');
  flash(c, 'ok', 'The API is off.');
  return c.redirect(BACK, 303);
});

r.post('/', async (c) => {
  const f = await c.req.parseBody();
  if (!c.var.settings.api_enabled) { flash(c, 'err', 'Turn the API on first.'); return c.redirect(BACK, 303); }
  const err = await confirm(c, f);
  if (err) { flash(c, 'err', err, { field: 'current' }); return c.redirect(BACK, 303); }
  const scopes = API_AREAS.flatMap(([area, , write]) => {
    const v = str(f[`scope_${area}`], 5);
    return v === 'write' && write ? [`${area}:write`] : v === 'read' ? [`${area}:read`] : [];
  });
  const made = await createToken(c.env.DB, { name: str(f.name, 200), scopes, days: Number(str(f.days, 4)), by: c.var.admin!.id });
  if (!made.ok) { flash(c, 'err', made.error); return c.redirect(BACK, 303); }
  const summary = `“${made.name}”, ${made.scopes.join(', ')}, expires ${new Date(made.expiresAt).toISOString().slice(0, 10)}`;
  await logActivity(c, `API token created: ${summary}`);
  await announce(c, summary, made.scopes);
  // Answered here rather than after a redirect: the token is never put in a cookie, an address or the database.
  c.header('cache-control', 'no-store');
  return page(c, { token: made.token, name: made.name });
});

r.post('/:id/revoke', async (c) => {
  const name = await revokeToken(c.env.DB, c.req.param('id').slice(0, 40));
  if (name === null) flash(c, 'err', 'That token is already revoked.');
  else { await logActivity(c, `API token revoked: “${name}”`); flash(c, 'ok', `“${name}” no longer works.`); }
  return c.redirect(BACK, 303);
});

export default r;
