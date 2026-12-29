// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import type { AppEnv } from '../../types';
import { flash } from '../../lib/auth';
import { CURRENCY } from '../../core/catalog';
import { COUNTRIES, countryCode } from '../../core/countries';
import { CARRIER_APIS } from '../../lib/parcels';
import { plPhone, plPostcode } from '../../lib/parcels/inpost';
import { lookUpSender, uaPhone } from '../../lib/parcels/novaposhta';
import { needsState, senderMissing } from '../../lib/parcels/rest';
import { inParcelRange, PARCEL_RANGES, parseCarrierSettings, type CarrierSettings } from '../../lib/parcels/settings';
import { isOwner } from '../../lib/permissions';
import { saveSettings } from '../../lib/settings';
import { isEmail, str } from '../../lib/util';
import { Banner, PageHeader } from '../../views/ui';
import { logActivity, render } from './common';

const KEY: Record<string, 'ups' | 'fedex' | 'dhlExpress' | 'dhlPaket'> = { ups: 'ups', fedex: 'fedex', dhl_express: 'dhlExpress', dhl_paket: 'dhlPaket' };
const WORLDWIDE = CARRIER_APIS.filter((x) => !x.country);
const Text = (p: { id: string; label: string; value: string; max: number; type?: string; hint?: string }) => (
  <div class="field"><label for={p.id}>{p.label}</label><input id={p.id} name={p.id} type={p.type ?? 'text'} maxlength={p.max} value={p.value} />{p.hint ? <span class="hint">{p.hint}</span> : null}</div>
);
/** One worldwide carrier: on or off, test or live, and the account that pays. */
const WorldCard = ({ id, name, about, s, keys, account, children }: { id: string; name: string; about: string; s: { enabled: boolean; test: boolean; account: string }; keys: any; account: string; children?: any }) => (
  <div class="card">
    <h2 class="mb-4">{name} {s.enabled && s.test ? <span class="badge b-warn">Test mode</span> : null}</h2>
    <p class="muted mt-0">{about}</p>
    {keys}
    <label class="check"><input type="checkbox" name={`${id}_enabled`} value="1" checked={s.enabled} /> Use {name}</label>
    <label class="check"><input type="checkbox" name={`${id}_test`} value="1" checked={s.test} /> Test mode: use {name}'s test environment</label>
    <p class="hint">In test mode labels are not real: they never mark an order as shipped and send no email. Checkout charges the rate's own price.</p>
    <div class="row mt-12"><Text id={`${id}_account`} label={account} value={s.account} max={12} />{children}</div>
  </div>
);
const FormatField = ({ id, value }: { id: string; value: 'label' | 'a4' }) => (
  <div class="field"><label for={`${id}_format`}>Label</label><select id={`${id}_format`} name={`${id}_format`}><option value="label" selected={value === 'label'}>Label printer, about 10 × 15 cm</option><option value="a4" selected={value === 'a4'}>Ordinary printer, full page</option></select></div>
);

/** Settings → Shipping → Carriers: who sends the parcels, how big they are, and which carriers make labels and prices. docs/carriers.md. */
const r = new Hono<AppEnv>();
const HERE = '/admin/settings/shipping/carriers';

r.get('/', (c) => {
  const s = parseCarrierSettings(c.var.settings.carrier_settings);
  const np = s.novaPoshta, ip = s.inpost;
  const owner = isOwner(c.var.admin);
  const keyLine = (has: boolean, what: string) => (has
    ? <p class="hint">{what} is saved.</p>
    : <Banner tone="warn" title={`${what} is missing.`}>{owner ? <>Paste it under <a href="/admin/settings/notifications#int-keys">Notifications → Integration keys</a> first.</> : 'Ask the owner to paste it under Notifications → Integration keys.'}</Banner>);
  const other = CARRIER_APIS.filter((x) => x.currency && x.currency !== CURRENCY);
  return render(c, 'Carriers', 'settings', (
    <form class="page-narrow" method="post" action={HERE}>
      <PageHeader title="Carriers" back="/admin/settings/shipping" sub="Make shipping labels from a paid order, and let the carrier price a delivery at checkout. The carrier bills your own account with it." />
      {other.length ? <p class="hint">Live prices need a shop that sells in the carrier's currency, because this shop has no exchange rate it could justify. It sells in {CURRENCY}, so prices from {other.map((x) => `${x.name} (${x.currency})`).join(' and ')} are not offered. Labels work in any currency.</p> : null}
      <div class="card">
        <h2 class="mb-4">Usual parcel</h2>
        <p class="muted mt-0">Used for live prices, and filled in when you make a label.</p>
        <div class="row">
          <div class="field"><label for="p-weight">Weight of a product without one (g)</label><input id="p-weight" type="number" name="item_weight" min={PARCEL_RANGES.itemWeightG[0]} max={PARCEL_RANGES.itemWeightG[1]} step="1" value={s.parcel.itemWeightG} required /></div>
          <div class="field"><label for="p-desc">What is in your parcels</label><input id="p-desc" type="text" name="description" maxlength={36} value={s.parcel.description} placeholder="Printed goods" /><span class="hint">Printed on Nova Poshta waybills. Anyone who handles the parcel can read it.</span></div>
        </div>
        <div class="row3">
          {([['length', 'Length (cm)', s.parcel.lengthCm], ['width', 'Width (cm)', s.parcel.widthCm], ['height', 'Height (cm)', s.parcel.heightCm]] as const).map(([k, label, v]) => (
            <div class="field"><label for={`p-${k}`}>{label}</label><input id={`p-${k}`} type="number" name={k} min={PARCEL_RANGES.sizeCm[0]} max={PARCEL_RANGES.sizeCm[1]} step="1" value={v} required /></div>
          ))}
        </div>
      </div>
      <div class="card">
        <h2 class="mb-4">Sender for worldwide carriers</h2>
        <p class="muted mt-0">{WORLDWIDE.map((x) => x.name).join(', ')} take it as the address you send from and print it on every label. Write it in Latin letters.</p>
        <div class="row">
          <Text id="from_company" label="Company or shop name" value={s.sender.company} max={35} />
          <Text id="from_name" label="Contact person" value={s.sender.name} max={35} />
          <Text id="from_phone" label="Phone number" value={s.sender.phone} max={20} type="tel" />
          <Text id="from_email" label="Email" value={s.sender.email} max={50} type="email" />
          <Text id="from_line1" label="Address" value={s.sender.line1} max={35} />
          <Text id="from_line2" label="Address, second line (optional)" value={s.sender.line2} max={35} />
          <Text id="from_city" label="City" value={s.sender.city} max={30} />
          <Text id="from_post" label="Postal code" value={s.sender.postalCode} max={9} />
          <div class="field"><label for="from_country">Country</label><select id="from_country" name="from_country"><option value="">Pick a country</option>{COUNTRIES.map((x) => <option value={x.code} selected={x.code === s.sender.country}>{x.name}</option>)}</select></div>
          <Text id="from_state" label="State or province code" value={s.sender.state} max={2} hint="Two letters. Only for the US, Canada and Puerto Rico." />
        </div>
      </div>
      <WorldCard id="fedex" name="FedEx" about="Parcels from your address to any country FedEx serves. Import duties are billed to your FedEx account." s={s.fedex} keys={keyLine(!!c.env.FEDEX_CLIENT_ID && !!c.env.FEDEX_CLIENT_SECRET, 'The FedEx API key and secret key')} account="Account number (9 digits)">
        <div class="field"><label for="fedex_handover">You hand parcels over</label><select id="fedex_handover" name="fedex_handover"><option value="dropoff" selected={s.fedex.handover === 'dropoff'}>At a FedEx location</option><option value="pickup" selected={s.fedex.handover === 'pickup'}>To the courier of your regular pickup</option></select></div>
        <FormatField id="fedex" value={s.fedex.format} />
      </WorldCard>
      <WorldCard id="ups" name="UPS" about="Parcels from your address to any country UPS serves." s={s.ups} keys={keyLine(!!c.env.UPS_CLIENT_ID && !!c.env.UPS_CLIENT_SECRET, 'The UPS client id and secret')} account="Account number (6 characters)" />
      <WorldCard id="dhl_express" name="DHL Express" about="Express parcels from your address to any country. Labels can't be cancelled here: DHL Express offers no way to." s={s.dhlExpress} keys={keyLine(!!c.env.DHL_EXPRESS_USER && !!c.env.DHL_EXPRESS_PASSWORD, 'The DHL Express user name and password')} account="Account number"><FormatField id="dhl_express" value={s.dhlExpress.format} /></WorldCard>
      <WorldCard id="dhl_paket" name="DHL Parcel Germany" about="DHL Paket, Kleinpaket and Warenpost International, from an address in Germany to an address, a Packstation or a post office, and abroad. For business customers of DHL Paket. DHL gives no prices here, so your rates keep their own." s={s.dhlPaket} keys={<>{keyLine(!!c.env.DHL_PAKET_KEY && !!c.env.DHL_PAKET_SECRET, 'The DHL Parcel Germany API key and secret')}{s.dhlPaket.test ? <p class="hint">Test mode needs only the API key and secret: DHL's own test account is used.</p> : keyLine(!!c.env.DHL_PAKET_USER && !!c.env.DHL_PAKET_PASSWORD, 'The user name and password of DHL’s business customer portal')}</>} account="Customer number (EKP, 10 digits)">
        <FormatField id="dhl_paket" value={s.dhlPaket.format} />
        {([['part', 'DHL Paket', s.dhlPaket.part], ['partAbroad', 'DHL Paket International', s.dhlPaket.partAbroad], ['partSmall', 'DHL Kleinpaket', s.dhlPaket.partSmall], ['partGoods', 'Warenpost International', s.dhlPaket.partGoods]] as const).map(([k, label, v]) => <div class="field"><label for={`dhl_paket_${k}`}>Participation, {label}</label><input id={`dhl_paket_${k}`} type="text" name={`dhl_paket_${k}`} value={v} maxlength={2} /></div>)}
        <p class="hint">The participation (Teilnahme) is the last two characters of a billing number in DHL's portal, usually 01.</p>
      </WorldCard>
      <div class="card">
        <h2 class="mb-4">Nova Poshta</h2>
        <p class="muted mt-0">Parcels inside Ukraine, to a branch or to the door. You hand them over at a branch and pay for the delivery.</p>
        {keyLine(!!c.env.NP_API_KEY, 'The Nova Poshta key')}
        <label class="check"><input type="checkbox" name="np_enabled" value="1" checked={np.enabled} /> Use Nova Poshta</label>
        <div class="row mt-12">
          <div class="field"><label for="np-city">City you send from</label><input id="np-city" type="text" name="np_city" maxlength={80} value={np.city} placeholder="Київ" /><span class="hint">In Ukrainian.</span></div>
          <div class="field"><label for="np-region">Region (optional)</label><input id="np-region" type="text" name="np_region" maxlength={80} value={np.region} /><span class="hint">Only when several places share the name.</span></div>
          <div class="field"><label for="np-branch">Branch number you send from</label><input id="np-branch" type="text" name="np_branch" inputmode="numeric" maxlength={5} value={np.branch} placeholder="1" />{np.branchText ? <span class="hint">{np.branchText}</span> : null}</div>
          <div class="field"><label for="np-phone">Your phone number</label><input id="np-phone" type="tel" name="np_phone" maxlength={20} value={np.phone} placeholder="0501234567" /></div>
          <div class="field"><label for="np-sender">Sender name (optional)</label><input id="np-sender" type="text" name="np_sender" maxlength={80} value={np.senderName} /><span class="hint">{np.senderText ? `Sending as ${np.senderText}, contact ${np.contactText}.` : 'Only when your account has several senders.'}</span></div>
          <div class="field"><label for="np-pay">You pay Nova Poshta</label><select id="np-pay" name="np_payment"><option value="Cash" selected={np.payment === 'Cash'}>At the branch</option><option value="NonCash" selected={np.payment === 'NonCash'}>By contract (cashless)</option></select></div>
          <div class="field"><label for="np-format">Label</label><select id="np-format" name="np_format"><option value="100x100" selected={np.format === '100x100'}>Label printer, 100 × 100 mm</option><option value="a4" selected={np.format === 'a4'}>Waybill for an ordinary printer</option></select></div>
        </div>
      </div>
      <div class="card">
        <h2 class="mb-4">InPost</h2>
        <p class="muted mt-0">Parcels inside Poland, to a parcel locker or by courier.</p>
        {keyLine(!!c.env.INPOST_TOKEN, 'The InPost token')}
        <label class="check"><input type="checkbox" name="ip_enabled" value="1" checked={ip.enabled} /> Use InPost</label>
        <div class="row mt-12">
          <div class="field"><label for="ip-org">Organization id</label><input id="ip-org" type="text" name="ip_org" inputmode="numeric" maxlength={18} value={ip.organization} /><span class="hint">In InPost Manager, on the API tab.</span></div>
          <div class="field"><label for="ip-company">Sender name</label><input id="ip-company" type="text" name="ip_company" maxlength={80} value={ip.company} /><span class="hint">A label has room for 26 characters.</span></div>
          <div class="field"><label for="ip-email">Email</label><input id="ip-email" type="email" name="ip_email" maxlength={120} value={ip.email} /></div>
          <div class="field"><label for="ip-phone">Phone number (9 digits)</label><input id="ip-phone" type="tel" name="ip_phone" maxlength={20} value={ip.phone} placeholder="500600700" /></div>
          <div class="field"><label for="ip-street">Street</label><input id="ip-street" type="text" name="ip_street" maxlength={80} value={ip.street} /></div>
          <div class="field"><label for="ip-building">Building</label><input id="ip-building" type="text" name="ip_building" maxlength={20} value={ip.building} /></div>
          <div class="field"><label for="ip-city">City</label><input id="ip-city" type="text" name="ip_city" maxlength={80} value={ip.city} /></div>
          <div class="field"><label for="ip-post">Postcode</label><input id="ip-post" type="text" name="ip_post" maxlength={10} value={ip.postalCode} placeholder="00-000" /></div>
          <div class="field"><label for="ip-sending">You hand parcels over</label><select id="ip-sending" name="ip_sending"><option value="" selected={ip.sending === ''}>As set in InPost Manager</option><option value="dispatch_order" selected={ip.sending === 'dispatch_order'}>To a courier who collects them</option><option value="parcel_locker" selected={ip.sending === 'parcel_locker'}>In a parcel locker</option></select></div>
          <div class="field"><label for="ip-dropoff">Locker you send from</label><input id="ip-dropoff" type="text" name="ip_dropoff" maxlength={20} value={ip.dropoff} placeholder="KRA010" /><span class="hint">Only when you hand parcels over in a locker.</span></div>
          <div class="field"><label for="ip-quote">Locker for price questions</label><input id="ip-quote" type="text" name="ip_quote" maxlength={20} value={ip.quoteLocker} placeholder="KRA010" /><span class="hint">Any locker id, for live locker prices. InPost asks for one; the buyer's is never sent for a price.</span></div>
          <div class="field"><label for="ip-format">Label</label><select id="ip-format" name="ip_format"><option value="A6" selected={ip.format === 'A6'}>A6</option><option value="normal" selected={ip.format === 'normal'}>A4 (couriers still get A6)</option></select></div>
        </div>
      </div>
      <p class="hint">To price a delivery live, open a zone under <a href="/admin/settings/shipping">Shipping</a> and pick the carrier on a rate. When you make a label, the buyer's name, phone and address (for InPost also the email) go to that carrier. For a live Nova Poshta price only the city does; for InPost nothing about the buyer does; for {WORLDWIDE.filter((x) => x.quote).map((x) => x.name).join(', ')} the buyer's country, city and postal code do. Say so in your <a href="/admin/settings/policies">privacy policy</a>.</p>
      <div class="save-bar">
        <a class="btn" href="/admin/settings/shipping">Cancel</a>
        <button class="btn btn-primary" type="submit">Save carriers</button>
      </div>
    </form>
  ));
});

r.post('/', async (c) => {
  const f = await c.req.parseBody();
  const one = (k: string, n = 80) => str(f[k], n).replace(/\s+/g, ' ').trim();
  const no = (message: string) => { flash(c, 'err', message); return c.redirect(HERE, 303); };
  const was = parseCarrierSettings(c.var.settings.carrier_settings);

  const size = { itemWeightG: Number(f.item_weight), lengthCm: Number(f.length), widthCm: Number(f.width), heightCm: Number(f.height) };
  if (!inParcelRange(size.itemWeightG, PARCEL_RANGES.itemWeightG)) return no('The weight of a product without one is a whole number of grams, from 1 to 30000.');
  if (![size.lengthCm, size.widthCm, size.heightCm].every((v) => inParcelRange(v, PARCEL_RANGES.sizeCm))) return no('The parcel size is in whole centimetres, from 1 to 200.');
  const parcel = { ...size, description: one('description', 36) };

  const novaPoshta: CarrierSettings['novaPoshta'] = {
    ...was.novaPoshta, enabled: f.np_enabled === '1', city: one('np_city'), region: one('np_region'), branch: one('np_branch', 5), phone: one('np_phone', 20), senderName: one('np_sender'),
    payment: f.np_payment === 'NonCash' ? 'NonCash' : 'Cash', format: f.np_format === 'a4' ? 'a4' : '100x100',
  };
  if (novaPoshta.enabled) {
    if (!c.env.NP_API_KEY) return no('Nova Poshta needs its API key first.');
    if (!parcel.description) return no('Nova Poshta prints what is in the parcel. Fill in “What is in your parcels”.');
    if (!novaPoshta.city || !/^\d{1,5}$/.test(novaPoshta.branch)) return no('Nova Poshta: enter the city and the number of the branch you send from.');
    if (!uaPhone(novaPoshta.phone)) return no('Nova Poshta: enter your Ukrainian phone number, like 0501234567.');
    try {
      Object.assign(novaPoshta, await lookUpSender({ env: c.env, settings: was, fetchImpl: fetch }, novaPoshta));
    } catch (e) { return no(`${e instanceof Error ? e.message : 'Nova Poshta did not answer.'} Nothing was saved.`); }
  }

  const inpost: CarrierSettings['inpost'] = {
    enabled: f.ip_enabled === '1', organization: one('ip_org', 18), company: one('ip_company'), email: one('ip_email', 120), phone: one('ip_phone', 20), street: one('ip_street'), building: one('ip_building', 20),
    city: one('ip_city'), postalCode: one('ip_post', 10), quoteLocker: one('ip_quote', 20).toUpperCase(), dropoff: one('ip_dropoff', 20).toUpperCase(),
    sending: f.ip_sending === 'dispatch_order' || f.ip_sending === 'parcel_locker' ? f.ip_sending : '', format: f.ip_format === 'normal' ? 'normal' : 'A6',
  };
  if (inpost.enabled) {
    if (!c.env.INPOST_TOKEN) return no('InPost needs its token first.');
    if (!/^\d{1,18}$/.test(inpost.organization)) return no('InPost: the organization id is a number.');
    if (!inpost.company || !isEmail(inpost.email) || !plPhone(inpost.phone)) return no('InPost: enter the sender name, an email and a Polish phone number (9 digits).');
    if (!inpost.street || !inpost.building || !inpost.city || !plPostcode(inpost.postalCode)) return no('InPost: enter the street, building, city and postcode (00-000).');
    if (inpost.sending === 'parcel_locker' && !inpost.dropoff) return no('InPost: enter the locker you send from.');
  }

  const sender: CarrierSettings['sender'] = {
    company: one('from_company', 35), name: one('from_name', 35), phone: one('from_phone', 20), email: one('from_email', 50), line1: one('from_line1', 35), line2: one('from_line2', 35),
    city: one('from_city', 30), state: one('from_state', 2).toUpperCase(), postalCode: one('from_post', 9).toUpperCase(), country: one('from_country', 2) ? countryCode(one('from_country', 2)) ?? '' : '',
  };
  if (!needsState(sender.country)) sender.state = '';
  const world = (id: string) => ({ enabled: f[`${id}_enabled`] === '1', test: f[`${id}_test`] === '1', account: one(`${id}_account`, 12).replace(/[\s-]/g, '').toUpperCase() });
  const ups: CarrierSettings['ups'] = world('ups');
  const format = (id: string) => (f[`${id}_format`] === 'a4' ? 'a4' as const : 'label' as const);
  const dhlExpress: CarrierSettings['dhlExpress'] = { ...world('dhl_express'), format: format('dhl_express') };
  const part = (k: string) => one(`dhl_paket_${k}`, 2).toUpperCase() || '01';
  const dhlPaket: CarrierSettings['dhlPaket'] = { ...world('dhl_paket'), format: format('dhl_paket'), part: part('part'), partAbroad: part('partAbroad'), partSmall: part('partSmall'), partGoods: part('partGoods') };
  const fedex: CarrierSettings['fedex'] = { ...world('fedex'), handover: f.fedex_handover === 'pickup' ? 'pickup' : 'dropoff', format: format('fedex') };
  const next: CarrierSettings = { sender, parcel, fedex, ups, dhlExpress, dhlPaket, novaPoshta, inpost };
  if (WORLDWIDE.some((x) => next[KEY[x.id]].enabled)) {
    if (sender.email && !isEmail(sender.email)) return no('The sender’s email doesn’t look right.');
    const lack = senderMissing(sender);
    if (lack) return no(`Worldwide carriers need ${lack}.`);
    for (const x of WORLDWIDE) { const lacks = next[KEY[x.id]].enabled ? x.missing({ env: c.env, settings: next }) : null; if (lacks) return no(lacks); }
  }

  await saveSettings(c.env.DB, { carrier_settings: JSON.stringify(next) });
  await logActivity(c, `Parcel carriers changed: ${[novaPoshta.enabled ? 'Nova Poshta' : '', inpost.enabled ? 'InPost' : '', ...WORLDWIDE.map((x) => { const s = next[KEY[x.id]]; return s.enabled ? `${x.name}${s.test ? ' (test mode)' : ''}` : ''; })].filter(Boolean).join(', ') || 'none in use'}`);
  flash(c, 'ok', 'Carriers saved.');
  return c.redirect(HERE, 303);
});

export default r;
