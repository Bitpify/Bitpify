// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import type { Admin, Settings } from '../types';
import { giftCardsOn } from './giftcards';
import { canOpen } from './permissions';

export type NavItem = { href: string; icon: string; label: string; key: string; sub?: string; sep?: string };

/**
 * The side menu. Items with `sub` sit under the parent whose key they name and
 * show only while that section is open. "Content" has no page of its own: it
 * opens the first of its pages the signed-in person may open. `sep` puts a small
 * label above an item.
 */
export const navItems: NavItem[] = [
  { href: '/admin', icon: 'home', label: 'Home', key: 'home' },
  { href: '/admin/orders', icon: 'orders', label: 'Orders', key: 'orders' },
  { href: '/admin/orders/drafts', icon: 'orders', label: 'Drafts', key: 'drafts', sub: 'orders' },
  { href: '/admin/orders/abandoned', icon: 'orders', label: 'Abandoned checkouts', key: 'abandoned', sub: 'orders' },
  { href: '/admin/orders/issues', icon: 'orders', label: 'Payment issues', key: 'issues', sub: 'orders' },
  { href: '/admin/subscriptions', icon: 'repeat', label: 'Subscriptions', key: 'subscriptions', sub: 'orders' },
  { href: '/admin/products', icon: 'bag', label: 'Products', key: 'products' },
  { href: '/admin/collections', icon: 'grid', label: 'Collections', key: 'collections', sub: 'products' },
  { href: '/admin/stock', icon: 'tag', label: 'Inventory', key: 'stock', sub: 'products' },
  { href: '/admin/purchases', icon: 'tag', label: 'Purchase orders', key: 'purchases', sub: 'products' },
  { href: '/admin/products/reviews', icon: 'bag', label: 'Reviews', key: 'reviews', sub: 'products' },
  { href: '/admin/gift-cards', icon: 'tag', label: 'Gift cards', key: 'giftcards', sub: 'products' },
  { href: '/admin/customers', icon: 'users', label: 'Customers', key: 'customers' },
  { href: '/admin/companies', icon: 'users', label: 'Companies', key: 'companies', sub: 'customers' },
  { href: '/admin/newsletter', icon: 'mail', label: 'Marketing', key: 'newsletter' },
  { href: '/admin/discounts', icon: 'percent', label: 'Discounts', key: 'discounts' },
  { href: '/admin/catalogs', icon: 'percent', label: 'Catalogs', key: 'catalogs', sub: 'discounts' },
  { href: '/admin/pages', icon: 'grid', label: 'Content', key: 'content' },
  { href: '/admin/pages', icon: 'grid', label: 'Pages', key: 'pages', sub: 'content' },
  { href: '/admin/blog', icon: 'grid', label: 'Blog posts', key: 'blog', sub: 'content' },
  { href: '/admin/content/types', icon: 'grid', label: 'Content types', key: 'contenttypes', sub: 'content' },
  { href: '/admin/redirects', icon: 'grid', label: 'Redirects', key: 'redirects', sub: 'content' },
  { href: '/admin/analytics', icon: 'chart', label: 'Analytics', key: 'analytics' },
  { href: '/admin/theme', icon: 'store', label: 'Online store', key: 'store', sep: 'Sales channels' },
  { href: '/admin/theme', icon: 'store', label: 'Themes', key: 'theme', sub: 'store' },
  { href: '/admin/theme/preferences', icon: 'store', label: 'Preferences', key: 'preferences', sub: 'store' },
  { href: '/admin/pos', icon: 'bag', label: 'Point of sale', key: 'pos' },
];

const subsOf = (parent: string) => navItems.filter((x) => x.sub === parent);

/**
 * The links to show for this person on this page. A parent they cannot open
 * drops out and its children they can open become top-level links, so they
 * can still reach them.
 */
export const visibleNav = (admin: Pick<Admin, 'role' | 'permissions'>, active: string, settings?: Pick<Settings, 'gift_cards'> & Partial<Pick<Settings, 'pos_enabled'>>): NavItem[] => {
  const usable = (n: NavItem) => canOpen(admin, n.href) && (n.key !== 'giftcards' || (!!settings && giftCardsOn(settings))) && (n.key !== 'pos' || settings?.pos_enabled === 1);
  // Content has no page of its own: it exists while one of its pages opens.
  const parentShown = (p: NavItem) => (p.key === 'content' ? subsOf(p.key).some(usable) : usable(p));
  const out: NavItem[] = [];
  const labelled = new Set<string>();
  for (const n of navItems) {
    if (!n.sub) {
      if (!parentShown(n)) continue;
      const href = n.key === 'content' ? subsOf('content').find(usable)!.href : n.href;
      out.push({ ...n, href });
      continue;
    }
    if (!usable(n)) continue;
    const parent = navItems.find((x) => x.key === n.sub)!;
    if (parentShown(parent)) {
      if (active === n.sub || subsOf(n.sub).some((x) => x.key === active)) out.push(n);
    } else {
      // Promoted to the top level; the first one carries the parent's label.
      const sep = parent.sep && !labelled.has(parent.key) ? parent.sep : undefined;
      labelled.add(parent.key);
      out.push({ ...n, sub: undefined, sep });
    }
  }
  return out;
};
