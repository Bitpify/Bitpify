// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * The theme: Bitpify's version of a Shopify theme's settings_schema.json,
 * section schemas and template JSON, in one place.
 *
 * - `THEME_SETTINGS`: global settings, grouped like Shopify's "Theme settings"
 *   (logo, favicon, typography, layout, buttons, inputs, cards, badges,
 *   animations, social media, custom CSS). Colours are colour schemes.
 * - `SECTIONS`: the section types, each with its settings and block types.
 *   Header and footer groups are on every page; `home` is the home template.
 * - `normalizeTheme`: the only way a theme gets into the database. It keeps
 *   known keys, coerces every value to its setting's type and range, and
 *   drops the rest, so the renderer can trust what it reads.
 *
 * The admin's live editor builds its forms from these same schemas
 * (served as JSON), so a setting added here appears in the editor.
 */
import { IMAGE_REF_RE, SLUG_RE } from '../core/catalog.ts';
import { FONT_LIBRARY, SYSTEM_FONT } from './fonts.ts';

// ── Types ────────────────────────────────────────────────────────────────
export type Opt = { value: string; label: string };
export type Setting =
  | { id: string; type: 'text'; label: string; default?: string; max?: number; placeholder?: string; info?: string; /** The same in every language: a command, a tag for the shop itself (theme/texts.ts). */ same?: true }
  | { id: string; type: 'textarea'; label: string; default?: string; max?: number; info?: string; /** Only the store owner may change it (the editor disables it for staff). */ ownerOnly?: boolean; same?: true }
  | { id: string; type: 'url'; label: string; default?: string; info?: string }
  | { id: string; type: 'image'; label: string; info?: string }
  | { id: string; type: 'checkbox'; label: string; default: boolean; info?: string }
  | { id: string; type: 'select'; label: string; options: Opt[]; default: string; info?: string }
  | { id: string; type: 'range'; label: string; min: number; max: number; step: number; unit?: string; default: number; info?: string }
  | { id: string; type: 'color_scheme'; label: string; default: string }
  | { id: string; type: 'font'; label: string; default: string }
  | { id: string; type: 'products'; label: string; max: number; info?: string }
  | { id: string; type: 'collection'; label: string; info?: string }
  | { id: string; type: 'collections'; label: string; max: number; info?: string }
  | { id: string; type: 'blog'; label: string; info?: string }
  | { id: string; type: 'custom_field'; label: string; info?: string }
  | { id: string; type: 'content_type'; label: string; info?: string }
  | { id: string; type: 'links'; label: string; max: number; info?: string; /** How many sub-links each link may have (one level only). */ sub?: number }
  | { id: string; type: 'css'; label: string; info?: string }
  | { id: string; type: 'header'; label: string };

export type BlockSchema = { type: string; name: string; limit?: number; settings: Setting[] };
/** The kinds of template a section can be placed in. Custom page templates are groups named `page-<id>` and hold what a `page` holds. */
export type GroupKind = 'header' | 'home' | 'product' | 'collection' | 'page' | 'footer' | 'password';
export type Group = GroupKind | `page-${string}`;
export const GROUP_KINDS: GroupKind[] = ['header', 'home', 'product', 'collection', 'page', 'footer', 'password'];
export const groupKind = (g: string): GroupKind => (g.startsWith('page-') ? 'page' : (g as GroupKind));
export type PageTemplate = { id: string; name: string };
export type SectionSchema = {
  type: string;
  name: string;
  groups: GroupKind[];
  /** Exactly one per group; can't be added, removed or hidden (header, footer, and the main section of a template). */
  fixed?: boolean;
  /** A fixed section the merchant may still move above or below the others (the main section of a template). */
  movable?: boolean;
  maxBlocks?: number;
  /** At most this many of the section in one template (Shopify's `limit`). */
  limit?: number;
  settings: Setting[];
  blocks?: BlockSchema[];
};

export type Link = { label: string; url: string; links?: Link[] };
export type Node = { id: string; type: string; hidden?: boolean; settings: Record<string, any>; blocks?: Node[] };
export type Scheme = { id: string; name: string; background: string; text: string; accent: string; accentText: string };
export type CustomFont = { id: string; name: string; ref: string };
export type Theme = {
  v: 1;
  settings: Record<string, any>;
  schemes: Scheme[];
  fonts: CustomFont[];
  /** Custom page templates: each one is a group `page-<id>`. */
  pageTemplates: PageTemplate[];
  groups: Record<string, Node[]>;
  /** Ids of sections added to existing themes once (see INTRODUCED); a merchant who removes one keeps it removed. */
  introduced?: string[];
};

// ── Limits ───────────────────────────────────────────────────────────────
export const LIMITS = { schemes: 12, sectionsPerGroup: 25, customFonts: 6, pageTemplates: 6, json: 200_000, css: 20_000 } as const;
export const TEMPLATE_ID_RE = /^[a-z0-9-]{1,24}$/;
export const ID_RE = /^[a-z0-9-]{1,40}$/;
export const COLOR_RE = /^#[0-9a-f]{6}$/i;
/** media:fonts/<16 hex>.woff2: an uploaded font (lib/media.ts). */
export const FONT_REF_RE = /^media:fonts\/[a-f0-9]{16}\.woff2$/;

// ── Setting helpers ──────────────────────────────────────────────────────
const opts = (...pairs: [string, string][]): Opt[] => pairs.map(([value, label]) => ({ value, label }));
const scheme = (def = 'scheme-1'): Setting => ({ id: 'color_scheme', type: 'color_scheme', label: 'Color scheme', default: def });
const SIZE = opts(['small', 'Small'], ['medium', 'Medium'], ['large', 'Large']);
const MOTION = opts(['none', 'None'], ['zoom', 'Zoom in and out as it scrolls'], ['grow', 'Grow into place'], ['drift', 'Drift against the text'], ['float', 'Float gently']);
const PANEL: Setting = { id: 'panel', type: 'checkbox', label: 'Panel', default: false, info: 'Puts the content in a rounded, bordered panel.' };
const ALIGN = opts(['left', 'Left'], ['center', 'Center'], ['right', 'Right']);

const TEXT_BLOCKS: BlockSchema[] = [
  { type: 'caption', name: 'Caption', limit: 1, settings: [{ id: 'text', type: 'text', label: 'Text', default: 'Caption', max: 80 }] },
  { type: 'heading', name: 'Heading', limit: 2, settings: [
    { id: 'text', type: 'text', label: 'Heading', default: 'Heading', max: 120 },
    { id: 'size', type: 'select', label: 'Size', options: SIZE, default: 'large' },
  ] },
  { type: 'text', name: 'Text', limit: 3, settings: [{ id: 'text', type: 'textarea', label: 'Text', default: 'Share something about your shop.', max: 1200, info: 'A blank line starts a new paragraph.' }] },
  { type: 'buttons', name: 'Buttons', limit: 1, settings: [
    { id: 'label_1', type: 'text', label: 'First button label', default: 'Shop now', max: 40, info: 'Leave the label empty to hide the button.' },
    { id: 'link_1', type: 'url', label: 'First button link', default: '/shop' },
    { id: 'style_1', type: 'select', label: 'First button style', options: opts(['primary', 'Solid'], ['secondary', 'Outline']), default: 'primary' },
    { id: 'label_2', type: 'text', label: 'Second button label', default: '', max: 40 },
    { id: 'link_2', type: 'url', label: 'Second button link', default: '' },
    { id: 'style_2', type: 'select', label: 'Second button style', options: opts(['primary', 'Solid'], ['secondary', 'Outline']), default: 'secondary' },
  ] },
];

// ── Theme settings (Shopify: Theme settings) ─────────────────────────────
export const THEME_SETTINGS: { id: string; name: string; settings: Setting[] }[] = [
  { id: 'logo', name: 'Logo', settings: [
    { id: 'logo', type: 'image', label: 'Logo', info: 'PNG, JPEG, WebP, GIF or AVIF. Empty uses the logo in store.config.ts, or the store name.' },
    { id: 'logo_width', type: 'range', label: 'Desktop logo width', min: 50, max: 300, step: 5, unit: 'px', default: 140 },
    { id: 'logo_width_mobile', type: 'range', label: 'Mobile logo width', min: 40, max: 200, step: 5, unit: 'px', default: 110 },
  ] },
  { id: 'favicon', name: 'Favicon', settings: [
    { id: 'favicon', type: 'image', label: 'Favicon image', info: 'Square, at least 32 × 32 px. Empty uses the favicon in store.config.ts.' },
  ] },
  { id: 'colors', name: 'Colors', settings: [
    { id: 'page_scheme', type: 'color_scheme', label: 'Page color scheme', default: 'scheme-1' },
    { id: 'mode_switch', type: 'checkbox', label: 'Show a light/dark switch', default: false, info: 'A round button at the bottom right. Pressing it swaps the sections to the color scheme chosen below, and back (a separately styled cart and checkout keeps its own colors). Sections already on that scheme do not change, so pick one that differs from your page scheme. The visitor\'s choice is remembered in their browser. Off by default.' },
    { id: 'alt_scheme', type: 'color_scheme', label: 'Color scheme of the switched mode', default: 'scheme-1' },
  ] },
  { id: 'typography', name: 'Typography', settings: [
    { id: 'h_headings', type: 'header', label: 'Headings' },
    { id: 'heading_font', type: 'font', label: 'Font', default: 'inter' },
    { id: 'heading_weight', type: 'range', label: 'Weight', min: 300, max: 900, step: 50, default: 700 },
    { id: 'heading_scale', type: 'range', label: 'Font size scale', min: 100, max: 150, step: 5, unit: '%', default: 100 },
    { id: 'heading_case', type: 'select', label: 'Letter case', options: opts(['none', 'Default'], ['uppercase', 'Uppercase']), default: 'none' },
    { id: 'h_body', type: 'header', label: 'Body' },
    { id: 'body_font', type: 'font', label: 'Font', default: 'inter' },
    { id: 'body_scale', type: 'range', label: 'Font size scale', min: 100, max: 130, step: 5, unit: '%', default: 100 },
  ] },
  { id: 'layout', name: 'Layout', settings: [
    { id: 'page_width', type: 'range', label: 'Page width', min: 1000, max: 1600, step: 100, unit: 'px', default: 1200 },
    { id: 'section_spacing', type: 'range', label: 'Space between template sections', min: 0, max: 100, step: 4, unit: 'px', default: 0 },
    { id: 'grid_gap', type: 'range', label: 'Grid spacing', min: 4, max: 40, step: 2, unit: 'px', default: 18 },
  ] },
  { id: 'buttons', name: 'Buttons', settings: [
    { id: 'button_radius', type: 'range', label: 'Corner radius', min: 0, max: 40, step: 2, unit: 'px', default: 10 },
    { id: 'button_border', type: 'range', label: 'Border thickness', min: 0, max: 4, step: 1, unit: 'px', default: 1 },
    { id: 'button_case', type: 'select', label: 'Letter case', options: opts(['none', 'Default'], ['uppercase', 'Uppercase']), default: 'none' },
  ] },
  { id: 'inputs', name: 'Inputs', settings: [
    { id: 'input_radius', type: 'range', label: 'Corner radius', min: 0, max: 24, step: 2, unit: 'px', default: 8 },
  ] },
  { id: 'cards', name: 'Product cards', settings: [
    { id: 'card_style', type: 'select', label: 'Style', options: opts(['card', 'Card'], ['standard', 'Standard']), default: 'card' },
    { id: 'card_radius', type: 'range', label: 'Corner radius', min: 0, max: 32, step: 2, unit: 'px', default: 16 },
    { id: 'card_image_ratio', type: 'select', label: 'Image ratio', options: opts(['square', 'Square'], ['portrait', 'Portrait'], ['landscape', 'Landscape']), default: 'square' },
    { id: 'card_hover_image', type: 'checkbox', label: 'Show the second picture on hover', default: false, info: 'Cards swap to the product\'s second picture when a visitor points at them. Only on devices with a pointer; the swap is instant for visitors who ask for reduced motion. Products with one picture are unchanged.' },
    { id: 'card_show_btc', type: 'checkbox', label: 'Show the price in the store currency under the BTC price', default: true },
  ] },
  { id: 'cart', name: 'Cart', settings: [
    { id: 'cart_type', type: 'select', label: 'Cart type', options: opts(['page', 'Page'], ['drawer', 'Drawer']), default: 'page',
      info: 'A drawer slides in from the right when someone adds an item or opens the cart icon. The cart page stays available from the drawer.' },
  ] },
  // Shopify's checkout styling (branding API) as theme settings: off until the merchant turns it on, so the cart and
  // checkout follow the main theme by default. Applied only to the cart and checkout pages (theme/css.ts).
  { id: 'checkout', name: 'Checkout', settings: [
    { id: 'checkout_custom', type: 'checkbox', label: 'Style the cart and checkout separately', default: false, info: 'Off: the cart and checkout use the settings above.' },
    { id: 'checkout_scheme', type: 'color_scheme', label: 'Color scheme', default: 'scheme-1' },
    { id: 'checkout_width', type: 'range', label: 'Page width', min: 720, max: 1200, step: 40, unit: 'px', default: 1040 },
    { id: 'checkout_radius', type: 'range', label: 'Section corner radius', min: 0, max: 32, step: 2, unit: 'px', default: 12 },
    { id: 'checkout_summary', type: 'select', label: 'Order summary', options: opts(['card', 'Card'], ['tinted', 'Tinted'], ['flat', 'Flat']), default: 'card' },
    { id: 'checkout_button_radius', type: 'range', label: 'Button corner radius', min: 0, max: 40, step: 2, unit: 'px', default: 10 },
    { id: 'checkout_button_case', type: 'select', label: 'Button letter case', options: opts(['none', 'Default'], ['uppercase', 'Uppercase']), default: 'none' },
    { id: 'checkout_input_radius', type: 'range', label: 'Field corner radius', min: 0, max: 24, step: 2, unit: 'px', default: 8 },
    { id: 'checkout_heading_case', type: 'select', label: 'Heading letter case', options: opts(['none', 'Default'], ['uppercase', 'Uppercase']), default: 'none' },
    { id: 'checkout_thumb', type: 'select', label: 'Product thumbnails', options: opts(['rounded', 'Rounded'], ['square', 'Square'], ['circle', 'Circle']), default: 'rounded' },
  ] },
  { id: 'containers', name: 'Content containers', settings: [
    { id: 'container_radius', type: 'range', label: 'Corner radius', min: 0, max: 32, step: 2, unit: 'px', default: 12 },
  ] },
  { id: 'badges', name: 'Badges', settings: [
    { id: 'badge_radius', type: 'range', label: 'Corner radius', min: 0, max: 40, step: 2, unit: 'px', default: 40 },
    { id: 'badge_position', type: 'select', label: 'Position on cards', options: opts(['top-left', 'Top left'], ['top-right', 'Top right'], ['bottom-left', 'Bottom left']), default: 'top-left' },
  ] },
  { id: 'animations', name: 'Animations', settings: [
    { id: 'reveal_on_scroll', type: 'checkbox', label: 'Reveal sections on scroll', default: false },
    { id: 'hover_effect', type: 'select', label: 'Hover effect', options: opts(['none', 'None'], ['lift', 'Vertical lift'], ['zoom', 'Image zoom']), default: 'lift' },
  ] },
  { id: 'social', name: 'Social media', settings: [
    { id: 'social_x', type: 'url', label: 'X (Twitter)', default: '' },
    { id: 'social_nostr', type: 'url', label: 'Nostr profile', default: '', info: 'A link such as https://njump.me/npub…' },
    { id: 'social_telegram', type: 'url', label: 'Telegram', default: '' },
    { id: 'social_instagram', type: 'url', label: 'Instagram', default: '' },
    { id: 'social_youtube', type: 'url', label: 'YouTube', default: '' },
    { id: 'social_github', type: 'url', label: 'GitHub', default: '' },
    { id: 'social_facebook', type: 'url', label: 'Facebook', default: '' },
    { id: 'social_tiktok', type: 'url', label: 'TikTok', default: '' },
  ] },
  { id: 'custom_css', name: 'Custom CSS', settings: [
    { id: 'custom_css', type: 'css', label: 'CSS', info: 'Added after the theme on every storefront page. Only the store owner can change it.' },
  ] },
];

export const SOCIAL = [
  ['social_x', 'X'], ['social_nostr', 'Nostr'], ['social_telegram', 'Telegram'], ['social_instagram', 'Instagram'],
  ['social_youtube', 'YouTube'], ['social_github', 'GitHub'], ['social_facebook', 'Facebook'], ['social_tiktok', 'TikTok'],
] as const;

// ── Sections ─────────────────────────────────────────────────────────────
export const SECTIONS: Record<string, SectionSchema> = {
  'announcement-bar': {
    type: 'announcement-bar', name: 'Announcement bar', groups: ['header'], maxBlocks: 6,
    settings: [scheme('scheme-3'), { id: 'show_social', type: 'checkbox', label: 'Show social media icons', default: false }],
    blocks: [{ type: 'announcement', name: 'Announcement', settings: [
      { id: 'text', type: 'text', label: 'Text', default: 'Welcome to our store', max: 160 },
      { id: 'link', type: 'url', label: 'Link', default: '' },
    ] }],
  },
  header: {
    type: 'header', name: 'Header', groups: ['header'], fixed: true,
    settings: [
      scheme('scheme-1'),
      { id: 'logo_position', type: 'select', label: 'Logo position', options: opts(['left', 'Left'], ['center', 'Center']), default: 'left' },
      { id: 'menu', type: 'links', label: 'Menu', max: 8, sub: 8, info: 'Paths like /shop, or full https:// links. Sub-links open under their link.' },
      { id: 'show_search', type: 'checkbox', label: 'Show search icon', default: true },
      { id: 'show_account', type: 'checkbox', label: 'Show account icon', default: true },
      { id: 'show_cart', type: 'checkbox', label: 'Show cart icon', default: true, info: 'Turn off for a site that sells nothing, such as a company or project site.' },
      { id: 'cta_label', type: 'text', label: 'Header button label', default: '', max: 30, info: 'A highlighted button at the right of the header. Leave empty to hide it.' },
      { id: 'cta_link', type: 'url', label: 'Header button link', default: '' },
      { id: 'sticky', type: 'checkbox', label: 'Sticky header', default: true },
      { id: 'show_line', type: 'checkbox', label: 'Show separator line', default: true },
    ],
  },
  'image-banner': {
    type: 'image-banner', name: 'Image banner', groups: ['home', 'product', 'collection', 'page', 'password'], maxBlocks: 6,
    settings: [
      { id: 'image', type: 'image', label: 'Image', info: 'Without an image, the banner uses its color scheme.' },
      { id: 'image_alt', type: 'text', label: 'Image description (alt text)', max: 140, info: 'Read aloud by screen readers. Leave empty if the image is only decoration.' },
      { id: 'height', type: 'select', label: 'Banner height', options: opts(['small', 'Small'], ['medium', 'Medium'], ['large', 'Large'], ['adapt', 'Adapt to image']), default: 'medium' },
      { id: 'overlay', type: 'range', label: 'Image overlay opacity', min: 0, max: 90, step: 5, unit: '%', default: 40 },
      { id: 'position', type: 'select', label: 'Content position', options: opts(['top', 'Top'], ['center', 'Center'], ['bottom', 'Bottom']), default: 'center' },
      { id: 'alignment', type: 'select', label: 'Content alignment', options: ALIGN, default: 'center' },
      scheme('scheme-1'),
    ],
    blocks: TEXT_BLOCKS,
  },
  'rich-text': {
    type: 'rich-text', name: 'Rich text', groups: ['home', 'product', 'collection', 'page', 'footer', 'password'], maxBlocks: 6,
    settings: [{ id: 'alignment', type: 'select', label: 'Content alignment', options: ALIGN, default: 'center' }, scheme('scheme-1'), { id: 'full_width', type: 'checkbox', label: 'Full width', default: false }],
    blocks: TEXT_BLOCKS,
  },
  'featured-products': {
    type: 'featured-products', name: 'Featured products', groups: ['home', 'product', 'collection', 'page'],
    settings: [
      { id: 'heading', type: 'text', label: 'Heading', default: 'Featured', max: 120 },
      { id: 'collection', type: 'collection', label: 'Collection', info: 'Shows this collection, in its order. Empty shows all products.' },
      { id: 'products', type: 'products', label: 'Or pick products', max: 12, info: 'Picked products take the place of the collection.' },
      { id: 'count', type: 'range', label: 'Maximum products to show', min: 2, max: 12, step: 1, default: 8 },
      { id: 'columns', type: 'range', label: 'Columns on desktop', min: 2, max: 5, step: 1, default: 4 },
      { id: 'columns_mobile', type: 'select', label: 'Columns on mobile', options: opts(['1', '1'], ['2', '2']), default: '2' },
      { id: 'view_all', type: 'checkbox', label: 'Show "All products" link', default: true },
      scheme('scheme-1'),
    ],
  },
  'collection-list': {
    type: 'collection-list', name: 'Collection list', groups: ['home', 'product', 'collection', 'page'],
    settings: [
      { id: 'heading', type: 'text', label: 'Heading', default: 'Collections', max: 120 },
      { id: 'collections', type: 'collections', label: 'Collections', max: 12, info: 'Empty shows every active collection.' },
      { id: 'columns', type: 'range', label: 'Columns on desktop', min: 2, max: 5, step: 1, default: 3 },
      { id: 'view_all', type: 'checkbox', label: 'Show "View all" link', default: true },
      scheme('scheme-1'),
    ],
  },
  'image-with-text': {
    type: 'image-with-text', name: 'Image with text', groups: ['home', 'product', 'collection', 'page', 'password'], maxBlocks: 6,
    settings: [
      { id: 'image', type: 'image', label: 'Image' },
      { id: 'image_alt', type: 'text', label: 'Image description (alt text)', max: 140, info: 'Read aloud by screen readers. Leave empty if the image is only decoration.' },
      { id: 'image_position', type: 'select', label: 'Image placement', options: opts(['left', 'Image first'], ['right', 'Image second']), default: 'left' },
      { id: 'image_width', type: 'select', label: 'Image width', options: SIZE, default: 'medium' },
      { id: 'alignment', type: 'select', label: 'Content alignment', options: ALIGN, default: 'left' },
      { id: 'motion', type: 'select', label: 'Image motion', options: MOTION, default: 'none', info: 'Still in the editor and for visitors who ask for reduced motion.' },
      { id: 'chip_label', type: 'text', label: 'Status chip over the image', default: '', max: 40, info: 'A small floating label, like the badges in your admin, e.g. "Paid". Leave empty for none.' },
      { id: 'chip_note', type: 'text', label: 'Status chip small text', default: '', max: 60 },
      { id: 'chip_tone', type: 'select', label: 'Status chip dot color', options: opts(['ok', 'Green'], ['info', 'Blue'], ['warn', 'Yellow'], ['bad', 'Red'], ['neutral', 'Gray']), default: 'ok' },
      scheme('scheme-2'),
    ],
    blocks: TEXT_BLOCKS,
  },
  'blog-posts': {
    type: 'blog-posts', name: 'Blog posts', groups: ['home', 'product', 'collection', 'page'],
    settings: [
      { id: 'heading', type: 'text', label: 'Heading', default: 'Blog posts', max: 120 },
      { id: 'blog', type: 'blog', label: 'Blog', info: 'Write posts in Admin → Online store → Blog posts.' },
      { id: 'count', type: 'range', label: 'Number of posts to show', min: 1, max: 9, step: 1, default: 3 },
      { id: 'layout', type: 'select', label: 'Layout', options: opts(['grid', 'Grid'], ['carousel', 'Carousel: one row that scrolls sideways']), default: 'grid' },
      { id: 'columns', type: 'range', label: 'Columns on desktop (grid)', min: 1, max: 4, step: 1, default: 3 },
      { id: 'show_image', type: 'checkbox', label: 'Show featured image', default: true },
      { id: 'show_date', type: 'checkbox', label: 'Show date', default: true },
      { id: 'show_author', type: 'checkbox', label: 'Show author', default: false },
      { id: 'view_all', type: 'checkbox', label: 'Show "View all" link', default: true },
      scheme('scheme-1'),
    ],
  },
  multicolumn: {
    type: 'multicolumn', name: 'Multicolumn', groups: ['home', 'product', 'collection', 'page', 'password'], maxBlocks: 8,
    settings: [
      { id: 'heading', type: 'text', label: 'Heading', default: '', max: 120 },
      { id: 'columns', type: 'range', label: 'Columns on desktop', min: 1, max: 4, step: 1, default: 3 },
      { id: 'marker', type: 'select', label: 'Column marker', options: opts(['none', 'None'], ['number', 'Number'], ['image', 'Image']), default: 'none' },
      { id: 'alignment', type: 'select', label: 'Column alignment', options: opts(['left', 'Left'], ['center', 'Center']), default: 'left' },
      { id: 'boxed', type: 'checkbox', label: 'Show columns as cards', default: true },
      scheme('scheme-1'),
    ],
    blocks: [{ type: 'column', name: 'Column', settings: [
      { id: 'image', type: 'image', label: 'Image', info: 'Shown when the column marker is Image.' },
      { id: 'title', type: 'text', label: 'Heading', default: 'Column', max: 120 },
      { id: 'text', type: 'textarea', label: 'Description', default: 'Pair text with an image to focus on a product, a collection or a story.', max: 600 },
      { id: 'link_label', type: 'text', label: 'Link label', default: '', max: 40 },
      { id: 'link', type: 'url', label: 'Link', default: '' },
    ] }],
  },
  'collapsible-content': {
    type: 'collapsible-content', name: 'Collapsible content', groups: ['home', 'product', 'collection', 'page', 'password'], maxBlocks: 16,
    settings: [
      { id: 'heading', type: 'text', label: 'Heading', default: 'Questions', max: 120 },
      { id: 'open_first', type: 'checkbox', label: 'Open the first row', default: false },
      scheme('scheme-1'),
    ],
    blocks: [{ type: 'row', name: 'Row', settings: [
      { id: 'question', type: 'text', label: 'Heading', default: 'Question', max: 160 },
      { id: 'answer', type: 'textarea', label: 'Content', default: 'Answer', max: 1500 },
    ] }],
  },
  slideshow: {
    type: 'slideshow', name: 'Slideshow', groups: ['home', 'product', 'collection', 'page'], maxBlocks: 8,
    settings: [
      { id: 'height', type: 'select', label: 'Slide height', options: opts(['small', 'Small'], ['medium', 'Medium'], ['large', 'Large']), default: 'medium' },
      { id: 'overlay', type: 'range', label: 'Image overlay opacity', min: 0, max: 90, step: 5, unit: '%', default: 40 },
      { id: 'position', type: 'select', label: 'Content position', options: opts(['top', 'Top'], ['center', 'Center'], ['bottom', 'Bottom']), default: 'center' },
      { id: 'alignment', type: 'select', label: 'Content alignment', options: ALIGN, default: 'center' },
      { id: 'show_arrows', type: 'checkbox', label: 'Show arrows', default: true },
      { id: 'show_dots', type: 'checkbox', label: 'Show dots', default: true },
      { id: 'autoplay', type: 'checkbox', label: 'Change slides automatically', default: false, info: 'Pauses on hover and focus, and is off for visitors who ask for reduced motion.' },
      { id: 'interval', type: 'range', label: 'Seconds per slide', min: 3, max: 10, step: 1, unit: 's', default: 5 },
      scheme('scheme-1'),
    ],
    blocks: [{ type: 'slide', name: 'Slide', settings: [
      { id: 'image', type: 'image', label: 'Image', info: 'Without an image, the slide uses the color scheme.' },
      { id: 'alt', type: 'text', label: 'Image description', default: '', max: 160, info: 'For screen readers. Leave empty if the image is only decoration.' },
      { id: 'heading', type: 'text', label: 'Heading', default: 'Slide', max: 120 },
      { id: 'text', type: 'textarea', label: 'Text', default: '', max: 300 },
      { id: 'button_label', type: 'text', label: 'Button label', default: '', max: 40, info: 'Leave the label empty to hide the button.' },
      { id: 'button_link', type: 'url', label: 'Button link', default: '' },
    ] }],
  },
  video: {
    type: 'video', name: 'Video', groups: ['home', 'product', 'collection', 'page', 'password'],
    settings: [
      { id: 'heading', type: 'text', label: 'Heading', default: '', max: 120 },
      { id: 'url', type: 'url', label: 'Video link', info: 'A YouTube or Vimeo link, or a direct https link to an .mp4 or .webm file. YouTube and Vimeo load only after the visitor presses play.' },
      { id: 'cover', type: 'image', label: 'Cover image', info: 'Shown before the video plays. A direct file uses it as its poster.' },
      { id: 'title', type: 'text', label: 'Video description', default: '', max: 120, info: 'For screen readers, e.g. "How we mint a bar".' },
      { id: 'ratio', type: 'select', label: 'Shape', options: opts(['16-9', 'Wide (16:9)'], ['4-3', 'Standard (4:3)'], ['1-1', 'Square']), default: '16-9' },
      { id: 'full_width', type: 'checkbox', label: 'Full width', default: false },
      scheme('scheme-1'),
    ],
  },
  newsletter: {
    type: 'newsletter', name: 'Email signup', groups: ['home', 'product', 'collection', 'page', 'footer', 'password'],
    settings: [
      { id: 'heading', type: 'text', label: 'Heading', default: 'Subscribe to our emails', max: 120 },
      { id: 'text', type: 'textarea', label: 'Text', default: 'New arrivals and restocks. No spam, unsubscribe anytime.', max: 400 },
      { id: 'button_label', type: 'text', label: 'Button label', default: 'Subscribe', max: 30 },
      { id: 'tag', type: 'text', label: 'Tag sign-ups as', same: true, default: '', max: 24, info: 'Optional, e.g. "waitlist". Shown as the source in Email → Subscribers, so you can tell this list apart. Lowercase letters, numbers and dashes.' },
      scheme('scheme-2'),
    ],
  },
  'contact-form': {
    type: 'contact-form', name: 'Contact form', groups: ['home', 'page'], limit: 1,
    settings: [
      { id: 'heading', type: 'text', label: 'Heading', default: 'Contact us', max: 120 },
      { id: 'text', type: 'textarea', label: 'Text', default: '', max: 600, info: 'Messages are emailed to your store’s contact email and are not stored in the shop. Needs email sending and the Turnstile bot check to be set up.' },
      { id: 'button_label', type: 'text', label: 'Button label', default: '', max: 30, info: 'Empty shows “Send message” in the shopper’s language.' },
      scheme('scheme-1'),
    ],
  },
  hero: {
    type: 'hero', name: 'Hero', groups: ['home', 'page', 'password'], limit: 1,
    settings: [
      { id: 'eyebrow', type: 'text', label: 'Small text above the heading', default: '', max: 80 },
      { id: 'heading', type: 'text', label: 'Heading', default: 'Say what you sell in one line', max: 140 },
      { id: 'highlight', type: 'text', label: 'Highlighted words', default: '', max: 60, info: 'Words of the heading to show in the accent color. They must appear in the heading exactly.' },
      { id: 'rotating', type: 'textarea', label: 'Rotating last line', default: '', max: 400, info: 'One phrase per line, up to 6. They take turns on a line under the heading, every few seconds. Visitors who ask for reduced motion see the first one. Leave empty for a fixed heading.' },
      { id: 'text', type: 'textarea', label: 'Text', default: 'One or two sentences on why people should care.', max: 400 },
      { id: 'label_1', type: 'text', label: 'First button label', default: 'Get started', max: 40, info: 'Leave the label empty to hide the button.' },
      { id: 'link_1', type: 'url', label: 'First button link', default: '/' },
      { id: 'label_2', type: 'text', label: 'Second button label', default: '', max: 40 },
      { id: 'link_2', type: 'url', label: 'Second button link', default: '' },
      { id: 'command', type: 'text', label: 'Command with a Copy button', same: true, default: '', max: 160, info: 'One line of code, such as an install command, shown under the buttons with a Copy button. Leave empty to hide it.' },
      { id: 'note', type: 'text', label: 'Small print under the buttons', default: '', max: 120 },
      { id: 'image', type: 'image', label: 'Screenshot or image' },
      { id: 'image_alt', type: 'text', label: 'Image description (alt text)', max: 140 },
      { id: 'frame', type: 'checkbox', label: 'Show the image in a browser window', default: true },
      { id: 'video', type: 'url', label: 'Background video', info: 'Full-screen layout only. An https link to an .mp4 or .webm file, played muted and looped. The image is its poster, and what visitors see on slow connections, small screens or with reduced motion.' },
      { id: 'layout', type: 'select', label: 'Layout', options: opts(['stacked', 'Image under the text'], ['split', 'Image beside the text'], ['cover', 'Full-screen background']), default: 'stacked' },
      { id: 'glow', type: 'checkbox', label: 'Accent glow behind the text', default: true },
      scheme('scheme-1'),
    ],
  },
  gallery: {
    type: 'gallery', name: 'Image strip', groups: ['home', 'page'], maxBlocks: 10,
    settings: [
      { id: 'heading', type: 'text', label: 'Heading', default: '', max: 120 },
      { id: 'text', type: 'textarea', label: 'Text', default: '', max: 300 },
      scheme('scheme-1'),
    ],
    blocks: [{ type: 'tile', name: 'Picture', settings: [
      { id: 'image', type: 'image', label: 'Image', info: 'Without an image, the tile shows its caption on the color scheme.' },
      { id: 'alt', type: 'text', label: 'Image description (alt text)', default: '', max: 160, info: 'Read aloud by screen readers. Leave empty if the picture is only decoration.' },
      { id: 'caption', type: 'text', label: 'Caption', default: '', max: 80 },
      { id: 'shape', type: 'select', label: 'Shape', options: opts(['landscape', 'Landscape'], ['portrait', 'Portrait'], ['square', 'Square']), default: 'landscape' },
    ] }],
  },
  panels: {
    type: 'panels', name: 'Expanding panels', groups: ['home', 'page'], maxBlocks: 4,
    settings: [
      { id: 'heading', type: 'text', label: 'Heading', default: '', max: 120 },
      { id: 'text', type: 'textarea', label: 'Text', default: '', max: 300 },
      scheme('scheme-1'),
    ],
    blocks: [{ type: 'panel', name: 'Panel', settings: [
      { id: 'image', type: 'image', label: 'Image', info: 'Without an image, the panel uses the color scheme.' },
      { id: 'alt', type: 'text', label: 'Image description (alt text)', default: '', max: 160 },
      { id: 'title', type: 'text', label: 'Title', default: 'Panel', max: 80, info: 'Always visible.' },
      { id: 'text', type: 'textarea', label: 'Short description', default: '', max: 160, info: 'Always visible, under the title.' },
      { id: 'detail', type: 'textarea', label: 'More text', default: '', max: 500, info: 'Shown when the panel is open.' },
      { id: 'features', type: 'textarea', label: 'Feature list', default: '', max: 400, info: 'One per line. Shown when the panel is open.' },
      { id: 'link_label', type: 'text', label: 'Link label', default: '', max: 40 },
      { id: 'link', type: 'url', label: 'Link', default: '' },
    ] }],
  },
  slogans: {
    type: 'slogans', name: 'Slogan tabs', groups: ['home', 'page'], maxBlocks: 6,
    settings: [
      { id: 'autoplay', type: 'checkbox', label: 'Change phrase automatically', default: true, info: 'Pauses on hover and focus, and is off for visitors who ask for reduced motion.' },
      { id: 'interval', type: 'range', label: 'Seconds per phrase', min: 4, max: 12, step: 1, unit: 's', default: 6 },
      scheme('scheme-1'),
    ],
    // One block is one phrase of the slogan, with up to three pictures that slide in when the phrase is chosen.
    blocks: [{ type: 'slogan', name: 'Phrase', settings: [
      { id: 'text', type: 'text', label: 'Phrase', default: 'Say one thing.', max: 120, info: 'Phrases run together as one sentence. The chosen one is lit, the others are dimmed.' },
      ...[1, 2, 3].flatMap((k): Setting[] => [
        { id: `image_${k}`, type: 'image', label: `Picture ${k}`, info: k === 1 ? 'Up to three pictures per phrase. Leave a picture empty to skip it.' : undefined },
        { id: `alt_${k}`, type: 'text', label: `Picture ${k} description (alt text)`, default: '', max: 160 },
        { id: `caption_${k}`, type: 'text', label: `Picture ${k} caption`, default: '', max: 60, info: 'Shown when the picture is hovered or focused.' },
        { id: `shape_${k}`, type: 'select', label: `Picture ${k} shape`, options: opts(['landscape', 'Landscape'], ['portrait', 'Tall portrait'], ['square', 'Square']), default: k === 2 ? 'portrait' : 'landscape' },
      ]),
    ] }],
  },
  globe: {
    type: 'globe', name: 'World network', groups: ['home', 'page'], maxBlocks: 4,
    settings: [
      { id: 'eyebrow', type: 'text', label: 'Small text above the heading', default: '', max: 80 },
      { id: 'heading', type: 'text', label: 'Heading', default: 'Sell anywhere, settle directly', max: 140 },
      { id: 'text', type: 'textarea', label: 'Text', default: '', max: 600 },
      { id: 'label_store', type: 'text', label: 'Store label', default: 'Your store', max: 30, info: 'The first stop on the drawn route.' },
      { id: 'label_server', type: 'text', label: 'Payment server label', default: 'Your payment server', max: 30, info: 'Drawn apart from the store, so it is clear who runs what.' },
      { id: 'label_wallet', type: 'text', label: 'Wallet label', default: 'Your wallet', max: 30 },
      { id: 'status_title', type: 'text', label: 'Status card title', default: '', max: 40, info: 'A small card over the picture, e.g. "Payment received". Leave empty for no card. It illustrates a product state; do not use it for live figures.' },
      { id: 'status_text', type: 'text', label: 'Status card text', default: '', max: 60 },
      { id: 'image', type: 'image', label: 'Your own picture', info: 'Replaces the drawn globe, e.g. a rendered scene.' },
      { id: 'image_alt', type: 'text', label: 'Image description (alt text)', default: '', max: 160 },
      scheme('scheme-1'),
    ],
    blocks: [{ type: 'point', name: 'Point', settings: [
      { id: 'title', type: 'text', label: 'Title', default: 'Point', max: 60 },
      { id: 'text', type: 'textarea', label: 'Text', default: '', max: 200 },
    ] }],
  },
  showcase: {
    type: 'showcase', name: 'Layered showcase', groups: ['home', 'page'], maxBlocks: 6,
    settings: [
      { id: 'eyebrow', type: 'text', label: 'Small text above the heading', default: '', max: 80 },
      { id: 'heading', type: 'text', label: 'Heading', default: 'Everything in one place', max: 140 },
      { id: 'text', type: 'textarea', label: 'Text', default: '', max: 500 },
      { id: 'label', type: 'text', label: 'Button label', default: '', max: 40, info: 'Leave the label empty to hide the button.' },
      { id: 'link', type: 'url', label: 'Button link', default: '' },
      { id: 'image', type: 'image', label: 'Back picture', info: 'The large picture at the back, e.g. a screenshot.' },
      { id: 'image_alt', type: 'text', label: 'Back picture description (alt text)', default: '', max: 160 },
      { id: 'image_front', type: 'image', label: 'Front picture', info: 'A smaller picture laid over the back one, e.g. a detail. Optional.' },
      { id: 'image_front_alt', type: 'text', label: 'Front picture description (alt text)', default: '', max: 160 },
      { id: 'layout', type: 'select', label: 'Pictures', options: opts(['right', 'Right of the text'], ['left', 'Left of the text']), default: 'right' },
      { id: 'motion', type: 'select', label: 'Picture motion', options: MOTION, default: 'none', info: 'Moves the pictures as a group while visitors scroll. Still in the editor and for visitors who ask for reduced motion.' },
      { id: 'depth', type: 'select', label: 'Depth on scroll', options: opts(['none', 'Off'], ['subtle', 'Subtle'], ['strong', 'Strong']), default: 'subtle', info: 'The layers move at different speeds as visitors scroll. Off for visitors who ask for reduced motion.' },
      scheme('scheme-1'),
    ],
    // A chip is a small status label floating over the pictures, like the badges in your admin.
    blocks: [{ type: 'chip', name: 'Status chip', settings: [
      { id: 'label', type: 'text', label: 'Label', default: 'Paid', max: 40 },
      { id: 'note', type: 'text', label: 'Small text', default: '', max: 60 },
      { id: 'tone', type: 'select', label: 'Dot color', options: opts(['ok', 'Green'], ['info', 'Blue'], ['warn', 'Yellow'], ['bad', 'Red'], ['neutral', 'Gray']), default: 'ok', info: 'Illustrates a state; do not use chips for live figures.' },
    ] }],
  },
  'feature-grid': {
    type: 'feature-grid', name: 'Feature grid', groups: ['home', 'page'], maxBlocks: 12,
    settings: [
      { id: 'heading', type: 'text', label: 'Heading', default: 'Always included', max: 120 },
      { id: 'text', type: 'textarea', label: 'Text', default: '', max: 300 },
      { id: 'layout', type: 'select', label: 'Layout', options: opts(['bento', 'Two large, then three across'], ['three', 'Three across'], ['two', 'Two across'], ['carousel', 'One scrolling row']), default: 'bento' },
      { id: 'filters', type: 'checkbox', label: 'Show filter buttons', default: false, info: 'One button per Tag used by the features below, plus All. Pressing one shows only the features with that tag. Works best with Three across, Two across or the scrolling row (in the first layout the large cards keep their positions). Needs script; without it every feature is shown.' },
      { id: 'card_style', type: 'select', label: 'Picture background', options: opts(['light', 'Light panel'], ['surface', 'Color scheme']), default: 'light', info: 'A light panel makes screenshots and drawings stand out on a dark page.' },
      scheme('scheme-1'),
    ],
    blocks: [{ type: 'card', name: 'Feature', settings: [
      { id: 'image', type: 'image', label: 'Picture', info: 'A screenshot or drawing. Without one the card shows only its text.' },
      { id: 'alt', type: 'text', label: 'Picture description (alt text)', default: '', max: 160 },
      { id: 'title', type: 'text', label: 'Title', default: 'Feature', max: 80 },
      { id: 'text', type: 'textarea', label: 'Text', default: '', max: 240 },
      { id: 'tag', type: 'text', label: 'Tag', default: '', max: 30, info: 'Used by the filter buttons. Features with the same tag (written the same way) go together.' },
      { id: 'link_label', type: 'text', label: 'Link label', default: '', max: 40 },
      { id: 'link', type: 'url', label: 'Link', default: '' },
    ] }],
  },
  timeline: {
    type: 'timeline', name: 'Timeline', groups: ['home', 'page'], maxBlocks: 8,
    settings: [
      { id: 'eyebrow', type: 'text', label: 'Small text above the heading', default: '', max: 80 },
      { id: 'heading', type: 'text', label: 'Heading', default: 'How it works', max: 140 },
      { id: 'text', type: 'textarea', label: 'Text', default: '', max: 400 },
      scheme('scheme-1'),
    ],
    // One block is one numbered step. A line fills as visitors scroll, and each step lights up as it is reached.
    blocks: [{ type: 'step', name: 'Step', settings: [
      { id: 'title', type: 'text', label: 'Title', default: 'Step', max: 80 },
      { id: 'text', type: 'textarea', label: 'Text', default: '', max: 600, info: 'A blank line starts a new paragraph.' },
      { id: 'code', type: 'textarea', label: 'Code', same: true, default: '', max: 1200, info: 'Optional commands, shown with a Copy button.' },
      { id: 'image', type: 'image', label: 'Picture', info: 'Optional. Shown beside the step on wide screens.' },
      { id: 'alt', type: 'text', label: 'Picture description (alt text)', default: '', max: 160 },
      { id: 'link_label', type: 'text', label: 'Link label', default: '', max: 40 },
      { id: 'link', type: 'url', label: 'Link', default: '' },
    ] }],
  },
  'logo-list': {
    type: 'logo-list', name: 'Logo list', groups: ['home', 'page', 'password'], maxBlocks: 8,
    settings: [
      { id: 'heading', type: 'text', label: 'Heading', default: 'Built on', max: 120 },
      { id: 'scroll', type: 'checkbox', label: 'Scroll the logos sideways', default: false, info: 'A slow, endless row that pauses on hover. Still for visitors who ask for reduced motion.' },
      scheme('scheme-1'),
    ],
    blocks: [{ type: 'logo', name: 'Logo', settings: [
      { id: 'image', type: 'image', label: 'Logo image', info: 'Optional. Without one, the name is shown as text.' },
      { id: 'name', type: 'text', label: 'Name', default: 'Partner', max: 40 },
      { id: 'link', type: 'url', label: 'Link', default: '' },
    ] }],
  },
  stats: {
    type: 'stats', name: 'Stats', groups: ['home', 'page'], maxBlocks: 4,
    settings: [
      { id: 'heading', type: 'text', label: 'Heading', default: '', max: 120 },
      { id: 'count_up', type: 'checkbox', label: 'Count up when shown', default: false, info: 'Figures that start with a number count up from zero the first time they come into view. Still for visitors who ask for reduced motion.' },
      scheme('scheme-2'),
    ],
    blocks: [{ type: 'stat', name: 'Figure', settings: [
      { id: 'value', type: 'text', label: 'Figure', default: '100%', max: 16 },
      { id: 'label', type: 'text', label: 'What it means', default: 'Describe the figure', max: 80 },
    ] }],
  },
  pricing: {
    type: 'pricing', name: 'Pricing', groups: ['home', 'page'], maxBlocks: 4,
    settings: [
      { id: 'heading', type: 'text', label: 'Heading', default: 'Pricing', max: 120 },
      { id: 'text', type: 'textarea', label: 'Text', default: '', max: 300 },
      scheme('scheme-1'),
    ],
    blocks: [{ type: 'plan', name: 'Plan', settings: [
      { id: 'name', type: 'text', label: 'Plan name', default: 'Plan', max: 40 },
      { id: 'price', type: 'text', label: 'Price', default: 'Free', max: 24, info: 'Written as it should show, e.g. "Free", "€29" or "Soon".' },
      { id: 'period', type: 'text', label: 'After the price', default: '', max: 30, info: 'e.g. "/month". Optional.' },
      { id: 'text', type: 'textarea', label: 'Description', default: '', max: 300 },
      { id: 'features', type: 'textarea', label: 'Included', default: 'First feature\nSecond feature', max: 1200, info: 'One per line.' },
      { id: 'button_label', type: 'text', label: 'Button label', default: 'Choose', max: 40 },
      { id: 'button_link', type: 'url', label: 'Button link', default: '' },
      { id: 'highlight', type: 'checkbox', label: 'Highlight this plan', default: false },
      { id: 'badge', type: 'text', label: 'Badge', default: '', max: 24, info: 'e.g. "Coming soon". Optional.' },
    ] }],
  },
  comparison: {
    type: 'comparison', name: 'Comparison table', groups: ['home', 'page'], maxBlocks: 16,
    settings: [
      { id: 'heading', type: 'text', label: 'Heading', default: 'How we compare', max: 120 },
      { id: 'text', type: 'textarea', label: 'Text', default: '', max: 300 },
      { id: 'column_1', type: 'text', label: 'First column', default: 'Us', max: 30 },
      { id: 'column_2', type: 'text', label: 'Second column', default: 'Others', max: 30 },
      { id: 'column_3', type: 'text', label: 'Third column', default: '', max: 30, info: 'Optional.' },
      scheme('scheme-1'),
    ],
    blocks: [{ type: 'row', name: 'Row', settings: [
      { id: 'feature', type: 'text', label: 'Feature', default: 'Feature', max: 100 },
      { id: 'value_1', type: 'text', label: 'First column', default: 'yes', max: 40, info: '"yes" and "no" show as ✓ and ✗; anything else shows as written.' },
      { id: 'value_2', type: 'text', label: 'Second column', default: 'no', max: 40 },
      { id: 'value_3', type: 'text', label: 'Third column', default: '', max: 40 },
    ] }],
  },
  code: {
    type: 'code', name: 'Code block', groups: ['home', 'page'], maxBlocks: 6,
    settings: [
      { id: 'heading', type: 'text', label: 'Heading', default: 'Try it', max: 120 },
      { id: 'text', type: 'textarea', label: 'Text', default: '', max: 400 },
      { id: 'code', type: 'textarea', label: 'Code', same: true, default: 'npm install', max: 2000, info: 'Shown as written, with a Copy button.' },
      { id: 'caption', type: 'text', label: 'Caption under the code', default: '', max: 160 },
      scheme('scheme-2'),
    ],
    blocks: [{ type: 'tab', name: 'Tab', settings: [
      { id: 'label', type: 'text', label: 'Tab name', default: 'Tab', max: 30 },
      { id: 'code', type: 'textarea', label: 'Code', same: true, default: '', max: 2000, info: 'Add tabs to show several versions of the code (for example one per language). A tab needs a name and code to appear. With no tabs that appear, the Code field above is shown.' },
    ] }],
  },
  html: {
    type: 'html', name: 'Custom HTML', groups: ['home', 'page'], maxBlocks: 0,
    settings: [
      { id: 'code', type: 'textarea', label: 'HTML', default: '', max: 30000, ownerOnly: true, info: 'For a hand-built section. Only the owner can change it. Only known tags are kept: no scripts, forms, iframes or event handlers, images only from paths on this site, and only a few style properties. Style it with the Custom CSS setting; the section has no container of its own. Not in the default theme.' },
      scheme('scheme-1'),
    ],
  },
  'product-recommendations': {
    type: 'product-recommendations', name: 'Product recommendations', groups: ['product'], limit: 1,
    settings: [
      { id: 'heading', type: 'text', label: 'Heading', default: 'You may also like', max: 120 },
      { id: 'count', type: 'range', label: 'Maximum products to show', min: 2, max: 10, step: 1, default: 4 },
      { id: 'columns', type: 'range', label: 'Columns on desktop', min: 2, max: 5, step: 1, default: 4 },
      { id: 'columns_mobile', type: 'select', label: 'Columns on mobile', options: opts(['1', '1'], ['2', '2']), default: '2' },
      scheme('scheme-1'),
    ],
  },
  'product-reviews': {
    type: 'product-reviews', name: 'Product reviews', groups: ['product'], limit: 1,
    settings: [
      { id: 'heading', type: 'text', label: 'Heading', default: 'Customer reviews', max: 120 },
      { id: 'show_form', type: 'checkbox', label: 'Let shoppers write a review here', default: true, info: 'Buyers can always review through the link in their review email and on their order page.' },
      { id: 'empty_text', type: 'text', label: 'Text when there are no reviews yet', default: 'No reviews yet.', max: 160 },
      scheme('scheme-1'),
    ],
  },
  'content-list': {
    type: 'content-list', name: 'Content', groups: ['home', 'product', 'collection', 'page'],
    settings: [
      { id: 'content', type: 'content_type', label: 'Content type', info: 'Shows its published entries, in their order. Make types in Content → Content types.' },
      { id: 'heading', type: 'text', label: 'Heading', default: '', max: 120, info: 'Empty shows the name of the type.' },
      { id: 'layout', type: 'select', label: 'Layout', options: [{ value: 'cards', label: 'Cards with a picture' }, { value: 'rows', label: 'Rows that open' }], default: 'cards', info: 'Entries without a page of their own always open in rows.' },
      { id: 'columns', type: 'range', label: 'Columns on desktop', min: 2, max: 5, step: 1, default: 4 },
      { id: 'limit', type: 'range', label: 'Entries to show', min: 1, max: 50, step: 1, default: 12 },
      { id: 'open_first', type: 'checkbox', label: 'Open the first row', default: false },
      scheme('scheme-1'),
    ],
  },
  'custom-field': {
    type: 'custom-field', name: 'Custom field', groups: ['product', 'collection'],
    settings: [
      { id: 'field', type: 'custom_field', label: 'Field', info: 'Shows this field of the product or collection being viewed. Draws nothing where it is empty. Define fields in Settings → Custom fields.' },
      { id: 'heading', type: 'text', label: 'Heading', default: '', max: 120, info: 'Empty shows the field’s name.' },
      { id: 'alignment', type: 'select', label: 'Content alignment', options: ALIGN, default: 'left' },
      scheme('scheme-1'),
    ],
  },
  'product-main': {
    type: 'product-main', name: 'Product', groups: ['product'], fixed: true, movable: true,
    settings: [
      { id: 'gallery_position', type: 'select', label: 'Gallery position', options: opts(['left', 'Left'], ['right', 'Right']), default: 'left' },
      { id: 'show_breadcrumb', type: 'checkbox', label: 'Show breadcrumb', default: true },
      { id: 'show_description', type: 'checkbox', label: 'Show description', default: true },
      { id: 'show_specs', type: 'checkbox', label: 'Show specifications', default: true },
      { id: 'show_custom_fields', type: 'checkbox', label: 'Show custom fields', default: true, info: 'The fields marked “Show on the page” in Settings → Custom fields.' },
    ],
  },
  'collection-main': {
    type: 'collection-main', name: 'Product grid', groups: ['collection'], fixed: true, movable: true,
    settings: [
      { id: 'columns', type: 'select', label: 'Columns on desktop', options: opts(['auto', 'Fit the width'], ['2', '2'], ['3', '3'], ['4', '4'], ['5', '5']), default: 'auto' },
      { id: 'show_description', type: 'checkbox', label: 'Show title and description', default: true },
      { id: 'show_image', type: 'checkbox', label: 'Show the collection image', default: true },
      { id: 'show_filters', type: 'checkbox', label: 'Show stock filter and sorting', default: true },
      { id: 'show_custom_fields', type: 'checkbox', label: 'Show custom fields', default: true, info: 'The fields marked “Show on the page” in Settings → Custom fields.' },
    ],
  },
  'page-content': {
    type: 'page-content', name: 'Page content', groups: ['page'], fixed: true, movable: true,
    settings: [
      { id: 'width', type: 'select', label: 'Content width', options: opts(['narrow', 'Narrow'], ['wide', 'Wide']), default: 'narrow' },
      { id: 'alignment', type: 'select', label: 'Text alignment', options: opts(['left', 'Left'], ['center', 'Center']), default: 'left' },
      { id: 'show_title', type: 'checkbox', label: 'Show the page title', default: true },
    ],
  },
  'password-main': {
    type: 'password-main', name: 'Password page', groups: ['password'], fixed: true, movable: true,
    settings: [
      scheme('scheme-1'),
      { id: 'show_logo', type: 'checkbox', label: 'Show the logo', default: true, info: 'Without a logo in Theme settings, the store name is shown.' },
      { id: 'heading', type: 'text', label: 'Heading', default: '', max: 120, info: 'Empty shows the store name. The message for visitors is set in Online store → Preferences.' },
      { id: 'show_signup', type: 'checkbox', label: 'Show email signup', default: true },
      { id: 'signup_button', type: 'text', label: 'Signup button label', default: 'Notify me', max: 30 },
      { id: 'password_label', type: 'text', label: 'Password link label', default: 'Enter using password', max: 60 },
      { id: 'show_owner_link', type: 'checkbox', label: 'Show the store owner sign-in link', default: true },
    ],
  },
  footer: {
    type: 'footer', name: 'Footer', groups: ['footer'], fixed: true, maxBlocks: 4,
    settings: [
      scheme('scheme-1'),
      { id: 'newsletter', type: 'checkbox', label: 'Show email signup', default: true },
      { id: 'newsletter_heading', type: 'text', label: 'Email signup heading', default: 'Newsletter', max: 80 },
      { id: 'newsletter_text', type: 'text', label: 'Email signup text', default: 'New arrivals and restocks. No spam, unsubscribe anytime.', max: 200 },
      { id: 'show_social', type: 'checkbox', label: 'Show social media icons', default: true },
      { id: 'show_policies', type: 'checkbox', label: 'Show policy links', default: true, info: 'Policies are written in Settings → Policies.' },
      { id: 'copyright', type: 'text', label: 'Copyright text', default: '', max: 120, info: 'Empty shows © year and the store name.' },
    ],
    blocks: [
      { type: 'links', name: 'Menu', settings: [
        { id: 'heading', type: 'text', label: 'Heading', default: 'Shop', max: 60 },
        { id: 'links', type: 'links', label: 'Links', max: 10 },
      ] },
      { type: 'text', name: 'Text', settings: [
        { id: 'heading', type: 'text', label: 'Heading', default: '', max: 60 },
        { id: 'text', type: 'textarea', label: 'Text', default: 'Share contact information, store details and brand content with your customers.', max: 600 },
      ] },
    ],
  },
};

// "Panel" is a shared setting: added just before the colour scheme of the content sections that sit on the page width.
for (const type of ['rich-text', 'featured-products', 'collection-list', 'image-with-text', 'blog-posts', 'multicolumn', 'collapsible-content', 'newsletter', 'contact-form', 'feature-grid', 'logo-list', 'stats', 'pricing', 'comparison', 'code', 'custom-field']) {
  const list = SECTIONS[type].settings;
  list.splice(list.findIndex((x) => x.type === 'color_scheme'), 0, PANEL);
}

// ── Value coercion ───────────────────────────────────────────────────────
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').slice(0, max) : '');
const oneLine = (v: unknown, max: number) => str(v, max).replace(/\s+/g, ' ').trim();

/** Links a merchant may set: site paths, https URLs, mailto: and #anchors. Never javascript: or protocol-relative. */
export function safeUrl(v: unknown): string {
  const s = oneLine(v, 300);
  if (!s) return '';
  if (/^\/(?![/\\])[^\s]*$/.test(s)) return s;
  if (/^#[\w-]{0,60}$/.test(s)) return s;
  if (/^mailto:[^\s@<>"]+@[^\s@<>"]+$/i.test(s)) return s;
  try {
    const u = new URL(s);
    if (u.protocol === 'https:' && !u.username && !u.password) return u.href;
  } catch { /* not a URL */ }
  return '';
}

export const isThemeImageRef = (v: unknown): v is string => typeof v === 'string' && IMAGE_REF_RE.test(v);

function coerce(s: Setting, v: unknown, ctx: Ctx): unknown {
  switch (s.type) {
    case 'text': return v === undefined ? (s.default ?? '') : oneLine(v, s.max ?? 200);
    case 'textarea': return v === undefined ? (s.default ?? '') : str(v, s.max ?? 2000).replace(/\r\n/g, '\n').trim();
    case 'url': return v === undefined ? (s.default ?? '') : safeUrl(v);
    case 'image': return isThemeImageRef(v) ? v : '';
    case 'checkbox': return typeof v === 'boolean' ? v : s.default;
    case 'select': return typeof v === 'string' && s.options.some((o) => o.value === v) ? v : s.default;
    case 'range': {
      const n = typeof v === 'number' ? v : Number(v);
      if (!Number.isFinite(n)) return s.default;
      const stepped = Math.round((n - s.min) / s.step) * s.step + s.min;
      return Math.min(s.max, Math.max(s.min, Number(stepped.toFixed(4))));
    }
    case 'color_scheme': return typeof v === 'string' && ctx.schemes.has(v) ? v : ctx.schemes.has(s.default) ? s.default : ctx.firstScheme;
    case 'font': return typeof v === 'string' && ctx.fonts.has(v) ? v : s.default;
    case 'products': return Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && SLUG_RE.test(x)))].slice(0, s.max) : [];
    case 'collection': return typeof v === 'string' && SLUG_RE.test(v) ? v : '';
    case 'blog': return typeof v === 'string' && SLUG_RE.test(v) ? v : '';
    case 'content_type': return typeof v === 'string' && v.length <= 40 && SLUG_RE.test(v) ? v : '';
    case 'custom_field': return typeof v === 'string' && /^(product|collection):[a-z][a-z0-9_]{0,39}$/.test(v) ? v : '';
    case 'collections': return Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && SLUG_RE.test(x)))].slice(0, s.max) : [];
    case 'links': return links(v, s.max, s.sub ?? 0);
    case 'css': return sanitizeCss(v);
    case 'header': return undefined;
  }
}

/** Cleaned links; a link without a label or a safe address is dropped, with its sub-links. */
function links(v: unknown, max: number, sub: number): Link[] {
  if (!Array.isArray(v)) return [];
  const out: Link[] = [];
  for (const l of v.slice(0, max)) {
    const label = oneLine(l?.label, 60), url = safeUrl(l?.url);
    if (!label || !url) continue;
    const children = sub ? links(l?.links, sub, 0) : [];
    out.push(children.length ? { label, url, links: children } : { label, url });
  }
  return out;
}

/** Custom CSS can't contain `<` (so it can never close its <style> tag) or @import. */
export function sanitizeCss(v: unknown): string {
  return str(v, LIMITS.css).replace(/</g, '').replace(/@import[^;]*;?/gi, '').trim();
}

type Ctx = { schemes: Set<string>; firstScheme: string; fonts: Set<string> };

function settingsFor(defs: Setting[], raw: unknown, ctx: Ctx): Record<string, any> {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const out: Record<string, any> = {};
  for (const d of defs) {
    if (d.type === 'header') continue;
    out[d.id] = coerce(d, src[d.id], ctx);
  }
  return out;
}

export const defaultsFor = (defs: Setting[]) => settingsFor(defs, {}, { schemes: new Set(['scheme-1', 'scheme-2', 'scheme-3', 'scheme-4']), firstScheme: 'scheme-1', fonts: new Set(['inter', 'system']) });

const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, '0')).join('');

function normalizeNode(raw: any, schema: SectionSchema | BlockSchema, ctx: Ctx, seen: Set<string>): Node {
  let id = typeof raw?.id === 'string' && ID_RE.test(raw.id) && !seen.has(raw.id) ? raw.id : newId();
  while (seen.has(id)) id = newId();
  seen.add(id);
  const node: Node = { id, type: schema.type, settings: settingsFor(schema.settings, raw?.settings, ctx) };
  if (raw?.hidden === true && !('fixed' in schema && schema.fixed)) node.hidden = true;
  const sec = schema as SectionSchema;
  if (sec.blocks?.length) {
    const counts = new Map<string, number>();
    const blocks: Node[] = [];
    for (const b of Array.isArray(raw?.blocks) ? raw.blocks : []) {
      const bs = sec.blocks.find((x) => x.type === b?.type);
      if (!bs) continue;
      const n = (counts.get(bs.type) ?? 0) + 1;
      if (bs.limit && n > bs.limit) continue;
      if (blocks.length >= (sec.maxBlocks ?? 16)) break;
      counts.set(bs.type, n);
      blocks.push(normalizeNode(b, bs, ctx, seen));
    }
    node.blocks = blocks;
  }
  return node;
}

/**
 * Coerces anything into a valid theme. `base` supplies the fixed header and
 * footer if the input lacks them, and the scheme list if it has none.
 */
/**
 * Sections that shipped after themes already existed. Each is added once to a theme that has not
 * been offered it (just after the template's main section); the id then goes into `introduced`, so
 * removing the section later sticks.
 */
export const INTRODUCED: { id: string; group: GroupKind; type: string; after: string }[] = [
  { id: 'product-recommendations', group: 'product', type: 'product-recommendations', after: 'product-main' },
  // Draws nothing until Settings → Product reviews is on.
  { id: 'product-reviews', group: 'product', type: 'product-reviews', after: 'product-main' },
];

export function normalizeTheme(input: unknown, base: Theme): Theme {
  const raw: any = input && typeof input === 'object' ? input : {};

  const schemes: Scheme[] = [];
  for (const s of Array.isArray(raw.schemes) ? raw.schemes : base.schemes) {
    if (schemes.length >= LIMITS.schemes) break;
    if (!s || typeof s.id !== 'string' || !ID_RE.test(s.id) || schemes.some((x) => x.id === s.id)) continue;
    const c = (k: string, d: string) => (typeof s[k] === 'string' && COLOR_RE.test(s[k]) ? s[k].toLowerCase() : d);
    schemes.push({ id: s.id, name: oneLine(s.name, 40) || s.id, background: c('background', '#0a0a0b'), text: c('text', '#ededf1'), accent: c('accent', '#f7931a'), accentText: c('accentText', '#1b0f00') });
  }
  if (!schemes.length) schemes.push(...base.schemes);

  const fonts: CustomFont[] = [];
  for (const f of Array.isArray(raw.fonts) ? raw.fonts : []) {
    if (fonts.length >= LIMITS.customFonts) break;
    if (!f || typeof f.id !== 'string' || !/^custom-[a-f0-9]{16}$/.test(f.id) || typeof f.ref !== 'string' || !FONT_REF_RE.test(f.ref)) continue;
    if (fonts.some((x) => x.id === f.id)) continue;
    fonts.push({ id: f.id, name: oneLine(f.name, 40) || 'Custom font', ref: f.ref });
  }

  const ctx: Ctx = {
    schemes: new Set(schemes.map((s) => s.id)),
    firstScheme: schemes[0].id,
    fonts: new Set([SYSTEM_FONT.id, ...FONT_LIBRARY.map((f) => f.id), ...fonts.map((f) => f.id)]),
  };

  const settings: Record<string, any> = {};
  for (const cat of THEME_SETTINGS) Object.assign(settings, settingsFor(cat.settings, raw.settings, ctx));

  const pageTemplates: PageTemplate[] = [];
  for (const t of Array.isArray(raw.pageTemplates) ? raw.pageTemplates : base.pageTemplates ?? []) {
    if (pageTemplates.length >= LIMITS.pageTemplates) break;
    if (!t || typeof t.id !== 'string' || !TEMPLATE_ID_RE.test(t.id) || pageTemplates.some((x) => x.id === t.id)) continue;
    pageTemplates.push({ id: t.id, name: oneLine(t.name, 40) || t.id });
  }

  const seen = new Set<string>();
  const groups: Record<string, Node[]> = {};
  for (const g of [...GROUP_KINDS, ...pageTemplates.map((t) => `page-${t.id}`)]) {
    const kind = groupKind(g);
    const source = Array.isArray(raw.groups?.[g]) ? raw.groups[g] : base.groups[g] ?? base.groups[kind] ?? [];
    const list: Node[] = [];
    for (const n of source) {
      const schema = SECTIONS[n?.type];
      if (!schema || !schema.groups.includes(kind) || list.length >= LIMITS.sectionsPerGroup) continue;
      if (schema.fixed && list.some((x) => x.type === schema.type)) continue;
      if (schema.limit && list.filter((x) => x.type === schema.type).length >= schema.limit) continue;
      list.push(normalizeNode(n, schema, ctx, seen));
    }
    // Fixed sections always exist: header last in the header group, footer first in the footer group,
    // and a template's main section first (the merchant can move it afterwards).
    // A base without this template (a theme made before it existed) gets the section's defaults.
    const fixedTypes = Object.values(SECTIONS).filter((x) => x.fixed && x.groups.includes(kind)).map((x) => x.type);
    for (const type of fixedTypes) {
      const fixed = (base.groups[kind] ?? []).find((n) => n.type === type) ?? { id: type, type, settings: {} };
      if (!list.some((x) => x.type === fixed.type)) {
        const n = normalizeNode(fixed, SECTIONS[fixed.type], ctx, seen);
        if (g === 'header') list.push(n); else list.unshift(n);
      }
    }
    groups[g] = list;
  }
  const introduced = new Set<string>(Array.isArray(raw.introduced) ? raw.introduced.filter((x: unknown): x is string => typeof x === 'string') : []);
  for (const it of INTRODUCED) {
    if (introduced.has(it.id)) continue;
    introduced.add(it.id);
    const list = groups[it.group];
    if (!list || list.some((x) => x.type === it.type) || list.length >= LIMITS.sectionsPerGroup) continue;
    const at = list.findIndex((x) => x.type === it.after);
    list.splice(at < 0 ? list.length : at + 1, 0, normalizeNode({ type: it.type, id: it.type, settings: {} }, SECTIONS[it.type], ctx, seen));
  }
  return { v: 1, settings, schemes, fonts, pageTemplates, groups, introduced: [...introduced].filter((id) => INTRODUCED.some((x) => x.id === id)) };
}

/** The schemas the editor needs, as plain JSON. */
export const editorSchema = () => ({ settings: THEME_SETTINGS, sections: SECTIONS, limits: LIMITS, fonts: { library: FONT_LIBRARY, system: SYSTEM_FONT } });

/** What a video link points at; null when it is none of the supported kinds. */
export type VideoSource = { kind: 'youtube' | 'vimeo'; id: string } | { kind: 'file'; url: string };
export function videoSource(url: unknown): VideoSource | null {
  const raw = typeof url === 'string' ? url : '';
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== 'https:' || u.username || u.password) return null;
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  if (host === 'youtu.be') {
    const id = u.pathname.slice(1);
    return /^[\w-]{11}$/.test(id) ? { kind: 'youtube', id } : null;
  }
  if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'youtube-nocookie.com') {
    const m = u.pathname.match(/^\/(?:embed|shorts|live)\/([\w-]{11})$/);
    const id = m ? m[1] : u.pathname === '/watch' ? (u.searchParams.get('v') ?? '') : '';
    return /^[\w-]{11}$/.test(id) ? { kind: 'youtube', id } : null;
  }
  if (host === 'vimeo.com' || host === 'player.vimeo.com') {
    const m = u.pathname.match(/^\/(?:video\/)?(\d{5,12})$/);
    return m ? { kind: 'vimeo', id: m[1] } : null;
  }
  if (/\.(mp4|webm)$/i.test(u.pathname)) return { kind: 'file', url: u.href };
  return null;
}
