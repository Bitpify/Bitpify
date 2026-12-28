// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * What FedEx, UPS and DHL Express have in common: access tokens, one JSON request, the shop's sender, and addresses.
 *
 * An access token is kept in this isolate's memory only. It is never written to the database, where a copy of the
 * data would hold it.
 */
import { callCarrier, carrierText, parseJson } from './http';
import type { CarrierSettings } from './settings';
import { CarrierRefused, CarrierUnsure, type LabelTo } from './types';

/** The reasons a carrier gave, from its own error format. */
export type Why = (j: any) => (string | undefined)[];

const reason = (bytes: Uint8Array, why: Why) => { try { return carrierText(why(JSON.parse(new TextDecoder().decode(bytes))).filter(Boolean).join('; '), 130); } catch { return ''; } };

export interface Ask { name: string; fetchImpl: typeof fetch; url: string; init: RequestInit; ms: number; why: Why }

/** One request with a JSON answer. A 4xx is a decision, and nothing was made; anything else without an answer is unclear. */
export async function askJson(a: Ask): Promise<any> {
  const res = await callCarrier(a.name, a.fetchImpl, a.url, a.init, a.ms);
  if (res.status >= 200 && res.status < 300) return parseJson(a.name, res.bytes);
  if (res.status >= 400 && res.status < 500 && res.status !== 408) {
    const why = reason(res.bytes, a.why);
    if (res.status === 401 || res.status === 403) throw new CarrierDenied(`${a.name} did not accept the keys or the account${why ? `: ${why}` : ''}. Check that they belong to the environment you use (test or live).`);
    if (res.status === 404) throw new CarrierNotFound(`${a.name}: ${why || 'not found'}`);
    if (res.status === 429) throw new CarrierRefused(`${a.name} takes no more requests right now. Try again later.`);
    throw new CarrierRefused(`${a.name}: ${why || `refused (${res.status})`}`);
  }
  throw new CarrierUnsure(`${a.name} answered with an error (${res.status}).`);
}
export class CarrierDenied extends CarrierRefused {}
export class CarrierNotFound extends CarrierRefused {}

// ── Access tokens ───────────────────────────────────────────────────────
const tokens = new Map<string, { token: string; until: number }>();
/** Tests. */
export const forgetTokens = () => tokens.clear();

/**
 * The token for these keys, from memory or by asking. A failure means the real request was never sent, so it is always
 * a refusal, never an unclear answer.
 */
export async function accessToken(a: Omit<Ask, 'why'> & { id: string }): Promise<string> {
  const key = `${a.url}|${a.id}`;
  const kept = tokens.get(key);
  if (kept && kept.until > Date.now()) return kept.token;
  let j: any;
  try { j = await askJson({ ...a, why: () => [] }); } catch (e) {
    throw new CarrierRefused(e instanceof CarrierDenied || (e instanceof CarrierRefused && !/requests/.test(e.message)) ? `${a.name} did not accept the keys. Check them under Settings → Notifications, and that they belong to the environment you use (test or live).` : `${a.name} did not answer the sign-in, so nothing was sent.`);
  }
  const token = String(j?.access_token ?? ''), life = Number(j?.expires_in);
  if (!/^[\x21-\x7e]{8,8000}$/.test(token)) throw new CarrierRefused(`${a.name} gave no access token, so nothing was sent.`);
  // A minute of margin, and never longer than an hour whatever the answer says.
  tokens.set(key, { token, until: Date.now() + (Math.min(3600, Number.isFinite(life) && life > 0 ? life : 0) - 60) * 1000 });
  return token;
}

/** Runs `ask` with a token. One that the carrier no longer takes is asked for again, once: a denied request did nothing. */
export async function withToken<T>(a: Omit<Ask, 'why'> & { id: string }, ask: (token: string) => Promise<T>): Promise<T> {
  const token = await accessToken(a);
  try { return await ask(token); } catch (e) {
    if (!(e instanceof CarrierDenied)) throw e;
    tokens.delete(`${a.url}|${a.id}`);
    const next = await accessToken(a);
    if (next === token) throw e;
    return ask(next);
  }
}
export const form = (v: Record<string, string>) => new URLSearchParams(v).toString();

// ── Addresses ───────────────────────────────────────────────────────────
/** Countries whose addresses carriers want a two-letter state or province code for. */
const STATES = new Set(['US', 'CA', 'PR']);
export const needsState = (country: string) => STATES.has(country);

/** What is missing from the sender under Settings → Shipping → Carriers, or null. */
export function senderMissing(s: CarrierSettings['sender']): string | null {
  if (!s.company || !s.name || !s.line1 || !s.city || !s.country) return 'the sender’s company or shop name, contact person, address, city and country';
  if (s.phone.replace(/\D/g, '').length < 6) return 'the sender’s phone number';
  if (needsState(s.country) && !/^[A-Z]{2}$/.test(s.state)) return 'the sender’s two-letter state or province code';
  return null;
}

/** A long address as lines of at most `max` characters, cut between words. Null when it doesn't fit. */
export function fitLines(parts: string[], max: number, count: number): string[] | null {
  const out: string[] = [];
  for (const p of parts.map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean)) {
    let line = '';
    for (const w of p.split(' ')) {
      if (w.length > max) return null;
      if (line && `${line} ${w}`.length > max) { out.push(line); line = w; } else line = line ? `${line} ${w}` : w;
    }
    out.push(line);
  }
  return out.length && out.length <= count ? out : null;
}

export interface Recipient { name: string; phone: string; email: string; lines: string[]; city: string; state: string; postalCode: string; country: string }
/** The recipient as staff entered it, checked. */
export function recipient(name: string, to: LabelTo, max: { line: number; lines: number; city: number; name: number; phoneOptional?: boolean }): Recipient {
  const t = (v: string | undefined) => (v ?? '').replace(/\s+/g, ' ').trim();
  const lines = fitLines([t(to.street), t(to.line2)], max.line, max.lines);
  const country = t(to.country), state = t(to.region).toUpperCase(), phone = t(to.phone);
  if (!t(to.name) || !t(to.street) || !t(to.city) || !country) throw new CarrierRefused('Enter the recipient’s name, address and city.');
  if (!lines) throw new CarrierRefused(`${name} takes up to ${max.lines} address lines of ${max.line} characters. Shorten the address.`);
  if (t(to.name).length > max.name) throw new CarrierRefused(`${name} takes a name of up to ${max.name} characters. Shorten it.`);
  if (t(to.city).length > max.city) throw new CarrierRefused(`${name} takes a city of up to ${max.city} characters. Shorten it.`);
  if (phone.replace(/\D/g, '').length < 6 && !(max.phoneOptional && !phone)) throw new CarrierRefused(`${name} needs the recipient’s phone number.`);
  if (needsState(country) && !/^[A-Z]{2}$/.test(state)) throw new CarrierRefused('Enter the two-letter state or province code, like CA.');
  return { name: t(to.name), phone, email: t(to.email), lines, city: t(to.city), state: needsState(country) ? state : '', postalCode: t(to.postalCode), country };
}

// ── Numbers and dates ───────────────────────────────────────────────────
export const money = (cents: number) => Math.round(cents) / 100;
export const kilos = (g: number) => Math.max(0.01, Math.round(g / 10) / 100);
/** Today, or Monday at a weekend, as YYYY-MM-DD: carriers refuse a day they don't collect on. */
export function shipDay(at = new Date()): string {
  const d = new Date(at);
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}
