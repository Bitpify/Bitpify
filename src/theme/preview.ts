// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Renders storefront pages with a theme that isn't live: the theme editor's
 * preview. The admin route builds an internal Request, registers the theme
 * for it here, and runs it through the app; index.tsx's middleware picks the
 * theme up with previewOf(). Requests from outside can never be in this
 * WeakMap, so no header or parameter can switch the theme on the live site.
 */
import type { Hono } from 'hono';
import type { AppEnv } from '../types';
import type { Theme } from './schema';

const previews = new WeakMap<Request, { theme: Theme }>();
let app: Hono<AppEnv> | null = null;

export const setPreviewApp = (a: Hono<AppEnv>) => { app = a; };
export const previewOf = (req: Request) => previews.get(req) ?? null;

/** Storefront paths the editor can preview. */
export const PREVIEW_PAGES: Record<string, string> = { home: '/', shop: '/shop', collections: '/collections', cart: '/shop/cart', pay: '/pay-with-bitcoin', account: '/account/login', password: '/password' };

export async function renderPreview(source: Request, path: string, theme: Theme, env: AppEnv['Bindings'], ctx: Parameters<Hono<AppEnv>['fetch']>[2]): Promise<Response> {
  if (!app) throw new Error('preview app not set');
  const url = new URL(path, source.url);
  const req = new Request(url, { method: 'GET', headers: { cookie: source.headers.get('cookie') ?? '', accept: 'text/html' } });
  previews.set(req, { theme });
  const res = await app.fetch(req, env, ctx);
  // Framed by the editor (same origin only), never cached.
  const headers = new Headers(res.headers);
  headers.set('content-security-policy', (headers.get('content-security-policy') ?? '').replace("frame-ancestors 'none'", "frame-ancestors 'self'"));
  headers.set('x-frame-options', 'SAMEORIGIN');
  headers.set('cache-control', 'no-store');
  headers.set('x-robots-tag', 'noindex, nofollow');
  headers.delete('set-cookie');
  return new Response(res.body, { status: res.status, headers });
}
