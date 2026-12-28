// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * What a buyer reads of their order lines (product, variant and add-on names) in their own language: on the order page
 * and in the emails. The order itself keeps the default language's words, which is what staff, programs and the invoice
 * see. A name that is not translated, or has changed since the order, reads as it was ordered.
 */
import type { D1Database } from '@cloudflare/workers-types';
import { splitKey } from './catalog.ts';
import { readTexts, titleTexts, translateTitle } from './textTranslations.ts';
import { readTranslations } from './translations.ts';
import type { AddonItem } from './addons.ts';
import type { Lang } from '../i18n/languages.ts';

export type NamedLine = { slug: string; name: string; variant_title?: string | null; addons?: { items: AddonItem[] }[] };
export type LineNames<T extends NamedLine> = Pick<T, 'name' | 'addons'>;

/** The names of these lines in `lang`, in order. */
export async function namesIn<T extends NamedLine>(db: D1Database, lines: readonly T[], lang: Lang, manualOnly: boolean): Promise<LineNames<T>[]> {
  if (!lines.length) return [];
  const slug = (l: T) => splitKey(l.slug).slug;
  const [names, words] = await Promise.all([
    readTranslations(db, 'product', lines.map(slug), lang, { manualOnly }),
    readTexts(db, 'catalog', lines.flatMap((l) => [...titleTexts(l.variant_title), ...(l.addons ?? []).flatMap((a) => a.items.flatMap((i) => [i.name, i.choice ?? '']))]), lang, { manualOnly }),
  ]);
  const of = (s: string) => words.get(s) ?? s;
  return lines.map((l) => {
    const tail = l.variant_title ? ` — ${l.variant_title}` : '';
    const product = tail && l.name.endsWith(tail) ? l.name.slice(0, -tail.length) : l.name;
    return {
      name: `${names.get(slug(l))?.name ?? product}${l.variant_title ? ` — ${translateTitle(l.variant_title, words)}` : ''}`,
      ...(l.addons ? { addons: l.addons.map((a) => ({ ...a, items: a.items.map((i) => ({ ...i, name: of(i.name), ...(i.choice ? { choice: of(i.choice) } : {}) })) })) } : {}),
    } as LineNames<T>;
  });
}

export const linesIn = async <T extends NamedLine>(db: D1Database, lines: readonly T[], lang: Lang | null, manualOnly: boolean): Promise<T[]> => {
  if (!lang) return [...lines];
  const names = await namesIn(db, lines, lang, manualOnly);
  return lines.map((l, i) => ({ ...l, ...names[i] }));
};
