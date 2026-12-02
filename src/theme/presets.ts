// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * The theme library: complete themes a merchant can load into the draft from
 * Online store → Themes, then edit and publish like any draft.
 *
 * Built in: "Shop" (the default storefront) and "Launch" (a site for a brand
 * that is not selling yet). A deployment can add its own themes without
 * changing Bitpify: see theme/extraThemes.ts.
 */
import type { Settings } from '../types';
import { block, defaultTheme, section } from './defaults.ts';
import { normalizeTheme, type Theme } from './schema.ts';

export type PresetSettings = Pick<Settings, 'store_name' | 'announcement' | 'contact_email'>;
/** A page the theme links to, created on request when the theme is loaded (never over an existing page). */
export type PresetPage = { handle: string; label: string; title: string; template: string; body: string; seoDescription: string };
export type Preset = { id: string; name: string; about: string; build: (s: PresetSettings) => Theme; pages: PresetPage[] };

export const PRESET_ID_RE = /^[a-z0-9-]{1,40}$/;

/** A one-page site with a waitlist, for a brand that isn't selling yet. Every word is a placeholder to edit. */
function launchTheme(s: PresetSettings): Theme {
  const base = defaultTheme(s);
  const name = s.store_name || 'Our brand';
  const t: Theme = {
    ...base,
    pageTemplates: [{ id: 'about', name: 'About' }],
    groups: {
      ...base.groups,
      header: [
        section('announcement-bar', 'announcement', {}, [block('announcement-bar', 'announcement', 'announcement-1', { text: 'Opening soon: join the waitlist', link: '/#s-waitlist' })]),
        section('header', 'header', {
          menu: [{ label: 'About', url: '/pages/about' }],
          show_search: false, show_account: false, show_cart: false, cta_label: 'Join the waitlist', cta_link: '/#s-waitlist',
        }),
      ],
      home: [
        section('hero', 'hero', {
          eyebrow: 'Opening soon',
          heading: `${name} is almost here`,
          highlight: 'almost here',
          text: 'Say in one or two sentences what you will sell, and why people will want it. Paid in Bitcoin, on-chain.',
          label_1: 'Join the waitlist', link_1: '/#s-waitlist', label_2: 'About us', link_2: '/pages/about',
          note: 'One email when we open. Nothing else.',
          frame: false, layout: 'stacked', glow: true,
        }),
        section('multicolumn', 'why', { heading: 'Why wait for us', columns: 3, boxed: true }, [
          block('multicolumn', 'column', 'why-1', { title: 'First reason', text: 'What makes your products worth waiting for.' }),
          block('multicolumn', 'column', 'why-2', { title: 'Second reason', text: 'How they are made, sourced or chosen.' }),
          block('multicolumn', 'column', 'why-3', { title: 'Paid in Bitcoin', text: 'Every order gets its own on-chain invoice. No card details, no middleman.' }),
        ]),
        section('newsletter', 'waitlist', { heading: 'Join the waitlist', text: 'Be the first to know when we open.', button_label: 'Join', tag: 'waitlist' }),
        section('collapsible-content', 'faq', { heading: 'Questions' }, [
          block('collapsible-content', 'row', 'faq-1', { question: 'When do you open?', answer: 'Tell your visitors when, or how they will find out.' }),
          block('collapsible-content', 'row', 'faq-2', { question: 'How do I pay?', answer: 'With Bitcoin, on-chain. Each order gets its own invoice, and nothing is charged until you pay it.' }),
        ]),
      ],
      'page-about': [
        section('page-content', 'page-content', { width: 'narrow', alignment: 'left', show_title: true }),
        section('stats', 'figures', { heading: '' }, [
          block('stats', 'stat', 'fig-1', { value: '2026', label: 'Founded' }),
          block('stats', 'stat', 'fig-2', { value: '100%', label: 'Paid in Bitcoin' }),
        ]),
      ],
    },
  };
  return normalizeTheme(t, t);
}

export const PRESETS: Preset[] = [
  { id: 'shop', name: 'Shop', about: 'The default storefront: a product grid, how paying with Bitcoin works, and the cart.', build: defaultTheme, pages: [] },
  {
    id: 'launch', name: 'Launch', about: 'A site for a brand that isn’t selling yet: a hero, reasons to wait, a waitlist and an About page.', build: launchTheme,
    pages: [{
      handle: 'about', label: 'About', title: 'About us', template: 'about',
      seoDescription: 'Who we are and what we are building.',
      body: 'Tell your story: who you are, what you make, and why you take Bitcoin.',
    }],
  },
];
