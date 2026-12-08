// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { AsyncLocalStorage } from 'node:async_hooks';
import { de } from './de.ts';
import { es } from './es.ts';
import { fr } from './fr.ts';
import { it } from './it.ts';
import { pt } from './pt.ts';
import { uk } from './uk.ts';
import { CLIENT_KEYS } from './client.ts';
import { isLang, LANGUAGES, type Lang } from './languages.ts';

export { LANGUAGES, LANG_CODES, isLang, type Lang } from './languages.ts';

/**
 * Storefront text, gettext style: the English sentence in the code is the key, and each catalogue maps it to that
 * language. A missing entry shows the English, so a half-done catalogue never breaks a page. Placeholders are
 * `{name}`. test/i18n.test.ts keeps every catalogue's keys in step with the strings the code uses.
 */
export const CATALOGUES: Partial<Record<Lang, Record<string, string>>> = { fr, de, es, pt, it, uk };

/** Languages that can be turned on: English, and every language with a catalogue. */
export const AVAILABLE: Lang[] = (Object.keys(LANGUAGES) as Lang[]).filter((l) => l === 'en' || !!CATALOGUES[l]);

const current = new AsyncLocalStorage<{ lang: Lang; content: Lang | null; machine: boolean }>();

/**
 * Runs `fn` with `lang` as the page language: t() and the formatters below read it. `content` is the language the
 * shop's own text (products, pages…) is shown in when it is not the shop's default language: the content loaders
 * then apply its translations (core/translations.ts). Null (the default) shows that text as stored. `machine` false
 * leaves out machine translations nobody has approved yet (the shop's machine_translation_approval setting).
 */
export const withLang = <T>(lang: Lang, fn: () => T, content: Lang | null = null, machine = true): T => current.run({ lang, content, machine }, fn);

/** The language of the page being rendered; English outside a storefront request (admin, cron, emails). */
export const currentLang = (): Lang => current.getStore()?.lang ?? 'en';

/** The language the shop's content is translated into on this page; null on the default language and outside the storefront. */
export const contentLang = (): Lang | null => current.getStore()?.content ?? null;

/** Whether this page may show machine translations nobody has approved yet. */
export const contentShowsMachine = (): boolean => current.getStore()?.machine ?? true;

const fill = (s: string, vars?: Record<string, string | number>) =>
  vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : s;

/** `text` in the page language, with `{name}` placeholders filled from `vars`. */
export function t(text: string, vars?: Record<string, string | number>, lang: Lang = currentLang()): string {
  return fill((lang === 'en' ? undefined : CATALOGUES[lang]?.[text]) ?? text, vars);
}

/** The Intl locale for numbers and for dates in the page language. */
export const numberLocale = (lang: Lang = currentLang()) => LANGUAGES[lang].numbers;
export const dateLocale = (lang: Lang = currentLang()) => LANGUAGES[lang].dates;

/** Shop settings → the default language and the other languages that are on (only available ones, never the default twice). */
export function shopLanguages(s: { default_language?: string; languages?: string }): { def: Lang; others: Lang[] } {
  const def: Lang = isLang(s.default_language) && AVAILABLE.includes(s.default_language) ? s.default_language : 'en';
  const others = [...new Set(String(s.languages ?? '').split(',').map((x) => x.trim()))]
    .filter((x): x is Lang => isLang(x) && x !== def && AVAILABLE.includes(x));
  return { def, others };
}

/** The client script's text in `lang` (only entries that differ from English), for the page's #bp-i18n JSON. */
export function clientStrings(lang: Lang = currentLang()): Record<string, string> {
  const cat = lang === 'en' ? undefined : CATALOGUES[lang];
  const out: Record<string, string> = {};
  if (cat) for (const k of CLIENT_KEYS) if (cat[k]) out[k] = cat[k];
  return out;
}

/**
 * t() for a sentence with elements in it (a link, bold text): `tj('Questions? Email {email}.', { email: <a …/> })`.
 * Translators move the {name} placeholders; the parts are put back where they land.
 */
export function tj(text: string, parts: Record<string, unknown>, lang: Lang = currentLang()): unknown[] {
  return t(text, undefined, lang).split(/(\{\w+\})/)
    .map((seg) => { const m = /^\{(\w+)\}$/.exec(seg); return m && Object.prototype.hasOwnProperty.call(parts, m[1]) ? parts[m[1]] : seg; })
    .filter((x) => x !== '');
}
