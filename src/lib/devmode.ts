// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { AFTER_DEPLOY, setupAfterDeploy } from './setupAfterDeploy.ts';
import { sha256Hex, timingSafeEqual } from './crypto.ts';

/**
 * Local dev is an explicit opt-in, not a guess from PUBLIC_URL.
 *
 * Access, Turnstile and insecure cookies are relaxed only when DEV=1 and the
 * request URL's host is a localhost alias — host.docker.internal counts: it is
 * how a containerized dependency (BTCPay in regtest, docker-compose services)
 * calls the dev Worker on its host, and under DEV=1 it carries no more trust
 * than a spoofable `Host: localhost` already does. A Host header, when
 * present, must agree. A public host never takes that path, even if DEV=1 or
 * PUBLIC_URL is http://localhost.
 *
 * Outside that request, published placeholders from .dev.vars.example and
 * missing production settings refuse the Worker. Cron has no Host: example
 * config is allowed there only after this isolate has served a local-dev
 * request and has never served any other host.
 */

export function devFlagOn(env: { DEV?: string }): boolean {
  return (env.DEV ?? '').trim() === '1';
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', 'host.docker.internal']);

export function isLocalHostname(hostname: string): boolean {
  return LOCAL_HOSTS.has(hostname.toLowerCase());
}

/** Host header, without the port. IPv6 is `[::1]:port`. Anything else is rejected. */
export function hostnameFromHostHeader(host: string): string | null {
  const v = host.trim().toLowerCase();
  if (!v || /[\s/@]/.test(v)) return null;
  if (v.startsWith('[')) {
    const end = v.indexOf(']');
    if (end <= 1) return null;
    const rest = v.slice(end + 1);
    if (rest !== '' && !/^:\d+$/.test(rest)) return null;
    return v.slice(1, end);
  }
  const colon = v.lastIndexOf(':');
  if (colon !== -1) {
    if (!/^\d+$/.test(v.slice(colon + 1))) return null;
    return v.slice(0, colon);
  }
  return v;
}

function urlHostname(requestUrl: string): string | null {
  try {
    // Node's URL.hostname keeps the brackets on IPv6 (`[::1]`).
    return new URL(requestUrl).hostname.replace(/^\[|\]$/g, '').toLowerCase();
  } catch {
    return null;
  }
}

/**
 * True only for DEV=1 on a localhost request. PUBLIC_URL is not read.
 * The request URL's host must be localhost, 127.0.0.1, ::1 or the docker-host
 * alias host.docker.internal. A Host header, when the request has one, must
 * agree — a public Host cannot ride along on a localhost URL, and a localhost
 * Host cannot override a public URL. Internally built requests (the theme
 * preview) carry the URL and no Host header.
 */
export function isLocalDev(env: { DEV?: string }, requestUrl: string, hostHeader: string | null | undefined): boolean {
  if (!devFlagOn(env)) return false;
  const fromUrl = urlHostname(requestUrl);
  if (!fromUrl || !isLocalHostname(fromUrl)) return false;
  if (hostHeader == null || hostHeader.trim() === '') return true;
  const fromHost = hostnameFromHostHeader(hostHeader);
  return !!fromHost && isLocalHostname(fromHost);
}

/** No Turnstile secret is tolerated only on a local-dev request. */
export function skipTurnstile(
  env: { DEV?: string; TURNSTILE_SECRET_KEY?: string },
  requestUrl: string,
  hostHeader: string | null | undefined,
): boolean {
  if ((env.TURNSTILE_SECRET_KEY ?? '').trim()) return false;
  return isLocalDev(env, requestUrl, hostHeader);
}

/** Non-Secure cookies only for local dev that asked for them. A public host stays Secure. */
export function useInsecureCookies(
  env: { DEV?: string; DEV_INSECURE_COOKIES?: string },
  requestUrl: string,
  hostHeader: string | null | undefined,
): boolean {
  return env.DEV_INSECURE_COOKIES === '1' && isLocalDev(env, requestUrl, hostHeader);
}

/** Test-only per-IP cap. Ignored unless this request is local dev. */
export function localDevOrderIpLimit(
  env: { DEV?: string; ORDER_IP_LIMIT_PER_HOUR?: string },
  requestUrl: string,
  hostHeader: string | null | undefined,
): number | undefined {
  if (!isLocalDev(env, requestUrl, hostHeader)) return undefined;
  const n = Number(env.ORDER_IP_LIMIT_PER_HOUR);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

// Remembered for code that has no request of its own (mail, cron).
let mailThisRequest = false;
let sawLocalDevRequest = false;
let sawNonLocalRequest = false;

/** Call at the start of every fetch, after the config gate allows the request. */
export function noteDevRequest(env: { DEV?: string }, requestUrl: string, hostHeader: string | null | undefined): void {
  const local = isLocalDev(env, requestUrl, hostHeader);
  mailThisRequest = local;
  if (local) sawLocalDevRequest = true;
  else sawNonLocalRequest = true;
}

/** Log bearer links only while the request in progress is local dev. */
export function devMailAllowed(env: { DEV?: string }): boolean {
  return devFlagOn(env) && mailThisRequest;
}

/**
 * Cron may use example config only in an isolate that has served local dev
 * and has not served anything else. A public host, or DEV left on in
 * production, does not qualify.
 */
export function backgroundDevMode(env: { DEV?: string }): boolean {
  return devFlagOn(env) && sawLocalDevRequest && !sawNonLocalRequest;
}

export function resetDevRequestStateForTests(): void {
  mailThisRequest = false;
  sawLocalDevRequest = false;
  sawNonLocalRequest = false;
}

/**
 * sha256 of each published value in .dev.vars.example (every assignment except
 * DEV). The plaintext stays in that file; this list is only the digest, so a
 * misconfigured secret is never compared in a way we might print.
 */
export const PUBLISHED_PLACEHOLDER_SHA256: Readonly<Record<string, string>> = {
  PUBLIC_URL: '22218c97f317d050d0b18c9b7684b7dace6a3087f477f5c90c9d9b43132f7908',
  BTCPAY_URL: '051ac30511ac8b3ece21252712b5c18d1296480b16574799fa41c0a49000d180',
  BTCPAY_STORE_ID: 'b182676369c469cf9a5ec2a555fa5ea1c3cfb91c37ee17349e922a5bc3c82b1b',
  BTCPAY_API_KEY: '98483c6eb40b6c31a448c22a66ded3b5e5e8d5119cac8327b655c8b5c4836489',
  BTCPAY_WEBHOOK_SECRET: '609b97b03239401be8235dd68f4a53ea4e32183a775fb958b1c745e173586d73',
  ORDER_LINK_SECRET: 'eb34979e1120d7edc5e37df7bdfce0e20020d7ffb6d16534aad89752155c043a',
  PASSWORD_PEPPER: '92f0fe0f36aa30a7a27768307554181b9fa72f053a58d0ba5a170971a8a9602f',
  ADMIN_SETUP_TOKEN: '6fb9a6d80965925e6e4355fa165ae6451b7d7210846007de5c75bbc2daff9ec9',
  ADMIN_CLAIM_SECRET: 'ec56ed982c250ef495f0918e51d98b016f97c54b461946b685643a0fa649ee47',
  NP_API_KEY: '74f399fc73956ee52db53cc10fd6be12addeca0b67515a0bca45b9f71e29097c',
  NP_ENDPOINT: '5042c7e51d7e5d6468b88eefba46abb12dbe13ad6c016522185f5daedf61b66c',
  DEV_INSECURE_COOKIES: '6b86b273ff34fce19d6b804eff5a3f5747ada4eaa22f1d49c01e52ddb7875b4b',
  PII_SEAL_PUBLIC_KEY: 'a5d3cd4934d96d89deb07b593f5554848bb9cdc828d4829f1b7fa09bd5bd1426',
  PII_SEAL_PRIVATE_KEY: '80e2db4eb1bf43e1c39251396735761097394bf9705fa09d004497d446f1c4e6',
  PII_INDEX_KEY: '307afd1eb07b47efde7fb87773cd4e94e4aa142ccec63cd43ebacad7e52046f0',
};

/**
 * Must be set when this request is not local dev. Optional integrations stay optional.
 * BTCPay is not on the list: the owner can connect it in Admin → Settings → Payments after the first
 * sign-in, and until then the shop runs with checkout closed (routes/api.ts refuses orders).
 */
export const REQUIRED_PRODUCTION = [
  'PUBLIC_URL',
  'ORDER_LINK_SECRET',
  'PASSWORD_PEPPER',
  'PII_SEAL_PUBLIC_KEY',
  'PII_SEAL_PRIVATE_KEY',
  'PII_INDEX_KEY',
  'TURNSTILE_SECRET_KEY',
  'PUBLIC_TURNSTILE_SITE_KEY',
  'MAIL_FROM',
  'CF_ACCESS_TEAM_DOMAIN',
  'CF_ACCESS_AUD',
] as const;

function configured(env: object, name: string): string | undefined {
  const v = (env as Record<string, unknown>)[name];
  if (typeof v !== 'string') return undefined;
  const trimmed = v.trim();
  return trimmed === '' ? undefined : trimmed;
}

/**
 * Null when the Worker may serve. Otherwise a message that names each bad
 * variable and never includes a value. `devMode` is local dev for this
 * request, or `backgroundDevMode` for cron.
 */
export async function runtimeConfigError(env: object, devMode: boolean): Promise<string | null> {
  if (devMode) return null;
  const problems: string[] = [];
  const placeholder = new Set<string>();
  for (const [name, digest] of Object.entries(PUBLISHED_PLACEHOLDER_SHA256)) {
    const value = configured(env, name);
    if (value === undefined) continue;
    const got = await sha256Hex(value);
    if (got.length === digest.length && timingSafeEqual(got, digest)) {
      placeholder.add(name);
      problems.push(`${name} is set to a published placeholder`);
    }
  }
  // Managed hosting (ADMIN_WITHOUT_ACCESS=1): there is no Cloudflare Access in front of the admin.
  const managed = configured(env, 'ADMIN_WITHOUT_ACCESS') === '1';
  for (const name of REQUIRED_PRODUCTION) {
    if (placeholder.has(name)) continue;
    if (managed && name.startsWith('CF_ACCESS_')) continue;
    if (setupAfterDeploy(env) && AFTER_DEPLOY.includes(name)) continue;
    if (configured(env, name) === undefined) problems.push(`${name} is not set`);
  }
  if (problems.length === 0) return null;
  return `Refusing to serve: ${problems.join('; ')}.`;
}
