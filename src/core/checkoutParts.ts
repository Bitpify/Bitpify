// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * What a shop adds to its checkout (docs/checkout-blocks.md): blocks on the page (a text, a question, a tick box) and
 * rules (stop the order with a message, hide a delivery option), each for every order or only for some. The owner makes
 * them in the admin; an app or a program of the owner's sends them over the admin API. Either way they are only declared:
 * nobody's code runs in checkout and nobody's server is asked while a buyer waits. Pure; lib/checkoutParts.ts loads them.
 */
import { countryName } from './countries.ts';
import { hasWords, type TextDef } from './textTranslations.ts';

export const BLOCKS = { text: 'Text', question: 'Question', tick: 'Tick box' } as const;
export const RULES = { stop: 'Stop the order', hide: 'Hide a delivery option' } as const;
export type PartKind = keyof typeof BLOCKS | keyof typeof RULES;
export const isKind = (v: unknown): v is PartKind => typeof v === 'string' && (Object.hasOwn(BLOCKS, v) || Object.hasOwn(RULES, v));
export const isRule = (k: PartKind): k is keyof typeof RULES => Object.hasOwn(RULES, k);

export const PLACES = { top: 'Above the details', details: 'Below the note', delivery: 'Below the delivery options', send: 'With the ticks before sending', summary: 'Under the total' } as const;
export type Place = keyof typeof PLACES;
export const INPUTS = { line: 'A line of text', long: 'Several lines', choice: 'A choice from a list', date: 'A date' } as const;
export type Input = keyof typeof INPUTS;
export const WAYS = { ship: 'Shipped to an address', local: 'Local delivery', pickup: 'Pickup', locker: 'Locker or parcel shop', digital: 'Nothing to ship (downloads only)' } as const;
export type Way = keyof typeof WAYS;

/** Every one that is set has to hold. What can't be known yet (no country picked) does not hold. */
export type PartIf = {
  countries?: string[]; /** Everywhere but there. */ except?: true;
  /** How a postal code starts, without spaces: "10", "SW1". */
  postal?: string[];
  /** Items: these products, or any in these collections or with these tags. */
  products?: string[]; collections?: string[]; tags?: string[]; /** All of the cart is of them, not only some. */ only?: true;
  /** Units: of those items, or of everything when none are named. */
  minQty?: number; maxQty?: number;
  /** Cents, the items after discounts, without delivery. */
  min?: number; max?: number;
  delivery?: Way[];
  company?: 'yes' | 'no'; /** Signed in with a confirmed email. */ account?: 'yes' | 'no';
};
export type PartContent = {
  /** For staff only: what a rule is called. */ name?: string;
  place?: Place;
  /** text: Markdown. */ text?: string; notice?: true;
  /** question and tick. A tick's may have links. */ label?: string; help?: string; input?: Input; choices?: string[]; required?: true;
  /** stop */ message?: string;
  /** hide: these rates, or every one that delivers in these ways. */ rates?: number[]; ways?: Way[];
};
export type Part = { id: number; appId: string | null; ext: string | null; kind: PartKind; content: PartContent; if: PartIf; position: number; enabled: boolean; /** When it last changed. */ rev: number; /** What its app wants it to say now, waiting for an owner's yes. Until then the one above goes on, when it is on. A rule waits as a whole, with when it applies. */ pending: { content: PartContent; if?: PartIf } | null };
export type PartDraft = Pick<Part, 'kind' | 'content' | 'if'>;

export const PART_LIMITS = { all: 60, perProgram: 20, name: 60, text: 1500, label: 200, help: 200, message: 300, choices: 30, choice: 80, line: 200, long: 1000, list: 100, tags: 20, postal: 50 } as const;

// ── When ────────────────────────────────────────────────────────────────

export type CheckoutFacts = {
  country: string | null; postal: string | null; way: Way | null; goodsCents: number; company: boolean; account: boolean;
  lines: readonly { slug: string; quantity: number; tags: readonly string[]; collections: readonly string[] }[];
};
const plainPostal = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

export function holds(x: PartIf, f: CheckoutFacts): boolean {
  if (x.countries?.length && (f.country === null || x.countries.includes(f.country) === !!x.except)) return false;
  if (x.postal?.length && (!f.postal || !x.postal.some((p) => plainPostal(f.postal!).startsWith(p)))) return false;
  const named = !!(x.products?.length || x.collections?.length || x.tags?.length);
  const hits = named ? f.lines.filter((l) => x.products?.includes(l.slug) || x.collections?.some((c) => l.collections.includes(c)) || x.tags?.some((t) => l.tags.includes(t))) : f.lines;
  if (named && (!hits.length || (x.only && hits.length < f.lines.length))) return false;
  const units = hits.reduce((n, l) => n + l.quantity, 0);
  return (x.minQty === undefined || units >= x.minQty) && (x.maxQty === undefined || units <= x.maxQty)
    && (x.min === undefined || f.goodsCents >= x.min) && (x.max === undefined || f.goodsCents <= x.max)
    && (!x.delivery?.length || (f.way !== null && x.delivery.includes(f.way)))
    && (x.company === undefined || f.company === (x.company === 'yes')) && (x.account === undefined || f.account === (x.account === 'yes'));
}

type Rate = { id: number; kind: 'ship' | 'pickup' | 'locker'; local?: unknown };
export const wayOf = (r: Rate): Way => (r.local ? 'local' : r.kind);
/** The delivery options that are left. Rules that hide have no condition on the delivery, so its choice does not matter here. */
export const leftOf = <T extends Rate>(parts: readonly Part[], f: Omit<CheckoutFacts, 'way'>, rates: readonly T[]): T[] => {
  const hides = parts.filter((p) => p.kind === 'hide' && holds(p.if, { ...f, way: null }));
  return hides.length ? rates.filter((r) => !hides.some((p) => p.content.rates?.includes(r.id) || p.content.ways?.includes(wayOf(r)))) : [...rates];
};
export const NOTHING_LEFT = 'No delivery option is offered for this order. Email us and we’ll look for one.';

/** The blocks this order sees, and why it can't be sent. */
export const outcomeOf = (parts: readonly Part[], f: CheckoutFacts): { blocks: Part[]; stops: string[] } => {
  const on = parts.filter((p) => p.kind !== 'hide' && holds(p.if, f));
  return { blocks: on.filter((p) => p.kind !== 'stop'), stops: [...new Set(on.filter((p) => p.kind === 'stop').map((p) => p.content.message ?? ''))].filter(Boolean) };
};

/** With the delivery known: a pickup, a locker and a download have no address, so no postal code. */
export const withWay = (f: Omit<CheckoutFacts, 'way'>, way: Way | null): CheckoutFacts => ({ ...f, way, postal: way === 'ship' || way === 'local' || way === null ? f.postal : null });

// ── Answers ─────────────────────────────────────────────────────────────

/** How the page names a block: with when it last changed, so nobody's answer is kept for a question they did not see. */
export const partKey = (p: Pick<Part, 'id' | 'rev'>) => `${p.id}-${p.rev.toString(36)}`;

/** Kept with the order as it was asked: a label that changes later does not change what the buyer said. */
export type Answer = { label: string; value: string; tick?: true; /** Whose question: the app's id, and its own name for it. */ app?: string; ext?: string };
const tidy = (v: string, lines: boolean) => (lines ? v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '') : v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/ {2,}/g, ' ')).trim();
const realDate = (v: string) => { const d = new Date(`${v}T00:00:00Z`); return /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v; };
/** A label as plain words: a tick's can have links in it. */
export const plainLabel = (s: string) => s.replace(/!?\[([^\]\n]*)\]\([^)\s]+\)/g, '$1').replace(/[*_`]/g, '').trim();

/** What the page sent, for the blocks this order sees. Anything else it sent is not kept. */
export function readAnswers(blocks: readonly Part[], raw: unknown): { ok: true; answers: Answer[] } | { ok: false; key: string; error: string; /** The page shows an older one. */ changed?: true } {
  const sent = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}, answers: Answer[] = [];
  for (const p of blocks) {
    const c = p.content, key = partKey(p), no = (error: string) => ({ ok: false as const, key, error }), v = Object.hasOwn(sent, key) ? sent[key] : undefined;
    if (v === undefined && Object.keys(sent).some((k) => k.startsWith(`${p.id}-`))) return { ...no('This question changed.'), changed: true };
    const by = { ...(p.appId ? { app: p.appId } : {}), ...(p.ext ? { ext: p.ext } : {}) }, label = plainLabel(c.label ?? '');
    if (p.kind === 'tick') {
      if (v !== true && c.required) return no('Tick this box to go on.');
      answers.push({ label, value: v === true ? 'Yes' : 'No', tick: true, ...by });
    } else if (p.kind === 'question') {
      const text = typeof v === 'string' ? tidy(v, c.input === 'long') : '';
      if (!text) { if (c.required) return no('This field is required.'); continue; }
      if (c.input === 'choice' && !c.choices?.includes(text)) return no('Pick one of the choices.');
      if (c.input === 'date' && !realDate(text)) return no('Enter a date.');
      if ([...text].length > (c.input === 'long' ? PART_LIMITS.long : PART_LIMITS.line)) return no('This is too long.');
      answers.push({ label, value: text, ...by });
    }
  }
  return { ok: true, answers };
}
/** "Gift message: Happy birthday; 18 or older: Yes", for one cell of a file. */
export const answersText = (a: readonly Answer[] | null | undefined) => (a ?? []).map((x) => `${x.label}: ${x.value.replace(/\n+/g, ' / ')}`).join('; ');

// ── What the admin's form or a program sends ────────────────────────────

const LINE = /[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]+/g;
const line = (v: unknown) => (typeof v === 'string' ? v.replace(LINE, ' ').replace(/\s+/g, ' ').trim() : '');
export type Known = { countries: ReadonlySet<string>; products: ReadonlySet<string>; collections: ReadonlySet<string>; rates: ReadonlySet<number> };
type Bad = { ok: false; error: string; field: string };
/** A picture from another address would tell that address who is at checkout. */
const PICTURE = /!\[[^\]\n]*\]\(/, NO_PICTURE = 'A picture can’t stand at checkout. Link to a page with it instead.';
const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Checked field by field; `field` names the one that is wrong, in the words of the API. */
export function readPart(raw: unknown, known: Known): { ok: true; part: PartDraft } | Bad {
  const bad = (field: string, error: string): Bad => ({ ok: false, field, error });
  if (!obj(raw)) return bad('', 'Each part is an object.');
  const { kind } = raw;
  if (!isKind(kind)) return bad('kind', `kind is one of ${[...Object.keys(BLOCKS), ...Object.keys(RULES)].join(', ')}.`);
  const L = PART_LIMITS, content: PartContent = {}, allowed = ['id', 'kind', 'when', ...(isRule(kind) ? ['name'] : ['place']), ...{ text: ['text', 'notice'], question: ['label', 'help', 'input', 'choices', 'required'], tick: ['label', 'required'], stop: ['message'], hide: ['rates', 'ways'] }[kind]];
  const odd = Object.keys(raw).find((k) => !allowed.includes(k));
  if (odd) return bad(odd.slice(0, 40), `A ${kind} part has no ${odd.slice(0, 40)}.`);
  const flag = (k: string) => raw[k] === undefined || typeof raw[k] === 'boolean';
  for (const k of ['required', 'notice']) if (!flag(k)) return bad(k, `${k} is true or false.`);
  if (isRule(kind)) {
    content.name = line(raw.name);
    if (!content.name || content.name.length > L.name) return bad('name', `Give the rule a name, up to ${L.name} characters. Buyers don’t see it.`);
  } else {
    const place = raw.place ?? (kind === 'tick' ? 'send' : kind === 'text' ? 'top' : 'details');
    if (typeof place !== 'string' || !Object.hasOwn(PLACES, place)) return bad('place', `place is one of ${Object.keys(PLACES).join(', ')}.`);
    if (place === 'summary' && kind !== 'text') return bad('place', 'Only a text can be under the total. A question or a tick box goes with the buyer’s details.');
    content.place = place as Place;
  }
  if (kind === 'text') {
    const t = typeof raw.text === 'string' ? tidy(raw.text, true) : '';
    if (!t || t.length > L.text) return bad('text', `Enter the text, up to ${L.text} characters.`);
    if (PICTURE.test(t)) return bad('text', NO_PICTURE);
    content.text = t;
    if (raw.notice) content.notice = true;
  }
  if (kind === 'question' || kind === 'tick') {
    content.label = line(raw.label);
    if (!plainLabel(content.label) || content.label.length > L.label) return bad('label', `Enter what it says, up to ${L.label} characters.`);
    if (PICTURE.test(content.label)) return bad('label', NO_PICTURE);
    if (raw.required) content.required = true;
  }
  if (kind === 'question') {
    const input = raw.input ?? 'line', help = line(raw.help);
    if (typeof input !== 'string' || !Object.hasOwn(INPUTS, input)) return bad('input', `input is one of ${Object.keys(INPUTS).join(', ')}.`);
    if (help.length > L.help) return bad('help', `The help text can have up to ${L.help} characters.`);
    content.input = input as Input;
    if (help) content.help = help;
    if (input === 'choice') {
      const choices = Array.isArray(raw.choices) ? [...new Set(raw.choices.map(line).filter(Boolean))] : [];
      if (choices.length < 2 || choices.length > L.choices || choices.some((x) => x.length > L.choice)) return bad('choices', `Enter 2 to ${L.choices} choices, up to ${L.choice} characters each.`);
      content.choices = choices;
    } else if (Array.isArray(raw.choices) && raw.choices.length) return bad('choices', 'Only a choice from a list has choices.');
  }
  if (kind === 'stop') {
    content.message = line(raw.message);
    if (!content.message || content.message.length > L.message) return bad('message', `Enter what the buyer reads, up to ${L.message} characters. Say what they can do about it.`);
  }
  if (kind === 'hide') {
    const rates = raw.rates ?? [], ways = raw.ways ?? [];
    if (!Array.isArray(rates) || rates.length > L.list || rates.some((r) => !known.rates.has(r as number))) return bad('rates', 'One of the delivery options does not exist.');
    if (!Array.isArray(ways) || ways.some((w) => typeof w !== 'string' || !Object.hasOwn(WAYS, w) || w === 'digital')) return bad('ways', `ways are any of ${Object.keys(WAYS).filter((w) => w !== 'digital').join(', ')}.`);
    if (!rates.length && !ways.length) return bad('rates', 'Pick what to hide.');
    if (rates.length) content.rates = [...new Set(rates as number[])];
    if (ways.length) content.ways = [...new Set(ways as Way[])];
  }

  const w = raw.when ?? {}, x: PartIf = {};
  if (!obj(w)) return bad('when', 'when is an object.');
  const WHEN = ['countries', 'except_countries', 'postal_codes', 'products', 'collections', 'tags', 'only_these', 'min_quantity', 'max_quantity', 'min_cents', 'max_cents', 'delivery', 'company', 'signed_in'];
  const oddWhen = Object.keys(w).find((k) => !WHEN.includes(k));
  if (oddWhen) return bad(`when.${oddWhen.slice(0, 40)}`, `There is no condition ${oddWhen.slice(0, 40)}.`);
  const strings = (k: string, max: number, ok: (s: string) => boolean, error: string): string[] | Bad => {
    const v = w[k] ?? [];
    if (!Array.isArray(v) || v.some((s) => typeof s !== 'string')) return bad(`when.${k}`, `${k} is a list of texts.`);
    const l = [...new Set((v as string[]).map((s) => s.trim()).filter(Boolean))];
    return l.length > max ? bad(`when.${k}`, `At most ${max} here.`) : l.every(ok) ? l : bad(`when.${k}`, error);
  };
  const isBad = (v: string[] | Bad): v is Bad => !Array.isArray(v);
  const lands = strings('countries', 300, (c) => known.countries.has(c), 'Countries are codes of two letters, such as DE.'), but = strings('except_countries', 300, (c) => known.countries.has(c), 'Countries are codes of two letters, such as DE.');
  if (isBad(lands)) return lands;
  if (isBad(but)) return but;
  if (lands.length && but.length) return bad('when.except_countries', 'Name the countries it is for, or those it is not for, not both.');
  if (lands.length || but.length) x.countries = lands.length ? lands : but;
  if (but.length) x.except = true;
  const postal = strings('postal_codes', L.postal, (p) => /^[A-Z0-9]{1,10}$/.test(plainPostal(p)), 'A postal code has letters and digits only. Its start is enough, such as 10 or SW1.');
  if (isBad(postal)) return postal;
  if (postal.length) x.postal = postal.map(plainPostal);
  if (postal.length && !x.countries) return bad('when.postal_codes', 'Name the country too: the same postal code can be in several.');
  for (const [k, set, what] of [['products', known.products, 'product'], ['collections', known.collections, 'collection']] as const) {
    const l = strings(k, L.list, (s) => set.has(s), `One ${what} does not exist.`);
    if (isBad(l)) return l;
    if (l.length) x[k] = l;
  }
  const tags = strings('tags', L.tags, (t) => t.length <= 60, 'A tag can have up to 60 characters.');
  if (isBad(tags)) return tags;
  if (tags.length) x.tags = tags.map((t) => t.toLowerCase());
  if (w.only_these !== undefined && typeof w.only_these !== 'boolean') return bad('when.only_these', 'only_these is true or false.');
  if (w.only_these) { if (!x.products && !x.collections && !x.tags) return bad('when.only_these', 'Name the items first.'); x.only = true; }
  for (const [k, to, most] of [['min_quantity', 'minQty', 100_000], ['max_quantity', 'maxQty', 100_000], ['min_cents', 'min', 1e11], ['max_cents', 'max', 1e11]] as const) {
    const v = w[k];
    if (v === undefined || v === null) continue;
    if (!Number.isSafeInteger(v) || (v as number) < (k.startsWith('max') && k.endsWith('cents') ? 0 : 1) || (v as number) > most) return bad(`when.${k}`, k === 'max_cents' ? 'Enter an amount of 0 or more.' : k.endsWith('cents') ? 'Enter an amount above 0.' : 'Enter a whole number from 1.');
    x[to] = v as number;
  }
  if (x.minQty !== undefined && x.maxQty !== undefined && x.minQty > x.maxQty) return bad('when.max_quantity', 'The largest quantity is below the smallest.');
  if (x.min !== undefined && x.max !== undefined && x.min > x.max) return bad('when.max_cents', 'The largest amount is below the smallest.');
  const way = strings('delivery', 10, (d) => Object.hasOwn(WAYS, d), `delivery is any of ${Object.keys(WAYS).join(', ')}.`);
  if (isBad(way)) return way;
  if (way.length) { if (kind === 'hide') return bad('when.delivery', 'A rule that hides delivery options can’t depend on the one picked.'); x.delivery = way as Way[]; }
  for (const [k, to] of [['company', 'company'], ['signed_in', 'account']] as const) {
    if (w[k] === undefined || w[k] === null) continue;
    if (typeof w[k] !== 'boolean') return bad(`when.${k}`, `${k} is true or false.`);
    x[to] = w[k] ? 'yes' : 'no';
  }
  if (kind === 'stop' && !Object.keys(x).length) return bad('when', 'Say when. Without a condition, this would stop every order.');
  return { ok: true, part: { kind, content, if: x } };
}

/** The way back: a part as a program sends it. */
export function partJson(p: Part): Record<string, unknown> {
  const { name, place, text, notice, label, help, input, choices, required, message, rates, ways } = p.content, x = p.if;
  const said = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
  return said({
    id: p.ext ?? undefined, kind: p.kind, name, place, text, notice, label, help, input, choices, required, message, rates, ways,
    when: said({
      [x.except ? 'except_countries' : 'countries']: x.countries, postal_codes: x.postal, products: x.products, collections: x.collections, tags: x.tags, only_these: x.only, min_quantity: x.minQty, max_quantity: x.maxQty,
      min_cents: x.min, max_cents: x.max, delivery: x.delivery, company: x.company && x.company === 'yes', signed_in: x.account && x.account === 'yes',
    }),
  });
}

/** What can be translated of it: everything the buyer reads. */
export const partTexts = (p: Pick<Part, 'kind' | 'content'>): TextDef[] => {
  const c = p.content, where = p.kind === 'stop' ? 'Rules' : BLOCKS[p.kind as keyof typeof BLOCKS] ?? 'Checkout';
  return [
    { text: c.text ?? '', where, label: 'Text', max: PART_LIMITS.text, multiline: true }, { text: c.label ?? '', where, label: p.kind === 'tick' ? 'Tick box' : 'Question', max: PART_LIMITS.label }, { text: c.help ?? '', where, label: 'Help text', max: PART_LIMITS.help },
    ...(c.choices ?? []).map((text) => ({ text, where, label: 'Choice', max: PART_LIMITS.choice })), { text: c.message ?? '', where, label: 'Message', max: PART_LIMITS.message },
  ].filter((x) => hasWords(x.text));
};

const list = (l: readonly string[], n = 3) => { const s = [...l.slice(0, n), ...(l.length > n ? [`${l.length - n} more`] : [])]; return s.length < 2 ? s.join('') : `${s.slice(0, -1).join(', ')} or ${s[s.length - 1]}`; };
/** The conditions in words, for the list in the admin. Empty: always. */
export function whenText(x: PartIf, o: { money: (cents: number) => string; product: (slug: string) => string; collection: (handle: string) => string }): string[] {
  const items = [...(x.products ?? []).map(o.product), ...(x.collections ?? []).map((c) => `something from ${o.collection(c)}`), ...(x.tags ?? []).map((t) => `something tagged ${t}`)], units = items.length ? 'of those' : 'in the cart';
  return [
    ...(x.countries?.length ? [`the buyer is ${x.except ? 'not ' : ''}in ${list(x.countries.map((c) => countryName(c)))}`] : []), ...(x.postal?.length ? [`the postal code starts with ${list(x.postal)}`] : []),
    ...(items.length ? [`the cart has ${x.only ? 'only ' : ''}${list(items)}`] : []), ...(x.minQty !== undefined ? [`there are ${x.minQty} or more ${units}`] : []), ...(x.maxQty !== undefined ? [`there are ${x.maxQty} or fewer ${units}`] : []),
    ...(x.min !== undefined ? [`the items come to ${o.money(x.min)} or more`] : []), ...(x.max !== undefined ? [`the items come to ${o.money(x.max)} or less`] : []),
    ...(x.delivery?.length ? [`the delivery is ${list(x.delivery.map((d) => WAYS[d].toLowerCase()))}`] : []),
    ...(x.company ? [x.company === 'yes' ? 'it is for a company account' : 'it is not for a company account'] : []), ...(x.account ? [x.account === 'yes' ? 'the buyer is signed in' : 'the buyer is not signed in'] : []),
  ];
}
