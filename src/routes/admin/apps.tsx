// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { programParts } from '../../lib/checkoutParts';
import { Hono, type Context } from 'hono';
import type { AppEnv } from '../../types';
import { APP_LIMITS, manifestChanges, SCOPE_WORDS, STRONG, type AppManifest, type AppPlace } from '../../core/apps';
import { getProduct } from '../../core/catalog';
import { notifyOwner } from '../../core/notify';
import { isOrderId } from '../../core/stock';
import { WEBHOOK_EVENTS } from '../../core/webhooks';
import { API_BASE, recentLog } from '../../lib/apiTokens';
import { addApp, appLinks, connectApp, fetchManifest, getApp, listApps, openLink, OWNER_GONE, pauseApp, removeApp, type AppRow } from '../../lib/apps';
import { flash } from '../../lib/auth';
import { devFlagOn, isLocalHostname } from '../../lib/devmode';
import { mailConfigured, securityNoticeEmail, sendMail } from '../../lib/mail';
import { hasTotp } from '../../lib/totp';
import { fmtDate, relTime, str } from '../../lib/util';
import { standingOf, type Standing } from '../../core/directory';
import { directoryUrl, loadDirectory } from '../../lib/directory';
import { Banner, PageHeader } from '../../views/ui';
import { confirm } from './apiTokens';
import { logActivity, render } from './common';

/**
 * Settings → Apps (owner only: lib/permissions.ts, and every route checks again). Letting an app in, and letting it do more, ask
 * for the password each time, after a page that says in plain words what it gets. Pausing and removing do not.
 */
const r = new Hono<AppEnv>();
const HOME = '/admin/settings/apps';
r.use('*', async (c, next) => { if (c.var.admin?.role !== 'owner') return c.text('Forbidden', 403); await next(); });

/** A shop in development may use an app that runs on the same computer. */
const local = (c: Context<AppEnv>) => devFlagOn(c.env) && isLocalHostname(new URL(c.req.url).hostname);
const later = (c: Context<AppEnv>) => { try { return c.executionCtx; } catch { return null; } };
const hostOf = (url: string) => new URL(url).host;
const STATE: Record<AppRow['status'], [string, string]> = { connecting: ['Connecting', 'b-warn'], on: ['On', 'b-ok'], paused: ['Paused', 'b-off'], failed: ['Not connected', 'b-bad'] };

/** Every owner hears about it, by email and alert, without a secret in it. */
async function announce(c: Context<AppEnv>, title: string, what: string) {
  const text = `${what} by ${c.var.admin!.email}. If this was not you, sign in, remove it under Settings → Apps, and reset your password.`;
  if (mailConfigured(c.env)) {
    const owners = (await c.env.DB.prepare("SELECT email FROM cms_admins WHERE role = 'owner'").all<{ email: string }>()).results;
    const sends = Promise.all(owners.map((o) => sendMail(c.env, { to: o.email, ...securityNoticeEmail(c.var.settings, text) }).catch(() => undefined)));
    const ctx = later(c);
    if (ctx) ctx.waitUntil(sends); else await sends;
  }
  await notifyOwner(c.env, { title, body: text }, { ctx: later(c) ?? undefined }).catch(() => undefined);
}

const Rights = ({ app }: { app: AppManifest }) => {
  const item = (s: AppManifest['scopes'][number]) => <li>{SCOPE_WORDS[s]}{app.why[s] ? <div class="muted">{app.developer.name} says: “{app.why[s]}”</div> : null}</li>;
  const strong = app.scopes.filter((s) => STRONG.has(s)), other = app.scopes.filter((s) => !STRONG.has(s));
  return (
    <>
      {strong.length ? <><h3>Look at these twice</h3><ul class="app-list">{strong.map(item)}</ul></> : null}
      {other.length ? <><h3>{strong.length ? 'And' : 'It can'}</h3><ul class="app-list">{other.map(item)}</ul></> : null}
      {app.events.length ? <><h3>It is told when</h3><ul class="app-list">{app.events.map((e) => <li>{WEBHOOK_EVENTS[e]}</li>)}</ul></> : null}
      <p class="hint m-0">It can’t reach settings, staff, secrets, customer accounts, store credit or gift cards, and it can’t move money.</p>
    </>
  );
};
const About = ({ app, url }: { app: AppManifest; url: string }) => (
  <dl class="kv">
    <dt>Made by</dt><dd>{app.developer.website ? <a href={app.developer.website} target="_blank" rel="noopener noreferrer">{app.developer.name}</a> : app.developer.name}</dd>
    <dt>Runs on</dt><dd><b>{hostOf(url)}</b></dd>
    <dt>Help</dt><dd>{app.developer.support.includes('@') && !app.developer.support.startsWith('https://') ? <a href={`mailto:${app.developer.support}`}>{app.developer.support}</a> : <a href={app.developer.support} target="_blank" rel="noopener noreferrer">{app.developer.support}</a>}</dd>
    <dt>Privacy</dt><dd>{app.developer.privacy ? <a href={app.developer.privacy} target="_blank" rel="noopener noreferrer">Privacy policy</a> : 'It names no privacy policy.'}</dd>
  </dl>
);
const Style = () => <style>{`.app-list{margin:-8px 0 4px;padding-left:20px}.app-list li{margin:4px 0}.stack>h3{margin:0}`}</style>;

const Password = async ({ c }: { c: Context<AppEnv> }) => (
  <>
    <div class="field"><label for="app-pw">Your password</label><input id="app-pw" type="password" name="current" autocomplete="current-password" required /></div>
    {(await hasTotp(c.env.DB, c.var.admin!.id)) ? <div class="field"><label for="app-code">Authenticator code</label><input id="app-code" type="text" name="code" inputmode="numeric" autocomplete="one-time-code" required /></div> : null}
  </>
);

// ── The list ────────────────────────────────────────────────────────────
r.get('/', async (c) => {
  const apps = await listApps(c.env.DB), url = str(c.req.query('url'), APP_LIMITS.url);
  return render(c, 'Apps', 'settings', (
    <div class="page-narrow">
      <PageHeader title="Apps" back="/admin/settings" sub="Programs by other developers that work with your shop. An app runs on its developer’s own server; none of its code runs here. You see what it asks for before you let it in, and you can remove it at any time.">{directoryUrl(c.env) ? <a class="btn" href={`${HOME}/directory`}>Browse the directory</a> : null}</PageHeader>
      {apps.length ? (
        <div class="card card-flush"><table class="tbl">
          <thead><tr><th>App</th><th>Last used</th><th></th></tr></thead>
          <tbody>{apps.map((a) => (
            <tr>
              <td><a href={`${HOME}/${a.id}`}><b>{a.manifest.name}</b></a> <span class={`badge ${STATE[a.status][1]}`}>{STATE[a.status][0]}</span><div class="muted">{a.manifest.about}</div>{a.withdrawn ? <div class="fs-12" style="color:var(--crit)">Taken out of the directory: {a.withdrawn}</div> : null}{a.lastError || !a.ownerThere ? <div class="fs-12" style="color:var(--crit)">{a.ownerThere ? a.lastError : OWNER_GONE}</div> : null}</td>
              <td class="muted nowrap">{a.lastUsedAt ? relTime(a.lastUsedAt) : 'Never'}</td>
              <td class="num">{a.status === 'on' && a.manifest.openUrl ? <a class="btn" href={`/admin/apps/${a.id}/open`} target="_blank" rel="noopener">Open</a> : null}</td>
            </tr>
          ))}</tbody>
        </table></div>
      ) : null}
      {apps.length < APP_LIMITS.apps ? (
        <form class="card stack" method="post" action={`${HOME}/review`} data-nosavebar>
          <h2>Add an app</h2>
          <div class="field"><label for="app-url">Address of the app</label><input id="app-url" type="url" name="url" value={url} maxlength={APP_LIMITS.url} placeholder="https://app.example.com/bitpify-app.json" required /><span class="hint">Its developer gives you this address. You see what the app asks for next; nothing is connected yet.</span></div>
          <div class="hstack"><button class="btn btn-primary" type="submit">See what it asks for</button></div>
        </form>
      ) : <p class="hint">The limit is {APP_LIMITS.apps} apps.</p>}
    </div>
  ));
});

// ── The directory ───────────────────────────────────────────────────────
r.get('/directory', async (c) => {
  if (!directoryUrl(c.env)) return c.notFound();
  const [got, mine] = await Promise.all([loadDirectory(c.env, { local: local(c) }), listApps(c.env.DB)]), have = new Map(mine.map((a) => [a.manifest.handle, a.id]));
  return render(c, 'App directory', 'settings', (
    <div class="page-narrow">
      <PageHeader title="App directory" back={HOME} sub="Free to browse. Each app was looked at before it was listed: what it asks for fits what it does, and its developer can be reached. It still runs on its developer’s own server." />
      {!got.ok ? <Banner tone="warn" title="Nothing to show.">{got.error}</Banner> : got.dir.apps.length ? got.dir.apps.map(({ url, app, reviewed }) => {
        const strong = app.scopes.filter((x) => STRONG.has(x));
        return (
          <div class="card" data-app={app.handle}>
            <div class="card-h"><h2>{app.name}</h2><span class="muted">Reviewed {fmtDate(Date.parse(reviewed), false)}</span></div>
            <p class="mt-0">{app.about}</p>
            <p class="muted">By {app.developer.name}, on {hostOf(url)}. {strong.length ? <>Look twice: it can {strong.map((x) => SCOPE_WORDS[x].split(/[:.]/)[0]!.replace(/^./, (l) => l.toLowerCase())).join('; ')}.</> : 'It changes nothing you sell or ship, and does not see who your buyers are.'}</p>
            {have.has(app.handle) ? <a class="btn" href={`${HOME}/${have.get(app.handle)}`}>You have it</a> : <form method="post" action={`${HOME}/review`} data-nosavebar><input type="hidden" name="url" value={url} /><button class="btn btn-primary" type="submit" aria-label={`See what ${app.name} asks for`}>See what it asks for</button></form>}
          </div>
        );
      }) : <div class="card empty"><b>No apps yet</b><span>Got one from a developer? Add it with its address.</span></div>}
      {got.ok && got.dir.newer ? <p class="hint">{got.dir.newer === 1 ? '1 more app needs' : `${got.dir.newer} more apps need`} a newer Bitpify.</p> : null}
      {got.ok ? <p class="hint mt-16">From {got.dir.site ? <a href={got.dir.site} target="_blank" rel="noopener">{got.dir.name}</a> : got.dir.name}. Your shop asks for the list when you open this page. Its keeper can see your shop’s domain, and nothing else about it.</p> : null}
    </div>
  ));
});

// ── Before it is let in ─────────────────────────────────────────────────
type Got = { app: AppManifest; hash: string };
async function review(c: Context<AppEnv>, url: string, got: Got, error?: string) {
  const { app } = got, listed = directoryUrl(c.env) ? await loadDirectory(c.env, { local: local(c) }) : null, stand: Standing = listed?.ok ? standingOf(listed.dir, url, app) : { is: listed ? 'unknown' : 'unlisted' };
  return render(c, `Add ${app.name}`, 'settings', (
    <form class="page-narrow" method="post" action={`${HOME}/add`} data-nosavebar autocomplete="off">
      <PageHeader title={`Let ${app.name} into your shop?`} back={HOME} sub={app.about} />
      {error ? <Banner tone="err">{error}</Banner> : null}
      <input type="hidden" name="url" value={url} /><input type="hidden" name="hash" value={got.hash} />
      <div class="card"><About app={app} url={url} /></div>
      <div class="card stack"><h2>What it gets</h2><Rights app={app} /></div>
      <div class="card stack">
        <h2>Is this the developer you trust?</h2>
        {stand.is === 'reviewed' ? <Banner tone="ok" title={`Reviewed ${fmtDate(Date.parse(stand.at), false)}.`}>It is in the {listed!.ok ? listed!.dir.name : ''} directory, and asks for nothing else than it did then.</Banner>
          : stand.is === 'changed' ? <Banner tone="warn" title="It asks for something else than when it was reviewed.">{stand.changes.join('. ')}. Ask its developer why, or wait until the directory has the new version.</Banner>
          : stand.is === 'withdrawn' ? <Banner tone="err" title="This app was taken out of the directory.">{stand.reason}</Banner>
          : stand.is === 'other' ? <Banner tone="err" title="This is not the app of that name in the directory.">The one called {stand.name} runs on {stand.host}.</Banner>
          : stand.is === 'unknown' ? <Banner tone="warn" title="The directory can’t be reached.">So this page can’t say whether the app was reviewed, or taken out. If you are not in a hurry, come back in a few minutes.</Banner> : null}
        <p class="muted m-0">{stand.is === 'reviewed' ? 'Its developer can change what the app does at any time. ' : stand.is === 'unlisted' ? 'Nobody at Bitpify has checked this app. ' : ''}Whatever it reads leaves your shop for {hostOf(url)}. Removing it ends its access, not what it has read by then.{app.scopes.includes('buyers:read') ? ' For your buyers’ details, name the developer in your privacy policy.' : ''}</p>
        <Password c={c} />
        <div class="hstack"><button class="btn btn-primary" type="submit">Let it in</button><a class="btn" href={HOME}>Cancel</a></div>
      </div>
      <Style />
    </form>
  ));
}

const refuse = (c: Context<AppEnv>, msg: string, to = HOME) => { flash(c, 'err', msg); return c.redirect(to, 303); };
r.post('/review', async (c) => {
  const url = str((await c.req.parseBody()).url, APP_LIMITS.url), got = await fetchManifest(url, { local: local(c) });
  return got.ok ? review(c, url, got) : refuse(c, got.error, `${HOME}?url=${encodeURIComponent(url)}`);
});

r.post('/add', async (c) => {
  const f = await c.req.parseBody(), url = str(f.url, APP_LIMITS.url), got = await fetchManifest(url, { local: local(c) });
  if (!got.ok) return refuse(c, got.error);
  // What the owner read is what is approved: a manifest that changed in between is shown again.
  if (got.hash !== str(f.hash, 64)) return review(c, url, got, 'The app changed what it asks for in the meantime. Read it again.');
  const bad = await confirm(c, f);
  if (bad) return review(c, url, got, bad);
  const made = await addApp(c.env, { url, app: got.app, by: c.var.admin!.id });
  if ('refused' in made) return refuse(c, made.refused);
  await logActivity(c, `App added: ${got.app.name} (${hostOf(url)}), ${got.app.scopes.join(', ')}`);
  await announce(c, 'App added', `The app “${got.app.name}” (${hostOf(url)}) was let into your shop${got.app.scopes.includes('buyers:read') ? ' and can read the names and addresses of your buyers,' : ''}`);
  if (made.error) flash(c, 'err', `${got.app.name} is added, but not connected. ${made.error} Try again below, or ask its developer.`);
  else flash(c, 'ok', `${got.app.name} is connected.`);
  return c.redirect(`${HOME}/${made.id}`, 303);
});

// ── One app ─────────────────────────────────────────────────────────────
const load = (c: Context<AppEnv>) => getApp(c.env.DB, c.req.param('id') ?? '');

r.get('/:id', async (c) => {
  const a = await load(c);
  if (!a) return c.notFound();
  const app = a.manifest, url = `${HOME}/${a.id}`, [label, cls] = STATE[a.status];
  const parts = await programParts(c.env.DB, a.id), waits = parts.filter((p) => p.pending).length;
  const [log, sent] = await Promise.all([
    recentLog(c.env.DB, { app: a.id, limit: 50 }),
    c.env.DB.prepare('SELECT event, status, last_code, last_error, created_at FROM webhook_deliveries WHERE endpoint_id = ?1 ORDER BY created_at DESC LIMIT 20').bind(a.id).all<{ event: string; status: string; last_code: number | null; last_error: string; created_at: number }>(),
  ]);
  return render(c, app.name, 'settings', (
    <div class="page-narrow">
      <PageHeader title={<>{app.name} <span class={`badge ${cls}`}>{label}</span></>} back={HOME} sub={app.about}>
        {a.status === 'on' && app.openUrl ? <a class="btn btn-primary" href={`/admin/apps/${a.id}/open`} target="_blank" rel="noopener">Open</a> : null}
      </PageHeader>
      {a.withdrawn ? <Banner tone="err" title="This app was taken out of the directory.">{a.withdrawn} It still works here until you pause or remove it.</Banner> : null}
      {!a.ownerThere ? <Banner tone="err" title="It has stopped.">{OWNER_GONE}</Banner> : a.lastError ? <Banner tone={a.status === 'failed' ? 'err' : 'warn'} title={a.status === 'failed' ? 'Not connected.' : 'Its access could not be renewed.'}>{a.lastError}{a.status !== 'failed' && a.tokenEnds ? ` It goes on until ${fmtDate(a.tokenEnds, false)}, and the shop tries again every day.` : ''}</Banner> : null}
      <div class="card"><About app={app} url={a.manifestUrl} />
        <p class="hint mb-0">Let in {fmtDate(a.createdAt, false)}. {a.lastUsedAt ? `Last used ${relTime(a.lastUsedAt)}.` : 'Not used yet.'}</p></div>
      {parts.length ? <div class="card spread"><span>{parts.length === 1 ? 'It has 1 addition' : `It has ${parts.length} additions`} to your checkout.{waits ? <b> {waits === parts.length ? (waits === 1 ? 'It waits' : 'They wait') : `${waits} of them ${waits === 1 ? 'waits' : 'wait'}`} for your yes.</b> : null}</span><a class="btn" href="/admin/settings/checkout-blocks">{waits ? 'Read and decide' : 'See them'}</a></div> : null}
      <div class="card stack"><h2>What it gets</h2><Rights app={app} /></div>
      <div class="card">
        <h2 class="mb-8">Manage</h2>
        <div class="hstack" style="flex-wrap:wrap">
          {a.status === 'failed' || a.status === 'connecting' || a.lastError || !a.ownerThere ? <form method="post" action={`${url}/connect`} data-nosavebar><button class="btn btn-primary" type="submit">Connect again</button></form> : null}
          {a.status === 'on' ? <form method="post" action={`${url}/pause`} data-nosavebar><button class="btn" type="submit">Pause</button></form> : null}
          {a.status === 'paused' ? <form method="post" action={`${url}/resume`} data-nosavebar><button class="btn btn-primary" type="submit">Let it go on</button></form> : null}
          <form method="post" action={`${url}/check`} data-nosavebar><button class="btn" type="submit">Look for a new version</button></form>
          <form method="post" action={`${url}/remove`} data-nosavebar data-confirm={`Remove “${app.name}”? Its access ends at once. What it has read already stays with its developer.`}><button class="btn btn-danger" type="submit">Remove</button></form>
        </div>
        <p class="hint mb-0">Paused, it can read and change nothing and is told nothing, until you let it go on.</p>
      </div>
      <div class="card card-flush">
        <div class="card-h" style="padding:16px 16px 0"><h2>What it did</h2><span class="muted">the last 50 requests</span></div>
        {log.length ? <table class="tbl"><thead><tr><th>When</th><th>Request</th><th class="num">Answer</th></tr></thead><tbody>{log.map((l) => <tr><td class="nowrap">{fmtDate(l.at)}</td><td><span class="mono fs-12">{l.method} {l.path.slice(API_BASE.length) || '/'}</span>{l.change ? <div class="fs-12">{l.change}</div> : null}</td><td class="num">{l.status || 'Not finished'}</td></tr>)}</tbody></table> : <p class="muted" style="padding:0 16px 16px">Nothing yet.</p>}
      </div>
      {sent.results.length ? (
        <div class="card card-flush">
          <div class="card-h" style="padding:16px 16px 0"><h2>What it was told</h2><span class="muted">the last 20 events</span></div>
          <table class="tbl"><thead><tr><th>When</th><th>Event</th><th>Result</th></tr></thead><tbody>{sent.results.map((d) => <tr><td class="nowrap">{fmtDate(d.created_at)}</td><td class="mono fs-12">{d.event}</td><td>{d.status === 'ok' ? 'Received' : d.status === 'pending' ? `Waiting · ${d.last_error || 'queued'}` : `Failed · ${d.last_error}`}</td></tr>)}</tbody></table>
        </div>
      ) : null}
      <Style />
    </div>
  ));
});

r.post('/:id/connect', async (c) => {
  const a = await load(c);
  if (!a) return c.notFound();
  const error = await connectApp(c.env, a.id, c.var.admin!.id);
  await logActivity(c, `App ${error ? 'could not be connected' : 'connected'}: ${a.manifest.name}`);
  flash(c, error ? 'err' : 'ok', error ?? `${a.manifest.name} is connected.`);
  return c.redirect(`${HOME}/${a.id}`, 303);
});

for (const [path, pause] of [['pause', true], ['resume', false]] as const) r.post(`/:id/${path}`, async (c) => {
  const a = await load(c);
  if (!a) return c.notFound();
  if (await pauseApp(c.env.DB, a.id, pause)) { await logActivity(c, `App ${pause ? 'paused' : 'on again'}: ${a.manifest.name}`); flash(c, 'ok', pause ? `${a.manifest.name} is paused.` : `${a.manifest.name} goes on.`); }
  return c.redirect(`${HOME}/${a.id}`, 303);
});

r.post('/:id/remove', async (c) => {
  const a = await load(c);
  if (!a) return c.notFound();
  await removeApp(c.env, a, later(c));
  await logActivity(c, `App removed: ${a.manifest.name} (${hostOf(a.manifestUrl)})`);
  flash(c, 'ok', `${a.manifest.name} is removed. It can’t reach your shop any more.`);
  return c.redirect(HOME, 303);
});

/** A new version: what it asks for on top is shown, and needs the same yes as at the start. */
async function changed(c: Context<AppEnv>, a: AppRow, got: Got, error?: string) {
  const list = manifestChanges(a.manifest, got.app);
  return render(c, `New version of ${a.manifest.name}`, 'settings', (
    <form class="page-narrow" method="post" action={`${HOME}/${a.id}/update`} data-nosavebar autocomplete="off">
      <PageHeader title={`A new version of ${a.manifest.name}`} back={`${HOME}/${a.id}`} sub="The version you approved goes on until you say yes to this one." />
      {error ? <Banner tone="err">{error}</Banner> : null}
      <input type="hidden" name="hash" value={got.hash} />
      <div class="card stack"><h2>What changes</h2><ul class="app-list">{list.map((x) => <li>{x}</li>)}</ul></div>
      <div class="card stack"><h2>What it gets in all</h2><Rights app={got.app} /></div>
      <div class="card stack"><Password c={c} /><div class="hstack"><button class="btn btn-primary" type="submit">Approve</button><a class="btn" href={`${HOME}/${a.id}`}>Not now</a></div></div>
      <Style />
    </form>
  ));
}
const next = async (c: Context<AppEnv>, a: AppRow) => {
  const got = await fetchManifest(a.manifestUrl, { local: local(c) });
  return got.ok && got.app.handle !== a.manifest.handle ? { ok: false as const, error: 'That address answers with another app now. Remove this one, and add the other if you want it.' } : got;
};
r.post('/:id/check', async (c) => {
  const a = await load(c);
  if (!a) return c.notFound();
  const got = await next(c, a);
  if (!got.ok) return refuse(c, got.error, `${HOME}/${a.id}`);
  if (manifestChanges(a.manifest, got.app).length) return changed(c, a, got);
  flash(c, 'ok', 'You have the newest version.');
  return c.redirect(`${HOME}/${a.id}`, 303);
});
r.post('/:id/update', async (c) => {
  const a = await load(c);
  if (!a) return c.notFound();
  const f = await c.req.parseBody(), got = await next(c, a);
  if (!got.ok) return refuse(c, got.error, `${HOME}/${a.id}`);
  if (got.hash !== str(f.hash, 64)) return changed(c, a, got, 'The app changed again in the meantime. Read it again.');
  const bad = await confirm(c, f);
  if (bad) return changed(c, a, got, bad);
  const error = await connectApp(c.env, a.id, c.var.admin!.id, got.app);
  if (error) return refuse(c, `${error} The version you had goes on.`, `${HOME}/${a.id}`);
  await logActivity(c, `App updated: ${got.app.name}, ${got.app.scopes.join(', ')}`);
  await announce(c, 'App updated', `The app “${got.app.name}” (${hostOf(a.manifestUrl)}) was given new access`);
  flash(c, 'ok', `${got.app.name} is up to date.`);
  return c.redirect(`${HOME}/${a.id}`, 303);
});

export default r;

// ── To the app ──────────────────────────────────────────────────────────
/** /admin/apps/<id>/open, and its links on an order or a product. The address is signed here, so it is never in a page. */
export const appOpen = new Hono<AppEnv>();
const go = async (c: Context<AppEnv>, a: AppRow | null, url: string | undefined, place: '' | AppPlace, ref: string) => {
  const to = a?.status === 'on' && url ? await openLink(c.env, a, url, place, ref) : null;
  if (!to) return c.notFound();
  c.header('referrer-policy', 'no-referrer');
  return c.redirect(to, 303);
};
appOpen.get('/:id/open', async (c) => {
  if (c.var.admin?.role !== 'owner') return c.text('Forbidden', 403);
  const a = await getApp(c.env.DB, c.req.param('id'));
  return go(c, a, a?.manifest.openUrl, '', '');
});
appOpen.get('/:id/:place{order|product}/:n{[0-9]}/:ref', async (c) => {
  const { id, n, ref } = c.req.param(), place = c.req.param('place') as AppPlace, a = await getApp(c.env.DB, id), l = a?.manifest.links[Number(n)];
  const known = place === 'order' ? isOrderId(ref) && !!(await c.env.DB.prepare('SELECT 1 FROM orders WHERE id = ?1').bind(ref).first()) : !!(await getProduct(c.env.DB, ref));
  return known && l?.place === place ? go(c, a, l.url, place, ref) : c.notFound();
});

/** The links of apps on an order or a product page. */
export const AppLinks = async ({ c, place, id }: { c: Context<AppEnv>; place: AppPlace; id: string }) => {
  const links = await appLinks(c.env.DB, place);
  return links.length ? <div class="card"><h2 class="mb-8">Apps</h2><div class="stack" style="gap:8px">{links.map((l) => <a class="btn" href={`/admin/apps/${l.app}/${place}/${l.index}/${id}`} target="_blank" rel="noopener">{l.label} <span class="muted">{l.name}</span></a>)}</div></div> : null;
};
