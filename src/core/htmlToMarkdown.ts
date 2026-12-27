// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * HTML from an imported file → the Markdown subset of core/markdown.ts, which is all the shop ever renders (and it
 * escapes every character), so nothing from the file reaches a page as markup. Scripts, styles, frames, forms and
 * pictures are left out; links keep only addresses `safeHref` accepts. One pass over the text, no regular
 * expression that can backtrack across tags.
 */
import { safeHref } from './markdown.ts';

export type Converted = { markdown: string; droppedImages: number; droppedActive: boolean };

const MAX_INPUT = 100_000;
const SKIP = new Set(['script', 'style', 'iframe', 'object', 'embed', 'noscript', 'template', 'svg', 'math', 'head', 'title', 'textarea', 'select', 'video', 'audio', 'canvas']);
const BLOCK = new Set(['p', 'div', 'section', 'article', 'header', 'footer', 'table', 'tr', 'figure', 'figcaption', 'ul', 'ol', 'dl', 'dt', 'dd', 'main', 'aside', 'nav', 'center']);
const WRAP = new Set(['strong', 'b', 'em', 'i', 'a', 'li', 'blockquote', 'pre', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', copy: '©', reg: '®', trade: '™', euro: '€', pound: '£', deg: '°', times: '×', bull: '•', middot: '·' };

export const decodeEntities = (s: string) => s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (m, e: string) => {
  if (e[0] !== '#') return NAMED[e.toLowerCase()] ?? m;
  const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return n > 0 && n <= 0x10ffff && (n < 0xd800 || n > 0xdfff) ? String.fromCodePoint(n) : '';
});

type Token = { text: string } | { tag: string; close: boolean; attrs: string };

/** Text and tags. A "<" that doesn't start a tag is text; a tag or comment that never ends drops the rest. */
function* tokens(s: string): Generator<Token> {
  let i = 0;
  let text = '';
  while (i < s.length) {
    if (s[i] !== '<' || !/[a-zA-Z/!?]/.test(s[i + 1] ?? '')) { text += s[i++]; continue; }
    if (text) { yield { text }; text = ''; }
    if (s.startsWith('<!--', i)) { const end = s.indexOf('-->', i + 4); i = end < 0 ? s.length : end + 3; continue; }
    let j = i + 1;
    let quote = '';
    for (; j < s.length; j++) {
      const ch = s[j];
      if (quote) { if (ch === quote) quote = ''; }
      else if ((ch === '"' || ch === "'") && s[j - 1] === '=') quote = ch;
      else if (ch === '>') break;
    }
    if (j >= s.length) return;
    const m = /^(\/?)([a-zA-Z][a-zA-Z0-9-]*)/.exec(s.slice(i + 1, i + 40));
    if (m) yield { tag: m[2].toLowerCase(), close: m[1] === '/', attrs: s.slice(i + 1 + m[0].length, j) };
    i = j + 1;
  }
  if (text) yield { text };
}

const hrefOf = (attrs: string): string | null => {
  const m = /(?:^|\s)href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(attrs);
  const url = m ? safeHref(decodeEntities(m[1] ?? m[2] ?? m[3] ?? '')) : null;
  return url && !/[()\s]/.test(url) ? url : null;
};

export function htmlToMarkdown(input: string): Converted {
  const src = input.slice(0, MAX_INPUT).replace(/\r\n?/g, '\n');
  const out: Converted = { markdown: '', droppedImages: 0, droppedActive: false };
  // Plain text (no tags at all): keep its line breaks.
  if (!/<[a-zA-Z/!]/.test(src)) { out.markdown = decodeEntities(src).trim(); return out; }

  const stack: { tag: string; attrs: string; buf: string }[] = [{ tag: '', attrs: '', buf: '' }];
  const lists: { ordered: boolean; n: number }[] = [];
  let skipping = '';
  const top = () => stack[stack.length - 1];
  const add = (s: string) => { top().buf += s; };
  const block = () => add('\n\n');

  const close = () => {
    const f = stack.pop()!;
    const t = f.buf.replace(/[ \t]+\n/g, '\n').trim();
    if (f.tag === 'pre') { if (t) add(`\n\n\`\`\`\n${t}\n\`\`\`\n\n`); return; }
    if (!t) return;
    const lead = /^\s/.test(f.buf) ? ' ' : '';
    const tail = /\s$/.test(f.buf) ? ' ' : '';
    const oneLine = t.replace(/\s*\n\s*/g, ' ');
    if (f.tag === 'strong' || f.tag === 'b') add(`${lead}**${oneLine}**${tail}`);
    else if (f.tag === 'em' || f.tag === 'i') add(`${lead}_${oneLine}_${tail}`);
    else if (f.tag === 'a') { const href = hrefOf(f.attrs); add(href ? `${lead}[${oneLine.replace(/[[\]]/g, '')}](${href})${tail}` : `${lead}${oneLine}${tail}`); }
    else if (f.tag === 'li') {
      const l = lists[lists.length - 1];
      add(`\n${l?.ordered ? `${++l.n}.` : '-'} ${t.replace(/\n{2,}/g, '\n').replace(/\n/g, '\n  ')}`);
    } else if (f.tag === 'blockquote') add(`\n\n${t.split('\n').map((x) => `> ${x}`).join('\n')}\n\n`);
    else add(`\n\n${'#'.repeat(Math.min(3, Number(f.tag[1])))} ${oneLine}\n\n`);
  };

  for (const tk of tokens(src)) {
    if (skipping) { if ('tag' in tk && tk.close && tk.tag === skipping) skipping = ''; continue; }
    if ('text' in tk) {
      const t = decodeEntities(tk.text);
      if (stack.some((f) => f.tag === 'pre')) { add(t); continue; }
      const flat = t.replace(/\s+/g, ' ');
      add(flat.startsWith(' ') && /(^|\s)$/.test(top().buf) ? flat.slice(1) : flat);
      continue;
    }
    const { tag } = tk;
    if (SKIP.has(tag)) { out.droppedActive = true; if (!tk.close && !tk.attrs.endsWith('/') && tag !== 'embed') skipping = tag; continue; }
    if (tag === 'br') add('\n');
    else if (tag === 'hr') add('\n\n---\n\n');
    else if (tag === 'img') out.droppedImages++;
    else if (tag === 'td' || tag === 'th') { if (tk.close) add(' '); }
    else if (WRAP.has(tag)) {
      if (!tk.close) { if (stack.length < 40) stack.push({ tag, attrs: tk.attrs, buf: '' }); }
      else if (stack.some((f) => f.tag === tag)) { while (top().tag !== tag) close(); close(); }
    } else if (BLOCK.has(tag)) {
      if (tag === 'ul' || tag === 'ol') { if (tk.close) lists.pop(); else if (lists.length < 10) lists.push({ ordered: tag === 'ol', n: 0 }); }
      block();
    }
  }
  while (stack.length > 1) close();
  out.markdown = stack[0].buf.replace(/[ \t]+\n/g, '\n').replace(/\n[ \t]+(?=\n)/g, '\n').replace(/\n{3,}/g, '\n\n').replace(/(\n\n)[ \t]+/g, '$1').trim();
  return out;
}
