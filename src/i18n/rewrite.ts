// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { localizeAbsolute, localizeHref } from './routing.ts';

export type Localize = {
  /** `/fr` on a prefixed page, '' on the default language. */
  prefix: string;
  origin: string;
  /** hreflang links for <head>, already escaped HTML; '' for none. */
  head: string;
  /** The language switcher, already escaped HTML, put at the end of <body>; '' for none. */
  switcher: string;
};

/**
 * Rewrites a rendered storefront page for its language, so templates keep writing plain `/shop/…` links:
 * same-site links and form targets get the prefix, the canonical and og:url point at this language, and the hreflang
 * links and the switcher are added. The page's own text was already translated while it rendered (t()).
 */
export function localizeHtml(res: Response, o: Localize): Response {
  const attr = (name: string) => ({
    element(e: Element) {
      const v = e.getAttribute(name);
      if (v) e.setAttribute(name, localizeHref(v, o.prefix));
    },
  });
  const abs = (name: string) => ({
    element(e: Element) {
      const v = e.getAttribute(name);
      if (v) e.setAttribute(name, localizeAbsolute(v, o.origin, o.prefix));
    },
  });
  let rw = new HTMLRewriter();
  if (o.prefix) {
    rw = rw
      .on('html', { element(e) { e.setAttribute('data-lang-prefix', o.prefix); } })
      .on('a[href]', attr('href'))
      .on('form[action]', attr('action'))
      .on('link[rel="canonical"]', abs('href'))
      .on('meta[property="og:url"]', abs('content'));
  }
  if (o.head) rw = rw.on('head', { element(e) { e.append(o.head, { html: true }); } });
  if (o.switcher) rw = rw.on('body', { element(e) { e.append(o.switcher, { html: true }); } });
  return rw.transform(res);
}
