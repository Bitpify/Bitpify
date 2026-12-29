// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * The shop in the language and at the prices of a country, for callers that say both themselves because no visitor of
 * the shop is there to ask: the Storefront API and AI assistants. Neither given: the shop's own language, and the
 * prices of a country no market names.
 */
import type { Context } from 'hono';
import type { AppEnv } from '../types';
import { withMarket } from '../core/market.ts';
import { SHOP_URL } from '../core/store';
import type { Site } from '../core/storefrontApi';
import { shopLanguages, withLang } from '../i18n/index.ts';
import { prefixFor } from '../i18n/routing.ts';
import { isLocalDev } from './devmode';
import { choose, liveMarkets, siteAt, viewOf } from './markets';

export type Front = { site: Site; country: string | null; lang: string; version: string };

export async function asVisitor<T>(c: Context<AppEnv>, asked: { country: string | null; lang?: string | null }, fn: (front: Front) => Promise<T>): Promise<T> {
  const s = c.var.settings, { def, others } = shopLanguages(s), lang = [def, ...others].find((l) => l === asked.lang) ?? def;
  const live = s.markets_on ? await liveMarkets(c.env.DB) : null, pick = live && choose(live, asked.country), at = live ? siteAt(live, pick?.market.domain ?? '', s) : null;
  // While somebody builds against a shop on their own computer, links stay on that shop.
  const here = isLocalDev(c.env, c.req.url, c.req.header('host')) ? new URL(c.req.url).origin : null;
  const front: Front = { site: { base: here ?? at?.base ?? SHOP_URL, prefix: prefixFor(lang, at?.def ?? def) }, country: asked.country, lang, version: s.html_cache_version ?? '' };
  return withLang(lang, async () => withMarket(await viewOf(c.env.DB, pick), () => fn(front)), lang === def ? null : lang, !s.machine_translation_approval);
}
