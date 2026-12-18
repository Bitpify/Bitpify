// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { clientStrings, currentLang, numberLocale, t } from '../i18n/index.ts';
import type { Child, FC } from 'hono/jsx';
import { raw } from 'hono/html';
import type { Admin, Customer, OrderView, Settings } from '../types';
import { CSS, SHOP_CSS } from './css';
import { fulfillmentBadge, paymentBadge } from '../lib/orders';
import { canOpen } from '../lib/permissions';
import { FAVICON_URL, FOOTER_NOTE, LOGO_URL, NAV_LINKS, PAY_INFO_PATH, shopLink } from '../core/store';
import { BITPIFY_FAVICON, BITPIFY_LOGO_DARK_SVG, BITPIFY_MARK_SVG } from './brand';
import type { Theme } from '../theme/schema';
import { faviconUrl, GroupSections } from '../theme/render';
import { fontPreloads, modeAvailable, themeCss } from '../theme/css';
import { ADMIN_CSS_URL, STORE_CSS_URL } from './assets';
import { money } from '../lib/util';
import { centsToSats, formatBtc, getDisplayRate } from '../lib/btcRate';

// ── Icons (24px stroke) ──────────────────────────────────────────────────
const P: Record<string, string> = {
  home: 'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z',
  orders: 'M4 4h16v16H4zM4 14h4l2 3h4l2-3h4',
  tag: 'M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9zM7.5 7.5h.01',
  users: 'M16 20v-1a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v1M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM22 20v-1a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75',
  mail: 'M3 5h18v14H3zM3 6l9 7 9-7',
  gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
  store: 'M3 9l1.5-5h15L21 9M3 9v11h18V9M3 9h18M9 20v-6h6v6',
  logout: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9',
  search: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.3-4.3',
  bag: 'M6 7h12l1 14H5zM9 7a3 3 0 0 1 6 0',
  user: 'M20 21a8 8 0 0 0-16 0M12 13a5 5 0 1 0 0-10 5 5 0 0 0 0 10z',
  back: 'M15 18l-6-6 6-6',
  box: 'M21 8 12 3 3 8v8l9 5 9-5zM3 8l9 5 9-5M12 13v8',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
  bitcoin: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.5 7.5h3.5a2 2 0 0 1 0 4H9.5zM9.5 11.5h4a2 2 0 0 1 0 4h-4zM9.5 7.5v8M11 6v1.5M11 15.5V17',
  alert: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 8v5M12 16h.01',
  check: 'M20 6 9 17l-5-5',
  next: 'M9 18l6-6-6-6',
  play: 'M7 4.5v15l12.5-7.5z',
  image: 'M3 5h18v14H3zM3 16l5-5 4 4 3-3 6 6M15.5 9.5h.01',
  truck: 'M1 4h14v12H1zM15 9h4l4 4v3h-8M5.5 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM18.5 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
  download: 'M12 3v12M7 10l5 5 5-5M4 19h16',
  menu: 'M3 6h18M3 12h18M3 18h18',
  grid: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  x: 'M18 6 6 18M6 6l12 12',
  plus: 'M12 5v14M5 12h14',
  ext: 'M14 3h7v7M10 14 21 3M21 14v7H3V3h7',
  chart: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  percent: 'M19 5 5 19M6.5 9a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM17.5 20a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  repeat: 'M17 2l4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4M21 13v2a3 3 0 0 1-3 3H3',
};

export const Icon: FC<{ name: keyof typeof P | string }> = ({ name }) =>
  raw(
    `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${P[name] || ''}"/></svg>`,
  );

// ── Badges ───────────────────────────────────────────────────────────────
// A product's state, the same everywhere: Active is good (green), Draft is information (blue),
// Archived is neutral. Colour follows the state, never the kind of thing.
const PRODUCT_STATE: Record<string, [string, string]> = { active: ['Active', 'b-ok'], draft: ['Draft', 'b-info'], archived: ['Archived', ''] };
/**
 * An amount in the admin: BTC on top, the store-currency value below it, small.
 * `sats` is an exact BTC amount (a product priced in BTC); otherwise the BTC
 * figure is the store-currency amount at today's rate. No rate: store currency only.
 */
/** An amount as plain text: BTC at today's rate, or the store currency without a rate. */
export const amountText = (cents: number) => {
  const r = getDisplayRate();
  return r ? formatBtc(centsToSats(cents, r.perBtc)) : money(cents);
};

export const Amount: FC<{ cents: number; sats?: number | null; prefix?: string; suffix?: string }> = ({ cents, sats, prefix = '', suffix = '' }) => {
  const r = getDisplayRate();
  const s = sats ?? (r ? centsToSats(cents, r.perBtc) : null);
  if (s === null) return <>{prefix}{money(cents)}{suffix}</>;
  const sub = sats != null ? (r ? `≈ ${money(cents)}` : '') : money(cents);
  return (
    <span class="amt" title={sats != null ? 'Priced in BTC' : r ? `At today's rate: 1 BTC = ${money(Math.round(r.perBtc * 100))}` : undefined}>
      <span class="amt-btc">{prefix}{formatBtc(s)}{suffix}</span>
      {sub ? <span class="amt-fiat">{prefix}{sub}</span> : null}
    </span>
  );
};

export const ProductBadge: FC<{ status: string; class?: string }> = ({ status, class: cls }) => {
  const [l, c] = PRODUCT_STATE[status] ?? [status, ''];
  return <span class={`badge ${c} ${cls ?? ''}`.trim()}>{l}</span>;
};
export const PayBadge: FC<{ o: Pick<OrderView, 'status' | 'flag'> & Partial<Pick<OrderView, 'invoice_hold' | 'invoice_status'>> }> = ({ o }) => {
  const [l, c] = paymentBadge(o);
  return <span class={`badge ${c}`}>{t(l)}</span>;
};
export const FulBadge: FC<{ o: Pick<OrderView, 'status' | 'delivered_at'> & { parcels?: number; shipping_kind?: string | null } }> = ({ o }) => {
  const b = fulfillmentBadge(o);
  return b ? <span class={`badge ${b[1]}`}>{t(b[0])}</span> : null;
};

export const Flash: FC<{ f: { kind: string; msg: string } | null }> = ({ f }) =>
  f ? <div class={`flash flash-${f.kind === 'ok' || f.kind === 'info' ? 'ok' : 'err'}`} role="status">{f.msg}</div> : null;

const ICON_PATHS: Record<string, string> = {
  ok: 'M6.5 10.2l2.3 2.3 4.7-4.8',
  err: 'M10 6v4.5M10 13.6v.1',
  warn: 'M10 6v4.5M10 13.6v.1',
  info: 'M10 9v5M10 6.3v.1',
};
const ToneIcon: FC<{ tone: string }> = ({ tone }) => (
  <span class="banner-icon" aria-hidden="true"><svg viewBox="0 0 20 20" width="18" height="18"><circle cx="10" cy="10" r="8" fill="none" stroke="currentColor" stroke-width="1.8" /><path d={ICON_PATHS[tone] ?? ICON_PATHS.info} fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" /></svg></span>
);

/**
 * Admin feedback, following Shopify's alert guidance:
 * - a short success with nothing more to do is a toast: top centre, gone after a few seconds;
 * - anything else is a banner under the page title, in its tone (success, critical, warning, info), with the next step
 *   as a link when there is one; it stays until dismissed;
 * - an error about one field is also shown under that field (admin.js), and the field gets focus.
 */
export const Toast: FC<{ f: import('../lib/auth').Flash | null }> = ({ f }) => {
  if (!f) return null;
  if (f.kind === 'ok' && !f.cta && f.msg.length <= 40) {
    return <div class="toast-host"><div class="toast-pop" role="status" data-toast-pop>{f.msg}</div></div>;
  }
  return (
    <div class="banner-region">
      <div class={`toast banner banner-${f.kind}`} role={f.kind === 'err' ? 'alert' : 'status'} data-toast={f.kind} data-field={f.field} tabindex={-1}>
        <ToneIcon tone={f.kind} />
        <span class="toast-msg">{f.msg}{f.cta ? <> <a class="banner-cta" href={f.cta.href}>{f.cta.label}</a></> : null}</span>
        <button type="button" class="toast-x" data-toast-close aria-label={t('Dismiss message')}>×</button>
      </div>
    </div>
  );
};

/** A notice that belongs to the page itself (email not set up, nothing configured yet…). `id` makes it dismissible for the session. */
export const Banner: FC<{ tone: 'ok' | 'err' | 'warn' | 'info'; id?: string; title?: Child; children?: Child }> = ({ tone, id, title, children }) => (
  <div class={`notice notice-${tone}`} role={tone === 'err' ? 'alert' : 'status'} data-notice={id}>
    <ToneIcon tone={tone} />
    <div class="notice-body">{title ? <b>{title}</b> : null}{title && children ? ' ' : null}{children}</div>
    {id ? <button type="button" class="toast-x" data-notice-close aria-label={t('Dismiss')}>×</button> : null}
  </div>
);

/** An empty list: what is missing, why, and the one action that fills it. */
export const EmptyState: FC<{ title: Child; children?: Child; action?: { label: string; href: string } }> = ({ title, children, action }) => (
  <div class="empty"><b>{title}</b>{children}{action ? <div class="mt-12"><a class="btn btn-primary" href={action.href}>{action.label}</a></div> : null}</div>
);

const Head: FC<{ title: string }> = ({ title }) => (
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <meta name="color-scheme" content="dark" />
    <meta name="robots" content="noindex" />
    <title>{title}</title>
    <link rel="stylesheet" href={ADMIN_CSS_URL} />
    <link rel="icon" href={BITPIFY_FAVICON} />
  </head>
);

// Tiny progressive-enhancement script: clickable rows, mobile nav, confirm prompts, variant rows.

type NavItem = { href: string; icon: string; label: string; key: string; sub?: string; sep?: string };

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
  { href: '/admin/products/reviews', icon: 'bag', label: 'Reviews', key: 'reviews', sub: 'products' },
  { href: '/admin/gift-cards', icon: 'tag', label: 'Gift cards', key: 'giftcards', sub: 'products' },
  { href: '/admin/customers', icon: 'users', label: 'Customers', key: 'customers' },
  { href: '/admin/newsletter', icon: 'mail', label: 'Marketing', key: 'newsletter' },
  { href: '/admin/discounts', icon: 'percent', label: 'Discounts', key: 'discounts' },
  { href: '/admin/pages', icon: 'grid', label: 'Content', key: 'content' },
  { href: '/admin/pages', icon: 'grid', label: 'Pages', key: 'pages', sub: 'content' },
  { href: '/admin/blog', icon: 'grid', label: 'Blog posts', key: 'blog', sub: 'content' },
  { href: '/admin/redirects', icon: 'grid', label: 'Redirects', key: 'redirects', sub: 'content' },
  { href: '/admin/analytics', icon: 'chart', label: 'Analytics', key: 'analytics' },
  { href: '/admin/theme', icon: 'store', label: 'Online store', key: 'store', sep: 'Sales channels' },
  { href: '/admin/theme', icon: 'store', label: 'Themes', key: 'theme', sub: 'store' },
  { href: '/admin/theme/preferences', icon: 'store', label: 'Preferences', key: 'preferences', sub: 'store' },
];

const subsOf = (parent: string) => navItems.filter((x) => x.sub === parent);

/** The links to show for this person on this page. */
export const visibleNav = (admin: Pick<Admin, 'role' | 'permissions'>, active: string): NavItem[] => {
  const parentOf = (n: NavItem) => navItems.find((x) => x.key === n.sub)!;
  // A parent they cannot open still lets them reach the children they can open.
  const parentOpens = (p: NavItem) => (p.key === 'content' ? subsOf(p.key).some((x) => canOpen(admin, x.href)) : canOpen(admin, p.href));
  // Parents with no page of their own point at the first child that opens.
  const href = (n: NavItem) => (n.key === 'content' ? subsOf('content').find((x) => canOpen(admin, x.href))?.href ?? n.href : n.href);
  const list = navItems
    .filter((n) => {
      if (!n.sub) return parentOpens(n);
      if (!canOpen(admin, n.href)) return false;
      const open = active === n.sub || subsOf(n.sub).some((x) => x.key === active);
      return open || !parentOpens(parentOf(n));
    })
    .map((n) => ({ ...n, href: href(n) }));
  // If the parent that carries a label is hidden, its first visible child carries it.
  const labelled = navItems.filter((n) => n.sep);
  for (const l of labelled) if (!list.some((n) => n.key === l.key)) { const first = list.find((n) => n.sub === l.key); if (first) first.sep = l.sep; }
  return list;
};
/** Name of the open-source CMS this admin will ship as. */
export const PoweredBy: FC = () => (
  <p class="powered-by"><span class="powered-mark" aria-hidden="true">{raw(BITPIFY_MARK_SVG)}</span>{t('Powered by')} <strong>Bitpify</strong></p>
);

export const AdminLayout: FC<{
  title: string;
  active: string;
  admin: Admin;
  settings: Settings;
  flash?: { kind: 'ok' | 'err' | 'warn' | 'info'; msg: string; field?: string; cta?: { label: string; href: string } } | null;
  counts?: { toFulfill: number };
  children?: Child;
}> = ({ title, active, admin, settings, flash, counts, children }) => {
  return (
  <>
    {raw('<!DOCTYPE html>')}
    <html lang="en">
      <Head title={`${title} · ${settings.store_name} admin`} />
      <body>
        <div class="adm">
          <header class="adm-top">
            <button class="btn btn-plain menu-btn" type="button" aria-label="Menu"><Icon name="menu" /></button>
            <a href="/admin" class="brand bp-brand" aria-label="Bitpify admin home">{raw(BITPIFY_LOGO_DARK_SVG)}</a>
            <form class="adm-search" action="/admin/search" method="get">
              <Icon name="search" />
              <input type="search" name="q" placeholder="Search orders, customers, products and discounts" aria-label="Search" />
            </form>
            <div class="hstack right">
              <a class="btn btn-plain" href={canOpen(admin, '/admin/theme') ? '/admin/theme/view-store' : '/'} target="_blank" rel="noopener"><Icon name="store" />View store</a>
              {canOpen(admin, '/admin/settings/general') ? (
                <a href="/admin/settings/general" class="store-chip" title="Store settings">
                  <span class="store-chip-dot" aria-hidden="true">{settings.store_name.slice(0, 1).toUpperCase()}</span><span>{settings.store_name}</span>
                </a>
              ) : (
                <span class="store-chip">
                  <span class="store-chip-dot" aria-hidden="true">{settings.store_name.slice(0, 1).toUpperCase()}</span><span>{settings.store_name}</span>
                </span>
              )}
              <a href="/admin/settings/staff" class="avatar" title={admin.email}>{(admin.name || admin.email).slice(0, 2).toUpperCase()}</a>
            </div>
          </header>
          <aside class="adm-side">
            <nav class="nav">
              {visibleNav(admin, active).map((n) => (
                <>
                  {n.sep ? <div class="nav-sep">{n.sep}</div> : null}
                  <a href={n.href} class={`${n.sub ? 'nav-sub' : ''}${active === n.key ? ' on' : ''}`.trim()}>
                    {n.sub ? null : <Icon name={n.icon} />}
                    {n.label}
                    {n.key === 'orders' && counts?.toFulfill ? <span class="count">{counts.toFulfill}</span> : null}
                  </a>
                </>
              ))}
            </nav>
            <nav class="nav" style="margin-top:auto">
              <a href="/admin/settings" class={active === 'settings' ? 'on' : ''}><Icon name="gear" />Settings</a>
              <form method="post" action="/admin/logout">
                <button class="btn btn-plain btn-block" style="justify-content:flex-start;padding:0 10px;height:34px" type="submit"><Icon name="logout" />Log out</button>
              </form>
              <PoweredBy />
            </nav>
          </aside>
          <main class="adm-main">
            <Toast f={flash ?? null} />
            {children}
          </main>
        </div>
        <script src="/js/admin.js" defer></script>
      </body>
    </html>
  </>
  );
};

export const PageHeader: FC<{ title: Child; back?: string; children?: Child; sub?: Child }> = ({ title, back, children, sub }) => (
  <div class="page-h">
    {back ? <a class="back" href={back} aria-label="Back"><Icon name="back" /></a> : null}
    <div>
      <h1>{title}</h1>
      {sub ? <div class="muted" style="margin-top:2px">{sub}</div> : null}
    </div>
    {children ? <div class="actions">{children}</div> : null}
  </div>
);

export const AuthLayout: FC<{ title: string; settings: Settings; children?: Child }> = ({ title, settings, children }) => (
  <>
    {raw('<!DOCTYPE html>')}
    <html lang="en">
      <Head title={`${title} · ${settings.store_name}`} />
      <body>
        <div class="auth-wrap">
          <div class="auth-col">
          <div class="auth-card">
            <div class="brand bp-brand" role="img" aria-label="Bitpify">{raw(BITPIFY_LOGO_DARK_SVG)}</div>
            <p class="auth-store">Admin for <strong>{settings.store_name}</strong></p>
            {children}
          </div>
          <PoweredBy />
          </div>
        </div>
      </body>
    </html>
  </>
);

// ── Storefront layout: shop pages and account pages ───────────────────
// Header, announcement bar and footer come from the theme (src/theme).
export const StoreHead: FC<{ title: string; theme: Theme; description?: string; image?: string; noindex?: boolean; editor?: boolean; canonical?: string; ogType?: string; jsonLd?: object[] }> = ({ title, theme, description, image, noindex, editor, canonical, ogType, jsonLd }) => (
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    {noindex || editor ? <meta name="robots" content="noindex" /> : null}
    <title>{title}</title>
    {description ? <meta name="description" content={description} /> : null}
    {canonical && !noindex && !editor ? <link rel="canonical" href={canonical} /> : null}
    <meta property="og:type" content={ogType ?? 'website'} />
    {canonical ? <meta property="og:url" content={canonical} /> : null}
    <meta name="twitter:card" content={image ? 'summary_large_image' : 'summary'} />
    <meta property="og:title" content={title} />
    {description ? <meta property="og:description" content={description} /> : null}
    {image ? <meta property="og:image" content={image} /> : null}
    {!noindex && !editor ? (jsonLd ?? []).map((d) => <script type="application/ld+json">{raw(JSON.stringify(d).replace(/</g, '\\u003c'))}</script>) : null}
    <link rel="stylesheet" href={STORE_CSS_URL} />
    {fontPreloads(theme).map((href) => <link rel="preload" as="font" type="font/woff2" href={href} crossorigin="anonymous" />)}
    <style id="theme-css">{raw(themeCss(theme))}</style>
    <link rel="icon" href={faviconUrl(theme)} id="theme-favicon" />
    <script src="/js/shop.js" defer></script>
    {editor ? <script src="/js/theme-inspector.js" defer></script> : null}
  </head>
);


/**
 * The cart drawer (theme setting "Cart type: Drawer"). It is filled in by
 * shop.js from the cart in localStorage. Without JavaScript the cart icon is a
 * plain link to the cart page, and this stays hidden.
 */
export const CartDrawer: FC<{ scheme: string }> = ({ scheme }) => (
  <div class="cd" data-cart-drawer hidden>
    <div class="cd-backdrop" data-drawer-close></div>
    <div class={`cd-panel scheme-${scheme}`} role="dialog" aria-modal="true" aria-labelledby="cd-title" tabindex={-1}>
      <header class="cd-head">
        <h2 id="cd-title">{t('Your cart')}</h2>
        <button type="button" class="cd-x" data-drawer-close aria-label={t('Close cart')}><Icon name="x" /></button>
      </header>
      <p class="cd-msg" data-drawer-msg role="status" hidden></p>
      <div class="cd-body">
        <p class="muted" data-drawer-loading>{t('Loading your cart…')}</p>
        <div class="cd-empty" data-drawer-empty hidden>
          <b>{t('Your cart is empty')}</b>
          <p class="muted">{t('Add an item from the shop, then come back here.')}</p>
          <a class="btn" href="/shop">{t('Browse the shop')}</a>
        </div>
        <div class="cd-lines" data-drawer-lines></div>
      </div>
      <footer class="cd-foot" data-drawer-foot hidden>
        <div data-drawer-discount hidden></div>
        <div class="cd-row cd-total"><span>{t('Total')}</span><b data-drawer-total></b></div>
        <p class="hint">{t('Shipping is quoted with the invoice.')}</p>
        <a class="btn btn-primary sf-block" href="/shop/checkout">{t('Checkout')}</a>
        <a class="btn btn-plain sf-block" href="/shop/cart">{t('View cart')}</a>
      </footer>
      <template id="drawer-line-template">
        <article class="cd-line" data-line>
          <img class="cd-img" data-line-image alt="" />
          <div class="cd-main">
            <h3 data-line-name></h3>
            <p class="cd-variant" data-line-variant hidden></p>
            <div class="qty-box">
              <button type="button" data-line-step="-1" aria-label={t('Fewer')}>-</button>
              <input type="number" inputmode="numeric" min="0" data-line-qty-input aria-label={t('Quantity')} />
              <button type="button" data-line-step="1" aria-label={t('More')}>+</button>
            </div>
          </div>
          <div class="cd-side">
            <b data-line-total></b>
            <button type="button" class="link-btn" data-line-remove>{t('Remove')}</button>
          </div>
        </article>
      </template>
    </div>
  </div>
);

export const StoreLayout: FC<{
  title: string;
  settings: Settings;
  customer: Customer | null;
  theme: Theme;
  editor?: boolean;
  flash?: { kind: 'ok' | 'err' | 'warn' | 'info'; msg: string; field?: string; cta?: { label: string; href: string } } | null;
  turnstile?: string;
  description?: string;
  image?: string;
  noindex?: boolean;
  /** Absolute URL of this page without query or fragment. */
  canonical?: string;
  /** Open Graph type: 'website' (default), 'product' or 'article'. */
  ogType?: string;
  /** schema.org data (one object per script); only on indexable pages. */
  jsonLd?: object[];
  active?: 'home' | 'shop' | 'account' | 'cart' | 'search';
  /** Home page: theme sections span the full width, so no page container. */
  sections?: boolean;
  /** Policies with text (footer links). */
  policies?: { path: string; title: string }[];
  children?: Child;
}> = ({ title, settings, customer, theme, editor, flash, turnstile, description, image, noindex = true, canonical, ogType, jsonLd, active, sections, policies, children }) => {
  const ctx = { theme, settings, customer, active, editor, policies, turnstileKey: '' }; // header and footer have no forms that need it
  const lang = currentLang();
  return (
    <>
      {raw('<!DOCTYPE html>')}
      <html lang={lang} class={editor ? 't-editor' : undefined} data-number-locale={lang === 'en' ? undefined : numberLocale(lang)}>
        <StoreHead title={title === settings.store_name ? title : `${title} · ${settings.store_name}`} theme={theme} description={description} image={image} noindex={noindex} editor={editor} canonical={canonical} ogType={ogType} jsonLd={jsonLd} />
        <body class={`shop scheme-${theme.settings.page_scheme}`}>
          <a class="skip" href="#main">{t('Skip to content')}</a>
          <GroupSections group="header" ctx={ctx} />
          <main class={sections ? 't-main' : 's-main'} id="main" tabindex={-1}>
            <Flash f={flash ?? null} />
            {children}
          </main>
          <GroupSections group="footer" ctx={ctx} />
          {modeAvailable(theme) && !editor ? (
            <button type="button" class="t-mode" data-mode-toggle aria-pressed="false" aria-label={t('Switch color mode')}>
              {raw('<svg class="t-mode-moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg><svg class="t-mode-sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>')}
            </button>
          ) : null}
          {theme.settings.cart_type === 'drawer' && active !== 'cart' ? <CartDrawer scheme={theme.settings.page_scheme} /> : null}
          {lang === 'en' ? null : <script type="application/json" id="bp-i18n">{raw(JSON.stringify(clientStrings(lang)).replace(/</g, '\\u003c'))}</script>}
          {turnstile ? <script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script> : null}
        </body>
      </html>
    </>
  );
};

export const Pager: FC<{ page: number; hasNext: boolean; base: string }> = ({ page, hasNext, base }) => {
  if (page <= 1 && !hasNext) return null;
  const sep = base.includes('?') ? '&' : '?';
  return (
    <div class="pager">
      {page > 1 ? <a class="btn" href={`${base}${sep}page=${page - 1}`}>← Previous</a> : <span class="btn" style="opacity:.4">← Previous</span>}
      {hasNext ? <a class="btn" href={`${base}${sep}page=${page + 1}`}>Next →</a> : <span class="btn" style="opacity:.4">Next →</span>}
    </div>
  );
};

export const AddressBlock: FC<{ a: { name: string; phone?: string | null; country: string; city?: string | null; address?: string | null; postal_code?: string | null } }> = ({ a }) => (
  <div style="line-height:1.6">
    <div>{a.name}</div>
    {a.address ? <div>{a.address}</div> : null}
    {a.city || a.postal_code ? <div>{[a.postal_code, a.city].filter(Boolean).join(' ')}</div> : null}
    <div>{a.country}</div>
    {a.phone ? <div class="muted">{a.phone}</div> : null}
  </div>
);

export const orderAddress = (o: OrderView) => ({
  name: o.buyer_name, phone: o.buyer_phone, country: o.buyer_country, city: o.buyer_city, address: o.buyer_address, postal_code: o.buyer_postal_code,
});

/**
 * One part of a settings page in the annotated layout: its title and what it
 * is for on the left, its card or form on the right (stacked on narrow screens).
 */
export const Annotated = (p: { title: string; about?: any; id?: string; children: any }) => (
  <section class="set-sec" aria-labelledby={p.id ?? undefined}>
    <div class="set-about"><h2 id={p.id}>{p.title}</h2>{p.about ? <p>{p.about}</p> : null}</div>
    <div class="set-body">{p.children}</div>
  </section>
);

