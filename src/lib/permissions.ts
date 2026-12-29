// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Staff permissions (SECURITY.md → Admin, docs/threat-model.md R8).
 *
 * The owner can do everything. Staff get the areas the owner ticks. One
 * middleware (routes/admin/index.tsx) checks every admin request against
 * `required()` below, which fails closed: a path it doesn't know is
 * owner-only, so a new admin route is never open to all staff by accident.
 */
import type { Admin } from '../types';

export const PERMISSIONS = [
  ['orders', 'Orders', "View, invoice, ship, edit and print orders. Shows buyers' names and addresses."],
  ['customers', 'Customers', 'Customer accounts and companies, staff notes, password resets and sign-outs.'],
  ['pos', 'Point of sale', "Sell at the counter and see today's counter sales, and exchange items when you turn that on. Nothing else: no other orders, customers or settings."],
  ['credit', 'Store credit and gift cards', "Remove a customer's store credit (needs Customers too; only the owner adds it), and disable, void or re-send gift cards."],
  ['export', 'Export customer data', 'Download orders, customers or subscribers as CSV, for the areas above they can open.'],
  ['products', 'Products and stock', 'Products, variants, photos, stock and collections.'],
  ['cost', 'Cost per item', 'See and edit what products cost you, and the margin. Also controls that column in CSV export and import.'],
  ['discounts', 'Discounts', 'Discount codes, automatic discounts, price rules and company catalogs.'],
  ['content', 'Pages, blog and policies', 'Write and publish pages, blog posts and store policies.'],
  ['theme', 'Theme', 'The theme editor. Custom CSS stays with the owner.'],
  ['shipping', 'Shipping', 'Shipping zones and rates.'],
  ['analytics', 'Analytics', 'Visits, conversion and sales reports.'],
  ['newsletter', 'Newsletter', 'Subscribers and campaigns, which email every subscriber.'],
  ['settings', 'Store settings', 'General, checkout, privacy and notification settings, and the data access log.'],
] as const;

export type Permission = (typeof PERMISSIONS)[number][0];

/**
 * Areas that can be granted read-only. The token `orders:view` lets a staff member open the area's pages
 * (GET) but not change anything (every other method); the plain `orders` token is full access.
 */
export const VIEWABLE = ['orders', 'customers', 'products', 'discounts', 'content', 'shipping', 'newsletter', 'settings'] as const;
export type Viewable = (typeof VIEWABLE)[number];
export type Grant = Permission | `${Viewable}:view`;
const KNOWN = new Set<string>([...PERMISSIONS.map(([p]) => p), ...VIEWABLE.map((v) => `${v}:view`)]);
export const isViewable = (p: string): p is Viewable => (VIEWABLE as readonly string[]).includes(p);

/** Ticked for a new staff member until the owner changes them. */
export const DEFAULT_STAFF: readonly Permission[] = ['orders', 'products'];

export const isOwner = (a: Pick<Admin, 'role'> | null | undefined) => a?.role === 'owner';

/** Stored as a comma list; anything unknown is dropped. */
export function parsePermissions(raw: unknown): Grant[] {
  const list = Array.isArray(raw) ? raw.map(String) : String(raw ?? '').split(',');
  const all = [...new Set(list.map((x) => x.trim()).filter((x) => KNOWN.has(x)))] as Grant[];
  // Full access already includes viewing.
  return all.filter((g) => !g.endsWith(':view') || !all.includes(g.slice(0, -5) as Grant));
}

export const serializePermissions = (ps: readonly Grant[]) => parsePermissions(ps).join(',');

export function can(a: Pick<Admin, 'role' | 'permissions'> | null | undefined, p: Permission): boolean {
  if (!a) return false;
  if (a.role === 'owner') return true;
  return parsePermissions(a.permissions).includes(p);
}

/** Opening an area's pages: full access or the read-only token. */
export function canView(a: Pick<Admin, 'role' | 'permissions'> | null | undefined, p: Permission): boolean {
  if (!a) return false;
  if (can(a, p)) return true;
  return isViewable(p) && parsePermissions(a.permissions).includes(`${p}:view` as Grant);
}

/**
 * What an admin path needs (`path` without the /admin prefix, no query):
 * - `null`: any signed-in staff member (home, search, their own sign-in settings);
 * - a list: every permission in it;
 * - `'owner'`: the owner only. Unknown paths land here.
 */
export function required(path: string): null | Permission[] | 'owner' {
  const p = path.replace(/\/+$/, '') || '/';
  const under = (prefix: string) => p === prefix || p.startsWith(prefix + '/');

  // Every staff member: the dashboard, search and the settings index (each
  // shows only what they can open), and their own password and passkeys.
  if (p === '/' || p === '/search' || p === '/settings') return null;
  if (p === '/settings/staff' || p === '/settings/staff/password' || under('/settings/passkeys') || under('/settings/totp') || under('/settings/sessions')) return null;

  // Exports carry customer data in bulk: they need the area and `export`.
  if (p === '/orders/export.csv') return ['orders', 'export'];
  if (p === '/customers/export.csv') return ['customers', 'export'];
  if (p === '/newsletter/export.csv') return ['newsletter', 'export'];
  // The tax report lists orders with buyers' company names and VAT numbers. Changing how VAT is charged is the owner's.
  if (p === '/settings/taxes/report.csv') return ['settings', 'orders', 'export'];
  if (p === '/settings/taxes/report') return ['settings', 'orders'];
  if (p === '/settings/taxes/business' || under('/settings/taxes/classes') || under('/settings/taxes/duties')) return 'owner';
  // A market changes what every buyer of a country pays.
  if (under('/settings/markets')) return 'owner';

  // Money, and data that can't be brought back: the owner only, whatever the area permission says.
  // Marking paid without a BTCPay payment lets goods leave for nothing; erasing and deleting are final.
  if (/^\/orders\/[^/]+\/(refund|mark-paid|erase)$/.test(p)) return 'owner';
  if (/^\/orders\/[^/]+\/refunds\/[^/]+\/release$/.test(p)) return 'owner';
  // The payment-issues screen moves money too: refunding, and accepting an underpayment (which marks the order paid).
  if (/^\/orders\/issues\/[^/]+\/(refund|accept)$/.test(p)) return 'owner';
  if (p === '/customers/delete') return 'owner';
  // Import from another shop brings in customer data in bulk and fetches addresses named in a file.
  if (under('/import')) return 'owner';
  // Changing the items of a paid order charges the buyer or leaves money owed to them (lib/orderEdits.ts).
  if (/^\/orders\/[^/]+\/change(\/cancel)?$/.test(p)) return 'owner';
  if (under('/orders')) return ['orders'];
  if (under('/subscriptions')) return ['orders'];
  if (p === '/customers/credit') return ['customers', 'credit'];
  if (under('/gift-cards')) return ['credit'];
  if (under('/customers') || under('/companies')) return ['customers'];
  // Purchase orders say what everything costs.
  if (under('/purchases')) return ['products', 'cost'];
  if (under('/products') || under('/stock') || under('/transfers') || under('/collections')) return ['products'];
  if (under('/discounts') || under('/catalogs')) return ['discounts'];
  if (under('/pages') || under('/blog') || under('/content') || under('/redirects') || under('/settings/policies')) return ['content'];
  // A link of an app on an order or a product (routes/admin/apps.tsx). Its own page is the owner's, like Settings → Apps.
  if (/^\/apps\/[^/]+\/order\/\d\/[^/]+$/.test(p)) return ['orders'];
  if (/^\/apps\/[^/]+\/product\/\d\/[^/]+$/.test(p)) return ['products'];
  if (under('/theme')) return ['theme'];
  if (under('/settings/shipping')) return ['shipping'];
  // The report email goes to the owner accounts, so only the owner turns it on.
  if (p === '/analytics/reports/email' || /^\/analytics\/reports\/custom\/[^/]+\/email$/.test(p)) return 'owner';
  if (under('/analytics')) return ['analytics'];
  // A cashier with only this sees counter sales, never the Orders area (routes/admin/pos.tsx limits it to today and open ones).
  if (under('/pos')) return ['pos'];
  if (under('/newsletter')) return ['newsletter'];
  if (['/settings/general', '/settings/limits', '/settings/checkout-text', '/settings/reviews', '/settings/privacy', '/settings/checkout', '/settings/notifications', '/settings/emails', '/settings/taxes'].includes(p) || under('/settings/locations')) return ['settings'];

  // Staff management (/settings/staff/add, /settings/staff/<id>…) and anything new.
  return 'owner';
}

/** Whether `a` may use `path` with this HTTP method: GET and HEAD only read, so the read-only grant is enough for them. */
export function allowed(a: Pick<Admin, 'role' | 'permissions'>, path: string, method = 'GET'): boolean {
  if (a.role === 'owner') return true;
  const need = required(path);
  if (need === null) return true;
  if (need === 'owner') return false;
  const reads = method === 'GET' || method === 'HEAD';
  return need.every((p) => (reads ? canView(a, p) : can(a, p)));
}

/** For links: whether `href` (an /admin URL) would open for this admin. */
export const canOpen = (a: Pick<Admin, 'role' | 'permissions'>, href: string) =>
  allowed(a, href.split(/[?#]/)[0].replace(/^\/admin(?=\/|$)/, '') || '/');
