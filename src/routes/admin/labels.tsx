// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { AppEnv, OrderView } from '../../types';
import { flash } from '../../lib/auth';
import { CURRENCY } from '../../core/catalog';
import { splitKey } from '../../core/catalog';
import { countryCode, countryName } from '../../core/countries';
import { lineStockText, orderStockAt } from '../../core/locations';
import { remaining, shippedQuantities } from '../../core/shipments';
import { carrierApi, readyCarriers, serviceOf } from '../../lib/parcels';
import { customsValues, needsCustoms, productCustoms, type CustomsInput, type ProductCustoms } from '../../lib/parcels/customs';
import { splitStation } from '../../lib/parcels/dhlpaket';
import { fitLines, needsState } from '../../lib/parcels/rest';
import { keptKinds } from '../../lib/parcels/files';
import { buyLabel, cancelLabel, dropLabel, isStale, labelFile, labelOf, labelReference, labelsOf, parcelLines, recoverLabel, type LabelRow, type LabelStatus } from '../../lib/parcels/labels';
import { inParcelRange, PARCEL_RANGES, parseCarrierSettings } from '../../lib/parcels/settings';
import type { CarrierApi, CarrierCtx, CarrierService, ExportReason, LabelDoc, LockerSize } from '../../lib/parcels/types';
import { getLines, getOrder } from '../../lib/orders';
import { awaitsBalance } from '../../core/deposits';
import { centsToInput, money, fmtDate, parseMoney, str } from '../../lib/util';
import { Banner, PageHeader } from '../../views/ui';
import { logAccess, render, who } from './common';

/** Labels of one order: /admin/orders/<id>/labels… (the Orders permission). lib/parcels/labels.ts does the work. */
const r = new Hono<AppEnv>();

const carrierCtx = (c: Context<AppEnv>): CarrierCtx => ({ env: c.env, settings: parseCarrierSettings(c.var.settings.carrier_settings), fetchImpl: fetch });
const back = (c: Context<AppEnv>, id: string) => c.redirect(`/admin/orders/${id}`, 303);
const waiter = (c: Context<AppEnv>) => { try { return c.executionCtx; } catch { return null; } };

/** Carriers that are set up and deliver in the buyer's country. */
const carriersFor = (c: Context<AppEnv>, o: OrderView): CarrierApi[] =>
  o.status !== 'paid' || awaitsBalance(o) || o.shipping_kind === 'pickup' || o.pii_erased_at ? []
    : readyCarriers(c.env, parseCarrierSettings(c.var.settings.carrier_settings)).filter((x) => x.createLabel && (x.country ? x.country === countryCode(o.buyer_country ?? '') : countryCode(o.buyer_country ?? '')));

const BADGE: Record<LabelStatus, [string, string]> = {
  creating: ['b-info', 'Being made'], unknown: ['b-warn', 'Check needed'], waiting: ['b-info', 'No tracking number yet'], created: ['b-ok', 'Made'],
  cancelling: ['b-info', 'Being cancelled'], cancelled: ['', 'Cancelled'], failed: ['b-bad', 'Refused'],
};

export type LabelSectionData = { labels: LabelRow[]; carriers: CarrierApi[]; /** Files the shop keeps, as "<label id>:<kind>". */ files: Set<string> };
export const loadLabels = async (c: Context<AppEnv>, o: OrderView): Promise<LabelSectionData> => {
  const labels = await labelsOf(c.env.DB, o.id);
  return { labels, carriers: carriersFor(c, o), files: labels.length ? await keptKinds(c.env.DB, o.id) : new Set() };
};

/** Part of the order page's item card. Nothing at all for a shop that has set no carrier up. */
export const LabelSection = ({ o, d, blocked }: { o: OrderView; d: LabelSectionData; /** A change of the items waits for payment. */ blocked: boolean }) => {
  const open = d.labels.some((l) => ['creating', 'unknown', 'waiting', 'cancelling'].includes(l.status));
  const offer = !open && !blocked ? d.carriers.filter((x) => x.country).flatMap((x) => x.services.map((s) => ({ x, s }))) : [];
  // A worldwide carrier has many services: one button, and the service is picked on the form.
  const world = !open && !blocked ? d.carriers.filter((x) => !x.country) : [];
  // The kind of delivery the buyer picked comes first.
  offer.sort((a, b) => Number(b.s.rateKind === o.shipping_kind) - Number(a.s.rateKind === o.shipping_kind));
  if (!d.labels.length && !offer.length && !world.length) return null;
  const url = (l: LabelRow, what: string) => `/admin/orders/${o.id}/labels/${l.id}/${what}`;
  return (
    <div class="card-section" data-labels>
      <h3 class="mb-8">Shipping labels</h3>
      {d.labels.slice(0, 10).map((l) => {
        const api = carrierApi(l.carrier);
        const name = api?.name ?? l.carrier;
        const stale = isStale(l);
        const lost = l.status === 'unknown' || (l.status === 'creating' && stale);
        const [tone, text] = lost ? BADGE.unknown : BADGE[l.status];
        // A carrier that gives the file once, and that file is gone (lost with the answer, or older than it is kept).
        const noFile = !!api?.fileOnce && !d.files.has(`${l.id}:label`);
        const made = l.status === 'created' || l.status === 'waiting' || (l.status === 'cancelling' && stale);
        return (
          <div class="parcel-line">
            <div><span class={`badge ${tone}`}>{text}</span> {l.test ? <><span class="badge b-warn">Test, not a real label</span> </> : null}{name}{serviceOf(api, l.service) ? `, ${serviceOf(api, l.service)!.label.toLowerCase()}` : ''} <span class="mono">{l.tracking_number}</span> <span class="subtle fs-12">label {l.id} · {fmtDate(l.created_at)}{l.cost_cents !== null ? ` · ${centsToInput(l.cost_cents)} ${l.currency}` : ''}</span></div>
            {lost ? <p class="muted mt-8">{name} gave no clear answer, so this label may exist. {api?.findNeedsNumber ? <>Open your {name} account and look for {l.carrier === 'nova_poshta' ? <>a waybill with the client order number <b>{l.id}</b></> : <>a shipment with the reference <span class="mono">{labelReference(o.id, l.id)}</span></>}. If it is there, enter its number here.</> : <>“Check again” looks for the reference <span class="mono">{labelReference(o.id, l.id)}</span>.</>} If it was never made, close it and make a new one.</p> : null}
            {l.status === 'waiting' && l.tracking_number && noFile ? <p class="muted mt-8">{name} made this label, but its file is lost and {name} gives it only once. {api?.cancelLabel ? 'Cancel' : 'Close'} it and make a new one.</p> : null}
            {made && !api?.cancelLabel && api?.noCancel ? <p class="muted mt-8">{api.noCancel}</p> : null}
            {l.status === 'created' && !l.shipment_id && !l.test ? <p class="muted mt-8">This label is not on the order. Cancel it if you don't need it.</p> : null}
            {l.status === 'creating' && !stale ? <p class="muted mt-8">Waiting for {name}. Reload the page in a moment.</p> : null}
            <div class="hstack mt-8">
              {made && l.tracking_number && !noFile ? <a class="btn" href={url(l, 'file')} download>Download label</a> : null}
              {made && d.files.has(`${l.id}:customs`) ? <a class="btn" href={url(l, 'customs')} download>Download customs declaration</a> : null}
              {made && d.files.has(`${l.id}:invoice`) ? <a class="btn" href={url(l, 'invoice')} download>Download customs invoice</a> : null}
              {lost || (l.status === 'waiting' && !(l.tracking_number && noFile)) ? (
                <form class="inline hstack" method="post" action={url(l, 'check')}>
                  {lost && api?.findNeedsNumber ? <input type="text" name="number" inputmode="numeric" maxlength={30} aria-label={l.carrier === 'nova_poshta' ? 'Waybill number' : 'Shipment number'} placeholder={l.carrier === 'nova_poshta' ? 'Waybill number' : 'Shipment number'} required /> : null}
                  <button class="btn" type="submit">Check again</button>
                </form>
              ) : null}
              {made && api?.cancelLabel ? <form class="inline" method="post" action={url(l, 'cancel')} data-confirm={`Cancel this label with ${name}? ${l.test ? 'It was only a test.' : "Its parcel is taken off the order and can't use this tracking number."}`}><button class="btn btn-critical" type="submit">Cancel label</button></form> : null}
              {lost || made ? <form class="inline" method="post" action={url(l, 'close')} data-confirm={`Close this label here only? ${name} is not told: do this when it was never made, or when you already cancelled it in your account.`}><button class="btn btn-plain" type="submit">Close here only</button></form> : null}
            </div>
          </div>
        );
      })}
      {offer.length || world.length ? <><p class="muted mt-8">Make a label with your own carrier account. The buyer's name, phone and address go to the carrier.</p>
        <div class="hstack" style="flex-wrap:wrap">{offer.map(({ x, s }) => <a class="btn" href={`/admin/orders/${o.id}/labels/new?with=${x.id}:${s.id}`}>{x.name}: {s.label.toLowerCase()}</a>)}{world.map((x) => <a class="btn" href={`/admin/orders/${o.id}/labels/new?with=${x.id}`}>{x.name}</a>)}</div></> : null}
    </div>
  );
};

const chosen = (c: Context<AppEnv>, o: OrderView, v: unknown): { api: CarrierApi; service: CarrierService } | null => {
  const [id, sid] = String(v ?? '').split(':');
  const api = carriersFor(c, o).find((x) => x.id === id) ?? null;
  const service = api && !api.country && !sid ? api.services[0] : serviceOf(api, sid ?? '');
  return api && service ? { api, service } : null;
};

/** "вул. Прикладна 5, кв. 12" → street, building, flat. Only a first guess: staff see and correct it. */
export function splitAddress(v: string): { street: string; building: string; flat: string } {
  const m = /^(.*?[^\d\s,])[\s,]+(\d+[^\s,/]*)(?:\s*(?:\/|,|\s)\s*(?:кв\.?|кварт[а-яії]*|m\.?|lok\.?|apt\.?)?\s*(\d+\S*))?\s*$/iu.exec(v.trim());
  return m ? { street: m[1].trim(), building: m[2], flat: m[3] ?? '' } : { street: v.trim(), building: '', flat: '' };
}
const branchIn = (v: string) => /^\s*№?\s*(\d{1,5})\s*$/.exec(v)?.[1] ?? /(?:відділення|отделение|branch|№|#)\D{0,6}(\d{1,5})\b/iu.exec(v)?.[1] ?? '';

const CUSTOMS_REASONS: Record<ExportReason, string> = { sale: 'Sale', gift: 'Gift', sample: 'Sample' };

/** The form for a worldwide carrier: one address of up to two lines, a service, and customs papers when a border needs them. */
async function worldForm(c: Context<AppEnv>, o: OrderView, api: CarrierApi) {
  const db = c.env.DB;
  const s = parseCarrierSettings(c.var.settings.carrier_settings);
  const country = countryCode(o.buyer_country ?? '')!;
  const lines = parcelLines(await getLines(db, o.id));
  const left = remaining(lines, await shippedQuantities(db, o.id));
  const weight = lines.reduce((a, l) => a + left[l.slug] * (l.weightG || s.parcel.itemWeightG), 0);
  const stockAt = await orderStockAt(db, o.id);
  const places = new Set(stockAt.map((x) => x.locationId)).size;
  // The service the buyer paid for, when the rate they picked was priced by this carrier.
  const paidFor = o.shipping_rate_id ? await db.prepare('SELECT live_service FROM shipping_rates WHERE id = ?1 AND live_carrier = ?2').bind(o.shipping_rate_id, api.id).first<{ live_service: string }>() : null;
  // A buyer in Germany may have typed a Packstation, in the field for a locker or as the address.
  const typed = (o.buyer_locker || o.buyer_address || '').replace(/\s+/g, ' ').trim(), station = api.id === 'dhl_paket' && country === 'DE' ? splitStation(typed) : null;
  const address = o.buyer_locker && !station ? '' : typed;
  const fitted = station ? [station.street, station.line2] : fitLines([address], 35, 2) ?? [address, ''];
  const papers = needsCustoms(s.sender, { country, postalCode: o.buyer_postal_code ?? '' });
  const values = papers ? customsValues(o, lines) : {};
  const known = papers ? await productCustoms(db, lines.map((l) => splitKey(l.slug).slug)) : new Map<string, ProductCustoms>();
  const field = (id: string, label: string, value: string, max: number, p: { required?: boolean; type?: string; hint?: string } = {}) => (
    <div class="field"><label for={id}>{label}</label><input id={id} name={id} type={p.type ?? 'text'} maxlength={max} value={value} required={p.required ?? true} autocomplete="off" />{p.hint ? <span class="hint">{p.hint}</span> : null}</div>
  );
  return render(c, `Label for ${o.id}`, 'orders', (
    <form class="page-narrow" method="post" action={`/admin/orders/${o.id}/labels`}>
      <PageHeader title={`${api.name} label`} back={`/admin/orders/${o.id}`} sub={`Label for order ${o.id}. ${api.name} bills your account.`}>
        <button class="btn btn-primary" type="submit">Create label</button>
      </PageHeader>
      {api.testMode?.(s) ? <Banner tone="warn" title="Test mode">This label is made in {api.name}'s test environment. Don't put it on a parcel. The order stays unshipped, and the buyer gets no email.</Banner> : null}
      <input type="hidden" name="with" value={api.id} />
      <input type="hidden" name="form_key" value={crypto.randomUUID()} />
      <div class="card">
        <h2 class="mb-4">Recipient</h2>
        <p class="muted mt-0">To {countryName(country)}. {typed ? <>The buyer typed: {[typed, o.buyer_city, o.buyer_postal_code].filter(Boolean).join(', ')}. </> : null}Use Latin letters: the label is read abroad.{api.id === 'dhl_paket' && country === 'DE' ? ' For a Packstation, write “Packstation 118” as the address and the post number (Postnummer) in the second line.' : ''}</p>
        <div class="row">
          {field('name', 'Name', o.buyer_name, 35)}
          {field('phone', 'Phone', o.buyer_phone ?? '', 20, { type: 'tel', required: !api.phoneOptional, hint: api.phoneOptional ? 'With the country code. Not sent for a parcel inside Germany.' : 'With the country code.' })}
          {field('street', 'Address', fitted[0], 90)}
          {field('line2', 'Address, second line (optional)', fitted[1] ?? '', 90, { required: false })}
          {field('city', 'City', o.buyer_city || station?.city || '', 35)}
          {field('postcode', 'Postal code', o.buyer_postal_code || station?.postalCode || '', 10, { required: false, hint: 'Leave empty only where there are none.' })}
          {needsState(country) ? field('region', 'State or province code', '', 2, { hint: 'Two letters, like CA.' }) : null}
          {field('email', 'Email (optional)', api.askEmail ? '' : o.buyer_email, 80, { type: 'email', required: false, hint: api.askEmail ? `Only if the buyer agreed that ${api.name} gets it. ${api.name} then emails them about the delivery.` : `Passed on to ${api.name} for the delivery.` })}
        </div>
      </div>
      <div class="card">
        <h2 class="mb-4">Parcel</h2>
        {places > 1 ? <p class="muted mt-0">This order's stock is in {places} places. The label is for a parcel from the sender in <a href="/admin/settings/shipping/carriers">Carriers</a>.</p> : null}
        <div class="field"><label for="service">Service</label><select id="service" name="service">{api.services.map((x) => <option value={x.id} selected={x.id === paidFor?.live_service}>{x.label}</option>)}</select><span class="hint">Not every service goes everywhere. {api.name} says so when this one doesn't, and nothing is made.</span></div>
        {lines.reduce((n, l) => n + l.quantity, 0) > 1 ? (
          <fieldset class="parcel mb-12">
            <legend class="lbl">Items in this parcel</legend>
            {lines.map((l, i) => left[l.slug] > 0 ? (
              <div class="parcel-row"><label for={`qty-${i}`}>{l.name} <span class="muted">· {left[l.slug]} left to ship{places > 1 && lineStockText(l, stockAt) ? ` · stock from ${lineStockText(l, stockAt)}` : ''}</span></label><input id={`qty-${i}`} type="number" name={`qty_${i}`} min="0" max={left[l.slug]} step="1" value={left[l.slug]} /></div>
            ) : null)}
            <span class="hint">Lower a number to ship only part of the order now. Check the weight too.</span>
          </fieldset>
        ) : null}
        <div class="row">
          {([['weight', 'Weight (g)', Math.max(1, weight), PARCEL_RANGES.weightG], ['length', 'Length (cm)', s.parcel.lengthCm, PARCEL_RANGES.sizeCm], ['width', 'Width (cm)', s.parcel.widthCm, PARCEL_RANGES.sizeCm], ['height', 'Height (cm)', s.parcel.heightCm, PARCEL_RANGES.sizeCm]] as const).map(([k, label, v, range]) => (
            <div class="field"><label for={k}>{label}</label><input id={k} name={k} type="number" min={range[0]} max={range[1]} step="1" value={v} required /></div>
          ))}
          {papers ? null : field('description', 'What is in it', s.parcel.description, 36, { required: false })}
        </div>
        <p class="hint">The parcel is not insured beyond what {api.name} covers by itself.</p>
        <label class="check"><input type="checkbox" name="notify" value="1" checked /> Email the buyer the tracking number</label>
      </div>
      {papers ? (
        <div class="card">
          <h2 class="mb-4">Customs</h2>
          <p class="muted mt-0">This parcel crosses a customs border. {api.ownInvoice ? <>{api.name} returns the customs declaration, and the shop makes the commercial invoice from this. Print both, sign them and put them on the parcel in a document pouch.</> : <>{api.name} returns a commercial invoice made from this: print it, sign it and hand it over with the parcel. The shop doesn't use {api.name}'s paperless customs service.</>}</p>
          <input type="hidden" name="customs" value="1" />
          {lines.map((l, i) => {
            if (left[l.slug] <= 0) return null;
            const k = known.get(splitKey(l.slug).slug);
            return (
              <div class="card-section">
                <div class="row">
                  <div class="field"><label for={`cd-${i}`}>What it is, in English</label><input id={`cd-${i}`} name={`cd_${i}`} type="text" maxlength={35} value={l.name.slice(0, 35)} required /></div>
                  <div class="field"><label for={`cv-${i}`}>Value of one ({o.currency})</label><input id={`cv-${i}`} name={`cv_${i}`} type="text" inputmode="decimal" maxlength={20} value={centsToInput(values[l.slug])} required /></div>
                </div>
                {k?.hsCode && k.origin ? <span class="hint">HS code {k.hsCode}, made in {countryName(k.origin)}.</span> : <span class="hint"><b>Missing:</b> {[k?.hsCode ? '' : 'HS code', k?.origin ? '' : 'country of origin'].filter(Boolean).join(' and ')}. Fill it in on the <a href={`/admin/products/${splitKey(l.slug).slug}`}>product page</a> before you make the label.</span>}
              </div>
            );
          })}
          <div class="row mt-12">
            <div class="field"><label for="reason">Reason for export</label><select id="reason" name="reason">{Object.entries(CUSTOMS_REASONS).map(([k, v]) => <option value={k}>{v}</option>)}</select></div>
            {api.dutiesByShopOnly ? <div class="field"><span class="lbl">Import duties and taxes</span><span class="hint">Billed to your {api.name} account (DDP). Billing the buyer needs an account number of theirs.</span></div> : (
              <div class="field"><label for="duties">Import duties and taxes</label><select id="duties" name="duties"><option value="buyer">The buyer pays on delivery (DAP)</option><option value="shop" selected={!!o.duty_cents}>You pay, on your {api.name} account (DDP)</option></select>{o.duty_cents ? <span class="hint">The buyer paid {money(o.duty_cents)} for them at checkout, so they should be billed to you.</span> : null}</div>
            )}
          </div>
        </div>
      ) : null}
    </form>
  ));
}

r.get('/:id/labels/new', async (c) => {
  const o = await getOrder(c.env.DB, c.req.param('id'));
  if (!o) return c.notFound();
  const pick = chosen(c, o, c.req.query('with'));
  if (!pick) { flash(c, 'err', 'That carrier can’t make a label for this order.'); return back(c, o.id); }
  const { api, service } = pick;
  await logAccess(c, 'Viewed order', o.id);
  if (!api.country) return worldForm(c, o, api);
  const s = parseCarrierSettings(c.var.settings.carrier_settings);
  const lines = parcelLines(await getLines(c.env.DB, o.id));
  const left = remaining(lines, await shippedQuantities(c.env.DB, o.id));
  const weight = lines.reduce((a, l) => a + left[l.slug] * (l.weightG || s.parcel.itemWeightG), 0);
  const value = lines.reduce((a, l) => a + left[l.slug] * l.unit_price_cents, 0);
  const a = splitAddress(o.buyer_address ?? '');
  const typed = o.buyer_locker || o.buyer_address || '';
  const stockAt = await orderStockAt(c.env.DB, o.id);
  const places = new Set(stockAt.map((x) => x.locationId)).size;
  const F = (p: { id: string; label: string; value?: string; hint?: string; max?: number; required?: boolean; type?: string; mode?: string }) => (
    <div class="field"><label for={p.id}>{p.label}</label><input id={p.id} name={p.id} type={p.type ?? 'text'} inputmode={p.mode as any} maxlength={p.max ?? 80} value={p.value ?? ''} required={p.required ?? true} autocomplete="off" />{p.hint ? <span class="hint">{p.hint}</span> : null}</div>
  );
  return render(c, `Label for ${o.id}`, 'orders', (
    <form class="page-narrow" method="post" action={`/admin/orders/${o.id}/labels`}>
      <PageHeader title={`${api.name}: ${service.label.toLowerCase()}`} back={`/admin/orders/${o.id}`} sub={`Label for order ${o.id}. ${api.name} bills your account.`}>
        <button class="btn btn-primary" type="submit">Create label</button>
      </PageHeader>
      <input type="hidden" name="with" value={`${api.id}:${service.id}`} />
      <input type="hidden" name="form_key" value={crypto.randomUUID()} />
      <div class="card">
        <h2 class="mb-4">Recipient</h2>
        {typed ? <p class="muted mt-0">The buyer typed: {[typed, o.buyer_city, o.buyer_postal_code].filter(Boolean).join(', ')}</p> : null}
        <div class="row">
          <F id="name" label="Name" value={o.buyer_name} hint={api.id === 'nova_poshta' ? 'Last name and first name, in Ukrainian.' : undefined} />
          <F id="phone" label="Phone" type="tel" max={20} value={o.buyer_phone ?? ''} />
          {api.id === 'inpost' ? <F id="email" label={service.to === 'locker' ? 'Email' : 'Email (optional)'} type="email" max={254} required={service.to === 'locker'} value={o.buyer_email} hint={service.to === 'locker' ? 'InPost needs it for a locker.' : undefined} /> : null}
          {service.to === 'locker' ? <F id="point" label="Locker id" max={20} value={typed.toUpperCase()} hint="Like KRA010." /> : <>
            <F id="city" label="City" value={o.buyer_city ?? ''} hint={api.id === 'nova_poshta' ? 'In Ukrainian.' : undefined} />
            {api.id === 'nova_poshta' ? <F id="region" label="Region (optional)" required={false} hint="Only when several places share the name." /> : null}
          </>}
          {service.to === 'branch' ? <F id="point" label="Branch number" max={5} mode="numeric" value={branchIn(typed)} hint="Not a parcel locker (поштомат): make those in your account." /> : null}
          {service.to === 'address' ? <>
            <F id="street" label="Street" value={a.street} /><F id="building" label="Building" max={20} value={a.building} /><F id="flat" label="Flat (optional)" max={20} required={false} value={a.flat} />
            {api.id === 'inpost' ? <F id="postcode" label="Postcode" max={10} value={o.buyer_postal_code ?? ''} /> : null}
          </> : null}
        </div>
      </div>
      <div class="card">
        <h2 class="mb-4">Parcel</h2>
        {places > 1 ? <p class="muted mt-0">This order's stock is in {places} places. The label is for a parcel from the sender in <a href="/admin/settings/shipping/carriers">Carriers</a>.</p> : null}
        {lines.reduce((n, l) => n + l.quantity, 0) > 1 ? (
          <fieldset class="parcel mb-12">
            <legend class="lbl">Items in this parcel</legend>
            {lines.map((l, i) => left[l.slug] > 0 ? (
              <div class="parcel-row"><label for={`qty-${i}`}>{l.name} <span class="muted">· {left[l.slug]} left to ship{places > 1 && lineStockText(l, stockAt) ? ` · stock from ${lineStockText(l, stockAt)}` : ''}</span></label><input id={`qty-${i}`} type="number" name={`qty_${i}`} min="0" max={left[l.slug]} step="1" value={left[l.slug]} /></div>
            ) : null)}
            <span class="hint">Lower a number to ship only part of the order now. Check the weight and value too.</span>
          </fieldset>
        ) : null}
        <div class="row">
          <div class="field"><label for="weight">Weight (g)</label><input id="weight" name="weight" type="number" min={PARCEL_RANGES.weightG[0]} max={PARCEL_RANGES.weightG[1]} step="1" value={Math.max(1, weight)} required /></div>
          <F id="value" label={`Declared value (${api.currency})`} mode="decimal" max={20} required={service.to !== 'locker'} value={CURRENCY === api.currency && service.to !== 'locker' ? centsToInput(value) : ''} hint={service.to === 'locker' ? 'Optional insurance. The carrier may charge for it.' : 'What the carrier pays if it is lost. The carrier may charge for it.'} />
          {service.to === 'locker' ? (
            <div class="field"><label for="size">Size</label><select id="size" name="size"><option value="small">A, up to 8 × 38 × 64 cm</option><option value="medium">B, up to 19 × 38 × 64 cm</option><option value="large">C, up to 41 × 38 × 64 cm</option></select></div>
          ) : ([['length', 'Length (cm)', s.parcel.lengthCm], ['width', 'Width (cm)', s.parcel.widthCm], ['height', 'Height (cm)', s.parcel.heightCm]] as const).map(([k, label, v]) => (
            <div class="field"><label for={k}>{label}</label><input id={k} name={k} type="number" min={PARCEL_RANGES.sizeCm[0]} max={PARCEL_RANGES.sizeCm[1]} step="1" value={v} required /></div>
          ))}
          {api.id === 'nova_poshta' ? <F id="description" label="What is in it" max={36} value={s.parcel.description} hint="Printed on the waybill." /> : null}
        </div>
        <label class="check"><input type="checkbox" name="notify" value="1" checked /> Email the buyer the tracking number</label>
      </div>
    </form>
  ));
});

r.post('/:id/labels', async (c) => {
  const o = await getOrder(c.env.DB, c.req.param('id'));
  if (!o) return c.notFound();
  const f = await c.req.parseBody();
  const pick = chosen(c, o, typeof f.service === 'string' && f.service ? `${String(f.with)}:${f.service}` : f.with);
  if (!pick) { flash(c, 'err', 'That carrier can’t make a label for this order.'); return back(c, o.id); }
  const { api, service } = pick;
  const again = (m: string) => { flash(c, 'err', m); return c.redirect(`/admin/orders/${o.id}/labels/new?with=${api.id}${api.country ? `:${service.id}` : ''}`, 303); };
  const one = (k: string, n = 80) => str(f[k], n).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  const formKey = str(f.form_key, 60);
  if (!/^[0-9a-f-]{36}$/.test(formKey)) return again('Open the form again and send it once more.');
  const weightG = Number(f.weight);
  if (!inParcelRange(weightG, PARCEL_RANGES.weightG)) return again('The weight is a whole number of grams.');
  const locker = service.to === 'locker';
  const s = parseCarrierSettings(c.var.settings.carrier_settings);
  const [lengthCm, widthCm, heightCm] = locker ? [s.parcel.lengthCm, s.parcel.widthCm, s.parcel.heightCm] : [Number(f.length), Number(f.width), Number(f.height)];
  if (![lengthCm, widthCm, heightCm].every((v) => inParcelRange(v, PARCEL_RANGES.sizeCm))) return again('The size is in whole centimetres, from 1 to 200.');
  const valueCents = !api.country ? 0 : one('value', 20) ? parseMoney(one('value', 20)) : locker ? 0 : null;
  if (valueCents === null) return again(`Enter the declared value in ${api.currency}, like 500.`);
  const description = one('description', 36) || s.parcel.description;
  if (api.id === 'nova_poshta' && !description) return again('Say what is in the parcel.');
  const lines = parcelLines(await getLines(c.env.DB, o.id));
  // The same `qty_<n>` fields as shipping by hand; none means everything that is left.
  const want = Object.keys(f).some((k) => k.startsWith('qty_')) ? Object.fromEntries(lines.map((l, i) => [l.slug, Number(f[`qty_${i}`] || 0)])) : null;
  let customs: CustomsInput | undefined;
  if (!api.country && f.customs === '1') {
    customs = { reason: f.reason === 'gift' || f.reason === 'sample' ? f.reason : 'sale', dutiesBy: f.duties === 'shop' ? 'shop' : 'buyer', lines: {} };
    for (const [i, l] of lines.entries()) {
      if (typeof f[`cv_${i}`] !== 'string') continue;
      const unitCents = parseMoney(one(`cv_${i}`, 20));
      if (unitCents === null) return again(`Enter the customs value of one “${l.name}”, like 25.00.`);
      customs.lines[l.slug] = { description: one(`cd_${i}`, 35), unitCents };
    }
  }
  const size: LockerSize = f.size === 'medium' || f.size === 'large' ? f.size : 'small';
  await logAccess(c, `Sent recipient details to ${api.name}`, o.id);
  const wait = waiter(c);
  const work = buyLabel(carrierCtx(c), c.var.settings, {
    order: o, formKey, carrier: api.id, want, customs, notify: f.notify === '1', by: who(c),
    request: {
      service: service.id, valueCents, description, parcel: { weightG, lengthCm, widthCm, heightCm, ...(locker ? { lockerSize: size } : {}) },
      to: { name: one('name', 120), phone: one('phone', 20), email: one('email', 254), street: one('street', 90), line2: one('line2', 90), building: one('building', 20), flat: one('flat', 20), city: one('city'), region: one('region'), postalCode: one('postcode', 10), point: one('point', 20) },
    },
  }, wait);
  // Goes on when the tab is closed meanwhile: the carrier's answer still has to be written down.
  wait?.waitUntil(work.catch(() => {}));
  const res = await work;
  const failed = !res.ok && (await c.env.DB.prepare("SELECT 1 FROM shipping_labels WHERE form_key = ?1 AND status = 'failed'").bind(formKey).first());
  if (failed) return again(res.message);
  flash(c, res.ok ? 'ok' : 'err', res.message);
  return back(c, o.id);
});

const act = (run: (c: Context<AppEnv>, orderId: string, id: number) => Promise<{ ok: boolean; message: string }>) => async (c: Context<AppEnv>) => {
  const orderId = c.req.param('id')!;
  const id = Number(c.req.param('label'));
  if (!(await labelOf(c.env.DB, orderId, id))) return c.notFound();
  const work = run(c, orderId, id);
  waiter(c)?.waitUntil(work.catch(() => {}));
  const res = await work;
  flash(c, res.ok ? 'ok' : 'err', res.message);
  return back(c, orderId);
};
r.post('/:id/labels/:label{[0-9]+}/check', act(async (c, orderId, id) => recoverLabel(carrierCtx(c), c.var.settings, orderId, id, str((await c.req.parseBody()).number, 30).replace(/\s+/g, ''), waiter(c))));
r.post('/:id/labels/:label{[0-9]+}/cancel', act((c, orderId, id) => cancelLabel(carrierCtx(c), orderId, id, who(c))));
r.post('/:id/labels/:label{[0-9]+}/close', act((c, orderId, id) => dropLabel(c.env.DB, orderId, id, who(c))));

const download = (kind: LabelDoc['kind']) => async (c: Context<AppEnv>) => {
  const orderId = c.req.param('id')!;
  const l = await labelOf(c.env.DB, orderId, Number(c.req.param('label')));
  if (!l) return c.notFound();
  await logAccess(c, { label: 'Downloaded shipping label', invoice: 'Downloaded customs invoice', customs: 'Downloaded customs declaration' }[kind], orderId);
  try {
    // It shows the buyer's name and address: never cached, and kept by the shop only sealed (lib/parcels/files.ts).
    const f = await labelFile(carrierCtx(c), l, kind);
    const name = `${l.test ? 'test-' : ''}${kind}-${l.tracking_number.replace(/[^A-Za-z0-9]/g, '') || l.id}.${f.mime === 'image/gif' ? 'gif' : 'pdf'}`;
    return new Response(f.bytes as BodyInit, { headers: { 'content-type': f.mime, 'content-disposition': `attachment; filename="${name}"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
  } catch (e) {
    flash(c, 'err', e instanceof Error ? e.message : 'The carrier did not answer.');
    return back(c, orderId);
  }
};
r.get('/:id/labels/:label{[0-9]+}/file', download('label'));
r.get('/:id/labels/:label{[0-9]+}/invoice', download('invoice'));
r.get('/:id/labels/:label{[0-9]+}/customs', download('customs'));

export default r;
