// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * What the platform behind an AI assistant understands (UCP negotiation): its profile, fetched from the address in the
 * `UCP-Agent` header. It says which optional parts to answer with. It is no proof of who is asking, and nothing here
 * treats it as one: anyone may prepare a checkout, as anyone may fill a cart.
 *
 * The address comes from a stranger, so it is read like one: public https hosts on the usual port only, no redirects,
 * a short wait, a small answer, and a fixed number of fetches a minute, for each caller and for the whole shop. Good and bad results are
 * kept for a while in this isolate.
 */
import type { D1Database } from '@cloudflare/workers-types';
import { checkAppUrl } from '../core/apps';
import { readCapped } from '../core/http';
import { claimIpSlot } from '../core/placeOrder';
import { CAP_CART, CAP_CHECKOUT, CAP_DISCOUNT, CAP_FULFILLMENT, UCP_VERSION } from '../core/ucp';
import type { Speaks } from '../core/agentCheckout';

const TIMEOUT_MS = 5000, MAX_BYTES = 128 * 1024, KEEP_MS = 10 * 60_000, KEEP_FAILED_MS = 60_000, MAX_KEPT = 100, FETCHES_PER_MIN = 60, PER_CALLER = 6;
export type Failure = { status: 400 | 422 | 424 | 429; code: string; content: string };
type Found = { ok: true; profile: string; can: ReadonlySet<string> } | ({ ok: false } & Failure);
const kept = new Map<string, { until: number; found: Found }>();
/** Tests only. */
export const forgetAgents = () => kept.clear();

/** `profile="https://…"` out of the header (RFC 8941 dictionary). */
export function profileUrl(header: string | undefined): string | null {
  const m = /(?:^|[,\s])profile="([^"\\\s]{1,500})"/.exec(header ?? '');
  return m ? m[1]! : null;
}

/** The capabilities of a profile that this shop has too, at a version both speak; extensions only with what they extend. */
export function common(raw: unknown): { ok: true; can: Set<string> } | { ok: false; code: 'profile_malformed' | 'version_unsupported' } {
  const u = (raw as { ucp?: Record<string, unknown> } | null)?.ucp;
  if (!u || typeof u !== 'object' || typeof u.version !== 'string' || !u.capabilities || typeof u.capabilities !== 'object' || Array.isArray(u.capabilities)) return { ok: false, code: 'profile_malformed' };
  if (u.version !== UCP_VERSION) return { ok: false, code: 'version_unsupported' };
  const theirs = u.capabilities as Record<string, unknown>, has = (name: string) => Object.hasOwn(theirs, name) && Array.isArray(theirs[name]) && (theirs[name] as unknown[]).some((x) => (x as { version?: unknown } | null)?.version === UCP_VERSION);
  const can = new Set([CAP_CART, CAP_CHECKOUT, CAP_DISCOUNT, CAP_FULFILLMENT].filter(has));
  if (!can.has(CAP_CHECKOUT)) can.delete(CAP_FULFILLMENT);
  if (!can.has(CAP_CHECKOUT) && !can.has(CAP_CART)) can.delete(CAP_DISCOUNT);
  return { ok: true, can };
}
export const speaks = (can: ReadonlySet<string>): Speaks => ({ discount: can.has(CAP_DISCOUNT), fulfillment: can.has(CAP_FULFILLMENT) });

const bad = (status: Failure['status'], code: string, content: string): Found => ({ ok: false, status, code, content });

async function look(url: string, fetchImpl: typeof fetch): Promise<Found> {
  let text: string | null;
  try {
    const r = await fetchImpl(url, { redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS), headers: { accept: 'application/json', 'user-agent': 'Bitpify-UCP/1' } });
    if (r.status !== 200) { await r.body?.cancel().catch(() => {}); return bad(424, 'profile_unreachable', `The profile of the platform answered ${r.status}.`); }
    text = await readCapped(r as unknown as Request, MAX_BYTES);
  } catch { return bad(424, 'profile_unreachable', 'The profile of the platform could not be reached.'); }
  let raw: unknown;
  try { raw = JSON.parse(text ?? ''); } catch { return bad(422, 'profile_malformed', 'The profile of the platform is not valid.'); }
  const c = common(raw);
  if (c.ok) return { ok: true, profile: url, can: c.can };
  return c.code === 'version_unsupported' ? bad(422, c.code, `This shop speaks version ${UCP_VERSION} of UCP.`) : bad(422, c.code, 'The profile of the platform is not valid.');
}

export async function readAgent(db: D1Database, header: string | undefined, opts: { /** Who is asking, as a throttle key (lib/auth.ts ipKey): one caller must not use up what there is for all. */ caller?: string; local?: boolean; fetchImpl?: typeof fetch; now?: number } = {}): Promise<Found> {
  const url = profileUrl(header), now = opts.now ?? Date.now();
  if (!url || checkAppUrl(url, opts.local)) return bad(400, 'invalid_profile_url', 'The UCP-Agent header must name the profile of the platform: profile="https://…", on a public host.');
  const had = kept.get(url);
  if (had && had.until > now) return had.found;
  if ((opts.caller && !(await claimIpSlot(db, opts.caller, PER_CALLER, now, 60_000))) || !(await claimIpSlot(db, 'ucpprofile', FETCHES_PER_MIN, now, 60_000))) return bad(429, 'rate_limited', 'Too many new platforms at once. Try again in a minute.');
  const found = await look(url, opts.fetchImpl ?? fetch);
  if (kept.size >= MAX_KEPT) kept.delete(kept.keys().next().value!);
  kept.set(url, { until: now + (found.ok ? KEEP_MS : KEEP_FAILED_MS), found });
  return found;
}
