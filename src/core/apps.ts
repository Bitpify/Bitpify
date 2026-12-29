// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * An app's manifest (docs/apps.md): who made it, what it wants to read and change, and the addresses the shop talks to. Pure.
 * An app runs on its developer's server. Nothing in a manifest is code, and nothing of it is loaded into the shop's pages.
 */
import { API_SCOPES, type ApiScope } from '../lib/apiTokens.ts';
import { checkWebhookUrl, WEBHOOK_EVENTS, type WebhookEvent } from './webhooks.ts';

export const APP_FORMAT = 'bitpify-app';
export const APP_LIMITS = { apps: 20, bytes: 64 * 1024, name: 40, about: 300, developer: 60, why: 200, links: 4, label: 30, url: 400 };
export const APP_HANDLE_RE = /^[a-z0-9](?:[a-z0-9-]{1,38})[a-z0-9]$/;

export type AppPlace = 'order' | 'product';
export type AppLink = { place: AppPlace; label: string; url: string };
export type AppManifest = {
  handle: string; name: string; about: string;
  developer: { name: string; website: string; support: string; privacy: string };
  scopes: ApiScope[]; why: Partial<Record<ApiScope, string>>; events: WebhookEvent[];
  connectUrl: string; webhookUrl: string; openUrl: string; links: AppLink[];
};

/** What the owner reads before saying yes. */
export const SCOPE_WORDS: Record<ApiScope, string> = {
  'products:read': 'See your products, drafts included, and their prices. Not what they cost you.',
  'products:write': 'Change products: names, descriptions, prices, and whether they are for sale.',
  'inventory:read': 'See how many you have in stock.',
  'inventory:write': 'Change how many you have in stock.',
  'orders:read': 'See orders: items, amounts, country and tags. Not who bought them.',
  'orders:write': 'Mark orders as shipped or delivered, tag them, add notes and cancel them. Never refund.',
  'checkout:read': 'See what it added to your checkout, and the names of your delivery options.',
  'checkout:write': 'Add texts, questions and tick boxes to your checkout, and rules that stop an order or hide a delivery option. What buyers read waits for your yes each time.',
  'buyers:read': 'See the name, email, phone number and address of the buyer of an order, and what they answered to its own questions at checkout.',
};
/** Rights that can cost money or expose people: shown apart. */
export const STRONG: ReadonlySet<ApiScope> = new Set(['products:write', 'orders:write', 'checkout:write', 'buyers:read']);

/** What an app must be allowed to read to hear about an event, or to have a link there. */
const EVENT_NEEDS = (e: WebhookEvent): ApiScope => (e.startsWith('review.') ? 'products:read' : 'orders:read');
const PLACE_NEEDS: Record<AppPlace, ApiScope> = { order: 'orders:read', product: 'products:read' };
const reads = (scopes: readonly ApiScope[], s: ApiScope) => scopes.includes(s) || scopes.includes(s.replace(':read', ':write') as ApiScope);

export const line = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** Why the shop won't talk to this address, or null. `local`: a shop in development may use an app on the same computer. */
export function checkAppUrl(v: string, local = false): string | null {
  if (local) { try { const u = new URL(v); if (u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname)) return null; } catch { /* below */ } }
  return checkWebhookUrl(v);
}

/** Reads a manifest fetched from `from`. Everything the shop will call or link to must be on that same host. */
export function readManifest(raw: unknown, from: string, local = false): { ok: true; app: AppManifest } | { ok: false; error: string } {
  const no = (error: string) => ({ ok: false as const, error }), m = raw as Record<string, any> | null;
  if (!m || typeof m !== 'object' || m.format !== APP_FORMAT) return no('That address does not answer with an app.');
  if (m.version !== 1) return no('This app needs a newer Bitpify. Update your shop first.');
  const handle = typeof m.id === 'string' ? m.id : '', name = line(m.name, APP_LIMITS.name), dev = m.developer && typeof m.developer === 'object' ? m.developer : {};
  if (!APP_HANDLE_RE.test(handle)) return no('The app has no valid id: 3 to 40 lowercase letters, digits and hyphens.');
  if (!name || !line(m.about, 1) || !line(dev.name, 1)) return no('The app does not say its name, what it does or who made it.');
  const odd = [...list(m.scopes)].find((s) => !(API_SCOPES as readonly unknown[]).includes(s));
  if (odd !== undefined) return no(`The app asks for something this version of Bitpify does not know: ${line(String(odd), 40)}.`);
  const scopes = API_SCOPES.filter((s) => list(m.scopes).includes(s));
  if (!scopes.length) return no('The app does not say what it wants to read or change.');
  const oddEvent = list(m.events).find((e) => typeof e !== 'string' || !Object.hasOwn(WEBHOOK_EVENTS, e));
  if (oddEvent !== undefined) return no(`The app wants to hear about something this version of Bitpify does not send: ${line(String(oddEvent), 40)}.`);
  const events = (Object.keys(WEBHOOK_EVENTS) as WebhookEvent[]).filter((e) => list(m.events).includes(e)), deaf = events.find((e) => !reads(scopes, EVENT_NEEDS(e)));
  if (deaf) return no(`To hear about ${deaf} the app has to ask for ${EVENT_NEEDS(deaf)}.`);

  const host = new URL(from).host;
  /** '' when it is missing and may be; null when it is refused. */
  const at = (v: unknown, needed: boolean): string | null => {
    if (v === undefined || v === '') return needed ? null : '';
    if (typeof v !== 'string' || v.length > APP_LIMITS.url || checkAppUrl(v, local)) return null;
    return new URL(v).host === host && !v.includes('#') ? v : null;
  };
  const connectUrl = at(m.connect_url, true), webhookUrl = at(m.webhook_url, events.length > 0), openUrl = at(m.open_url, false);
  if (connectUrl === null) return no(`The app's connect_url is missing or not on ${host}.`);
  if (webhookUrl === null) return no(`The app's webhook_url is missing or not on ${host}.`);
  if (openUrl === null) return no(`The app's open_url is not on ${host}.`);
  const links: AppLink[] = [];
  for (const l of list(m.links) as Record<string, unknown>[]) {
    const place = l?.place, url = at(l?.url, true), label = line(l?.label, APP_LIMITS.label);
    if ((place !== 'order' && place !== 'product') || !url || !label || links.length >= APP_LIMITS.links) return no(`A link of the app does not fit: each needs a place (order or product), a label and an address on ${host}, up to ${APP_LIMITS.links}.`);
    if (!reads(scopes, PLACE_NEEDS[place])) return no(`For a link on ${place}s the app has to ask for ${PLACE_NEEDS[place]}.`);
    links.push({ place, label, url });
  }
  /** A page about the developer, anywhere on the web. */
  const page = (v: unknown) => { try { const u = new URL(String(v)); return u.protocol === 'https:' && !u.username && u.href.length <= APP_LIMITS.url ? u.href : ''; } catch { return ''; } };
  const support = typeof dev.support === 'string' && /^[a-z0-9._+-]{1,64}@[a-z0-9.-]{3,120}$/i.test(dev.support) ? dev.support : page(dev.support);
  if (!support) return no('The app gives no way to reach its developer: developer.support is an email address or a page.');
  const privacy = page(dev.privacy);
  if (scopes.includes('buyers:read') && !privacy) return no('An app that reads who your buyers are must link to its privacy policy (developer.privacy).');
  const why: AppManifest['why'] = {};
  for (const s of scopes) { const w = line(m.why && typeof m.why === 'object' && Object.hasOwn(m.why, s) ? m.why[s] : '', APP_LIMITS.why); if (w) why[s] = w; }
  return { ok: true, app: { handle, name, about: line(m.about, APP_LIMITS.about), developer: { name: line(dev.name, APP_LIMITS.developer), website: page(dev.website), support, privacy }, scopes, why, events, connectUrl, webhookUrl, openUrl, links } };
}

/** What a new version of the manifest changes that the owner should read, in words. Empty: nothing to approve. */
export function manifestChanges(now: AppManifest, next: AppManifest): string[] {
  const out: string[] = [], more = next.scopes.filter((s) => !now.scopes.includes(s)), less = now.scopes.filter((s) => !next.scopes.includes(s));
  for (const s of more) out.push(`New: ${SCOPE_WORDS[s]}`);
  for (const s of less) out.push(`No longer: ${SCOPE_WORDS[s]}`);
  const ev = next.events.filter((e) => !now.events.includes(e));
  if (ev.length) out.push(`Also told about: ${ev.join(', ')}`);
  if (now.name !== next.name) out.push(`New name: ${next.name}`);
  if (now.developer.name !== next.developer.name) out.push(`New developer: ${next.developer.name}`);
  if (!out.length && JSON.stringify(now) !== JSON.stringify(next)) out.push('Texts, links or addresses changed. It asks for nothing more.');
  return out;
}
