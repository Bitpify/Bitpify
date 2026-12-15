// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Allow-list sanitizer for the "Custom HTML" section. Only the store owner can
 * write this markup, and the page's Content-Security-Policy already blocks
 * inline scripts, but the markup is still cleaned on every render: only known
 * tags and attributes survive, links are limited to safe schemes, and nothing
 * can load or run code. Anything not on the list is dropped (the tag, not its
 * text). Forms are not allowed.
 */
const SVG_TAGS = 'svg g path rect circle ellipse line polyline polygon defs lineargradient radialgradient stop clippath mask title desc'.split(' ');
const TAGS = new Set([
  'div', 'span', 'p', 'a', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'b', 'strong', 'i', 'em', 'small', 'br', 'hr',
  'button', 'pre', 'code', 'blockquote', 'img', 'figure', 'figcaption', 'details', 'summary', 'section', 'article', 'header', 'footer', 'nav',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'dl', 'dt', 'dd', ...SVG_TAGS,
]);
const VOID = new Set(['br', 'hr', 'img', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'stop']);
const ATTRS = new Set([
  'class', 'id', 'role', 'title', 'lang', 'dir', 'tabindex', 'hidden', 'open', 'colspan', 'rowspan', 'scope', 'alt', 'width', 'height', 'loading', 'decoding',
  'viewbox', 'fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-opacity', 'fill-opacity', 'opacity', 'fill-rule', 'clip-rule',
  'd', 'x', 'y', 'cx', 'cy', 'r', 'rx', 'ry', 'x1', 'y1', 'x2', 'y2', 'points', 'transform', 'offset', 'stop-color', 'stop-opacity', 'gradientunits', 'gradienttransform', 'preserveaspectratio', 'xmlns',
  // Hooks of Bitpify's own scripts (tabs, scrolling row, copy button)
  'data-code-tabs', 'data-code-tab', 'data-code-panel', 'data-copy-code', 'data-fgrid', 'data-fgrid-tag', 'data-fgrid-prev', 'data-fgrid-next', 'data-tag',
]);
const BAD_STYLE = /url\s*\(|expression|@import|behavior|-moz-binding|javascript:|[<>\\]/i;
const esc = (s: string) => s.replace(/&(?!#?\w+;)/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function safeHref(v: string): string | null {
  const t = v.trim();
  if (/^(\/(?!\/)|#|mailto:|https:\/\/)/i.test(t) && !/[\u0000-\u001f\s]/.test(t.replace(/ /g, ''))) return t;
  return null;
}
function safeSrc(v: string): string | null {
  const t = v.trim();
  return /^\/(?!\/)[^\s"'<>]*$/.test(t) ? t : null;
}

const TAG_RE = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:\s+[^\s"'<>\/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'<>=`]+))?)*)\s*(\/?)>/g;
const ATTR_RE = /([^\s"'<>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>=`]+)))?/g;

export function sanitizeHtml(input: unknown, max = 30_000): string {
  let src = typeof input === 'string' ? input.slice(0, max) : '';
  // Comments, doctype and CDATA go first, so nothing hides inside them.
  src = src.replace(/<!--[\s\S]*?(-->|$)/g, '').replace(/<![^>]*>/g, '').replace(/<\?[^>]*>/g, '');
  // The text and markup of script, style and similar elements are removed whole.
  src = src.replace(/<(script|style|iframe|object|embed|template|noscript|textarea|select|form|input|link|meta|base|math|foreignobject)\b[\s\S]*?(<\/\1\s*>|$)/gi, '');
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
        if (raw && !BAD_STYLE.test(raw) && raw.length <= 500) attrs += ` style="${esc(raw)}"`;
      } else if (k === 'type') {
        if (name === 'button') attrs += ' type="button"';
      } else if (k.startsWith('aria-') && /^aria-[a-z-]+$/.test(k)) {
        attrs += ` ${k}="${esc(raw)}"`;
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
