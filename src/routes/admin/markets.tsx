// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { Hono, type Context } from 'hono';
import type { AppEnv } from '../../types';
import { flash } from '../../lib/auth';
import { CURRENCY, loadProducts, productImageUrl } from '../../core/catalog';
import { COUNTRIES, countryName } from '../../core/countries';
import { isWhole, roundPrice, ROUNDINGS, type Rounding } from '../../core/market.ts';
import { FX_MAX_AGE_DAYS, fxQuery, refreshFx, type FxRow } from '../../lib/fx';
import { FEED_PATH } from '../../core/productFeed';
import { SHOP_URL } from '../../core/store';
import { shopLanguages, type Lang } from '../../i18n/index.ts';
import { LANGUAGES } from '../../i18n/languages.ts';
import { baseOf, deleteMarket, EVERYWHERE, getMarket, listMarkets, MAX_MARKETS, pricesOf, rateOf, saveMarket, savePrices, type Market } from '../../lib/markets';
import { describeCountries } from '../../core/shipping';
import { centsToInput, fmtDate, money, parseMoney, str } from '../../lib/util';
import { Banner, Icon, PageHeader } from '../../views/ui';
import { itemsIn } from './catalogs';
import { CountryPicker } from './shipping';
import { logActivity, render } from './common';

/** Settings → Markets (core/market.ts, docs/markets.md): prices, and the currency they show in, by country. */
const r = new Hono<AppEnv>();
const BASE = '/admin/settings/markets';
/** Lines, not products: one product can have hundreds of variants. */
const PER_PAGE = 100;

const CURRENCIES: string[] = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('currency') ?? [];
const knownCurrency = (x: string) => /^[A-Z]{3}$/.test(x) && (!CURRENCIES.length || CURRENCIES.includes(x));
const ROUND_LABEL = (currency: string): Record<Rounding, string> => (isWhole(currency)
  ? { '': 'As converted', whole: 'Whole amounts', 99: 'Ending in 9', 95: 'Ending in 5', five: 'To the nearest 5', ten: 'To the nearest 10' }
  : { '': 'As converted', whole: 'Whole amounts', 99: 'Ending in .99', 95: 'Ending in .95', five: 'To the nearest 5', ten: 'To the nearest 10' });

type Form = { name: string; active: boolean; rest: boolean; countries: string[]; currency: string; ownRate: string; percent: string; rounding: Rounding; domain: string; lang: string };
const blank: Form = { name: '', active: true, rest: false, countries: [], currency: '', ownRate: '', percent: '', rounding: '', domain: '', lang: '' };
const toForm = (m: Market): Form => ({ name: m.name, active: m.active, rest: m.countries.includes(EVERYWHERE), countries: m.countries.filter((x) => x !== EVERYWHERE), currency: m.currency, ownRate: m.ownRate ? String(m.ownRate) : '', percent: m.percent ? String(m.percent) : '', rounding: m.rounding, domain: m.domain ?? '', lang: m.lang });

async function readForm(c: Context<AppEnv>, others: Market[], fx: FxRow[]): Promise<{ f: Form; v: Omit<Market, 'id'> | string }> {
  const b = await c.req.parseBody({ all: true });
  const one = (k: string, n = 100) => str(Array.isArray(b[k]) ? (b[k] as unknown[])[0] : b[k], n);
  const known = new Set(COUNTRIES.map((x) => x.code));
  const rounding = one('rounding', 10) as Rounding;
  const f: Form = {
    name: one('name').replace(/\s+/g, ' ').trim(), active: !!b.active, rest: one('scope', 10) === 'rest',
    countries: [...new Set((Array.isArray(b.countries) ? b.countries : b.countries === undefined ? [] : [b.countries]).map(String).filter((x) => known.has(x)))],
    currency: one('currency', 10).trim().toUpperCase(), ownRate: one('own_rate', 20).trim().replace(',', '.'), percent: one('percent', 6).trim(), rounding: ROUNDINGS.includes(rounding) ? rounding : '',
    domain: one('domain', 300).trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/+$/, ''), lang: one('lang', 2),
  };
  const { def, others: langs } = shopLanguages(c.var.settings);
  if (f.lang === def || !langs.some((l) => l === f.lang)) f.lang = '';
  const countries = f.rest ? [EVERYWHERE] : f.countries;
  const percent = f.percent === '' ? 0 : Number(f.percent), own = f.ownRate === '' || f.currency === CURRENCY ? null : Number(f.ownRate);
  const taken = countries.filter((x) => others.some((m) => m.countries.includes(x)));
  const wrong = !f.name || f.name.length > 60 ? 'Give the market a name (up to 60 characters).'
    : !countries.length ? 'Pick at least one country, or make this the market for every other country.'
      : taken.length ? (f.rest ? 'Another market is already for every other country.' : `${taken.map(countryName).join(', ')} ${taken.length === 1 ? 'is' : 'are'} already in another market.`)
        : !knownCurrency(f.currency) ? 'Enter the currency as its three letters, like USD.'
          : own !== null && !(/^\d{1,9}(\.\d{1,9})?$/.test(f.ownRate) && own > 0) ? 'Enter your rate as a number above 0, like 4.25, or leave it empty.'
            : !Number.isInteger(percent) || percent < -90 || percent > 300 ? 'The price change is a whole number from -90 to 300, or empty.'
              : f.domain && !/^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(f.domain) ? 'Enter the address as a host name, like shop.example.fr.'
              : f.domain && f.domain === new URL(SHOP_URL).hostname ? 'That is the shop’s own address. Leave it empty, or enter another one.'
              : f.domain && others.some((m) => m.domain === f.domain) ? 'Another market has that address.'
              : f.domain && f.rest ? 'A market for every other country can’t have an address of its own: visitors from there use the shop’s.'
              : f.active && !rateOf({ currency: f.currency, ownRate: own }, fx) ? `There is no daily rate for ${f.currency}${rateOf({ currency: 'USD', ownRate: null }, fx) || rateOf({ currency: 'EUR', ownRate: null }, fx) ? '' : ' right now'}. Enter your own rate, or save the market turned off.` : '';
  return { f, v: wrong || { name: f.name, countries, currency: f.currency, ownRate: own, percent, rounding: f.rounding, active: f.active, domain: f.domain || null, lang: f.lang } };
}

const rows = async (c: Context<AppEnv>) => (await fxQuery(c.env.DB).all<FxRow>()).results;
const rateText = (m: Pick<Market, 'currency' | 'ownRate'>, fx: FxRow[]) => {
  if (m.currency === CURRENCY) return 'Your store currency';
  const x = rateOf(m, fx);
  return x ? `1 ${CURRENCY} = ${x.rate} ${m.currency}${m.ownRate ? ', set by you' : `, ${fmtDate(Date.parse(x.day), false)}`}` : 'No rate';
};
const change = (n: number) => (n ? `${n > 0 ? '+' : '−'}${Math.abs(n)}%` : 'Normal prices');
/** An amount in hundredths of any currency. */
const local = (hundredths: number, currency: string) => money(hundredths, currency);

const Fields = ({ f, others, fx, langs }: { f: Form; others: Market[]; fx: FxRow[]; langs: { def: Lang; others: Lang[] } }) => {
  const taken = new Map(others.flatMap((m) => m.countries.map((x): [string, string] => [x, m.name])));
  const restTaken = taken.has(EVERYWHERE), daily = f.currency && f.currency !== CURRENCY ? rateOf({ currency: f.currency, ownRate: null }, fx) : null;
  const at = f.currency ? rateOf({ currency: f.currency, ownRate: Number(f.ownRate) || null }, fx) : null;
  const example = at ? roundPrice((4900 * (100 + (Number(f.percent) || 0)) / 100) * at.rate, f.rounding, f.currency) : null;
  return (
    <>
      <div class="card">
        <div class="field"><label for="m-name">Name</label><input id="m-name" type="text" name="name" value={f.name} maxlength={60} required placeholder="United States" /><span class="hint">Only you see it.</span></div>
        <label class="check"><input type="checkbox" name="active" value="1" checked={f.active} /> Active</label>
      </div>
      <div class="card">
        <h2 class="mb-8">Countries</h2>
        <div class="hstack" style="gap:14px;margin-bottom:10px">
          <label class="check"><input type="radio" name="scope" value="list" checked={!f.rest} /> Specific countries</label>
          <label class={`check${restTaken && !f.rest ? ' subtle' : ''}`}><input type="radio" name="scope" value="rest" checked={f.rest} disabled={restTaken && !f.rest} /> Every other country{restTaken && !f.rest ? ' (another market)' : ''}</label>
        </div>
        <div id="country-picker" hidden={f.rest}><CountryPicker selected={f.countries} taken={taken} of="market" /></div>
        <p class="hint" style="margin-bottom:0">Visitors get the market of the country they connect from, and can pick another at the foot of every page. At checkout the delivery country decides. Countries in no market see your normal prices in {CURRENCY}. Whether you ship to a country is set in <a href="/admin/settings/shipping">Shipping</a>.</p>
      </div>
      <div class="card">
        <h2 class="mb-12">Prices</h2>
        <div class="row">
          <div class="field"><label for="m-currency">Currency buyers see</label><input id="m-currency" type="text" name="currency" value={f.currency} maxlength={3} required placeholder="USD" list="m-currencies" autocomplete="off" style="text-transform:uppercase" /><datalist id="m-currencies">{[CURRENCY, ...fx.map((x) => x.currency).filter((x) => x !== CURRENCY).sort()].map((x) => <option value={x} />)}</datalist><span class="hint">The list has the currencies with a daily rate. Any other works with a rate of your own.</span></div>
          <div class="field"><label for="m-rate">Your own exchange rate</label><input id="m-rate" type="text" inputmode="decimal" name="own_rate" value={f.ownRate} placeholder={daily ? String(daily.rate) : 'Daily rate'} /><span class="hint">Units of that currency for 1 {CURRENCY}. Empty: the daily rate{daily ? ` (${daily.rate} on ${fmtDate(Date.parse(daily.day), false)})` : ''}.</span></div>
        </div>
        <div class="row">
          <div class="field"><label for="m-percent">Price change in percent</label><input id="m-percent" type="number" name="percent" value={f.percent} min="-90" max="300" step="1" placeholder="0" /><span class="hint">10 raises every price by 10%, -5 lowers it by 5%.</span></div>
          <div class="field"><label for="m-round">Rounding</label><select id="m-round" name="rounding">{ROUNDINGS.map((x) => <option value={x} selected={x === f.rounding}>{ROUND_LABEL(f.currency || 'USD')[x]}</option>)}</select>{example !== null ? <span class="hint">{money(4900, CURRENCY)} becomes {local(example, f.currency)}.</span> : null}</div>
        </div>
        <p class="hint" style="margin-bottom:0">Orders, invoices, VAT, refunds, gift cards and reports stay in {CURRENCY}. The order keeps the rate it was placed at. The price change and rounding apply to product prices; shipping, extras, discounts of a fixed amount and tips are only converted. A company with a catalog keeps its catalog’s prices, shown in this currency.</p>
      </div>
      <div class="card">
        <h2 class="mb-12">Address and language</h2>
        <div class="row">
          <div class="field"><label for="m-domain">Address of its own</label><input id="m-domain" type="text" name="domain" value={f.domain} maxlength={300} placeholder="shop.example.fr" autocomplete="off" spellcheck={false} /><span class="hint">Optional. In Cloudflare, first add it to the shop’s Worker (<b>Domains &amp; Routes</b>) and to your Turnstile widget, or nobody can order there. Everyone there sees this market. The admin stays at {new URL(SHOP_URL).host}.</span></div>
          <div class="field"><label for="m-lang">Language</label><select id="m-lang" name="lang"><option value="">{LANGUAGES[langs.def].native}</option>{langs.others.map((l) => <option value={l} selected={l === f.lang}>{LANGUAGES[l].native}</option>)}</select><span class="hint">Pages at its own address open in it, and its product feed is written in it.{langs.others.length ? '' : ' More languages: Online store, Preferences.'}</span></div>
        </div>
      </div>
    </>
  );
};

r.get('/', async (c) => {
  // At most every few hours (lib/fx.ts): the first market needs a rate before the cron has fetched one.
  await refreshFx(c.env.DB).catch(() => false);
  const [all, fx] = await Promise.all([listMarkets(c.env.DB), rows(c)]);
  const stale = all.filter((m) => m.active && !rateOf(m, fx));
  const day = fx.length ? fx.map((x) => x.day).sort()[0] : null;
  return render(c, 'Markets', 'settings', (
    <div class="page">
      <PageHeader title="Markets" back="/admin/settings" sub="Prices, and the currency they show in, by country."><a class="btn btn-primary" href={`${BASE}/new`}><Icon name="plus" />Add market</a></PageHeader>
      {stale.length ? <Banner tone="warn" title={`No exchange rate for ${stale.map((m) => m.name).join(', ')}.`}>These markets show prices in {CURRENCY} until there is one. Enter your own rate, or wait: the daily rate is asked for every few hours, and is not used once it is {FX_MAX_AGE_DAYS} days old.</Banner> : null}
      <div class="card card-flush">
        {all.length ? (
          <table class="tbl">
            <thead><tr><th>Market</th><th>Countries</th><th>Currency</th><th>Prices</th><th>Status</th></tr></thead>
            <tbody>{all.map((m) => (
              <tr class="click" data-href={`${BASE}/${m.id}`}>
                <td><a class="strong" href={`${BASE}/${m.id}`}>{m.name}</a>{m.domain ? <div class="subtle fs-12">{m.domain}</div> : null}</td>
                <td class="muted">{m.countries.includes(EVERYWHERE) ? 'Every other country' : describeCountries(m.countries, 4)}</td>
                <td>{m.currency}<div class="subtle fs-12">{rateText(m, fx)}</div></td>
                <td class="muted">{[change(m.percent), m.rounding ? ROUND_LABEL(m.currency)[m.rounding].toLowerCase() : '', m.own ? `${m.own} set by hand` : ''].filter(Boolean).join(' · ')}</td>
                <td>{m.active ? <span class="badge badge-ok">Active</span> : <span class="badge">Off</span>}</td>
              </tr>
            ))}</tbody>
          </table>
        ) : <div class="empty"><b>Everyone sees your prices in {CURRENCY}</b>Add a market to show buyers of some countries their own currency, at the daily rate or at prices you set.</div>}
      </div>
      {day ? <p class="muted mt-8">Daily rates of {fmtDate(Date.parse(day), false)}, from the European Central Bank’s reference rates.</p> : null}
    </div>
  ));
});

const NewPage = (c: Context<AppEnv>, f: Form, others: Market[], fx: FxRow[], error?: string) => render(c, 'Add market', 'settings', (
  <form class="page" method="post" action={`${BASE}/new`}>
    <PageHeader title="Add market" back={BASE} sub="Next, you can set prices of its own per item." />
    {error ? <div class="flash flash-err" role="alert">{error}</div> : null}
    <Fields f={f} others={others} fx={fx} langs={shopLanguages(c.var.settings)} />
    <div class="save-bar"><a class="btn" href={BASE}>Discard</a><button class="btn btn-primary" type="submit">Save market</button></div>
  </form>
));
r.get('/new', async (c) => { await refreshFx(c.env.DB).catch(() => false); return NewPage(c, blank, await listMarkets(c.env.DB), await rows(c)); });
r.post('/new', async (c) => {
  const [others, fx] = await Promise.all([listMarkets(c.env.DB), rows(c)]), { f, v } = await readForm(c, others, fx);
  if (typeof v === 'string') return NewPage(c, f, others, fx, v);
  const id = await saveMarket(c.env.DB, null, v);
  if (!id) return NewPage(c, f, others, fx, `A shop can have up to ${MAX_MARKETS} markets.`);
  await logActivity(c, `market added: ${v.name}`);
  flash(c, 'ok', v.active ? 'Market saved. Buyers in its countries now see its prices.' : 'Market saved. It is off until you make it active.');
  return c.redirect(`${BASE}/${id}`, 303);
});

const load = async (c: Context<AppEnv>) => { const id = Number(c.req.param('id')); return Number.isInteger(id) && id > 0 ? getMarket(c.env.DB, id) : null; };

const EditPage = async (c: Context<AppEnv>, m: Market, f: Form, error?: string, typed?: Record<string, string>) => {
  const q = str(c.req.query('q'), 100), page = Math.max(1, parseInt(c.req.query('page') || '1', 10) || 1);
  const [all, fx, own, products] = await Promise.all([listMarkets(c.env.DB), rows(c), pricesOf(c.env.DB, m.id), loadProducts(c.env.DB)]);
  const at = rateOf(m, fx), rate = at?.rate ?? null;
  const found = products.filter((p) => p.status !== 'archived' && !p.giftCard && !p.pwyw && (!q || p.name.toLowerCase().includes(q.toLowerCase()) || p.slug.includes(q.toLowerCase()) || p.variants.some((v) => v.sku?.toLowerCase() === q.toLowerCase())));
  const every = found.flatMap(itemsIn), lines = every.slice((page - 1) * PER_PAGE, page * PER_PAGE);
  const link = (n: number) => `${BASE}/${m.id}?${new URLSearchParams({ ...(q ? { q } : {}), page: String(n) })}#prices`;
  const here = new URLSearchParams({ ...(q ? { q } : {}), page: String(page) });
  return render(c, m.name, 'settings', (
    <div class="page">
      <PageHeader title={m.name} back={BASE} sub={`${rateText(m, fx)}${m.active ? '' : ' · turned off'}`} />
      {error ? <div class="flash flash-err" role="alert">{error}</div> : null}
      {m.active && !at ? <Banner tone="warn" title={`There is no exchange rate for ${m.currency}.`}>This market shows prices in {CURRENCY} until there is one, or until you enter your own.</Banner> : null}
      <form method="post" action={`${BASE}/${m.id}`}>
        <Fields f={f} others={all.filter((x) => x.id !== m.id)} fx={fx} langs={shopLanguages(c.var.settings)} />
        <div class="save-bar"><button class="btn btn-primary" type="submit">Save</button></div>
      </form>
      {m.active ? <div class="card"><h2 class="mb-8">Product feed</h2><p class="muted mt-0">For shopping services, with this market’s prices{m.lang ? ' and language' : ''}. {c.var.settings.product_feed ? '' : <>It answers once the feed is on: <a href="/admin/theme/preferences">Online store, Preferences</a>.</>}</p><p class="mono m-0" style="overflow-wrap:anywhere">{baseOf(m)}{FEED_PATH}{m.domain ? '' : `?market=${m.id}`}</p></div> : null}
      <div class="card card-flush" id="prices">
        <div class="card-h" style="padding-bottom:6px"><h2>Prices per item</h2><span class="muted">{found.length} product{found.length === 1 ? '' : 's'}</span></div>
        <p class="muted" style="padding:0 16px;margin:0 0 10px">A price you type here is charged in {m.currency} as it is, whatever the rate does. Leave it empty for the converted price. Products priced in BTC, gift cards and pay what you want are only converted.</p>
        <form method="get" action={`${BASE}/${m.id}#prices`} style="padding:0 16px 12px" class="hstack"><label class="sr-only" for="m-q">Search products</label><input id="m-q" type="search" name="q" value={q} placeholder="Name or SKU" style="max-width:280px" /><button class="btn" type="submit">Search</button></form>
        {lines.length ? (
          <form method="post" action={`${BASE}/${m.id}/items?${here}`}>
            <table class="tbl catalog-items">
              <thead><tr><th></th><th>Item</th><th class="num">Normal</th><th class="num">Buyers see</th><th>Own price ({m.currency})</th></tr></thead>
              <tbody>{lines.map((x) => {
                const btc = x.p.priceUnit === 'btc', o = own.get(x.key), stale = !!o && o.currency !== m.currency, fixed = !btc && o && !stale ? o.price : null;
                const cents = Math.round(((btc ? x.p.variants.find((v) => v.key === x.key)?.priceCents ?? x.p.priceCents : x.normal) * (100 + m.percent)) / 100);
                const now = fixed ?? (rate === null ? null : btc ? cents * rate : roundPrice(x.normal * (100 + m.percent) / 100 * rate, m.rounding, m.currency));
                return (
                  <tr>
                    <td style="width:48px">{x.first ? <img class="thumb" src={productImageUrl(x.p.image)} alt="" /> : null}</td>
                    <td>{x.p.name}{x.title ? <span class="muted"> — {x.title}</span> : null}{stale ? <div class="fs-12" style="color:var(--bad)">Its price of {local(o!.price, o!.currency)} no longer counts: the market is now in {m.currency}.</div> : null}</td>
                    <td class="num">{btc && x.p.unpriced ? '—' : money(btc ? x.p.variants.find((v) => v.key === x.key)?.priceCents ?? x.p.priceCents : x.normal)}</td>
                    <td class="num">{now === null || (btc && x.p.unpriced) ? '—' : <b>{btc ? '≈ ' : ''}{local(now, m.currency)}</b>}</td>
                    <td>{btc ? <span class="subtle">Priced in BTC</span> : <input type="text" inputmode="decimal" name={`price_${x.key}`} value={typed?.[`price_${x.key}`] ?? (fixed === null ? '' : centsToInput(fixed))} placeholder={now === null ? '' : centsToInput(now)} aria-label={`Own price, ${x.p.name}${x.title ? ` ${x.title}` : ''}`} />}</td>
                  </tr>
                );
              })}</tbody>
            </table>
            <div class="spread" style="padding:12px 16px">
              <div class="hstack">{page > 1 ? <a class="btn" href={link(page - 1)}>Previous</a> : null}{page * PER_PAGE < every.length ? <a class="btn" href={link(page + 1)}>Next</a> : null}{every.length > PER_PAGE ? <span class="muted">Saves this page only</span> : null}</div>
              <button class="btn btn-primary" type="submit">Save prices</button>
            </div>
          </form>
        ) : <div class="empty"><b>{q ? `Nothing matches “${q}”` : 'No products yet'}</b></div>}
      </div>
      <form class="card" method="post" action={`${BASE}/${m.id}/delete`} data-confirm={`Delete ${m.name}? Its countries see your normal prices in ${CURRENCY} again.`}><h2 class="mb-8">Delete</h2><p class="muted mt-0">Orders keep the currency and the prices they were placed at.</p><button class="btn btn-critical" type="submit">Delete market</button></form>
    </div>
  ));
};

r.get('/:id', async (c) => { const m = await load(c); return m ? EditPage(c, m, toForm(m)) : c.notFound(); });
r.post('/:id', async (c) => {
  const m = await load(c);
  if (!m) return c.notFound();
  const { f, v } = await readForm(c, (await listMarkets(c.env.DB)).filter((x) => x.id !== m.id), await rows(c));
  if (typeof v === 'string') return EditPage(c, m, f, v);
  await saveMarket(c.env.DB, m.id, v);
  await logActivity(c, `market edited: ${v.name}`);
  flash(c, 'ok', 'Saved.');
  return c.redirect(`${BASE}/${m.id}`, 303);
});

r.post('/:id/items', async (c) => {
  const m = await load(c);
  if (!m) return c.notFound();
  const sent = Object.fromEntries(Object.entries(await c.req.parseBody()).map(([k, v]) => [k, String(v).trim().slice(0, 20)]));
  const own = await pricesOf(c.env.DB, m.id), out = new Map<string, number | null>();
  // Only what was on the page: a product that joined or left since is not touched.
  for (const i of (await loadProducts(c.env.DB)).flatMap(itemsIn)) {
    const s = sent[`price_${i.key}`];
    if (s === undefined || i.p.priceUnit === 'btc' || i.p.giftCard || i.p.pwyw) continue;
    const price = s === '' ? null : parseMoney(s), name = `${i.p.name}${i.title ? ` — ${i.title}` : ''}`;
    if (s !== '' && (!price || price > 10_000_000_000)) return EditPage(c, m, toForm(m), `${name}: “${s}” is not a price above 0.`, sent);
    if (price && isWhole(m.currency) && price % 100) return EditPage(c, m, toForm(m), `${name}: prices in ${m.currency} have no decimals.`, sent);
    // An empty box over a price in the market's former currency keeps it, so it can count again if the currency goes back.
    if (price === null && own.get(i.key) && own.get(i.key)!.currency !== m.currency) continue;
    if (price !== null || own.has(i.key)) out.set(i.key, price);
  }
  await savePrices(c.env.DB, m, out);
  await logActivity(c, `market prices edited: ${m.name}`);
  flash(c, 'ok', 'Prices saved.');
  return c.redirect(`${BASE}/${m.id}?${new URLSearchParams({ ...(c.req.query('q') ? { q: str(c.req.query('q'), 100) } : {}), page: String(Math.max(1, parseInt(c.req.query('page') || '1', 10) || 1)) })}#prices`, 303);
});

r.post('/:id/delete', async (c) => {
  const m = await load(c);
  if (!m) return c.notFound();
  await deleteMarket(c.env.DB, m.id);
  await logActivity(c, `market deleted: ${m.name}`);
  flash(c, 'ok', `${m.name} deleted.`);
  return c.redirect(BASE, 303);
});

export default r;
