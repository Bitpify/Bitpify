// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import checkoutPartsAdmin from './checkoutParts';
import rulesAdmin from './rules';
import { rememberShopAddress } from '../../lib/setupAfterDeploy';
import { Hono } from 'hono';
import subscriptionsAdmin from './subscriptions';
import type { Context } from 'hono';
import type { AppEnv, Customer, OrderView } from '../../types';
import { accessConfigured, accessEmail, hasAccess } from '../../lib/access';
import { allowed, can } from '../../lib/permissions';
import { takeAdmin2fa } from '../../core/oneTimeToken';
import { searchStore } from '../../core/search';
import { invoiceTotal, ORDER_SELECT } from '../../lib/orders';
import { eidx, openCustomer, openOrders } from '../../lib/pii';
import { loadProducts, readAllStock, seedCatalog } from '../../lib/site';
import {
  browserLabel, clearFailures, secure, clearPending2fa, endSession, flash, getPending2fa, consumeToken, issueToken, loadAdmin, peekToken, recordFailure, requireAdmin,
  setPending2fa, startSession, tooManyAttempts,
} from '../../lib/auth';
import { authenticationOptions, countPasskeys, verifyPasskey } from '../../lib/passkeys';
import { hasTotp, recoveryLeft, useRecoveryCode, verifyTotpLogin } from '../../lib/totp';
import { raw } from 'hono/html';
import { DUMMY_HASH, hashPassword, needsRehash, newId, timingSafeEqual, verifyPassword } from '../../lib/crypto';
import { isLocalDev } from '../../lib/devmode';
import { claimEnabled, TWO_STEP_NOTICE, twoStepRequired, verifyClaimToken } from '../../lib/managed';
import { isEmail, money, now, publicUrl, SHOP_TZ, str } from '../../lib/util';
import { Amount, amountText, AuthLayout, Banner, Flash, Icon, PageHeader, ProductBadge } from '../../views/ui';
import { getBtcRate, setDisplayRate } from '../../lib/btcRate';
import { bumpHtmlCache } from '../../core/htmlCacheVersion';
import type { Child } from 'hono/jsx';
import { BREACHED_MESSAGE, passwordBreached } from '../../lib/pwned';
import { listCompanies } from '../../lib/companies';
import { mailConfigured, resetEmail, securityNoticeEmail, sendMail } from '../../lib/mail';
import { pendingSetupCards } from '../../lib/setupCards';
import { SetupCards } from '../../views/setupCards';
import { saveSettings } from '../../lib/settings';
import { btcpayReady } from '../../lib/autoInvoice';
import { getCookie, setCookie } from 'hono/cookie';
import { randomToken, sha256Hex } from '../../lib/crypto';
import { like, logActivity, logAccess, OrderTable, render } from './common';
import { analyticsReport, RANGES, type RangeId } from '../../lib/analytics';
import orders from './orders';
import checkoutsAdmin from './checkouts';
import deliveries from './deliveries';
import reviewsAdmin from './reviews';
import issuesAdmin, { countOpenIssues } from './issues';
import stock from './stock';
import purchases from './purchases';
import transfers from './transfers';
import products from './products';
import productAddons from './productAddons';
import theme from './theme';
import themeLibrary from './themeLibrary';
import collections from './collections';
import discounts from './discounts';
import catalogs from './catalogs';
import { inOrderMarket } from '../../lib/markets';
import { asStaffFor } from '../../lib/catalogs';
import companies from './companies';
import priceRules from './priceRules';
import giftCards from './giftCards';
import shipping from './shipping';
import marketsAdmin from './markets';
import carriersAdmin from './carriers';
import carrierListAdmin from './carrierList';
import labelsAdmin from './labels';
import taxes from './taxes';
import locations from './locations';
import analytics from './analytics';
import reportBuilderAdmin from './reportBuilder';
import reportsAdmin from './reports';
import orderTools from './orderTools';
import exchangesAdmin from './exchanges';
import orderChangeAdmin from './orderChange';
import balanceAdmin from './balance';
import termsAdmin from './terms';
import contentTypesAdmin from './contentTypes';
import { blogAdmin, contentApi, pagesAdmin, policiesAdmin } from './content';
import { bulkTranslateRoutes, translateRoutes } from './translations';
import customers from './customers';
import redirects from './redirects';
import shopImport from './import';
import webhooks from './webhooks';
import newsletter from './newsletter';
import settings from './settings';
import customFields from './customFields';
import apiTokens from './apiTokens';
import apps, { appOpen } from './apps';
import pos, { posSettings } from './pos';

const admin = new Hono<AppEnv>();

// Cloudflare Access in front of everything. When CF_ACCESS_* are set, no valid Access JWT → 403, even for login.
// Fails closed: every admin request must carry a Cloudflare Access JWT that
// this Worker verifies itself. Without CF_ACCESS_* the admin is locked, so a
// route or Access-app mistake at the edge can't expose it. The check is
// skipped only for local dev (DEV=1 and this request's host is localhost).
// Managed hosting, where merchants have no Cloudflare account, opts out on purpose
// with ADMIN_WITHOUT_ACCESS=1: the Bitpify sign-in (password, passkey or
// authenticator, in-app recovery) is then the only gate. Access, if configured, still wins.
// PUBLIC_URL cannot open that exception, and a public host never skips it.
admin.use('*', async (c, next) => {
  if (!isLocalDev(c.env, c.req.url, c.req.header('host'))) {
    if (accessConfigured(c.env)) {
      if (!(await hasAccess(c.req.raw, c.env))) return c.text('Forbidden', 403);
    } else if (c.env.ADMIN_WITHOUT_ACCESS !== '1') {
      return c.text('Admin is locked: configure Cloudflare Access, or set ADMIN_WITHOUT_ACCESS=1 to use only the Bitpify sign-in.', 403);
    }
  }
  await next();
});
// Hono routes on the decoded path (c.req.path). Every check below reads that same path, and anything still escaped
// after decoding (%2F, %25…) is refused, so an escaped URL can never be checked as one path and run as another.
admin.use('*', async (c, next) => {
  if (c.req.path.includes('%')) return c.text('Bad request', 400);
  await next();
});
admin.use('*', loadAdmin);
// Any change a signed-in staff member makes (products, collections, pages, posts, theme, settings, stock, reviews…)
// gets a new storefront cache version, so cached pages show it at once (core/htmlCacheVersion.ts). Every POST counts,
// not a list of routes, so a new admin route cannot forget it. The theme editor's preview frame and its draft autosave
// change nothing public (publishing does), so they keep the cache. So does a counter sale's quote, which only reads.
admin.use('*', async (c, next) => {
  await next();
  // A request refused by the permission check (401, 403) ran nothing, so it keeps the cache. Any other status still
  // bumps: a handler that failed part-way may have written something.
  if (c.req.method === 'GET' || c.req.method === 'HEAD' || !c.var.admin || c.res.status === 401 || c.res.status === 403 || c.req.path.startsWith('/admin/theme/frame') || c.req.path === '/admin/theme/draft' || c.req.path === '/admin/setup-cards/hide' || c.req.path === '/admin/pos/quote') return;
  await bumpHtmlCache(c.env.DB).catch(() => console.error('storefront cache version not bumped'));
});
// Admin amounts show in BTC at the shop's current rate (views/ui.tsx <Amount>).
admin.use('*', async (c, next) => {
  if (c.req.method === 'GET') setDisplayRate(await getBtcRate((p) => { try { c.executionCtx.waitUntil(p); } catch { /* no ctx in tests */ } }).catch(() => null));
  await next();
});

// Admin pages never get cached or framed. The one exception is the theme
// editor's storefront preview, framed by the editor itself (theme/preview.ts).
admin.use('*', async (c, next) => {
  await next();
  c.header('cache-control', 'no-store');
  if (c.res.headers.get('x-frame-options') !== 'SAMEORIGIN' || !c.req.path.startsWith('/admin/theme/frame')) c.header('x-frame-options', 'DENY');
  c.header('referrer-policy', 'same-origin');
});

// Pages a signed-out visitor may open: sign-in, the first-owner setup and the owner claim link.
const signedOutPath = (p: string) => p === '/admin/login' || p.startsWith('/admin/login/') || p === '/admin/setup' || p === '/admin/claim';

// ── First-run setup ───────────────────────────────────────────────────────
// Everything under /admin already passed Cloudflare Access, which verified an
// email. That email becomes the owner (fixed, not typed), so there is no token
// to copy. A request without an Access email (local dev, a service token) falls
// back to ADMIN_SETUP_TOKEN. Setup works only while no admin exists.
admin.get('/setup', async (c) => {
  const any = await c.env.DB.prepare('SELECT 1 FROM cms_admins LIMIT 1').first();
  if (any) return c.redirect('/admin/login');
  const via = await accessEmail(c.req.raw, c.env);
  return c.html(
    <AuthLayout title="Set up admin" settings={c.var.settings}>
      <form method="post" action="/admin/setup" class="card">
        <h1 class="mb-4">Create the owner account</h1>
        <p class="muted">{via ? 'Only possible once. You are signed in through Cloudflare Access, so this email becomes the owner.' : 'Only possible once, with the ADMIN_SETUP_TOKEN secret.'}</p>
        <Flash f={c.var.flash} />
        {via ? null : <div class="field"><label for="setup-token">Setup token</label><input id="setup-token" type="password" name="token" required /></div>}
        <div class="field"><label for="name">Name</label><input id="name" type="text" name="name" /></div>
        <div class="field"><label for="email">Email</label>{via
          ? <input id="email" type="email" value={via} readonly aria-describedby="email-hint" />
          : <input id="email" type="email" name="email" required />}
          {via ? <span class="hint" id="email-hint">Verified by Cloudflare Access.</span> : null}</div>
        <div class="field"><label for="password">Password</label><input id="password" type="password" name="password" required minlength={12} autocomplete="new-password" /><span class="hint">12+ characters.</span></div>
        <button class="btn btn-primary btn-block" type="submit">Create owner</button>
      </form>
    </AuthLayout>,
  );
});

admin.post('/setup', async (c) => {
  const any = await c.env.DB.prepare('SELECT 1 FROM cms_admins LIMIT 1').first();
  if (any) return c.redirect('/admin/login', 303);
  const f = await c.req.parseBody();
  const via = await accessEmail(c.req.raw, c.env);
  if (!via) {
    const token = String(f.token || '');
    if (!c.env.ADMIN_SETUP_TOKEN || c.env.ADMIN_SETUP_TOKEN.length < 16 || !timingSafeEqual(token, c.env.ADMIN_SETUP_TOKEN)) {
      flash(c, 'err', 'Invalid setup token (it must be set as a secret, 16+ chars).');
      return c.redirect('/admin/setup', 303);
    }
  }
  // With Access the email comes from the verified JWT, never from the form.
  return createOwner(c, via ?? str(f.email, 254).toLowerCase(), str(f.name, 80), String(f.password || ''), '/admin/setup');
});

/** Creates the first owner and signs them in. Works only while no admin exists. `back` is where a refused form goes. */
async function createOwner(c: Context<AppEnv>, email: string, name: string, pw: string, back: string): Promise<Response> {
  if (!isEmail(email) || pw.length < 12) { flash(c, 'err', 'Valid email and a 12+ character password required.'); return c.redirect(back, 303); }
  if (await passwordBreached(c, pw)) { flash(c, 'err', BREACHED_MESSAGE); return c.redirect(back, 303); }
  await rememberShopAddress(c.env, c.req.url);
  const id = newId();
  // INSERT … WHERE NOT EXISTS keeps this race-free.
  const r = await c.env.DB.prepare(
    "INSERT INTO cms_admins(id, email, name, password_hash, role, created_at) SELECT ?, ?, ?, ?, 'owner', ? WHERE NOT EXISTS (SELECT 1 FROM cms_admins)",
  ).bind(id, email, name, await hashPassword(pw, c.env.PASSWORD_PEPPER), now()).run();
  if (!r.meta.changes) return c.redirect('/admin/login', 303);
  await startSession(c, 'admin', id);
  return c.redirect('/admin', 303);
}

// ── Owner claim link (managed hosting) ────────────────────────────────────
// The host that runs this store mints a signed, expiring link bound to the buyer's
// email (lib/managed.ts, docs/managed-hosting.md). The email comes from the link,
// never from the form. Like /admin/setup it works only while no admin exists, so
// the link is dead the moment the owner exists. Off unless ADMIN_CLAIM_SECRET is set.
const CLAIM_BAD = 'This link is not valid, has expired, or the store already has an owner. Ask your host for a new one.';

admin.get('/claim', async (c) => {
  const any = await c.env.DB.prepare('SELECT 1 FROM cms_admins LIMIT 1').first();
  if (any) return c.redirect('/admin/login');
  const token = c.req.query('token') || '';
  const email = claimEnabled(c.env.ADMIN_CLAIM_SECRET) ? await verifyClaimToken(c.env.ADMIN_CLAIM_SECRET, token, Date.now()) : null;
  c.status(email ? 200 : 400);
  return c.html(
    <AuthLayout title="Claim your store" settings={c.var.settings}>
      {email ? (
        <form method="post" action="/admin/claim" class="card">
          <h1 class="mb-4">Claim your store</h1>
          <p class="muted">Choose your name and password. You will add a passkey or an authenticator app next.</p>
          <Flash f={c.var.flash} />
          <input type="hidden" name="token" value={token} />
          <div class="field"><label for="name">Name</label><input id="name" type="text" name="name" /></div>
          <div class="field"><label for="email">Email</label><input id="email" type="email" value={email} readonly /></div>
          <div class="field"><label for="password">Password</label><input id="password" type="password" name="password" required minlength={12} autocomplete="new-password" /><span class="hint">12+ characters.</span></div>
          <button class="btn btn-primary btn-block" type="submit">Create owner</button>
        </form>
      ) : (
        <div class="card"><h1 class="mb-4">Link not valid</h1><p class="muted">{CLAIM_BAD}</p></div>
      )}
    </AuthLayout>,
  );
});

admin.post('/claim', async (c) => {
  const any = await c.env.DB.prepare('SELECT 1 FROM cms_admins LIMIT 1').first();
  if (any) return c.redirect('/admin/login', 303);
  const f = await c.req.parseBody();
  const token = String(f.token || '');
  const email = claimEnabled(c.env.ADMIN_CLAIM_SECRET) ? await verifyClaimToken(c.env.ADMIN_CLAIM_SECRET, token, Date.now()) : null;
  if (!email) { flash(c, 'err', CLAIM_BAD); return c.redirect('/admin/claim', 303); }
  return createOwner(c, email, str(f.name, 80), String(f.password || ''), `/admin/claim?token=${encodeURIComponent(token)}`);
});

// ── Login ────────────────────────────────────────────────────────────────
admin.get('/login', async (c) => {
  if (c.var.admin) return c.redirect('/admin');
  const any = await c.env.DB.prepare('SELECT 1 FROM cms_admins LIMIT 1').first();
  if (!any) return c.redirect('/admin/setup');
  return c.html(
    <AuthLayout title="Log in" settings={c.var.settings}>
      <form method="post" action="/admin/login" class="card">
        <h1 style="margin-bottom:14px">Log in to admin</h1>
        <Flash f={c.var.flash} />
        <div class="field"><label for="email-2">Email</label><input id="email-2" type="email" name="email" required autocomplete="username" /></div>
        <div class="field"><label for="password-2">Password</label><input id="password-2" type="password" name="password" required autocomplete="current-password" /></div>
        <button class="btn btn-primary btn-block btn-lg" type="submit">Log in</button>
        <p class="hint mt-12"><a href="/admin/login/forgot">Forgot your password?</a></p>
      </form>
    </AuthLayout>,
  );
});

/** Writes a sign-in event to the data access log (the person is not in c.var.admin yet). */
async function logSignIn(c: Context<AppEnv>, a: { id: string; email: string }, action: string) {
  try {
    await c.env.DB.prepare('INSERT INTO cms_pii_access(at, admin_id, admin, action, subject) VALUES (?, ?, ?, ?, ?)')
      .bind(Date.now(), a.id, a.email, action, '').run();
  } catch { /* the log never blocks sign-in */ }
}

/**
 * Opens the session, logs it, and tells the person by email when it is a browser we have not seen
 * for them (a long-lived cookie holds a random id; only its hash is stored). Their first ever sign-in is not announced.
 */
async function finishSignIn(c: Context<AppEnv>, id: string) {
  const a = await c.env.DB.prepare('SELECT id, email, name FROM cms_admins WHERE id = ?').bind(id).first<{ id: string; email: string; name: string }>();
  await startSession(c, 'admin', id);
  if (!a) return;
  await logSignIn(c, a, 'Signed in');
  const secureCookie = secure(c);
  const name = secureCookie ? '__Secure-bp_device' : 'bp_device';
  let dev = getCookie(c, name) ?? '';
  if (!/^[A-Za-z0-9_-]{20,80}$/.test(dev)) dev = randomToken(24);
  const hash = await sha256Hex(`${id}:${dev}`);
  setCookie(c, name, dev, { path: '/admin', httpOnly: true, secure: secureCookie, sameSite: 'Strict', maxAge: 400 * 86400 });
  const known = await c.env.DB.prepare('SELECT 1 FROM cms_admin_devices WHERE admin_id = ? AND device_hash = ?').bind(id, hash).first();
  if (known) return;
  const others = (await c.env.DB.prepare('SELECT COUNT(*) n FROM cms_admin_devices WHERE admin_id = ?').bind(id).first<{ n: number }>())?.n ?? 0;
  await c.env.DB.prepare('INSERT OR IGNORE INTO cms_admin_devices(admin_id, device_hash, first_seen) VALUES (?,?,?)').bind(id, hash, now()).run();
  if (!others) return;
  const where = [browserLabel(c.req.header('user-agent')), c.req.header('cf-ipcountry')].filter(Boolean).join(', ');
  const send = sendMail(c.env, { to: a.email, ...securityNoticeEmail(c.var.settings, `Someone signed in to the admin of your account from a new browser: ${where}. If that was you, nothing more to do.`) }).catch(() => undefined);
  try { c.executionCtx.waitUntil(send); } catch { await send; }
}

admin.post('/login', async (c) => {
  const f = await c.req.parseBody();
  const email = str(f.email, 254).toLowerCase();
  if (await tooManyAttempts(c, 'admin', email)) { flash(c, 'err', 'Too many attempts — wait 15 minutes.'); return c.redirect('/admin/login', 303); }
  const a = await c.env.DB.prepare('SELECT * FROM cms_admins WHERE email = ?').bind(email).first<any>();
  const ok = await verifyPassword(String(f.password || '').slice(0, 200), a?.password_hash ?? DUMMY_HASH, c.env.PASSWORD_PEPPER);
  if (!a || !ok) {
    await recordFailure(c, 'admin', email);
    if (a) await logSignIn(c, a, 'Failed sign-in (wrong password)');
    flash(c, 'err', 'Wrong email or password.');
    return c.redirect('/admin/login', 303);
  }
  await clearFailures(c, 'admin', email);
  if (needsRehash(a.password_hash, c.env.PASSWORD_PEPPER)) {
    await c.env.DB.prepare('UPDATE cms_admins SET password_hash = ? WHERE id = ?')
      .bind(await hashPassword(String(f.password || '').slice(0, 200), c.env.PASSWORD_PEPPER), a.id).run();
  }
  const passkeys = await countPasskeys(c.env.DB, a.id);
  if (passkeys || (await hasTotp(c.env.DB, a.id))) {
    // Password was right; a second factor is still required.
    setPending2fa(c, await issueToken(c.env.DB, 'admin_2fa', a.id, 5 * 60_000));
    return c.redirect(passkeys ? '/admin/login/passkey' : '/admin/login/code', 303);
  }
  await finishSignIn(c, a.id);
  return c.redirect('/admin', 303);
});

// ── Forgot password ──────────────────────────────────────────────────────
// Works without Cloudflare or any file access, so a merchant on managed hosting can recover alone.
// The reply never says whether the address is a staff account. A reset sets the password, signs the
// account out everywhere and removes its passkeys, but keeps the authenticator app and recovery
// codes: reaching an inbox is not a second factor (same rule as Shopify).
admin.get('/login/forgot', async (c) => {
  if (c.var.admin) return c.redirect('/admin');
  return c.html(
    <AuthLayout title="Reset your password" settings={c.var.settings}>
      <form method="post" action="/admin/login/forgot" class="card">
        <h1 class="mb-8">Reset your password</h1>
        <p class="muted mt-0">Enter your staff email. If it has an account, we send a link that is valid for 1 hour.</p>
        <Flash f={c.var.flash} />
        <div class="field"><label for="email-f">Email</label><input id="email-f" type="email" name="email" required autocomplete="username" /></div>
        <button class="btn btn-primary btn-block btn-lg" type="submit">Send reset link</button>
        <p class="hint mt-12"><a href="/admin/login">Back to log in</a></p>
      </form>
    </AuthLayout>,
  );
});

admin.post('/login/forgot', async (c) => {
  const email = str((await c.req.parseBody()).email, 254).toLowerCase();
  if (isEmail(email) && !(await tooManyAttempts(c, 'adminreset', email))) {
    await recordFailure(c, 'adminreset', email); // counts towards the throttle: 6 links per 15 minutes per address
    const a = await c.env.DB.prepare('SELECT id, email FROM cms_admins WHERE email = ?').bind(email).first<{ id: string; email: string }>();
    // Same work either way: a row is written for unknown addresses too (a kind nothing accepts); the mail goes out after the reply.
    const token = await issueToken(c.env.DB, a ? 'admin_reset' : 'admin_reset_noop', a?.id ?? 'none', 3600_000);
    if (a) {
      const send = sendMail(c.env, { to: a.email, ...resetEmail(c.var.settings, publicUrl(c, `/admin/login/reset/${token}`)) }).catch(() => undefined);
      try { c.executionCtx.waitUntil(send); } catch { await send; }
    }
  }
  flash(c, 'ok', 'If that email belongs to staff, a reset link is on its way.');
  return c.redirect('/admin/login', 303);
});

admin.get('/login/reset/:token', async (c) => {
  const token = c.req.param('token');
  if (!(await peekToken(c.env.DB, 'admin_reset', token))) {
    flash(c, 'err', 'That reset link is invalid or expired. Ask for a new one.');
    return c.redirect('/admin/login/forgot', 303);
  }
  return c.html(
    <AuthLayout title="Choose a new password" settings={c.var.settings}>
      <form method="post" action={`/admin/login/reset/${token}`} class="card">
        <h1 class="mb-8">Choose a new password</h1>
        <Flash f={c.var.flash} />
        <div class="field"><label for="pw-r">New password</label><input id="pw-r" type="password" name="password" required minlength={12} autocomplete="new-password" /><span class="hint">12+ characters.</span></div>
        <button class="btn btn-primary btn-block btn-lg" type="submit">Save password</button>
        <p class="hint mt-12">You will be signed out everywhere and your passkeys are removed. Your authenticator app and recovery codes stay, so you still sign in with a code.</p>
      </form>
    </AuthLayout>,
  );
});

admin.post('/login/reset/:token', async (c) => {
  const token = c.req.param('token');
  const pw = String((await c.req.parseBody()).password || '');
  if (pw.length < 12 || pw.length > 200) { flash(c, 'err', 'Use 12+ characters.'); return c.redirect(`/admin/login/reset/${token}`, 303); }
  if (await passwordBreached(c, pw)) { flash(c, 'err', BREACHED_MESSAGE); return c.redirect(`/admin/login/reset/${token}`, 303); }
  const id = await consumeToken(c.env.DB, 'admin_reset', token);
  const a = id ? await c.env.DB.prepare('SELECT id, email, name FROM cms_admins WHERE id = ?').bind(id).first<{ id: string; email: string; name: string }>() : null;
  if (!a) { flash(c, 'err', 'That reset link is invalid or expired. Ask for a new one.'); return c.redirect('/admin/login/forgot', 303); }
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE cms_admins SET password_hash = ?, must_change_password = 0 WHERE id = ?').bind(await hashPassword(pw, c.env.PASSWORD_PEPPER), a.id),
    c.env.DB.prepare('DELETE FROM cms_admin_passkeys WHERE admin_id = ?').bind(a.id),
    c.env.DB.prepare('DELETE FROM cms_sessions WHERE kind = ? AND subject_id = ?').bind('admin', a.id),
  ]);
  await clearFailures(c, 'admin', a.email);
  await clearFailures(c, 'admin2fa', a.id);
  await logSignIn(c, a, 'Password reset by email link');
  const send = sendMail(c.env, { to: a.email, ...securityNoticeEmail(c.var.settings, 'The password of your admin account was reset with an emailed link, and your passkeys were removed.') }).catch(() => undefined);
  try { c.executionCtx.waitUntil(send); } catch { await send; }
  const second = (await hasTotp(c.env.DB, a.id)) ? ' Sign in with it and a code from your authenticator app (or a recovery code).' : '';
  flash(c, 'ok', `Password updated.${second}`);
  return c.redirect('/admin/login', 303);
});

// ── Sign-in step 2: passkey ──────────────────────────────────────────────
const pendingAdmin = (c: any) => peekToken(c.env.DB, 'admin_2fa', getPending2fa(c));

admin.get('/login/passkey', async (c) => {
  if (!(await pendingAdmin(c))) return c.redirect('/admin/login');
  return c.html(
    <AuthLayout title="Confirm with your passkey" settings={c.var.settings}>
      <div class="card">
        <h1 class="mb-8">Confirm with your passkey</h1>
        <p class="muted mt-0">Your password was correct. Use one of your registered passkeys to finish signing in.</p>
        <p class="flash flash-err" data-passkey-msg hidden></p>
        <button class="btn btn-primary btn-block btn-lg" type="button" data-passkey="login">Use passkey</button>
        {(await hasTotp(c.env.DB, (await pendingAdmin(c))!)) ? <p class="hint mt-12"><a href="/admin/login/code">Use an authenticator code or recovery code instead</a></p> : null}
        <p class="hint mt-12"><a href="/admin/login">Start over</a></p>
      </div>
      <script src="/js/passkey.js" defer></script>
    </AuthLayout>,
  );
});

// ── Sign-in step 2: authenticator code or recovery code ──────────────────
admin.get('/login/code', async (c) => {
  const id = await pendingAdmin(c);
  if (!id || !(await hasTotp(c.env.DB, id))) return c.redirect('/admin/login');
  return c.html(
    <AuthLayout title="Enter your code" settings={c.var.settings}>
      <form method="post" action="/admin/login/code" class="card" autocomplete="off">
        <h1 class="mb-8">Enter your code</h1>
        <p class="muted mt-0">Your password was correct. Open your authenticator app and type the 6-digit code.</p>
        <Flash f={c.var.flash} />
        <div class="field"><label for="code-2">6-digit code</label><input id="code-2" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength={20} required autofocus /></div>
        <button class="btn btn-primary btn-block btn-lg" type="submit">Continue</button>
        <p class="hint mt-12">Lost your phone? Type one of your recovery codes here instead (like <span class="mono">abcde-fghij</span>). Each works once.</p>
        {(await countPasskeys(c.env.DB, id)) ? <p class="hint"><a href="/admin/login/passkey">Use a passkey instead</a></p> : null}
        <p class="hint"><a href="/admin/login">Start over</a></p>
      </form>
    </AuthLayout>,
  );
});

admin.post('/login/code', async (c) => {
  const id = await pendingAdmin(c);
  if (!id) { flash(c, 'err', 'Sign-in expired. Start over.'); return c.redirect('/admin/login', 303); }
  if (await tooManyAttempts(c, 'admin2fa', id)) { flash(c, 'err', 'Too many attempts — wait 15 minutes.'); return c.redirect('/admin/login/code', 303); }
  const code = str((await c.req.parseBody()).code, 20);
  const isCode = /^\d{3}\s?\d{3}$/.test(code.trim());
  const ok = isCode
    ? await verifyTotpLogin(c.env.DB, c.env.PASSWORD_PEPPER ?? '', id, code)
    : await useRecoveryCode(c.env.DB, id, code);
  if (!ok) {
    await recordFailure(c, 'admin2fa', id);
    await logSignIn(c, { id, email: (await c.env.DB.prepare('SELECT email FROM cms_admins WHERE id = ?').bind(id).first<{ email: string }>())?.email ?? id }, 'Failed sign-in code');
    flash(c, 'err', 'That code was not accepted.');
    return c.redirect('/admin/login/code', 303);
  }
  if (!(await takeAdmin2fa(c.env.DB, getPending2fa(c), id))) { flash(c, 'err', 'Sign-in expired. Start over.'); return c.redirect('/admin/login', 303); }
  clearPending2fa(c);
  await clearFailures(c, 'admin2fa', id);
  await finishSignIn(c, id);
  if (!isCode) {
    const left = await recoveryLeft(c.env.DB, id);
    flash(c, 'ok', `Signed in with a recovery code. ${left} left: make new ones in Settings → Staff.`);
  }
  return c.redirect('/admin', 303);
});

admin.post('/login/passkey/options', async (c) => {
  const id = await pendingAdmin(c);
  if (!id) return c.json({ error: 'Sign-in expired. Start over.' }, 401);
  return c.json(await authenticationOptions(c.env, id));
});

admin.post('/login/passkey/verify', async (c) => {
  const id = await pendingAdmin(c);
  if (!id) return c.json({ error: 'Sign-in expired. Start over.' }, 401);
  if (await tooManyAttempts(c, 'admin2fa', id)) return c.json({ error: 'Too many attempts — wait 15 minutes.' }, 429);
  const body: any = await c.req.json().catch(() => ({}));
  const ok = body?.response ? await verifyPasskey(c.env, id, body.response).catch(() => false) : false;
  if (!ok) {
    await recordFailure(c, 'admin2fa', id);
    await logSignIn(c, { id, email: (await c.env.DB.prepare('SELECT email FROM cms_admins WHERE id = ?').bind(id).first<{ email: string }>())?.email ?? id }, 'Failed passkey sign-in');
    return c.json({ error: 'That passkey was not accepted.' }, 400);
  }
  // The peek above does not spend the token. Only the request that wins this
  // update may open a session; the other concurrent verify gets null.
  if (!(await takeAdmin2fa(c.env.DB, getPending2fa(c), id))) {
    return c.json({ error: 'Sign-in expired. Start over.' }, 401);
  }
  clearPending2fa(c);
  await clearFailures(c, 'admin2fa', id);
  await finishSignIn(c, id);
  return c.json({ ok: true, next: '/admin' });
});

admin.post('/logout', async (c) => {
  await endSession(c, 'admin');
  return c.redirect('/admin/login', 303);
});

// Everything below requires a staff session.
admin.use('*', async (c, next) => {
  const p = c.req.path;
  if (signedOutPath(p)) return next();
  return requireAdmin(c, next);
});

// A new staff member signs in with the owner's temporary password: until they choose their own, only that page (and sign-out) opens.
admin.use('*', async (c, next) => {
  const p = c.req.path;
  if (signedOutPath(p)) return next();
  if (!c.var.admin?.must_change_password || p === '/admin/settings/staff' || p === '/admin/settings/staff/password' || p === '/admin/logout') return next();
  flash(c, 'err', 'Choose your own password to continue.');
  return c.redirect('/admin/settings/staff', 303);
});

// The owner can require a passkey or authenticator app: until a staff member has one, only the pages to set it up (and sign-out) open.
admin.use('*', async (c, next) => {
  const p = c.req.path;
  if (!twoStepRequired(c.env, c.var.settings) || signedOutPath(p)) return next();
  if (p === '/admin/settings/staff' || p === '/admin/logout' || p.startsWith('/admin/settings/passkeys') || p.startsWith('/admin/settings/totp') || p === '/admin/settings/staff/password' || p === '/admin/settings/staff/policy') return next();
  const me = c.var.admin!;
  if ((await countPasskeys(c.env.DB, me.id)) || (await hasTotp(c.env.DB, me.id))) return next();
  flash(c, 'err', TWO_STEP_NOTICE.msg, { cta: TWO_STEP_NOTICE.cta });
  return c.redirect('/admin/settings/staff', 303);
});

// Staff see only the areas the owner gave them (lib/permissions.ts); unknown
// paths are owner-only. Checked here once, before any admin route runs.
admin.use('*', async (c, next) => {
  const p = c.req.path;
  if (signedOutPath(p)) return next();
  const path = p.replace(/^\/admin(?=\/|$)/, '') || '/';
  if (allowed(c.var.admin!, path, c.req.method)) return next();
  if (c.req.method !== 'GET' || c.req.header('accept')?.includes('application/json')) return c.json({ error: 'forbidden' }, 403);
  c.status(403);
  return render(c, 'No access', '', (
    <div class="page-narrow card empty">
      <b>You don't have access to this</b>
      <span>The store owner decides what each staff member can open. Ask them if you need it.</span>
      <a href="/admin" style="display:block;margin-top:10px">Back to Home →</a>
    </div>
  ));
});

// ── Home ─────────────────────────────────────────────────────────────────
type Metric = 'visitors' | 'sales' | 'orders' | 'conversion';

/** An area chart of one metric over the range, drawn on the server (no chart library, no script). */
function AreaChart({ points, fmt, label }: { points: { day: string; v: number }[]; fmt: (n: number) => string; label: string }) {
  const W = 640, H = 170, P = 6;
  const max = Math.max(1, ...points.map((x) => x.v));
  const step = points.length > 1 ? (W - 2 * P) / (points.length - 1) : 0;
  const xy = points.map((x, i) => [P + i * step, H - P - (x.v / max) * (H - 2 * P)] as const);
  const line = xy.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const total = points.reduce((n, x) => n + x.v, 0);
  return (
    <figure class="dash-chart">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`${label}: ${fmt(total)} over ${points.length} ${points.length === 1 ? 'day' : 'days'}, highest ${fmt(max)} in a day`}>
        <defs><linearGradient id="dash-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--accent)" stop-opacity=".35" /><stop offset="1" stop-color="var(--accent)" stop-opacity="0" /></linearGradient></defs>
        {[0.25, 0.5, 0.75].map((f) => <line x1="0" x2={W} y1={H * f} y2={H * f} class="dash-grid" />)}
        {points.length > 1
          ? <><path d={`${line} L${xy[xy.length - 1][0]},${H} L${xy[0][0]},${H} Z`} fill="url(#dash-fill)" /><path d={line} class="dash-line" /></>
          : <rect x={W / 2 - 20} y={xy[0]?.[1] ?? H} width="40" height={H - (xy[0]?.[1] ?? H)} fill="var(--accent)" rx="4" />}
      </svg>
      <figcaption class="dash-axis"><span>{points[0]?.day ?? ''}</span><span>max {fmt(max)}</span><span>{points[points.length - 1]?.day ?? ''}</span></figcaption>
    </figure>
  );
}

// Turns the home-page setup cards off. Not listed in lib/permissions.ts on purpose: unknown paths are owner-only.
// A private admin setting: it changes nothing public, so the storefront cache keeps its version (see the skip list above).
// The cross-origin check that every admin POST passes (sameOrigin) is the CSRF defence.
admin.post('/setup-cards/hide', async (c) => {
  await saveSettings(c.env.DB, { setup_cards: 0 });
  await logActivity(c, 'Setup cards hidden');
  return c.redirect('/admin', 303);
});

admin.get('/', async (c) => {
  const s = c.var.settings;
  const db = c.env.DB;
  const me = c.var.admin!;
  const seeOrders = can(me, 'orders'), seeStock = can(me, 'products'), seeVisits = can(me, 'analytics');
  const range = (RANGES.find((x) => x.id === c.req.query('range'))?.id ?? '30d') as RangeId;
  const metrics: Metric[] = seeVisits ? ['visitors', 'sales', 'orders', 'conversion'] : ['sales', 'orders'];
  const metric = (metrics.find((m) => m === c.req.query('metric')) ?? 'sales') as Metric;
  const [counts, recent] = await db.batch<any>([
    db.prepare(`SELECT
        SUM(o.status = 'reserved') AS requests,
        SUM(o.status = 'paid' AND (o.balance_open = 0 OR o.terms_days IS NOT NULL)) AS to_ship,
        (SELECT COUNT(*) FROM order_balances b JOIN orders x ON x.id = b.order_id WHERE x.terms_days IS NOT NULL AND x.balance_open = 1 AND x.status IN ('paid', 'shipped') AND b.due_at < CAST(strftime('%s', 'now') AS INTEGER) * 1000) AS overdue,
        SUM(o.status = 'awaiting_payment' AND COALESCE(m.flag,'') = '') AS unpaid,
        SUM(o.status = 'awaiting_payment' AND m.flag = 'processing') AS confirming,
        SUM(m.flag = 'needs_attention' OR (m.flag = 'invoice_expired' AND o.status = 'awaiting_payment')) AS attention,
        SUM(o.status = 'shipped' AND COALESCE(m.tracking_number,'') = '' AND COALESCE(m.delivery,'') <> 'digital' AND o.shipping_kind <> 'pickup' AND COALESCE(o.channel,'') <> 'pos') AS no_tracking,
        (SELECT COUNT(*) FROM return_requests WHERE status = 'open') AS returns
      FROM orders o LEFT JOIN cms_order_meta m ON m.order_id = o.id`),
    db.prepare(`${ORDER_SELECT} ORDER BY o.created_at DESC LIMIT 6`),
  ]);
  const rep = seeOrders ? await analyticsReport(db, range) : null;
  // Only open buyer details for someone who may see them.
  if (seeOrders) await openOrders(recent.results as OrderView[]);
  if (seeOrders && recent.results.length) await logAccess(c, 'Viewed recent orders', (recent.results as OrderView[]).map((o) => o.id).join(', '));
  const k = counts.results[0] ?? {};
  await seedCatalog(db);
  const stockRows = seeStock ? await readAllStock(db).catch(() => ({} as Record<string, number>)) : {};
  // A bundle runs low because an item does: the item is listed, not both.
  const low = seeStock ? (await loadProducts(db, { status: 'active' })).filter((p) => !p.bundle).flatMap((p) => (p.variants.length
    ? p.variants.map((v) => ({ slug: v.key, name: `${p.name} — ${v.title}` }))
    : [{ slug: p.slug, name: p.name }])).filter((x) => (stockRows[x.slug] ?? 0) <= s.low_stock_threshold) : [];
  const out = low.filter((x) => (stockRows[x.slug] ?? 0) <= 0).length;
  const h = parseInt(new Date().toLocaleString('en-GB', { hour: 'numeric', hour12: false, timeZone: SHOP_TZ }), 10);
  const num = (n: number) => n.toLocaleString('en-GB');
  const META: Record<Metric, { label: string; value: (r: NonNullable<typeof rep>) => Child; change: (r: NonNullable<typeof rep>) => number | null; daily: (d: NonNullable<typeof rep>['daily'][number]) => number; fmt: (n: number) => string }> = {
    visitors: { label: 'Visitors', value: (r) => num(r.totals.visitors), change: (r) => r.changes.visitors, daily: (d) => d.visitors, fmt: (n) => num(Math.round(n)) },
    sales: { label: 'Total sales', value: (r) => <Amount cents={r.totals.sales} />, change: (r) => r.changes.sales, daily: (d) => d.sales, fmt: (n) => amountText(Math.round(n)) },
    orders: { label: 'Paid orders', value: (r) => num(r.totals.paid), change: (r) => r.changes.orders, daily: (d) => d.paid, fmt: (n) => num(Math.round(n)) },
    conversion: { label: 'Conversion rate', value: (r) => `${r.totals.conversion}%`, change: (r) => r.changes.conversion, daily: (d) => (d.visitors ? Math.round((d.paid / d.visitors) * 1000) / 10 : 0), fmt: (n) => `${n}%` },
  };
  const href = (q: Record<string, string>) => `/admin?${new URLSearchParams({ range, metric, ...q })}`;
  // Tasks, like Shopify's "orders to fulfill" chips: only what needs doing now, each one click away.
  const tasks: [boolean, string, number, string, string][] = [
    [seeOrders, '/admin/orders?tab=to_ship', k.to_ship ?? 0, 'orders to fulfill', 'box'],
    [seeOrders, '/admin/orders?tab=requests', k.requests ?? 0, 'order requests to invoice', 'orders'],
    [seeOrders, '/admin/orders?tab=invoiced', k.unpaid ?? 0, 'invoices awaiting payment', 'clock'],
    [seeOrders, '/admin/orders?tab=invoiced', k.confirming ?? 0, 'payments confirming on-chain', 'bitcoin'],
    [seeOrders, '/admin/orders/issues', seeOrders ? await countOpenIssues(db) : 0, 'payment issues to resolve', 'alert'],
    [seeOrders, '/admin/orders?tab=overdue', k.overdue ?? 0, 'payments overdue', 'clock'],
    [seeOrders, '/admin/orders?tab=attention', k.attention ?? 0, 'orders need attention', 'alert'],
    [seeOrders, '/admin/orders?tab=shipped', k.no_tracking ?? 0, 'shipped without tracking', 'truck'],
    [seeOrders, '/admin/orders?tab=shipped', k.returns ?? 0, 'return requests', 'back'],
    [seeStock, '/admin/stock', low.length, out ? `low on stock (${out} sold out)` : 'low on stock', 'tag'],
  ];
  const open = tasks.filter(([ok, , n]) => ok && n > 0);
  const setup = await pendingSetupCards(db, c.env, s, me); // [] without a query unless setup_cards is on
  return render(c, 'Home', 'home', (
    <div class="page dash">
      <PageHeader title={`Good ${h < 12 ? 'morning' : h < 18 ? 'afternoon' : 'evening'}, ${me.name || 'boss'}`}>
        {seeOrders ? <nav class="seg" aria-label="Date range">{RANGES.map((x) => <a href={href({ range: x.id })} class={x.id === range ? 'on' : ''} aria-current={x.id === range ? 'page' : undefined}>{x.label}</a>)}</nav> : null}
      </PageHeader>
      {!btcpayReady(c.env) ? (
        <Banner tone="warn" title="Payments are not connected.">Your shop isn’t taking orders yet: checkout stays closed until a payment app is connected. <a href="/admin/settings/checkout">Connect Bitpify Payments or BTCPay Server</a></Banner>
      ) : null}
      {c.var.settings.storefront_lock ? (
        <Banner tone="info" title="Your online store is password protected.">Only people with the password can see it. <a href="/admin/theme/preferences">Change in Preferences</a></Banner>
      ) : null}
      {!mailConfigured(c.env) && !setup.some((x) => x.id === 'email') ? (
        <Banner tone="warn" title="Email is not set up.">Invoices, confirmations and password resets are not being sent. <a href="/admin/settings/notifications">Set up email</a></Banner>
      ) : null}
      {setup.length ? <SetupCards storeName={s.store_name} cards={setup} canHide={me.role === 'owner'} /> : null}
      {rep ? (
        <section class="card dash-card" aria-label="Store performance">
          <div class="dash-metrics" role="tablist">
            {metrics.map((m) => {
              const ch = META[m].change(rep);
              return (
                <a href={href({ metric: m })} role="tab" aria-selected={m === metric ? 'true' : 'false'} class={`dash-metric${m === metric ? ' on' : ''}`}>
                  <span class="dash-lbl">{META[m].label}</span>
                  <span class="dash-val">{META[m].value(rep)}</span>
                  <span class={`dash-ch ${ch == null ? '' : ch > 0 ? 'up' : ch < 0 ? 'down' : ''}`}>{ch == null ? '—' : `${ch > 0 ? '↑' : ch < 0 ? '↓' : ''} ${Math.abs(ch)}%`}<span class="sr-only"> compared with the previous period</span></span>
                </a>
              );
            })}
          </div>
          <AreaChart label={META[metric].label} fmt={META[metric].fmt} points={rep.daily.map((d) => ({ day: d.day, v: META[metric].daily(d) }))} />
        </section>
      ) : null}
      {seeOrders || seeStock ? (
        <div class="dash-tasks">
          {open.length
            ? open.map(([, to, n, label, icon]) => <a class="dash-task" href={to}><Icon name={icon} /><b>{n}</b> {label}</a>)
            : <span class="dash-task done"><Icon name="check" />You're all caught up</span>}
        </div>
      ) : <div class="card empty"><b>Welcome</b>Use the menu to open the parts of the shop you work on.</div>}
      {seeOrders ? (
        <div class="card card-flush">
          <div class="card-h" style="padding:16px 16px 12px"><h2>Recent orders</h2><a href="/admin/orders">View all</a></div>
          <OrderTable compact orders={recent.results as OrderView[]} />
        </div>
      ) : null}
    </div>
  ));
});

// ── Global search ────────────────────────────────────────────────────────
admin.get('/search', async (c) => {
  const q = str(c.req.query('q'), 100);
  const db = c.env.DB;
  // Buyer details are sealed: match order id, tracking/invoice id, or an exact email via its blind index.
  const key = q && isEmail(q) ? await eidx(q) : '-';
  const me = c.var.admin!;
  const seeOrders = can(me, 'orders'), seeAccounts = can(me, 'customers');
  const [os, cs] = q && (seeOrders || seeAccounts)
    ? await db.batch<any>([
        db.prepare(`${ORDER_SELECT} WHERE o.id LIKE ?1 ESCAPE '\\' OR o.buyer_email_idx = ?3 OR m.tracking_number = ?2 OR m.btcpay_invoice_id = ?2
          ORDER BY o.created_at DESC LIMIT 30`).bind(like(q), q, key),
        db.prepare('SELECT * FROM cms_customers WHERE email = ? LIMIT 1').bind(key),
      ])
    : [{ results: [] }, { results: [] }];
  if (!seeOrders) os.results = [];
  if (!seeAccounts) cs.results = [];
  await openOrders(os.results as OrderView[]);
  const accounts = (await Promise.all((cs.results as Customer[]).map((x) => openCustomer(x)))).filter(Boolean) as Customer[];
  if ((os.results as OrderView[]).length) await logAccess(c, 'Viewed orders in search', (os.results as OrderView[]).map((o) => o.id).join(', '));
  if (accounts.length) await logAccess(c, 'Viewed customers in search', accounts.map((a) => `account ${a.id}`).join(', '));
  // Products, drafts and archived included: staff look them up by name or SKU.
  const seeProducts = can(me, 'products');
  const prods = q && seeProducts ? searchStore(q, { products: await loadProducts(db) }).products.slice(0, 10) : [];
  // Collections follow the Products permission, discounts their own.
  const seeDiscounts = can(me, 'discounts');
  const [colls, discs] = q && (seeProducts || seeDiscounts)
    ? await db.batch<any>([
        db.prepare(seeProducts ? "SELECT handle, title, status FROM collections WHERE title LIKE ?1 ESCAPE '\\' OR handle LIKE ?1 ESCAPE '\\' ORDER BY title LIMIT 10" : 'SELECT handle, title, status FROM collections WHERE 0 AND ?1').bind(like(q)),
        db.prepare(seeDiscounts ? "SELECT id, code, title, method FROM discounts WHERE title LIKE ?1 ESCAPE '\\' OR code LIKE ?1 ESCAPE '\\' ORDER BY title LIMIT 10" : 'SELECT id, code, title, method FROM discounts WHERE 0 AND ?1').bind(like(q)),
      ])
    : [{ results: [] }, { results: [] }];
  // Company names are sealed: read and compared here.
  const firms = q && seeAccounts ? (await listCompanies(db)).filter((x) => x.name.toLowerCase().includes(q.toLowerCase()) || (x.vatId && x.vatId.toLowerCase() === q.toLowerCase())).slice(0, 10) : [];
  if (firms.length) await logAccess(c, 'Viewed companies in search', firms.map((x) => x.id).join(', '));
  return render(c, 'Search', 'home', (
    <div class="page">
      <PageHeader title={`Search: “${q}”`} />
      {!seeOrders && !seeAccounts && !seeProducts && !seeDiscounts ? <div class="card empty"><b>Search covers orders, customers, products, collections and discounts</b>You don't have access to any of them.</div> : null}
      {seeProducts && prods.length ? <div class="card card-flush" style="margin-bottom:16px">
        <div class="card-h" style="padding-bottom:12px"><h2>Products</h2></div>
        <table class="tbl"><tbody>{prods.map((p) => (
          <tr data-href={`/admin/products/${p.slug}`}><td><a href={`/admin/products/${p.slug}`}><b>{p.name}</b></a></td><td class="muted">{p.variants.map((v) => v.sku).filter(Boolean).join(', ')}</td><td><ProductBadge status={p.status} /></td></tr>
        ))}</tbody></table>
      </div> : null}
      {colls.results.length ? <div class="card card-flush" style="margin-bottom:16px">
        <div class="card-h" style="padding-bottom:12px"><h2>Collections</h2></div>
        <table class="tbl"><tbody>{colls.results.map((x: any) => (
          <tr data-href={`/admin/collections/${x.handle}`}><td><a href={`/admin/collections/${x.handle}`}><b>{x.title}</b></a></td><td class="muted mono">/collections/{x.handle}</td></tr>
        ))}</tbody></table>
      </div> : null}
      {discs.results.length ? <div class="card card-flush" style="margin-bottom:16px">
        <div class="card-h" style="padding-bottom:12px"><h2>Discounts</h2></div>
        <table class="tbl"><tbody>{discs.results.map((x: any) => (
          <tr data-href={`/admin/discounts/${x.id}`}><td><a href={`/admin/discounts/${x.id}`}><b>{x.code ?? x.title}</b></a></td><td class="muted">{x.code && x.title !== x.code ? x.title : ''}</td></tr>
        ))}</tbody></table>
      </div> : null}
      {seeOrders ? <div class="card card-flush"><div class="card-h" style="padding-bottom:12px"><h2>Orders</h2></div><OrderTable compact orders={os.results} /></div> : null}
      {firms.length ? <div class="card card-flush mt-16">
        <div class="card-h" style="padding-bottom:12px"><h2>Companies</h2></div>
        <table class="tbl"><tbody>{firms.map((x) => <tr data-href={`/admin/companies/${x.id}`}><td><a href={`/admin/companies/${x.id}`}><b>{x.name}</b></a></td><td class="muted">{x.vatId}</td></tr>)}</tbody></table>
      </div> : null}
      {seeAccounts ? <div class="card mt-16">
        <h2 class="mb-8">Accounts</h2>
        {accounts.length ? accounts.map((x) => <div style="padding:4px 0"><a href={`/admin/customers/view?k=${x.email_key}`}>{x.first_name} {x.last_name}</a> <span class="muted">{x.email}</span></div>) : <p class="muted m-0">None (accounts are found by exact email)</p>}
      </div> : null}
    </div>
  ));
});

// An order of a company is changed, exchanged and added to at the company's prices (lib/catalogs.ts); one from a market
// at that market's prices and the rate it was placed at (lib/markets.ts).
admin.use('/orders/*', async (c, next) => {
  const id = /^\/admin\/orders\/([A-Z]{2,8}-\d{8}-[a-f0-9]{8})(?:\/|$)/.exec(c.req.path)?.[1];
  const order = id ? await c.env.DB.prepare('SELECT company_id, market_id, buyer_currency, buyer_rate FROM orders WHERE id = ?1').bind(id).first<{ company_id: string | null; market_id: number | null; buyer_currency: string | null; buyer_rate: number | null }>() : null;
  return asStaffFor(c.env.DB, order?.company_id, () => inOrderMarket(c.env.DB, order ?? {}, () => next()));
});
admin.route('/orders/abandoned', checkoutsAdmin);
admin.route('/orders/deliveries', deliveries);
admin.route('/orders/issues', issuesAdmin);
admin.route('/orders', labelsAdmin);
admin.route('/orders', exchangesAdmin);
admin.route('/orders', orderChangeAdmin);
admin.route('/orders', balanceAdmin);
admin.route('/orders', termsAdmin);
admin.route('/orders', orderTools);
admin.route('/orders', orders);
admin.route('/subscriptions', subscriptionsAdmin);
// Translate pages (routes/admin/translations.tsx), each under the area of the item it translates.
admin.route('/products', translateRoutes('product'));
admin.route('/collections', translateRoutes('collection'));
admin.route('/pages', translateRoutes('page'));
admin.route('/blog/posts', translateRoutes('article'));
admin.route('/blog/blogs', translateRoutes('blog'));
admin.route('/settings/custom-fields', customFields);
admin.route('/settings/apps', apps);
admin.route('/apps', appOpen);
admin.route('/settings/api', apiTokens);
admin.route('/settings/pos', posSettings);
admin.route('/pos', pos);
admin.route('/settings/policies', translateRoutes('policy'));
admin.route('/products/reviews', reviewsAdmin);
admin.route('/products', productAddons);
admin.route('/products', products);
// Before the theme routes, so /theme/translate is not read as a theme page. Owner only (routes/admin/translations.tsx).
admin.route('/theme/translate', bulkTranslateRoutes());
// /admin/theme/text/translate: the text of the theme and its menus.
admin.route('/theme', translateRoutes('theme'));
admin.route('/theme/library', themeLibrary);
admin.route('/theme', theme);
admin.route('/collections', collections);
// Before the discounts, so /discounts/price-rules is not read as a discount id.
admin.route('/discounts/price-rules', priceRules);
admin.route('/catalogs', catalogs);
admin.route('/discounts', discounts);
admin.route('/gift-cards', giftCards);
admin.route('/pages', pagesAdmin);
admin.route('/blog', blogAdmin);
admin.route('/redirects', redirects);
admin.route('/import', shopImport);
admin.route('/settings/webhooks', webhooks);
admin.route('/content/types', contentTypesAdmin);
admin.route('/content/entries', translateRoutes('content'));
admin.route('/content', contentApi);
admin.route('/settings/policies', policiesAdmin);
admin.route('/settings/shipping/carriers', carriersAdmin);
admin.route('/settings/shipping/carrier-list', carrierListAdmin);
admin.route('/settings/shipping', shipping);
admin.route('/settings/taxes', taxes);
admin.route('/settings/markets', marketsAdmin);
admin.route('/settings/rules', rulesAdmin);
admin.route('/settings/checkout-blocks', translateRoutes('checkout'));
admin.route('/settings/checkout-blocks', checkoutPartsAdmin);
admin.route('/analytics/reports/custom', reportBuilderAdmin);
admin.route('/analytics/reports', reportsAdmin);
admin.route('/settings/locations', locations);
admin.route('/analytics', analytics);
admin.route('/stock', stock);
admin.route('/purchases', purchases);
admin.route('/transfers', transfers);
admin.route('/customers', customers);
admin.route('/companies', companies);
admin.route('/newsletter', newsletter);
admin.route('/settings', settings);

export default admin;
