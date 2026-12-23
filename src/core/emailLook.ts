// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * The look of every email the shop sends (Settings → Email templates): an optional logo in the top bar
 * instead of the shop's name, and a light or dark frame. Dark remaps the light colours the email parts use,
 * inside style attributes only, so text a merchant typed is never changed.
 */
import { CMS_URL } from './store.ts';

export type EmailStyle = 'light' | 'dark';

/** A picture on this site (/site/… or /media/…) or an https address. No quotes, spaces or "..". */
const LOGO_RE = /^(\/(site|media)\/[A-Za-z0-9_./-]{1,300}|https:\/\/[^\s"'<>\\]{1,490})$/;

/** Checks a logo the owner typed: '' is fine (no logo); otherwise null when it is not usable. */
export function cleanEmailLogo(v: unknown): string | null {
  const x = typeof v === 'string' ? v.trim() : '';
  if (!x) return '';
  return LOGO_RE.test(x) && !x.includes('..') ? x : null;
}

/** The logo as an absolute address for the email, or '' when none is set (or the stored value is unusable). */
export function emailLogoUrl(v: unknown): string {
  const x = cleanEmailLogo(v);
  if (!x) return '';
  return x.startsWith('/') ? `${CMS_URL.replace(/\/+$/, '')}${x}` : x;
}

export const emailStyle = (v: unknown): EmailStyle => (v === 'dark' ? 'dark' : 'light');

/** The dark frame's colours. */
export const DARK = { page: '#000000', card: '#0f0f10', border: '#262628', text: '#e4e4e7', muted: '#a1a1aa', heading: '#f7931a' } as const;

const DARK_MAP: Record<string, string> = {
  '#18181b': '#f4f4f5', '#52525b': DARK.muted, '#71717a': DARK.muted, '#888': DARK.muted, '#888888': DARK.muted,
  '#e4e4e7': '#2a2a2e', '#eee': '#2a2a2e', '#eeeeee': '#2a2a2e', '#f4f4f5': '#1c1c1f', '#c2410c': '#f7931a',
  '#fff': DARK.card, '#ffffff': DARK.card,
};

/** Light email HTML made dark: colours in style attributes are remapped, and headings turn Bitcoin orange. */
export function darkEmail(html: string): string {
  return html
    .replace(/<(h1|h2)( style="|>)/g, (_m, tag: string, rest: string) => (rest === '>' ? `<${tag} style="color:${DARK.heading}">` : `<${tag} style="color:${DARK.heading};`))
    .replace(/style="([^"]*)"/g, (_m, st: string) => `style="${st.replace(/#[0-9a-fA-F]{3,8}\b/g, (c) => DARK_MAP[c.toLowerCase()] ?? c)}"`);
}
