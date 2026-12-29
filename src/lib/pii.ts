// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Customer data at rest (SECURITY.md). Every name, address,
 * phone and email is stored sealed (src/lib/seal.ts, shared with the site).
 * Every `email` column in cms_* tables holds the email's BLIND INDEX (hex
 * HMAC), never the address, so lookups, joins and uniqueness keep working on
 * the index alone.
 *
 * Keys come from Worker config once per isolate:
 *   PII_SEAL_PUBLIC_KEY  (var)     seal
 *   PII_SEAL_PRIVATE_KEY (secret)  open; only this Worker has it
 *   PII_INDEX_KEY        (secret)  blind index; the site has it too
 * Without all three the Worker refuses to serve (see index.tsx).
 */
import type { Answer } from '../core/checkoutParts';
import type { Address, Customer, Env, OrderView } from '../types';
import {
  isSealed, loadIndexer, loadOpener, loadSealer, open, rowAad, seal,
  type Indexer, type Opener, type Sealer,
} from '../core/seal.ts';
import { SEALED } from '../core/stock.ts';

export { isSealed, SEALED };

type Keys = { sealer: Sealer; opener: Opener; indexer: Indexer };
let keys: Keys | null = null;
let failure: string | null = null;

/** Loads the keys once. Returns false (and remembers why) when any is missing or bad. */
export async function initPii(env: Env): Promise<boolean> {
  if (keys) return true;
  try {
    const [sealer, opener, indexer] = await Promise.all([
      loadSealer(env.PII_SEAL_PUBLIC_KEY), loadOpener(env.PII_SEAL_PRIVATE_KEY), loadIndexer(env.PII_INDEX_KEY),
    ]);
    if (!sealer || !opener || !indexer) { failure = 'PII_SEAL_PUBLIC_KEY, PII_SEAL_PRIVATE_KEY and PII_INDEX_KEY must all be set'; return false; }
    if (sealer.kid !== opener.kid) { failure = `public key ${sealer.kid} does not match private key ${opener.kid}`; return false; }
    keys = { sealer, opener, indexer };
    failure = null;
    return true;
  } catch (e: any) {
    failure = String(e?.message || e);
    return false;
  }
}

export const piiFailure = () => failure;
export const piiKeyId = () => keys?.sealer.kid ?? null;

function k(): Keys {
  if (!keys) throw new Error(`customer-data keys not loaded: ${failure ?? 'initPii() not called'}`);
  return keys;
}

/** For reserveOrder (admin-created orders). */
export const orderSealKeys = () => ({ sealer: k().sealer, indexer: k().indexer });

/** Blind index of an email. */
export const eidx = (email: string) => k().indexer(email);

export const sealRow = (table: string, id: string, value: unknown) => seal(k().sealer, value, rowAad(table, id));
export const openRow = <T>(table: string, id: string, blob: string) => open<T>(k().opener, blob, rowAad(table, id));

// ── Orders ──────────────────────────────────────────────────────────────
export type OrderPii = {
  name: string; email: string; address: string | null; city: string | null;
  postalCode: string | null; phone: string | null; note: string | null;
  /** Locker or parcel shop id (locker rates), and the order's pickup code (pickup rates). Absent on other orders. */
  locker?: string | null; pickupCode?: string | null;
  /** A business buyer's company name and VAT number (Settings → Taxes). Absent on other orders. */
  company?: string | null; vatId?: string | null;
  /** What the buyer answered to the shop's own questions at checkout (core/checkoutParts.ts). Absent when none were asked. */
  answers?: Answer[];
};

/** Fills buyer_* in memory from the sealed blob. Erased and legacy rows pass through. */
export async function openOrder<T extends OrderView | null>(o: T): Promise<T> {
  if (!o || !o.buyer_pii) return o;
  const p = await openRow<OrderPii>('orders', o.id, o.buyer_pii);
  o.buyer_name = p.name;
  o.buyer_email = p.email;
  o.buyer_address = p.address;
  o.buyer_city = p.city;
  o.buyer_postal_code = p.postalCode;
  o.buyer_phone = p.phone;
  o.buyer_note = p.note;
  o.buyer_locker = p.locker ?? null;
  o.pickup_code = p.pickupCode ?? null;
  o.buyer_company = p.company ?? null;
  o.buyer_vat_id = p.vatId ?? null;
  o.buyer_answers = p.answers ?? null;
  return o;
}

export async function openOrders<T extends OrderView>(rows: T[]): Promise<T[]> {
  for (const o of rows) await openOrder(o);
  return rows;
}

export async function sealOrderPii(id: string, p: OrderPii): Promise<{ pii: string; idx: string | null }> {
  return { pii: await sealRow('orders', id, p), idx: p.email ? await eidx(p.email) : null };
}

// ── Accounts ────────────────────────────────────────────────────────────
export type CustomerPii = { email: string; first_name: string; last_name: string; phone: string };

/**
 * Row → in-memory customer: `email` becomes the real address and
 * `email_key` keeps the stored blind index for queries.
 */
export async function openCustomer(row: (Customer & { pii?: string | null }) | null): Promise<Customer | null> {
  if (!row) return null;
  const key = row.email;
  if (!row.pii) return { ...row, email_key: key };
  const p = await openRow<CustomerPii>('cms_customers', row.id, row.pii);
  return { ...row, email: p.email, first_name: p.first_name, last_name: p.last_name, phone: p.phone, email_key: key };
}

export const sealCustomer = (id: string, p: CustomerPii) => sealRow('cms_customers', id, p);

export type AddressPii = { name: string; phone: string; country: string; city: string; address: string; postal_code: string };

export async function openAddress<T extends (Address & { pii?: string | null }) | null>(a: T): Promise<T> {
  if (!a || !a.pii) return a;
  Object.assign(a, await openRow<AddressPii>('cms_addresses', a.id, a.pii));
  return a;
}

export const sealAddress = (id: string, p: AddressPii) => sealRow('cms_addresses', id, p);

// ── Newsletter and staff notes (keyed by blind index) ───────────────────
export async function subscriberEmail(row: { email: string; pii?: string | null }): Promise<string> {
  if (!row.pii) return row.email; // legacy, sealed by the backlog job
  return (await openRow<{ email: string }>('cms_subscribers', row.email, row.pii)).email;
}

export const sealSubscriber = (key: string, email: string) => sealRow('cms_subscribers', key, { email });

export async function openNote(row: { email: string; note: string; tags: string; pii?: string | null } | null) {
  if (!row) return null;
  if (!row.pii) return row;
  const p = await openRow<{ note: string; tags: string }>('cms_customer_notes', row.email, row.pii);
  return { ...row, note: p.note, tags: p.tags };
}

export const sealNote = (key: string, note: string, tags: string) => sealRow('cms_customer_notes', key, { note, tags });
