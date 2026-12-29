// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { escapeHtml } from '../core/markdown.ts';
import { isLang, LANGUAGES, type Lang } from './languages.ts';

/**
 * Language URLs: the default language has no prefix (no existing link changes), every other language lives under
 * `/<code>/`. Only the storefront and the customer account take a prefix; the admin, the API, media, assets,
 * webhooks and the agent catalog never do.
 */
const LOCAL = /^\/(?:|shop|collections|search|pages|blogs|info|policies|pay-with-bitcoin|account|password|reviews|contact)(?:[/?#]|$)/;
/** A storefront path. Never `//host` or `/\host`: browsers read those as another site. */
export const localizable = (href: string) => !/^\/[/\\]/.test(href) && LOCAL.test(href);

/**
 * Pages listed for search engines in every language (hreflang, sitemap): every storefront page except the customer
 * account, password and review pages. The shop's own pages, blog and policies are translated in the admin
 * (core/translations.ts); a field with no translation shows the default language's text.
 */
export const listedInLanguages = (path: string) => localizable(path) && !/^\/(?:account|password|reviews|contact)(?:[/?#]|$)/.test(path);

/** `/fr/shop` → `{ lang: 'fr', rest: '/shop' }`, `/fr` → rest `/`; null when the first segment is not a language code. */
export function splitLangPath(path: string): { lang: Lang; rest: string } | null {
  const m = /^\/([a-z]{2})(\/.*)?$/.exec(path);
  if (!m || !isLang(m[1])) return null;
  return { lang: m[1], rest: m[2] || '/' };
}

/** The prefix for `lang` on this shop: empty for the default language. */
export const prefixFor = (lang: Lang, def: Lang) => (lang === def ? '' : `/${lang}`);

/** A same-site link as it reads under `prefix`. Links outside the storefront (and every other kind of link) stay as they are. */
export function localizeHref(href: string, prefix: string): string {
  if (!prefix || !href.startsWith('/') || href.startsWith('//') || href.startsWith('/\\') || !localizable(href)) return href;
  return prefix + href;
}

/** An absolute URL on this shop's origin as it reads under `prefix` (canonical links, og:url). */
export function localizeAbsolute(url: string, origin: string, prefix: string): string {
  if (!prefix || !origin || !url.startsWith(`${origin}/`)) return url;
  return origin + localizeHref(url.slice(origin.length), prefix);
}

/** This page in every language that is on, plus x-default (the default language), for hreflang links and the sitemap. */
export function alternates(base: string, path: string, def: Lang, others: readonly Lang[]): { lang: string; href: string }[] {
  const all = [def, ...others];
  return [...all.map((l) => ({ lang: l as string, href: base + localizeHref(path, prefixFor(l, def)) })), { lang: 'x-default', href: base + path }];
}

/** The language switcher: a link to this page in each language that is on, the current one marked. */
export function switcherHtml(current: Lang, def: Lang, others: readonly Lang[], pathAndQuery: string, label: string): string {
  const links = [def, ...others].map((l) => {
    const name = escapeHtml(LANGUAGES[l].native);
    return l === current
      ? `<a aria-current="true" lang="${l}">${name}</a>`
      : `<a href="${escapeHtml(localizeHref(pathAndQuery, prefixFor(l, def)))}" hreflang="${l}" lang="${l}">${name}</a>`;
  });
  return `<nav class="lang-switch" aria-label="${escapeHtml(label)}">${links.join('')}</nav>`;
}
