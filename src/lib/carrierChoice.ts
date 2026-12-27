// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Which carriers a shop offers, and what a carrier id on an order means. Every page and email that shows a
 * carrier reads it here. An id is looked up in the merchant's own carriers (Settings), then store.config.ts,
 * then the directory (core/carrierList.ts), so an old order keeps its name and link when its carrier is no
 * longer offered. Everything is read from the settings passed in: nothing is kept between requests.
 */
import storeConfig from 'bitpify-store-config';
import { DIRECTORY, listedCarrier } from '../core/carrierList';
import type { Settings } from '../types';

export type OwnCarrier = { id: string; name: string; url: string };
/** `offered` is null until the owner saves a choice: the shop then offers the store.config.ts list. */
export type CarrierList = { offered: string[] | null; own: OwnCarrier[] };
export type CarrierInfo = { id: string; name: string; url: string | null; page: string | null };

export const OWN_LIMITS = { count: 30, name: 60, url: 300, offered: 300 } as const;
const OWN_ID = /^custom_[0-9a-f]{8}$/;

const cleanName = (v: string) => v.replace(/\s+/g, ' ').trim();

/** Checks a merchant's own carrier: a name, and an https address with `{n}` where the number goes. */
export function checkOwnCarrier(name: unknown, url: unknown): { ok: true; name: string; url: string } | { ok: false; error: string } {
  const n = cleanName(String(name ?? ''));
  const u = String(url ?? '').trim();
  const bad = (error: string) => ({ ok: false as const, error });
  if (!n || n.length > OWN_LIMITS.name || /[\p{Cc}\p{Cf}<>]/u.test(n)) return bad(`Give the carrier a name of up to ${OWN_LIMITS.name} characters, without < or >.`);
  if (u.length > OWN_LIMITS.url) return bad(`The tracking address is too long (up to ${OWN_LIMITS.url} characters).`);
  if (!/^https:\/\/[^/]/i.test(u) || /[\s\p{Cc}\p{Cf}<>"`\\]/u.test(u)) return bad('The tracking address starts with https:// and has no spaces, quotes or < >.');
  if (u.split('{n}').length !== 2) return bad('Put {n} exactly once in the address, where the tracking number goes.');
  try {
    const a = new URL(u.replace('{n}', 'a')), b = new URL(u.replace('{n}', 'b'));
    if (a.username || a.password) return bad('The tracking address can’t hold a user name or password.');
    // The number must never choose which site the link opens.
    if (a.host !== b.host || !a.hostname.includes('.')) return bad('Put {n} after the site’s name, such as https://carrier.example.com/track?n={n}.');
  } catch {
    return bad('That is not a web address.');
  }
  return { ok: true, name: n, url: u };
}

/** The saved setting. Anything damaged is dropped, so a bad row never breaks a page or renders a bad link. */
export function parseCarrierList(raw: string | null | undefined): CarrierList {
  const none: CarrierList = { offered: null, own: [] };
  if (!raw) return none;
  let v: any;
  try { v = JSON.parse(raw); } catch { return none; }
  if (!v || typeof v !== 'object') return none;
  const own: OwnCarrier[] = [];
  for (const c of Array.isArray(v.own) ? v.own : []) {
    if (!c || typeof c.id !== 'string' || !OWN_ID.test(c.id) || own.some((x) => x.id === c.id) || typeof c.name !== 'string' || typeof c.url !== 'string') continue;
    const ok = checkOwnCarrier(c.name, c.url);
    if (ok.ok) own.push({ id: c.id, name: ok.name, url: ok.url });
  }
  const offered = Array.isArray(v.offered) ? [...new Set<string>(v.offered.filter((x: unknown) => typeof x === 'string'))].slice(0, OWN_LIMITS.offered) : null;
  return { offered, own };
}

type S = Pick<Settings, 'carrier_list'>;

function find(list: CarrierList, id: string): CarrierInfo | null {
  if (id === 'other') return { id, name: 'Other', url: null, page: null };
  const own = list.own.find((c) => c.id === id);
  if (own) return { id, name: own.name, url: own.url, page: null };
  const file = storeConfig.carriers.find((c) => c.id === id);
  if (file) return { id, name: file.name, url: file.trackingUrl, page: null };
  const listed = listedCarrier(id);
  return listed ? { id, name: listed.name, url: listed.url, page: listed.page } : null;
}

export const carrierOf = (s: S, id: string | null | undefined): CarrierInfo | null => (id ? find(parseCarrierList(s.carrier_list), id) : null);

/** The name to show; an id nobody knows is shown as it is. */
export const carrierName = (s: S, id: string | null | undefined): string => carrierOf(s, id)?.name ?? id ?? '';

/** Where a tracking number leads: the carrier's link with the number in it, else its tracking page, else nothing. */
export function trackingLink(s: S, id: string | null | undefined, number: string | null | undefined): string | null {
  const c = number ? carrierOf(s, id) : null;
  if (!c) return null;
  return c.url ? c.url.replace('{n}', encodeURIComponent(number!)) : c.page;
}

/** The ids the shop offers, in the merchant's order. */
export function offeredIds(list: CarrierList): string[] {
  return (list.offered ?? storeConfig.carriers.map((c) => c.id)).filter((id) => id !== 'other' && find(list, id));
}

/** The choices when an order is marked shipped, ending with "Other". */
export function shipChoices(s: S): CarrierInfo[] {
  const list = parseCarrierList(s.carrier_list);
  return [...offeredIds(list), 'other'].map((id) => find(list, id)!);
}

/** Every other carrier in the built-in list, by name: a parcel can go with one the shop doesn't normally use. */
export function moreChoices(s: S): CarrierInfo[] {
  const list = parseCarrierList(s.carrier_list);
  const shown = new Set(offeredIds(list));
  const rest = [...storeConfig.carriers.map((c) => c.id), ...DIRECTORY.map((c) => c.id)].filter((id, i, all) => id !== 'other' && !shown.has(id) && all.indexOf(id) === i);
  return rest.map((id) => find(list, id)!).sort((a, b) => a.name.localeCompare(b.name, 'en'));
}
