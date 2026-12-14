// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** Store identity from store.config.ts, validated once at load. */
import config from 'bitpify-store-config';
import { isIanaTimeZone, resolveShopTz } from './time.ts';

const fail = (msg: string): never => { throw new Error(`store.config.ts: ${msg}`); };

const trim = (u: string) => u.replace(/\/+$/, '');

if (!/^https?:\/\/[^/]+$/.test(trim(config.store.shopUrl))) fail('store.shopUrl must be an origin like https://shop.example.com');
if (config.store.cmsUrl && !/^https?:\/\/[^/]+$/.test(trim(config.store.cmsUrl))) fail('store.cmsUrl must be an origin');
if (config.store.sourceUrl && !/^https:\/\/[^\s"'<>]+$/.test(config.store.sourceUrl)) fail('store.sourceUrl must be an https:// address');
if (!/^[A-Za-z0-9]{2,8}$/.test(config.identity.orderIdPrefix)) fail('identity.orderIdPrefix must be 2–8 letters or digits');
if (!/^[a-z0-9][a-z0-9.-]{1,40}$/.test(config.identity.sealDomain)) fail('identity.sealDomain must be 2–41 chars of a-z 0-9 . -');
// Prices are stored and charged in minor units, and every conversion assumes
// exactly two decimals: lib/btcpay.ts divides by 100 when creating an invoice
// and lib/orders.ts multiplies the reported amount by 100 when matching one.
// A zero-decimal (JPY) or three-decimal (KWD) code would create mispriced
// invoices that still verify as paid, and a typo would only fail at the first
// order. Say so here, once, at load.
const NO_TWO_DECIMALS = new Set(['BHD', 'BIF', 'CLP', 'DJF', 'GNF', 'IQD', 'ISK', 'JOD', 'JPY', 'KMF', 'KRW', 'KWD', 'LYD', 'OMR', 'PYG', 'RWF', 'TND', 'UGX', 'UYI', 'VND', 'VUV', 'XAF', 'XOF', 'XPF']);
if (!/^[A-Z]{3}$/.test(config.currency)) fail('currency must be an ISO 4217 code like EUR');
if (NO_TWO_DECIMALS.has(config.currency)) fail(`currency ${config.currency} has no two decimals, and prices are minor units: use a two-decimal code like EUR or USD`);

/** IANA zone for admin dates and the analytics day. Blank config means UTC. */
const FILE_TZ: string = (() => {
  try {
    return resolveShopTz(config.store.timeZone);
  } catch (e) {
    return fail(e instanceof Error ? e.message : 'store.timeZone is not an IANA time zone');
  }
})();

export const STORE_NAME = config.store.name;
export let SHOP_URL = trim(config.store.shopUrl);
export let CMS_URL = trim(config.store.cmsUrl || config.store.shopUrl);
export const ORDER_PREFIX = config.identity.orderIdPrefix;
export const SEAL_DOMAIN = config.identity.sealDomain;
/** Target of the storefront's "Powered by Bitpify" link: the source code (AGPL). store.sourceUrl, else the official repository. */
export const SOURCE_URL = config.store.sourceUrl || 'https://github.com/Bitpify/Bitpify';
export let PAYMENT_INFO_URL = config.store.paymentInfoUrl || `${trim(config.store.shopUrl)}/pay-with-bitcoin`;
/** Fixed input whose blind-index prefix lets shop and CMS compare PII_INDEX_KEY without revealing it. */
export const INDEX_CHECK = `${SEAL_DOMAIN}-index-check`;
export const DEFAULT_COUNTRY = config.shipping.defaultCountry ?? '';
export const FOOTER_NOTE = config.store.footerNote ?? '';
export const NAV_LINKS = config.store.navLinks ?? [];
export const TAGLINE = config.store.tagline ?? '';
/** The time zone and SEO description the owner can change in Admin → Settings: live values, set by loadSettings at the start of each request. */
export let SHOP_TZ: string = FILE_TZ;
export const FILE_STORE_DESCRIPTION = config.store.description ?? config.store.tagline ?? '';
export let STORE_DESCRIPTION = FILE_STORE_DESCRIPTION;
export const FILE_SHOP_TZ = FILE_TZ;
/**
 * Phone number at checkout, for orders that ship (digital-only orders never ask).
 * 'required' is the default and the old behaviour; 'optional' accepts an empty phone; 'off' does not ask and never keeps one.
 */
export type PhonePolicy = 'required' | 'optional' | 'off';
export const PHONE_POLICIES: readonly PhonePolicy[] = ['required', 'optional', 'off'];
export const parsePhonePolicy = (v: unknown): PhonePolicy => (PHONE_POLICIES as readonly unknown[]).includes(v) ? (v as PhonePolicy) : 'required';
export let PHONE_POLICY: PhonePolicy = 'required';
export function applyStoreSettings(s: { time_zone: string; store_description: string; checkout_ack: string; reassurance: string; phone_policy: string }) {
  PHONE_POLICY = parsePhonePolicy(s.phone_policy);
  SHOP_TZ = isIanaTimeZone(s.time_zone) ? s.time_zone : FILE_TZ;
  STORE_DESCRIPTION = s.store_description.trim() || FILE_STORE_DESCRIPTION;
  OPTIONAL_ACK = s.checkout_ack.trim() || FILE_OPTIONAL_ACK;
  REASSURANCE = parseReassurance(s.reassurance) ?? FILE_REASSURANCE;
}
export const FAVICON_URL = config.store.faviconUrl ?? '';
export type ReassuranceItem = { title: string; text: string; link?: { href: string; label: string } };
export const FILE_OPTIONAL_ACK = config.checkout?.optionalAck ?? '';
export const FILE_REASSURANCE: readonly ReassuranceItem[] = config.checkout?.reassurance ?? [];
/** The optional checkout checkbox and the "Why shop with us" items: store.config.ts defaults, replaced by what the owner saved in Admin → Settings → Checkout text. */
export let OPTIONAL_ACK = FILE_OPTIONAL_ACK;
/** Custom "Why shop with us" items; empty means the storefront defaults. */
export let REASSURANCE: readonly ReassuranceItem[] = FILE_REASSURANCE;

export const REASSURANCE_MAX = 4;
const safeHref = (h: string) => /^\/(?![/\\])/.test(h) || /^https:\/\/[^\s]+$/i.test(h);
/** Parses the saved JSON; null when empty or not valid (callers then keep the file default). */
export function parseReassurance(json: string): ReassuranceItem[] | null {
  if (!json.trim()) return null;
  try {
    const a = JSON.parse(json);
    if (!Array.isArray(a) || a.length === 0 || a.length > REASSURANCE_MAX) return null;
    const out: ReassuranceItem[] = [];
    for (const x of a) {
      const title = typeof x?.title === 'string' ? x.title.trim() : '';
      const text = typeof x?.text === 'string' ? x.text.trim() : '';
      if (!title || !text || title.length > 60 || text.length > 240) return null;
      const href = typeof x?.link?.href === 'string' ? x.link.href.trim() : '';
      const label = typeof x?.link?.label === 'string' ? x.link.label.trim() : '';
      if (href || label) {
        if (!safeHref(href) || !label || label.length > 40) return null;
        out.push({ title, text, link: { href, label } });
      } else out.push({ title, text });
    }
    return out;
  } catch {
    return null;
  }
}
export let TURNSTILE_HOSTS: readonly string[] = config.store.turnstileHosts ?? [new URL(SHOP_URL).hostname];

/** Replaces the address from store.config.ts with one learned at runtime (lib/setupAfterDeploy.ts). */
export function setShopAddress(url: string) {
  SHOP_URL = trim(url);
  CMS_URL = trim(config.store.cmsUrl || SHOP_URL);
  PAYMENT_INFO_URL = config.store.paymentInfoUrl || `${SHOP_URL}/pay-with-bitcoin`;
  TURNSTILE_HOSTS = config.store.turnstileHosts ?? [new URL(SHOP_URL).hostname];
}

/** Absolute URL for a path on the storefront. */
export const shopLink = (path = '/') => `${SHOP_URL}${path.startsWith('/') ? '' : '/'}${path}`;

/** Storefront page of one product (same origin: a path). */
export const productLink = (slug: string) => (config.store.productPath ?? '/shop/{slug}').replace('{slug}', encodeURIComponent(slug));

/** Logo as configured (a site path or an https URL), or null. Pages and admin share the origin. */
export const LOGO_URL: string | null = config.store.logoUrl || null;

/** Origins images may load from (CSP img-src) besides 'self': an absolute logo URL's host. */
export const IMAGE_ORIGINS: string[] = /^https:\/\//.test(config.store.logoUrl ?? '') ? [new URL(config.store.logoUrl!).origin] : [];

/** "How paying with Bitcoin works": the configured page, else the built-in one. */
export const PAY_INFO_PATH = config.store.paymentInfoUrl || '/pay-with-bitcoin';
