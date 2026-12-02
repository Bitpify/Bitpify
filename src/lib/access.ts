// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { createRemoteJWKSet, jwtVerify } from 'jose';
import type { Env } from '../types';

// Verifies the Cloudflare Access JWT (Cf-Access-Jwt-Assertion) against the
// team's JWKS and the application AUD.
const jwks = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

function issuer(raw?: string): string | null {
  const v = raw?.trim().replace(/\/+$/, '') ?? '';
  if (!v) return null;
  try {
    const u = new URL(v);
    if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash || (u.pathname !== '/' && u.pathname !== '')) return null;
    return u.origin;
  } catch {
    return null;
  }
}

export const accessConfigured = (env: Env) => !!(issuer(env.CF_ACCESS_TEAM_DOMAIN) && env.CF_ACCESS_AUD?.trim());

/**
 * The email Cloudflare Access verified for this request, lower-cased, or null
 * (no valid JWT, or an identity without an email such as a service token).
 */
export async function accessEmail(request: Request, env: Env): Promise<string | null> {
  const p = await verified(request, env);
  const e = typeof p?.email === 'string' ? p.email.trim().toLowerCase() : '';
  return e && e.length <= 254 ? e : null;
}

export async function hasAccess(request: Request, env: Env): Promise<boolean> {
  return (await verified(request, env)) !== null;
}

async function verified(request: Request, env: Env): Promise<Record<string, unknown> | null> {
  const iss = issuer(env.CF_ACCESS_TEAM_DOMAIN);
  const aud = env.CF_ACCESS_AUD?.trim() ?? '';
  const token = request.headers.get('cf-access-jwt-assertion')?.trim() ?? '';
  if (!iss || !aud || !token) return null;
  try {
    let set = jwks.get(iss);
    if (!set) { set = createRemoteJWKSet(new URL(`${iss}/cdn-cgi/access/certs`)); jwks.set(iss, set); }
    return (await jwtVerify(token, set, { issuer: iss, audience: aud })).payload as Record<string, unknown>;
  } catch {
    return null;
  }
}
