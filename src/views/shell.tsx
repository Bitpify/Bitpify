// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { CSP_EXTERNAL_SHELL } from '../lib/csp';
import type { Context } from 'hono';
import type { AppEnv } from '../types';
import { CSS } from './css';
import { StoreLayout } from './ui';

/**
 * Customer pages (/account…) are rendered inside the storefront's own frame:
 * the Astro page /cms-shell (starfield background, fonts, bottom header with
 * the account + cart icons). The Worker fetches it, caches it for 5 minutes,
 * and fills #cms-root / #cms-title / #cms-kicker / #cms-intro with HTMLRewriter.
 * If the frame can't be fetched, the standalone StoreLayout is used instead.
 */

const SCOPE = '.cms-acc';

/** Prefix every selector of a flat stylesheet with `scope` (handles @media; leaves @keyframes alone). */
export function scopeCss(css: string, scope: string): string {
  let out = '';
  let i = 0;
  while (i < css.length) {
    const open = css.indexOf('{', i);
    if (open === -1) break;
    const head = css.slice(i, open).trim();
    if (head.startsWith('@media') || head.startsWith('@supports')) {
      let depth = 1, j = open + 1;
      while (j < css.length && depth) { if (css[j] === '{') depth++; else if (css[j] === '}') depth--; j++; }
      out += `${head}{${scopeCss(css.slice(open + 1, j - 1), scope)}}`;
      i = j;
      continue;
    }
    if (head.startsWith('@')) {
      let depth = 1, j = open + 1;
      while (j < css.length && depth) { if (css[j] === '{') depth++; else if (css[j] === '}') depth--; j++; }
      out += css.slice(i, j);
      i = j;
      continue;
    }
    const close = css.indexOf('}', open);
    const body = css.slice(open + 1, close);
    const sel = head
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => {
        if (s === ':root' || s === 'html' || s === 'body') return scope;
        if (s === '*') return `${scope} *`;
        if (s.startsWith('::selection')) return `${scope} ${s}`;
        return `${scope} ${s}`;
      })
      .join(',');
    out += `${sel}{${body}}`;
    i = close + 1;
  }
  return out;
}

// Site look: glass cards on the starfield, Inter, 44 px touch targets.
const OVERRIDES = `
${SCOPE}{--surface:rgba(255,255,255,.05);--surface-2:rgba(255,255,255,.08);--surface-3:rgba(255,255,255,.12);
  --border:rgba(255,255,255,.1);--border-2:rgba(255,255,255,.2);--bg-2:rgba(0,0,0,.4);--r:16px;
  --font:"Inter Variable",Inter,ui-sans-serif,system-ui,sans-serif;color:var(--text);font:14px/1.5 var(--font);text-align:left;background:transparent;min-height:0}
${SCOPE} .card{backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);box-shadow:0 20px 40px -12px rgba(249,115,22,.12)}
${SCOPE} input[type=text],${SCOPE} input[type=email],${SCOPE} input[type=password],${SCOPE} input[type=tel],${SCOPE} select,${SCOPE} textarea{min-height:44px;border-radius:.5rem}
${SCOPE} .btn{min-height:40px;border-radius:999px}
${SCOPE} .btn-lg{min-height:46px}
${SCOPE} h1{font-size:20px}
${SCOPE} .page-narrow{max-width:520px}
${SCOPE} .acc{gap:24px}
${SCOPE} .acc-nav{border:1px solid var(--border);background:var(--surface);border-radius:var(--r);padding:6px;backdrop-filter:blur(6px)}
${SCOPE} .tbl th{background:rgba(255,255,255,.04)}
${SCOPE} .steps .st::before{border-color:rgba(255,255,255,.25)}
`;

let scoped: string | null = null;
const accountCss = () => (scoped ??= scopeCss(CSS, SCOPE) + OVERRIDES);

async function fetchShell(c: Context<AppEnv>): Promise<string | null> {
  // Only for an external storefront that serves its own frame; the built-in
  // storefront's layout (StoreLayout) is used otherwise.
  const configured = c.env.SITE_SHELL_URL;
  if (!configured || configured === 'off') return null;
  const url = configured;
  const cache = (globalThis as any).caches?.default as Cache | undefined;
  const key = new Request(url);
  try {
    const hit = cache ? await cache.match(key) : undefined;
    if (hit) return await hit.text();
    const r = await fetch(url, { headers: { Accept: 'text/html', 'User-Agent': 'bitpify/1.0' }, redirect: 'manual' });
    if (!r.ok) return null;
    const html = await r.text();
    if (!html.includes('id="cms-root"')) return null;
    if (cache) {
      c.executionCtx.waitUntil(cache.put(key, new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=300' } })));
    }
    return html;
  } catch (e) {
    console.error('cms-shell fetch failed', e);
    return null;
  }
}

export async function renderAccountPage(
  c: Context<AppEnv>,
  opts: { title: string; heading?: string; kicker?: string; intro?: string; body: any; status?: number },
): Promise<Response> {
  const status = (opts.status ?? 200) as any;
  const shell = await fetchShell(c);
  const turnstile = c.env.PUBLIC_TURNSTILE_SITE_KEY;
  if (!shell) {
    return c.html(
      <StoreLayout policies={c.var.policies} title={opts.title} settings={c.var.settings} customer={c.var.customer} flash={c.var.flash} turnstile={turnstile} active="account" theme={c.var.theme} editor={c.var.themeEditor}>
        <div class="account-head">
          <p class="kicker">{opts.kicker ?? `${c.var.settings.store_name} account`}</p>
          <h1>{opts.heading ?? opts.title}</h1>
          {opts.intro ? <p class="muted">{opts.intro}</p> : null}
        </div>
        {opts.body}
      </StoreLayout>,
      status,
    );
  }
  const flash = c.var.flash;
  const inner = await (
    <div class="cms-acc">
      {flash ? <div class={`flash flash-${flash.kind}`} role="status">{flash.msg}</div> : null}
      {opts.body}
    </div>
  ).toString();
  const canonical = `${(c.env.PUBLIC_URL || '').replace(/\/$/, '')}${new URL(c.req.url).pathname}`;
  const pageTitle = `${opts.title} | ${c.var.settings.store_name}`;
  const res = new HTMLRewriter()
    .on('title', { element: (e) => { e.setInnerContent(pageTitle); } })
    .on('meta[property="og:title"]', { element: (e) => { e.setAttribute('content', pageTitle); } })
    .on('link[rel="canonical"]', { element: (e) => { e.setAttribute('href', canonical); } })
    .on('meta[property="og:url"]', { element: (e) => { e.setAttribute('content', canonical); } })
    .on('head', { element: (e) => { e.append(`<style>${accountCss()}</style>`, { html: true }); } })
    .on('#cms-kicker', { element: (e) => { e.setInnerContent(opts.kicker ?? `${c.var.settings.store_name} account`); } })
    .on('#cms-title', { element: (e) => { e.setInnerContent(opts.heading ?? opts.title); } })
    .on('#cms-intro', { element: (e) => { e.setInnerContent(opts.intro ?? ''); } })
    .on('#cms-root', { element: (e) => { e.setInnerContent(String(inner), { html: true }); } })
    .on('body', {
      element: (e) => {
        e.append('<script src="/js/account.js" defer></script>', { html: true });
        if (turnstile) e.append('<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>', { html: true });
      },
    })
    .transform(new Response(shell, { headers: { 'content-type': 'text/html; charset=utf-8' } }));
  return c.body(res.body as any, status, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': CSP_EXTERNAL_SHELL });
}
