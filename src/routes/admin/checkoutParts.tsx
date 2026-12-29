// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import type { Context } from 'hono';
import { loadProducts } from '../../core/catalog';
import { loadCollections } from '../../core/collections';
import { BLOCKS, INPUTS, isKind, isRule, PART_LIMITS, PLACES, plainLabel, readPart, RULES, WAYS, whenText, type Part, type PartContent, type PartIf, type PartKind, type Place } from '../../core/checkoutParts';
import { flash } from '../../lib/auth';
import { listApps } from '../../lib/apps';
import { answerPending, countParts, deletePart, getPart, knownFor, listParts, movePart, savePart, setPartOn } from '../../lib/checkoutParts';
import { shippingZones } from '../../lib/shipping';
import { centsToInput, money, parseMoney } from '../../lib/util';
import type { AppEnv } from '../../types';
import { Banner, PageHeader } from '../../views/ui';
import { logActivity, render } from './common';
import { CountryPicker } from './shipping';
import { TranslateButton } from './translations';

/** Settings → Checkout questions and rules (core/checkoutParts.ts). Owner only (lib/permissions.ts sends unknown settings paths to the owner). */
const r = new Hono<AppEnv>();
const HOME = '/admin/settings/checkout-blocks';

type Start = { label: string; kind: PartKind; content: PartContent; if?: PartIf };
/** Where to start: filled in, to change and save. */
const STARTS: Record<string, Start> = {
  gift: { label: 'Ask for a gift message', kind: 'question', content: { place: 'details', label: 'Gift message', help: 'We print it on a card and put it in the parcel.', input: 'long' } },
  age: { label: 'Ask buyers to confirm their age', kind: 'tick', content: { place: 'send', label: 'I am 18 or older', required: true } },
  heard: { label: 'Ask how they found you', kind: 'question', content: { place: 'details', label: 'How did you find us?', input: 'choice', choices: ['A friend', 'Social media', 'A search engine', 'Somewhere else'] } },
  most: { label: 'Limit how many of an item go in one order', kind: 'stop', content: { name: 'At most 2 of the limited print', message: 'You can order at most 2 of the limited print. Please lower the quantity.' }, if: { minQty: 3 } },
  pickup: { label: 'Hide pickup for large orders', kind: 'hide', content: { name: 'No pickup from 10 items', ways: ['pickup'] }, if: { minQty: 10 } },
};
const MAKE: Record<PartKind, string> = { text: 'Add a text', question: 'Add a question', tick: 'Add a tick box', stop: 'Stop an order', hide: 'Hide a delivery option' };
const TITLE: Record<PartKind, string> = { text: 'Text', question: 'Question', tick: 'Tick box', stop: 'Rule: stop the order', hide: 'Rule: hide a delivery option' };
const nameOf = (p: Pick<Part, 'kind' | 'content'>) => (p.content.name ?? plainLabel(p.content.label ?? p.content.text ?? '').split('\n')[0]!.slice(0, 80)) || TITLE[p.kind];

/** What each part does, in a sentence. */
async function words(c: Context<AppEnv>, parts: readonly Part[]) {
  const db = c.env.DB, need = (k: 'products' | 'collections') => parts.some((p) => p.if[k]?.length || p.pending?.if?.[k]?.length);
  const [products, collections, zones] = await Promise.all([need('products') ? loadProducts(db) : [], need('collections') ? loadCollections(db) : [], parts.some((p) => p.content.rates?.length || p.pending?.content.rates?.length) ? shippingZones(db, c.var.settings) : []]);
  const names = { money: (n: number) => money(n), product: (s: string) => products.find((p) => p.slug === s)?.name ?? s, collection: (h: string) => collections.find((x) => x.handle === h)?.title ?? h };
  const rate = new Map(zones.flatMap((z) => z.rates.map((x) => [x.id, `${x.name} (${z.name})`])));
  return {
    when: (p: Part, x: PartIf = p.if) => { const w = whenText(x, names); return w.length ? `When ${w.join(', and ')}.` : 'On every order.'; },
    /** `full`: with its own words, for one that waits. The list has them as its title. */
    does: (p: Pick<Part, 'kind'>, x: PartContent, full = false) => (p.kind === 'text' ? x.text : p.kind === 'question' ? `${full ? `${x.label}\n` : ''}${INPUTS[x.input ?? 'line']}${x.required ? ', required' : ''}.${x.help ? `\n${x.help}` : ''}${x.choices ? `\n${x.choices.join(' · ')}` : ''}`
      : p.kind === 'tick' ? `${full ? `${x.label}\n` : ''}${x.required ? 'The order can’t be sent without it.' : 'The buyer may leave it empty.'}` : p.kind === 'stop' ? `The buyer reads: “${x.message}”` : `Hides ${[...(x.rates ?? []).map((id) => rate.get(id) ?? 'an option that is gone'), ...(x.ways ?? []).map((w) => WAYS[w].toLowerCase())].join(', ')}.`) ?? '',
  };
}

r.get('/', async (c) => {
  const [parts, apps] = await Promise.all([listParts(c.env.DB), listApps(c.env.DB)]), text = await words(c, parts), app = new Map(apps.map((a) => [a.id, a]));
  const blocks = parts.filter((p) => !isRule(p.kind)), rules = parts.filter((p) => isRule(p.kind)), waiting = parts.filter((p) => p.pending), full = parts.length >= PART_LIMITS.all;
  const from = (p: Part) => { const a = p.appId ? app.get(p.appId) : null; return p.appId ? a?.manifest.name ?? 'an app' : p.ext ? 'your own program' : null; };
  const Card = ({ p, i, of }: { p: Part; i: number; of: readonly Part[] }) => {
    const by = from(p), paused = p.appId && app.get(p.appId)?.status === 'paused', url = `${HOME}/${p.id}`;
    return (
      <div class="card" data-part-card={String(p.id)}>
        <div class="card-h"><h3 class="m-0">{by ? nameOf(p) : <a href={url}>{nameOf(p)}</a>}</h3><span class="hstack">{by ? <span class="badge plain">From {by}</span> : null}{paused ? <span class="badge">App paused</span> : p.enabled ? <span class="badge b-ok">On</span> : p.pending ? <span class="badge b-warn">Waits for you</span> : <span class="badge">Off</span>}</span></div>
        <p class="mt-0" style="white-space:pre-wrap;overflow-wrap:anywhere">{text.does(p, p.content)}</p>
        <div class="spread"><span class="muted">{text.when(p)}</span>
          <div class="hstack">
            {of.length > 1 ? <>{i > 0 ? <form class="inline" method="post" action={`${url}/up`}><button class="btn" type="submit" aria-label={`Move “${nameOf(p)}” up`}>↑</button></form> : null}{i < of.length - 1 ? <form class="inline" method="post" action={`${url}/down`}><button class="btn" type="submit" aria-label={`Move “${nameOf(p)}” down`}>↓</button></form> : null}</> : null}
            {by ? null : <a class="btn" href={url}>Edit</a>}
            {p.enabled || !p.pending ? <form class="inline" method="post" action={`${url}/${p.enabled ? 'off' : 'on'}`}><button class="btn" type="submit">{p.enabled ? 'Turn off' : 'Turn on'}</button></form> : null}
          </div></div>
      </div>
    );
  };
  return render(c, 'Checkout questions and rules', 'settings', (
    <div class="page-narrow">
      <PageHeader title="Checkout questions and rules" back="/admin/settings" sub="Add a text, a question or a tick box to your checkout, and set when an order can’t be sent or a delivery option isn’t offered.">{parts.length ? <TranslateButton c={c} entity="checkout" id="text" /> : null}</PageHeader>
      {waiting.map((p) => (
        <div class="card" data-waiting={String(p.id)}>
          <h2 class="mb-8">{from(p)} wants to {p.enabled ? 'change' : 'add'} this</h2>
          <p class="muted mt-0">{isRule(p.kind) ? RULES[p.kind as keyof typeof RULES] : `${BLOCKS[p.kind as keyof typeof BLOCKS]}, ${PLACES[p.pending!.content.place ?? 'details'].toLowerCase()}`}. {text.when(p, p.pending!.if)}</p>
          {p.enabled ? <><p class="muted m-0">Now:</p><p class="mt-0" style="white-space:pre-wrap;overflow-wrap:anywhere">{text.does(p, p.content, true)}{p.pending!.if ? <><br />{text.when(p)}</> : null}</p><p class="muted m-0">New:</p></> : null}
          <p class="mt-0" style="white-space:pre-wrap;overflow-wrap:anywhere"><b>{text.does(p, p.pending!.content, true)}</b></p>
          <p class="hint">Your buyers read it where they pay. Say no if it asks for a payment, a password or anything you would not ask yourself. {isRule(p.kind) ? 'You are asked again if the app changes it.' : 'The app can change when it shows without asking you again, but not the words.'}</p>
          <div class="hstack">{(['yes', 'no'] as const).map((a) => <form class="inline" method="post" action={`${HOME}/${p.id}/${a}`}><input type="hidden" name="seen" value={JSON.stringify(p.pending)} /><button class={a === 'yes' ? 'btn btn-primary' : 'btn'} type="submit">{a === 'yes' ? 'Use it at checkout' : 'No'}</button></form>)}</div>
        </div>
      ))}
      {blocks.length ? (Object.keys(PLACES) as Place[]).map((at) => {
        const here = blocks.filter((p) => p.content.place === at && (p.enabled || !p.pending));
        return here.length ? <section><h2 class="mt-16 mb-8">{PLACES[at]}</h2>{here.map((p, i) => <Card p={p} i={i} of={here} />)}</section> : null;
      }) : null}
      {rules.some((p) => p.enabled || !p.pending) ? <section><h2 class="mt-16 mb-8">Rules</h2>{rules.filter((p) => p.enabled || !p.pending).map((p) => <Card p={p} i={0} of={[]} />)}</section> : null}
      {full ? <p class="hint">The limit is {PART_LIMITS.all} in all.</p> : (
        <div class={`card${parts.length ? ' mt-16' : ' empty'}`}>
          {parts.length ? <h2 class="mb-8">Add another</h2> : <><b>Nothing added yet</b><span>Your checkout asks only what an order needs.</span></>}
          <div class="hstack mt-8" style={`flex-wrap:wrap${parts.length ? '' : ';justify-content:center'}`}>{(Object.keys(MAKE) as PartKind[]).map((k) => <a class="btn" href={`${HOME}/new?kind=${k}`}>{MAKE[k]}</a>)}</div>
          <p class="hint mt-16 mb-8">Or start from an example:</p>
          <div class="hstack" style={`flex-wrap:wrap${parts.length ? '' : ';justify-content:center'}`}>{Object.entries(STARTS).map(([k, x]) => <a class="btn btn-plain" href={`${HOME}/new?start=${k}`}>{x.label}</a>)}</div>
        </div>
      )}
      <p class="hint mt-16">They apply in your online store, in a front end of your own and to orders prepared by AI assistants. Orders you create here, sales at the counter and subscription renewals are left alone.</p>
    </div>
  ));
});

type Raw = Record<string, string | string[]>;
async function form(c: Context<AppEnv>, x: Pick<Part, 'id' | 'kind' | 'content' | 'if'>, raw?: Raw, error?: { error: string; field: string }) {
  const db = c.env.DB, k = x.content, w = x.if, rule = isRule(x.kind);
  const [products, collections, zones] = await Promise.all([loadProducts(db), loadCollections(db), x.kind === 'hide' ? shippingZones(db, c.var.settings) : []]);
  const one = (n: string, v: string | number | undefined) => (raw ? String([raw[n] ?? ''].flat()[0] ?? '') : v === undefined ? '' : String(v));
  const many = (n: string, v: readonly (string | number)[] | undefined) => (raw ? [raw[n] ?? []].flat().map(String) : (v ?? []).map(String));
  const ticked = (n: string, v: boolean | undefined) => (raw ? !!raw[n] : !!v), cents = (n: number | undefined) => (n === undefined ? undefined : centsToInput(n));
  const countries = many('countries', w.countries), chosen = many('products', w.products), cols = many('collections', w.collections), way = many('delivery', w.delivery), rates = many('rates', k.rates), ways = many('ways', k.ways), input = one('input', k.input ?? 'line');
  const wrong = (n: string) => (error?.field === n || error?.field === `when.${n}` ? { 'aria-invalid': 'true' as const } : {}), limited = !!(raw || Object.keys(w).length || x.kind === 'stop');
  if (error) c.set('flash', { kind: 'err', msg: error.error });
  const title = x.id ? nameOf(x) : MAKE[x.kind], at = one('place', k.place ?? (x.kind === 'tick' ? 'send' : x.kind === 'text' ? 'top' : 'details'));
  const yesNo = (n: string, v: 'yes' | 'no' | undefined, l: [string, string, string]) => <select id={`cb-${n}`} name={n}>{['', 'yes', 'no'].map((o, i) => <option value={o} selected={one(n, v) === o}>{l[i]}</option>)}</select>;
  return render(c, title, 'settings', (
    <div class="page-narrow">
      <PageHeader title={title} back={HOME} sub={TITLE[x.kind]}>{x.id ? <form class="inline" method="post" action={`${HOME}/${x.id}/delete`} data-confirm="Delete this? Answers already given stay with their orders."><button class="btn btn-critical" type="submit">Delete</button></form> : null}</PageHeader>
      <form method="post" action={x.id ? `${HOME}/${x.id}` : `${HOME}/new?kind=${x.kind}`} {...(x.id ? {} : { 'data-nosavebar': '' })}>
        <div class="card">
          {rule ? <div class="field"><label for="cb-name">Name</label><input id="cb-name" type="text" name="name" value={one('name', k.name)} maxlength={PART_LIMITS.name} required {...wrong('name')} /><span class="hint">Only staff see it.</span></div> : null}
          {x.kind === 'text' ? <>
            <div class="field"><label for="cb-text">Text</label><textarea id="cb-text" name="text" rows={4} maxlength={PART_LIMITS.text} required {...wrong('text')}>{one('text', k.text)}</textarea><span class="hint">Markdown works: **bold**, lists and [links](https://…). Links open in a new tab.</span></div>
            <label class="check mb-12"><input type="checkbox" name="notice" value="1" checked={ticked('notice', k.notice)} /> Make it stand out, in a box</label>
          </> : null}
          {x.kind === 'question' ? <>
            <div class="field"><label for="cb-label">Question</label><input id="cb-label" type="text" name="label" value={one('label', k.label)} maxlength={PART_LIMITS.label} required {...wrong('label')} /></div>
            <div class="field"><label for="cb-help">Help text (optional)</label><input id="cb-help" type="text" name="help" value={one('help', k.help)} maxlength={PART_LIMITS.help} {...wrong('help')} /></div>
            <div class="field"><label for="cb-input">Answer</label><select id="cb-input" name="input">{Object.entries(INPUTS).map(([v, l]) => <option value={v} selected={input === v}>{l}</option>)}</select></div>
            <div class="field" data-when="cb-input" data-when-value="choice" hidden={input !== 'choice'}><label for="cb-choices">Choices</label><textarea id="cb-choices" name="choices" rows={4} {...wrong('choices')}>{one('choices', k.choices?.join('\n'))}</textarea><span class="hint">One on each line, 2 to {PART_LIMITS.choices}.</span></div>
          </> : null}
          {x.kind === 'tick' ? <div class="field"><label for="cb-label">Text of the box</label><input id="cb-label" type="text" name="label" value={one('label', k.label)} maxlength={PART_LIMITS.label} required {...wrong('label')} /><span class="hint">Can have links: I agree to the [house rules](/pages/rules).</span></div> : null}
          {x.kind === 'question' || x.kind === 'tick' ? <label class="check mb-12"><input type="checkbox" name="required" value="1" checked={ticked('required', k.required)} /> {x.kind === 'tick' ? 'The order can’t be sent without it' : 'Required'}</label> : null}
          {x.kind === 'stop' ? <div class="field"><label for="cb-message">What the buyer reads</label><textarea id="cb-message" name="message" rows={2} maxlength={PART_LIMITS.message} required {...wrong('message')}>{one('message', k.message)}</textarea><span class="hint">Say why, and what they can do about it.</span></div> : null}
          {x.kind === 'hide' ? <>
            <fieldset class="perm-grid"><legend>Hide</legend>{(['ship', 'local', 'pickup', 'locker'] as const).map((v) => <label class="check"><input type="checkbox" name="ways" value={v} checked={ways.includes(v)} /> {{ ship: 'Everything shipped to an address', local: 'Your own local delivery', pickup: 'Every pickup', locker: 'Every locker or parcel shop' }[v]}</label>)}
              {zones.flatMap((z) => z.rates.map((q) => <label class="check"><input type="checkbox" name="rates" value={String(q.id)} checked={rates.includes(String(q.id))} /> <span>{q.name} <span class="subtle">· {z.name}</span></span></label>))}</fieldset>
            <p class="hint">If nothing is left, the buyer can’t send the order and is asked to email you.</p>
          </> : null}
          {rule ? null : <div class="field"><label for="cb-place">Where</label><select id="cb-place" name="place" {...wrong('place')}>{Object.entries(PLACES).filter(([v]) => v !== 'summary' || x.kind === 'text').map(([v, l]) => <option value={v} selected={at === v}>{l}</option>)}</select></div>}
          {x.kind === 'question' ? <p class="hint">The answer is on the order page, the packing slip and in the orders file. It is stored encrypted with the buyer’s details, and deleted with them. Ask only what you need, and name it in your privacy policy.</p> : x.kind === 'tick' ? <p class="hint">The order says whether it was ticked. That is deleted with the buyer’s details: if you must be able to prove it for longer, keep a copy.</p> : null}
        </div>
        <details class="card" open={limited}>
          <summary><h2 style="display:inline">When</h2> <span class="muted">{x.kind === 'stop' ? 'fill in at least one' : 'every order, unless you fill in something'}</span></summary>
          <p class="hint">Everything you fill in has to be true. Leave a field empty when it doesn’t matter.</p>
          <div class="field"><label for="cb-products">Products</label><select id="cb-products" name="products" multiple size={6} data-picker="products" {...wrong('products')}>{products.filter((p) => p.status !== 'archived' || chosen.includes(p.slug)).map((p) => <option value={p.slug} selected={chosen.includes(p.slug)}>{p.name}</option>)}</select></div>
          <div class="field"><label for="cb-collections">Collections</label><select id="cb-collections" name="collections" multiple size={5} data-picker="collections" {...wrong('collections')}>{collections.map((q) => <option value={q.handle} selected={cols.includes(q.handle)}>{q.title}</option>)}</select></div>
          <div class="field"><label for="cb-tags">Product tags</label><input id="cb-tags" type="text" name="tags" value={one('tags', w.tags?.join(', '))} maxlength={400} {...wrong('tags')} /><span class="hint">Separate them with commas. The cart has one of these products, or something of these collections or with these tags.</span></div>
          <label class="check mb-12"><input type="checkbox" name="only_these" value="1" checked={ticked('only_these', w.only)} /> Only when the whole cart is of them</label>
          <div class="row">
            <div class="field"><label for="cb-min-q">Number of items, at least</label><input id="cb-min-q" type="number" name="min_quantity" value={one('min_quantity', w.minQty)} min="1" {...wrong('min_quantity')} /></div>
            <div class="field"><label for="cb-max-q">At most</label><input id="cb-max-q" type="number" name="max_quantity" value={one('max_quantity', w.maxQty)} min="1" {...wrong('max_quantity')} /></div>
          </div>
          <p class="hint mt-0">Of the products above, or of everything in the cart when none are named.</p>
          <div class="row">
            <div class="field"><label for="cb-min">Items come to at least</label><input id="cb-min" type="text" inputmode="decimal" name="min_cents" value={one('min_cents', cents(w.min))} {...wrong('min_cents')} /></div>
            <div class="field"><label for="cb-max">At most</label><input id="cb-max" type="text" inputmode="decimal" name="max_cents" value={one('max_cents', cents(w.max))} {...wrong('max_cents')} /></div>
          </div>
          <p class="hint mt-0">After discounts, without delivery.</p>
          <div class="row">
            <div class="field"><label for="cb-company">Company account</label>{yesNo('company', w.company, ['Doesn’t matter', 'Only orders of a company', 'Only other orders'])}</div>
            <div class="field"><label for="cb-signed_in">Signed in</label>{yesNo('signed_in', w.account, ['Doesn’t matter', 'Only signed-in customers', 'Only buyers who are not signed in'])}</div>
          </div>
          {x.kind === 'hide' ? null : <fieldset class="perm-grid"><legend>Delivery picked</legend>{Object.entries(WAYS).map(([v, l]) => <label class="check"><input type="checkbox" name="delivery" value={v} checked={way.includes(v)} /> {l}</label>)}<p class="hint" style="margin:6px 0 0">Tick none for any.</p></fieldset>}
          <details class="mt-8" open={countries.length > 0}><summary class="link">Countries{countries.length ? ` (${countries.length})` : ': any'}</summary><div class="mt-8">
            <div class="field"><label for="cb-land">Applies</label><select id="cb-land" name="land"><option value="in">In the countries ticked</option><option value="out" selected={one('land', w.except ? 'out' : 'in') === 'out'}>Everywhere but there</option></select></div>
            <CountryPicker selected={countries} taken={new Map()} />
            <div class="field"><label for="cb-postal">Postal codes that start with (optional)</label><input id="cb-postal" type="text" name="postal_codes" value={one('postal_codes', w.postal?.join(', '))} maxlength={600} placeholder="10, 12, SW1" {...wrong('postal_codes')} /><span class="hint">Separate them with commas. A pickup, a locker and a download have no postal code.</span></div>
          </div></details>
        </details>
        <div class="save-bar"><button class="btn btn-primary" type="submit">{x.id ? 'Save' : 'Add'}</button></div>
      </form>
    </div>
  ));
}

async function submit(c: Context<AppEnv>, x: Pick<Part, 'id' | 'kind' | 'content' | 'if'>) {
  const b = (await c.req.parseBody({ all: true })) as Raw, one = (k: string) => String([b[k] ?? ''].flat()[0] ?? ''), many = (k: string) => [b[k] ?? []].flat().map(String).filter(Boolean), commas = (k: string) => one(k).split(/[,;\n]/).map((s) => s.trim()).filter(Boolean);
  // A number or an amount that can't be read is told as such, not taken as empty.
  const num = (k: string) => (one(k).trim() ? (/^\d{1,9}$/.test(one(k).trim()) ? Number(one(k)) : NaN) : undefined), cents = (k: string) => (one(k).trim() ? parseMoney(one(k)) ?? NaN : undefined), yes = (k: string) => (one(k) === 'yes' ? true : one(k) === 'no' ? false : undefined);
  const k = x.kind, input = one('input');
  const p = readPart({
    kind: k, ...(isRule(k) ? { name: one('name') } : { place: one('place') }),
    ...(k === 'text' ? { text: one('text'), notice: !!b.notice } : k === 'question' ? { label: one('label'), help: one('help'), input, ...(input === 'choice' ? { choices: one('choices').split('\n') } : {}), required: !!b.required }
      : k === 'tick' ? { label: one('label'), required: !!b.required } : k === 'stop' ? { message: one('message') } : { rates: many('rates').map(Number), ways: many('ways') }),
    when: {
      [one('land') === 'out' ? 'except_countries' : 'countries']: many('countries'), postal_codes: commas('postal_codes'), products: many('products'), collections: many('collections'), tags: commas('tags'), only_these: !!b.only_these,
      min_quantity: num('min_quantity'), max_quantity: num('max_quantity'), min_cents: cents('min_cents'), max_cents: cents('max_cents'), delivery: many('delivery'), company: yes('company'), signed_in: yes('signed_in'),
    },
  }, await knownFor(c.env.DB, c.var.settings));
  if (!p.ok) return form(c, x, b, p);
  if (!x.id && (await countParts(c.env.DB)) >= PART_LIMITS.all) { flash(c, 'err', `The limit is ${PART_LIMITS.all} in all.`); return c.redirect(HOME, 303); }
  const id = await savePart(c.env.DB, x.id || null, p.part);
  if (id === null) return c.notFound();
  await logActivity(c, `checkout ${isRule(k) ? 'rule' : BLOCKS[k as keyof typeof BLOCKS].toLowerCase()} ${x.id ? 'edited' : 'added'}: ${nameOf(p.part)}`);
  flash(c, 'ok', x.id ? 'Saved.' : 'Added. It is at checkout now.');
  return c.redirect(HOME, 303);
}

r.get('/new', async (c) => {
  const start = c.req.query('start') ?? '', kind = c.req.query('kind'), s = Object.hasOwn(STARTS, start) ? STARTS[start]! : null;
  return s ? form(c, { id: 0, kind: s.kind, content: s.content, if: s.if ?? {} }) : isKind(kind) ? form(c, { id: 0, kind, content: {}, if: {} }) : c.redirect(HOME, 303);
});
r.post('/new', async (c) => { const kind = c.req.query('kind'); return isKind(kind) ? submit(c, { id: 0, kind, content: {}, if: {} }) : c.notFound(); });
/** One the owner made here. What a program sent is changed by that program. */
const own = async (c: Context<AppEnv>) => { const p = await getPart(c.env.DB, Number(c.req.param('id'))); return p && p.ext === null ? p : null; };
r.get('/:id{[0-9]+}', async (c) => { const p = await own(c); return p ? form(c, p) : c.notFound(); });
r.post('/:id{[0-9]+}', async (c) => { const p = await own(c); return p ? submit(c, p) : c.notFound(); });
r.post('/:id{[0-9]+}/:what{on|off|delete|up|down|yes|no}', async (c) => {
  const p = await getPart(c.env.DB, Number(c.req.param('id'))), what = c.req.param('what'), db = c.env.DB;
  if (!p || (what === 'delete' && p.ext !== null)) return c.notFound();
  if (what === 'up' || what === 'down') { await movePart(db, p.id, what === 'up', (await listParts(db)).filter((x) => !isRule(x.kind) && x.content.place === p.content.place && (x.enabled || !x.pending))); return c.redirect(HOME, 303); }
  if (what === 'yes' || what === 'no') {
    const done = p.pending && (await answerPending(db, p, what === 'yes', String((await c.req.parseBody()).seen ?? '')));
    if (!done) { flash(c, 'err', 'The app changed it in the meantime. Read it again.'); return c.redirect(HOME, 303); }
  } else if (what === 'on' && p.pending && !p.enabled) return c.notFound(); // answered with yes or no
  else if (what === 'delete') await deletePart(db, p.id);
  else await setPartOn(db, p.id, what === 'on');
  const name = nameOf(what === 'yes' && p.pending ? { ...p, content: p.pending.content } : p);
  await logActivity(c, `checkout ${isRule(p.kind) ? 'rule' : 'block'} ${{ delete: 'deleted', on: 'turned on', off: 'turned off', yes: 'of an app approved', no: 'of an app refused' }[what as 'on']}: ${name}`);
  flash(c, 'ok', { delete: 'Deleted.', on: `“${name}” is on.`, off: `“${name}” is off.`, yes: `“${name}” is at checkout now.`, no: 'It is not used.' }[what as 'on']);
  return c.redirect(HOME, 303);
});

export default r;
