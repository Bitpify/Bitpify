// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import type { Context } from 'hono';
import { raw } from 'hono/html';
import type { AppEnv } from '../../types';
import { flash } from '../../lib/auth';
import { CURRENCY } from '../../core/catalog';
import { COUNTRIES, countryName } from '../../core/countries';
import { LOCAL_LIMITS, parseCodes, parseWindows, windowText, type LocalRule } from '../../core/localDelivery';
import { isShipDate } from '../../core/backorders';
import { describeCountries, parseRateKind, type LiveRate, parseZonePhone, REST_OF_WORLD, zonePhonePolicy, zonePickupFields, type RateKind, type Zone, type ZonePhone } from '../../core/shipping';
import { PHONE_POLICY, type PhonePolicy } from '../../core/store';
import { shippingZones } from '../../lib/shipping';
import { CARRIER_APIS, carrierApi, readyCarriers, serviceOf } from '../../lib/parcels';
import { parseCarrierSettings } from '../../lib/parcels/settings';
import { centsToInput, money, parseMoney, str } from '../../lib/util';
import { shipChoices } from '../../lib/carrierChoice';
import { Banner, Icon, PageHeader } from '../../views/ui';
import { render, who, logActivity } from './common';

/**
 * Settings → Shipping (Shopify: Shipping and delivery). Zones of countries,
 * each with rates; the buyer picks a rate at checkout and it pre-fills the
 * invoice's shipping. core/shipping.ts has the rules.
 */
const r = new Hono<AppEnv>();
const MAX_RATES = 10;

/** How the form names a delivery. A local delivery is stored as 'ship' with a rule (core/localDelivery.ts). */
type FormKind = RateKind | 'local';
const KIND_LABEL: Record<FormKind, string> = { local: 'Local delivery', ship: 'Ship to an address', pickup: 'Pickup', locker: 'Locker or parcel shop' };
const PHONE_LABEL: Record<PhonePolicy, string> = { required: 'required', optional: 'optional', off: 'not asked' };
const zonePhoneText = (z: Pick<Zone, 'phone'>) => `Phone ${PHONE_LABEL[zonePhonePolicy(PHONE_POLICY, z.phone)]}`;

const rateRule = (min: number | null, max: number | null) =>
  min !== null && max !== null ? `Orders ${money(min)}–${money(max)}` : min !== null ? `Orders from ${money(min)}` : max !== null ? `Orders up to ${money(max)}` : 'All orders';

r.get('/', async (c) => {
  const zones = await shippingZones(c.env.DB, c.var.settings);
  const rest = zones.some((z) => z.countries.includes(REST_OF_WORLD));
  return render(c, 'Shipping', 'settings', (
    <div class="page-narrow">
      <PageHeader title="Shipping" back="/admin/settings" sub="Where you ship and what it costs. Buyers pick a rate at checkout; it pre-fills the invoice, and you can still change it per order.">
        <a class="btn btn-primary" href="/admin/settings/shipping/new"><Icon name="plus" />Add zone</a>
      </PageHeader>
      {!zones.length ? <Banner tone="warn" title="No shipping zones yet.">The checkout accepts every country and shipping is quoted by hand on each invoice. Add a zone below.</Banner> : null}
      {zones.length && !rest ? <p class="hint">Only countries in a zone can check out. Add a “Rest of the world” zone to ship everywhere else.</p> : null}
      {zones.map((z) => (
        <div class="card">
          <div class="card-h">
            <div><h2>{z.name}</h2><div class="muted" title={z.countries.map(countryName).join(', ')}>{describeCountries(z.countries, 6)} · {zonePhoneText(z)}</div></div>
            <a class="btn" href={`/admin/settings/shipping/${z.id}`}>Edit</a>
          </div>
          {z.rates.length ? (
            <table class="tbl mt-8">
              <thead><tr><th>Rate</th><th>Delivery</th><th>Condition</th><th class="num">Price</th></tr></thead>
              <tbody>{z.rates.map((x) => <tr><td>{x.name}</td><td class="muted">{KIND_LABEL[x.local ? 'local' : x.kind]}{x.kind === 'pickup' && x.area ? ` · ${x.area}` : ''}{x.local ? <div class="subtle fs-12">{x.local.codes.slice(0, 4).join(', ')}{x.local.codes.length > 4 ? ` and ${x.local.codes.length - 4} more` : ''}{x.local.windows.length ? <><br />{x.local.windows.map(windowText).join('; ')}</> : null}</div> : null}</td><td class="muted">{rateRule(x.minSubtotalCents, x.maxSubtotalCents)}</td><td class="num">{x.live ? <span title={`${money(x.priceCents)} when the carrier gives no price`}>From {liveName(x.live)}</span> : x.priceCents ? money(x.priceCents) : 'Free'}</td></tr>)}</tbody>
            </table>
          ) : <p class="muted">No rates: buyers in this zone can't check out.</p>}
        </div>
      ))}
      <div class="card">
        <h2 class="mb-4">Carriers you ship with</h2>
        <p class="muted mt-0">{shipChoices(c.var.settings).slice(0, -1).map((x) => x.name).join(', ') || 'None'}</p>
        <p class="m-0"><a class="btn" href="/admin/settings/shipping/carrier-list">Choose carriers</a></p>
        <p class="muted mb-0">Labels and live prices from {CARRIER_APIS.map((x) => x.name).join(', ')}: <a href="/admin/settings/shipping/carriers">set up carriers</a>.</p>
      </div>
    </div>
  ));
});

type RateRow = { id: string; name: string; price: string; min: string; max: string; wmin: string; wmax: string; del: boolean; kind: FormKind; area: string; address: string; instructions: string; live: string; mpct: string; mfix: string; codes: string; times: string; notice: string; ahead: string; closed: string };
type ZoneForm = { name: string; rest: boolean; countries: string[]; phone: ZonePhone; rates: RateRow[] };
const EMPTY_ROW: RateRow = { id: '', name: '', price: '', min: '', max: '', wmin: '', wmax: '', del: false, kind: 'ship', area: '', address: '', instructions: '', live: '', mpct: '', mfix: '', codes: '', times: '', notice: '24', ahead: '14', closed: '' };

const liveName = (l: Pick<LiveRate, 'carrier'>) => carrierApi(l.carrier)?.name ?? l.carrier;

const toForm = (z: Zone, pickup: Map<number, { address: string; instructions: string }>): ZoneForm => ({
  name: z.name, rest: z.countries.includes(REST_OF_WORLD), countries: z.countries.filter((x) => x !== REST_OF_WORLD), phone: z.phone,
  rates: z.rates.map((x) => ({ id: String(x.id), name: x.name, price: centsToInput(x.priceCents), min: centsToInput(x.minSubtotalCents), max: centsToInput(x.maxSubtotalCents), wmin: x.minWeightG === null || x.minWeightG === undefined ? '' : String(x.minWeightG), wmax: x.maxWeightG === null || x.maxWeightG === undefined ? '' : String(x.maxWeightG), del: false,
    kind: x.local ? 'local' as const : x.kind, codes: x.local?.codes.join('\n') ?? '', times: x.local?.windows.map(windowText).join('\n') ?? '', notice: String(x.local?.noticeHours ?? 24), ahead: String(x.local?.daysAhead ?? 14), closed: x.local?.closed.join('\n') ?? '',
    area: x.area, address: pickup.get(x.id)?.address ?? '', instructions: pickup.get(x.id)?.instructions ?? '',
    live: x.live ? `${x.live.carrier}:${x.live.service}` : '', mpct: x.live?.markupBps ? String(x.live.markupBps / 100) : '', mfix: x.live?.markupCents ? centsToInput(x.live.markupCents) : '' })),
});

async function readForm(c: Context<AppEnv>): Promise<ZoneForm> {
  const b = await c.req.parseBody({ all: true });
  const one = (k: string, n = 100) => str(Array.isArray(b[k]) ? (b[k] as unknown[])[0] : b[k], n);
  const list = (k: string) => (Array.isArray(b[k]) ? b[k] as unknown[] : b[k] === undefined ? [] : [b[k]]).map(String);
  const lines = (k: string, n: number) => String((Array.isArray(b[k]) ? (b[k] as unknown[])[0] : b[k]) ?? '').replace(/\r\n?/g, '\n').trim().slice(0, n);
  const rates: RateRow[] = [];
  for (let i = 0; i < MAX_RATES + 3; i++) {
    if (b[`rate_name_${i}`] === undefined) continue;
    // Read a little past the limits, so an over-long value is refused with a message instead of being cut short silently.
    rates.push({ id: one(`rate_id_${i}`, 12), name: one(`rate_name_${i}`, 100), price: one(`rate_price_${i}`, 20), min: one(`rate_min_${i}`, 20), max: one(`rate_max_${i}`, 20), wmin: one(`rate_wmin_${i}`, 12), wmax: one(`rate_wmax_${i}`, 12), del: !!b[`rate_del_${i}`],
      kind: one(`rate_kind_${i}`, 10) === 'local' ? 'local' : parseRateKind(one(`rate_kind_${i}`, 10)), codes: lines(`rate_codes_${i}`, 9000), times: lines(`rate_times_${i}`, 4000), notice: one(`rate_notice_${i}`, 5), ahead: one(`rate_ahead_${i}`, 5), closed: lines(`rate_closed_${i}`, 2000),
      area: one(`rate_area_${i}`, 100), address: one(`rate_address_${i}`, 320), instructions: one(`rate_instructions_${i}`, 520),
      live: one(`rate_live_${i}`, 40), mpct: one(`rate_mpct_${i}`, 10), mfix: one(`rate_mfix_${i}`, 20) });
  }
  return { name: one('name', 100), rest: one('scope', 10) === 'rest', countries: list('countries').slice(0, 300), phone: parseZonePhone(one('phone', 10)), rates };
}

type Clean = { name: string; countries: string[]; phone: ZonePhone; rates: { id: number | null; name: string; price: number; min: number | null; max: number | null; wmin: number | null; wmax: number | null; kind: RateKind; area: string; address: string; instructions: string; live: LiveRate | null; local: LocalRule | null }[]; remove: number[] };

const oneLine = (v: string) => v.replace(/\s+/g, ' ').trim();

function validate(f: ZoneForm, others: Zone[]): { ok: true; v: Clean } | { ok: false; error: string } {
  const name = f.name.replace(/\s+/g, ' ').trim();
  if (!name || name.length > 80) return { ok: false, error: 'Give the zone a name (up to 80 characters).' };
  let countries: string[];
  if (f.rest) {
    if (others.some((z) => z.countries.includes(REST_OF_WORLD))) return { ok: false, error: 'Another zone already covers the rest of the world.' };
    countries = [REST_OF_WORLD];
  } else {
    const known = new Set(COUNTRIES.map((x) => x.code));
    countries = [...new Set(f.countries.filter((x) => known.has(x)))];
    if (!countries.length) return { ok: false, error: 'Pick at least one country, or make this the rest-of-the-world zone.' };
    const taken = countries.filter((code) => others.some((z) => z.countries.includes(code)));
    if (taken.length) return { ok: false, error: `${taken.map(countryName).join(', ')} ${taken.length === 1 ? 'is' : 'are'} already in another zone. A country can be in one zone only.` };
  }
  const rates: Clean['rates'] = [];
  const remove: number[] = [];
  for (const row of f.rates) {
    const id = /^\d+$/.test(row.id) ? Number(row.id) : null;
    if (row.del) { if (id) remove.push(id); continue; }
    if (!row.name.trim() && !row.price.trim()) { if (id) remove.push(id); continue; }
    const rname = row.name.replace(/\s+/g, ' ').trim();
    if (!rname || rname.length > 80) return { ok: false, error: 'Each rate needs a name (up to 80 characters), e.g. “Standard” or “Insured express”.' };
    const price = parseMoney(row.price);
    if (price === null) return { ok: false, error: `“${rname}”: enter a price like 12.50, or 0 for free.` };
    const min = row.min.trim() ? parseMoney(row.min) : null;
    const max = row.max.trim() ? parseMoney(row.max) : null;
    if ((row.min.trim() && min === null) || (row.max.trim() && max === null)) return { ok: false, error: `“${rname}”: order value limits are amounts like 300 or 299.99.` };
    if (min !== null && max !== null && min > max) return { ok: false, error: `“${rname}”: the minimum is above the maximum.` };
    const wmin = row.wmin.trim() ? Number(row.wmin) : null;
    const wmax = row.wmax.trim() ? Number(row.wmax) : null;
    const badWeight = (v: number | null) => v === null || !Number.isInteger(v) || v < 0;
    if ((row.wmin.trim() && badWeight(wmin)) || (row.wmax.trim() && badWeight(wmax))) return { ok: false, error: `“${rname}”: weight limits are whole grams, like 500.` };
    if (wmin !== null && wmax !== null && wmin > wmax) return { ok: false, error: `“${rname}”: the minimum weight is above the maximum.` };
    // Pickup: a public area, and an address and instructions the buyer sees only once the order is paid.
    // Other kinds keep none of the three, so an address typed and then switched away from is not kept.
    let area = '', address = '', instructions = '';
    if (row.kind === 'pickup') {
      area = oneLine(row.area); address = oneLine(row.address); instructions = row.instructions.replace(/[ \t]+/g, ' ').replace(/\r/g, '').trim();
      if (!area || area.length > 80) return { ok: false, error: `“${rname}”: a pickup needs an area buyers see before they pay (up to 80 characters), e.g. “Kreuzberg, Berlin”.` };
      if (!address || address.length > 300) return { ok: false, error: `“${rname}”: a pickup needs the pickup address (up to 300 characters). Buyers see it only once they have paid.` };
      if (instructions.length > 500) return { ok: false, error: `“${rname}”: pickup instructions are up to 500 characters.` };
      if (address.toLowerCase() === area.toLowerCase()) return { ok: false, error: `“${rname}”: the area is shown before payment, so it should not be the whole address.` };
    }
    // The shop's own deliveries: where, and when.
    let local: LocalRule | null = null;
    if (row.kind === 'local') {
      const codes = parseCodes(row.codes), times = parseWindows(row.times), notice = Number(row.notice || 24), ahead = Number(row.ahead || 14), closed = row.closed.split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean);
      if (!codes.ok) return { ok: false, error: `“${rname}”: ${codes.error}` };
      if (!codes.codes.length) return { ok: false, error: `“${rname}”: enter the postal codes you deliver to, one per line. 101* stands for all that begin with 101.` };
      if (!times.ok) return { ok: false, error: `“${rname}”: ${times.error}` };
      if (!Number.isInteger(notice) || notice < 0 || notice > LOCAL_LIMITS.noticeHours) return { ok: false, error: `“${rname}”: the notice is a whole number of hours, up to ${LOCAL_LIMITS.noticeHours}.` };
      if (!Number.isInteger(ahead) || ahead < 1 || ahead > LOCAL_LIMITS.daysAhead) return { ok: false, error: `“${rname}”: buyers can order from 1 to ${LOCAL_LIMITS.daysAhead} days ahead.` };
      const wrong = closed.find((x) => !isShipDate(x));
      if (wrong) return { ok: false, error: `“${rname}”: “${wrong.slice(0, 20)}” is not a date like 2027-12-24.` };
      if (row.live) return { ok: false, error: `“${rname}”: a carrier’s price is for its own deliveries, not yours. Pick a fixed price.` };
      local = { codes: codes.codes, windows: times.windows, noticeHours: notice, daysAhead: ahead, closed: [...new Set(closed)].sort().slice(0, 100) };
    }
    let live: LiveRate | null = null;
    if (row.live) {
      const [cid, sid] = row.live.split(':');
      const api = carrierApi(cid), service = serviceOf(api, sid ?? '');
      if (!api?.quote || !service) return { ok: false, error: `“${rname}”: that carrier price isn’t available. Pick another.` };
      if (api.currency && api.currency !== CURRENCY) return { ok: false, error: `“${rname}”: ${api.name} gives prices in ${api.currency} and this shop sells in ${CURRENCY}, so its prices can’t be used. Use a fixed price.` };
      if (service.rateKind !== row.kind) return { ok: false, error: `“${rname}”: “${api.name}: ${service.label.toLowerCase()}” needs the delivery “${KIND_LABEL[service.rateKind]}”.` };
      if (api.country && (countries.length !== 1 || countries[0] !== api.country)) return { ok: false, error: `“${rname}”: ${api.name} gives prices for ${countryName(api.country)} only. Make a zone with just ${countryName(api.country)} for it.` };
      if (price < 1) return { ok: false, error: `“${rname}”: enter the price to charge when ${api.name} gives none. It can’t be 0.` };
      const pct = row.mpct.trim().replace(',', '.'), fix = row.mfix.trim() ? parseMoney(row.mfix) : 0;
      if (pct && !(/^\d{1,3}(\.\d{1,2})?$/.test(pct))) return { ok: false, error: `“${rname}”: the extra percentage is a number like 10 or 7.5.` };
      if (fix === null) return { ok: false, error: `“${rname}”: the extra amount is a price like 5.00.` };
      live = { carrier: api.id, service: service.id, markupBps: Math.round(Number(pct || 0) * 100), markupCents: fix };
    }
    rates.push({ id, name: rname, price, min, max, wmin, wmax, kind: row.kind === 'local' ? 'ship' : row.kind, area, address, instructions, live, local });
  }
  if (!rates.length) return { ok: false, error: 'Add at least one rate.' };
  if (rates.length > MAX_RATES) return { ok: false, error: `Up to ${MAX_RATES} rates per zone.` };
  return { ok: true, v: { name, countries, phone: f.phone, rates, remove } };
}

export const CountryPicker = ({ selected, taken, of = 'zone' }: { selected: string[]; taken: Map<string, string>; of?: string }) => (
  <div class="field">
    <label for="z-filter">Countries</label>
    <input id="z-filter" type="search" placeholder="Filter countries" data-country-filter autocomplete="off" />
    <div class="country-list" role="group" aria-label="Countries">
      {COUNTRIES.map((x) => {
        const other = taken.get(x.code);
        return (
          <label class={`check${other ? ' subtle' : ''}`} data-country={x.name.toLowerCase()} title={other ? `In ${other}` : undefined}>
            <input type="checkbox" name="countries" value={x.code} checked={selected.includes(x.code)} disabled={!!other} /> {x.name}{other ? <span class="subtle"> · {other}</span> : null}
          </label>
        );
      })}
    </div>
    <span class="hint"><span data-country-count>{selected.length}</span> selected. Countries already in another {of} are greyed out.</span>
  </div>
);


const ZonePage = (c: Context<AppEnv>, opts: { f: ZoneForm; others: Zone[]; id?: number; error?: string }) => {
  const { f, others, id, error } = opts;
  const taken = new Map<string, string>();
  for (const z of others) for (const code of z.countries) taken.set(code, z.name);
  const rows = [...f.rates, ...Array.from({ length: f.rates.length ? 1 : 2 }, () => ({ ...EMPTY_ROW }))].slice(0, MAX_RATES + 2);
  const restTaken = others.some((z) => z.countries.includes(REST_OF_WORLD));
  // Live prices show up only once a carrier is set up, or on a rate that already has one.
  const parcels = parseCarrierSettings(c.var.settings.carrier_settings);
  const ready = readyCarriers(c.env, parcels).filter((x) => x.quote);
  const offered = ready.filter((x) => !x.currency || x.currency === CURRENCY);
  const liveOptions = CARRIER_APIS.flatMap((x) => x.services.map((s) => ({ value: `${x.id}:${s.id}`, text: `Price from ${x.name}: ${s.label.toLowerCase()}`, on: offered.includes(x) })));
  const showLive = offered.length > 0 || rows.some((x) => x.live);
  return render(c, id ? f.name : 'Add zone', 'settings', (<>
    <form class="page-narrow" method="post" action={id ? `/admin/settings/shipping/${id}` : '/admin/settings/shipping/new'}>
      <PageHeader title={id ? f.name : 'Add shipping zone'} back="/admin/settings/shipping" />
      {error ? <div class="flash flash-err" role="alert">{error}</div> : null}
      <div class="card">
        <div class="field"><label for="z-name">Zone name</label><input id="z-name" type="text" name="name" value={f.name} required maxlength={80} placeholder="Europe" /><span class="hint">Only you see it.</span></div>
        <span class="lbl">Countries in this zone</span>
        <div class="hstack" style="gap:14px;margin-bottom:10px">
          <label class="check"><input type="radio" name="scope" value="list" checked={!f.rest} /> Specific countries</label>
          <label class={`check${restTaken && !f.rest ? ' subtle' : ''}`}><input type="radio" name="scope" value="rest" checked={f.rest} disabled={restTaken && !f.rest} /> Rest of the world{restTaken && !f.rest ? ' (another zone)' : ''}</label>
        </div>
        <div id="country-picker" hidden={f.rest}><CountryPicker selected={f.countries} taken={taken} /></div>
        <div class="field mt-8">
          <label for="z-phone">Phone number at checkout</label>
          <select id="z-phone" name="phone">
            <option value="" selected={f.phone === ''}>Same as the store setting ({PHONE_LABEL[PHONE_POLICY]})</option>
            <option value="optional" selected={f.phone === 'optional'}>Optional in this zone</option>
            <option value="off" selected={f.phone === 'off'}>Don't ask for a phone in this zone</option>
          </select>
          <span class="hint">A zone can only ask for less than the store setting in <a href="/admin/settings/checkout-text">Checkout text</a>, never more. Not asked means a phone sent anyway is not kept.</span>
        </div>
      </div>
      <div class="card">
        <h2 class="mb-4">Rates</h2>
        <p class="muted mt-0">The buyer picks one at checkout. Limit a rate to an order value (after discounts) for things like “Free over 300”, or to a weight range for things like “Standard up to 500 g”. Prices in {CURRENCY}; 0 is free. Unweighed products count as 0 g.</p>
        <div class="rate-grid">
          <span class="lbl">Name</span><span class="lbl">Price</span><span class="lbl">From order value</span><span class="lbl">Up to</span><span class="lbl">From weight (g)</span><span class="lbl">Up to</span><span class="lbl" aria-hidden="true"></span>
          {rows.map((x, i) => (
            <>
              <input type="hidden" name={`rate_id_${i}`} value={x.id} />
              <input type="text" name={`rate_name_${i}`} value={x.name} maxlength={80} placeholder={i === 0 ? 'Standard' : 'Another rate'} aria-label={`Rate ${i + 1} name`} />
              <input type="text" name={`rate_price_${i}`} value={x.price} inputmode="decimal" placeholder="0.00" aria-label={`Rate ${i + 1} price`} />
              <input type="text" name={`rate_min_${i}`} value={x.min} inputmode="decimal" placeholder="—" aria-label={`Rate ${i + 1} minimum order value`} />
              <input type="text" name={`rate_max_${i}`} value={x.max} inputmode="decimal" placeholder="—" aria-label={`Rate ${i + 1} maximum order value`} />
              <input type="text" name={`rate_wmin_${i}`} value={x.wmin} inputmode="numeric" placeholder="—" aria-label={`Rate ${i + 1} minimum weight in grams`} />
              <input type="text" name={`rate_wmax_${i}`} value={x.wmax} inputmode="numeric" placeholder="—" aria-label={`Rate ${i + 1} maximum weight in grams`} />
              {x.id ? <label class="check" title="Delete this rate"><input type="checkbox" name={`rate_del_${i}`} value="1" checked={x.del} /> Delete</label> : <span />}
              <div class="rate-more" data-rate-more>
                <select name={`rate_kind_${i}`} aria-label={`Rate ${i + 1} delivery`}>
                  {(['ship', 'local', 'pickup', 'locker'] as const).map((k) => <option value={k} selected={x.kind === k}>{KIND_LABEL[k]}</option>)}
                </select>
                <input type="text" name={`rate_area_${i}`} value={x.area} maxlength={80} placeholder="Pickup area, shown before payment" aria-label={`Rate ${i + 1} pickup area, shown before payment`} data-pickup-only hidden={x.kind !== 'pickup'} />
                <input type="text" name={`rate_address_${i}`} value={x.address} maxlength={300} placeholder="Pickup address, shown only once paid" aria-label={`Rate ${i + 1} pickup address, shown only once the order is paid`} data-pickup-only hidden={x.kind !== 'pickup'} />
                <input type="text" name={`rate_instructions_${i}`} value={x.instructions} maxlength={500} placeholder="Instructions, shown only once paid (optional)" aria-label={`Rate ${i + 1} pickup instructions, shown only once the order is paid`} data-pickup-only hidden={x.kind !== 'pickup'} />
                <div class="local-fields" data-local-only hidden={x.kind !== 'local'}>
                  <div class="field"><label for={`r-codes-${i}`}>Postal codes you deliver to</label><textarea id={`r-codes-${i}`} name={`rate_codes_${i}`} rows={4} maxlength={9000} placeholder={'10115\n101*\n10115 to 10119'}>{x.codes}</textarea></div>
                  <div class="field"><label for={`r-times-${i}`}>Delivery times (optional)</label><textarea id={`r-times-${i}`} name={`rate_times_${i}`} rows={4} maxlength={4000} placeholder={'Mon-Fri 17:00-20:00\nSat 10:00-14:00 max 5'}>{x.times}</textarea></div>
                  <div class="field"><label for={`r-notice-${i}`}>Hours of notice</label><input id={`r-notice-${i}`} type="number" name={`rate_notice_${i}`} value={x.notice} min="0" max={String(LOCAL_LIMITS.noticeHours)} /></div>
                  <div class="field"><label for={`r-ahead-${i}`}>Days ahead</label><input id={`r-ahead-${i}`} type="number" name={`rate_ahead_${i}`} value={x.ahead} min="1" max={String(LOCAL_LIMITS.daysAhead)} /></div>
                  <div class="field"><label for={`r-closed-${i}`}>Days without delivery (optional)</label><textarea id={`r-closed-${i}`} name={`rate_closed_${i}`} rows={2} maxlength={2000} placeholder="2027-12-24">{x.closed}</textarea></div>
                </div>
                {showLive ? <>
                  <select name={`rate_live_${i}`} aria-label={`Rate ${i + 1} price source`}>
                    <option value="">Fixed price</option>
                    {liveOptions.filter((l) => l.on || l.value === x.live).map((l) => <option value={l.value} selected={l.value === x.live}>{l.text}</option>)}
                  </select>
                  <input type="text" name={`rate_mpct_${i}`} value={x.mpct} inputmode="decimal" placeholder="Extra %" aria-label={`Rate ${i + 1} percentage added to the carrier's price`} />
                  <input type="text" name={`rate_mfix_${i}`} value={x.mfix} inputmode="decimal" placeholder="Extra amount" aria-label={`Rate ${i + 1} amount added to the carrier's price`} />
                </> : null}
              </div>
            </>
          ))}
        </div>
        <p class="hint mt-8">Save to get another empty row.</p>
        {showLive ? <p class="hint"><b>Price from a carrier</b>: checkout asks the carrier for the price of the buyer's parcel, then adds your extra percentage and amount. The rate's own price is charged whenever the carrier doesn't answer within a few seconds, and for subscription renewals and orders you make here, so set it to what a delivery usually costs.</p> : null}
        {offered.some((x) => !x.country) ? <p class="hint">{offered.filter((x) => !x.country).map((x) => `${x.name}${x.testMode?.(parcels) ? ' (in test mode: its prices are not used)' : ''}`).join(', ')}: the price is used only when the carrier answers in {CURRENCY}, and the buyer's city and postal code are needed for it. Give a zone only services the carrier offers there.</p> : null}
        {ready.length > offered.length ? <p class="hint">{ready.filter((x) => !offered.includes(x)).map((x) => `${x.name} gives prices in ${x.currency}`).join('; ')}, and this shop sells in {CURRENCY}. Without an exchange rate to go by, only labels are available.</p> : null}
        <p class="hint"><b>Local delivery</b> is for orders you bring yourself. Only buyers at these postal codes see it: one code per line, <code>101*</code> for all that begin with 101, or <code>10115 to 10119</code>. With delivery times, the buyer picks one. <code>max 5</code> closes a time after 5 orders that day. Times are in your shop’s time zone.</p>
        <p class="hint">Delivery: <b>Ship to an address</b> asks for a street address. <b>Pickup</b> asks for none: before payment the buyer sees only the area; the pickup address, your instructions and a pickup code for the order appear on their order page and in the payment email once it is paid. <b>Locker or parcel shop</b> asks for the locker or parcel shop id instead of a street address. Pickup and locker rates are offered only when the buyer picks them, and not for subscriptions.</p>
      </div>
      <div class="save-bar">
        <a class="btn" href="/admin/settings/shipping">Cancel</a>
        <button class="btn btn-primary" type="submit">Save zone</button>
      </div>
    </form>
    {id ? <form class="page-narrow" method="post" action={`/admin/settings/shipping/${id}/delete`} data-confirm={`Delete the zone ${f.name}? Its countries can't check out until they're in another zone.`} style="padding-top:0"><button class="btn btn-danger" type="submit">Delete zone</button></form> : null}
  </>));
};

async function saveZone(c: Context<AppEnv>, id: number | null, v: Clean): Promise<number> {
  const db = c.env.DB;
  const t = Date.now();
  let zoneId = id;
  if (zoneId === null) {
    const pos = (await db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS p FROM shipping_zones').first<{ p: number }>())?.p ?? 0;
    // The rest of the world goes last, so the list reads like the matching order.
    zoneId = (await db.prepare('INSERT INTO shipping_zones (name, countries, position, created_at) VALUES (?1, ?2, ?3, ?4) RETURNING id')
      .bind(v.name, JSON.stringify(v.countries), v.countries.includes(REST_OF_WORLD) ? 1000 : pos, t).first<{ id: number }>())!.id;
  }
  const live = (x: Clean['rates'][number]) => [x.live?.carrier ?? '', x.live?.service ?? '', x.live?.markupBps ?? 0, x.live?.markupCents ?? 0,
    x.local?.codes.join('\n') ?? '', JSON.stringify(x.local?.windows ?? []), x.local?.noticeHours ?? 24, x.local?.daysAhead ?? 14, x.local?.closed.join('\n') ?? ''];
  const stmts = [
    db.prepare('UPDATE shipping_zones SET name = ?1, countries = ?2, phone = ?3 WHERE id = ?4').bind(v.name, JSON.stringify(v.countries), v.phone, zoneId),
    ...v.remove.map((rid) => db.prepare('DELETE FROM shipping_rates WHERE id = ?1 AND zone_id = ?2').bind(rid, zoneId)),
    ...v.rates.map((x, i) => (x.id
      ? db.prepare(`UPDATE shipping_rates SET name = ?1, price_cents = ?2, min_subtotal_cents = ?3, max_subtotal_cents = ?4, min_weight_g = ?5, max_weight_g = ?6, position = ?7,
          kind = ?10, pickup_area = ?11, pickup_address = ?12, pickup_instructions = ?13, live_carrier = ?14, live_service = ?15, live_markup_bps = ?16, live_markup_cents = ?17,
          local_codes = ?18, local_windows = ?19, local_notice_h = ?20, local_days = ?21, local_closed = ?22 WHERE id = ?8 AND zone_id = ?9`).bind(x.name, x.price, x.min, x.max, x.wmin, x.wmax, i, x.id, zoneId, x.kind, x.area, x.address, x.instructions, ...live(x))
      : db.prepare(`INSERT INTO shipping_rates (zone_id, name, price_cents, min_subtotal_cents, max_subtotal_cents, min_weight_g, max_weight_g, position, kind, pickup_area, pickup_address, pickup_instructions, live_carrier, live_service, live_markup_bps, live_markup_cents, local_codes, local_windows, local_notice_h, local_days, local_closed)
          VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21)`).bind(zoneId, x.name, x.price, x.min, x.max, x.wmin, x.wmax, i, x.kind, x.area, x.address, x.instructions, ...live(x)))),
  ];
  await db.batch(stmts);
  return zoneId;
}

r.get('/new', async (c) => {
  const zones = await shippingZones(c.env.DB, c.var.settings);
  return ZonePage(c, { f: { name: '', rest: false, countries: [], phone: '', rates: [] }, others: zones });
});

r.post('/new', async (c) => {
  const zones = await shippingZones(c.env.DB, c.var.settings);
  const f = await readForm(c);
  const res = validate(f, zones);
  if (!res.ok) return ZonePage(c, { f, others: zones, error: res.error });
  const id = await saveZone(c, null, res.v);
  await logActivity(c, `shipping zone created: ${id}`);
  flash(c, 'ok', 'Zone saved.');
  return c.redirect('/admin/settings/shipping', 303);
});

const zoneOf = async (c: Context<AppEnv>) => {
  const zones = await shippingZones(c.env.DB, c.var.settings);
  const id = Number(c.req.param('id'));
  const zone = zones.find((z) => z.id === id) ?? null;
  return { zone, others: zones.filter((z) => z.id !== id) };
};

r.get('/:id', async (c) => {
  const { zone, others } = await zoneOf(c);
  if (!zone) return c.notFound();
  return ZonePage(c, { f: toForm(zone, await zonePickupFields(c.env.DB, zone.id)), others, id: zone.id });
});

r.post('/:id', async (c) => {
  const { zone, others } = await zoneOf(c);
  if (!zone) return c.notFound();
  const f = await readForm(c);
  const res = validate(f, others);
  if (!res.ok) return ZonePage(c, { f, others, id: zone.id, error: res.error });
  // Only this zone's own rates can be updated or deleted.
  const own = new Set(zone.rates.map((x) => x.id));
  res.v.rates = res.v.rates.map((x) => (x.id && !own.has(x.id) ? { ...x, id: null } : x));
  res.v.remove = res.v.remove.filter((x) => own.has(x));
  await saveZone(c, zone.id, res.v);
  await logActivity(c, `shipping zone edited: ${zone.id}`);
  flash(c, 'ok', 'Zone saved.');
  return c.redirect('/admin/settings/shipping', 303);
});

r.post('/:id/delete', async (c) => {
  const { zone } = await zoneOf(c);
  if (!zone) return c.notFound();
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM shipping_rates WHERE zone_id = ?1').bind(zone.id),
    c.env.DB.prepare('DELETE FROM shipping_zones WHERE id = ?1').bind(zone.id),
  ]);
  await logActivity(c, `shipping zone deleted: ${zone.id}`);
  flash(c, 'ok', `${zone.name} deleted.`);
  return c.redirect('/admin/settings/shipping', 303);
});

export default r;
