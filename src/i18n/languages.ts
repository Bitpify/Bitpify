// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * The storefront languages Bitpify knows. A language can be turned on only when it has a catalogue (i18n/index.ts);
 * the others are listed so their URL prefix is reserved and a link to one is a plain 404, not a product slug.
 * `numbers` and `dates` are the Intl locales; English keeps the formats the shop has always shown.
 */
export const LANGUAGES = {
  en: { name: 'English', native: 'English', numbers: 'en-US', dates: 'en-GB' },
  fr: { name: 'French', native: 'Français', numbers: 'fr-FR', dates: 'fr-FR' },
  de: { name: 'German', native: 'Deutsch', numbers: 'de-DE', dates: 'de-DE' },
  es: { name: 'Spanish', native: 'Español', numbers: 'es-ES', dates: 'es-ES' },
  pt: { name: 'Portuguese', native: 'Português', numbers: 'pt-PT', dates: 'pt-PT' },
  it: { name: 'Italian', native: 'Italiano', numbers: 'it-IT', dates: 'it-IT' },
  uk: { name: 'Ukrainian', native: 'Українська', numbers: 'uk-UA', dates: 'uk-UA' },
} as const;

export type Lang = keyof typeof LANGUAGES;
export const LANG_CODES = Object.keys(LANGUAGES) as Lang[];
export const isLang = (v: unknown): v is Lang => typeof v === 'string' && Object.prototype.hasOwnProperty.call(LANGUAGES, v);

/** Languages a native speaker has checked. The others are beta: drafted by Claude, marked as such in the admin (docs/i18n.md). */
export const REVIEWED: readonly Lang[] = ['en'];
