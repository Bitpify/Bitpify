// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { IMAGE_ORIGINS } from '../core/store';

/**
 * Content-Security-Policy for every page Bitpify renders: shop, account and
 * admin. Scripts only from this origin (public/js) and Turnstile; there are
 * no inline scripts or inline event handlers anywhere, so an injected
 * <script> or onclick= can't run. Styles still allow inline style attributes,
 * which the templates use; they can't run code.
 */
const directives = (script: string) => [
  "default-src 'self'",
  `script-src ${script}`,
  "script-src-attr 'none'",
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' data: ${IMAGE_ORIGINS.join(' ')}`,
  "font-src 'self' data:",
  "connect-src 'self' https://mempool.space https://challenges.cloudflare.com",
  "frame-src 'self' https://challenges.cloudflare.com https://www.youtube-nocookie.com https://player.vimeo.com",
  "media-src 'self' https:",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "object-src 'none'",
].join('; ');

export const CSP = directives("'self' https://challenges.cloudflare.com");

/**
 * Storefront pages that don't load the bot check: the shop's own scripts never
 * write HTML from strings, so the browser may refuse that outright (Trusted
 * Types). Pages with Turnstile, accounts and the admin keep CSP.
 */
export const CSP_STOREFRONT = `${CSP}; require-trusted-types-for 'script'; trusted-types 'none'`;

/**
 * Account pages rendered inside an external storefront's own HTML
 * (SITE_SHELL_URL): that HTML may carry its own inline scripts, which Bitpify
 * can't vet, so these pages alone keep 'unsafe-inline' for scripts.
 */
export const CSP_EXTERNAL_SHELL = directives("'self' 'unsafe-inline' https://challenges.cloudflare.com").replace("script-src-attr 'none'; ", '');

/** The country picker can lead to the address of another market: a form may only be sent on to those. */
export const withFormTargets = (csp: string, origins: readonly string[]) => csp.replace("form-action 'self'", `form-action ${["'self'", ...origins].join(' ')}`);
