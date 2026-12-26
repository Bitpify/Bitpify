// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import type { Admin, AppEnv, Settings } from '../types';
import { STORE_NAME } from '../core/store';
import { canOpen } from './permissions';
import { mailConfigured } from './mail';
import { btcpayReady } from './autoInvoice';

/**
 * The "Set up your store" cards on the admin home page. Off unless the host or owner sets the
 * `setup_cards` setting to 1. Generic: nothing here knows who runs the shop.
 */
export type SetupCardId = 'product' | 'design' | 'payments' | 'shipping' | 'email' | 'details';

export type SetupCard = { id: SetupCardId; title: string; text: string; href: string; button: string };

/** What the shop sells, from the `sells` setting: a comma list of physical, digital, subscriptions. Empty or unknown = physical. */
export function sellsOf(raw: string): { physical: boolean; digital: boolean; subscriptions: boolean } {
  const set = new Set(String(raw || '').toLowerCase().split(',').map((x) => x.trim()));
  const digital = set.has('digital'), subscriptions = set.has('subscriptions');
  return { physical: set.has('physical') || (!digital && !subscriptions), digital, subscriptions };
}

/** The cards in order, before any done-check. Shipping is left out for a shop with nothing to ship. */
export function setupCardList(sellsRaw: string): SetupCard[] {
  const sells = sellsOf(sellsRaw);
  const product: SetupCard = {
    id: 'product', title: 'Add a product',
    text: sells.subscriptions ? 'Add something to sell, or a product people subscribe to.' : 'Add the first thing you want to sell, with a photo and a price.',
    href: '/admin/products/new', button: 'Add product',
  };
  const payments: SetupCard = { id: 'payments', title: 'Connect payments', text: 'Connect Bitpify Payments or BTCPay Server so buyers can pay you in Bitcoin.', href: '/admin/settings/checkout', button: 'Connect payments' };
  const shipping: SetupCard = { id: 'shipping', title: 'Set shipping rates', text: 'Say where you ship and what each delivery costs.', href: '/admin/settings/shipping', button: 'Set rates' };
  const design: SetupCard = { id: 'design', title: 'Choose the design', text: 'Pick colors, fonts and a layout, then publish your store.', href: '/admin/theme', button: 'Open the design' };
  const email: SetupCard = { id: 'email', title: 'Set up email sending', text: 'So invoices, receipts and password resets reach your buyers.', href: '/admin/settings/notifications', button: 'Set up email' };
  const details: SetupCard = { id: 'details', title: 'Store details', text: 'Your store name and the email address buyers can write to.', href: '/admin/settings/general', button: 'Edit details' };
  return sells.physical ? [product, payments, shipping, design, email, details] : [product, payments, design, email, details];
}

/**
 * The cards still to do for this admin. Returns [] at once when the feature is off (no query runs),
 * and at most three small `LIMIT 1` queries otherwise, run together.
 */
export async function pendingSetupCards(
  db: D1Database, env: AppEnv['Bindings'], s: Settings, admin: Pick<Admin, 'role' | 'permissions'>,
): Promise<SetupCard[]> {
  if (Number(s.setup_cards) !== 1) return [];
  const cards = setupCardList(s.sells).filter((card) => canOpen(admin, card.href));
  if (!cards.length) return [];
  const has = (id: SetupCardId) => cards.some((x) => x.id === id);
  const exists = async (table: string) => !!(await db.prepare(`SELECT 1 AS x FROM ${table} LIMIT 1`).first());
  const [product, design, shipping] = await Promise.all([
    has('product') ? exists('products') : false,
    has('design') ? exists('theme_history') : false, // a row is added each time the theme is published
    has('shipping') ? exists('shipping_rates') : false,
  ]);
  const done: Record<SetupCardId, boolean> = {
    product, design, shipping,
    payments: btcpayReady(env),
    email: mailConfigured(env),
    details: s.store_name.trim() !== '' && s.store_name.trim().toLowerCase() !== STORE_NAME.trim().toLowerCase() && s.contact_email.trim() !== '',
  };
  return cards.filter((x) => !done[x.id]);
}
