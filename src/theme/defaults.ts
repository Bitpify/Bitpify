// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * The theme a new shop starts with. It reproduces the storefront as it was
 * before the theme editor, using store.config.ts for the logo, menu and texts.
 */
import { FOOTER_NOTE, NAV_LINKS, PAY_INFO_PATH, TAGLINE } from '../core/store.ts';
import { paymentPolicy, policyCountLabel } from '../core/paymentPolicy.ts';
import type { Settings } from '../types';
import { THEME_SETTINGS, SECTIONS, defaultsFor, normalizeTheme, type Node, type Scheme, type Theme } from './schema.ts';

export const DEFAULT_SCHEMES: Scheme[] = [
  { id: 'scheme-1', name: 'Dark', background: '#0a0a0b', text: '#ededf1', accent: '#f7931a', accentText: '#1b0f00' },
  { id: 'scheme-2', name: 'Dark raised', background: '#151518', text: '#ededf1', accent: '#f7931a', accentText: '#1b0f00' },
  { id: 'scheme-3', name: 'Bitcoin orange', background: '#f7931a', text: '#1b0f00', accent: '#1b0f00', accentText: '#fff7ed' },
  { id: 'scheme-4', name: 'Light', background: '#fff7ed', text: '#171717', accent: '#b45309', accentText: '#ffffff' },
];

export const section = (type: string, id: string, settings: Record<string, any> = {}, blocks: Node[] = [], hidden = false): Node => ({
  id, type, ...(hidden ? { hidden } : {}), settings: { ...defaultsFor(SECTIONS[type].settings), ...settings }, ...(SECTIONS[type].blocks ? { blocks } : {}),
});
export const block = (sectionType: string, type: string, id: string, settings: Record<string, any> = {}): Node => ({
  id, type, settings: { ...defaultsFor(SECTIONS[sectionType].blocks!.find((b) => b.type === type)!.settings), ...settings },
});

export function defaultTheme(settings: Pick<Settings, 'store_name' | 'announcement' | 'contact_email'>): Theme {
  const p = paymentPolicy;
  const themeSettings: Record<string, any> = {};
  for (const cat of THEME_SETTINGS) Object.assign(themeSettings, defaultsFor(cat.settings));

  const theme: Theme = {
    v: 1,
    settings: themeSettings,
    schemes: DEFAULT_SCHEMES,
    fonts: [],
    pageTemplates: [],
    groups: {
      header: [
        section('announcement-bar', 'announcement', {}, [block('announcement-bar', 'announcement', 'announcement-1', { text: settings.announcement || TAGLINE || 'Bitcoin only, paid on-chain' })], !settings.announcement),
        section('header', 'header', { menu: [{ label: 'Shop', url: '/shop' }, ...NAV_LINKS.map((l) => ({ label: l.label, url: l.href })), { label: 'Paying with Bitcoin', url: PAY_INFO_PATH }] }),
      ],
      home: [
        section('image-banner', 'hero', { height: 'medium' }, [
          block('image-banner', 'caption', 'hero-caption', { text: 'Bitcoin only · on-chain' }),
          block('image-banner', 'heading', 'hero-heading', { text: settings.store_name, size: 'large' }),
          ...(TAGLINE ? [block('image-banner', 'text', 'hero-text', { text: TAGLINE })] : []),
          block('image-banner', 'buttons', 'hero-buttons', { label_1: 'Shop now', link_1: '/shop', label_2: 'How paying works', link_2: PAY_INFO_PATH }),
        ]),
        section('featured-products', 'featured', { heading: 'Featured', count: 8, columns: 4 }),
        section('multicolumn', 'steps', { marker: 'number', columns: 3 }, [
          block('multicolumn', 'column', 'step-1', { title: 'Send an order request', text: 'Pick your items and send your details. Nothing is charged on the site, and your details are encrypted as you send them.' }),
          block('multicolumn', 'column', 'step-2', { title: 'Pay the emailed invoice', text: `We email an on-chain Bitcoin invoice with shipping included. Its BTC amount is fixed for ${policyCountLabel(p.invoiceExpiryHours, 'hour', 'hours')}.` }),
          block('multicolumn', 'column', 'step-3', { title: 'We ship', text: `After ${policyCountLabel(p.confirmationsBeforeShipment, 'confirmation', 'confirmations')}, your order ships with tracking.` }),
        ]),
      ],
      product: [section('product-main', 'product-main')],
      collection: [section('collection-main', 'collection-main')],
      page: [section('page-content', 'page-content')],
      password: [section('password-main', 'password-main')],
      footer: [
        section('footer', 'footer', {}, [
          ...(FOOTER_NOTE ? [block('footer', 'text', 'footer-note', { heading: '', text: FOOTER_NOTE })] : []),
          block('footer', 'links', 'footer-links', { heading: 'Shop', links: [
            { label: 'All products', url: '/shop' },
            { label: 'How paying with Bitcoin works', url: PAY_INFO_PATH },
            { label: 'Account', url: '/account' },
            ...(settings.contact_email ? [{ label: 'Contact', url: `mailto:${settings.contact_email}` }] : []),
          ] }),
        ]),
      ],
    },
  };
  // Run it through the normalizer once, so defaults obey the same rules as saved themes.
  return normalizeTheme(theme, theme);
}
