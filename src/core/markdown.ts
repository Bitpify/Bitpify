// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * A small, safe Markdown subset for pages, blog posts and policies.
 *
 * Blocks: # / ## / ### headings (rendered h2–h4, the page title is the h1),
 * paragraphs (a single line break stays a line break), - or * lists, 1. lists,
 * > quotes, --- rules, ``` code blocks, and an image alone on its line.
 * Inline: **bold**, *italic* or _italic_, `code`, [links](/path).
 *
 * There is no raw HTML: every character of the source is escaped. Links may
 * point to /paths, #anchors, http(s) and mailto. Images must be this shop's
 * own (/media/… or a media: reference), so posts can't load third-party
 * trackers.
 */

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ESC[c]);

/** A safe href, or null. */
export function safeHref(url: string): string | null {
  const u = url.trim();
  if (/^\/(?!\/)[^\s]*$/.test(u) || /^#[\w-]*$/.test(u)) return u;
  if (/^https?:\/\/[^\s/$.?#][^\s]*$/i.test(u)) return u;
  if (/^mailto:[^\s@]+@[^\s@]+$/i.test(u)) return u;
  return null;
}

/** A same-shop image URL, or null. */
export function safeImage(url: string): string | null {
  const u = url.trim();
  const m = /^media:([a-z0-9/_.-]+)$/i.exec(u);
  if (m && !m[1].includes('..')) return `/media/${m[1]}`;
  if (/^\/media\/[a-z0-9/_.-]+$/i.test(u) && !u.includes('..')) return u;
  return null;
}

// Strip tags and entities until nothing changes, so a fragment such as
// "<<b>b>" cannot reassemble into a tag after one pass.
function stripMarkup(s: string): string {
  let prev: string;
  do {
    prev = s;
    s = s.replace(/<[^>]*>/g, '').replace(/&[a-z#0-9]+;/g, '');
  } while (s !== prev);
  return s.replace(/[<>&]/g, '');
}

const slug = (s: string) => stripMarkup(s.toLowerCase()).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);

function emphasis(escaped: string): string {
  return escaped
    .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^\w*])\*(?=\S)([^*]*?\S)\*(?!\w)/g, '$1<em>$2</em>')
    .replace(/(^|[^\w])_(?=\S)([^_]*?\S)_(?!\w)/g, '$1<em>$2</em>');
}

/** Inline Markdown → HTML. `links` false renders link text only (inside a link). */
export function inline(src: string, links = true): string {
  let out = '';
  let rest = src;
  const re = /`([^`\n]+)`|(!?)\[([^\]\n]*)\]\(([^)\s]+)\)/;
  for (let m = re.exec(rest); m; m = re.exec(rest)) {
    out += emphasis(escapeHtml(rest.slice(0, m.index)));
    if (m[1] !== undefined) out += `<code>${escapeHtml(m[1])}</code>`;
    else if (m[2] === '!') {
      const img = safeImage(m[4]);
      out += img ? `<img src="${escapeHtml(img)}" alt="${escapeHtml(m[3])}" loading="lazy">` : escapeHtml(m[3]);
    } else {
      const href = links ? safeHref(m[4]) : null;
      const text = inline(m[3], false);
      out += href ? `<a href="${escapeHtml(href)}"${/^https?:/i.test(href) ? ' rel="noopener nofollow"' : ''}>${text}</a>` : text;
    }
    rest = rest.slice(m.index + m[0].length);
  }
  return out + emphasis(escapeHtml(rest));
}

/** Markdown → HTML (a safe subset; see the top of this file). */
export function renderMarkdown(src: string): string {
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  const html: string[] = [];
  const ids = new Set<string>();
  let i = 0;
  const isBlockStart = (l: string) => /^(#{1,3})\s|^\s*([-*]|\d+[.)])\s+|^>\s?|^(-{3,}|\*{3,})\s*$|^```/.test(l);
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    let m: RegExpExecArray | null;
    if ((m = /^(#{1,3})\s+(.*?)\s*#*\s*$/.exec(line))) {
      const level = m[1].length + 1;
      const content = inline(m[2]);
      let id = slug(content) || 'section';
      for (let n = 2; ids.has(id); n++) id = `${slug(content) || 'section'}-${n}`;
      ids.add(id);
      html.push(`<h${level} id="${id}">${content}</h${level}>`);
      i++;
    } else if (/^```/.test(line)) {
      const body: string[] = [];
      for (i++; i < lines.length && !/^```/.test(lines[i]); i++) body.push(lines[i]);
      i++;
      html.push(`<pre><code>${escapeHtml(body.join('\n'))}</code></pre>`);
    } else if (/^(-{3,}|\*{3,})\s*$/.test(line)) {
      html.push('<hr>');
      i++;
    } else if (/^>\s?/.test(line)) {
      const body: string[] = [];
      for (; i < lines.length && /^>\s?/.test(lines[i]); i++) body.push(lines[i].replace(/^>\s?/, ''));
      html.push(`<blockquote>${renderMarkdown(body.join('\n'))}</blockquote>`);
    } else if ((m = /^\s*([-*]|\d+[.)])\s+/.exec(line))) {
      const ordered = /\d/.test(m[1]);
      const itemRe = ordered ? /^\s*\d+[.)]\s+(.*)$/ : /^\s*[-*]\s+(.*)$/;
      const items: string[] = [];
      for (; i < lines.length; i++) {
        const im = itemRe.exec(lines[i]);
        if (im) items.push(im[1]);
        else if (lines[i].trim() && /^\s{2,}\S/.test(lines[i]) && items.length) items[items.length - 1] += '\n' + lines[i].trim();
        else break;
      }
      const tag = ordered ? 'ol' : 'ul';
      html.push(`<${tag}>${items.map((x) => `<li>${inline(x).replace(/\n/g, '<br>')}</li>`).join('')}</${tag}>`);
    } else if ((m = /^!\[([^\]\n]*)\]\(([^)\s]+)\)\s*$/.exec(line)) && safeImage(m[2])) {
      html.push(`<figure><img src="${escapeHtml(safeImage(m[2])!)}" alt="${escapeHtml(m[1])}" loading="lazy">${m[1] ? `<figcaption>${escapeHtml(m[1])}</figcaption>` : ''}</figure>`);
      i++;
    } else {
      const body: string[] = [];
      for (; i < lines.length && lines[i].trim() && (!body.length || !isBlockStart(lines[i])); i++) body.push(lines[i]);
      html.push(`<p>${body.map((x) => inline(x.trim())).join('<br>')}</p>`);
    }
  }
  return html.join('\n');
}

/** Plain text of some Markdown (for excerpts and meta descriptions). */
export function plainText(src: string, max = 300): string {
  const text = src
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+|^>\s?|^\s*([-*]|\d+[.)])\s+/gm, '')
    .replace(/[*_`]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  return (/\s/.test(text[max - 1]) ? cut : cut.replace(/\s+\S*$/, '')).trimEnd() + '…';
}
