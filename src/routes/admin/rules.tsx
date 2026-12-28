// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import type { Context } from 'hono';
import { loadProducts } from '../../core/catalog';
import { COUNTRIES } from '../../core/countries';
import { DELIVERIES, isRuleEvent, ORDER_EVENTS, parseRule, RULE_EVENTS, RULE_LIMITS, ruleText, type Rule, type RuleEvent } from '../../core/rules';
import { flash } from '../../lib/auth';
import { deleteRule, getRule, listRules, saveRule, setRuleOn, tryRule } from '../../lib/rules';
import { centsToInput, fmtDate, money, parseMoney, str } from '../../lib/util';
import type { AppEnv } from '../../types';
import { Banner, PageHeader } from '../../views/ui';
import { logActivity, render, who } from './common';
import { CountryPicker } from './shipping';

/** Settings → Rules (core/rules.ts). Owner only (lib/permissions.ts sends unknown settings paths to the owner). */
const r = new Hono<AppEnv>();
const HOME = '/admin/settings/rules';

const BLANK: Rule = { id: 0, name: '', event: 'order.paid', if: {}, then: { owner: true }, stockAt: null, enabled: true, runs: 0, lastRunAt: null, lastError: '' };
/** Where to start: a rule filled in, to change and save. */
const STARTS: Record<string, { label: string; rule: Partial<Rule> }> = {
  low: { label: 'Email me when an item runs low', rule: { name: 'Running low', event: 'stock.low', stockAt: 5, then: { owner: true } } },
  big: { label: 'Email me about a large order', rule: { name: 'Large order', event: 'order.paid', if: { min: 50_000 }, then: { owner: true, orderTags: ['large'] } } },
  loyal: { label: 'Tag customers who come back', rule: { name: 'Returning customer', event: 'order.paid', if: { orders: 3 }, then: { customerTags: ['regular'] } } },
  first: { label: 'Tag first orders', rule: { name: 'First order', event: 'order.paid', if: { buyer: 'first' }, then: { orderTags: ['first order'] } } },
};

const staffOf = async (c: Context<AppEnv>) => (await c.env.DB.prepare('SELECT id, name, email FROM cms_admins ORDER BY role, created_at').all<{ id: string; name: string; email: string }>()).results;

async function words(c: Context<AppEnv>, rules: Rule[]) {
  const products = new Map((rules.some((x) => x.if.products?.length) ? await loadProducts(c.env.DB) : []).map((p) => [p.slug, p.name])), staff = new Map((await staffOf(c)).map((a) => [a.id, a.name || a.email]));
  return (x: Rule) => ruleText(x, { money: (n) => money(n), product: (s) => products.get(s) ?? s, staff: (id) => staff.get(id) ?? null });
}
const Sentence = ({ t }: { t: ReturnType<typeof ruleText> }) => <>When: {t.when.toLowerCase()}{t.conditions.length ? <>, if {t.conditions.join(', and ')}</> : null}.<br />Then: {t.actions.length ? t.actions.join(', ') : 'nothing. Open the rule and pick what it does'}.</>;

r.get('/', async (c) => {
  const rules = await listRules(c.env.DB), text = await words(c, rules);
  return render(c, 'Rules', 'settings', (
    <div class="page-narrow">
      <PageHeader title="Rules" back="/admin/settings" sub="When something happens, your shop can email someone or tag the order or the customer, by itself.">{rules.length && rules.length < RULE_LIMITS.rules ? <a class="btn btn-primary" href={`${HOME}/new`}>Create rule</a> : null}</PageHeader>
      {rules.map((x) => (
        <div class="card">
          <div class="card-h"><h2><a href={`${HOME}/${x.id}`}>{x.name}</a></h2>{x.enabled ? <span class="badge b-ok">On</span> : <span class="badge">Off</span>}</div>
          <p class="mt-0"><Sentence t={text(x)} /></p>
          {x.lastError ? <p class="field-error">The last email was not sent: {x.lastError}.</p> : null}
          <div class="spread"><span class="muted">{x.runs ? `Ran ${x.runs === 1 ? 'once' : `${x.runs} times`}, last ${fmtDate(x.lastRunAt)}` : 'Has not run yet'}</span>
            <div class="hstack"><a class="btn" href={`${HOME}/${x.id}`}>Edit</a><form class="inline" method="post" action={`${HOME}/${x.id}/${x.enabled ? 'off' : 'on'}`}><button class="btn" type="submit">{x.enabled ? 'Turn off' : 'Turn on'}</button></form></div></div>
        </div>
      ))}
      <div class={`card${rules.length ? '' : ' empty'}`}>
        {rules.length ? <h2 class="mb-8">Start from an example</h2> : <><b>No rules yet</b><span>Start from an example, or from scratch.</span></>}
        {rules.length < RULE_LIMITS.rules ? <div class="hstack mt-8" style={`flex-wrap:wrap${rules.length ? '' : ';justify-content:center'}`}>{Object.entries(STARTS).map(([k, x]) => <a class="btn" href={`${HOME}/new?start=${k}`}>{x.label}</a>)}{rules.length ? null : <a class="btn btn-primary" href={`${HOME}/new`}>Create rule</a>}</div> : <p class="hint">The limit is {RULE_LIMITS.rules} rules.</p>}
      </div>
    </div>
  ));
});

type Raw = Record<string, string | string[]>;
async function form(c: Context<AppEnv>, x: Rule, raw?: Raw, error?: { error: string; field?: string }) {
  const [products, staff, looked] = [(await loadProducts(c.env.DB)).filter((p) => p.status !== 'archived' && !p.bundle || x.if.products?.includes(p.slug)), await staffOf(c), x.id && c.req.query('try') && x.event !== 'stock.low' ? await tryRule(c.env.DB, x) : null];
  const one = (k: string, v: string | number | undefined | null) => (raw ? String([raw[k] ?? ''].flat()[0] ?? '') : v === undefined || v === null ? '' : String(v));
  const many = (k: string, v: readonly string[] | undefined) => (raw ? [raw[k] ?? []].flat() : [...(v ?? [])]);
  const cents = (n: number | undefined) => (n === undefined ? undefined : centsToInput(n)), ticked = (k: string, v: boolean | undefined) => (raw ? !!raw[k] : !!v);
  const event = one('event', x.event) as RuleEvent, orderly = ORDER_EVENTS.join(' '), chosen = many('products', x.if.products), countries = many('countries', x.if.countries), to = many('staff', x.then.staff), way = many('delivery', x.if.delivery);
  const wrong = (k: string) => (error?.field === k ? { 'aria-invalid': 'true' as const } : {});
  if (error) c.set('flash', { kind: 'err', msg: error.error });
  return render(c, x.id ? x.name : 'Create rule', 'settings', (
    <div class="page-narrow">
      <PageHeader title={x.id ? x.name : 'Create rule'} back={HOME}>{x.id ? <form class="inline" method="post" action={`${HOME}/${x.id}/delete`} data-confirm="Delete this rule? What it already did stays."><button class="btn btn-critical" type="submit">Delete</button></form> : null}</PageHeader>
      {looked ? <Banner tone="info" title={looked.hits.length ? `${looked.hits.length} of your last ${looked.looked} orders fit the conditions now.` : `None of your last ${looked.looked} orders fit the conditions now.`}>{looked.hits.length ? <>{looked.hits.slice(0, 10).map((id, i) => <>{i ? ', ' : ''}<a class="mono" href={`/admin/orders/${id}`}>{id}</a></>)}{looked.hits.length > 10 ? ' and more' : ''}. </> : null}Nothing was sent or tagged. The rule only looks at what happens from now on.</Banner> : null}
      <form method="post" action={x.id ? `${HOME}/${x.id}` : `${HOME}/new`} id="rule-form" {...(x.id ? {} : { 'data-nosavebar': '' })}>
        <div class="card">
          <div class="field"><label for="ru-name">Name</label><input id="ru-name" type="text" name="name" value={one('name', x.name)} maxlength={80} required placeholder="Large order" {...wrong('name')} /><span class="hint">Only staff see it: here, in the emails and on the orders.</span></div>
          <h2 class="mb-8">When</h2>
          <div class="field"><label for="ru-event">What happens</label><select id="ru-event" name="event">{Object.entries(RULE_EVENTS).map(([k, label]) => <option value={k} selected={event === k}>{label}</option>)}</select></div>
          <div data-when="ru-event" data-when-value="stock.low" hidden={event !== 'stock.low'}>
            <div class="field"><label for="ru-at">When this many are left</label><input id="ru-at" type="number" name="stock_at" value={one('stock_at', x.stockAt)} min="0" max={String(RULE_LIMITS.stockAt)} style="max-width:140px" {...wrong('stock_at')} /><span class="hint">The rule starts when what is for sale falls to this number or below. 0: when it sells out. Each variant is counted on its own. Items that are low already count the next time they fall.</span></div>
          </div>
        </div>
        <div class="card">
          <h2 class="mb-8">If</h2>
          <p class="hint mt-0">Everything you fill in has to be true. Leave a field empty when it doesn’t matter.</p>
          <div class="field"><label for="ru-products">Products</label><select id="ru-products" name="products" multiple size={6} data-picker="products">{products.map((p) => <option value={p.slug} selected={chosen.includes(p.slug)}>{p.name}</option>)}</select><span class="hint">One of these. Empty: any product.</span></div>
          <div data-when="ru-event" data-when-value={orderly} hidden={event === 'stock.low'}>
            <div class="row3">
              <div class="field"><label for="ru-min">Total at least</label><input id="ru-min" type="text" inputmode="decimal" name="min" value={one('min', cents(x.if.min))} placeholder="500" {...wrong('min')} /></div>
              <div class="field"><label for="ru-max">Total at most</label><input id="ru-max" type="text" inputmode="decimal" name="max" value={one('max', cents(x.if.max))} {...wrong('max')} /></div>
              <div class="field"><label for="ru-code">Discount code used</label><input id="ru-code" type="text" name="code" value={one('code', x.if.code)} maxlength={40} autocomplete="off" {...wrong('code')} /></div>
            </div>
            <div class="row3">
              <div class="field"><label for="ru-buyer">Buyer</label><select id="ru-buyer" name="buyer">{[['', 'Any buyer'], ['first', 'First order'], ['returning', 'Paid for an order before']].map(([k, label]) => <option value={k} selected={one('buyer', x.if.buyer) === k}>{label}</option>)}</select></div>
              <div class="field"><label for="ru-orders">Paid orders, at least</label><input id="ru-orders" type="number" name="orders" value={one('orders', x.if.orders)} min="1" max="9999" {...wrong('orders')} /></div>
              <div class="field"><label for="ru-spent">Paid in all, at least</label><input id="ru-spent" type="text" inputmode="decimal" name="spent" value={one('spent', cents(x.if.spent))} {...wrong('spent')} /></div>
            </div>
            <p class="hint">A buyer is known by their email address. Counter sales without an email don’t fit any of these three.</p>
            <div class="field"><label for="ru-company">Company account</label><select id="ru-company" name="company">{[['', 'Doesn’t matter'], ['yes', 'Only orders of a company'], ['no', 'Only other orders']].map(([k, label]) => <option value={k} selected={one('company', x.if.company) === k}>{label}</option>)}</select></div>
            <fieldset class="perm-grid"><legend>Delivery</legend>{Object.entries(DELIVERIES).map(([k, label]) => <label class="check"><input type="checkbox" name="delivery" value={k} checked={way.includes(k)} /> {label}</label>)}<p class="hint" style="margin:6px 0 0">Tick none for any.</p></fieldset>
            <details class="mt-8" open={countries.length > 0}><summary class="link">Countries{countries.length ? ` (${countries.length})` : ': any'}</summary><div class="mt-8"><CountryPicker selected={countries} taken={new Map()} /></div></details>
          </div>
        </div>
        <div class="card">
          <h2 class="mb-8">Then</h2>
          <fieldset class="perm-grid"><legend>Email</legend>
            <label class="check"><input type="checkbox" name="owner" value="1" checked={ticked('owner', x.then.owner)} /><span>The shop’s alert addresses<span class="hint" style="display:block">Those in <a href="/admin/settings/notifications">Settings → Notifications</a>, or every owner.</span></span></label>
            {staff.map((a) => <label class="check"><input type="checkbox" name="staff" value={a.id} checked={to.includes(a.id)} /><span>{a.name || a.email}{a.name ? <span class="hint" style="display:block">{a.email}</span> : null}</span></label>)}
          </fieldset>
          <div class="field"><label for="ru-note">Text for the email (optional)</label><textarea id="ru-note" name="note" rows={2} maxlength={RULE_LIMITS.note} placeholder="Please check the packaging before it ships." {...wrong('note')}>{one('note', x.then.note)}</textarea><span class="hint">The email names the orders or items with a link. It has the total and the country, and no buyer details. What happens within the same minute comes in one email.</span></div>
          <div data-when="ru-event" data-when-value={orderly} hidden={event === 'stock.low'}>
            <div class="row">
              <div class="field flex-1"><label for="ru-otags">Tag the order</label><input id="ru-otags" type="text" name="order_tags" value={one('order_tags', x.then.orderTags?.join(', '))} maxlength={200} placeholder="large, gift" /></div>
              <div class="field flex-1"><label for="ru-ctags">Tag the customer</label><input id="ru-ctags" type="text" name="customer_tags" value={one('customer_tags', x.then.customerTags?.join(', '))} maxlength={200} placeholder="regular" /></div>
            </div>
            <p class="hint">Separate tags with commas. Buyers never see them.</p>
          </div>
        </div>
        <div class="save-bar"><button class="btn btn-primary" type="submit">{x.id ? 'Save' : 'Create rule'}</button></div>
      </form>
      {x.id && x.event !== 'stock.low' ? <p><a class="btn" href={`${HOME}/${x.id}?try=1`}>Try it on your last orders</a> <span class="hint">Shows which ones fit. Nothing is sent or tagged.</span></p> : null}
    </div>
  ));
}

async function submit(c: Context<AppEnv>, x: Rule) {
  const b = (await c.req.parseBody({ all: true })) as Raw, one = (k: string, n = 100) => String([b[k] ?? ''].flat()[0] ?? '').slice(0, n), many = (k: string) => [b[k] ?? []].flat().map(String);
  const p = parseRule({
    name: str(one('name', 200), 200), event: one('event'), stockAt: one('stock_at'), min: one('min'), max: one('max'), countries: many('countries'), products: many('products'), buyer: one('buyer'), orders: one('orders'), spent: one('spent'),
    company: one('company'), delivery: many('delivery'), code: one('code'), owner: !!b.owner, staff: many('staff'), note: one('note', 1000), orderTags: one('order_tags', 400), customerTags: one('customer_tags', 400),
  }, { money: parseMoney, countries: new Set(COUNTRIES.map((k) => k.code)), products: new Set((await loadProducts(c.env.DB)).map((k) => k.slug)), staff: new Set((await staffOf(c)).map((a) => a.id)) });
  if (!p.ok) return form(c, { ...x, event: isRuleEvent(one('event')) ? (one('event') as RuleEvent) : x.event }, b, p);
  const id = await saveRule(c.env.DB, x.id || null, p.rule, who(c));
  if (id === null) return c.notFound();
  await logActivity(c, `rule ${x.id ? 'edited' : 'created'}: ${p.rule.name}`);
  flash(c, 'ok', x.id ? 'Rule saved.' : 'Rule created. It is on.');
  return c.redirect(x.id ? `${HOME}/${id}` : HOME, 303);
}

r.get('/new', async (c) => form(c, { ...BLANK, ...(Object.hasOwn(STARTS, c.req.query('start') ?? '') ? STARTS[c.req.query('start')!].rule : {}) }));
r.post('/new', async (c) => {
  if ((await listRules(c.env.DB)).length >= RULE_LIMITS.rules) { flash(c, 'err', `The limit is ${RULE_LIMITS.rules} rules.`); return c.redirect(HOME, 303); }
  return submit(c, BLANK);
});
r.get('/:id{[0-9]+}', async (c) => { const x = await getRule(c.env.DB, Number(c.req.param('id'))); return x ? form(c, x) : c.notFound(); });
r.post('/:id{[0-9]+}', async (c) => { const x = await getRule(c.env.DB, Number(c.req.param('id'))); return x ? submit(c, x) : c.notFound(); });
r.post('/:id{[0-9]+}/:what{on|off|delete}', async (c) => {
  const x = await getRule(c.env.DB, Number(c.req.param('id'))), what = c.req.param('what');
  if (!x) return c.notFound();
  if (what === 'delete') await deleteRule(c.env.DB, x.id); else await setRuleOn(c.env.DB, x.id, what === 'on');
  await logActivity(c, `rule ${what === 'delete' ? 'deleted' : `turned ${what}`}: ${x.name}`);
  flash(c, 'ok', what === 'delete' ? 'Rule deleted.' : `“${x.name}” is ${what}.`);
  return c.redirect(HOME, 303);
});

export default r;
