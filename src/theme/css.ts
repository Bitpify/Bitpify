// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Theme → CSS. The storefront stylesheet (views/css.ts) is written against
 * CSS variables; a theme sets those variables per colour scheme, adds its
 * fonts, and styles the theme sections (THEME_CSS).
 */
import { FALLBACKS, FONT_LIBRARY, SYSTEM_FONT, UNICODE_RANGES } from './fonts.ts';
import { sanitizeCss, type Scheme, type Theme } from './schema.ts';
import { mutedMix } from './contrast.ts';

/** Relative luminance of #rrggbb, 0 (black) to 1 (white). */
export function luminance(hex: string): number {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}

const mix = (a: string, pct: number, b: string) => `color-mix(in oklab,var(${a}) ${pct}%,var(${b}))`;
const alpha = (a: string, pct: number) => `color-mix(in srgb,var(${a}) ${pct}%,transparent)`;

function schemeCss(s: Scheme): string {
  const dark = luminance(s.background) < 0.35;
  // Muted text is mixed only as far as stays readable (WCAG AA) on this scheme's background and panels.
  const muted = mutedMix(s);
  return `.scheme-${s.id}{--bg:${s.background};--text:${s.text};--accent:${s.accent};--accent-ink:${s.accentText};`
    + `--bg-2:${mix('--bg', 97, '--text')};--surface:${mix('--bg', 95, '--text')};--surface-2:${mix('--bg', 92.5, '--text')};--surface-3:${mix('--bg', 89.5, '--text')};`
    + `--border:${mix('--bg', 88, '--text')};--border-2:${mix('--bg', 81, '--text')};`
    + `--text-2:${mix('--text', muted.text2, '--bg')};--text-3:${mix('--text', muted.text3, '--bg')};`
    + `--accent-2:${mix('--accent', 84, '--text')};--accent-soft:${alpha('--accent', 13)};--accent-line:${alpha('--accent', 36)};`
    + `color-scheme:${dark ? 'dark' : 'light'};background-color:var(--bg);color:var(--text)}`;
}

/** font-family value and @font-face rules for a font setting. */
function fontFor(id: string, theme: Theme): { stack: string; faces: string } {
  if (id === SYSTEM_FONT.id) return { stack: SYSTEM_FONT.stack, faces: '' };
  const custom = theme.fonts.find((f) => f.id === id);
  if (custom) {
    return {
      stack: `"${custom.id}",${FALLBACKS['sans-serif']}`,
      faces: `@font-face{font-family:"${custom.id}";src:url(/media/${custom.ref.slice(6)}) format("woff2");font-weight:100 900;font-display:swap}`,
    };
  }
  const f = FONT_LIBRARY.find((x) => x.id === id) ?? FONT_LIBRARY[0];
  return {
    stack: `"${f.name}",${FALLBACKS[f.category]}`,
    faces: f.subsets.map((sub) => `@font-face{font-family:"${f.name}";src:url(/fonts/${f.id}/${sub}.woff2) format("woff2");font-weight:${f.weights[0]} ${f.weights[1]};font-style:normal;font-display:swap;unicode-range:${UNICODE_RANGES[sub]}}`).join(''),
  };
}

const RATIO: Record<string, string> = { square: '1/1', portrait: '3/4', landscape: '4/3' };

const CO = '[data-page=checkout],[data-page=cart]';
const THUMB: Record<string, string> = { rounded: '10px', square: '0', circle: '50%' };

/** Light/dark switch (off by default): in the switched mode every other scheme takes the chosen scheme's colors.
 * True when the switch is on and there is another scheme to switch to (the button is shown only then). */
export const modeAvailable = (theme: Theme): boolean => !!theme.settings.mode_switch && theme.schemes.some((x) => x.id === theme.settings.alt_scheme) && theme.schemes.length > 1;

function modeCss(theme: Theme): string {
  if (!modeAvailable(theme)) return '';
  const s = theme.settings;
  const alt = theme.schemes.find((x) => x.id === s.alt_scheme)!;
  const others = theme.schemes.filter((x) => x.id !== alt.id).map((x) => `html[data-mode=alt] .scheme-${x.id}`);
  const body = schemeCss(alt).replace(`.scheme-${alt.id}{`, `${others.join(',')}{`);
  return `${body}\n.t-mode{position:fixed;right:20px;bottom:20px;z-index:40;display:grid;place-items:center;width:44px;height:44px;padding:0;border:1px solid var(--border-2);border-radius:50%;background:var(--surface-2);color:var(--text);box-shadow:0 6px 20px rgba(0,0,0,.18);cursor:pointer}\n.t-mode:hover{background:var(--surface-3)}\n.t-mode svg{width:20px;height:20px}\n.t-mode .t-mode-sun{display:none}\nhtml[data-mode=alt] .t-mode .t-mode-sun{display:block}\nhtml[data-mode=alt] .t-mode .t-mode-moon{display:none}`;
}

/** Cart and checkout styling (theme setting group "Checkout"): only when the merchant turns it on. */
function checkoutCss(theme: Theme): string {
  const s = theme.settings;
  if (!s.checkout_custom) return '';
  const scheme = theme.schemes.find((x) => x.id === s.checkout_scheme);
  const summary = s.checkout_summary === 'flat' ? 'background:none;border-color:transparent;box-shadow:none'
    : s.checkout_summary === 'tinted' ? 'background:var(--surface-2)' : '';
  return [
    scheme ? schemeCss(scheme).replace(`.scheme-${scheme.id}{`, `${CO}{`) : '',
    `${CO}{--container-radius:${s.checkout_radius}px;--btn-radius:${s.checkout_button_radius}px;--btn-case:${s.checkout_button_case};--input-radius:${s.checkout_input_radius}px;--heading-case:${s.checkout_heading_case}}`,
    `${CO.split(',').map((x) => `${x} h1,${x} h2`).join(',')}{text-transform:var(--heading-case,none)}`,
    `${CO.split(',').map((x) => `${x} .line-img`).join(',')}{border-radius:${THUMB[s.checkout_thumb] ?? '10px'}}`,
    `[data-page=checkout] .checkout-grid,[data-page=cart] .cart-grid{max-width:${s.checkout_width}px;margin-inline:auto}`,
    summary ? `[data-page=checkout] .checkout-grid>.card:first-child{${summary}}` : '',
  ].filter(Boolean).join('\n');
}

/** The <style> for a theme: fonts, schemes, variables and custom CSS. */
export function themeCss(theme: Theme): string {
  const s = theme.settings;
  const heading = fontFor(s.heading_font, theme);
  const body = s.body_font === s.heading_font ? { stack: heading.stack, faces: '' } : fontFor(s.body_font, theme);
  const vars = [
    `--font:${body.stack}`, `--font-heading:${heading.stack}`, `--heading-weight:${s.heading_weight}`, `--heading-case:${s.heading_case}`,
    `--hs:${s.heading_scale / 100}`, `--bs:${s.body_scale / 100}`,
    `--page-width:${s.page_width}px`, `--section-gap:${s.section_spacing}px`, `--grid-gap:${s.grid_gap}px`,
    `--btn-radius:${s.button_radius}px`, `--btn-border:${s.button_border}px`, `--btn-case:${s.button_case}`,
    `--input-radius:${s.input_radius}px`, `--container-radius:${s.container_radius}px`,
    `--card-radius:${s.card_radius}px`, `--card-ratio:${RATIO[s.card_image_ratio] ?? '1/1'}`, `--badge-radius:${s.badge_radius}px`,
    `--logo-w:${s.logo_width}px`, `--logo-w-m:${s.logo_width_mobile}px`,
  ].join(';');
  const badge = s.badge_position === 'top-right' ? 'top:10px;right:10px;left:auto' : s.badge_position === 'bottom-left' ? 'bottom:10px;left:10px;top:auto' : 'top:10px;left:10px';
  const hover = s.hover_effect === 'lift'
    ? '.p-card:hover{transform:translateY(-3px)}'
    : s.hover_effect === 'zoom' ? '.p-card:hover{transform:none}.p-img img{transition:transform .4s}.p-card:hover .p-img img{transform:scale(1.06)}' : '.p-card:hover{transform:none}';
  const cards = s.card_style === 'standard'
    ? '.p-card{border:0;background:none}.p-card .p-img{border-radius:var(--card-radius);overflow:hidden}.p-card .p-body{padding:12px 2px 4px}'
    : '';
  return [
    heading.faces, body.faces,
    theme.schemes.map(schemeCss).join(''),
    modeCss(theme),
    `body.shop{${vars}}`,
    `.p-sold{${badge}}`,
    hover, cards,
    s.card_hover_image ? '@media (hover:hover){.p-card .p-img .p-img2{display:block;position:absolute;inset:0;background:var(--surface-2);opacity:0;transition:opacity .3s}.p-card:hover .p-img .p-img2,.p-card:focus-visible .p-img .p-img2{opacity:1}}@media (prefers-reduced-motion:reduce){.p-card .p-img .p-img2{transition:none}}' : '',
    s.card_show_btc ? '' : '.p-card .price-sub{display:none}',
    s.reveal_on_scroll ? '' : '.t-reveal{opacity:1!important;transform:none!important}',
    checkoutCss(theme),
    sanitizeCss(s.custom_css),
  ].filter(Boolean).join('\n');
}

/** Static styles for theme sections and the themed header and footer. */
export const THEME_CSS = /* css */ `
body.shop{font:calc(14px*var(--bs,1))/1.55 var(--font)}
body.shop h1,body.shop h2,body.shop h3,body.shop .t-h{font-family:var(--font-heading);font-weight:var(--heading-weight,700);text-transform:var(--heading-case,none)}
body.shop .btn{border-radius:var(--btn-radius);border-width:var(--btn-border);text-transform:var(--btn-case,none)}
body.shop .sf-lg,body.shop .sf-pill{border-radius:var(--btn-radius)}
body.shop input[type=text],body.shop input[type=email],body.shop input[type=tel],body.shop input[type=number],body.shop input[type=password],body.shop select,body.shop textarea{border-radius:var(--input-radius)}
body.shop .card,body.shop .cart-empty,body.shop .buy-box,body.shop .specs,body.shop .gallery-main,body.shop .sf-line{border-radius:var(--container-radius)}
.p-card{border-radius:var(--card-radius)}.p-img{aspect-ratio:var(--card-ratio,1/1)}
.p-sold,.stock-badge,body.shop .pill{border-radius:var(--badge-radius)}
.p-grid,.t-grid{gap:var(--grid-gap,18px)}
.s-main{max-width:var(--page-width)}
.t-wrap{max-width:var(--page-width);margin:0 auto;padding:0 20px}
.t-main{min-height:60vh}
.t-mainsec-in{max-width:var(--page-width);margin:0 auto;padding:32px 20px 48px}
.t-mainsec:last-child>.t-mainsec-in{padding-bottom:80px}
.t-main > .t-section + .t-section{margin-top:var(--section-gap)}
.t-section{padding:56px 0}
.t-section.t-flush{padding:0}
.t-heading{font-size:calc(28px*var(--hs,1));letter-spacing:-.02em;margin:0 0 20px;line-height:1.15}
.t-reveal{opacity:0;transform:translateY(18px);transition:opacity .6s ease,transform .6s ease}
.t-reveal.is-in,html:not(.js) .t-reveal{opacity:1;transform:none}
@media (prefers-reduced-motion:reduce){.t-reveal{opacity:1;transform:none;transition:none}.t-ss-track{scroll-behavior:auto}}

/* Cart drawer */
.cd{position:fixed;inset:0;z-index:60}
.cd[hidden]{display:none}
.cd-backdrop{position:absolute;inset:0;background:rgba(0,0,0,.55);opacity:0;transition:opacity .2s ease}
.cd-panel{position:absolute;top:0;right:0;bottom:0;width:min(430px,100vw);display:flex;flex-direction:column;border-left:1px solid var(--border);box-shadow:-14px 0 40px rgba(0,0,0,.35);transform:translateX(100%);transition:transform .22s ease;outline:0}
.cd.open .cd-backdrop{opacity:1}.cd.open .cd-panel{transform:none}
.cd-head{display:flex;align-items:center;justify-content:space-between;padding:16px 18px;border-bottom:1px solid var(--border)}
.cd-head h2{margin:0;font-size:18px}
.cd-x{width:38px;height:38px;display:grid;place-items:center;border-radius:10px;border:0;background:none;color:var(--text);cursor:pointer}
.cd-x:hover{background:var(--surface-2)}.cd-x svg{width:20px;height:20px}
.cd-msg{margin:0;padding:10px 18px;background:var(--accent-soft);font-size:14px}
.cd-body{flex:1;overflow:auto;padding:6px 18px}
.cd-empty{display:grid;gap:10px;justify-items:start;padding:28px 0}.cd-empty p{margin:0}
.cd-line.no-img{grid-template-columns:minmax(0,1fr) auto!important}.cd-line{display:grid;grid-template-columns:64px minmax(0,1fr) auto;gap:12px;padding:14px 0;border-bottom:1px solid var(--border)}
.cd-img{width:64px;height:64px;object-fit:cover;border-radius:10px;background:var(--surface-2)}
.cd-main h3{margin:0 0 4px;font-size:15px;line-height:1.3}.cd-variant{margin:0 0 8px;font-size:13px;color:var(--text-2)}
.cd-side{display:grid;gap:6px;justify-items:end;align-content:start;font-size:15px}
.cd-foot{padding:14px 18px 18px;border-top:1px solid var(--border);display:grid;gap:10px}
.cd-row{display:flex;justify-content:space-between;gap:12px}.cd-total{font-size:17px}
.cd-foot .hint{margin:0}
html.cd-lock{overflow:hidden}
@media (prefers-reduced-motion:reduce){.cd-backdrop,.cd-panel{transition:none}}

/* Header group */
.t-announce{font-size:13px;font-weight:600}
.t-announce .t-wrap{display:flex;align-items:center;justify-content:center;gap:16px;min-height:36px}
.t-announce-items{position:relative;text-align:center;flex:1}
.t-announce-items > *{display:none}.t-announce-items > .on,.t-announce-items > :only-child{display:block}
html:not(.js) .t-announce-items > :first-child{display:block}
.t-announce a{color:inherit;text-decoration:underline;text-underline-offset:3px}
.t-header{z-index:20}
.t-header.sticky{position:sticky;top:0}
.t-header.line{border-bottom:1px solid var(--border)}
.t-header{background:color-mix(in srgb,var(--bg) 88%,transparent);backdrop-filter:blur(10px)}
.t-header .t-wrap{height:68px;display:flex;align-items:center;gap:24px}
.t-logo{display:flex;align-items:center;color:var(--text);font-family:var(--font-heading);font-weight:800;font-size:calc(19px*var(--hs,1));letter-spacing:-.01em;white-space:nowrap}
.t-logo img{width:var(--logo-w);height:auto;max-height:72px;object-fit:contain}
.t-logo:hover{color:var(--text)}
.t-nav{display:flex;gap:20px;flex-wrap:wrap}
.t-nav a{color:var(--text-2);font-weight:550}
.t-nav a:hover,.t-nav a.on{color:var(--text)}
.t-nav-item{position:relative;display:flex;align-items:center;gap:2px}
.t-drop summary{list-style:none;cursor:pointer;width:24px;height:24px;display:grid;place-items:center;border-radius:6px;color:var(--text-2)}
.t-drop summary::-webkit-details-marker{display:none}
.t-drop summary::after{content:'';width:6px;height:6px;margin-top:-3px;border:solid currentColor;border-width:0 1.5px 1.5px 0;transform:rotate(45deg)}
.t-drop[open] summary::after{margin-top:3px;transform:rotate(225deg)}
.t-drop summary:hover{color:var(--text)}
.t-drop ul{position:absolute;left:-10px;top:calc(100% + 8px);z-index:40;min-width:200px;max-width:280px;margin:0;padding:6px;list-style:none;background:var(--bg);border:1px solid var(--border);border-radius:12px;box-shadow:0 12px 32px rgba(0,0,0,.18)}
.t-nav-item:last-child:not(:first-child) .t-drop ul{left:auto;right:-8px}
.t-drop li a{display:block;padding:8px 10px;border-radius:8px}
.t-drop li a:hover{background:var(--surface)}
.t-header .s-icons{margin-left:auto}
.t-header.center .t-wrap{display:grid;grid-template-columns:1fr auto 1fr}
.t-header.center .t-logo{grid-column:2;grid-row:1;justify-content:center}
.t-header.center .t-nav{grid-column:1;grid-row:1}
.t-header.center .s-icons{grid-column:3;grid-row:1;justify-self:end}
.t-menu{display:none}
.t-menu summary{list-style:none;cursor:pointer;width:38px;height:38px;display:grid;place-items:center;border-radius:10px;color:var(--text)}
.t-menu summary::-webkit-details-marker{display:none}
.t-menu summary svg{width:22px;height:22px}
.t-menu-panel{position:absolute;left:0;right:0;top:100%;padding:12px 20px 20px;background:var(--bg);border-bottom:1px solid var(--border);display:flex;flex-direction:column}
.t-menu-panel a{padding:12px 0;border-bottom:1px solid var(--border);color:var(--text);font-size:16px;font-weight:600}
.t-menu-panel a.sub{padding-left:18px;font-size:15px;font-weight:500;color:var(--text-2)}
.t-social{display:flex;gap:10px;flex-wrap:wrap}
.t-social a{display:grid;place-items:center;width:32px;height:32px;border-radius:999px;color:var(--text-2)}
.t-social a:hover{color:var(--text);background:var(--surface-2)}
.t-social svg{width:17px;height:17px}

/* Image banner */
.t-banner{position:relative;display:grid;overflow:hidden;padding:0}
.t-banner.h-small{min-height:320px}.t-banner.h-medium{min-height:480px}.t-banner.h-large{min-height:640px}.t-banner.h-adapt{min-height:0}
.t-banner-media{position:absolute;inset:0}
.t-banner.h-adapt .t-banner-media{position:relative;grid-area:1/1}
.t-banner-media img{width:100%;height:100%;object-fit:cover}
.t-banner-media::after{content:"";position:absolute;inset:0;background:#000;opacity:var(--overlay,0)}
.t-banner-content{position:relative;grid-area:1/1;display:flex;padding:56px 0;width:100%}
.t-banner.has-image .t-banner-content{color:#fff;--text:#fff;--text-2:rgba(255,255,255,.82)}
.t-banner.pos-top .t-banner-content{align-items:flex-start}.t-banner.pos-center .t-banner-content{align-items:center}.t-banner.pos-bottom .t-banner-content{align-items:flex-end}
.t-banner-content .t-wrap{width:100%}
.t-text{display:flex;flex-direction:column;gap:14px;max-width:760px}
.t-text p{margin:0;color:var(--text-2);font-size:calc(17px*var(--bs,1));line-height:1.6}
.al-left .t-text{margin-right:auto;text-align:left;align-items:flex-start}
.al-center .t-text{margin:0 auto;text-align:center;align-items:center}
.al-right .t-text{margin-left:auto;text-align:right;align-items:flex-end}
.t-caption{margin:0;text-transform:uppercase;letter-spacing:.18em;font-size:12px;font-weight:700;color:var(--accent)}
.t-banner.has-image .t-caption{color:#fff}
.t-text .t-h{margin:0;line-height:1.04;letter-spacing:-.03em}
.t-h.sz-small{font-size:calc(26px*var(--hs,1))}.t-h.sz-medium{font-size:calc(clamp(30px,4.5vw,44px)*var(--hs,1))}.t-h.sz-large{font-size:calc(clamp(38px,7vw,72px)*var(--hs,1))}
.t-ss{padding:0}
.t-ss-box{position:relative}
.t-ss-track{display:flex;overflow-x:auto;scroll-snap-type:x mandatory;scrollbar-width:none;overscroll-behavior-x:contain;scroll-behavior:smooth}
.t-ss-track::-webkit-scrollbar{display:none}
.t-ss-track:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
.t-ss-slide{flex:0 0 100%;scroll-snap-align:start;position:relative;display:grid;overflow:hidden}
.t-ss.h-small .t-ss-slide{min-height:320px}.t-ss.h-medium .t-ss-slide{min-height:480px}.t-ss.h-large .t-ss-slide{min-height:640px}
.t-ss-media{position:absolute;inset:0}
.t-ss-media img{width:100%;height:100%;object-fit:cover}
.t-ss-media::after{content:"";position:absolute;inset:0;background:#000;opacity:var(--overlay,0)}
.t-ss-content{position:relative;grid-area:1/1;display:flex;padding:56px 64px;width:100%}
.t-ss-slide.has-image .t-ss-content{color:#fff;--text:#fff;--text-2:rgba(255,255,255,.82)}
.t-ss.pos-top .t-ss-content{align-items:flex-start}.t-ss.pos-center .t-ss-content{align-items:center}.t-ss.pos-bottom .t-ss-content{align-items:flex-end}
.t-ss-content .t-wrap{width:100%}
.t-ss-arrows{position:absolute;inset:0;display:flex;align-items:center;justify-content:space-between;padding:0 12px;pointer-events:none}
.t-ss-btn{pointer-events:auto;width:44px;height:44px;border-radius:50%;border:1px solid rgba(255,255,255,.5);background:rgba(0,0,0,.45);color:#fff;display:grid;place-items:center;cursor:pointer}
.t-ss-btn:hover{background:rgba(0,0,0,.65)}.t-ss-btn:focus-visible,.t-ss-dot:focus-visible{outline:2px solid #fff;outline-offset:2px}
.t-ss-btn svg{width:20px;height:20px}
.t-ss-pause{position:absolute;left:12px;bottom:12px;width:36px;height:36px}
.t-ss-bars{width:12px;height:14px;border-left:4px solid #fff;border-right:4px solid #fff;box-sizing:border-box}
.t-ss-pause[aria-pressed="true"] .t-ss-bars{width:0;height:0;border:solid transparent;border-width:7px 0 7px 12px;border-left-color:#fff;border-right:0}
.t-ss-dots{position:absolute;left:0;right:0;bottom:14px;display:flex;justify-content:center;gap:2px}
.t-ss-dot{width:24px;height:24px;border:0;background:none;padding:0;cursor:pointer;display:grid;place-items:center}
.t-ss-dot::before{content:"";width:10px;height:10px;border-radius:50%;background:rgba(255,255,255,.5);border:1px solid rgba(0,0,0,.35)}
.t-ss-dot[aria-current="true"]::before{background:#fff}
.t-video .t-heading{margin:0 0 16px}
.t-video-frame{position:relative;overflow:hidden;border-radius:var(--container-radius);background:#000}
.t-video-frame.r-16-9{aspect-ratio:16/9}.t-video-frame.r-4-3{aspect-ratio:4/3}.t-video-frame.r-1-1{aspect-ratio:1/1}
.t-video-embed,.t-video-file,.t-video-embed iframe{position:absolute;inset:0;width:100%;height:100%;border:0}
.t-video-frame .card.empty{position:static;background:none}
.t-video-play{position:absolute;inset:0;width:100%;height:100%;border:0;padding:0;background:#111;cursor:pointer;display:grid;place-items:center;color:#fff}
.t-video-play img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.t-video-icon{position:relative;width:72px;height:72px;border-radius:50%;background:rgba(0,0,0,.6);border:2px solid #fff;display:grid;place-items:center}
.t-video-icon svg{width:30px;height:30px;fill:#fff;margin-left:4px}
.t-video-play:hover .t-video-icon{background:rgba(0,0,0,.8)}.t-video-play:focus-visible{outline:3px solid var(--accent);outline-offset:-3px}
.t-buttons{display:flex;gap:12px;flex-wrap:wrap;margin-top:8px}
.al-center .t-buttons{justify-content:center}.al-right .t-buttons{justify-content:flex-end}
.t-buttons .btn{height:46px;padding:0 24px;font-size:15px}
.btn-outline{background:transparent;border-color:currentColor;color:var(--text)}
.btn-outline:hover{background:var(--surface-2);color:var(--text)}

/* Rich text */
.t-rich .t-wrap.narrow{max-width:min(var(--page-width),820px)}
.t-field .t-wrap.narrow{max-width:min(var(--page-width),820px)}
.t-field.al-center{text-align:center}.t-field.al-right{text-align:right}
.t-field .custom-long{margin-top:0}

/* Featured products */
.t-products .t-head{display:flex;align-items:baseline;justify-content:space-between;gap:16px;margin-bottom:20px}
.t-products .t-heading{margin:0}
.t-products .p-grid{grid-template-columns:repeat(var(--cols,4),minmax(0,1fr))}

/* Image with text */
.t-iwt .t-wrap{display:grid;grid-template-columns:var(--iwt-cols,1fr 1fr);gap:48px;align-items:center}
.t-iwt.img-right .t-iwt-media{order:2}
.t-iwt-media{border-radius:var(--container-radius);overflow:hidden;background:var(--surface-2);min-height:240px}
.t-iwt-media img{display:block;width:100%;height:auto}.t-iwt-media:has(img){min-height:0}

/* Multicolumn */
.t-cols{display:grid;grid-template-columns:repeat(var(--cols,3),minmax(0,1fr))}
.t-col{display:flex;flex-direction:column;gap:8px}
.t-multi.boxed .t-col{border:1px solid var(--border);border-radius:var(--container-radius);padding:22px;background:var(--surface)}
.t-multi.al-center .t-col{text-align:center;align-items:center}
.t-col h3{margin:6px 0 0;font-size:calc(17px*var(--hs,1))}
.t-col p{margin:0;color:var(--text-2);line-height:1.6}
.t-col .t-num{display:inline-grid;place-items:center;width:32px;height:32px;border-radius:50%;background:var(--accent-soft);color:var(--accent);font-weight:800}
.t-col-img{border-radius:calc(var(--container-radius) - 4px);overflow:hidden;aspect-ratio:3/2;background:var(--surface-2);width:100%}
.t-col-img img{width:100%;height:100%;object-fit:cover}

/* Collapsible content */
.t-faq .t-wrap{max-width:min(var(--page-width),860px)}
.t-faq details{border-bottom:1px solid var(--border)}
.t-faq summary{cursor:pointer;list-style:none;padding:18px 0;font-weight:650;font-size:16px;display:flex;justify-content:space-between;gap:16px}
.t-faq summary::-webkit-details-marker{display:none}
.t-faq summary::after{content:"+";color:var(--text-3);font-weight:400;font-size:20px;line-height:1}
.t-faq details[open] summary::after{content:"–"}
.t-faq .t-answer{padding:0 0 18px;color:var(--text-2);line-height:1.65}
.t-faq .t-answer p{margin:0 0 10px}

/* Email signup */
.t-news{text-align:center}
.t-news .t-wrap{max-width:min(var(--page-width),640px)}
.t-news p{color:var(--text-2)}
.t-signup{display:flex;gap:8px;max-width:440px;margin:16px auto 0}
.t-contact .t-wrap{max-width:600px;margin-left:auto;margin-right:auto;text-align:center}
.t-contact-form{margin:20px auto 0;text-align:left}
.t-password{text-align:center;padding-top:clamp(48px,12vh,140px);padding-bottom:clamp(48px,12vh,140px)}
.t-password .t-password-card{max-width:min(var(--page-width),480px);display:grid;gap:14px}
.t-password-card h1,.t-password-card p{margin:0}
.t-password-card p{color:var(--text-2)}
.t-password-logo{max-width:180px;max-height:80px;margin:0 auto;object-fit:contain}
.t-password-enter summary{cursor:pointer}
.t-password-form{display:grid;gap:8px;text-align:left;margin-top:12px}
.t-password-owner{font-size:.875em}
.t-signup input{flex:1;height:44px}
.t-signup .btn{height:44px}
/* Section panel: a rounded, bordered box behind the content. Off unless the section's "Panel" box is ticked. */
.t-section.has-box>.t-wrap{background:var(--surface);border:1px solid var(--border);border-radius:calc(var(--container-radius) + 4px);padding:clamp(24px,4vw,48px);width:calc(100% - 40px)}
/* Blog posts as one row of cards that scrolls sideways and snaps; the scroller takes keyboard focus. */
.t-blog .article-grid.car{display:flex;gap:22px;overflow-x:auto;scroll-snap-type:x mandatory;overscroll-behavior-x:contain;padding-bottom:10px}
.t-blog .article-grid.car>.article-card{flex:0 0 min(320px,82%);scroll-snap-align:start}
.t-blog .article-grid.car:focus-visible{outline:2px solid var(--accent);outline-offset:4px}

/* Hero */
.t-hero{position:relative;overflow:hidden;padding:88px 0 72px}
.t-hero.glow::before{content:"";position:absolute;inset:-30% -10% auto;height:620px;background:radial-gradient(closest-side,var(--accent-soft),transparent 70%);pointer-events:none}
.t-hero .t-wrap{position:relative;display:grid;gap:48px}
.t-hero.l-stacked .t-hero-text{text-align:center;max-width:880px;margin:0 auto}
.t-hero.l-split .t-wrap{grid-template-columns:minmax(0,1fr) minmax(0,1.15fr);align-items:center}
.t-eyebrow{display:inline-flex;align-items:center;gap:8px;margin:0 0 18px;padding:6px 12px;border:1px solid var(--accent-line);border-radius:999px;background:var(--accent-soft);color:var(--accent);font-size:13px;font-weight:650}
.t-hero-h{font-size:calc(clamp(40px,6.2vw,76px)*var(--hs,1));line-height:1.02;letter-spacing:-.035em;margin:0 0 20px}
.t-accent{color:var(--accent)}
.t-hero-p{font-size:clamp(16px,1.6vw,20px);line-height:1.55;color:var(--text-2);margin:0 auto 28px;max-width:680px}
.t-hero.l-split .t-hero-p{margin-left:0}
.t-btns{display:flex;gap:12px;flex-wrap:wrap}
.t-hero.l-stacked .t-btns{justify-content:center}
.t-btns .btn{height:50px;padding:0 26px;font-size:16px}
.t-hero-note{margin:14px 0 0;color:var(--text-3);font-size:13px}
.t-hero-media{position:relative;border-radius:var(--container-radius);overflow:hidden;border:1px solid var(--border);box-shadow:0 40px 120px -40px var(--accent-line),0 20px 60px -30px rgba(0,0,0,.6)}
.t-hero.l-stacked .t-hero-media{max-width:1100px;margin:0 auto;width:100%}
.t-hero-media img{display:block;width:100%;height:auto}
.t-hero-chrome{display:flex;gap:7px;padding:11px 14px;background:var(--surface);border-bottom:1px solid var(--border)}
.t-hero-chrome i{width:11px;height:11px;border-radius:50%;background:var(--border)}

.t-mainsec + .t-pricing{padding-top:0}

/* Logo list */
.t-logos{padding:36px 0}
.t-logos-h{margin:0 0 18px;text-align:center;font-size:13px;font-weight:650;letter-spacing:.14em;text-transform:uppercase;color:var(--text-3)}
.t-logos-row{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;justify-content:center;align-items:center;gap:14px 44px}
.t-logos-row li{color:var(--text-2);font-weight:700;font-size:17px;letter-spacing:-.01em}
.t-logos-row img{height:28px;width:auto;opacity:.8}
.t-logos-row a{color:inherit}.t-logos-row a:hover{color:var(--text)}

/* Stats */
.t-stats-row{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:24px;margin:0}
.t-stats-row>div{display:flex;flex-direction:column-reverse;justify-content:flex-end;gap:6px;padding:4px 0 4px 18px;border-left:2px solid var(--accent-line)}
.t-stats-row dd{margin:0;font-size:clamp(30px,4vw,46px);font-weight:800;letter-spacing:-.03em;line-height:1;color:var(--text)}
.t-stats-row dt{color:var(--text-2);font-size:14px;line-height:1.45}

/* Pricing */
.t-pricing .t-heading,.t-compare .t-heading,.t-code .t-heading{text-align:center}
.t-sub{text-align:center;color:var(--text-2);max-width:640px;margin:-8px auto 28px;line-height:1.6}
.t-plans{display:grid;grid-template-columns:repeat(var(--cols,3),minmax(0,1fr));gap:var(--grid-gap,18px);max-width:calc(var(--cols,3)*380px);margin:0 auto;align-items:stretch}
.t-plan{display:flex;flex-direction:column;gap:12px;padding:28px;border:1px solid var(--border);border-radius:var(--container-radius);background:var(--surface)}
.t-plan.hi{border-color:var(--accent);box-shadow:0 0 0 1px var(--accent),0 30px 80px -40px var(--accent-line)}
.t-plan-top{display:flex;align-items:center;justify-content:space-between;gap:10px}
.t-plan h3{margin:0;font-size:18px}
.t-badge{padding:3px 10px;border-radius:999px;background:var(--accent-soft);color:var(--accent);font-size:12px;font-weight:700;white-space:nowrap}
.t-price{margin:0;display:flex;align-items:baseline;gap:6px}.t-price b{font-size:40px;letter-spacing:-.03em;line-height:1.1}.t-price span{color:var(--text-3)}
.t-plan-text{margin:0;color:var(--text-2);line-height:1.55}
.t-ticks{list-style:none;margin:4px 0 8px;padding:0;display:flex;flex-direction:column;gap:9px;flex:1}
.t-ticks li{position:relative;padding-left:26px;line-height:1.45}
.t-ticks li::before{content:"";position:absolute;left:0;top:3px;width:16px;height:16px;border-radius:50%;background:var(--accent-soft) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath d='M4.5 8.2l2.3 2.3 4.7-5' fill='none' stroke='%23f7931a' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E") center/12px no-repeat}
.t-plan .btn{width:100%;height:48px;font-size:15px}

/* Comparison table */
.t-compare .t-wrap{max-width:min(var(--page-width),960px)}
.t-compare-scroll{overflow-x:auto;border:1px solid var(--border);border-radius:var(--container-radius)}
.t-compare table{width:100%;border-collapse:collapse;min-width:520px}
.t-compare th,.t-compare td{padding:14px 18px;border-bottom:1px solid var(--border);text-align:center}
.t-compare tbody tr:last-child>*{border-bottom:0}
.t-compare tbody th{text-align:left;font-weight:550}
.t-compare thead th{font-size:14px;color:var(--text-2)}
.t-compare thead th.mine{color:var(--accent)}
.t-compare tbody td:nth-of-type(1),.t-compare thead th.mine{background:var(--accent-soft)}
.t-compare td.yes{color:var(--accent);font-weight:800;font-size:18px}.t-compare td.no{color:var(--text-3);font-size:18px}

/* Code block */
.t-code .t-wrap{max-width:min(var(--page-width),820px)}
.t-code-box{position:relative;border:1px solid var(--border);border-radius:var(--container-radius);background:#09090b;color:#e4e4e7}
.t-code-box pre{margin:0;padding:22px 24px;overflow-x:auto;font:14px/1.7 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.t-hero-cmd{position:relative;display:flex;align-items:center;gap:12px;max-width:100%;margin:18px 0 0;padding:6px 6px 6px 16px;border:1px solid var(--border);border-radius:var(--container-radius);background:#09090b;color:#e4e4e7;text-align:left}
.t-hero-cmd code{min-width:0;overflow-x:auto;white-space:nowrap;font:14px/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.t-hero-cmd .t-copy{position:static;flex:none}
.l-stacked .t-hero-cmd{margin-left:auto;margin-right:auto;width:fit-content}
.t-copy{position:absolute;top:10px;right:10px;height:30px;padding:0 12px;border:1px solid #3f3f46;border-radius:8px;background:#18181b;color:#e4e4e7;font:600 12px var(--font);cursor:pointer}
.t-copy:hover{background:#27272a}
.t-code-tabs:not(.live) .t-code-tablist{display:none}
.t-code-tabs:not(.live) .t-code-box{margin-top:12px}
.t-code-tablist{display:flex;gap:4px;margin:0 0 -1px;padding:0 10px;overflow-x:auto}
.t-code-tab{height:36px;padding:0 14px;border:1px solid var(--border);border-bottom:0;border-radius:8px 8px 0 0;background:transparent;color:var(--text-3);font:600 13px var(--font);cursor:pointer;white-space:nowrap}
.t-code-tab[aria-selected=true]{background:#09090b;color:#e4e4e7}
.t-code-tabs .t-code-box pre{padding-top:50px}
.t-code-cap{text-align:center;color:var(--text-3);font-size:13px;margin:12px 0 0}

/* Header button */
.t-header-cta{height:38px;padding:0 16px;margin-left:6px}

/* Footer */
.t-footer{border-top:1px solid var(--border);padding:48px 0 28px}
.t-footer-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:32px}
.t-footer h3{font-size:15px;margin:0 0 10px}
.t-footer p{color:var(--text-2);margin:0 0 8px;line-height:1.6}
/* Hero: rotating last line, full-screen background */
.t-rot{display:grid;margin-top:.04em}
.t-rot-i{grid-area:1/1;opacity:0;transform:translateY(.28em);transition:opacity .4s ease,transform .4s ease}
.t-rot-i.on,.t-rot:not(.live) .t-rot-i:first-child{opacity:1;transform:none}
.t-hero.l-cover{display:flex;align-items:center;min-height:min(100svh,920px);padding:120px 0 96px}
.t-hero.l-cover .t-wrap{width:100%}
.t-hero.l-cover .t-hero-text{max-width:640px;text-align:left}
.t-hero.l-cover .t-hero-p{margin-left:0}
.t-hero-bg{position:absolute;inset:0;overflow:hidden}
.t-hero-bg img,.t-hero-video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.t-hero-bg::after{content:"";position:absolute;inset:0;background:linear-gradient(90deg,color-mix(in srgb,var(--bg) 92%,transparent) 0%,color-mix(in srgb,var(--bg) 62%,transparent) 48%,color-mix(in srgb,var(--bg) 18%,transparent) 100%),linear-gradient(0deg,var(--bg) 0%,transparent 28%)}

/* Image strip */
.t-gallery{padding:72px 0}
.t-gallery-head{margin-bottom:28px}
.t-gallery-head .t-heading{margin-bottom:10px}
.t-gallery-text{margin:0;max-width:640px;color:var(--text-2);font-size:clamp(15px,1.4vw,18px)}
.t-strip{list-style:none;margin:0;padding:4px max(20px,calc((100vw - var(--page-width))/2 + 20px)) 12px;display:flex;gap:24px;overflow-x:auto;scroll-snap-type:x proximity;scroll-padding-inline:max(20px,calc((100vw - var(--page-width))/2 + 20px));overscroll-behavior-x:contain;scrollbar-width:thin}
.t-strip:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
.t-tile{position:relative;flex:0 0 auto;height:clamp(300px,36vw,460px);border-radius:var(--container-radius);overflow:hidden;scroll-snap-align:start;background:var(--surface);border:1px solid var(--border)}
.t-tile.sh-landscape{aspect-ratio:4/3}.t-tile.sh-portrait{aspect-ratio:4/5}.t-tile.sh-square{aspect-ratio:1/1}
.t-tile img{width:100%;height:100%;object-fit:cover;display:block;transition:filter .4s ease,transform .6s ease}
.t-tile:hover img{filter:brightness(1.08);transform:scale(1.02)}
.t-tile-ph{position:absolute;inset:0;background:linear-gradient(160deg,var(--surface-2),var(--surface))}
.t-tile-cap{position:absolute;left:0;right:0;bottom:0;padding:44px 20px 18px;font-weight:600;font-size:15px;color:var(--text);background:linear-gradient(0deg,color-mix(in srgb,var(--bg) 82%,transparent),transparent)}

/* Slogan tabs */
.t-slogans{padding:72px 0}
.t-slogan-tabs{font-size:clamp(28px,4.4vw,56px);line-height:1.04;letter-spacing:-.03em;font-weight:300;margin-bottom:48px;text-wrap:balance}
.t-slogan-tab{all:unset;cursor:pointer;color:var(--text-3);transition:color .5s cubic-bezier(.5,0,.5,1)}
.t-slogan-tab.on{color:var(--text)}
.t-slogan-tab:not(.on):hover{color:var(--accent)}
.t-slogan-tab:focus-visible{outline:2px solid var(--accent);outline-offset:4px;border-radius:4px}
.t-slogan-view{overflow:hidden}
.t-slogan-track{display:flex;transition:transform .9s cubic-bezier(.16,1,.3,1)}
.t-slogan-row{flex:0 0 100%;display:flex;gap:16px;align-items:flex-start;min-width:0}
.t-slogan-pic{--r:1.3075;position:relative;margin:0;flex:var(--r) 1 0;min-width:0;aspect-ratio:var(--r);border-radius:10px;overflow:hidden;background:var(--surface)}
.t-slogan-pic.sh-portrait{--r:.5675}.t-slogan-pic.sh-square{--r:1}
.t-slogan-pic img{width:100%;height:100%;object-fit:cover;display:block;transition:transform 1.2s cubic-bezier(.16,1,.3,1)}
.t-slogan-pic:hover img{transform:scale(1.035)}
.t-slogan-pic figcaption{position:absolute;inset:auto 0 0;padding:44px 20px 18px;font-size:15px;font-weight:600;background:linear-gradient(0deg,color-mix(in srgb,var(--bg) 82%,transparent),transparent);opacity:0;transform:translateY(10px);transition:opacity .35s ease,transform .5s cubic-bezier(.16,1,.3,1)}
.t-slogan-pic:hover figcaption,.t-slogan-pic:focus-visible figcaption{opacity:1;transform:none}
.t-slogan-pic:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
@keyframes t-slogan-in{from{opacity:0;transform:translateX(48px)}to{opacity:1;transform:none}}
.t-slogans [data-slogans].live .t-slogan-row.on .t-slogan-pic{animation:t-slogan-in .9s cubic-bezier(.16,1,.3,1) both;animation-delay:calc(var(--i) * .08s)}
/* Without script every row shows, stacked, and the phrases are plain text. */
[data-slogans]:not(.live) .t-slogan-track{flex-direction:column;gap:16px}
[data-slogans]:not(.live) .t-slogan-row{flex-basis:auto}
[data-slogans]:not(.live) .t-slogan-tab{cursor:default}
@media (hover:none){.t-slogan-pic figcaption{opacity:1;transform:none}}

/* Expanding panels */
.t-panels-sec .t-heading{margin-bottom:10px}
.t-panels-text{margin:0 0 28px;max-width:640px;color:var(--text-2);font-size:clamp(15px,1.4vw,18px)}
.t-panels{display:flex;gap:16px;height:clamp(460px,46vw,560px);margin-top:28px}
.t-panel{position:relative;flex:1 1 0;min-width:0;overflow:hidden;border-radius:var(--container-radius);border:1px solid var(--border);background:linear-gradient(160deg,var(--surface-2),var(--surface));transition:flex-grow .45s cubic-bezier(.22,.7,.2,1),border-color .3s ease}
.t-panel.open,.t-panels:not(.live) .t-panel:first-child{flex-grow:3.1;border-color:var(--accent-line)}
.t-panel-media{position:absolute;inset:0}
.t-panel-media img{width:100%;height:100%;object-fit:cover;object-position:left top}
.t-panel-media::after{content:"";position:absolute;inset:0;background:linear-gradient(0deg,var(--bg) 4%,color-mix(in srgb,var(--bg) 70%,transparent) 42%,color-mix(in srgb,var(--bg) 8%,transparent) 100%)}
.t-panel-body{position:absolute;inset:auto 0 0;padding:26px 26px 24px;display:flex;flex-direction:column;gap:8px}
.t-panel-title{margin:0;font-size:calc(clamp(20px,2vw,28px)*var(--hs,1));letter-spacing:-.02em;line-height:1.1}
.t-panel-btn{all:unset;box-sizing:border-box;cursor:pointer;display:block;width:100%;border-radius:6px}
.t-panel-btn:focus-visible{outline:2px solid var(--accent);outline-offset:4px}
.t-panel-short{margin:0;color:var(--text-2);font-size:15px;line-height:1.45}
.t-panel-more{display:grid;gap:12px;max-height:0;opacity:0;overflow:hidden;transition:max-height .45s ease,opacity .3s ease;color:var(--text-2);font-size:15px;line-height:1.5}
.t-panel.open .t-panel-more,.t-panels:not(.live) .t-panel:first-child .t-panel-more{max-height:420px;opacity:1;transition-delay:0s,.15s;margin-top:6px}
.t-panel-more p{margin:0}
.t-panel-list{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:6px 8px}
.t-panel-list li{padding:4px 10px;border:1px solid var(--border-2);border-radius:999px;font-size:12.5px;color:var(--text);background:color-mix(in srgb,var(--bg) 55%,transparent)}
.t-panel-link{color:var(--accent);font-weight:650}
.t-panel-link:hover{color:var(--accent-2)}

/* World network */
.t-globe{overflow:hidden;padding:96px 0}
.t-globe-grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.1fr);gap:48px;align-items:center}
.t-globe-h{font-size:calc(clamp(34px,4.5vw,60px)*var(--hs,1));line-height:1.04;letter-spacing:-.03em;margin:10px 0 18px}
.t-globe-p{margin:0 0 14px;max-width:520px;color:var(--text-2);font-size:clamp(15px,1.4vw,18px);line-height:1.6}
.t-globe-points{list-style:none;margin:28px 0 0;padding:0;display:grid;gap:0;counter-reset:gp;max-width:520px}
.t-globe-points li{counter-increment:gp;display:grid;gap:4px;padding:16px 0 16px 52px;border-top:1px solid var(--border);position:relative}
.t-globe-points li::before{content:"0" counter(gp);position:absolute;left:0;top:18px;font-size:12px;font-weight:700;letter-spacing:.12em;color:var(--accent)}
.t-globe-points b{font-size:17px;letter-spacing:-.01em}
.t-globe-points span{color:var(--text-2);font-size:14.5px;line-height:1.5}
.t-globe-art{position:relative;margin:0}
.t-globe-art img{display:block;width:100%;height:auto;border-radius:var(--container-radius)}
.t-globe-svg{display:block;width:100%;height:auto;filter:drop-shadow(0 30px 80px var(--accent-soft))}
.t-globe-path{stroke-dasharray:7 11;animation:t-dash 3.2s linear infinite}
.t-globe-pulse{offset-rotate:0deg;animation:t-travel 7s ease-in-out infinite}
.t-globe-ring{transform-box:fill-box;transform-origin:center;animation:t-ring 7s ease-out infinite;opacity:0}
@keyframes t-dash{to{stroke-dashoffset:-72}}
@keyframes t-travel{0%{offset-distance:0%;opacity:0}8%{opacity:1}78%{offset-distance:100%;opacity:1}100%{offset-distance:100%;opacity:0}}
@keyframes t-ring{0%,76%{transform:scale(1);opacity:0}78%{opacity:.9}100%{transform:scale(3.2);opacity:0}}
.t-globe-card{position:absolute;right:4%;bottom:8%;display:flex;align-items:center;gap:12px;padding:12px 16px;border-radius:14px;border:1px solid var(--border-2);background:color-mix(in srgb,var(--bg) 82%,transparent);backdrop-filter:blur(10px);font-size:14px}
.t-globe-card i{width:10px;height:10px;border-radius:50%;background:#35d49a;box-shadow:0 0 0 4px rgba(53,212,154,.18)}
.t-globe-card span{display:grid;gap:2px}.t-globe-card small{color:var(--text-3);font-size:12px}
@media (prefers-reduced-motion:reduce){.t-slogan-track,.t-slogan-tab,.t-slogan-pic img,.t-slogan-pic figcaption{transition:none}.t-slogans [data-slogans].live .t-slogan-row.on .t-slogan-pic{animation:none}.t-rot-i,.t-panel,.t-panel-more,.t-tile img{transition:none}.t-hero-video{display:none}.t-globe-path,.t-globe-pulse,.t-globe-ring{animation:none}.t-globe-pulse,.t-globe-ring{display:none}.t-globe-path{stroke-dasharray:none}}

/* Logo list: optional endless row. The second copy is aria-hidden; -50% lands exactly on it. */
.t-marquee{overflow:hidden;-webkit-mask-image:linear-gradient(90deg,transparent,#000 10%,#000 90%,transparent);mask-image:linear-gradient(90deg,transparent,#000 10%,#000 90%,transparent)}
.t-marquee-track{flex-wrap:nowrap;justify-content:flex-start;width:max-content;gap:0;animation:t-marquee 36s linear infinite}
.t-marquee-track li{padding-right:56px;white-space:nowrap}
.t-marquee:hover .t-marquee-track,.t-marquee:focus-within .t-marquee-track{animation-play-state:paused}
@keyframes t-marquee{to{transform:translateX(-50%)}}
.t-stats-row dd[data-count]{font-variant-numeric:tabular-nums}

/* Layered showcase: back picture, front picture and chips at three depths. --py (scroll, -1…1) and --mx/--my (pointer) come from shop.js. */
.t-show{padding:112px 0;overflow:hidden;overflow:clip}
.t-show-grid{display:grid;grid-template-columns:minmax(0,.9fr) minmax(0,1.1fr);gap:64px;align-items:center}
.t-show.lay-left .t-show-copy{order:2}
.t-show-h{font-size:calc(clamp(34px,4.6vw,64px)*var(--hs,1));line-height:1.02;letter-spacing:-.035em;margin:10px 0 18px}
.t-show-p{margin:0 0 14px;max-width:520px;color:var(--text-2);font-size:clamp(16px,1.4vw,19px);line-height:1.6}
.t-show .t-buttons{margin-top:26px}
.t-show-art{--d:0;--pa:0;--py:0;--mx:0;--my:0;position:relative;padding:7% 0 16%}
.t-show-art[data-parallax=subtle]{--d:1}.t-show-art[data-parallax=strong]{--d:1.8}
.t-show-back,.t-show-front{margin:0;border-radius:calc(var(--container-radius) + 4px);overflow:hidden;overflow:clip;background:#0b0f11;box-shadow:0 40px 90px -24px rgba(0,0,0,.5),0 0 0 1px rgba(255,255,255,.07)}
.t-show-back img,.t-show-front img{display:block;width:100%;height:auto}
.t-show-back{transform:translate3d(calc(var(--mx) * -8px * var(--d)),calc(var(--py) * 36px * var(--d)),0)}
.t-show-ph{aspect-ratio:16/10;background:linear-gradient(160deg,var(--surface-2),var(--surface))}
.t-show-front{position:absolute;z-index:2;width:60%;right:-6%;bottom:0;transform:translate3d(calc(var(--mx) * 16px * var(--d)),calc(var(--py) * -64px * var(--d)),0)}
.t-show.lay-left .t-show-front{right:auto;left:-6%}
.t-show-art[data-parallax] .t-show-back,.t-show-art[data-parallax] .t-show-front,.t-show-art[data-parallax] .t-chip{will-change:transform}
.t-show-chips{list-style:none;margin:0;padding:0}
.t-chip{position:absolute;z-index:3;transform:translate3d(calc(var(--mx) * (20px + var(--i) * 4px) * var(--d)),calc(var(--py) * (-56px - var(--i) * 12px) * var(--d)),0)}
.t-show-chips .t-chip:nth-child(1){top:0;left:-5%}.t-show-chips .t-chip:nth-child(2){top:30%;right:-4%}.t-show-chips .t-chip:nth-child(3){bottom:24%;left:-7%}
.t-show-chips .t-chip:nth-child(4){top:9%;right:24%}.t-show-chips .t-chip:nth-child(5){bottom:3%;left:20%}.t-show-chips .t-chip:nth-child(6){top:54%;left:32%}
.t-chip-in{display:flex;align-items:center;gap:10px;padding:10px 15px 10px 12px;border-radius:14px;background:rgba(11,15,17,.92);color:#f3f5f4;border:1px solid rgba(255,255,255,.1);box-shadow:0 18px 40px -12px rgba(0,0,0,.55);-webkit-backdrop-filter:blur(10px);backdrop-filter:blur(10px);font-size:13.5px;line-height:1.25;white-space:nowrap;animation:t-chip-float 6s ease-in-out infinite;animation-delay:calc(var(--i) * -1.1s);transition:opacity .6s cubic-bezier(.16,1,.3,1),scale .7s cubic-bezier(.34,1.56,.64,1);transition-delay:calc(.25s + var(--i) * .12s)}
.t-chip-in>span{display:grid;gap:1px}.t-chip b{font-weight:650}.t-chip small{color:rgba(243,245,244,.66);font-size:11.5px}
.t-chip i{width:9px;height:9px;border-radius:50%;flex:none;background:var(--dot);box-shadow:0 0 0 4px color-mix(in srgb,var(--dot) 24%,transparent)}
.t-chip.tone-ok{--dot:#35d49a}.t-chip.tone-info{--dot:#5aa9ff}.t-chip.tone-warn{--dot:#f5c26b}.t-chip.tone-bad{--dot:#ff6b6b}.t-chip.tone-neutral{--dot:#9aa4a8}
@keyframes t-chip-float{0%,100%{translate:0 0}50%{translate:0 -7px}}
.js .t-show-art[data-parallax]:not(.on) .t-chip-in{opacity:0;scale:.86}
@media (max-width:860px){
  .t-show{padding:72px 0}
  .t-show-grid{grid-template-columns:1fr;gap:36px}
  .t-show.lay-left .t-show-copy{order:0}
  .t-show-front{width:64%;right:0}.t-show.lay-left .t-show-front{left:0}
  .t-show-chips .t-chip:nth-child(n+4){display:none}
  .t-show-chips .t-chip:nth-child(1){left:0}.t-show-chips .t-chip:nth-child(2){right:0}.t-show-chips .t-chip:nth-child(3){left:0}
  .t-chip-in{font-size:12.5px;padding:8px 12px 8px 10px}
}
/* Image with text: motion and a status chip. --py (-1…1) and --pa (its size) come from shop.js.
   Every motion moves or scales the whole frame, never the picture inside it, so no part of a screenshot is cut off. */
.t-iwt-media{position:relative;--py:0;--pa:0}
.t-iwt.fx-zoom .t-iwt-media,.t-show.fx-zoom .t-show-art{transform:scale(calc(1 - var(--pa) * .1));will-change:transform}
.t-iwt.fx-grow .t-iwt-media,.t-show.fx-grow .t-show-art{transform:scale(calc(1 - max(var(--py), 0) * .14));will-change:transform}
.t-iwt.fx-drift .t-iwt-media,.t-show.fx-drift .t-show-art{transform:translate3d(0,calc(var(--py) * 32px),0);will-change:transform}
.t-iwt.fx-float .t-iwt-media{animation:t-float 7s ease-in-out infinite;box-shadow:0 30px 70px -30px rgba(0,0,0,.55)}
.t-show.fx-float .t-show-art{animation:t-float 7s ease-in-out infinite}
@keyframes t-float{0%,100%{translate:0 0}50%{translate:0 -12px}}
.t-iwt-chip{position:absolute;left:18px;bottom:18px;z-index:2;transform:none}

/* Feature grid */
.t-fgrid{padding:88px 0}
.t-fgrid-h{font-size:calc(clamp(26px,3vw,40px)*var(--hs,1));line-height:1.1;letter-spacing:-.025em;margin:0 0 10px}
.t-fgrid-text{margin:0;max-width:640px;color:var(--text-2);font-size:clamp(15px,1.4vw,18px);line-height:1.6}
.t-fgrid-list{list-style:none;margin:32px 0 0;padding:0;display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:44px 24px}
.t-fcard{grid-column:span 2;display:flex;flex-direction:column;gap:8px;min-width:0}
.t-fgrid.lay-bento .t-fcard:nth-child(-n+2),.t-fgrid.lay-two .t-fcard{grid-column:span 3}
.t-fcard-pic{position:relative;aspect-ratio:4/3;margin-bottom:14px;border-radius:calc(var(--container-radius) + 8px);overflow:hidden;background:var(--surface)}
.t-fgrid.card-light .t-fcard-pic{background:#f3f3f1}
.t-fcard-pic{display:grid;place-items:center;padding:14px}.t-fcard-pic img{display:block;max-width:100%;max-height:100%;width:auto;height:auto;object-fit:contain;border-radius:6px;transition:transform 1.2s cubic-bezier(.16,1,.3,1)}
.t-fcard:hover .t-fcard-pic img{transform:scale(1.03)}
.t-fcard-title{margin:0;font-size:calc(clamp(19px,1.8vw,25px)*var(--hs,1));line-height:1.2;font-weight:500;letter-spacing:-.015em}
.t-fcard-text{margin:0;color:var(--text-2);font-size:15.5px;line-height:1.55}
.t-fcard{transition:opacity .8s cubic-bezier(.16,1,.3,1),transform .9s cubic-bezier(.16,1,.3,1);transition-delay:calc(var(--i) * .08s)}
.js [data-stagger]:not(.on) .t-fcard{opacity:0;transform:translateY(28px)}
.t-fgrid-chips{display:none;flex-wrap:wrap;gap:8px;margin:24px 0 0}
.t-fgrid [data-fgrid].live .t-fgrid-chips{display:flex}
.t-fchip{height:34px;padding:0 14px;border:1px solid var(--border-2);border-radius:999px;background:transparent;color:var(--text-2);font:600 13px var(--font);cursor:pointer}
.t-fchip[aria-pressed=true]{background:var(--accent);border-color:var(--accent);color:var(--accent-ink)}
.t-fgrid-nav{display:none;justify-content:flex-end;gap:8px;margin:12px 0 0}
.t-fgrid [data-fgrid].live .t-fgrid-nav{display:flex}
.t-fgrid-arrow{width:38px;height:38px;border:1px solid var(--border-2);border-radius:50%;background:var(--surface);color:var(--text);font-size:16px;cursor:pointer}
.t-fgrid-arrow:hover{background:var(--surface-2)}
.t-fgrid.lay-carousel .t-fgrid-scroll{overflow-x:auto;scroll-snap-type:x mandatory;padding-bottom:12px;scrollbar-width:thin}
.t-fgrid.lay-carousel .t-fgrid-list{display:flex;gap:24px;width:max-content;min-width:100%}
.t-fgrid.lay-carousel .t-fcard{flex:0 0 min(340px,82vw);scroll-snap-align:start}
.t-fcard[hidden]{display:none}
@media (max-width:860px){.t-fgrid-list{grid-template-columns:repeat(2,minmax(0,1fr))}.t-fcard,.t-fgrid.lay-two .t-fcard{grid-column:span 1}.t-fgrid.lay-bento .t-fcard:nth-child(-n+2){grid-column:span 2}}
@media (max-width:560px){.t-fgrid-list{grid-template-columns:1fr}.t-fcard,.t-fgrid.lay-bento .t-fcard:nth-child(-n+2),.t-fgrid.lay-two .t-fcard{grid-column:1/-1}}

/* Timeline: --prog (0…1) fills the rail; .on lights a step. Without script the rail is full and every step lit. */
.t-tl{padding:96px 0}
.t-tl-head{max-width:760px;margin-bottom:56px}
.t-tl-h{font-size:calc(clamp(32px,4.2vw,58px)*var(--hs,1));line-height:1.04;letter-spacing:-.03em;margin:10px 0 16px}
.t-tl-p{margin:0 0 12px;color:var(--text-2);font-size:clamp(16px,1.4vw,19px);line-height:1.6}
.t-tl-list{--prog:1;list-style:none;margin:0;padding:0 0 0 60px;position:relative;counter-reset:tl;display:grid;gap:80px}
.js .t-tl-list[data-timeline]{--prog:0}
.t-tl-rail{position:absolute;left:17px;top:6px;bottom:6px;width:2px;border-radius:2px;background:var(--border);overflow:hidden}
.t-tl-fill{position:absolute;inset:0;background:linear-gradient(var(--accent),var(--accent-2));transform-origin:top;transform:scaleY(var(--prog))}
.t-tl-step{counter-increment:tl;position:relative;display:grid;grid-template-columns:minmax(0,1fr);gap:40px;align-items:start}
.t-tl-step.has-pic{grid-template-columns:minmax(0,.85fr) minmax(0,1.15fr)}
.t-tl-dot{position:absolute;left:-60px;top:-2px;width:36px;height:36px;border-radius:50%;display:grid;place-items:center;background:var(--bg);border:2px solid var(--border-2);color:var(--text-3);font-size:14px;font-weight:700;transition:background-color .4s ease,border-color .4s ease,color .4s ease,box-shadow .5s ease}
.t-tl-dot::before{content:counter(tl)}
.t-tl-step.on .t-tl-dot,.t-tl-list:not([data-timeline]) .t-tl-dot,html:not(.js) .t-tl-dot{background:var(--accent);border-color:var(--accent);color:var(--accent-ink);box-shadow:0 0 0 6px var(--accent-soft)}
.t-tl-title{margin:2px 0 12px;font-size:calc(clamp(22px,2.2vw,30px)*var(--hs,1));line-height:1.15;letter-spacing:-.02em;font-weight:500}
.t-tl-body p{margin:0 0 12px;color:var(--text-2);font-size:16px;line-height:1.65}
.t-tl-body .t-code-box{margin:18px 0 10px}
.t-tl-body .t-code-box pre{font-size:13px;padding-top:50px}
.t-tl-pic{--pa:0;margin:0;border-radius:calc(var(--container-radius) + 4px);overflow:hidden;border:1px solid var(--border);background:var(--surface);box-shadow:0 40px 90px -40px rgba(0,0,0,.6)}
.t-tl-pic{transform:scale(calc(1 - var(--pa) * .06));will-change:transform}.t-tl-pic img{display:block;width:100%;height:auto}
.t-tl-body,.t-tl-pic{transition:opacity .7s ease,translate .9s cubic-bezier(.16,1,.3,1)}
.js .t-tl-list[data-timeline] .t-tl-step:not(.on) .t-tl-body,.js .t-tl-list[data-timeline] .t-tl-step:not(.on) .t-tl-pic{opacity:.35;translate:0 24px}
@media (max-width:860px){.t-tl-list{padding-left:52px;gap:56px}.t-tl-dot{left:-52px}.t-tl-rail{left:17px}.t-tl-step.has-pic{grid-template-columns:1fr;gap:24px}}
@media (prefers-reduced-motion:reduce){.t-iwt .t-iwt-media,.t-iwt .t-iwt-media img,.t-show .t-show-art,.t-tl-pic,.t-tl-pic img{transform:none!important;animation:none!important}.t-fcard,.t-tl-body,.t-tl-pic,.t-tl-dot{transition:none}.js [data-stagger]:not(.on) .t-fcard{opacity:1;transform:none}.js .t-tl-list[data-timeline]{--prog:1}.js .t-tl-list[data-timeline] .t-tl-step:not(.on) .t-tl-body,.js .t-tl-list[data-timeline] .t-tl-step:not(.on) .t-tl-pic{opacity:1;translate:none}.t-tl-step .t-tl-dot{background:var(--accent);border-color:var(--accent);color:var(--accent-ink)}.t-fcard-pic img{transition:none}}
@media (prefers-reduced-motion:reduce){.t-marquee-track{animation:none;flex-wrap:wrap;justify-content:center;width:auto;gap:14px 0}.t-marquee-track li[aria-hidden]{display:none}.t-marquee{-webkit-mask-image:none;mask-image:none}.t-show-back,.t-show-front,.t-chip{transform:none!important}.t-chip-in{animation:none;transition:none}.js .t-show-art[data-parallax]:not(.on) .t-chip-in{opacity:1;scale:1}}

.t-footer ul{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px}
.t-footer ul a{color:var(--text-2)}.t-footer ul a:hover{color:var(--text)}
.t-footer .t-signup{margin:12px 0 0}
.t-footer-bottom{margin-top:36px;padding-top:20px;border-top:1px solid var(--border);display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;color:var(--text-3);font-size:12px}
.t-footer-bottom a.powered-by{margin:0;color:var(--text-3)}
.t-policies{display:flex;gap:4px 14px;flex-wrap:wrap}.t-policies a{color:var(--text-3)}.t-policies a:hover{color:var(--text)}

@media (max-width:860px){
  .t-section{padding:40px 0}
  .t-logo img{width:var(--logo-w-m)}
  .t-header .t-nav{display:none}
  .t-menu{display:block}
  .t-header .t-wrap{position:relative;height:60px;gap:12px}
  .t-header.center .t-wrap{grid-template-columns:auto 1fr auto}
  .t-header.center .t-menu{grid-column:1;grid-row:1}
  .t-products .p-grid{grid-template-columns:repeat(var(--cols-m,2),minmax(0,1fr))}
  .t-iwt .t-wrap{grid-template-columns:1fr;gap:24px}
  .t-iwt.img-right .t-iwt-media{order:0}
  .t-cols{grid-template-columns:1fr}
  .t-banner.h-small{min-height:240px}.t-banner.h-medium{min-height:360px}.t-banner.h-large{min-height:480px}
  .t-ss.h-small .t-ss-slide{min-height:240px}.t-ss.h-medium .t-ss-slide{min-height:360px}.t-ss.h-large .t-ss-slide{min-height:480px}
  .t-ss-content{padding:48px 20px 56px}.t-ss-arrows{display:none}
  .t-signup{flex-direction:column}.t-signup input{flex:none;width:100%}
  .t-hero{padding:56px 0 48px}
  .t-hero.l-split .t-wrap{grid-template-columns:1fr}
  .t-hero.l-cover{min-height:0;padding:96px 0 56px}
  .t-gallery{padding:48px 0}
  .t-slogans{padding:48px 0}
  .t-slogan-row{overflow-x:auto;scroll-snap-type:x proximity;scrollbar-width:none}
  .t-slogan-pic,.t-slogan-pic.sh-portrait,.t-slogan-pic.sh-square{flex:0 0 auto;height:clamp(220px,62vw,320px);aspect-ratio:var(--r);scroll-snap-align:start}
  .t-tile{height:clamp(260px,70vw,380px)}
  .t-panels{flex-direction:column;height:auto;gap:14px}
  .t-panel,.t-panel.open,.t-panels:not(.live) .t-panel:first-child{flex:none;min-height:300px;transition:none}
  .t-panel-body{position:relative;padding:150px 20px 20px}
  .t-panel-more,.t-panel.open .t-panel-more{max-height:none;opacity:1;margin-top:6px}
  .t-globe{padding:56px 0}
  .t-globe-grid{grid-template-columns:1fr;gap:32px}
  .t-plans{grid-template-columns:1fr}
  .t-header-cta{display:none}
}

/* Theme editor preview: outline the hovered and selected section. */
html.t-editor [data-t-section]{position:relative}
html.t-editor [data-t-section]:hover{outline:2px dashed color-mix(in srgb,#3b82f6 70%,transparent);outline-offset:-2px;cursor:pointer}
html.t-editor [data-t-section].t-selected{outline:2px solid #3b82f6;outline-offset:-2px}
html.t-editor [data-t-block].t-selected{outline:2px solid #60a5fa;outline-offset:2px;border-radius:4px}
/* Language switcher (i18n/routing.ts), added at the end of the page when more than one language is on. */
.market-switch{display:flex;flex-wrap:wrap;justify-content:center;align-items:center;gap:8px;padding:14px 16px 6px;font-size:13px;color:var(--text-2)}
.market-switch select,.market-switch button{font:inherit;color:var(--text);background:var(--surface);border:1px solid var(--border);border-radius:8px;padding:7px 10px;min-height:36px;max-width:100%}
.market-switch button{cursor:pointer}
.lang-switch{display:flex;flex-wrap:wrap;justify-content:center;gap:6px 14px;padding:14px 16px 22px;font-size:13px}
.lang-switch a{color:var(--text-2);text-decoration:none}
.lang-switch a[href]:hover{color:var(--text);text-decoration:underline}
.lang-switch a[aria-current]{color:var(--text);font-weight:600}
`;

/** The latin file of each library font the theme uses: preloaded so text does not wait for the stylesheet to find it. */
export function fontPreloads(theme: Theme): string[] {
  const s = theme.settings as Record<string, string>;
  const ids = [...new Set([s.heading_font, s.body_font])];
  return ids.flatMap((id) => {
    const f = FONT_LIBRARY.find((x) => x.id === id);
    return f && f.subsets.includes('latin') ? [`/fonts/${f.id}/latin.woff2`] : [];
  });
}
