// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { answerWords } from '../lib/checkoutParts';
import { queueRules } from '../lib/ruleQueue';
import { linesIn } from '../core/lineText';
import { exchangeLinks } from '../lib/exchanges';
import { Hono } from 'hono';
import { raw } from 'hono/html';
import type { Context } from 'hono';
import type { Address, AppEnv, Customer, OrderView } from '../types';
import {
  botCheckNeeded, clearFailures, clearPendingCust2fa, consumeToken, endSession, flash, getPendingCust2fa, issueToken, peekToken, recordFailure, requireCustomer, setPendingCust2fa,
  revokeAllSessions, secure, startSession, tooManyAttempts, verifyTurnstile,
} from '../lib/auth';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { randomToken, sha256Hex, timingSafeEqual } from '../lib/crypto';
import { hashPassword, newId, verifyPassword, DUMMY_HASH, needsRehash } from '../lib/crypto';
import { emailChangeEmail, loginCodeEmail, resetEmail, sendMail, verifyEmail, accountExistsEmail, securityNoticeEmail } from '../lib/mail';
import { subscribe, subscriberStatus, unsubscribe } from '../lib/newsletter';
import { addEvent, orderLink, orderToken, checkOrderToken, erasePii, getLines, getOrder, invoiceTotal, ORDER_SELECT, refreshFromBtcpay } from '../lib/orders';
import { changeView, owedCents, refreshChange } from '../lib/orderEdits';
import { listRefunds, refundedCents } from '../lib/refunds';
import { maybeRefreshTracking } from '../lib/tracking';
import { inMoney, moneyOfLines } from '../core/market.ts';
import { fmtDate, isEmail, money, moneyOn, now, publicUrl, str } from '../lib/util';
import { addInterval } from '../core/subscriptions';
import { AddressBlock, FulBadge, PayBadge } from '../views/ui';
import { renderAccountPage } from '../views/shell';
import { listShipments } from '../core/shipments';
import { OrderStatusView } from '../views/order-status';
import { pickupFor } from '../lib/pickup';
import { digitalBlock, serveDownload } from '../lib/digital';
import { closeStatements, creditAccount, entriesOf } from '../core/ledger';
import { creditBalance, creditOn } from '../lib/credit';
import { eraseReviewsOf, reviewLinks, reviewsOn } from '../lib/reviews';
import { eidx, openAddress, openOrders, openRow, sealAddress, sealCustomer, sealRow } from '../lib/pii';
import { DEFAULT_COUNTRY, PHONE_POLICY, shopLink, STORE_NAME } from '../core/store';
import { fitQuantity, quantityRule } from '../core/quantityRules';
import { loadProducts, readAllStock } from '../lib/site';
import { readBackorderDates, today } from '../core/backorders';
import { beginTotp, confirmTotp, groupSecret, hasTotp, issueRecoveryCodes, otpauthUri, pendingTotpSecret, recoveryLeft, removeTotp, useRecoveryCode, verifyTotpLogin } from '../lib/totp';
import { qrSvg } from '../lib/qr';
import { notifyOwner } from '../core/notify';
import { BREACHED_MESSAGE, passwordBreached } from '../lib/pwned';
import { act, cancelForCustomer, openSubPii, payRenewal, schedule, withItems, type SubAction, type Subscription } from '../lib/subscriptions';
import { SubBadge } from '../views/subscriptions';
import { contentLang, contentShowsMachine, t, tj } from '../i18n/index.ts';
import { orderDiscounts } from '../core/discounts';
import { payBalance, refreshBalance } from '../lib/balances';
import { balanceCents, onTerms, owes } from '../core/deposits';
import { resolvePicks, type Picks } from '../core/addons';
import { againAddons } from '../lib/addons';
import { splitKey } from '../core/catalog';

const acc = new Hono<AppEnv>();

/** Customer pages render inside the website frame (see views/shell.tsx). */
export const page = (c: Context<AppEnv>, title: string, body: any, o: { heading?: string; intro?: string; status?: number } = {}) =>
  renderAccountPage(c, { title, body, ...o });

const safeNext = (n: string | undefined) => (n && /^\/[A-Za-z0-9/_\-?=&.%]*$/.test(n) && !n.startsWith('//') ? n : '/account');

export const AccountShell = (p: { active: string; c: Context<AppEnv>; children: any }) => {
  const cu = p.c.var.customer!;
  const items = [
    ['orders', '/account', 'Orders'],
    ['subscriptions', '/account/subscriptions', 'Subscriptions'],
    ['addresses', '/account/addresses', 'Addresses'],
    ['profile', '/account/profile', 'Profile & security'],
    ['newsletter', '/account/newsletter', 'Newsletter'],
  ];
  if (creditOn(p.c.var.settings)) items.splice(1, 0, ['credit', '/account/credit', 'Store credit']);
  if (p.c.var.company) items.splice(1, 0, ['company', '/account/company', 'Company']);
  return (
    <div class="acc">
      <aside>
        <div style="margin-bottom:14px">
          <div style="font-weight:700">{cu.first_name || cu.last_name ? `${cu.first_name} ${cu.last_name}` : t('My account')}</div>
          <div class="muted" style="font-size:13px;word-break:break-all">{cu.email}</div>
        </div>
        <nav class="acc-nav">
          {items.map(([k, href, label]) => <a href={href} class={p.active === k ? 'on' : ''}>{t(label)}</a>)}
        </nav>
        <form method="post" action="/account/logout" style="margin-top:10px"><button class="btn btn-plain" type="submit">{t('Log out')}</button></form>
      </aside>
      <section>
        {!cu.email_verified_at ? (
          <div class="banner spread">
            <span>{t('Confirm your email to see your orders. We sent a link to {email}.', { email: cu.email })}</span>
            <form method="post" action="/account/verify/resend"><button class="btn" type="submit">{t('Resend link')}</button></form>
          </div>
        ) : null}
        {(p.c.var.companyInvites ?? []).map((i) => (
          <div class="card" style="margin-bottom:16px" data-company-invite>
            <p style="margin:0 0 4px"><b>{t('{company} invited you to buy for them.', { company: i.companyName })}</b></p>
            <p style="margin:0 0 10px">{t('If you accept, the orders you place while signed in are made out to {company}, and its managers can see them. Your earlier orders stay yours.', { company: i.companyName })}</p>
            <form class="inline hstack" method="post" action={`/account/invites/${i.id}`}>
              <button class="btn btn-primary" name="action" value="accept" type="submit">{t('Accept')}</button>
              <button class="btn btn-plain" name="action" value="decline" type="submit">{t('Decline')}</button>
            </form>
          </div>
        ))}
        {p.children}
      </section>
    </div>
  );
};

async function sendVerification(c: Context<AppEnv>, cu: Pick<Customer, 'id' | 'email'>): Promise<boolean> {
  const token = await issueToken(c.env.DB, 'verify', cu.id, 48 * 3600_000);
  return (await sendMail(c.env, { to: cu.email, ...verifyEmail(c.var.settings, publicUrl(c, `/account/verify?t=${token}`)) })).ok;
}

/** Tells the shopper, at their own address, that their sign-in settings changed. Best effort: a mail outage never blocks the change. */
async function securityNotice(c: Context<AppEnv>, cu: Pick<Customer, 'email'>, what: string) {
  const send = sendMail(c.env, { to: cu.email, ...securityNoticeEmail(c.var.settings, what) }).catch(() => undefined);
  try { c.executionCtx.waitUntil(send); } catch { await send; }
}

const MAIL_DOWN = 'We couldn’t send the email right now. Please try again later.';

// ── Register / login ─────────────────────────────────────────────────────
acc.get('/account/register', async (c) => {
  if (c.var.customer) return c.redirect('/account');
  return page(c, t('Create account'), (
    <div class="page-narrow" style="max-width:440px">
      <form method="post" action="/account/register" class="card">
        <div class="row">
          <div class="field"><label for="first-name">{t('First name')}</label><input id="first-name" type="text" name="first_name" autocomplete="given-name" /></div>
          <div class="field"><label for="last-name">{t('Last name')}</label><input id="last-name" type="text" name="last_name" autocomplete="family-name" /></div>
        </div>
        <div class="field"><label for="email">{t('Email')}</label><input id="email" type="email" name="email" required autocomplete="email" /></div>
        <div class="field"><label for="password">{t('Password')}</label><input id="password" type="password" name="password" required minlength={10} autocomplete="new-password" /><span class="hint">{t('At least 10 characters.')}</span></div>
        <label class="check" style="margin-bottom:14px"><input type="checkbox" name="newsletter" value="1" /> {t('Email me about drops and restocks')}</label>
        {c.env.PUBLIC_TURNSTILE_SITE_KEY ? <div class="cf-turnstile" data-sitekey={c.env.PUBLIC_TURNSTILE_SITE_KEY} data-theme="dark" style="margin-bottom:12px"></div> : null}
        <button class="btn btn-primary btn-lg btn-block" type="submit">{t('Create account')}</button>
      </form>
      <p class="muted" style="text-align:center;margin-top:14px">{t('Already have an account?')} <a href="/account/login">{t('Sign in')}</a></p>
    </div>
  ), { intro: t('Follow your orders and parcels, and save your shipping details for checkout.') });
});

acc.post('/account/register', async (c) => {
  const f = await c.req.parseBody();
  const email = str(f.email, 254).toLowerCase();
  const password = typeof f.password === 'string' ? f.password : '';
  const back = () => c.redirect('/account/register', 303);
  if (!(await verifyTurnstile(c, f['cf-turnstile-response'] as string))) { flash(c, 'err', t('Bot check failed — try again.')); return back(); }
  if (!isEmail(email)) { flash(c, 'err', t('Please enter a valid email.')); return back(); }
  if (password.length < 10 || password.length > 200) { flash(c, 'err', t('Password must be at least 10 characters.')); return back(); }
  if (await passwordBreached(c, password)) { flash(c, 'err', t(BREACHED_MESSAGE)); return back(); }
  // Same answer whether or not the email is registered (no account
  // enumeration): either way the person is told to check their inbox, and the
  // inbox gets a confirmation link or an "you already have an account" note.
  // Nobody is signed in here; the confirmation link (with the password) signs the new owner in.
  if (await tooManyAttempts(c, 'reg', email)) { flash(c, 'err', t('Too many attempts — try again in 15 minutes.')); return back(); }
  await recordFailure(c, 'reg', email);
  const key = await eidx(email);
  const ex = await c.env.DB.prepare('SELECT id FROM cms_customers WHERE email = ?').bind(key).first<{ id: string }>();
  let sent: boolean;
  if (ex) {
    await hashPassword(password, c.env.PASSWORD_PEPPER); // same work as a real signup, so timing doesn't tell either
    sent = (await sendMail(c.env, { to: email, ...accountExistsEmail(c.var.settings, publicUrl(c, '/account/login'), publicUrl(c, '/account/reset')) })).ok;
  } else {
    const id = newId();
    const at = now();
    const pii = await sealCustomer(id, { email, first_name: str(f.first_name, 60), last_name: str(f.last_name, 60), phone: '' });
    await c.env.DB.prepare("INSERT INTO cms_customers(id, email, password_hash, first_name, last_name, created_at, updated_at, pii) VALUES (?,?,?,'','',?,?,?)")
      .bind(id, key, await hashPassword(password, c.env.PASSWORD_PEPPER), at, at, pii).run();
    sent = await sendVerification(c, { id, email });
  }
  if (f.newsletter) await subscribe(c.env, c.var.settings, email, 'register', false);
  flash(c, sent ? 'ok' : 'err', sent ? t('Check your inbox: we sent you a link to finish setting up your account.') : t(MAIL_DOWN));
  return c.redirect('/account/login', 303);
});

acc.get('/account/login', async (c) => {
  if (c.var.customer) return c.redirect(safeNext(c.req.query('next')));
  const next = safeNext(c.req.query('next'));
  const botCheck = await botCheckNeeded(c, 'cust', '');
  return page(c, t('Sign in'), (
    <div class="page-narrow" style="max-width:420px">
      <form method="post" action={`/account/login?next=${encodeURIComponent(next)}`} class="card">
        <div class="field"><label for="email-2">{t('Email')}</label><input id="email-2" type="email" name="email" required autocomplete="email" /></div>
        <div class="field">
          <div class="spread"><label for="login-password">{t('Password')}</label><a href="/account/reset" style="font-size:13px">{t('Forgot password?')}</a></div>
          <input id="login-password" type="password" name="password" required autocomplete="current-password" />
        </div>
        {botCheck ? <div class="cf-turnstile" data-sitekey={c.env.PUBLIC_TURNSTILE_SITE_KEY} data-theme="dark" style="margin-bottom:12px"></div> : null}
        <button class="btn btn-primary btn-lg btn-block" type="submit">{t('Sign in')}</button>
        <p class="hint" style="text-align:center;margin:12px 0 0"><a href={`/account/login/email?next=${encodeURIComponent(next)}`}>{t('Email me a sign-in code instead')}</a></p>
      </form>
      <p class="muted" style="text-align:center;margin-top:14px">{t('New here?')} <a href="/account/register">{t('Create an account')}</a></p>
    </div>
  ), { intro: t('Your orders, parcel tracking and saved shipping details.') });
});

acc.post('/account/login', async (c) => {
  const f = await c.req.parseBody();
  const email = str(f.email, 254).toLowerCase();
  const password = typeof f.password === 'string' ? f.password.slice(0, 200) : '';
  const next = safeNext(c.req.query('next'));
  if (await tooManyAttempts(c, 'cust', email)) {
    flash(c, 'err', t('Too many attempts. Wait 15 minutes or reset your password.'));
    return c.redirect('/account/login', 303);
  }
  if (await botCheckNeeded(c, 'cust', email) && !(await verifyTurnstile(c, f['cf-turnstile-response'] as string))) {
    flash(c, 'err', t('Please complete the bot check and try again.'));
    return c.redirect(`/account/login?next=${encodeURIComponent(next)}`, 303);
  }
  const cu = await c.env.DB.prepare('SELECT * FROM cms_customers WHERE email = ?').bind(await eidx(email)).first<Customer>();
  const ok = await verifyPassword(password, cu?.password_hash ?? DUMMY_HASH, c.env.PASSWORD_PEPPER);
  if (!cu || !ok) {
    await recordFailure(c, 'cust', email);
    flash(c, 'err', t('Wrong email or password.'));
    return c.redirect(`/account/login?next=${encodeURIComponent(next)}`, 303);
  }
  await clearFailures(c, 'cust', email);
  if (needsRehash(cu.password_hash, c.env.PASSWORD_PEPPER)) {
    await c.env.DB.prepare('UPDATE cms_customers SET password_hash = ? WHERE id = ?').bind(await hashPassword(password, c.env.PASSWORD_PEPPER), cu.id).run();
  }
  if (await hasTotp(c.env.DB, cu.id, 'customer')) {
    // Password was right; the code from their authenticator app is still required.
    setPendingCust2fa(c, await issueToken(c.env.DB, 'cust_2fa', cu.id, 5 * 60_000));
    return c.redirect(`/account/login/code?next=${encodeURIComponent(next)}`, 303);
  }
  await startSession(c, 'customer', cu.id);
  return c.redirect(next, 303);
});

// ── Sign in with an emailed code (like Shopify's customer accounts) ─────
// The code is 6 digits, works once, for 10 minutes, only in the browser that asked for it (a random cookie; the code is
// stored hashed with it), and only 6 wrong tries per code. The request looks and works the same for unknown addresses.
// Two-step sign-in still applies: with an authenticator app, the app code is asked next.
const CODE_TTL = 10 * 60_000;
const codeCookie = (c: Context<AppEnv>) => (secure(c) ? '__Secure-bp_login_code' : 'bp_login_code');
function sixDigits(): string {
  const a = new Uint32Array(1);
  do crypto.getRandomValues(a); while (a[0] >= 4_294_000_000); // no modulo bias
  return String(a[0] % 1_000_000).padStart(6, '0');
}

acc.get('/account/login/email', async (c) => {
  if (c.var.customer) return c.redirect('/account');
  const next = safeNext(c.req.query('next'));
  return page(c, t('Sign in with a code'), (
    <div class="page-narrow" style="max-width:420px">
      <form method="post" action={`/account/login/email?next=${encodeURIComponent(next)}`} class="card">
        <div class="field"><label for="email-otp">{t('Email')}</label><input id="email-otp" type="email" name="email" required autocomplete="email" /></div>
        {c.env.PUBLIC_TURNSTILE_SITE_KEY ? <div class="cf-turnstile" data-sitekey={c.env.PUBLIC_TURNSTILE_SITE_KEY} data-theme="dark" style="margin-bottom:12px"></div> : null}
        <button class="btn btn-primary btn-lg btn-block" type="submit">{t('Email me a code')}</button>
        <p class="hint" style="text-align:center;margin:12px 0 0"><a href={`/account/login?next=${encodeURIComponent(next)}`}>{t('Sign in with your password')}</a></p>
      </form>
    </div>
  ), { intro: t('No password needed: we email you a 6-digit code.') });
});

acc.post('/account/login/email', async (c) => {
  const f = await c.req.parseBody();
  const email = str(f.email, 254).toLowerCase();
  const next = safeNext(c.req.query('next'));
  if (!(await verifyTurnstile(c, f['cf-turnstile-response'] as string))) {
    flash(c, 'err', t('Bot check failed — try again.'));
    return c.redirect(`/account/login/email?next=${encodeURIComponent(next)}`, 303);
  }
  if (!isEmail(email)) { flash(c, 'err', t('Enter a valid email.')); return c.redirect(`/account/login/email?next=${encodeURIComponent(next)}`, 303); }
  if (await tooManyAttempts(c, 'custcodereq', email)) {
    flash(c, 'err', t('Too many codes asked for. Wait 15 minutes.'));
    return c.redirect(`/account/login/email?next=${encodeURIComponent(next)}`, 303);
  }
  await recordFailure(c, 'custcodereq', email); // counts towards the request throttle: 6 codes per 15 minutes
  const cu = await c.env.DB.prepare('SELECT id FROM cms_customers WHERE email = ?').bind(await eidx(email)).first<{ id: string }>();
  // Same work either way: a row is written for unknown addresses too, with a subject nothing can sign in as.
  const token = randomToken(32);
  const code = sixDigits();
  await c.env.DB.prepare('INSERT INTO cms_tokens(token_hash, kind, subject, expires_at) VALUES (?,?,?,?)')
    .bind(await sha256Hex(token), 'cust_email_code', `${cu?.id ?? 'none'}|${await sha256Hex(`${token}:${code}`)}`, now() + CODE_TTL).run();
  setCookie(c, codeCookie(c), token, { path: '/account', httpOnly: true, secure: secure(c), sameSite: 'Lax', maxAge: CODE_TTL / 1000 });
  if (cu) {
    const send = sendMail(c.env, { to: email, ...loginCodeEmail(c.var.settings, code) }).catch(() => undefined);
    try { c.executionCtx.waitUntil(send); } catch { await send; }
  }
  return c.redirect(`/account/login/email/code?next=${encodeURIComponent(next)}`, 303);
});

acc.get('/account/login/email/code', async (c) => {
  const next = safeNext(c.req.query('next'));
  if (!(await peekToken(c.env.DB, 'cust_email_code', getCookie(c, codeCookie(c)) ?? ''))) return c.redirect(`/account/login/email?next=${encodeURIComponent(next)}`);
  return page(c, t('Enter your code'), (
    <div class="page-narrow" style="max-width:420px">
      <form method="post" action={`/account/login/email/code?next=${encodeURIComponent(next)}`} class="card" autocomplete="off">
        <p class="muted" style="margin-top:0">{t('If that email has an account, a 6-digit code is on its way. It works for 10 minutes, in this browser.')}</p>
        <div class="field"><label for="email-code">{t('Code')}</label><input id="email-code" type="text" class="mono" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength={7} placeholder="123 456" required /></div>
        <button class="btn btn-primary btn-lg btn-block" type="submit">{t('Sign in')}</button>
        <p class="hint" style="margin-top:12px">{tj('No email? Check spam, or {link}.', { link: <a href={`/account/login/email?next=${encodeURIComponent(next)}`}>{t('ask for a new code')}</a> })}</p>
      </form>
    </div>
  ), { intro: t('Check your inbox.') });
});

acc.post('/account/login/email/code', async (c) => {
  const next = safeNext(c.req.query('next'));
  const back = `/account/login/email/code?next=${encodeURIComponent(next)}`;
  const start = `/account/login/email?next=${encodeURIComponent(next)}`;
  const token = getCookie(c, codeCookie(c)) ?? '';
  const subject = await peekToken(c.env.DB, 'cust_email_code', token);
  if (!subject) { flash(c, 'err', t('That code expired. Ask for a new one.')); return c.redirect(start, 303); }
  const tkey = (await sha256Hex(token)).slice(0, 32);
  if (await tooManyAttempts(c, 'custcode', tkey)) {
    await consumeToken(c.env.DB, 'cust_email_code', token); // burnt: a new code is needed
    flash(c, 'err', t('Too many wrong codes. Ask for a new one.'));
    return c.redirect(start, 303);
  }
  const code = str((await c.req.parseBody()).code, 12).replace(/\s/g, '');
  const [id, hash] = subject.split('|');
  const right = /^\d{6}$/.test(code) && id !== 'none' && timingSafeEqual(await sha256Hex(`${token}:${code}`), hash ?? '');
  if (!right) {
    await recordFailure(c, 'custcode', tkey);
    flash(c, 'err', t('That code is not right. Check the latest email.'));
    return c.redirect(back, 303);
  }
  if ((await consumeToken(c.env.DB, 'cust_email_code', token)) !== subject) { flash(c, 'err', t('That code expired. Ask for a new one.')); return c.redirect(start, 303); }
  deleteCookie(c, codeCookie(c), { path: '/account', secure: secure(c) });
  await clearFailures(c, 'custcode', tkey);
  // Reaching the inbox proves the address.
  await c.env.DB.prepare('UPDATE cms_customers SET email_verified_at = COALESCE(email_verified_at, ?), updated_at = ? WHERE id = ?').bind(now(), now(), id).run();
  if (await hasTotp(c.env.DB, id, 'customer')) {
    setPendingCust2fa(c, await issueToken(c.env.DB, 'cust_2fa', id, 5 * 60_000));
    return c.redirect(`/account/login/code?next=${encodeURIComponent(next)}`, 303);
  }
  await startSession(c, 'customer', id);
  return c.redirect(next, 303);
});

// ── Sign-in step 2: authenticator code or recovery code ──────────────────
acc.get('/account/login/code', async (c) => {
  const id = await peekToken(c.env.DB, 'cust_2fa', getPendingCust2fa(c));
  if (!id || !(await hasTotp(c.env.DB, id, 'customer'))) return c.redirect('/account/login');
  const next = safeNext(c.req.query('next'));
  return page(c, t('Enter your code'), (
    <div class="page-narrow" style="max-width:420px">
      <form method="post" action={`/account/login/code?next=${encodeURIComponent(next)}`} class="card" autocomplete="off">
        <p class="muted" style="margin-top:0">{t('Your password was correct. Open your authenticator app and type the 6-digit code.')}</p>
        <div class="field"><label for="code-2">{t('6-digit code')}</label><input id="code-2" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength={20} required autofocus /></div>
        <button class="btn btn-primary btn-lg btn-block" type="submit">{t('Continue')}</button>
        <p class="hint" style="margin-top:12px">{tj('Lost your phone? Type one of your recovery codes instead (like {example}). Each works once.', { example: <span class="mono">abcde-fghij</span> })}</p>
        <p class="hint"><a href="/account/login">{t('Start over')}</a></p>
      </form>
    </div>
  ), { intro: t('One more step to sign in.') });
});

acc.post('/account/login/code', async (c) => {
  const next = safeNext(c.req.query('next'));
  const token = getPendingCust2fa(c);
  const id = await peekToken(c.env.DB, 'cust_2fa', token);
  if (!id) { flash(c, 'err', t('Sign-in expired. Start over.')); return c.redirect('/account/login', 303); }
  const back = `/account/login/code?next=${encodeURIComponent(next)}`;
  if (await tooManyAttempts(c, 'cust2fa', id)) { flash(c, 'err', t('Too many attempts. Wait 15 minutes.')); return c.redirect(back, 303); }
  const code = str((await c.req.parseBody()).code, 20);
  const isCode = /^\d{3}\s?\d{3}$/.test(code.trim());
  const ok = isCode
    ? await verifyTotpLogin(c.env.DB, c.env.PASSWORD_PEPPER ?? '', id, code, 'customer')
    : await useRecoveryCode(c.env.DB, id, code, 'customer');
  if (!ok) {
    await recordFailure(c, 'cust2fa', id);
    flash(c, 'err', t('That code was not accepted.'));
    return c.redirect(back, 303);
  }
  if ((await consumeToken(c.env.DB, 'cust_2fa', token)) !== id) { flash(c, 'err', t('Sign-in expired. Start over.')); return c.redirect('/account/login', 303); }
  clearPendingCust2fa(c);
  await clearFailures(c, 'cust2fa', id);
  await startSession(c, 'customer', id);
  if (!isCode) flash(c, 'ok', t('Signed in with a recovery code. {n} left: make new ones in Profile & security.', { n: await recoveryLeft(c.env.DB, id, 'customer') }));
  return c.redirect(next, 303);
});

acc.post('/account/logout', async (c) => {
  await endSession(c, 'customer');
  return c.redirect('/', 303);
});

// ── Email verification ───────────────────────────────────────────────────
/**
 * The link proves the inbox, but not that the person clicking it created the
 * account: anyone can register someone else's email with a password they
 * know (account pre-hijacking). So the link only confirms the email for the
 * person who knows the account's password: the one already signed in, or
 * whoever types it here. Someone who didn't sign up can't, and can use
 * "Forgot password" instead, which proves the inbox and replaces the password.
 */
async function confirmEmail(c: Context<AppEnv>, token: string, id: string) {
  if ((await consumeToken(c.env.DB, 'verify', token)) !== id) return false;
  const cu = await c.env.DB.prepare('SELECT id, email FROM cms_customers WHERE id = ?').bind(id).first<{ id: string; email: string }>();
  if (!cu) return false;
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE cms_customers SET email_verified_at = COALESCE(email_verified_at, ?), updated_at = ? WHERE id = ?').bind(now(), now(), id),
    // Proven address → a pending newsletter signup can be confirmed too.
    c.env.DB.prepare("UPDATE cms_subscribers SET status = 'subscribed', suppressed = NULL, confirmed_at = ?, updated_at = ? WHERE email = ? AND status = 'pending'").bind(now(), now(), cu.email),
  ]);
  // With two-step sign-in on, the password alone must not open a session: they sign in normally, with their code.
  if (c.var.customer?.id !== id && !(await hasTotp(c.env.DB, id, 'customer'))) await startSession(c, 'customer', id);
  flash(c, 'ok', t('Email confirmed — orders placed with this email now show in your account.'));
  return true;
}

const verifyExpired = (c: Context<AppEnv>) => {
  flash(c, 'err', t('That confirmation link is invalid or expired.'));
  return c.redirect('/account', 303);
};

acc.get('/account/verify', async (c) => {
  const token = c.req.query('t') || '';
  const id = await peekToken(c.env.DB, 'verify', token);
  if (!id) return verifyExpired(c);
  if (c.var.customer?.id === id) {
    if (!(await confirmEmail(c, token, id))) return verifyExpired(c);
    return c.redirect('/account', 303);
  }
  // Mail scanners open links too; nothing is used up until the form is sent.
  return page(c, t('Confirm your email'), (
    <div class="page-narrow" style="max-width:420px">
      <form method="post" action="/account/verify" class="card">
        <input type="hidden" name="t" value={token} />
        <div class="field"><label for="password-2">{t('Password')}</label><input id="password-2" type="password" name="password" required autocomplete="current-password" /><span class="hint">{t('The one you chose when you signed up.')}</span></div>
        <button class="btn btn-primary btn-block" type="submit">{t('Confirm email')}</button>
        <p class="hint" style="margin-top:12px">{tj('Didn\'t create an account? You can ignore the email. If it\'s your address and you want an account, {link} instead.', { link: <a href="/account/reset">{t('reset the password')}</a> })}</p>
      </form>
    </div>
  ), { intro: t('Enter your password to confirm this email address.') });
});

acc.post('/account/verify', async (c) => {
  const f = await c.req.parseBody();
  const token = typeof f.t === 'string' ? f.t.slice(0, 100) : '';
  const password = typeof f.password === 'string' ? f.password.slice(0, 200) : '';
  const id = await peekToken(c.env.DB, 'verify', token);
  if (!id) return verifyExpired(c);
  const back = () => c.redirect(`/account/verify?t=${encodeURIComponent(token)}`, 303);
  if (await tooManyAttempts(c, 'verify', id)) { flash(c, 'err', t('Too many attempts. Wait 15 minutes or reset your password.')); return back(); }
  const cu = await c.env.DB.prepare('SELECT password_hash FROM cms_customers WHERE id = ?').bind(id).first<{ password_hash: string }>();
  if (!(await verifyPassword(password, cu?.password_hash ?? DUMMY_HASH, c.env.PASSWORD_PEPPER)) || !cu) {
    await recordFailure(c, 'verify', id);
    flash(c, 'err', t('That password is not right for this account.'));
    return back();
  }
  await clearFailures(c, 'verify', id);
  if (!(await confirmEmail(c, token, id))) return verifyExpired(c);
  return c.redirect('/account', 303);
});

acc.post('/account/verify/resend', requireCustomer, async (c) => {
  const cu = c.var.customer!;
  if (!cu.email_verified_at) {
    const recent = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM cms_tokens WHERE kind = 'verify' AND subject = ? AND expires_at > ?")
      .bind(cu.id, now() + 47 * 3600_000).first<{ n: number }>();
    if (!recent?.n && !(await sendVerification(c, cu))) {
      flash(c, 'err', t(MAIL_DOWN));
      return c.redirect('/account', 303);
    }
  }
  flash(c, 'ok', t('Confirmation link sent (check spam too).'));
  return c.redirect('/account', 303);
});

// ── Password reset ───────────────────────────────────────────────────────
acc.get('/account/reset', (c) =>
  page(c, t('Reset password'), (
    <div class="page-narrow" style="max-width:420px">
      <form method="post" action="/account/reset" class="card">
        <div class="field"><label for="email-3">{t('Email')}</label><input id="email-3" type="email" name="email" required autocomplete="email" /></div>
        {c.env.PUBLIC_TURNSTILE_SITE_KEY ? <div class="cf-turnstile" data-sitekey={c.env.PUBLIC_TURNSTILE_SITE_KEY} data-theme="dark" style="margin-bottom:12px"></div> : null}
        <button class="btn btn-primary btn-block" type="submit">{t('Send reset link')}</button>
      </form>
    </div>
  ), { intro: t('We’ll email you a link to choose a new password.') }),
);

acc.post('/account/reset', async (c) => {
  const f = await c.req.parseBody();
  const email = str(f.email, 254).toLowerCase();
  if (!(await verifyTurnstile(c, f['cf-turnstile-response'] as string))) {
    flash(c, 'err', t('Bot check failed — try again.'));
    return c.redirect('/account/reset', 303);
  }
  if (isEmail(email) && !(await tooManyAttempts(c, 'reset', email))) {
    await recordFailure(c, 'reset', email); // counts towards the reset throttle
    const cu = await c.env.DB.prepare('SELECT id FROM cms_customers WHERE email = ?').bind(await eidx(email)).first<{ id: string }>();
    // Same work and same time either way: a token row is written for unknown addresses too (kind that nothing accepts),
    // and the mail is sent after the response, so the reply does not tell registered from unknown.
    const token = await issueToken(c.env.DB, cu ? 'reset' : 'reset_noop', cu?.id ?? 'none', 3600_000);
    if (cu) {
      const send = sendMail(c.env, { to: email, ...resetEmail(c.var.settings, publicUrl(c, `/account/reset/${token}`)) }).catch(() => undefined);
      try { c.executionCtx.waitUntil(send); } catch { await send; }
    }
  }
  flash(c, 'ok', t('If that email has an account, a reset link is on its way.'));
  return c.redirect('/account/login', 303);
});

acc.get('/account/reset/:token', async (c) => {
  const token = c.req.param('token');
  if (!(await peekToken(c.env.DB, 'reset', token))) {
    flash(c, 'err', t('That reset link is invalid or expired.'));
    return c.redirect('/account/reset', 303);
  }
  return page(c, t('Choose a new password'), (
    <div class="page-narrow" style="max-width:420px">
      <form method="post" action={`/account/reset/${token}`} class="card">
        <div class="field"><label for="new-password">{t('New password')}</label><input id="new-password" type="password" name="password" required minlength={10} autocomplete="new-password" /></div>
        <button class="btn btn-primary btn-block" type="submit">{t('Save password')}</button>
      </form>
    </div>
  ));
});

acc.post('/account/reset/:token', async (c) => {
  const f = await c.req.parseBody();
  const password = typeof f.password === 'string' ? f.password : '';
  const token = c.req.param('token');
  if (password.length < 10 || password.length > 200) {
    flash(c, 'err', t('Password must be at least 10 characters.'));
    return c.redirect(`/account/reset/${token}`, 303);
  }
  if (await passwordBreached(c, password)) { flash(c, 'err', t(BREACHED_MESSAGE)); return c.redirect(`/account/reset/${token}`, 303); }
  const id = await consumeToken(c.env.DB, 'reset', token);
  if (!id) { flash(c, 'err', t('That reset link is invalid or expired.')); return c.redirect('/account/reset', 303); }
  // Receiving the reset email proves the address, so it also verifies it.
  await c.env.DB.prepare('UPDATE cms_customers SET password_hash = ?, email_verified_at = COALESCE(email_verified_at, ?), updated_at = ? WHERE id = ?')
    .bind(await hashPassword(password, c.env.PASSWORD_PEPPER), now(), now(), id).run();
  await revokeAllSessions(c.env.DB, 'customer', id);
  // Reaching the inbox is not the second factor: with two-step sign-in on, sign in again with the new password and a code.
  if (await hasTotp(c.env.DB, id, 'customer')) {
    flash(c, 'ok', t('Password updated. Sign in with your new password and a code from your authenticator app.'));
    return c.redirect('/account/login', 303);
  }
  await startSession(c, 'customer', id);
  flash(c, 'ok', t('Password updated. You are signed in.'));
  return c.redirect('/account', 303);
});

/** Lines of an earlier order that can still be bought: product live, variant exists, in stock. The cart re-checks everything and the server re-prices at checkout. */
async function buyAgainLines(db: D1Database, orderId: string) {
  const [lines, products, stock, backorder] = await Promise.all([getLines(db, orderId), loadProducts(db, { status: 'active' }), readAllStock(db), readBackorderDates(db)]);
  const live = new Set(products.flatMap((p) => (p.variants.length ? p.variants.map((v) => v.key) : [p.slug])));
  /** `max`: the most of the item one order takes, over all its lines. */
  const add: { slug: string; quantity: number; max: number; addons?: Picks }[] = [];
  let skipped = 0;
  for (const l of lines) {
    const onBackorder = backorder[l.slug] >= today();
    const left = stock[l.slug];
    if (!live.has(l.slug)) { skipped++; continue; }
    // The same add-ons again, each set as its own cart line. Left out when one is gone, or what was typed was erased.
    const p = products.find((x) => x.slug === splitKey(l.slug).slug)!;
    // As many as before, brought to what the item's minimum, case size and stock allow now.
    const rule = quantityRule(p);
    let room = fitQuantity(rule, l.quantity, onBackorder ? null : left ?? null);
    if (!room) { skipped++; continue; }
    const sets = againAddons(l);
    if (!sets || sets.some((x) => !resolvePicks(p, x.picks).ok)) { skipped++; continue; }
    // What a full case adds goes to pieces without extras when the product sells them so, not to one more "ANNA".
    const more = Math.max(0, room - l.quantity);
    if (more && !sets.some((x) => !Object.keys(x.picks).length) && resolvePicks(p, {}).ok) sets.push({ units: 0, picks: {} });
    const extra = more ? Math.max(0, sets.findIndex((x) => !Object.keys(x.picks).length)) : -1;
    for (const [i, x] of sets.entries()) {
      const quantity = Math.min(x.units + (i === extra ? more : 0), room);
      if (quantity > 0) add.push({ slug: l.slug, quantity, max: rule.max, ...(Object.keys(x.picks).length ? { addons: x.picks } : {}) });
      room -= quantity;
    }
  }
  return { add, skipped };
}

// ── Orders (matched by verified email) ───────────────────────────────────
// By email, plus orders whose email was erased after delivery but were linked
// to this account first (cms_order_meta.customer_id).
const ORDERS_PER_PAGE = 20;
const OPEN_SQL = "(o.status IN ('reserved','awaiting_payment','paid') OR (o.status = 'shipped' AND m.delivered_at IS NULL))";
const ORDER_FILTERS: [key: string, label: string, sql: string][] = [
  ['all', 'All', '1=1'],
  ['open', 'In progress', OPEN_SQL],
  ['done', 'Delivered & closed', `NOT ${OPEN_SQL}`],
];
const myOrders = async (db: D1Database, cu: Customer, filter: string, page: number) => {
  const f = ORDER_FILTERS.find((x) => x[0] === filter) ?? ORDER_FILTERS[0];
  const { results } = await db.prepare(
    `${ORDER_SELECT} WHERE (o.buyer_email_idx = ?1 OR m.customer_id = ?2) AND ${f[2]} ORDER BY o.created_at DESC LIMIT ?3 OFFSET ?4`,
  ).bind(cu.email_key, cu.id, ORDERS_PER_PAGE + 1, (page - 1) * ORDERS_PER_PAGE).all<OrderView>();
  return { filter: f[0], hasNext: results.length > ORDERS_PER_PAGE, results: await openOrders(results.slice(0, ORDERS_PER_PAGE)) };
};
const ownsOrder = (o: OrderView, cu: Customer) =>
  !!cu.email_verified_at && (o.buyer_email.toLowerCase() === cu.email.toLowerCase() || o.customer_id === cu.id);
/** Their own order, or one placed for the company they manage (lib/companies.ts). */
const mayOpen = (c: Context<AppEnv>, o: OrderView) => {
  const m = c.var.company;
  return ownsOrder(o, c.var.customer!) || (m?.role === 'manager' && !!o.company_id && o.company_id === m.company.id);
};

acc.get('/account', requireCustomer, async (c) => {
  const cu = c.var.customer!;
  const pg = Math.max(1, parseInt(c.req.query('page') || '1', 10) || 1);
  const list = cu.email_verified_at ? await myOrders(c.env.DB, cu, c.req.query('show') || 'all', pg) : { filter: 'all', hasNext: false, results: [] as OrderView[] };
  const orders = list.results;
  const base = `/account${list.filter === 'all' ? '' : `?show=${list.filter}`}`;
  const sep = base.includes('?') ? '&' : '?';
  return page(c, t('My account'), (
    <AccountShell active="orders" c={c}>
      <h1 style="margin-bottom:14px">{t('Orders')}</h1>
      {cu.email_verified_at ? (
        <nav aria-label={t('Filter orders')} style="display:flex;gap:8px;margin-bottom:12px;flex-wrap:wrap">
          {ORDER_FILTERS.map((f) => <a class="btn" href={f[0] === 'all' ? '/account' : `/account?show=${f[0]}`} aria-current={f[0] === list.filter ? 'page' : undefined} style={f[0] === list.filter ? 'font-weight:700' : ''}>{t(f[1])}</a>)}
        </nav>
      ) : null}
      {orders.length ? (
        <div class="card card-flush">
          <table class="tbl">
            <thead><tr><th>{t('Order')}</th><th>{t('Date')}</th><th>{t('Payment')}</th><th>{t('Delivery')}</th><th class="num">{t('Total')}</th></tr></thead>
            <tbody>
              {orders.map((o) => (
                <tr>
                  <td><a class="strong mono" href={`/account/orders/${o.id}`}>{o.id}</a></td>
                  <td class="nowrap">{fmtDate(o.created_ms, false)}</td>
                  <td><PayBadge o={o} /></td>
                  <td>{(o.status === 'paid' || o.status === 'shipped') ? <FulBadge o={o} /> : <span class="subtle">—</span>}</td>
                  <td class="num">{moneyOn(o, invoiceTotal(o))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div class="card empty"><b>{cu.email_verified_at ? (list.filter === 'all' && pg === 1 ? t('No orders yet') : t('No orders here')) : t('Confirm your email to see orders')}</b><a href="/shop">{t('Browse the shop →')}</a></div>
      )}
      {pg > 1 || list.hasNext ? (
        <div class="pager" style="display:flex;gap:8px;margin-top:12px">
          {pg > 1 ? <a class="btn" href={`${base}${sep}page=${pg - 1}`}>{t('← Newer')}</a> : null}
          {list.hasNext ? <a class="btn" href={`${base}${sep}page=${pg + 1}`}>{t('Older →')}</a> : null}
        </div>
      ) : null}
    </AccountShell>
  ), { heading: t('My account') });
});

acc.get('/account/orders/:id', requireCustomer, async (c) => {
  const cu = c.var.customer!;
  let o = await getOrder(c.env.DB, c.req.param('id'));
  if (!o || !mayOpen(c, o)) return c.notFound();
  o = await refreshFromBtcpay(c.env, c.var.settings, o);
  const extra = await orderChange(c, o.id);
  o = (await getOrder(c.env.DB, o.id))!;
  o = await maybeRefreshTracking(c.env, o);
  const again = await buyAgainLines(c.env.DB, o.id);
  // In the currency the order was placed in (core/market.ts).
  const lines = await getLines(c.env.DB, o.id);
  return inMoney(moneyOfLines(o, lines), async () => page(c, t('Order {id}', { id: o!.id }), (
    <AccountShell active="orders" c={c}>
      <a href={ownsOrder(o, cu) ? '/account' : '/account/company'} class="muted">{t('← All orders')}</a>
      {again.add.length ? (
        <div style="margin-top:10px">
          <button class="btn" type="button" data-buy-again={JSON.stringify(again.add)}>{t('Buy again')}</button>
          {again.skipped ? <span class="muted" style="margin-left:10px">{again.skipped === 1 ? t('1 item is no longer available and will be left out.') : t('{n} items are no longer available and will be left out.', { n: again.skipped })}</span> : null}
        </div>
      ) : null}
      <div style="margin-top:10px"><OrderStatusView say={await answerWords(c.env.DB, o.buyer_answers)} o={o} lines={await linesIn(c.env.DB, lines, contentLang(), !contentShowsMachine())} s={c.var.settings} parcels={await listShipments(c.env.DB, o.id)} digital={await digitalBlock(c.env, o.id, 'owner')} reviewLinks={await orderReviewLinks(c, o)} pickup={await pickupFor(c.env.DB, o)} exchange={await exchangeLinks(c.env.DB, o.id)} change={extra.change} owed={owedCents(o, refundedCents(await listRefunds(c.env.DB, o.id)))} payRest={extra.payRest} full /></div>
      {o.status === 'shipped' && o.delivery !== 'digital' && (o.shipping_kind !== 'pickup' || o.delivered_at) ? await ReturnRequest(c, o.id, creditOn(c.var.settings) || !!o.tender_cents) : null}
    </AccountShell>
  ), { heading: t('My account') }));
});

// ── Return requests (Shopify customer accounts: "Request return" on the order) ──
// The shopper asks; staff decide, record the return and refund in the admin. One open request per order.
const REQUEST_REASONS: [string, string][] = [['damaged', 'It arrived damaged'], ['wrong_item', 'I received the wrong item'], ['not_as_described', 'It is not as described'], ['changed_mind', 'I changed my mind'], ['other', 'Something else']];

async function ReturnRequest(c: Context<AppEnv>, orderId: string, credit: boolean) {
  const open = await c.env.DB.prepare("SELECT want, created_at FROM return_requests WHERE order_id = ?1 AND status = 'open'").bind(orderId).first<{ want: string; created_at: number }>();
  if (open) return <div class="card" style="margin-top:16px"><h2 style="margin-top:0">{open.want === 'exchange' ? t('Exchange requested') : t('Return requested')}</h2><p class="muted m-0">{t('You asked on {date}. The shop will reply by email.', { date: fmtDate(open.created_at, false) })}</p></div>;
  return (
    <details class="card" style="margin-top:16px">
      <summary class="fw-6" style="cursor:pointer">{t('Request a return')}</summary>
      <form method="post" action={`/account/orders/${orderId}/return`} style="margin-top:12px">
        <div class="field"><label for="rr-reason">{t('Reason')}</label><select id="rr-reason" name="reason" required>{REQUEST_REASONS.map(([v, l]) => <option value={v}>{t(l)}</option>)}</select></div>
        <div class="field"><label for="rr-want">{t('What would you like?')}</label><select id="rr-want" name="want"><option value="refund">{t('A refund')}</option><option value="exchange">{t('An exchange')}</option></select></div>
        <div class="field"><label for="rr-note">{t('Details (optional)')}</label><textarea id="rr-note" name="note" rows={3} maxlength={500}></textarea><p class="hint">{t('For an exchange, say which item, size or colour you want instead.')}</p></div>
        <button class="btn btn-primary" type="submit">{t('Send request')}</button>
        <p class="hint">{credit ? t('The shop reviews it and replies by email. Refunds are paid back in bitcoin or as store credit.') : t('The shop reviews it and replies by email. Refunds are paid back in bitcoin.')}</p>
      </form>
    </details>
  );
}

acc.post('/account/orders/:id/return', requireCustomer, async (c) => {
  const cu = c.var.customer!;
  const o = await getOrder(c.env.DB, c.req.param('id'));
  if (!o || !mayOpen(c, o)) return c.notFound();
  const back = `/account/orders/${o.id}`;
  if (o.status !== 'shipped' || o.delivery === 'digital') { flash(c, 'err', t('A return can be asked for once the order has shipped.')); return c.redirect(back, 303); }
  if (await tooManyAttempts(c, 'returnreq', cu.id)) { flash(c, 'err', t('Too many requests. Try again later.')); return c.redirect(back, 303); }
  const f = await c.req.parseBody();
  const reason = REQUEST_REASONS.find(([v]) => v === f.reason)?.[0];
  if (!reason) { flash(c, 'err', t('Pick a reason.')); return c.redirect(back, 303); }
  const note = str(f.note, 500);
  const want = f.want === 'exchange' ? 'exchange' : 'refund';
  await recordFailure(c, 'returnreq', cu.id);
  const r = await c.env.DB.prepare(
    "INSERT INTO return_requests(order_id, customer_id, reason, note, created_at, want) SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE NOT EXISTS (SELECT 1 FROM return_requests WHERE order_id = ?1 AND status = 'open')",
  ).bind(o.id, cu.id, reason, note, now(), want).run();
  if (r.meta.changes) {
    await addEvent(c.env.DB, o.id, 'return', `The buyer asked for ${want === 'exchange' ? 'an exchange' : 'a return'}: ${REQUEST_REASONS.find(([v]) => v === reason)![1].toLowerCase()}`);
    await queueRules(c.env.DB, 'return.requested', o.id);
    try { await notifyOwner(c.env, { title: `↩️ ${want === 'exchange' ? 'Exchange' : 'Return'} requested: ${o.id}`, body: REQUEST_REASONS.find(([v]) => v === reason)![1] }, { ctx: c.executionCtx }); } catch { /* no ctx in tests */ }
  }
  flash(c, 'ok', t('Return requested. The shop will reply by email.'));
  return c.redirect(back, 303);
});

/** A change of items waiting for the buyer's payment (lib/orderEdits.ts), its invoice re-read first. */
async function orderChange(c: Context<AppEnv>, orderId: string) {
  await refreshChange(c.env, c.var.settings, orderId);
  const o = await getOrder(c.env.DB, orderId);
  if (!o || !owes(o)) return { change: await changeView(c.env.DB, orderId), payRest: null };
  await refreshBalance(c.env, c.var.settings, orderId);
  // The order page's own signed address (lib/orders.ts orderLink), so it works for guests and accounts alike.
  return { change: null, payRest: `/account/order/${orderId}/pay-rest?t=${await orderToken(c.env, orderId)}` };
}

/** Signed review links for a delivered order, while reviews are on (lib/reviews.ts). */
const orderReviewLinks = async (c: Context<AppEnv>, o: { id: string; status: string; delivered_at: number | null }) =>
  reviewsOn(c.var.settings) && o.status === 'shipped' && o.delivered_at ? reviewLinks(c.env, o.id) : [];

/** A file of a paid digital product: signed per order and file, checked on every request (lib/digital.ts). */
acc.get('/download/:order/:file', serveDownload);

/** Guest status page: linked from emails and BTCPay's "return to store". */
acc.get('/account/order/:id', async (c) => {
  const id = c.req.param('id');
  if (!(await checkOrderToken(c.env, id, c.req.query('t')))) return c.notFound();
  let o = await getOrder(c.env.DB, id);
  if (!o) return c.notFound();
  o = await refreshFromBtcpay(c.env, c.var.settings, o);
  const extra = await orderChange(c, o.id);
  o = (await getOrder(c.env.DB, o.id))!;
  o = await maybeRefreshTracking(c.env, o);
  // The address holds the order's token: never sent to another site. This site's own form (Pay the rest) needs its
  // Origin, which 'no-referrer' takes away.
  c.header('referrer-policy', 'same-origin');
  const cu = c.var.customer;
  // In the currency the order was placed in (core/market.ts).
  const lines = await getLines(c.env.DB, o.id);
  return inMoney(moneyOfLines(o, lines), async () => page(c, t('Order {id}', { id: o!.id }), (
    <div class="page">
      <OrderStatusView say={await answerWords(c.env.DB, o.buyer_answers)} o={o} lines={await linesIn(c.env.DB, lines, contentLang(), !contentShowsMachine())} s={c.var.settings} parcels={await listShipments(c.env.DB, o.id)} digital={await digitalBlock(c.env, o.id, 'guest')} reviewLinks={await orderReviewLinks(c, o)} pickup={await pickupFor(c.env.DB, o)} exchange={await exchangeLinks(c.env.DB, o.id)} change={extra.change} owed={owedCents(o, refundedCents(await listRefunds(c.env.DB, o.id)))} payRest={extra.payRest} />
      {!cu && !o.pii_erased_at ? (
        <div class="card" style="margin-top:16px">
          <div class="spread">
            <div><h2>{t('Follow all your orders in one place')}</h2><div class="muted">{t('Create an account with the email you ordered with to see order history and save your shipping details.')}</div></div>
            <a class="btn" href="/account/register">{t('Create account')}</a>
          </div>
        </div>
      ) : null}
    </div>
  ), { heading: t('Order status'), intro: t('Bookmark this page — it updates as your order moves.') }));
});

/** The rest of a pre-order paid with a deposit (lib/balances.ts): straight to the payment page. The link's token says whose order it is. */
/** Opened again later (a reload, the back button): the order page says where things are. */
acc.get('/account/order/:id/pay-rest', async (c) => {
  const id = c.req.param('id');
  return (await checkOrderToken(c.env, id, c.req.query('t'))) ? c.redirect(await orderLink(c.env, id), 303) : c.notFound();
});
acc.post('/account/order/:id/pay-rest', async (c) => {
  const id = c.req.param('id');
  if (!(await checkOrderToken(c.env, id, c.req.query('t')))) return c.notFound();
  const o = await getOrder(c.env.DB, id);
  if (!o) return c.notFound();
  const r = await payBalance(c.env, c.var.settings, o);
  if (r.ok) {
    // A page that goes on by itself, not a redirect: a form may only lead to this site (lib/csp.ts, form-action), and a
    // redirect to the payment app counts as the form's.
    c.header('refresh', `0; url=${r.url}`);
    c.header('referrer-policy', 'no-referrer');
    const title = onTerms(o) ? t('Pay order {id}', { id }) : t('Pay the rest');
    return page(c, title, <div class="page-narrow card empty"><a class="btn btn-primary btn-lg" href={r.url} rel="noreferrer">{t('Continue to the payment page')}</a></div>, { heading: title, intro: onTerms(o) ? undefined : t('Order {id}', { id }) });
  }
  const said = {
    nothing: ['ok', t('Nothing is left to pay on this order.')], processing: ['ok', t('We’ve seen your payment. It counts once the Bitcoin network confirms it.')],
    held: ['ok', t('The shop has to confirm this payment first. We’ll email you the link when it does.')], busy: ['err', t('Your invoice is being made. Try again in a few seconds.')],
    app: ['err', t('The payment page can’t be opened right now. Try again in a few minutes, or write to {email}.', { email: c.var.settings.contact_email })],
  }[r.why] as ['ok' | 'err', string];
  flash(c, said[0], said[1]);
  return c.redirect(await orderLink(c.env, id), 303);
});

// ── Addresses ────────────────────────────────────────────────────────────
export const AddressForm = (p: { a?: Partial<Address> & { label?: string }; action: string; submit: string; /** Asks for a name for the address, like "Warehouse". */ label?: boolean }) => {
  const a = p.a ?? {};
  return (
    <form method="post" action={p.action} class="card">
      {p.label ? <div class="field"><label for="addr-label">{t('Name of this address (optional)')}</label><input id="addr-label" type="text" name="label" maxlength={80} value={a.label ?? ''} placeholder={t('e.g. Warehouse')} autocomplete="off" /></div> : null}
      <div class="row">
        <div class="field"><label for="full-name">{t('Full name')}</label><input id="full-name" type="text" name="name" required maxlength={200} value={a.name ?? ''} autocomplete="name" /></div>
        {PHONE_POLICY !== 'off' ? <div class="field"><label for="phone">{PHONE_POLICY === 'optional' ? t('Phone (optional)') : t('Phone')}</label><input id="phone" type="tel" name="phone" required={PHONE_POLICY === 'required'} maxlength={40} value={a.phone ?? ''} placeholder="+380…" autocomplete="tel" /></div> : null}
      </div>
      <div class="field">
        <label>{t('Street address')} <span class="subtle">{t('— or carrier branch / parcel locker')}</span></label>
        <input type="text" name="address" required maxlength={300} value={a.address ?? ''} autocomplete="street-address" placeholder={t('e.g. Bahnhofstrasse 1, or pickup point №12')} />
      </div>
      <div class="row3">
        <div class="field"><label for="city">{t('City')}</label><input id="city" type="text" name="city" required maxlength={80} value={a.city ?? ''} autocomplete="address-level2" /></div>
        <div class="field"><label for="postal-code">{t('Postal code')}</label><input id="postal-code" type="text" name="postal_code" required maxlength={20} value={a.postal_code ?? ''} autocomplete="postal-code" /></div>
        <div class="field"><label for="country">{t('Country')}</label><input id="country" type="text" name="country" required maxlength={80} value={a.country ?? DEFAULT_COUNTRY} autocomplete="country-name" /></div>
      </div>
      <label class="check" style="margin-bottom:14px"><input type="checkbox" name="is_default" value="1" checked={!!a.is_default} /> {t('Use at checkout by default')}</label>
      <button class="btn btn-primary" type="submit">{p.submit}</button>
    </form>
  );
};

acc.get('/account/addresses', requireCustomer, async (c) => {
  const cu = c.var.customer!;
  const { results } = await c.env.DB.prepare('SELECT * FROM cms_addresses WHERE customer_id = ? ORDER BY is_default DESC, created_at').bind(cu.id).all<Address>();
  for (const a of results) await openAddress(a);
  const ed = results.find((a) => a.id === c.req.query('edit'));
  const adding = !!c.req.query('new');
  return page(c, t('Addresses'), (
    <AccountShell active="addresses" c={c}>
      <div class="spread" style="margin-bottom:6px"><h1>{t('Shipping details')}</h1>{!adding && !ed ? <a class="btn" href="/account/addresses?new=1">{t('Add address')}</a> : null}</div>
      <p class="muted" style="margin-bottom:14px">{t('Your default address is filled in for you at checkout when you\'re signed in.')}</p>
      {adding ? <div style="margin-bottom:16px"><AddressForm action="/account/addresses" submit={t('Save address')} a={{ is_default: results.length ? 0 : 1, name: `${cu.first_name} ${cu.last_name}`.trim(), phone: cu.phone }} /></div> : null}
      {ed ? <div style="margin-bottom:16px"><AddressForm a={ed} action={`/account/addresses/${ed.id}`} submit={t('Update address')} /></div> : null}
      {results.length ? (
        <div class="addr-grid">
          {results.map((a) => (
            <div class="card">
              {a.is_default ? <div style="margin-bottom:8px"><span class="badge b-accent">{t('Default')}</span></div> : null}
              <AddressBlock a={a} />
              <hr />
              <div class="hstack">
                <a class="btn" href={`/account/addresses?edit=${a.id}`}>{t('Edit')}</a>
                <form class="inline" method="post" action={`/account/addresses/${a.id}/delete`}><button class="btn btn-plain" type="submit">{t('Delete')}</button></form>
              </div>
            </div>
          ))}
        </div>
      ) : !adding ? <div class="card empty"><b>{t('No saved addresses')}</b>{t('Save one and checkout fills it in for you.')}</div> : null}
    </AccountShell>
  ), { heading: t('My account') });
});

async function saveAddress(c: Context<AppEnv>, id: string | null) {
  const cu = c.var.customer!;
  const f = await c.req.parseBody();
  const a = {
    name: str(f.name, 200), phone: PHONE_POLICY === 'off' ? '' : str(f.phone, 40), address: str(f.address, 300),
    city: str(f.city, 80), postal_code: str(f.postal_code, 20), country: str(f.country, 80),
  };
  if (!a.name || (PHONE_POLICY === 'required' && !a.phone) || !a.address || !a.city || !a.postal_code || !a.country) {
    flash(c, 'err', PHONE_POLICY === 'required' ? t('Name, phone, address, city, postal code and country are all required (same as checkout).') : t('Name, address, city, postal code and country are all required (same as checkout).'));
    return c.redirect(id ? `/account/addresses?edit=${id}` : '/account/addresses?new=1', 303);
  }
  const count = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM cms_addresses WHERE customer_id = ?').bind(cu.id).first<{ n: number }>();
  const makeDefault = f.is_default ? 1 : count?.n ? 0 : 1;
  const stmts: D1PreparedStatement[] = [];
  if (makeDefault) stmts.push(c.env.DB.prepare('UPDATE cms_addresses SET is_default = 0 WHERE customer_id = ?').bind(cu.id));
  // Sealed: the plain columns keep '' placeholders (lib/pii.ts).
  if (id) {
    stmts.push(c.env.DB.prepare(
      "UPDATE cms_addresses SET pii=?, name='', phone='', address='', city='', postal_code='', country='', is_default=CASE WHEN ?=1 THEN 1 ELSE is_default END WHERE id=? AND customer_id=?",
    ).bind(await sealAddress(id, a), makeDefault, id, cu.id));
  } else {
    const aid = newId();
    stmts.push(c.env.DB.prepare(
      "INSERT INTO cms_addresses(id, customer_id, name, phone, address, city, postal_code, country, is_default, created_at, pii) VALUES (?,?,'','','','','','',?,?,?)",
    ).bind(aid, cu.id, makeDefault, now(), await sealAddress(aid, a)));
  }
  await c.env.DB.batch(stmts);
  flash(c, 'ok', t('Address saved.'));
  return c.redirect('/account/addresses', 303);
}

acc.post('/account/addresses', requireCustomer, (c) => saveAddress(c, null));
acc.post('/account/addresses/:id', requireCustomer, (c) => saveAddress(c, c.req.param('id')));
acc.post('/account/addresses/:id/delete', requireCustomer, async (c) => {
  await c.env.DB.prepare('DELETE FROM cms_addresses WHERE id = ? AND customer_id = ?').bind(c.req.param('id'), c.var.customer!.id).run();
  flash(c, 'ok', t('Address deleted.'));
  return c.redirect('/account/addresses', 303);
});

// ── Profile & security ───────────────────────────────────────────────────
acc.get('/account/profile', requireCustomer, async (c) => {
  const cu = c.var.customer!;
  const totpOn = await hasTotp(c.env.DB, cu.id, 'customer');
  const codesLeft = totpOn ? await recoveryLeft(c.env.DB, cu.id, 'customer') : 0;
  const credit = await creditBalance(c.env.DB, cu.id);
  return page(c, t('Profile'), (
    <AccountShell active="profile" c={c}>
      <h1 style="margin-bottom:14px">{t('Profile & security')}</h1>
      <form method="post" action="/account/profile" class="card">
        <h2 style="margin-bottom:12px">{t('Details')}</h2>
        <div class="row">
          <div class="field"><label for="first-name-2">{t('First name')}</label><input id="first-name-2" type="text" name="first_name" value={cu.first_name} /></div>
          <div class="field"><label for="last-name-2">{t('Last name')}</label><input id="last-name-2" type="text" name="last_name" value={cu.last_name} /></div>
        </div>
        <div class="row">
          <div class="field"><label for="email-4">{t('Email')}</label><input id="email-4" type="email" value={cu.email} disabled /><span class="hint">{t('Change it in the box below.')}</span></div>
          <div class="field"><label for="phone-2">{t('Phone')}</label><input id="phone-2" type="tel" name="phone" value={cu.phone} /></div>
        </div>
        <button class="btn btn-primary" type="submit">{t('Save')}</button>
      </form>
      <form method="post" action="/account/email" class="card">
        <h2 style="margin-bottom:12px">{t('Change email')}</h2>
        <div class="row">
          <div class="field"><label for="new-email">{t('New email')}</label><input id="new-email" type="email" name="email" required maxlength={254} autocomplete="email" /></div>
          <div class="field"><label for="email-password">{t('Current password')}</label><input id="email-password" type="password" name="current" required autocomplete="current-password" /></div>
        </div>
        <button class="btn" type="submit">{t('Send confirmation link')}</button>
        <span class="hint" style="margin-left:10px">{t('We email a link to the new address; nothing changes until you open it. Your orders and addresses stay with the account.')}</span>
      </form>
      <form method="post" action="/account/password" class="card">
        <h2 style="margin-bottom:12px">{t('Change password')}</h2>
        <div class="row">
          <div class="field"><label for="current-password">{t('Current password')}</label><input id="current-password" type="password" name="current" required autocomplete="current-password" /></div>
          <div class="field"><label for="new-password-2">{t('New password')}</label><input id="new-password-2" type="password" name="password" required minlength={10} autocomplete="new-password" /></div>
        </div>
        <button class="btn" type="submit">{t('Update password')}</button>
        <span class="hint" style="margin-left:10px">{t('Signs you out on other devices.')}</span>
      </form>
      <div class="card">
        <div class="spread" style="margin-bottom:8px">
          <h2 style="margin:0">{t('Two-step sign-in')}</h2>
          {totpOn ? <span class="badge b-ok">{t('On')}</span> : <span class="badge">{t('Off')}</span>}
        </div>
        <p class="muted" style="margin-top:0">{t('Ask for a 6-digit code from an authenticator app (Google Authenticator, 1Password, Authy…) after your password, so a stolen password alone can\'t open your account. Keep your recovery codes safe for a lost phone.')}</p>
        {totpOn ? (
          <>
            <p style="margin-top:0">{codesLeft ? <b>{codesLeft === 1 ? t('1 recovery code left.') : t('{n} recovery codes left.', { n: codesLeft })}</b> : <b>{t('No recovery codes left.')}</b>}</p>
            <form method="post" action="/account/totp/recovery" class="row" style="align-items:flex-end">
              <div class="field"><label for="pw-recovery">{t('Password')}</label><input id="pw-recovery" type="password" name="current" required autocomplete="current-password" /></div>
              <div class="field"><button class="btn" type="submit">{t('Get new recovery codes')}</button></div>
            </form>
            <form method="post" action="/account/totp/disable" class="row" style="align-items:flex-end" data-confirm={t('Turn off two-step sign-in? Your password alone will open the account.')}>
              <div class="field"><label for="pw-off">{t('Password')}</label><input id="pw-off" type="password" name="current" required autocomplete="current-password" /></div>
              <div class="field"><button class="btn btn-critical" type="submit">{t('Turn off')}</button></div>
            </form>
          </>
        ) : <a class="btn" href="/account/totp/setup">{t('Set up an authenticator app')}</a>}
      </div>
      <form method="post" action="/account/data" class="card">
        <h2 style="margin-bottom:12px">{t('Download my data')}</h2>
        <p class="muted" style="margin-top:0">{t('A file with your account details, saved addresses, orders and newsletter status.')}</p>
        <div class="field" style="max-width:320px"><label for="data-password">{t('Current password')}</label><input id="data-password" type="password" name="current" required autocomplete="current-password" /></div>
        <button class="btn" type="submit">{t('Download (JSON)')}</button>
      </form>
      <form method="post" action="/account/delete" class="card" data-confirm={t('Delete your account? Saved addresses are removed and subscriptions are cancelled. Finished orders lose your name, address and email now; orders still on their way keep them until delivery, then they are erased too.')}>
        <h2 style="margin-bottom:6px">{t('Delete account')}</h2>
        <p class="muted">{t('Removes your login, saved addresses and newsletter subscription. Order records we must keep for accounting stay.')}</p>
        {credit > 0 ? <p class="banner">{t('You have {amount} of store credit. Deleting the account gives it up.', { amount: money(credit) })}</p> : null}
        <div class="field" style="max-width:320px"><label for="password-3">{t('Password')}</label><input id="password-3" type="password" name="current" required /></div>
        <button class="btn btn-critical" type="submit">{t('Delete my account')}</button>
      </form>
    </AccountShell>
  ), { heading: t('My account') });
});

acc.post('/account/profile', requireCustomer, async (c) => {
  const f = await c.req.parseBody();
  const cu = c.var.customer!;
  const pii = await sealCustomer(cu.id, { email: cu.email, first_name: str(f.first_name, 60), last_name: str(f.last_name, 60), phone: str(f.phone, 30) });
  await c.env.DB.prepare("UPDATE cms_customers SET pii = ?, first_name = '', last_name = '', phone = '', updated_at = ? WHERE id = ?")
    .bind(pii, now(), cu.id).run();
  flash(c, 'ok', t('Profile saved.'));
  return c.redirect('/account/profile', 303);
});

/** The current password, checked with the same throttle as sign-in, before a password change or account deletion. */
async function reauth(c: Context<AppEnv>, current: unknown): Promise<string | null> {
  const cu = c.var.customer!;
  if (await tooManyAttempts(c, 'custpw', cu.id)) return t('Too many attempts. Wait 15 minutes or reset your password.');
  if (!(await verifyPassword(String(current || '').slice(0, 200), cu.password_hash, c.env.PASSWORD_PEPPER))) {
    await recordFailure(c, 'custpw', cu.id);
    return t('Current password is wrong.');
  }
  await clearFailures(c, 'custpw', cu.id);
  return null;
}

acc.post('/account/password', requireCustomer, async (c) => {
  const cu = c.var.customer!;
  const f = await c.req.parseBody();
  const pw = typeof f.password === 'string' ? f.password : '';
  const err = await reauth(c, f.current);
  if (err) { flash(c, 'err', err); return c.redirect('/account/profile', 303); }
  if (pw.length < 10 || pw.length > 200) { flash(c, 'err', t('New password must be at least 10 characters.')); return c.redirect('/account/profile', 303); }
  if (await passwordBreached(c, pw)) { flash(c, 'err', t(BREACHED_MESSAGE)); return c.redirect('/account/profile', 303); }
  await c.env.DB.prepare('UPDATE cms_customers SET password_hash = ?, updated_at = ? WHERE id = ?').bind(await hashPassword(pw, c.env.PASSWORD_PEPPER), now(), cu.id).run();
  await revokeAllSessions(c.env.DB, 'customer', cu.id);
  await startSession(c, 'customer', cu.id);
  await securityNotice(c, cu, t('The password for your account was changed.'));
  flash(c, 'ok', t('Password updated.'));
  return c.redirect('/account/profile', 303);
});

// ── Change email ─────────────────────────────────────────────────────────
// Password first, then a link to the NEW address that only works for the signed-in
// account; the old address gets a notice. Same reply whether or not the new address is taken.
acc.post('/account/email', requireCustomer, async (c) => {
  const cu = c.var.customer!;
  const f = await c.req.parseBody();
  const back = () => c.redirect('/account/profile', 303);
  const err = await reauth(c, f.current);
  if (err) { flash(c, 'err', err); return back(); }
  const email = str(f.email, 254).toLowerCase();
  if (!isEmail(email)) { flash(c, 'err', t('Please enter a valid email.')); return back(); }
  if (email === cu.email.toLowerCase()) { flash(c, 'err', t('That is already your email.')); return back(); }
  if (await tooManyAttempts(c, 'emailchg', cu.id)) { flash(c, 'err', t('Too many requests. Try again in 15 minutes.')); return back(); }
  await recordFailure(c, 'emailchg', cu.id);
  const key = await eidx(email);
  const taken = await c.env.DB.prepare('SELECT id FROM cms_customers WHERE email = ?').bind(key).first<{ id: string }>();
  let sent = true;
  if (taken) {
    sent = (await sendMail(c.env, { to: email, ...accountExistsEmail(c.var.settings, publicUrl(c, '/account/login'), publicUrl(c, '/account/reset')) })).ok;
  } else {
    await c.env.DB.batch([
      c.env.DB.prepare('INSERT OR REPLACE INTO cms_email_change(customer_id, new_key, pii, created_at) VALUES (?,?,?,?)').bind(cu.id, key, await sealRow('cms_email_change', cu.id, { email }), now()),
      c.env.DB.prepare("DELETE FROM cms_tokens WHERE kind = 'email_change' AND subject = ?").bind(cu.id),
    ]);
    const token = await issueToken(c.env.DB, 'email_change', cu.id, 24 * 3600_000);
    sent = (await sendMail(c.env, { to: email, ...emailChangeEmail(c.var.settings, publicUrl(c, `/account/email/confirm?t=${token}`)) })).ok;
  }
  if (sent) await securityNotice(c, cu, t('A change of the email address on your account was requested. Nothing changes until the new address is confirmed.'));
  flash(c, sent ? 'ok' : 'err', sent ? t('If that address can be used, a confirmation link is on its way. It is valid for 24 hours.') : t(MAIL_DOWN));
  return back();
});

const emailLinkBad = (c: Context<AppEnv>) => {
  flash(c, 'err', t('That link is invalid, expired, or belongs to another account. Request the change again from your profile.'));
  return c.redirect('/account/profile', 303);
};

acc.get('/account/email/confirm', async (c) => {
  const token = c.req.query('t') || '';
  const id = await peekToken(c.env.DB, 'email_change', token);
  if (!id) return emailLinkBad(c);
  if (!c.var.customer) return c.redirect(`/account/login?next=${encodeURIComponent(`/account/email/confirm?t=${token}`)}`, 303);
  if (c.var.customer.id !== id) return emailLinkBad(c);
  // Mail scanners open links too; nothing changes until this form is sent.
  const row = await c.env.DB.prepare('SELECT pii FROM cms_email_change WHERE customer_id = ?').bind(id).first<{ pii: string }>();
  if (!row) return emailLinkBad(c);
  const next = (await openRow<{ email: string }>('cms_email_change', id, row.pii)).email;
  return page(c, t('Confirm new email'), (
    <div class="page-narrow" style="max-width:440px">
      <form method="post" action="/account/email/confirm" class="card">
        <input type="hidden" name="t" value={token} />
        <p style="margin-top:0">{tj('Change the email on your account from {old} to {new}?', { old: <b>{c.var.customer.email}</b>, new: <b>{next}</b> })}</p>
        <p class="hint">{t('You will sign in with the new address from now on, and you will be signed out on other devices.')}</p>
        <button class="btn btn-primary btn-block" type="submit">{t('Confirm change')}</button>
      </form>
    </div>
  ), { intro: t('One last step.') });
});

acc.post('/account/email/confirm', requireCustomer, async (c) => {
  const cu = c.var.customer!;
  const f = await c.req.parseBody();
  const token = typeof f.t === 'string' ? f.t.slice(0, 100) : '';
  if ((await peekToken(c.env.DB, 'email_change', token)) !== cu.id) return emailLinkBad(c);
  const row = await c.env.DB.prepare('SELECT new_key, pii FROM cms_email_change WHERE customer_id = ?').bind(cu.id).first<{ new_key: string; pii: string }>();
  if (!row || (await consumeToken(c.env.DB, 'email_change', token)) !== cu.id) return emailLinkBad(c);
  const next = (await openRow<{ email: string }>('cms_email_change', cu.id, row.pii)).email;
  if (await c.env.DB.prepare('SELECT id FROM cms_customers WHERE email = ?').bind(row.new_key).first()) {
    await c.env.DB.prepare('DELETE FROM cms_email_change WHERE customer_id = ?').bind(cu.id).run();
    flash(c, 'err', t('That address is now used by another account, so it can not be taken.'));
    return c.redirect('/account/profile', 303);
  }
  const at = now();
  const pii = await sealCustomer(cu.id, { email: next, first_name: cu.first_name, last_name: cu.last_name, phone: cu.phone });
  const stmts = [
    // Keep the order history: orders placed under the old address join the account before the address changes.
    ...(cu.email_verified_at ? [
      c.env.DB.prepare("INSERT OR IGNORE INTO cms_order_meta(order_id, source, updated_at) SELECT id, 'web', ?1 FROM orders WHERE buyer_email_idx = ?2").bind(at, cu.email_key),
      c.env.DB.prepare('UPDATE cms_order_meta SET customer_id = ?1 WHERE customer_id IS NULL AND order_id IN (SELECT id FROM orders WHERE buyer_email_idx = ?2)').bind(cu.id, cu.email_key),
    ] : []),
    c.env.DB.prepare("UPDATE cms_customers SET email = ?, pii = ?, first_name = '', last_name = '', phone = '', email_verified_at = ?, updated_at = ? WHERE id = ?").bind(row.new_key, pii, at, at, cu.id),
    c.env.DB.prepare('DELETE FROM cms_email_change WHERE customer_id = ?').bind(cu.id),
  ];
  await c.env.DB.batch(stmts);
  await revokeAllSessions(c.env.DB, 'customer', cu.id);
  await startSession(c, 'customer', cu.id);
  await securityNotice(c, cu, t('The email address on your account was changed to {email}. You will sign in with the new address from now on.', { email: next.replace(/^(.).*(@.*)$/, '$1•••$2') }));
  flash(c, 'ok', t('Email changed. Sign in with the new address from now on.'));
  return c.redirect('/account/profile', 303);
});

// ── Authenticator app (TOTP) and recovery codes ─────────────────────────
const RecoveryList = ({ c, codes, heading }: { c: Context<AppEnv>; codes: string[]; heading: string }) => (
  <AccountShell active="profile" c={c}>
    <h1 style="margin-bottom:14px">{heading}</h1>
    <div class="card">
      <p style="margin-top:0"><b>{t('Save these codes now.')}</b> {t('Each one signs you in once if you can\'t use your authenticator app, and they are not shown again. Keep them in a password manager or print them and store them safely.')}</p>
      <ol class="mono" style="columns:2;column-gap:32px;line-height:2;padding-left:24px;font-size:16px">{codes.map((x) => <li>{x}</li>)}</ol>
      <p class="hint">{t('Anyone who has a code and your password can sign in as you.')}</p>
      <a class="btn btn-primary" href="/account/profile">{t('I saved them')}</a>
    </div>
  </AccountShell>
);

acc.get('/account/totp/setup', requireCustomer, async (c) => {
  const cu = c.var.customer!;
  if (await hasTotp(c.env.DB, cu.id, 'customer')) return c.redirect('/account/profile', 303);
  if (!c.env.PASSWORD_PEPPER) { flash(c, 'err', t('Two-step sign-in is not available on this shop right now.')); return c.redirect('/account/profile', 303); }
  const secret = (await pendingTotpSecret(c.env.DB, c.env.PASSWORD_PEPPER, cu.id, 'customer')) ?? (await beginTotp(c.env.DB, c.env.PASSWORD_PEPPER, cu.id, 'customer'));
  const uri = otpauthUri(secret, c.var.settings.store_name || STORE_NAME, cu.email);
  c.header('Cache-Control', 'no-store');
  return page(c, t('Two-step sign-in'), (
    <AccountShell active="profile" c={c}>
      <h1 style="margin-bottom:14px">{t('Set up two-step sign-in')}</h1>
      <div class="card">
        <ol style="padding-left:20px;margin:0 0 16px">
          <li style="margin-bottom:14px">{tj('{step} on your phone, such as Google Authenticator, 1Password, Authy or Duo Mobile.', { step: <b>{t('Install an authenticator app')}</b> })}</li>
          <li style="margin-bottom:14px">{tj('{step} with the app, or type the key under it.', { step: <b>{t('Scan this code')}</b> })}
            <div style="width:200px;max-width:100%;margin:10px 0;border-radius:8px;overflow:hidden;background:#fff">{raw(qrSvg(uri, t('Authenticator app setup code')).replace('<svg ', '<svg style="display:block;width:100%;height:auto" '))}</div>
            <div class="hint">{t('Can\'t scan? Enter this key by hand (time-based, 6 digits):')}</div>
            <div class="mono" style="letter-spacing:.06em;font-size:15px;word-break:break-all">{groupSecret(secret)}</div>
          </li>
          <li>{tj('{step} the app shows, and your password.', { step: <b>{t('Enter the 6-digit code')}</b> })}</li>
        </ol>
        <form method="post" action="/account/totp/enable" autocomplete="off">
          <div class="row">
            <div class="field"><label for="totp-code">{t('Code from the app')}</label><input id="totp-code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]{6,7}" maxlength={7} required /></div>
            <div class="field"><label for="totp-pw">{t('Password')}</label><input id="totp-pw" type="password" name="current" required autocomplete="current-password" /></div>
          </div>
          <button class="btn btn-primary" type="submit">{t('Turn on')}</button>
          <a class="btn btn-plain" href="/account/profile">{t('Cancel')}</a>
        </form>
      </div>
    </AccountShell>
  ), { heading: t('My account') });
});

acc.post('/account/totp/enable', requireCustomer, async (c) => {
  const cu = c.var.customer!;
  const f = await c.req.parseBody();
  const err = await reauth(c, f.current);
  if (err) { flash(c, 'err', err); return c.redirect('/account/totp/setup', 303); }
  if (await tooManyAttempts(c, 'custtotp', cu.id)) { flash(c, 'err', t('Too many attempts. Wait 15 minutes.')); return c.redirect('/account/totp/setup', 303); }
  if (!c.env.PASSWORD_PEPPER || !(await confirmTotp(c.env.DB, c.env.PASSWORD_PEPPER, cu.id, str(f.code, 12), 'customer'))) {
    await recordFailure(c, 'custtotp', cu.id);
    flash(c, 'err', t('That code is not right. Check the app and try again (the phone clock must be on automatic time).'));
    return c.redirect('/account/totp/setup', 303);
  }
  await clearFailures(c, 'custtotp', cu.id);
  const codes = await issueRecoveryCodes(c.env.DB, cu.id, 'customer');
  await securityNotice(c, cu, t('Two-step sign-in was turned on for your account.'));
  c.header('Cache-Control', 'no-store');
  return page(c, t('Recovery codes'), <RecoveryList c={c} codes={codes} heading={t('Two-step sign-in is on')} />, { heading: t('My account') });
});

acc.post('/account/totp/recovery', requireCustomer, async (c) => {
  const cu = c.var.customer!;
  const err = await reauth(c, (await c.req.parseBody()).current);
  if (err) { flash(c, 'err', err); return c.redirect('/account/profile', 303); }
  if (!(await hasTotp(c.env.DB, cu.id, 'customer'))) return c.redirect('/account/profile', 303);
  const codes = await issueRecoveryCodes(c.env.DB, cu.id, 'customer');
  await securityNotice(c, cu, t('New recovery codes were made for your account. The old ones no longer work.'));
  c.header('Cache-Control', 'no-store');
  return page(c, t('Recovery codes'), <RecoveryList c={c} codes={codes} heading={t('Your new recovery codes')} />, { heading: t('My account') });
});

acc.post('/account/totp/disable', requireCustomer, async (c) => {
  const cu = c.var.customer!;
  const err = await reauth(c, (await c.req.parseBody()).current);
  if (err) { flash(c, 'err', err); return c.redirect('/account/profile', 303); }
  await removeTotp(c.env.DB, cu.id, 'customer');
  await securityNotice(c, cu, t('Two-step sign-in was turned off for your account.'));
  flash(c, 'ok', t('Two-step sign-in turned off.'));
  return c.redirect('/account/profile', 303);
});

// ── Download my data (access / portability) ──────────────────────────────
// A POST with the password, so an open session on a shared computer cannot pull the whole record.
acc.post('/account/data', requireCustomer, async (c) => {
  const cu = c.var.customer!;
  const f = await c.req.parseBody();
  const err = await reauth(c, f.current);
  if (err) { flash(c, 'err', err); return c.redirect('/account/profile', 303); }
  const { results: addrs } = await c.env.DB.prepare('SELECT * FROM cms_addresses WHERE customer_id = ? ORDER BY is_default DESC, created_at').bind(cu.id).all<Address>();
  const addresses = await Promise.all(addrs.map((a) => openAddress(a)));
  const orders = cu.email_verified_at ? (await c.env.DB.prepare(`${ORDER_SELECT} WHERE o.buyer_email_idx = ?1 OR m.customer_id = ?2 ORDER BY o.created_at DESC LIMIT 1000`).bind(cu.email_key, cu.id).all<OrderView>()).results : [];
  await openOrders(orders);
  const out = {
    exported_at: new Date().toISOString(),
    account: { email: cu.email, first_name: cu.first_name, last_name: cu.last_name, phone: cu.phone, email_verified: !!cu.email_verified_at, two_step_sign_in: await hasTotp(c.env.DB, cu.id, 'customer') },
    addresses: addresses.map((a) => ({ name: a.name, phone: a.phone, address: a.address, city: a.city, postal_code: a.postal_code, country: a.country, default: !!a.is_default })),
    ...(c.var.company ? { company: { name: c.var.company.company.name, vat_number: c.var.company.company.vatId || null, role: c.var.company.role } } : {}),
    newsletter: await subscriberStatus(c.env.DB, cu.email_key!),
    store_credit: {
      balance_cents: await creditBalance(c.env.DB, cu.id),
      entries: (await entriesOf(c.env.DB, creditAccount(cu.id), 1000)).map((e) => ({ at: new Date(e.created_at).toISOString(), amount_cents: e.amount_cents, currency: e.currency, kind: e.kind, order: e.order_id })),
    },
    subscriptions: await Promise.all((await withItems(c.env, (await c.env.DB.prepare('SELECT * FROM subscriptions WHERE customer_id = ? ORDER BY created_at DESC').bind(cu.id).all<Subscription>()).results)).map(async (x) => ({
      id: x.id, item: x.item_name, quantity: x.quantity, schedule: schedule(x), discount_percent: x.discount_pct, status: x.status,
      next_renewal: x.next_at ? new Date(x.next_at).toISOString() : null, orders_made: x.cycles + 1, deliver_to: await openSubPii(x),
    }))),
    orders: await Promise.all(orders.map(async (o) => ({
      id: o.id, placed: o.created_at, status: o.status, currency: o.currency, ...(o.tender_cents ? { paid_from_balance_cents: o.tender_cents } : {}), ...(o.deposit_cents != null ? { deposit_cents: o.deposit_cents, still_to_pay_cents: balanceCents(o) } : {}), ...(o.terms_days != null ? { payment_terms_days: o.terms_days, payment_due: o.balance_due_at ? new Date(o.balance_due_at).toISOString() : null, still_to_pay_cents: balanceCents(o) } : {}), ...(o.po_number ? { reference: o.po_number } : {}), total_cents: o.total_cents, subtotal_cents: o.subtotal_cents, discount_cents: o.discount_cents, discounts: orderDiscounts(o), tip_cents: o.tip_cents, ...(o.duty_cents ? { import_duties_cents: o.duty_cents } : {}), ...(o.vat_relief_cents ? { vat_taken_off_cents: o.vat_relief_cents } : {}),
      shipping_to: o.pii_erased_at ? null : { name: o.buyer_name, address: o.buyer_address, city: o.buyer_city, postal_code: o.buyer_postal_code, country: o.buyer_country, phone: o.buyer_phone },
      ...(o.buyer_company || o.buyer_vat_id ? { company: o.buyer_company, vat_number: o.buyer_vat_id } : {}),
      note: o.pii_erased_at ? null : o.buyer_note,
      ...(o.buyer_answers?.length && !o.pii_erased_at ? { answers: o.buyer_answers.map((a) => ({ question: a.label, answer: a.value })) } : {}),
      tracking: o.tracking_number ? { carrier: o.tracking_carrier, number: o.tracking_number } : null,
      items: (await getLines(c.env.DB, o.id)).map((l) => ({ product: l.slug, quantity: l.quantity, unit_price_cents: l.unit_price_cents, ...(l.backorder_qty ? { backorder_quantity: l.backorder_qty, backorder_date: l.backorder_date } : {}), ...(l.chosen_amount != null ? { chosen_amount: l.chosen_amount, chosen_unit: l.chosen_unit === 'btc' ? 'sats' : 'minor' } : {}), ...(l.addons ? { addon_cents: l.addon_cents, addons: l.addons.map((a) => ({ quantity: a.units, items: a.items.map((i) => ({ name: i.name, choice: i.choice ?? null, text: i.text ? a.texts?.[i.id] ?? null : null, unit_cents: i.cents })) })) } : {}) })),
      personal_data_erased: !!o.pii_erased_at,
    }))),
  };
  return c.body(JSON.stringify(out, null, 2), 200, {
    'content-type': 'application/json; charset=utf-8',
    'content-disposition': 'attachment; filename="my-data.json"',
    'cache-control': 'no-store',
  });
});

acc.post('/account/delete', requireCustomer, async (c) => {
  const cu = c.var.customer!;
  const f = await c.req.parseBody();
  const err = await reauth(c, f.current);
  if (err) { flash(c, 'err', err); return c.redirect('/account/profile', 303); }
  // Orders that are finished (delivered, cancelled or expired) lose their buyer details now instead of at the next retention
  // run; orders still on their way keep the address until they arrive, or the parcel could not ship.
  const { results: done } = await c.env.DB.prepare(
    `SELECT o.id FROM orders o LEFT JOIN cms_order_meta m ON m.order_id = o.id
      WHERE (o.buyer_email_idx = ?1 OR m.customer_id = ?2) AND m.pii_erased_at IS NULL
        AND (o.status IN ('cancelled','expired') OR (o.status = 'shipped' AND m.delivered_at IS NOT NULL))`,
  ).bind(cu.email_key, cu.id).all<{ id: string }>();
  for (const o of done) await erasePii(c.env.DB, o.id, 'customer', 'account deleted by the customer');
  // Their reviews go too, text and all: erasure on request (core/reviews.ts).
  await eraseReviewsOf(c.env.DB, cu.email_key ?? await eidx(cu.email));
  await cancelForCustomer(c.env, cu.id);
  await c.env.DB.batch([
    // Store credit goes with the account (the delete button says so); its entries keep no note.
    ...closeStatements(c.env.DB, creditAccount(cu.id), now()),
    c.env.DB.prepare("UPDATE cms_subscribers SET status = 'unsubscribed', updated_at = ? WHERE email = ?").bind(now(), cu.email_key),
    c.env.DB.prepare("DELETE FROM cms_sessions WHERE kind = 'customer' AND subject_id = ?").bind(cu.id),
    // Invitations to a company hold their email; membership goes with the account.
    c.env.DB.prepare('DELETE FROM company_invites WHERE email_idx = (SELECT email FROM cms_customers WHERE id = ?)').bind(cu.id),
    c.env.DB.prepare('DELETE FROM cms_customers WHERE id = ?').bind(cu.id),
    c.env.DB.prepare('UPDATE cms_order_meta SET customer_id = NULL WHERE customer_id = ?').bind(cu.id),
  ]);
  await endSession(c, 'customer');
  flash(c, 'ok', t('Your account was deleted.'));
  return c.redirect('/account/login', 303);
});

// ── Subscriptions ────────────────────────────────────────────────────────
const SUB_ACTIONS: SubAction[] = ['pause', 'resume', 'skip', 'unskip', 'cancel'];

async function mySub(c: Context<AppEnv>): Promise<Subscription | null> {
  return c.env.DB.prepare('SELECT * FROM subscriptions WHERE id = ?1 AND customer_id = ?2').bind(c.req.param('id'), c.var.customer!.id).first<Subscription>();
}

acc.get('/account/subscriptions', requireCustomer, async (c) => {
  const cu = c.var.customer!;
  const { results } = await c.env.DB.prepare(
    "SELECT * FROM subscriptions WHERE customer_id = ? ORDER BY status = 'cancelled', created_at DESC LIMIT 100",
  ).bind(cu.id).all<Subscription>();
  const subs = await withItems(c.env, results);
  return page(c, t('Subscriptions'), (
    <AccountShell active="subscriptions" c={c}>
      <h1 style="margin-bottom:6px">{t('Subscriptions')}</h1>
      <p class="muted" style="margin-bottom:14px">{t('Each delivery is a new order. We email you a Bitcoin invoice when it\'s due; nothing is charged automatically.')}</p>
      {subs.length ? (
        <div class="stack-12">
          {subs.map((x) => {
            const open = x.cycles > 0 && (x.last_status === 'reserved' || x.last_status === 'awaiting_payment');
            return (
              <div class="card sub-card" id={x.id}>
                <div class="spread" style="align-items:flex-start;gap:12px">
                  <div>
                    <div class="strong">{x.quantity} × {x.item_name}</div>
                    {x.extras.map((e) => <div class="muted">{e}</div>)}
                    <div class="muted">{schedule(x)}{x.discount_pct ? `, ${x.discount_pct}% off each delivery` : ''}</div>
                  </div>
                  <SubBadge status={x.status} reason={x.pause_reason} />
                </div>
                {x.status === 'active' && x.next_at ? (
                  <p style="margin-top:10px">{x.skip_next ? tj('Next delivery skipped. The one after is due {date}.', { date: <b>{fmtDate(addSkip(x), false)}</b> }) : tj('Next renewal {date}.', { date: <b>{fmtDate(x.next_at, false)}</b> })}</p>
                ) : null}
                {x.status === 'pending' ? <p style="margin-top:10px" class="muted">{tj('Starts once the first order {order} is paid.', { order: <a href={`/account/orders/${x.origin_order_id}`}>{x.origin_order_id}</a> })}</p> : null}
                {open ? (
                  <div class="banner banner-warn" role="status" style="margin-top:10px">
                    <span>{tj('Renewal {order} is waiting for payment.', { order: <a href={`/account/orders/${x.last_order_id}`}>{x.last_order_id}</a> })}</span>
                    <form class="inline" method="post" action={`/account/subscriptions/${x.id}/pay`}><button class="btn btn-primary" type="submit">{t('Pay renewal')}</button></form>
                  </div>
                ) : null}
                {x.status !== 'cancelled' ? (
                  <div class="hstack" style="margin-top:12px;flex-wrap:wrap">
                    {x.status === 'active' ? <SubButton id={x.id} action={x.skip_next ? 'unskip' : 'skip'} label={x.skip_next ? t('Undo skip') : t('Skip next delivery')} /> : null}
                    {x.status === 'active' ? <SubButton id={x.id} action="pause" label={t('Pause')} /> : null}
                    {x.status === 'paused' && x.pause_reason !== 'staff' ? <SubButton id={x.id} action="resume" label={t('Resume')} primary /> : null}
                    <SubButton id={x.id} action="cancel" label={t('Cancel subscription')} plain confirm={t('Cancel this subscription? No new orders will be made. Orders already placed are not affected.')} />
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : (
        <div class="card empty"><b>{t('No subscriptions yet')}</b>{t('Products with “Subscribe and save” can be delivered on a schedule.')}<a href="/shop">{t('Browse the shop →')}</a></div>
      )}
    </AccountShell>
  ), { heading: t('My account') });
});

const SubButton = (p: { id: string; action: SubAction; label: string; primary?: boolean; plain?: boolean; confirm?: string }) => (
  <form class="inline" method="post" action={`/account/subscriptions/${p.id}/${p.action}`} data-confirm={p.confirm}>
    <button class={`btn${p.primary ? ' btn-primary' : ''}${p.plain ? ' btn-plain' : ''}`} type="submit">{p.label}</button>
  </form>
);

/** When the delivery after a skipped one is due. */
function addSkip(x: Subscription): number {
  return addInterval(x.next_at!, x.interval, x.interval_count);
}

acc.post('/account/subscriptions/:id/pay', requireCustomer, async (c) => {
  const sub = await mySub(c);
  if (!sub) return c.notFound();
  let url: string | null = null;
  try { url = await payRenewal(c.env, c.var.settings, sub); } catch { url = null; }
  if (url && /^https?:\/\//i.test(url)) return c.redirect(url, 303); // BTCPay's own checkout page
  flash(c, 'err', t('The invoice couldn’t be opened right now. Try again in a few minutes, or contact the shop.'));
  return c.redirect('/account/subscriptions', 303);
});

acc.post('/account/subscriptions/:id/:action', requireCustomer, async (c) => {
  const action = c.req.param('action') as SubAction;
  if (!SUB_ACTIONS.includes(action)) return c.notFound();
  const sub = await mySub(c);
  if (!sub) return c.notFound();
  const r = await act(c.env, c.var.settings, sub, action, 'customer');
  flash(c, r.ok ? 'ok' : 'err', r.msg);
  return c.redirect(`/account/subscriptions#${sub.id}`, 303);
});

// ── Store credit (lib/credit.ts) ─────────────────────────────────────────
const CREDIT_LABELS: Record<string, string> = { adjust: 'Changed by the shop', hold: 'Used on an order', release: 'Returned from a cancelled order', excess: 'Refund', refund: 'Refund' };

acc.get('/account/credit', requireCustomer, async (c) => {
  const cu = c.var.customer!;
  if (!creditOn(c.var.settings)) return c.notFound();
  const verified = !!cu.email_verified_at;
  const balance = verified ? await creditBalance(c.env.DB, cu.id) : 0;
  const history = verified ? await entriesOf(c.env.DB, creditAccount(cu.id), 100) : [];
  return page(c, t('Store credit'), (
    <AccountShell active="credit" c={c}>
      <h1 style="margin-bottom:14px">{t('Store credit')}</h1>
      <div class="card">
        <div class="spread"><h2>{t('Balance')}</h2><b>{money(balance)}</b></div>
        <p class="muted" style="margin:6px 0 0">{t('Tick “Use my store credit” at checkout to pay with it. What it does not cover is paid in Bitcoin.')}</p>
      </div>
      {history.length ? (
        <div class="card">
          {history.map((x) => (
            <div class="spread" style="padding:6px 0;border-bottom:1px solid var(--border)">
              <span>{t(CREDIT_LABELS[x.kind] ?? 'Changed by the shop')}{x.order_id ? ` · ${x.order_id}` : ''}<span class="muted"> · {fmtDate(x.created_at, false)}</span></span>
              <b>{x.amount_cents < 0 ? '−' : '+'}{money(Math.abs(x.amount_cents))}</b>
            </div>
          ))}
        </div>
      ) : null}
    </AccountShell>
  ), { heading: t('My account') });
});

// ── Newsletter preference ────────────────────────────────────────────────
acc.get('/account/newsletter', requireCustomer, async (c) => {
  const cu = c.var.customer!;
  const st = await subscriberStatus(c.env.DB, cu.email_key!);
  return page(c, t('Newsletter'), (
    <AccountShell active="newsletter" c={c}>
      <h1 style="margin-bottom:14px">{t('Newsletter')}</h1>
      <form method="post" action="/account/newsletter" class="card">
        <div class="spread">
          <div>
            <h2>{t('Drops, restocks and shop news')}</h2>
            <div class="muted">{t('Status: {status}', { status: st === 'subscribed' ? t('Subscribed') : st === 'pending' ? t('Waiting for email confirmation') : t('Not subscribed') })}</div>
          </div>
          {st === 'subscribed'
            ? <button class="btn" name="action" value="off" type="submit">{t('Unsubscribe')}</button>
            : <button class="btn btn-primary" name="action" value="on" type="submit">{t('Subscribe')}</button>}
        </div>
      </form>
    </AccountShell>
  ), { heading: t('My account') });
});

acc.post('/account/newsletter', requireCustomer, async (c) => {
  const cu = c.var.customer!;
  const f = await c.req.parseBody();
  if (f.action === 'off') {
    await unsubscribe(c.env.DB, cu.email_key!);
    flash(c, 'ok', t('Unsubscribed.'));
  } else {
    const r = await subscribe(c.env, c.var.settings, cu.email, 'account', !!cu.email_verified_at);
    flash(c, 'ok', r === 'pending' ? t('Check your inbox to confirm.') : t('Subscribed.'));
  }
  return c.redirect('/account/newsletter', 303);
});

// ── Newsletter double opt-in / unsubscribe (public links from emails) ───
// GET asks for a click (mail scanners prefetch links); nothing is used up until the form is sent.
acc.get('/account/newsletter/confirm', (c) =>
  page(c, t('Confirm subscription'), (
    <form class="page-narrow card" method="post" action="/account/newsletter/confirm">
      <input type="hidden" name="t" value={c.req.query('t') || ''} />
      <h2>{t('Confirm the newsletter?')}</h2>
      <p class="muted">{t('Drops and restocks, only when there\'s news.')}</p>
      <button class="btn btn-primary" type="submit">{t('Confirm')}</button>
    </form>
  )),
);
acc.post('/account/newsletter/confirm', async (c) => {
  const f = await c.req.parseBody();
  const email = await consumeToken(c.env.DB, 'nl_confirm', typeof f.t === 'string' ? f.t.slice(0, 100) : '');
  if (email) {
    await c.env.DB.prepare("UPDATE cms_subscribers SET status = 'subscribed', suppressed = NULL, confirmed_at = ?, updated_at = ? WHERE email = ?").bind(now(), now(), email).run();
  }
  return page(c, t('Newsletter'), (
    <div class="page-narrow card empty">
      <b>{email ? t('You’re subscribed 🧡') : t('This link has expired')}</b>
      {email ? t('Drops and restocks will land in your inbox.') : t('Subscribe again to get a new link.')}
    </div>
  ));
});

// GET asks for a click (mail scanners prefetch links); POST is RFC 8058 one-click.
acc.get('/account/newsletter/unsubscribe', (c) =>
  page(c, t('Unsubscribe'), (
    <form class="page-narrow card" method="post" action={`/account/newsletter/unsubscribe?u=${encodeURIComponent(c.req.query('u') || '')}`}>
      <h2>{t('Unsubscribe from the newsletter?')}</h2>
      <p class="muted">{t('You\'ll still get emails about your orders.')}</p>
      <button class="btn btn-primary" type="submit">{t('Unsubscribe')}</button>
    </form>
  )),
);
acc.post('/account/newsletter/unsubscribe', async (c) => {
  const body = await c.req.parseBody();
  const u = c.req.query('u') || '';
  const row = u ? await c.env.DB.prepare('SELECT email FROM cms_subscribers WHERE unsub_token = ?').bind(u).first<{ email: string }>() : null;
  if (row) await unsubscribe(c.env.DB, row.email);
  if (body['List-Unsubscribe'] === 'One-Click') return c.text(row ? 'unsubscribed' : 'unknown');
  return page(c, t('Unsubscribed'), <div class="page-narrow card empty"><b>{row ? t('You’re unsubscribed') : t('Link not recognised')}</b>{row ? t('Sorry to see you go.') : ''}</div>);
});

export default acc;
