// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Allow-list sanitizer for the "Custom HTML" section. Only the store owner can
 * save this markup (staff saves keep the stored one, see guardCss in
 * routes/admin/theme.tsx), and the page's Content-Security-Policy already
 * blocks inline scripts, but the markup is still cleaned on every render:
 * only known tags and attributes survive, links are limited to safe schemes,
 * images to this site's own paths, style attributes to a short list of
 * properties, and nothing can load or run code. Anything not on the list is
 * dropped (the tag, not its text). Forms are not allowed.
 */
const SVG_TAGS = 'svg g path rect circle ellipse line polyline polygon defs lineargradient radialgradient stop clippath mask title desc'.split(' ');
const TAGS = new Set([
  'div', 'span', 'p', 'a', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'b', 'strong', 'i', 'em', 'small', 'br', 'hr',
  'button', 'pre', 'code', 'blockquote', 'img', 'figure', 'figcaption', 'details', 'summary', 'section', 'article', 'header', 'footer', 'nav',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'dl', 'dt', 'dd', ...SVG_TAGS,
]);
const VOID = new Set(['br', 'hr', 'img', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'stop']);
const ATTRS = new Set([
  'class', 'role', 'title', 'lang', 'dir', 'tabindex', 'hidden', 'open', 'colspan', 'rowspan', 'scope', 'alt', 'width', 'height', 'loading', 'decoding',
  'viewbox', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-opacity', 'fill-opacity', 'opacity', 'fill-rule', 'clip-rule',
  'd', 'x', 'y', 'cx', 'cy', 'r', 'rx', 'ry', 'x1', 'y1', 'x2', 'y2', 'points', 'transform', 'offset', 'stop-opacity', 'gradientunits', 'gradienttransform', 'preserveaspectratio', 'xmlns',
  // Hooks of Bitpify's own scripts (tabs, scrolling row, copy button)
  'data-code-tabs', 'data-code-tab', 'data-code-panel', 'data-copy-code', 'data-fgrid', 'data-fgrid-tag', 'data-fgrid-prev', 'data-fgrid-next', 'data-tag',
]);
const STYLE_PROPS = new Set([
  'color', 'background-color', 'background', 'opacity', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing', 'text-align', 'text-transform', 'text-decoration',
  'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left', 'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'border', 'border-top', 'border-right', 'border-bottom', 'border-left', 'border-color', 'border-width', 'border-style', 'border-radius', 'box-shadow',
  'display', 'flex', 'flex-direction', 'flex-wrap', 'flex-grow', 'flex-shrink', 'flex-basis', 'gap', 'row-gap', 'column-gap', 'align-items', 'justify-content', 'align-self',
  'grid-template-columns', 'grid-column', 'width', 'max-width', 'min-width', 'height', 'max-height', 'min-height', 'white-space', 'overflow-wrap',
  'fill', 'stroke', 'stroke-width', 'animation-delay', 'transition-delay',
]);
const PAINT_ATTRS = new Set(['fill', 'stroke', 'stop-color']);
const PAINT = /^(none|currentcolor|transparent|#[0-9a-f]{3,8}|(rgb|rgba|hsl|hsla)\([0-9 ,.%\/-]{1,40}\)|var\(--[a-z0-9-]{1,30}\)|url\(#[A-Za-z][\w-]{0,30}\)|[a-z]{3,20})$/i;
const STYLE_FN = /^(rgb|rgba|hsl|hsla|calc|clamp|min|max|var|repeat|minmax)$/i;
/** A style attribute keeps only listed properties with plain values: no url(), image-set(), position, z-index or inset. */
function safeStyle(v: string): string {
  const out: string[] = [];
  for (const decl of v.split(';')) {
    const i = decl.indexOf(':');
    if (i < 1) continue;
    const name = decl.slice(0, i).trim().toLowerCase(), val = decl.slice(i + 1).trim();
    if (!(STYLE_PROPS.has(name) || /^--[a-z0-9-]{1,30}$/.test(name)) || !val || val.length > 120) continue;
    if (/[\\<>@{}"'`]|\/\*|\bimportant\b/i.test(val)) continue;
    let ok = true;
    for (const m of val.matchAll(/([a-z-]*)\(/gi)) if (!STYLE_FN.test(m[1]!)) ok = false;
    if (ok && !/(^|[^a-z-])(url|image-set|src|expression|attr|env)\b/i.test(val)) out.push(`${name}:${val}`);
  }
  return out.join(';');
}
const esc = (s: string) => s.replace(/&(?!#?\w+;)/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Characters that make a browser read a path as another host: a backslash, or an entity that decodes to a slash or colon. */
const SNEAKY = /\\|&(#|sol;|bsol;|colon;|tab;|newline;)/i;
function safeHref(v: string): string | null {
  const t = v.trim();
  if (/[\u0000-\u001f\u007f\s]/.test(t) || SNEAKY.test(t)) return null;
  return /^(\/(?!\/)|#|mailto:[^\s@]+@[^\s@]+$|https:\/\/[^\s/])/i.test(t) ? t : null;
}
function safeSrc(v: string): string | null {
  const t = v.trim();
  return /^\/(?!\/)[A-Za-z0-9._~\/%@+-]*$/.test(t) ? t : null;
}
function safeId(v: string): string | null {
  return /^h-[a-z0-9-]{1,40}$/.test(v) ? v : null;
}

const TAG_RE = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:\s+[^\s"'<>\/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'<>=`]+))?)*)\s*(\/?)>/g;
const ATTR_RE = /([^\s"'<>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>=`]+)))?/g;

export function sanitizeHtml(input: unknown, max = 30_000): string {
  let src = typeof input === 'string' ? input.slice(0, max) : '';
  // Comments, doctype and CDATA go first, so nothing hides inside them.
  src = src.replace(/<!--[\s\S]*?(-->|$)/g, '').replace(/<![^>]*>/g, '').replace(/<\?[^>]*>/g, '');
  // The text and markup of script, style and similar elements are removed whole.
  src = src.replace(/<(script|style|iframe|object|template|noscript|textarea|select|form|math|foreignobject)(?![\w-])[\s\S]*?(<\/\1\s*>|$)/gi, '');
  // Elements with no closing tag are dropped alone, so the rest of the section stays.
  src = src.replace(/<(embed|input|link|meta|base)(?![\w-])[^>]*>/gi, '');
  const stack: string[] = [];
  let out = '', last = 0, m: RegExpExecArray | null;
  TAG_RE.lastIndex = 0;
  const text = (s: string) => s.replace(/</g, '&lt;').replace(/>/g, '&gt;');
  while ((m = TAG_RE.exec(src))) {
    out += text(src.slice(last, m.index));
    last = m.index + m[0].length;
    const closing = m[1] === '/', name = m[2]!.toLowerCase();
    if (!TAGS.has(name)) continue;
    if (closing) {
      const at = stack.lastIndexOf(name);
      if (at < 0) continue;
      while (stack.length > at) out += `</${stack.pop()}>`;
      continue;
    }
    let attrs = '';
    ATTR_RE.lastIndex = 0;
    let a: RegExpExecArray | null;
    while ((a = ATTR_RE.exec(m[3] || ''))) {
      const k = a[1]!.toLowerCase();
      const raw = (a[2] ?? a[3] ?? a[4] ?? '').trim();
      if (k.startsWith('on')) continue;
      if (k === 'href') {
        if (name !== 'a') continue;
        const h = safeHref(raw);
        if (h) attrs += ` href="${esc(h)}"`;
      } else if (k === 'src') {
        if (name !== 'img') continue;
        const s = safeSrc(raw);
        if (s) attrs += ` src="${esc(s)}"`;
      } else if (k === 'style') {
        const st = raw.length <= 500 ? safeStyle(raw) : '';
        if (st) attrs += ` style="${esc(st)}"`;
      } else if (k === 'id') {
        const id = safeId(raw);
        if (id) attrs += ` id="${id}"`;
      } else if (k === 'type') {
        if (name === 'button') attrs += ' type="button"';
      } else if (k.startsWith('aria-') && /^aria-[a-z-]+$/.test(k)) {
        attrs += ` ${k}="${esc(raw)}"`;
      } else if (PAINT_ATTRS.has(k)) {
        if (PAINT.test(raw)) attrs += ` ${k}="${esc(raw)}"`;
      } else if (ATTRS.has(k)) {
        attrs += k === 'viewbox' ? ` viewBox="${esc(raw)}"` : ` ${k}="${esc(raw)}"`;
      }
    }
    if (name === 'a' && /href=/.test(attrs) && /href="https:/.test(attrs)) attrs += ' rel="noopener noreferrer"';
    if (name === 'button' && !/ type=/.test(attrs)) attrs += ' type="button"';
    out += `<${name}${attrs}${VOID.has(name) ? ' /' : ''}>`;
    if (!VOID.has(name) && !m[4]) stack.push(name);
    else if (!VOID.has(name) && m[4]) out += `</${name}>`;
  }
  out += text(src.slice(last));
  while (stack.length) out += `</${stack.pop()}>`;
  return out;
}
