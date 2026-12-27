// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Checks a buyer's EU VAT number with VIES, the European Commission's service, and decides whether an order is sold
 * under reverse charge.
 *
 * REST contract ("Vies on-the-Web Endpoint", ec.europa.eu/assets/taxud/vow-information/swagger_publicVAT.yaml):
 * POST /check-vat-number with countryCode, vatNumber and, for a consultation number, requesterMemberStateCode and
 * requesterNumber. The answer has countryCode, vatNumber, requestDate, valid and requestIdentifier. A problem is
 * reported as { actionSucceed: false, errorWrappers: [{ error }] }, also with status 200.
 *
 * Only a clear "valid" ever takes VAT off. Anything else (invalid, VIES down, too slow, an answer that can't be read, too
 * many lookups from one address) leaves VAT on, and never stops the sale.
 */
import type { D1Database } from '@cloudflare/workers-types';
import { parseBuyerVat, parseEuVat, reverseBlocked, vatPrefix, type EuVatNumber, type NoReverse } from '../core/euVat.ts';
import type { Indexer } from '../core/seal.ts';
import { taxMode } from '../core/vat.ts';

export const VIES_URL = 'https://ec.europa.eu/taxation_customs/vies/rest-api/check-vat-number';
const TIMEOUT_MS = 6000;
const MINUTE = 60_000;
/** How long an answer is reused, so the totals preview and the order itself ask once. */
const KEEP_MS = { valid: 60 * MINUTE, invalid: 10 * MINUTE, unavailable: MINUTE } as const;
/** Lookups one address can cause per hour; answers from the cache don't count. */
export const VIES_PER_IP_HOUR = 20;
/** The throttle key of an address (a keyed hash, never the address), shared by the totals preview and checkout. */
export const viesKey = async (indexer: Indexer, ip: string | null | undefined): Promise<string> => `vies:${ip ? (await indexer(`ip:${ip}`)).slice(0, 32) : 'none'}`;

type Answer = { status: keyof typeof KEEP_MS; date: string; id: string };

/** What the order keeps as evidence. Never the buyer's number. */
export type VatCheck = {
  status: Answer['status'];
  at: number;
  /** VIES's own date of the request, and its consultation number ('' when it gave none). */
  date: string;
  id: string;
  /** The shop's number the request was made with. */
  requester: string;
};

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[^\x20-\x7e]/g, '').trim().slice(0, max) : '');

/** One question to VIES. Never throws. */
export async function askVies(vat: EuVatNumber, shop: EuVatNumber, fetchImpl: typeof fetch = fetch): Promise<Answer> {
  const down: Answer = { status: 'unavailable', date: '', id: '' };
  const cc = vatPrefix(vat.country);
  try {
    const res = await fetchImpl(VIES_URL, {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ countryCode: cc, vatNumber: vat.number, requesterMemberStateCode: vatPrefix(shop.country), requesterNumber: shop.number }),
    });
    const raw = await res.text();
    if (raw.length > 20_000) return down;
    const b = JSON.parse(raw) as Record<string, unknown> | null;
    if (!b || typeof b !== 'object') return down;
    if (b.actionSucceed === false || Array.isArray(b.errorWrappers)) {
      const codes = (Array.isArray(b.errorWrappers) ? b.errorWrappers : []).map((e: any) => e?.error);
      return codes.length && codes.every((x) => x === 'INVALID_INPUT') ? { ...down, status: 'invalid' } : down;
    }
    if (res.status !== 200 || typeof b.valid !== 'boolean') return down;
    // An answer about another number is no answer.
    const echoed = String(b.vatNumber ?? '').toUpperCase().replace(/\s+/g, '');
    if (b.countryCode !== cc || (echoed !== vat.number && echoed !== vat.full)) return down;
    return { status: b.valid ? 'valid' : 'invalid', date: text(b.requestDate, 40), id: text(b.requestIdentifier, 60) };
  } catch {
    return down;
  }
}

/** The answer from the last minutes, or a new one. `claim` is asked before every request that leaves the shop. */
export async function checkVat(
  db: D1Database, indexer: Indexer, vat: EuVatNumber, shop: EuVatNumber,
  opts: { claim?: () => Promise<boolean>; fetchImpl?: typeof fetch; now?: number } = {},
): Promise<VatCheck> {
  const now = opts.now ?? Date.now();
  const key = await indexer(`vies:${shop.full}:${vat.full}`);
  const row = await db.prepare('SELECT valid, request_date, request_id, checked_at FROM vies_checks WHERE key = ?1').bind(key)
    .first<{ valid: number | null; request_date: string; request_id: string; checked_at: number }>();
  if (row) {
    const status = row.valid === 1 ? 'valid' : row.valid === 0 ? 'invalid' : 'unavailable';
    if (row.checked_at <= now && now - row.checked_at < KEEP_MS[status]) return { status, at: row.checked_at, date: row.request_date, id: row.request_id, requester: shop.full };
  }
  if (opts.claim && !(await opts.claim())) return { status: 'unavailable', at: now, date: '', id: '', requester: shop.full };
  const a = await askVies(vat, shop, opts.fetchImpl);
  await db.batch([
    db.prepare('DELETE FROM vies_checks WHERE checked_at < ?1').bind(now - 24 * 60 * MINUTE),
    db.prepare(`INSERT INTO vies_checks (key, valid, request_date, request_id, checked_at) VALUES (?1, ?2, ?3, ?4, ?5)
      ON CONFLICT(key) DO UPDATE SET valid = excluded.valid, request_date = excluded.request_date, request_id = excluded.request_id, checked_at = excluded.checked_at`)
      .bind(key, a.status === 'valid' ? 1 : a.status === 'invalid' ? 0 : null, a.date, a.id, now),
  ]);
  return { ...a, at: now, requester: shop.full };
}

type TaxSettings = { tax_mode?: string; tax_vat_number?: string };
/** The shop's own VAT number (Settings → Taxes), when it is a valid EU one. */
export const shopVat = (s: TaxSettings): EuVatNumber | null => parseEuVat(s.tax_vat_number);

export type VatDecision = {
  reverse: boolean;
  /** Why not, for the buyer and staff; 'reverse' when it applies. */
  why: 'reverse' | NoReverse | 'invalid' | 'unavailable';
  /** The number as it is stored (with its prefix); null when none was given. */
  vatId: string | null;
  check: VatCheck | null;
};

/**
 * Reverse charge or not, decided on the server each time an order is priced. `vatId` is what the buyer typed. Throws
 * nothing: a failure means VAT is charged.
 */
export async function decideVat(
  db: D1Database, indexer: Indexer, s: TaxSettings,
  input: { vatId: string | null | undefined; country: string | null | undefined; pickup?: boolean },
  opts: { claim?: () => Promise<boolean>; fetchImpl?: typeof fetch; now?: number } = {},
): Promise<VatDecision> {
  const typed = (input.vatId ?? '').trim();
  const buyer = parseBuyerVat(typed, input.country);
  const shop = shopVat(s);
  const vatId = buyer?.full ?? (typed || null);
  const blocked = reverseBlocked({ taxed: taxMode(s) !== 'off', shop, buyerCountry: input.country, buyer, pickup: input.pickup });
  if (blocked) return { reverse: false, why: blocked, vatId, check: null };
  let check: VatCheck;
  try {
    check = await checkVat(db, indexer, buyer!, shop!, opts);
  } catch {
    console.warn('VAT number check failed');
    check = { status: 'unavailable', at: opts.now ?? Date.now(), date: '', id: '', requester: shop!.full };
  }
  return { reverse: check.status === 'valid', why: check.status === 'valid' ? 'reverse' : check.status, vatId, check };
}

export function parseCheck(raw: string | null | undefined): VatCheck | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as VatCheck;
    return v && typeof v.status === 'string' && Number.isFinite(v.at) ? v : null;
  } catch { return null; }
}
