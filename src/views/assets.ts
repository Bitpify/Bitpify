// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Stylesheets as cacheable files. They used to be inlined in every page (about 80 KB of HTML that no cache could
 * keep). Now each is served once from /css/<name>.<hash>.css with a one-year immutable cache: the hash is of the
 * content, so a new deploy with new styles gets a new URL. Only the per-shop theme variables stay inline.
 */
import { CSS, SHOP_CSS } from './css';
import { ADMIN_SKIN } from './adminSkin';
import { THEME_CSS } from '../theme/css';
import { POS_CSS } from './posCss';

/** FNV-1a, 32 bit: a content fingerprint for the URL, not a security hash. */
function fingerprint(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36);
}

const STORE = CSS + SHOP_CSS + THEME_CSS;
// The admin's look sits on top of the shared base; the storefront never loads it.
const ADMIN = CSS + ADMIN_SKIN;
export const STORE_CSS_URL = `/css/store.${fingerprint(STORE)}.css`;
export const ADMIN_CSS_URL = `/css/admin.${fingerprint(ADMIN)}.css`;
/** The till (routes/admin/pos.tsx), on top of the admin stylesheet. */
export const POS_CSS_URL = `/css/pos.${fingerprint(POS_CSS)}.css`;

/** The stylesheet for a /css/ path, or null (an old fingerprint is a 404, so a stale URL never gets new content cached under it). */
export function stylesheet(path: string): string | null {
  if (path === STORE_CSS_URL) return STORE;
  if (path === ADMIN_CSS_URL) return ADMIN;
  if (path === POS_CSS_URL) return POS_CSS;
  return null;
}
