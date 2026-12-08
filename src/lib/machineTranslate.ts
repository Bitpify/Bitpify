// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Machine translation of the shop's own content (docs/i18n.md, "Machine translation"). Off until the owner saves a
 * Google Cloud Translation API key in Settings → Notifications & integrations (lib/secrets.ts).
 *
 * - Only shop content is ever sent: product, collection, page, blog, post and policy text. Never customer data,
 *   orders or emails.
 * - The provider sits behind `Translator`, so another one (DeepL) can be added without touching the callers.
 * - Markdown survives the trip: line breaks with their indentation, code, link targets, bare addresses and HTML tags
 *   are swapped for markers Google leaves alone (`translate="no"`), and put back afterwards.
 * - The key goes in a header, never in the address, and no error message carries it.
 */
import type { Lang } from '../i18n/languages.ts';

export interface Translator {
  /** Shown on buttons: "Translate with Google". */
  name: string;
  /** US dollars per million characters sent, after the monthly free allowance. */
  usdPerMillion: number;
  /** Characters a month that cost nothing. */
  freePerMonth: number;
  /** `texts` translated from `from` into `to`, in the same order. Throws a `TranslateError` on failure. */
  translate(texts: readonly string[], from: Lang, to: Lang): Promise<string[]>;
}

/**
 * A failure the admin can show as it is: never holds the key or the text sent. `billedChars` is how many of the source
 * characters went out in requests Google had already answered before the failure (a long text takes several requests):
 * those are billed, so the budget keeps counting them.
 */
export class TranslateError extends Error {
  readonly billedChars: number;
  constructor(message: string, billedChars = 0) { super(message); this.billedChars = billedChars; }
}

type Fetch = (input: string, init: RequestInit) => Promise<Response>;

/** The translator for this shop's saved key, or null when none is set. */
export function translatorFor(env: { GOOGLE_TRANSLATE_API_KEY?: string }, fetchFn?: Fetch): Translator | null {
  const key = env.GOOGLE_TRANSLATE_API_KEY;
  return key ? googleTranslator(key, fetchFn) : null;
}

// ── Google Cloud Translation, Basic (v2) ────────────────────────────────

export const GOOGLE_ENDPOINT = 'https://translation.googleapis.com/language/translate/v2';

/** Google's code for each language. Portuguese is European Portuguese (pt-PT), like the shop's own catalogue. */
const GOOGLE_CODE: Record<Lang, string> = { en: 'en', fr: 'fr', de: 'de', es: 'es', pt: 'pt-PT', it: 'it', uk: 'uk' };

/** Per request: Google takes at most 128 strings; long requests are slow and are best kept small. */
const MAX_SEGMENTS = 100;
const MAX_REQUEST_CHARS = 20_000;
/** One segment: a long text is cut at paragraph, line or sentence ends into pieces of at most this many characters. */
export const MAX_SEGMENT_CHARS = 4_500;

export function googleTranslator(key: string, fetchFn: Fetch = (u, i) => fetch(u, i)): Translator {
  async function call(q: string[], from: Lang, to: Lang): Promise<string[]> {
    let res: Response;
    try {
      res = await fetchFn(GOOGLE_ENDPOINT, {
        method: 'POST',
        headers: { 'content-type': 'application/json; charset=utf-8', 'x-goog-api-key': key },
        body: JSON.stringify({ q, source: GOOGLE_CODE[from], target: GOOGLE_CODE[to], format: 'html' }),
      });
    } catch { throw new TranslateError('Google could not be reached. Try again in a minute.'); }
    const body = await res.json().catch(() => null) as { data?: { translations?: { translatedText?: unknown }[] }; error?: { message?: unknown } } | null;
    if (!res.ok) {
      const said = typeof body?.error?.message === 'string' ? body.error.message.split(key).join('…').slice(0, 200) : '';
      const why = res.status === 400 || res.status === 403
        ? 'Google refused the key. Check that the Cloud Translation API is enabled for its project and that the key may use it.'
        : res.status === 429 ? 'Google\'s quota for this key is used up for now.' : `Google answered ${res.status}.`;
      throw new TranslateError(said ? `${why} (${said})` : why);
    }
    const out = body?.data?.translations?.map((t) => t.translatedText);
    if (!out || out.length !== q.length || out.some((t) => typeof t !== 'string')) throw new TranslateError('Google sent back an answer Bitpify could not read.');
    return out as string[];
  }

  return {
    name: 'Google',
    usdPerMillion: 20,
    freePerMonth: 500_000,
    async translate(texts, from, to) {
      // Each text → segments → protected HTML; requests carry whole segments only.
      const plans = texts.map((t) => splitText(t).map((s) => ({ ...protect(s), source: s.length })));
      const flat = plans.flat();
      const done: string[] = [];
      let billed = 0;
      for (let i = 0; i < flat.length;) {
        const batch: string[] = [];
        let chars = 0;
        let source = 0;
        while (i < flat.length && batch.length < MAX_SEGMENTS && (!batch.length || chars + flat[i].html.length <= MAX_REQUEST_CHARS)) {
          chars += flat[i].html.length;
          source += flat[i].source;
          batch.push(flat[i++].html);
        }
        try { done.push(...await call(batch, from, to)); }
        catch (e) { throw new TranslateError(e instanceof Error ? e.message : 'Machine translation failed.', billed); }
        billed += source;
      }
      let k = 0;
      return plans.map((segs) => segs.map((seg) => restore(done[k++], seg.kept)).join(''));
    },
  };
}

// ── Text handling ───────────────────────────────────────────────────────

/** Characters a text costs: Google charges what it is sent, so this is the source text's length. */
export const charCount = (texts: readonly string[]) => texts.reduce((n, t) => n + t.length, 0);

/** The text cut into pieces of at most MAX_SEGMENT_CHARS, at the largest boundary that fits. Joined, they are the text. */
export function splitText(text: string, max = MAX_SEGMENT_CHARS): string[] {
  if (text.length <= max) return [text];
  for (const sep of [/(\n{2,})/, /(\n)/, /(?<=[.!?。])(\s+)/, /(\s+)/]) {
    const parts = text.split(sep);
    if (parts.length < 2) continue;
    const out: string[] = [];
    let cur = '';
    for (const p of parts) {
      if (cur && cur.length + p.length > max) { out.push(cur); cur = ''; }
      cur += p;
    }
    if (cur) out.push(cur);
    if (out.length > 1) return out.flatMap((x) => splitText(x, max));
  }
  // One unbroken run longer than the limit: cut by code point.
  const out: string[] = [];
  let cur = '';
  for (const ch of text) { if (cur.length + ch.length > max) { out.push(cur); cur = ''; } cur += ch; }
  return cur ? [...out, cur] : out;
}

/**
 * What Google must not touch, in the order tried: fenced code, inline code, Markdown link and image targets, bare
 * addresses, HTML tags and entities, and every line break with the next line's indentation.
 */
const KEEP = /```[\s\S]*?```|`[^`\n]+`|\]\([^)\s]*(?:\s+"[^"]*")?\)|\bhttps?:\/\/[^\s<>()]+|<\/?[A-Za-z][^<>]*>|&[#A-Za-z0-9]+;|\n[ \t]*/g;

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const unesc = (s: string) => s.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (m, e: string) => {
  if (e[0] === '#') {
    const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
  }
  return ENTITIES[e.toLowerCase()] ?? m;
});

/** A kept part, with the spaces and tabs the original had on each side of it. */
export type Kept = { s: string; pre: string; post: string };

/** `text` as HTML for Google, with each kept part replaced by a numbered marker it leaves alone. */
export function protect(text: string): { html: string; kept: Kept[] } {
  const kept: Kept[] = [];
  let html = '';
  let last = 0;
  for (const m of text.matchAll(KEEP)) {
    const end = m.index! + m[0].length;
    html += esc(text.slice(last, m.index));
    html += `<span translate="no">${kept.length}</span>`;
    kept.push({ s: m[0], pre: /[ \t]*$/.exec(text.slice(last, m.index))![0], post: /^[ \t]*/.exec(text.slice(end))![0] });
    last = end;
  }
  return { html: html + esc(text.slice(last)), kept };
}

/**
 * Google's HTML back to text, with the kept parts put back. Google adds or drops spaces around markers, so the spaces
 * on each side of a kept part are the original's.
 */
export function restore(html: string, kept: readonly Kept[]): string {
  const parts: string[] = [];
  let last = 0;
  for (const m of html.matchAll(/[ \t]*<span translate=["']?no["']?>\s*(\d+)\s*<\/span>[ \t]*/g)) {
    parts.push(unesc(html.slice(last, m.index)));
    const k = kept[Number(m[1])];
    parts.push(k ? `${k.pre}${k.s}${k.post}` : unesc(m[0]));
    last = m.index! + m[0].length;
  }
  parts.push(unesc(html.slice(last)));
  return parts.join('');
}
