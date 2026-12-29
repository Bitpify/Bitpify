// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * POST /api/cms/cart/open: what of a cart that was made elsewhere can go in this browser's cart. It comes from a shop
 * front of the owner's own (the cart itself is in the link), or from an AI assistant (the link names one that is saved).
 */
import type { Context } from 'hono';
import type { AppEnv } from '../types';
import { openForBuyer } from './agentCheckout';
import { ipKey } from './auth';
import { cleanLines, priceLines } from './checkouts';
import { cleanReturnUrl, MAX_LINES, originsOf } from '../core/storefrontApi';
import { readCapped } from '../core/http';
import { chooseCountry } from '../routes/market';
import { MAX_CART_BYTES } from '../core/addons';
import { claimIpSlot } from '../core/placeOrder';
import { countryCode, countryName } from '../core/countries';

const PER_MIN = 60;

export async function openSentCart(c: Context<AppEnv>): Promise<Response> {
  c.header('cache-control', 'no-store');
  const s = c.var.settings, agents = !!s.ucp_catalog && !!s.ucp_checkout;
  if (!s.storefront_api && !agents) return c.json({ error: 'not_found' }, 404);
  if (!(c.req.header('content-type') || '').includes('application/json')) return c.json({ error: 'invalid' }, 400);
  if (!(await claimIpSlot(c.env.DB, await ipKey(c, 'sentcart'), PER_MIN, Date.now(), 60_000))) return c.json({ error: 'rate_limited' }, 429);
  const text = await readCapped(c.req.raw, MAX_CART_BYTES);
  let b: any;
  try { b = JSON.parse(text ?? ''); } catch { return c.json({ error: 'invalid' }, 400); }
  const made = agents && typeof b?.agent === 'string' ? await openForBuyer(c.env.DB, b.agent) : null;
  if (b?.agent !== undefined && !made) return c.json({ error: 'not_found' }, 404);
  if (made) b = made;
  else if (!s.storefront_api) return c.json({ error: 'not_found' }, 404);
  const sent = cleanLines(Array.isArray(b?.lines) ? b.lines.slice(0, MAX_LINES) : []);
  const lines = (await priceLines(c.env.DB, sent)).lines.filter((l) => l.available).map((l) => ({
    slug: l.slug, quantity: l.quantity, ...(l.plan ? { plan: l.plan, planLabel: l.planLabel } : {}), ...(l.amount !== undefined ? { amount: l.amount } : {}), ...(l.addons ? { addons: l.addons } : {}),
  }));
  // The country it was priced for: the shop goes on with those prices, and checkout starts from it.
  const country = countryCode(typeof b?.country === 'string' ? b.country.slice(0, 80) : '');
  if (country && c.var.settings.markets_on) chooseCountry(c, country);
  const codes = Array.isArray(b?.codes) ? b.codes.filter((x: unknown): x is string => typeof x === 'string' && /^[A-Za-z0-9_-]{3,40}$/.test(x)).slice(0, 5) : [];
  return c.json({ lines, all: lines.length === (Array.isArray(b?.lines) ? b.lines.length : 0), to: b?.to === 'checkout' ? 'checkout' : 'cart', codes, country: country ? countryName(country) : null, returnUrl: made ? null : cleanReturnUrl(b?.returnUrl, originsOf(s.storefront_origins)), ...(made ? { fields: made.fields, rate: made.rate } : {}) });
}
