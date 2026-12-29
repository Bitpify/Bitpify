// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Where the visitor wants things delivered (docs/markets.md). It decides the market: its prices and its currency. Picked
 * on any page of the shop, and again by the delivery country at checkout, which is the one that counts.
 */
import { Hono, type Context } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import type { AppEnv } from '../types';
import { COUNTRIES, countryCode } from '../core/countries';
import { CURRENCY } from '../core/catalog';
import { escapeHtml } from '../core/markdown';
import { t, type Lang } from '../i18n/index.ts';
import { localizable, localizeHref, prefixFor, splitLangPath } from '../i18n/routing.ts';
import { secure } from '../lib/auth';
import { EVERYWHERE, marketFor, siteAt, type Market } from '../lib/markets';

const cookie = (c: Context<AppEnv>) => (secure(c) ? '__Host-bp_country' : 'bp_country');
const KNOWN = new Set(COUNTRIES.map((x) => x.code));

/** The country picked earlier, '*' for another one than those listed, or null. */
export function chosenCountry(c: Context<AppEnv>): string | null {
  const v = getCookie(c, cookie(c));
  return v && (v === EVERYWHERE || KNOWN.has(v)) ? v : null;
}
export function chooseCountry(c: Context<AppEnv>, country: string): void {
  setCookie(c, cookie(c), country, { path: '/', httpOnly: true, sameSite: 'Lax', secure: secure(c), maxAge: 180 * 86400 });
}

const namesIn = (lang: Lang): ((code: string) => string) => {
  try { const n = new Intl.DisplayNames([lang], { type: 'region' }); return (code) => n.of(code) ?? code; } catch { return (code) => COUNTRIES.find((x) => x.code === code)?.name ?? code; }
};

/** The country picker at the foot of every shop page: a plain form, so it works without scripts. */
export function marketSwitcher(all: readonly Market[], country: string | null, back: string, lang: Lang): string {
  const name = namesIn(lang), rest = marketFor(all, null);
  const listed = all.flatMap((m) => m.countries.filter((x) => KNOWN.has(x)).map((code) => ({ code, name: name(code), currency: m.currency }))).sort((a, b) => a.name.localeCompare(b.name, lang));
  const at = listed.some((x) => x.code === country) ? country : EVERYWHERE;
  const option = (code: string, text: string) => `<option value="${escapeHtml(code)}"${code === at ? ' selected' : ''}>${escapeHtml(text)}</option>`;
  return `<form class="market-switch" method="post" action="/market"><input type="hidden" name="back" value="${escapeHtml(back)}"><label for="bp-market">${escapeHtml(t('Delivery country', undefined, lang))}</label>`
    + `<select id="bp-market" name="country">${listed.map((x) => option(x.code, `${x.name} · ${x.currency}`)).join('')}${option(EVERYWHERE, `${listed.length ? t('Other countries', undefined, lang) : t('All countries', undefined, lang)} · ${rest?.currency ?? CURRENCY}`)}</select>`
    + `<button type="submit">${escapeHtml(t('Change', undefined, lang))}</button></form>`;
}

const r = new Hono<AppEnv>();
r.post('/market', async (c) => {
  const b = await c.req.parseBody();
  const asked = String(b.country ?? '').slice(0, 80), code = asked === EVERYWHERE ? EVERYWHERE : countryCode(asked);
  if (c.var.settings.markets_on && code) chooseCountry(c, code);
  // Only a page of this shop, with or without a language in front: never another site, whatever the form says.
  const back = String(b.back ?? '/').slice(0, 500), page = back.split(/[?#]/)[0], split = splitLangPath(page), ok = !/^\/[/\\]/.test(back) && localizable(split?.rest ?? back);
  const live = c.var.markets, site = c.var.site;
  const to = live && site && code ? siteAt(live, marketFor(live.all, code)?.domain ?? '', c.var.settings) : null;
  if (!to || !site || to.base === site.base) return c.redirect(ok ? back : '/', 303);
  // Another address: the same page, in the same language, there. The cart is kept by the browser per address, so the
  // page sends it along; it goes on in the part of a link that no server is sent.
  const lang = split?.lang ?? site.def, path = ok ? (split?.rest ?? page) + back.slice(page.length) : '/';
  const cart = String(b.cart ?? '');
  return c.redirect(`${to.base}${localizeHref(path, prefixFor(lang, to.def))}${/^[A-Za-z0-9_-]{1,6000}$/.test(cart) ? `#cart=${cart}` : ''}`, 303);
});
export default r;
