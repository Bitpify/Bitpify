// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
/**
 * Theme sections → HTML. Every value read here went through normalizeTheme
 * (schema.ts), and JSX escapes all text, so merchant content can't inject
 * markup. In the editor preview, sections and blocks carry data-t-* ids so
 * clicking one selects it in the editor.
 */
import type { Child, FC } from 'hono/jsx';
import { raw } from 'hono/html';
import { sanitizeHtml } from './html';
import type { Customer, Settings } from '../types';
import type { Product } from '../core/catalog';
import { productImageUrl } from '../core/catalog';
import { collectionProducts, type Collection } from '../core/collections';
import type { Article, Blog } from '../core/content';
import { plainText } from '../core/markdown';
import { FAVICON_URL, LOGO_URL, SOURCE_URL } from '../core/store';
import type { BtcRate } from '../lib/btcRate';
import { BITPIFY_FAVICON, BITPIFY_MARK_SVG } from '../views/brand';
import { Icon } from '../views/ui';
import { ProductCard } from '../views/shop';
import { ReviewForm, ReviewItem, Stars, type ReviewsCtx } from '../views/reviews';
import { roundRating } from '../core/reviews';
import { ContactForm } from '../views/contact';
import { EntryRows, FieldText } from '../views/customFields';
import { entryPath, typePath, type ShownEntry } from '../core/contentTypes';
import type { FieldResource, FieldValue } from '../core/customFields';
import { imageSrcSet, SIZES } from '../core/images';
import { countParts } from './figures';
import { SOCIAL, videoSource, type Group, type Link, type Node, type Theme } from './schema';
import { themeCss, THEME_CSS } from './css';
import { dateLocale, t } from '../i18n/index.ts';

/** CC0 brand paths from Simple Icons (24×24, filled). Nostr has none there: drawn as a stroke. */
const SOCIAL_PATHS: Record<string, string> = {
  social_x: 'M14.234 10.162 22.977 0h-2.072l-7.591 8.824L7.251 0H.258l9.168 13.343L.258 24H2.33l8.016-9.318L16.749 24h6.993zm-2.837 3.299-.929-1.329L3.076 1.56h3.182l5.965 8.532.929 1.329 7.754 11.09h-3.182z',
  social_telegram: 'M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z',
  social_instagram: 'M7.0301.084c-1.2768.0602-2.1487.264-2.911.5634-.7888.3075-1.4575.72-2.1228 1.3877-.6652.6677-1.075 1.3368-1.3802 2.127-.2954.7638-.4956 1.6365-.552 2.914-.0564 1.2775-.0689 1.6882-.0626 4.947.0062 3.2586.0206 3.6671.0825 4.9473.061 1.2765.264 2.1482.5635 2.9107.308.7889.72 1.4573 1.388 2.1228.6679.6655 1.3365 1.0743 2.1285 1.38.7632.295 1.6361.4961 2.9134.552 1.2773.056 1.6884.069 4.9462.0627 3.2578-.0062 3.668-.0207 4.9478-.0814 1.28-.0607 2.147-.2652 2.9098-.5633.7889-.3086 1.4578-.72 2.1228-1.3881.665-.6682 1.0745-1.3378 1.3795-2.1284.2957-.7632.4966-1.636.552-2.9124.056-1.2809.0692-1.6898.063-4.948-.0063-3.2583-.021-3.6668-.0817-4.9465-.0607-1.2797-.264-2.1487-.5633-2.9117-.3084-.7889-.72-1.4568-1.3876-2.1228C21.2982 1.33 20.628.9208 19.8378.6165 19.074.321 18.2017.1197 16.9244.0645 15.6471.0093 15.236-.005 11.977.0014 8.718.0076 8.31.0215 7.0301.0839m.1402 21.6932c-1.17-.0509-1.8053-.2453-2.2287-.408-.5606-.216-.96-.4771-1.3819-.895-.422-.4178-.6811-.8186-.9-1.378-.1644-.4234-.3624-1.058-.4171-2.228-.0595-1.2645-.072-1.6442-.079-4.848-.007-3.2037.0053-3.583.0607-4.848.05-1.169.2456-1.805.408-2.2282.216-.5613.4762-.96.895-1.3816.4188-.4217.8184-.6814 1.3783-.9003.423-.1651 1.0575-.3614 2.227-.4171 1.2655-.06 1.6447-.072 4.848-.079 3.2033-.007 3.5835.005 4.8495.0608 1.169.0508 1.8053.2445 2.228.408.5608.216.96.4754 1.3816.895.4217.4194.6816.8176.9005 1.3787.1653.4217.3617 1.056.4169 2.2263.0602 1.2655.0739 1.645.0796 4.848.0058 3.203-.0055 3.5834-.061 4.848-.051 1.17-.245 1.8055-.408 2.2294-.216.5604-.4763.96-.8954 1.3814-.419.4215-.8181.6811-1.3783.9-.4224.1649-1.0577.3617-2.2262.4174-1.2656.0595-1.6448.072-4.8493.079-3.2045.007-3.5825-.006-4.848-.0608M16.953 5.5864A1.44 1.44 0 1 0 18.39 4.144a1.44 1.44 0 0 0-1.437 1.4424M5.8385 12.012c.0067 3.4032 2.7706 6.1557 6.173 6.1493 3.4026-.0065 6.157-2.7701 6.1506-6.1733-.0065-3.4032-2.771-6.1565-6.174-6.1498-3.403.0067-6.156 2.771-6.1496 6.1738M8 12.0077a4 4 0 1 1 4.008 3.9921A3.9996 3.9996 0 0 1 8 12.0077',
  social_youtube: 'M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z',
  social_github: 'M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12',
  social_facebook: 'M9.101 23.691v-7.98H6.627v-3.667h2.474v-1.58c0-4.085 1.848-5.978 5.858-5.978.401 0 .955.042 1.468.103a8.68 8.68 0 0 1 1.141.195v3.325a8.623 8.623 0 0 0-.653-.036 26.805 26.805 0 0 0-.733-.009c-.707 0-1.259.096-1.675.309a1.686 1.686 0 0 0-.679.622c-.258.42-.374.995-.374 1.752v1.297h3.919l-.386 2.103-.287 1.564h-3.246v8.245C19.396 23.238 24 18.179 24 12.044c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.628 3.874 10.35 9.101 11.647Z',
  social_tiktok: 'M12.525.02c1.31-.02 2.61-.01 3.91-.02.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.57-.26-1.1-.59-1.62-.93-.01 2.92.01 5.84-.02 8.75-.08 1.4-.54 2.79-1.35 3.94-1.31 1.92-3.58 3.17-5.91 3.21-1.43.08-2.86-.31-4.08-1.03-2.02-1.19-3.44-3.37-3.65-5.71-.02-.5-.03-1-.01-1.49.18-1.9 1.12-3.72 2.58-4.96 1.66-1.44 3.98-2.13 6.15-1.72.02 1.48-.04 2.96-.04 4.44-.99-.32-2.15-.23-3.02.37-.63.41-1.11 1.04-1.36 1.75-.21.51-.15 1.07-.14 1.61.24 1.64 1.82 3.02 3.5 2.87 1.12-.01 2.19-.66 2.77-1.61.19-.33.4-.67.41-1.06.1-1.79.06-3.57.07-5.36.01-4.03-.01-8.05.02-12.07z'
};
const NOSTR_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 18V10a5 5 0 0 1 10 0v8"/><circle cx="12" cy="12" r="10.5" stroke-width="1.5"/></svg>';

export type RenderCtx = {
  theme: Theme;
  settings: Settings;
  customer: Customer | null;
  active?: 'home' | 'shop' | 'account' | 'cart' | 'search';
  editor?: boolean;
  /** For featured products and collection lists. */
  products?: Product[];
  collections?: Collection[];
  stock?: Record<string, number | null>;
  /** Ship dates of the keys (and product slugs) on backorder (core/stock.ts readShopStock). */
  backorder?: Record<string, string>;
  rate?: BtcRate | null;
  /** Blogs and their live posts, newest first, for the blog posts section. */
  blogs?: Blog[];
  articles?: Article[];
  /** Policies with text, linked from the footer. */
  policies?: { path: string; title: string }[];
  /** Related products of the product being shown, for the product recommendations section. */
  related?: Product[];
  /** The product's reviews, while Settings → Product reviews is on (views/reviews.tsx). */
  reviews?: ReviewsCtx | null;
  /** The custom fields of the product or collection being shown, for the custom field section. */
  fields?: { resource: FieldResource; values: FieldValue[] };
  /** Published entries of the content types the Content sections show. */
  entries?: ShownEntry[];
  /** The page itself (product, product grid or page text), drawn by a template's main section. */
  main?: Child;
  /** The Turnstile site key for the contact form; empty in local development. */
  turnstileKey: string;
  /** The password page: where to go after the password, and a wrong-password message. */
  password?: { next: string; error?: string };
};

const paragraphs = (text: string) => String(text ?? '').split(/\n{2,}/).map((t) => t.trim()).filter(Boolean);
const imgUrl = (ref: string) => productImageUrl(ref);

/** Every theme image: a resized srcset when the file is an upload, lazy unless it is the first thing on the page. */
const Img: FC<{ src: string; alt: string; sizes: string; first?: boolean; class?: string }> = ({ src, alt, sizes, first, class: cls }) => {
  const set = imageSrcSet(src);
  return <img src={src} srcset={set || undefined} sizes={set ? sizes : undefined} alt={alt} class={cls}
    loading={first ? 'eager' : 'lazy'} fetchpriority={first ? 'high' : undefined} decoding={first ? undefined : 'async'} />;
};
const ed = (ctx: RenderCtx, attr: 'section' | 'block', n: Node) => (ctx.editor ? { [`data-t-${attr}`]: n.id } : {});
const visible = (nodes: Node[] | undefined, ctx: RenderCtx) => (nodes ?? []).filter((n) => !n.hidden || ctx.editor);
const hiddenStyle = (n: Node) => (n.hidden ? 'display:none' : undefined);

// ── Head ────────────────────────────────────────────────────────────────
export const logoUrl = (t: Theme) => (t.settings.logo ? imgUrl(t.settings.logo) : LOGO_URL);
export const faviconUrl = (t: Theme) => (t.settings.favicon ? imgUrl(t.settings.favicon) : FAVICON_URL || BITPIFY_FAVICON);

export const ThemeStyle: FC<{ theme: Theme }> = ({ theme }) => (
  <>
    <style>{raw(THEME_CSS)}</style>
    <style id="theme-css">{raw(themeCss(theme))}</style>
  </>
);

export const Social: FC<{ theme: Theme }> = ({ theme }) => {
  const links = SOCIAL.filter(([id]) => theme.settings[id]);
  if (!links.length) return null;
  return (
    <div class="t-social">
      {links.map(([id, label]) => (
        <a href={theme.settings[id]} rel="noopener me" target="_blank" aria-label={`${label} (opens in a new tab)`}>
          {id === 'social_nostr' ? raw(NOSTR_SVG) : raw(`<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="${SOCIAL_PATHS[id]}"/></svg>`)}
        </a>
      ))}
    </div>
  );
};

// ── Blocks shared by banner, rich text and image with text ──────────────
const TextBlocks: FC<{ n: Node; ctx: RenderCtx; first?: boolean }> = ({ n, ctx, first }) => {
  let headings = 0;
  return (
    <div class="t-text">
      {visible(n.blocks, ctx).map((b) => {
        const s = b.settings;
        const attrs = { ...ed(ctx, 'block', b), style: hiddenStyle(b) };
        if (b.type === 'caption') return <p class="t-caption" {...attrs}>{s.text}</p>;
        if (b.type === 'heading') {
          // The first heading of the first section is the page's h1.
          const Tag = first && headings++ === 0 ? 'h1' : 'h2';
          return <Tag class={`t-h sz-${s.size}`} {...attrs}>{s.text}</Tag>;
        }
        if (b.type === 'text') return <div {...attrs}>{paragraphs(s.text).map((p) => <p>{p}</p>)}</div>;
        if (b.type === 'buttons') {
          const btn = (i: 1 | 2) => s[`label_${i}`] && s[`link_${i}`]
            ? <a class={`btn ${s[`style_${i}`] === 'primary' ? 'btn-primary' : 'btn-outline'}`} href={s[`link_${i}`]}>{s[`label_${i}`]}</a>
            : null;
          return <div class="t-buttons" {...attrs}>{btn(1)}{btn(2)}</div>;
        }
        return null;
      })}
    </div>
  );
};

// ── Sections ────────────────────────────────────────────────────────────
type SectionFC = FC<{ n: Node; ctx: RenderCtx; index: number }>;
const wrap = (n: Node, ctx: RenderCtx, cls: string, children: Child, style?: string) => {
  const reveal = ctx.theme.settings.reveal_on_scroll && !ctx.editor ? ' t-reveal' : '';
  return (
    <section id={`s-${n.id}`} class={`t-section ${cls} scheme-${n.settings.color_scheme}${n.settings.panel ? ' has-box' : ''}${reveal}`} style={[hiddenStyle(n), style].filter(Boolean).join(';') || undefined} {...ed(ctx, 'section', n)}>
      {children}
    </section>
  );
};

const ImageBanner: SectionFC = ({ n, ctx, index }) => {
  const s = n.settings;
  const src = s.image ? imgUrl(s.image) : '';
  return wrap(n, ctx, `t-banner h-${s.height} pos-${s.position} al-${s.alignment}${src ? ' has-image' : ''}`, (
    <>
      {src ? <div class="t-banner-media"><Img src={src} alt={s.image_alt || ''} sizes={SIZES.hero} first={index === 0} /></div> : null}
      <div class="t-banner-content"><div class="t-wrap"><TextBlocks n={n} ctx={ctx} first={index === 0} /></div></div>
    </>
  ), src ? `--overlay:${s.overlay / 100}` : undefined);
};

const RichText: SectionFC = ({ n, ctx, index }) =>
  wrap(n, ctx, `t-rich al-${n.settings.alignment}`, <div class={`t-wrap${n.settings.full_width ? '' : ' narrow'}`}><TextBlocks n={n} ctx={ctx} first={index === 0} /></div>);

const Slideshow: SectionFC = ({ n, ctx, index }) => {
  const s = n.settings;
  const slides = visible(n.blocks, ctx);
  if (!slides.length) return ctx.editor ? wrap(n, ctx, 't-ss', <div class="t-wrap"><div class="card empty"><b>{t('No slides')}</b>{t('Add a slide in the editor.')}</div></div>) : null;
  const many = slides.length > 1;
  return wrap(n, ctx, `t-ss h-${s.height} pos-${s.position} al-${s.alignment}`, (
    <div class="t-ss-box" data-slideshow data-autoplay={s.autoplay && many ? String(s.interval) : undefined} role="region" aria-roledescription="carousel" aria-label={t('Slideshow')} style={`--overlay:${s.overlay / 100}`}>
      <div class="t-ss-track" data-ss-track tabindex={many ? 0 : undefined}>
        {slides.map((b, i) => {
          const o = b.settings;
          const src = o.image ? imgUrl(o.image) : '';
          const Tag = index === 0 && i === 0 ? 'h1' : 'h2';
          return (
            <div class={`t-ss-slide${src ? ' has-image' : ''}`} role="group" aria-roledescription="slide" aria-label={`${i + 1} of ${slides.length}`} data-ss-slide {...ed(ctx, 'block', b)} style={hiddenStyle(b)}>
              {src ? <div class="t-ss-media"><Img src={src} alt={o.alt} sizes={SIZES.hero} first={index === 0 && i === 0} /></div> : null}
              <div class="t-ss-content"><div class="t-wrap"><div class="t-text">
                {o.heading ? <Tag class="t-h sz-large">{o.heading}</Tag> : null}
                {o.text ? <div>{paragraphs(o.text).map((p) => <p>{p}</p>)}</div> : null}
                {o.button_label && o.button_link ? <div class="t-buttons"><a class="btn btn-primary" href={o.button_link}>{o.button_label}</a></div> : null}
              </div></div></div>
            </div>
          );
        })}
      </div>
      {many && s.show_arrows ? (
        <div class="t-ss-arrows">
          <button type="button" class="t-ss-btn" data-ss-prev aria-label={t('Previous slide')}><Icon name="back" /></button>
          <button type="button" class="t-ss-btn" data-ss-next aria-label={t('Next slide')}><Icon name="next" /></button>
        </div>
      ) : null}
      {many && s.autoplay ? <button type="button" class="t-ss-btn t-ss-pause" data-ss-pause aria-label={t('Pause slideshow')} aria-pressed="false"><span class="t-ss-bars" aria-hidden="true"></span></button> : null}
      {many && s.show_dots ? <div class="t-ss-dots" data-ss-dots>{slides.map((_, i) => <button type="button" class="t-ss-dot" data-ss-dot={String(i)} aria-label={t('Go to slide {n}', { n: i + 1 })}></button>)}</div> : null}
    </div>
  ));
};

const Video: SectionFC = ({ n, ctx }) => {
  const s = n.settings;
  const src = videoSource(s.url);
  const cover = s.cover ? imgUrl(s.cover) : '';
  const label = s.title || s.heading || 'Video';
  const link = typeof s.url === 'string' ? s.url : '';
  let body: Child;
  if (!src) {
    body = ctx.editor ? <div class="card empty"><b>{t('Add a video link')}</b>{t('Use a YouTube or Vimeo link, or an https link to an .mp4 or .webm file.')}</div> : null;
    if (!body) return null;
  } else if (src.kind === 'file') {
    body = <video class="t-video-file" controls playsinline preload="none" poster={cover || undefined} src={src.url} aria-label={label}></video>;
  } else {
    body = (
      <div class="t-video-embed" data-video={src.kind} data-video-id={src.id} data-video-title={label}>
        <button type="button" class="t-video-play" data-video-play aria-label={`Play video: ${label}`}>
          {cover ? <Img src={cover} alt="" sizes={SIZES.hero} /> : null}
          <span class="t-video-icon" aria-hidden="true"><Icon name="play" /></span>
        </button>
        <noscript><a class="btn btn-outline" href={link} rel="noopener noreferrer">Watch on {src.kind === 'youtube' ? 'YouTube' : 'Vimeo'}</a></noscript>
      </div>
    );
  }
  return wrap(n, ctx, 't-video', (
    <div class={`t-wrap${s.full_width ? '' : ' narrow'}`}>
      {s.heading ? <h2 class="t-heading">{s.heading}</h2> : null}
      <div class={`t-video-frame r-${s.ratio}`}>{body}</div>
    </div>
  ));
};

const FeaturedProducts: SectionFC = ({ n, ctx }) => {
  const s = n.settings;
  const all = ctx.products ?? [];
  const col = s.collection ? ctx.collections?.find((x) => x.handle === s.collection) : null;
  const chosen: Product[] = s.products.length
    ? s.products.map((slug: string) => all.find((p) => p.slug === slug)).filter(Boolean)
    : col ? collectionProducts(col, all, ctx.stock ?? {}) : all;
  const list = chosen.slice(0, s.count);
  const viewAll = col ? `/collections/${col.handle}` : '/shop';
  return wrap(n, ctx, 't-products', (
    <div class="t-wrap">
      {s.heading || s.view_all ? (
        <div class="t-head">{s.heading ? <h2 class="t-heading">{s.heading}</h2> : <span />}{s.view_all ? <a href={viewAll}>{col ? t('View all →') : t('All products →')}</a> : null}</div>
      ) : null}
      {list.length
        ? <div class="p-grid" style={`--cols:${s.columns};--cols-m:${s.columns_mobile}`}>{list.map((p) => <ProductCard p={p} stock={ctx.stock?.[p.slug] ?? null} backorder={!!ctx.backorder?.[p.slug]} rate={ctx.rate ?? null} />)}</div>
        : <div class="card empty"><b>{t('No products to show')}</b>{ctx.editor ? 'Publish products in Admin → Products.' : 'Check back soon.'}</div>}
    </div>
  ));
};

/** Product recommendations (Shopify's section of the same name): related products under the product. */
const ProductRecommendations: SectionFC = ({ n, ctx }) => {
  const s = n.settings;
  const list = (ctx.related ?? []).slice(0, s.count);
  if (!list.length) {
    // On the storefront an empty list draws nothing; the editor says why the section is blank.
    return ctx.editor ? wrap(n, ctx, 't-products related', <div class="t-wrap"><div class="card empty"><b>{t('No related products')}</b>{t('Related products appear once your catalog has similar items.')}</div></div>) : null;
  }
  return wrap(n, ctx, 't-products related', (
    <div class="t-wrap">
      {s.heading ? <div class="t-head"><h2 class="t-heading">{s.heading}</h2></div> : null}
      <div class="p-grid" style={`--cols:${s.columns};--cols-m:${s.columns_mobile}`}>{list.map((p) => <ProductCard p={p} stock={ctx.stock?.[p.slug] ?? null} backorder={!!ctx.backorder?.[p.slug]} rate={ctx.rate ?? null} />)}</div>
    </div>
  ));
};

const ProductReviews: SectionFC = ({ n, ctx }) => {
  const s = n.settings;
  const r = ctx.reviews;
  if (!r) {
    // Reviews off: nothing on the storefront; the editor says how to turn them on.
    return ctx.editor ? wrap(n, ctx, 't-reviews', <div class="t-wrap"><div class="card empty"><b>{t('Product reviews are off')}</b>{t('Turn them on in Admin → Settings → Product reviews. Until then this section shows nothing.')}</div></div>) : null;
  }
  const base = `/shop/${r.slug}`;
  return wrap(n, ctx, 't-reviews', (
    <div class="t-wrap reviews" id="reviews">
      <div class="t-head">
        {s.heading ? <h2 class="t-heading">{s.heading}</h2> : null}
        {r.rating ? <div class="reviews-sum"><span class="reviews-avg">{roundRating(r.rating.avg).toFixed(1)}</span><Stars r={r.rating} count={false} /><span class="muted">{r.rating.count === 1 ? t('1 review') : t('{n} reviews', { n: r.rating.count })}</span></div> : null}
      </div>
      {r.sent ? <p class="notice" role="status">{t('Thank you! Your review will appear once the shop has read it.')}</p> : null}
      {r.list.length ? (
        <div>{r.list.map((x) => <ReviewItem x={x} store={r.store} />)}</div>
      ) : (!r.rating && s.empty_text ? <p class="muted">{s.empty_text}</p> : null)}
      {r.page > 1 || r.more ? (
        <nav class="reviews-more" aria-label={t('More reviews')}>
          {r.page > 1 ? <a class="btn btn-soft" href={`${base}${r.page > 2 ? `?reviews=${r.page - 1}` : ''}#reviews`}>{t('Newer reviews')}</a> : null}
          {r.more ? <a class="btn btn-soft" href={`${base}?reviews=${r.page + 1}#reviews`} rel="nofollow">{t('Older reviews')}</a> : null}
        </nav>
      ) : null}
      {s.show_form && r.form && !r.sent ? (
        <details class="review-write" open={r.form.error ? true : undefined}>
          <summary class="btn">{t('Write a review')}</summary>
          <ReviewForm {...r.form} />
        </details>
      ) : null}
    </div>
  ));
};

const BlogPosts: SectionFC = ({ n, ctx }) => {
  const s = n.settings;
  const blog = (ctx.blogs ?? []).find((b) => b.handle === s.blog) ?? ctx.blogs?.[0];
  const posts = blog ? (ctx.articles ?? []).filter((a) => a.blog === blog.handle).slice(0, s.count) : [];
  const date = (ms: number | null) => (ms ? new Date(ms).toLocaleDateString(dateLocale(), { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '');
  const car = s.layout === 'carousel';
  return wrap(n, ctx, 't-products t-blog', (
    <div class="t-wrap">
      {s.heading || s.view_all ? <div class="t-head">{s.heading ? <h2 class="t-heading">{s.heading}</h2> : <span />}{s.view_all && blog ? <a href={`/blogs/${blog.handle}`}>{t('View all →')}</a> : null}</div> : null}
      {posts.length ? (
        <div class={car ? 'article-grid car' : 'article-grid'} style={car ? undefined : `grid-template-columns:repeat(${s.columns},minmax(0,1fr))`} tabindex={car ? 0 : undefined} role={car ? 'group' : undefined} aria-label={car ? s.heading || t('Blog posts') : undefined}>
          {posts.map((a) => (
            <a class="article-card" href={`/blogs/${a.blog}/${a.handle}`}>
              {s.show_image ? (a.image ? <Img src={imgUrl(a.image)} alt="" sizes={SIZES.column} /> : <span class="ph" aria-hidden="true" />) : null}
              {s.show_date || (s.show_author && a.author) ? <span class="date">{[s.show_date ? date(a.publishedAt) : '', s.show_author ? a.author : ''].filter(Boolean).join(' · ')}</span> : null}
              <h3>{a.title}</h3>
              <p>{a.excerpt.trim() || plainText(a.body, 140)}</p>
            </a>
          ))}
        </div>
      ) : <div class="card empty"><b>{t('No blog posts to show')}</b>{ctx.editor ? 'Write posts in Admin → Online store → Blog posts.' : ''}</div>}
    </div>
  ));
};

const CollectionList: SectionFC = ({ n, ctx }) => {
  const s = n.settings;
  const cols = ctx.collections ?? [];
  const chosen = s.collections.length ? s.collections.map((h: string) => cols.find((x) => x.handle === h)).filter((x: Collection | undefined): x is Collection => !!x) : cols;
  const items = chosen.map((col: Collection) => {
    const list = collectionProducts(col, ctx.products ?? [], ctx.stock ?? {});
    return { col, count: list.length, image: col.image ?? list[0]?.image ?? null };
  });
  return wrap(n, ctx, 't-products t-collections', (
    <div class="t-wrap">
      {s.heading || s.view_all ? <div class="t-head">{s.heading ? <h2 class="t-heading">{s.heading}</h2> : <span />}{s.view_all ? <a href="/collections">{t('View all →')}</a> : null}</div> : null}
      {items.length ? (
        <div class="p-grid" style={`--cols:${s.columns};--cols-m:2`}>
          {items.map(({ col, count, image }: { col: Collection; count: number; image: string | null }) => (
            <a class="p-card" href={`/collections/${col.handle}`}>
              <div class="p-img">{image ? <Img src={imgUrl(image)} alt="" sizes={SIZES.card} /> : <Icon name="image" />}</div>
              <div class="p-body"><h3>{col.title}</h3><span class="p-meta">{count} product{count === 1 ? '' : 's'}</span></div>
            </a>
          ))}
        </div>
      ) : <div class="card empty"><b>{t('No collections to show')}</b>{ctx.editor ? 'Create collections in Admin → Collections.' : ''}</div>}
    </div>
  ));
};

const ImageWithText: SectionFC = ({ n, ctx, index }) => {
  const s = n.settings;
  const cols = s.image_width === 'small' ? '1fr 1.6fr' : s.image_width === 'large' ? '1.6fr 1fr' : '1fr 1fr';
  const motion = s.motion !== 'none' && !ctx.editor ? s.motion : '';
  return wrap(n, ctx, `t-iwt img-${s.image_position} al-${s.alignment}${motion ? ` fx-${motion}` : ''}`, (
    <div class="t-wrap" style={`--iwt-cols:${s.image_position === 'right' ? cols.split(' ').reverse().join(' ') : cols}`}>
      <div class="t-iwt-media" data-scroll={motion && motion !== 'float' ? '' : undefined}>
        {s.image ? <Img src={imgUrl(s.image)} alt={s.image_alt || ''} sizes={SIZES.half} /> : <div style="display:grid;place-items:center;height:100%;min-height:240px;color:var(--text-3)"><Icon name="image" /></div>}
        {s.chip_label ? <Chip label={s.chip_label} note={s.chip_note} tone={s.chip_tone} cls="t-iwt-chip" /> : null}
      </div>
      <TextBlocks n={n} ctx={ctx} first={index === 0} />
    </div>
  ));
};

const Multicolumn: SectionFC = ({ n, ctx }) => {
  const s = n.settings;
  let i = 0;
  return wrap(n, ctx, `t-multi al-${s.alignment}${s.boxed ? ' boxed' : ''}`, (
    <div class="t-wrap">
      {s.heading ? <h2 class="t-heading">{s.heading}</h2> : null}
      <div class="t-cols t-grid" style={`--cols:${s.columns}`}>
        {visible(n.blocks, ctx).map((b) => {
          const c = b.settings;
          const num = b.hidden ? i : ++i;
          return (
            <div class="t-col" {...ed(ctx, 'block', b)} style={hiddenStyle(b)}>
              {s.marker === 'number' ? <span class="t-num">{num}</span> : null}
              {s.marker === 'image' && c.image ? <div class="t-col-img"><Img src={imgUrl(c.image)} alt="" sizes={SIZES.column} /></div> : null}
              {c.title ? <h3>{c.title}</h3> : null}
              {paragraphs(c.text).map((p) => <p>{p}</p>)}
              {c.link_label && c.link ? <a href={c.link}>{c.link_label} →</a> : null}
            </div>
          );
        })}
      </div>
    </div>
  ));
};

const Collapsible: SectionFC = ({ n, ctx }) => (
  wrap(n, ctx, 't-faq', (
    <div class="t-wrap">
      {n.settings.heading ? <h2 class="t-heading">{n.settings.heading}</h2> : null}
      {visible(n.blocks, ctx).map((b, i) => (
        <details open={n.settings.open_first && i === 0} {...ed(ctx, 'block', b)} style={hiddenStyle(b)}>
          <summary>{b.settings.question}</summary>
          <div class="t-answer">{paragraphs(b.settings.answer).map((p) => <p>{p}</p>)}</div>
        </details>
      ))}
    </div>
  ))
);

const SignupForm: FC<{ tag?: string; button?: string }> = ({ tag, button }) => (
  <form class="t-signup" method="post" action="/api/cms/newsletter">
    {tag ? <input type="hidden" name="tag" value={tag} /> : null}
    <input type="email" name="email" required placeholder="you@example.com" aria-label={t('Email')} autocomplete="email" />
    <button class="btn btn-primary" type="submit">{button || t('Subscribe')}</button>
  </form>
);

const Newsletter: SectionFC = ({ n, ctx }) =>
  wrap(n, ctx, 't-news', (
    <div class="t-wrap">
      {n.settings.heading ? <h2 class="t-heading">{n.settings.heading}</h2> : null}
      {paragraphs(n.settings.text).map((p) => <p>{p}</p>)}
      <SignupForm tag={n.settings.tag} button={n.settings.button_label} />
    </div>
  ));

const Contact: SectionFC = ({ n, ctx }) =>
  wrap(n, ctx, 't-contact', (
    <div class="t-wrap">
      {n.settings.heading ? <h2 class="t-heading">{n.settings.heading}</h2> : null}
      {paragraphs(n.settings.text).map((p) => <p>{p}</p>)}
      <ContactForm siteKey={ctx.editor ? '' : ctx.turnstileKey} button={n.settings.button_label} />
    </div>
  ));

// ── Site sections: hero, logo list, stats, pricing, comparison, code ────
/** The heading with the merchant's highlighted words in the accent color (text only, never markup). */
const Highlighted: FC<{ text: string; mark: string }> = ({ text, mark }) => {
  const at = mark ? text.indexOf(mark) : -1;
  if (at < 0) return <>{text}</>;
  return <>{text.slice(0, at)}<span class="t-accent">{mark}</span>{text.slice(at + mark.length)}</>;
};

const Hero: SectionFC = ({ n, ctx, index }) => {
  const s = n.settings;
  const src = s.image ? imgUrl(s.image) : '';
  const Tag = index === 0 ? 'h1' : 'h2';
  const cover = s.layout === 'cover';
  const phrases = lines(s.rotating).slice(0, 6);
  const clip = cover ? videoSource(s.video) : null;
  const media = src && !cover ? (
    <div class={`t-hero-media${s.frame ? ' framed' : ''}`}>
      {s.frame ? <div class="t-hero-chrome" aria-hidden="true"><i></i><i></i><i></i></div> : null}
      <Img src={src} alt={s.image_alt || ''} sizes={s.layout === 'split' ? SIZES.half : SIZES.hero} first={index === 0} />
    </div>
  ) : null;
  // The picture is the poster; the video is attached by shop.js only for visitors who can use it.
  const bg = cover && (src || clip?.kind === 'file') ? (
    <div class="t-hero-bg" aria-hidden={s.image_alt ? undefined : 'true'}>
      {src ? <Img src={src} alt={s.image_alt || ''} sizes={SIZES.hero} first={index === 0} /> : null}
      {clip?.kind === 'file' ? <video class="t-hero-video" data-hero-video={clip.url} muted loop playsinline preload="none" aria-hidden="true" tabindex={-1}></video> : null}
    </div>
  ) : null;
  return wrap(n, ctx, `t-hero l-${s.layout}${s.glow ? ' glow' : ''}`, (
    <>
      {bg}
      <div class="t-wrap">
        <div class="t-hero-text">
          {s.eyebrow ? <p class="t-eyebrow">{s.eyebrow}</p> : null}
          <Tag class="t-hero-h">
            <Highlighted text={s.heading} mark={s.highlight} />
            {phrases.length ? (
              <>
                {' '}
                <span class="sr-only">{phrases[0]}</span>
                <span class="t-rot t-accent" data-rot aria-hidden="true">{phrases.map((p) => <span class="t-rot-i">{p}</span>)}</span>
              </>
            ) : null}
          </Tag>
          {paragraphs(s.text).map((p) => <p class="t-hero-p">{p}</p>)}
          {s.label_1 || s.label_2 ? (
            <div class="t-btns">
              {s.label_1 ? <a class="btn btn-primary btn-lg" href={s.link_1 || '/'}>{s.label_1}</a> : null}
              {s.label_2 ? <a class="btn btn-outline btn-lg" href={s.link_2 || '/'}>{s.label_2}</a> : null}
            </div>
          ) : null}
          {s.command ? <div class="t-hero-cmd"><code>{s.command}</code><button type="button" class="t-copy" data-copy-code>{t('Copy')}</button></div> : null}
          {s.note ? <p class="t-hero-note">{s.note}</p> : null}
        </div>
        {media}
      </div>
    </>
  ));
};

const Gallery: SectionFC = ({ n, ctx }) => {
  const s = n.settings;
  const tiles = visible(n.blocks, ctx);
  if (!tiles.length) return ctx.editor ? wrap(n, ctx, 't-gallery', <div class="t-wrap"><div class="card empty"><b>{t('No pictures')}</b>{t('Add a picture in the editor.')}</div></div>) : null;
  return wrap(n, ctx, 't-gallery', (
    <>
      {s.heading || s.text ? (
        <div class="t-wrap t-gallery-head">
          {s.heading ? <h2 class="t-heading">{s.heading}</h2> : null}
          {s.text ? <p class="t-gallery-text">{s.text}</p> : null}
        </div>
      ) : null}
      <ul class="t-strip" tabindex={0} role="group" aria-label={s.heading || 'Pictures'}>
        {tiles.map((b) => {
          const o = b.settings;
          const src = o.image ? imgUrl(o.image) : '';
          return (
            <li class={`t-tile sh-${o.shape}`} {...ed(ctx, 'block', b)} style={hiddenStyle(b)}>
              {src ? <Img src={src} alt={o.alt} sizes={SIZES.gallery} /> : <span class="t-tile-ph" aria-hidden="true"></span>}
              {o.caption ? <span class="t-tile-cap">{o.caption}</span> : null}
            </li>
          );
        })}
      </ul>
    </>
  ));
};

const Panels: SectionFC = ({ n, ctx }) => {
  const s = n.settings;
  const panels = visible(n.blocks, ctx);
  if (!panels.length) return ctx.editor ? wrap(n, ctx, 't-panels-sec', <div class="t-wrap"><div class="card empty"><b>{t('No panels')}</b>{t('Add a panel in the editor.')}</div></div>) : null;
  return wrap(n, ctx, 't-panels-sec', (
    <div class="t-wrap">
      {s.heading ? <h2 class="t-heading">{s.heading}</h2> : null}
      {s.text ? <p class="t-panels-text">{s.text}</p> : null}
      <div class="t-panels" data-panels>
        {panels.map((b, i) => {
          const o = b.settings;
          const src = o.image ? imgUrl(o.image) : '';
          const id = `pn-${b.id}`;
          const feats = lines(o.features);
          return (
            <article class={`t-panel${i === 0 ? ' open' : ''}`} data-panel {...ed(ctx, 'block', b)} style={hiddenStyle(b)}>
              {src ? <div class="t-panel-media"><Img src={src} alt={o.alt} sizes={SIZES.gallery} /></div> : null}
              <div class="t-panel-body">
                <h3 class="t-panel-title"><button type="button" class="t-panel-btn" aria-expanded={i === 0 ? 'true' : 'false'} aria-controls={id}>{o.title}</button></h3>
                {o.text ? <p class="t-panel-short">{o.text}</p> : null}
                <div class="t-panel-more" id={id}>
                  {o.detail ? <p>{o.detail}</p> : null}
                  {feats.length ? <ul class="t-panel-list">{feats.map((f) => <li>{f}</li>)}</ul> : null}
                  {o.link_label && o.link ? <a class="t-panel-link" href={o.link}>{o.link_label}</a> : null}
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </div>
  ));
};

/** Slogan tabs: the phrases read as one sentence; choosing one slides in its row of pictures. */
const Slogans: SectionFC = ({ n, ctx }) => {
  const s = n.settings;
  const phrases = visible(n.blocks, ctx).filter((b) => b.settings.text);
  if (!phrases.length) return ctx.editor ? wrap(n, ctx, 't-slogans', <div class="t-wrap"><div class="card empty"><b>{t('No phrases')}</b>{t('Add a phrase in the editor.')}</div></div>) : null;
  return wrap(n, ctx, 't-slogans', (
    <div data-slogans data-autoplay={s.autoplay ? String(s.interval) : undefined}>
      <div class="t-wrap">
        <div class="t-slogan-tabs" role="tablist">
          {phrases.map((b, i) => (
            <>
              {i ? ' ' : null}
              <button type="button" role="tab" class={`t-slogan-tab${i === 0 ? ' on' : ''}`} id={`sl-t-${b.id}`} aria-controls={`sl-p-${b.id}`}
                aria-selected={i === 0 ? 'true' : 'false'} tabindex={i === 0 ? 0 : -1} {...ed(ctx, 'block', b)}>{b.settings.text}</button>
            </>
          ))}
        </div>
      </div>
      <div class="t-wrap">
        <div class="t-slogan-view"><div class="t-slogan-track">
          {phrases.map((b, i) => {
            const o = b.settings;
            const pics = [1, 2, 3].filter((k) => o[`image_${k}`]);
            return (
              <div role="tabpanel" class={`t-slogan-row${i === 0 ? ' on' : ''}`} id={`sl-p-${b.id}`} aria-labelledby={`sl-t-${b.id}`}>
                {pics.map((k, j) => (
                  <figure class={`t-slogan-pic sh-${o[`shape_${k}`]}`} style={`--i:${j}`} tabindex={o[`caption_${k}`] ? 0 : undefined}>
                    <Img src={imgUrl(o[`image_${k}`])} alt={o[`alt_${k}`] || ''} sizes={SIZES.gallery} />
                    {o[`caption_${k}`] ? <figcaption>{o[`caption_${k}`]}</figcaption> : null}
                  </figure>
                ))}
              </div>
            );
          })}
        </div></div>
      </div>
    </div>
  ));
};

/** The globe: a drawn sphere, a route store → payment server → wallet, and the payment server kept visibly apart. */
const GlobeArt: FC<{ store: string; server: string; wallet: string }> = ({ store, server, wallet }) => {
  const route = 'M96 330 C140 250 190 215 250 228 C320 243 330 330 392 352 C440 369 470 322 482 268';
  const meridians = [250, 205, 140, 70, 0];
  const parallels = [-170, -100, -30, 40, 110, 180];
  return (
    <svg class="t-globe-svg" viewBox="0 0 600 600" aria-hidden="true" focusable="false">
      <defs>
        <radialGradient id="tg-fill" cx="38%" cy="32%" r="80%"><stop offset="0" style="stop-color:var(--surface-3)" /><stop offset="1" style="stop-color:var(--bg)" /></radialGradient>
        <clipPath id="tg-clip"><circle cx="300" cy="300" r="250" /></clipPath>
      </defs>
      <circle cx="300" cy="300" r="250" fill="url(#tg-fill)" />
      <g clip-path="url(#tg-clip)" fill="none" style="stroke:var(--border-2)" stroke-width="1">
        {meridians.map((rx) => <ellipse cx="300" cy="300" rx={rx} ry="250" />)}
        {parallels.map((dy) => {
          const half = Math.sqrt(Math.max(0, 250 * 250 - dy * dy));
          return <ellipse cx="300" cy={300 + dy} rx={half} ry={half * 0.16} />;
        })}
      </g>
      <circle cx="300" cy="300" r="250" fill="none" style="stroke:var(--border-2)" stroke-width="1.5" />
      <g style="fill:var(--text-3)">
        <circle cx="150" cy="190" r="3" /><circle cx="210" cy="420" r="3" /><circle cx="330" cy="150" r="3" /><circle cx="360" cy="470" r="3" /><circle cx="470" cy="400" r="3" /><circle cx="520" cy="230" r="3" />
      </g>
      <path d={route} fill="none" style="stroke:var(--accent)" stroke-width="2" stroke-linecap="round" class="t-globe-path" />
      <circle r="5" class="t-globe-pulse" style={`fill:var(--accent);offset-path:path('${route}')`} />
      <circle cx="96" cy="330" r="5" style="fill:var(--text-2)" />
      <circle cx="250" cy="228" r="9" style="fill:var(--bg);stroke:var(--accent)" stroke-width="3" />
      <rect x="383" y="343" width="18" height="18" rx="4" style="fill:var(--bg);stroke:var(--text)" stroke-width="2" />
      <rect x="340" y="318" width="104" height="66" rx="10" fill="none" style="stroke:var(--text-3)" stroke-width="1" stroke-dasharray="4 5" />
      <circle cx="482" cy="268" r="8" class="t-globe-done" style="fill:#35d49a" />
      <circle cx="482" cy="268" r="8" class="t-globe-ring" fill="none" style="stroke:#35d49a" stroke-width="2" />
      <g style="fill:var(--text)" font-size="15" font-weight="600">
        <text x="250" y="206" text-anchor="middle">{store}</text>
        <text x="392" y="404" text-anchor="middle">{server}</text>
        <text x="482" y="246" text-anchor="middle">{wallet}</text>
      </g>
    </svg>
  );
};

const Globe: SectionFC = ({ n, ctx, index }) => {
  const s = n.settings;
  const src = s.image ? imgUrl(s.image) : '';
  const pts = visible(n.blocks, ctx);
  const Tag = index === 0 ? 'h1' : 'h2';
  const desc = `Diagram: an order reaches ${s.label_store}, which asks ${s.label_server} for an invoice, and the payment settles to ${s.label_wallet}.`;
  return wrap(n, ctx, 't-globe', (
    <div class="t-wrap t-globe-grid">
      <div class="t-globe-copy">
        {s.eyebrow ? <p class="t-caption">{s.eyebrow}</p> : null}
        <Tag class="t-globe-h">{s.heading}</Tag>
        {paragraphs(s.text).map((p) => <p class="t-globe-p">{p}</p>)}
        {pts.length ? (
          <ol class="t-globe-points">
            {pts.map((b) => <li {...ed(ctx, 'block', b)} style={hiddenStyle(b)}><b>{b.settings.title}</b>{b.settings.text ? <span>{b.settings.text}</span> : null}</li>)}
          </ol>
        ) : null}
      </div>
      <figure class="t-globe-art" role="img" aria-label={src ? (s.image_alt || undefined) : desc}>
        {src ? <Img src={src} alt="" sizes={SIZES.half} /> : <GlobeArt store={s.label_store} server={s.label_server} wallet={s.label_wallet} />}
        {s.status_title ? (
          <div class="t-globe-card" aria-hidden="true">
            <i></i><span><b>{s.status_title}</b>{s.status_text ? <small>{s.status_text}</small> : null}</span>
          </div>
        ) : null}
      </figure>
    </div>
  ));
};

const LogoList: SectionFC = ({ n, ctx }) => {
  const logos = visible(n.blocks, ctx);
  const item = (b: Node, copy: boolean) => {
    const c = b.settings;
    const inner = c.image ? <img src={imgUrl(c.image)} alt={copy ? '' : c.name} loading="lazy" decoding="async" /> : <span>{c.name}</span>;
    // The repeated copy only fills the loop: hidden from screen readers and out of the tab order.
    const link = c.link ? <a href={c.link} rel="noopener" tabindex={copy ? -1 : undefined}>{inner}</a> : inner;
    return copy ? <li aria-hidden="true">{link}</li> : <li {...ed(ctx, 'block', b)} style={hiddenStyle(b)}>{link}</li>;
  };
  // Scrolling needs enough logos to fill a loop; the editor shows the plain row so blocks stay clickable.
  const scroll = n.settings.scroll && !ctx.editor && logos.filter((b) => !b.hidden).length > 1;
  return wrap(n, ctx, 't-logos', (
    <div class="t-wrap">
      {n.settings.heading ? <h2 class="t-logos-h">{n.settings.heading}</h2> : null}
      {scroll ? (
        <div class="t-marquee">
          <ul class="t-logos-row t-marquee-track">{logos.map((b) => item(b, false))}{logos.map((b) => item(b, true))}</ul>
        </div>
      ) : <ul class="t-logos-row">{logos.map((b) => item(b, false))}</ul>}
    </div>
  ));
};

const Stats: SectionFC = ({ n, ctx }) => (
  wrap(n, ctx, 't-stats', (
    <div class="t-wrap">
      {n.settings.heading ? <h2 class="t-heading">{n.settings.heading}</h2> : null}
      <dl class="t-stats-row">
        {visible(n.blocks, ctx).map((b) => {
          const v = b.settings.value;
          const parts = n.settings.count_up && !ctx.editor ? countParts(v) : null;
          // The full figure is always in the markup; the script only animates the number on screen.
          return <div {...ed(ctx, 'block', b)} style={hiddenStyle(b)}><dt>{b.settings.label}</dt><dd data-count={parts ? parts.num : undefined}>{v}</dd></div>;
        })}
      </dl>
    </div>
  ))
);

/** A floating status chip, styled like the admin's badges. */
const Chip: FC<{ label: string; note?: string; tone: string; cls?: string; style?: string; attrs?: Record<string, unknown> }> = ({ label, note, tone, cls, style, attrs }) => (
  <div class={`t-chip tone-${tone}${cls ? ` ${cls}` : ''}`} style={style} {...(attrs ?? {})}>
    <span class="t-chip-in"><i aria-hidden="true"></i><span><b>{label}</b>{note ? <small>{note}</small> : null}</span></span>
  </div>
);

/** Feature grid: cards with a picture panel, a title and a line of text; two large then three across, like a pricing page's "always included". */
const FeatureGrid: SectionFC = ({ n, ctx }) => {
  const s = n.settings;
  const cards = visible(n.blocks, ctx);
  if (!cards.length) return ctx.editor ? wrap(n, ctx, 't-fgrid', <div class="t-wrap"><div class="card empty"><b>{t('No features')}</b>{t('Add a feature in the editor.')}</div></div>) : null;
  const tags = s.filters ? [...new Set(cards.map((b) => b.settings.tag).filter(Boolean))] : [];
  const carousel = s.layout === 'carousel';
  return wrap(n, ctx, `t-fgrid lay-${s.layout} card-${s.card_style}`, (
    <div class="t-wrap" data-fgrid>
      {s.heading ? <h2 class="t-fgrid-h">{s.heading}</h2> : null}
      {s.text ? <p class="t-fgrid-text">{s.text}</p> : null}
      {tags.length ? (
        <div class="t-fgrid-chips" role="group" aria-label={t('Filter')}>
          <button type="button" class="t-fchip" aria-pressed="true" data-fgrid-tag="">{t('All')}</button>
          {tags.map((tag) => <button type="button" class="t-fchip" aria-pressed="false" data-fgrid-tag={tag}>{tag}</button>)}
        </div>
      ) : null}
      {carousel ? (
        <div class="t-fgrid-nav">
          <button type="button" class="t-fgrid-arrow" data-fgrid-prev aria-label={t('Previous')}>←</button>
          <button type="button" class="t-fgrid-arrow" data-fgrid-next aria-label={t('Next')}>→</button>
        </div>
      ) : null}
      <div class="t-fgrid-scroll" tabindex={carousel ? 0 : undefined} role={carousel ? 'group' : undefined} aria-label={carousel ? (s.heading || t('Features')) : undefined}>
      <ul class="t-fgrid-list" data-stagger={ctx.editor ? undefined : ''}>
        {cards.map((b, i) => {
          const o = b.settings;
          const src = o.image ? imgUrl(o.image) : '';
          return (
            <li class="t-fcard" data-tag={o.tag || undefined} style={[`--i:${i}`, hiddenStyle(b)].filter(Boolean).join(';')} {...ed(ctx, 'block', b)}>
              {src ? <div class="t-fcard-pic"><Img src={src} alt={o.alt || ''} sizes={i < 2 && s.layout === 'bento' ? SIZES.half : SIZES.column} /></div> : null}
              <h3 class="t-fcard-title">{o.title}</h3>
              {o.text ? <p class="t-fcard-text">{o.text}</p> : null}
              {o.link_label && o.link ? <a class="t-panel-link" href={o.link}>{o.link_label}</a> : null}
            </li>
          );
        })}
      </ul>
      </div>
    </div>
  ));
};

/** Timeline: numbered steps along a line that fills as visitors scroll; each step can carry text, code and a picture. */
const Timeline: SectionFC = ({ n, ctx, index }) => {
  const s = n.settings;
  const steps = visible(n.blocks, ctx);
  const Tag = index === 0 ? 'h1' : 'h2';
  return wrap(n, ctx, 't-tl', (
    <div class="t-wrap">
      <div class="t-tl-head">
        {s.eyebrow ? <p class="t-caption">{s.eyebrow}</p> : null}
        {s.heading ? <Tag class="t-tl-h">{s.heading}</Tag> : null}
        {paragraphs(s.text).map((p) => <p class="t-tl-p">{p}</p>)}
      </div>
      {steps.length ? (
        <ol class="t-tl-list" data-timeline={ctx.editor ? undefined : ''}>
          <span class="t-tl-rail" aria-hidden="true"><span class="t-tl-fill"></span></span>
          {steps.map((b) => {
            const o = b.settings;
            const src = o.image ? imgUrl(o.image) : '';
            return (
              <li class={`t-tl-step${src ? ' has-pic' : ''}`} {...ed(ctx, 'block', b)} style={hiddenStyle(b)}>
                <span class="t-tl-dot" aria-hidden="true"></span>
                <div class="t-tl-body">
                  <h3 class="t-tl-title">{o.title}</h3>
                  {paragraphs(o.text).map((p) => <p>{p}</p>)}
                  {o.code ? <div class="t-code-box"><button type="button" class="t-copy" data-copy-code>{t('Copy')}</button><pre><code>{o.code}</code></pre></div> : null}
                  {o.link_label && o.link ? <a class="t-panel-link" href={o.link}>{o.link_label}</a> : null}
                </div>
                {src ? <figure class="t-tl-pic" data-scroll={ctx.editor ? undefined : ''}><Img src={src} alt={o.alt || ''} sizes={SIZES.half} /></figure> : null}
              </li>
            );
          })}
        </ol>
      ) : ctx.editor ? <div class="card empty"><b>{t('No steps')}</b>{t('Add a step in the editor.')}</div> : null}
    </div>
  ));
};

/** Layered showcase: copy beside a back picture, a front picture and status chips that move at different depths. */
const Showcase: SectionFC = ({ n, ctx, index }) => {
  const s = n.settings;
  const back = s.image ? imgUrl(s.image) : '';
  const front = s.image_front ? imgUrl(s.image_front) : '';
  const chips = visible(n.blocks, ctx).filter((b) => b.settings.label);
  const Tag = index === 0 ? 'h1' : 'h2';
  const motion = s.motion !== 'none' && !ctx.editor ? s.motion : '';
  return wrap(n, ctx, `t-show lay-${s.layout} depth-${s.depth}${motion ? ` fx-${motion}` : ''}`, (
    <div class="t-wrap t-show-grid">
      <div class="t-show-copy">
        {s.eyebrow ? <p class="t-caption">{s.eyebrow}</p> : null}
        <Tag class="t-show-h">{s.heading}</Tag>
        {paragraphs(s.text).map((p) => <p class="t-show-p">{p}</p>)}
        {s.label && s.link ? <div class="t-buttons"><a class="btn btn-primary" href={s.link}>{s.label}</a></div> : null}
      </div>
      <div class="t-show-art" data-parallax={s.depth !== 'none' && !ctx.editor ? s.depth : undefined} data-scroll={motion && motion !== 'float' && s.depth === 'none' ? '' : undefined}>
        {back ? <figure class="t-show-back"><Img src={back} alt={s.image_alt || ''} sizes={SIZES.half} /></figure> : <div class="t-show-back t-show-ph" aria-hidden="true"></div>}
        {front ? <figure class="t-show-front"><Img src={front} alt={s.image_front_alt || ''} sizes={SIZES.gallery} /></figure> : null}
        {chips.length ? (
          <ul class="t-show-chips">
            {chips.map((b, i) => (
              <li class={`t-chip tone-${b.settings.tone}`} style={[`--i:${i}`, hiddenStyle(b)].filter(Boolean).join(';')} {...ed(ctx, 'block', b)}>
                <span class="t-chip-in"><i aria-hidden="true"></i><span><b>{b.settings.label}</b>{b.settings.note ? <small>{b.settings.note}</small> : null}</span></span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  ));
};

const lines = (t: string) => String(t ?? '').split('\n').map((x) => x.trim()).filter(Boolean);

const Pricing: SectionFC = ({ n, ctx }) => {
  const plans = visible(n.blocks, ctx);
  return wrap(n, ctx, 't-pricing', (
    <div class="t-wrap">
      {n.settings.heading ? <h2 class="t-heading">{n.settings.heading}</h2> : null}
      {paragraphs(n.settings.text).map((p) => <p class="t-sub">{p}</p>)}
      <div class="t-plans" style={`--cols:${Math.max(1, Math.min(4, plans.filter((b) => !b.hidden).length))}`}>
        {plans.map((b) => {
          const c = b.settings;
          return (
            <div class={`t-plan${c.highlight ? ' hi' : ''}`} {...ed(ctx, 'block', b)} style={hiddenStyle(b)}>
              <div class="t-plan-top"><h3>{c.name}</h3>{c.badge ? <span class="t-badge">{c.badge}</span> : null}</div>
              <p class="t-price"><b>{c.price}</b>{c.period ? <span>{c.period}</span> : null}</p>
              {paragraphs(c.text).map((p) => <p class="t-plan-text">{p}</p>)}
              <ul class="t-ticks">{lines(c.features).map((f) => <li>{f}</li>)}</ul>
              {c.button_label && c.button_link ? <a class={`btn btn-lg ${c.highlight ? 'btn-primary' : 'btn-outline'}`} href={c.button_link}>{c.button_label}</a> : null}
            </div>
          );
        })}
      </div>
    </div>
  ));
};

const Cell: FC<{ v: string }> = ({ v }) => {
  const x = String(v ?? '').trim();
  if (/^yes$/i.test(x)) return <td class="yes"><span aria-hidden="true">✓</span><span class="sr-only">{t('Yes')}</span></td>;
  if (/^no$/i.test(x)) return <td class="no"><span aria-hidden="true">✗</span><span class="sr-only">{t('No')}</span></td>;
  return <td>{x || '—'}</td>;
};

const Comparison: SectionFC = ({ n, ctx }) => {
  const s = n.settings;
  const cols = [s.column_1, s.column_2, s.column_3].map((x: string) => (x ?? '').trim());
  const n3 = cols[2] ? 3 : 2;
  return wrap(n, ctx, 't-compare', (
    <div class="t-wrap">
      {s.heading ? <h2 class="t-heading">{s.heading}</h2> : null}
      {paragraphs(s.text).map((p) => <p class="t-sub">{p}</p>)}
      <div class="t-compare-scroll">
        <table>
          <thead><tr><td></td>{cols.slice(0, n3).map((c, i) => <th scope="col" class={i === 0 ? 'mine' : ''}>{c}</th>)}</tr></thead>
          <tbody>
            {visible(n.blocks, ctx).map((b) => (
              <tr {...ed(ctx, 'block', b)} style={hiddenStyle(b)}>
                <th scope="row">{b.settings.feature}</th>
                {[b.settings.value_1, b.settings.value_2, b.settings.value_3].slice(0, n3).map((v) => <Cell v={v} />)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  ));
};

const HtmlSection: SectionFC = ({ n, ctx }) => {
  const html = sanitizeHtml(n.settings.code);
  if (!html) return ctx.editor ? wrap(n, ctx, 't-html', <div class="t-wrap"><div class="card empty"><b>{t('No HTML')}</b>{t('Add the markup in the editor.')}</div></div>) : null;
  return wrap(n, ctx, 't-html', <div class="t-html-body">{raw(html)}</div>);
};

const Code: SectionFC = ({ n, ctx }) => {
  const s = n.settings;
  // Tabs are optional. A tab needs a name and code to show on the shop; the editor also shows one with only a name, so it can be clicked.
  const tabs = visible(n.blocks, ctx).filter((b) => b.settings.label && (b.settings.code || ctx.editor));
  return wrap(n, ctx, 't-code', (
    <div class="t-wrap">
      {s.heading ? <h2 class="t-heading">{s.heading}</h2> : null}
      {paragraphs(s.text).map((p) => <p class="t-sub">{p}</p>)}
      {tabs.length ? (
        <div class="t-code-tabs" data-code-tabs>
          <div class="t-code-tablist" role="tablist">
            {tabs.map((b, i) => (
              <button type="button" role="tab" class="t-code-tab" id={`ct-t-${b.id}`} aria-controls={`ct-p-${b.id}`} aria-selected={i === 0 ? 'true' : 'false'} tabindex={i === 0 ? 0 : -1} data-code-tab={String(i)} {...ed(ctx, 'block', b)} style={hiddenStyle(b)}>{b.settings.label}</button>
            ))}
          </div>
          {tabs.map((b, i) => (
            <div class="t-code-box" role="tabpanel" id={`ct-p-${b.id}`} aria-labelledby={`ct-t-${b.id}`} data-code-panel={String(i)} style={hiddenStyle(b)}>
              <button type="button" class="t-copy" data-copy-code>{t('Copy')}</button>
              <pre><code>{b.settings.code}</code></pre>
            </div>
          ))}
        </div>
      ) : (
        <div class="t-code-box">
          <button type="button" class="t-copy" data-copy-code>{t('Copy')}</button>
          <pre><code>{s.code}</code></pre>
        </div>
      )}
      {s.caption ? <p class="t-code-cap">{s.caption}</p> : null}
    </div>
  ));
};

const AnnouncementBar: SectionFC = ({ n, ctx }) => {
  const items = visible(n.blocks, ctx);
  if (!items.length && !ctx.editor) return null;
  return (
    <div id={`s-${n.id}`} class={`t-announce scheme-${n.settings.color_scheme}`} style={hiddenStyle(n)} {...ed(ctx, 'section', n)}>
      <div class="t-wrap">
        <div class="t-announce-items" data-rotate={items.length > 1 ? '' : undefined} aria-live="polite">
          {items.map((b) => b.settings.link
            ? <a href={b.settings.link} style={hiddenStyle(b)} {...ed(ctx, 'block', b)}>{b.settings.text}</a>
            : <span style={hiddenStyle(b)} {...ed(ctx, 'block', b)}>{b.settings.text}</span>)}
        </div>
        {n.settings.show_social ? <Social theme={ctx.theme} /> : null}
      </div>
    </div>
  );
};

const Header: SectionFC = ({ n, ctx }) => {
  const s = n.settings;
  const logo = logoUrl(ctx.theme);
  const links = s.menu as Link[];
  const isOn = (url: string) => (ctx.active === 'shop' && url === '/shop' ? 'on' : '');
  return (
    <header id={`s-${n.id}`} class={`t-header scheme-${s.color_scheme}${s.sticky ? ' sticky' : ''}${s.show_line ? ' line' : ''}${s.logo_position === 'center' ? ' center' : ''}`} {...ed(ctx, 'section', n)}>
      <div class="t-wrap">
        <details class="t-menu">
          <summary aria-label={t('Menu')}><Icon name="menu" /></summary>
          <nav class="t-menu-panel" aria-label={t('Menu')}>{links.map((l) => (<>
            <a href={l.url} aria-current={isOn(l.url) ? 'true' : undefined}>{l.label}</a>
            {l.links?.map((k) => <a class="sub" href={k.url} aria-current={isOn(k.url) ? 'true' : undefined}>{k.label}</a>)}
          </>))}</nav>
        </details>
        <a href="/" class="t-logo">{logo ? <img src={logo} srcset={imageSrcSet(logo) || undefined} sizes={imageSrcSet(logo) ? SIZES.logo : undefined} alt={ctx.settings.store_name} /> : ctx.settings.store_name}</a>
        <nav class="t-nav" aria-label={t('Main')}>{links.map((l) => {
          const a = <a href={l.url} class={isOn(l.url)} aria-current={isOn(l.url) ? 'true' : undefined}>{l.label}</a>;
          // The link stays a link; the arrow next to it opens the sub-links (no script needed; one open at a time).
          return l.links?.length ? (
            <span class="t-nav-item">
              {a}
              <details class="t-drop" name="t-drop">
                <summary aria-label={t('Show the {name} menu', { name: l.label })}></summary>
                <ul>{l.links.map((k) => <li><a href={k.url} class={isOn(k.url)} aria-current={isOn(k.url) ? 'true' : undefined}>{k.label}</a></li>)}</ul>
              </details>
            </span>
          ) : a;
        })}</nav>
        <div class="s-icons">
          {s.show_search !== false ? <a class={`s-icon${ctx.active === 'search' ? ' on' : ''}`} href="/search" aria-label={t('Search')}><Icon name="search" /></a> : null}
          {s.show_account !== false ? <a class={`s-icon${ctx.active === 'account' ? ' on' : ''}`} href={ctx.customer ? '/account' : '/account/login'} aria-label={ctx.customer ? t('Your account') : t('Sign in')}><Icon name="user" /></a> : null}
          {s.show_cart !== false ? <a class={`s-icon${ctx.active === 'cart' ? ' on' : ''}`} href="/shop/cart" aria-label={t('Cart')} data-cart-link><Icon name="bag" /><span class="dot" data-cart-count hidden></span></a> : null}
          {s.cta_label && s.cta_link ? <a class="btn btn-primary t-header-cta" href={s.cta_link}>{s.cta_label}</a> : null}
        </div>
      </div>
    </header>
  );
};

const Footer: SectionFC = ({ n, ctx }) => {
  const s = n.settings;
  return (
    <footer id={`s-${n.id}`} class={`t-footer scheme-${s.color_scheme}`} {...ed(ctx, 'section', n)}>
      <div class="t-wrap">
        <div class="t-footer-grid">
          {s.newsletter ? (
            <div>
              {s.newsletter_heading ? <h3>{s.newsletter_heading}</h3> : null}
              {s.newsletter_text ? <p>{s.newsletter_text}</p> : null}
              <SignupForm />
            </div>
          ) : null}
          {visible(n.blocks, ctx).map((b) => (
            <div {...ed(ctx, 'block', b)} style={hiddenStyle(b)}>
              {b.settings.heading ? <h3>{b.settings.heading}</h3> : null}
              {b.type === 'links'
                ? <ul>{(b.settings.links as { label: string; url: string }[]).map((l) => <li><a href={l.url}>{l.label}</a></li>)}</ul>
                : paragraphs(b.settings.text).map((p) => <p>{p}</p>)}
            </div>
          ))}
        </div>
        <div class="t-footer-bottom">
          <span>{s.copyright || `© ${new Date().getFullYear()} ${ctx.settings.store_name}`}</span>
          {s.show_policies !== false && ctx.policies?.length ? <nav class="t-policies" aria-label={t('Policies')}>{ctx.policies.map((p) => <a href={p.path}>{p.title}</a>)}</nav> : null}
          {s.show_social ? <Social theme={ctx.theme} /> : null}
          <a class="powered-by" href={SOURCE_URL} rel="noopener"><span class="powered-mark" aria-hidden="true">{raw(BITPIFY_MARK_SVG)}</span>{t('Powered by')} <strong>Bitpify</strong></a>
        </div>
      </div>
    </footer>
  );
};

/** The published entries of one content type: cards that lead to their pages, or rows that open. */
const ContentList: SectionFC = ({ n, ctx }) => {
  const s = n.settings, all = (ctx.entries ?? []).filter((e) => e.type === s.content), list = all.slice(0, Number(s.limit) || 12), type = list[0]?.of;
  if (!type) return ctx.editor ? wrap(n, ctx, 't-content', <div class="t-wrap"><div class="card empty"><b>Content</b>Pick a content type that has published entries.</div></div>) : null;
  const heading = s.heading || type.name;
  if (!type.pages || s.layout === 'rows') return wrap(n, ctx, 't-content', <div class="t-wrap narrow"><h2 class="t-heading">{heading}</h2><EntryRows entries={list} openFirst={!!s.open_first} />{type.pages && all.length > list.length ? <p><a href={typePath(type.handle)}>{t('View all →')}</a></p> : null}</div>);
  return wrap(n, ctx, 't-products t-content', (
    <div class="t-wrap">
      <div class="t-head"><h2 class="t-heading">{heading}</h2><a href={typePath(type.handle)}>{t('View all →')}</a></div>
      <div class="p-grid" style={`--cols:${s.columns};--cols-m:2`}>
        {list.map((e) => <a class="p-card" href={entryPath(e.type, e.handle)}><div class="p-img">{e.image ? <Img src={imgUrl(e.image)} alt="" sizes={SIZES.card} /> : <Icon name="image" />}</div><div class="p-body"><h3>{e.title}</h3></div></a>)}
      </div>
    </div>
  ));
};

/** One custom field of the product or collection being viewed; nothing when it is empty or the page is something else. */
const CustomField: SectionFC = ({ n, ctx }) => {
  const s = n.settings;
  const [resource, key] = String(s.field).split(':');
  const f = ctx.fields && ctx.fields.resource === resource ? ctx.fields.values.find((x) => x.key === key) : undefined;
  if (!f) return ctx.editor ? wrap(n, ctx, 't-field', <div class="t-wrap"><div class="card empty"><b>{t('Custom field')}</b>{t('Pick a field that this product or collection has filled in.')}</div></div>) : null;
  return wrap(n, ctx, `t-field al-${s.alignment}`, (
    <div class="t-wrap narrow" data-field={f.key}>
      <h2 class="t-heading">{s.heading || f.label}</h2>
      <div class="custom-long"><FieldText field={f} /></div>
    </div>
  ));
};

/** A template's main section: the product, the product grid or the page text, drawn by the route. */
const MainSection: SectionFC = ({ n, ctx }) => (
  <div id={`s-${n.id}`} class="t-mainsec" {...ed(ctx, 'section', n)}>
    <div class="t-mainsec-in">{ctx.main}</div>
  </div>
);

/** Online store → Preferences → Password protection. The message comes from Preferences; the layout from the theme. */
const DEFAULT_PASSWORD_MESSAGE = 'We’re getting ready. Sign up to hear when we open.';
const PasswordMain: SectionFC = ({ n, ctx }) => {
  const s = n.settings;
  const logo = s.show_logo ? logoUrl(ctx.theme) : null;
  const name = s.heading || ctx.settings.store_name;
  const message = (ctx.settings.storefront_message || t(DEFAULT_PASSWORD_MESSAGE)).slice(0, 500);
  const pw = ctx.password ?? { next: '/' };
  return wrap(n, ctx, 't-password', (
    <div class="t-wrap t-password-card">
      {logo ? <img class="t-password-logo" src={logo} alt={ctx.settings.store_name} /> : null}
      <h1 class={logo && !s.heading ? 'sr-only' : 't-heading'}>{name}</h1>
      {paragraphs(message).map((p) => <p>{p}</p>)}
      {s.show_signup ? <SignupForm tag="password-page" button={s.signup_button || t('Notify me')} /> : null}
      <details class="t-password-enter" open={!!pw.error}>
        <summary>{s.password_label || t('Enter using password')}</summary>
        <form method="post" action="/password" class="t-password-form">
          <input type="hidden" name="next" value={pw.next} />
          <label for="pw" class="lbl">{t('Password')}</label>
          <input id="pw" name="password" type="password" required maxlength={100} autocomplete="current-password" aria-invalid={pw.error ? 'true' : undefined} aria-describedby={pw.error ? 'pw-error' : undefined} />
          {pw.error ? <p id="pw-error" class="field-error" role="alert">{pw.error}</p> : null}
          <button class="btn" type="submit">{t('Enter')}</button>
        </form>
      </details>
      {s.show_owner_link ? <p class="t-password-owner">{t('Are you the store owner?')} <a href="/admin">{t('Log in here')}</a></p> : null}
    </div>
  ));
};

const RENDERERS: Record<string, SectionFC> = {
  'password-main': PasswordMain,
  'product-main': MainSection, 'collection-main': MainSection, 'page-content': MainSection,
  'custom-field': CustomField, 'content-list': ContentList,
  'product-recommendations': ProductRecommendations,
  'product-reviews': ProductReviews,
  'announcement-bar': AnnouncementBar, header: Header, footer: Footer,
  'image-banner': ImageBanner, slideshow: Slideshow, video: Video, 'rich-text': RichText, 'featured-products': FeaturedProducts,
  'image-with-text': ImageWithText, 'collection-list': CollectionList, 'blog-posts': BlogPosts, multicolumn: Multicolumn, 'collapsible-content': Collapsible, newsletter: Newsletter, 'contact-form': Contact,
  hero: Hero, gallery: Gallery, panels: Panels, slogans: Slogans, globe: Globe, showcase: Showcase, 'feature-grid': FeatureGrid, timeline: Timeline, 'logo-list': LogoList, stats: Stats, pricing: Pricing, comparison: Comparison, code: Code, html: HtmlSection,
};

/** All sections of one group, in order. Hidden ones render only in the editor (as display:none). */
export const GroupSections: FC<{ group: Group; ctx: RenderCtx }> = ({ group, ctx }) => {
  const nodes = ctx.theme.groups[group].filter((n) => !n.hidden || ctx.editor);
  const out = nodes.map((n, index) => {
    const R = RENDERERS[n.type];
    // Only the home page's first section carries the page's h1; the other templates' h1 is their main section.
    return R ? <R n={n} ctx={ctx} index={group === 'home' || group === 'header' || group === 'footer' ? index : index + 1} /> : null;
  });
  return ctx.editor ? <div data-t-group={group} style="display:contents">{out}</div> : <>{out}</>;
};
