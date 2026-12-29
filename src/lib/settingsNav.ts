// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import type { Admin } from '../types';
import { canOpen } from './permissions';

/** [key, title, description]. The key is the path under /admin/settings. In the order shown. */
export const SETTINGS_SECTIONS: readonly (readonly [string, string, string])[] = [
  ['general', 'Store details', 'Name, contact email, search description, time zone, low-stock alerts'],
  ['staff', 'Users and permissions', 'Staff accounts, what they can open, your sign-in and password'],
  ['checkout', 'Payments', 'Payment terms: confirmations, invoice window, reminders; payment app connection (Bitpify Payments or BTCPay Server)'],
  ['checkout-text', 'Checkout', 'Optional checkbox and the "Why shop with us" points'],
  ['checkout-blocks', 'Checkout questions and rules', 'Your own texts, questions and tick boxes at checkout, and when an order can’t be sent'],
  ['limits', 'Order limits', 'How much one buyer can hold before paying'],
  ['shipping', 'Shipping and delivery', 'Shipping zones, rates and carriers'],
  ['markets', 'Markets', 'Prices, and the currency they show in, by country'],
  ['locations', 'Locations', 'Where you keep stock, which places sell online and where they ship'],
  ['taxes', 'Taxes and duties', 'VAT rates by country, tax classes, business buyers, import duties and the tax report'],
  ['pos', 'Point of sale', 'Sell at a counter, paid in Bitcoin'],
  ['gift-cards', 'Gift cards', 'Sell codes that pay at checkout, and what is outstanding'],
  ['store-credit', 'Store credit', 'Balances customers can pay with, and what is outstanding'],
  ['reviews', 'Product reviews', 'Reviews with verified buyers, and the review request email'],
  ['notifications', 'Notifications', 'Email, Telegram, live tracking'],
  ['rules', 'Rules', 'When something happens, email staff or tag the order or customer'],
  ['emails', 'Email templates', 'Reword the order emails buyers receive'],
  ['custom-fields', 'Custom fields', 'Extra fields of your own on products and collections'],
  ['apps', 'Apps', 'Programs by other developers that you let into your shop'],
  ['api', 'API access', 'Tokens for your own programs: products, stock and orders'],
  ['webhooks', 'Webhooks', 'Send order events to your own systems'],
  ['policies', 'Policies', 'Refund, privacy, terms, shipping and contact pages'],
  ['privacy', 'Privacy & data', 'What is deleted when, order-request expiry, data access log'],
  ['activity', 'Activity log', 'Who changed products, discounts, shipping and the theme'],
];

/** The sections this person can open. */
export const visibleSettings = (admin: Pick<Admin, 'role' | 'permissions'>) =>
  SETTINGS_SECTIONS.filter(([k]) => canOpen(admin, `/admin/settings/${k}`));

/** Which section a path belongs to ('' for the index). Sign-in security pages highlight Users and permissions. */
export const settingsKeyOf = (path: string): string => {
  const seg = path.replace(/^\/admin\/settings\/?/, '').split('/')[0] ?? '';
  if (['passkeys', 'totp', 'sessions'].includes(seg)) return 'staff';
  return seg;
};
