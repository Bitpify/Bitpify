// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { AppEnv } from '../../types';
import { flash } from '../../lib/auth';
import { DIRECTORY } from '../../core/carrierList';
import { countryName } from '../../core/countries';
import { carrierOf, checkOwnCarrier, offeredIds, OWN_LIMITS, parseCarrierList, type CarrierList } from '../../lib/carrierChoice';
import { saveSettings } from '../../lib/settings';
import { str } from '../../lib/util';
import storeConfig from 'bitpify-store-config';
import { PageHeader } from '../../views/ui';
import { logActivity, render } from './common';

/** Settings → Shipping → Carriers you ship with: which carriers an order can be marked shipped with. */
const r = new Hono<AppEnv>();
const HERE = '/admin/settings/shipping/carrier-list';

/** Every carrier the shop can tick: its own, then store.config.ts, then the directory. */
function allIds(list: CarrierList): string[] {
  return [...new Set([...list.own.map((c) => c.id), ...storeConfig.carriers.map((c) => c.id), ...DIRECTORY.map((c) => c.id)])];
}

const where = (id: string) => {
  const codes = DIRECTORY.find((c) => c.id === id)?.countries;
  return codes === undefined ? '' : codes.length ? codes.map(countryName).join(', ') : 'International';
};

r.get('/', (c) => {
  const list = parseCarrierList(c.var.settings.carrier_list);
  const offered = offeredIds(list);
  const row = (id: string) => ({ id, info: carrierOf(c.var.settings, id)!, where: list.own.some((x) => x.id === id) ? 'Your own' : where(id) });
  const rest = allIds(list).filter((id) => !offered.includes(id)).map(row).sort((a, b) => a.info.name.localeCompare(b.info.name, 'en'));
  const rows = [...offered.map(row), ...rest];
  return render(c, 'Carriers you ship with', 'settings', (
    <div class="page-narrow">
      <PageHeader title="Carriers you ship with" back="/admin/settings/shipping" sub="The carriers that come first when you mark an order shipped. Every other one in this list can still be picked there. Buyers get the tracking number and a link." />
      <form method="post" action={HERE}>
        <div class="card">
          <div class="field">
            <label for="cl-filter">Search by name or country</label>
            <input id="cl-filter" type="search" data-country-filter autocomplete="off" />
            <span class="hint">{list.offered === null ? 'You are using the default list. Saving makes it your own.' : `${offered.length} ticked.`} “Other” is always offered.</span>
          </div>
          <table class="tbl">
            <thead><tr><th>Carrier</th><th>Countries</th><th>Tracking link</th><th>Order</th></tr></thead>
            <tbody>
              {rows.map(({ id, info, where: w }) => {
                const at = offered.indexOf(id);
                return (
                  <tr data-country={`${info.name} ${w}`.toLowerCase()}>
                    <td><label class="check"><input type="checkbox" name="use" value={id} checked={at >= 0} /> {info.name}</label></td>
                    <td class="muted">{w}</td>
                    <td class="muted">{info.url ? 'With the number' : info.page ? 'Tracking page only' : 'None'}</td>
                    <td><input type="number" name={`pos_${id}`} min="1" max="999" step="1" value={at >= 0 ? at + 1 : ''} aria-label={`Order of ${info.name}`} style="width:72px" /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div class="save-bar">
          <a class="btn" href="/admin/settings/shipping">Cancel</a>
          <button class="btn btn-primary" type="submit">Save carriers</button>
        </div>
      </form>

      <div class="card">
        <h2 class="mb-4">Another carrier</h2>
        <p class="muted mt-0">Not in the list? Add it with its tracking address, with <code>{'{n}'}</code> where the number goes.</p>
        {[...list.own, { id: '', name: '', url: '' }].map((x, i) => (
          <form method="post" action={x.id ? `${HERE}/own/${x.id}` : `${HERE}/own`} class="mb-12">
            <div class="row">
              <div class="field"><label for={`own-name-${i}`}>{x.id ? 'Name' : 'New carrier name'}</label><input id={`own-name-${i}`} type="text" name="name" value={x.name} maxlength={OWN_LIMITS.name} required /></div>
              <div class="field"><label for={`own-url-${i}`}>Tracking address</label><input id={`own-url-${i}`} type="url" name="url" value={x.url} maxlength={OWN_LIMITS.url} placeholder="https://carrier.example.com/track?n={n}" required /></div>
            </div>
            <button class="btn" type="submit">{x.id ? 'Save carrier' : 'Add carrier'}</button>
            {x.id ? <button class="btn btn-plain" type="submit" formaction={`${HERE}/own/${x.id}/delete`} formnovalidate>Remove</button> : null}
          </form>
        ))}
      </div>

      {list.offered !== null ? (
        <form method="post" action={`${HERE}/reset`} data-confirm="Go back to the default list? Your ticks and their order are lost. Your own carriers stay.">
          <button class="btn btn-plain" type="submit">Use the default list</button>
        </form>
      ) : null}
    </div>
  ));
});

async function save(c: Context<AppEnv>, list: CarrierList, what: string, message: string) {
  await saveSettings(c.env.DB, { carrier_list: JSON.stringify(list) });
  await logActivity(c, what);
  flash(c, 'ok', message);
  return c.redirect(HERE);
}

r.post('/', async (c) => {
  const b = await c.req.parseBody({ all: true });
  const list = parseCarrierList(c.var.settings.carrier_list);
  const known = new Set(allIds(list));
  const use = (Array.isArray(b.use) ? b.use : b.use === undefined ? [] : [b.use]).map(String).filter((id) => known.has(id));
  const before = offeredIds(list);
  // The number typed, else where it already was, else at the end.
  const pos = (id: string) => {
    const n = Number(str(b[`pos_${id}`], 4));
    return Number.isInteger(n) && n > 0 ? n : 1000 + (before.indexOf(id) + 1 || 1000);
  };
  const offered = [...new Set(use)].map((id, i) => ({ id, i, p: pos(id) })).sort((x, y) => x.p - y.p || x.i - y.i).map((x) => x.id);
  return save(c, { ...list, offered: offered.slice(0, OWN_LIMITS.offered) }, `Carriers offered changed: ${offered.length}`, 'Carriers saved.');
});

r.post('/own', async (c) => {
  const f = await c.req.parseBody();
  const list = parseCarrierList(c.var.settings.carrier_list);
  const v = checkOwnCarrier(f.name, f.url);
  if (!v.ok || list.own.length >= OWN_LIMITS.count) {
    flash(c, 'err', v.ok ? `You can add up to ${OWN_LIMITS.count} carriers of your own.` : v.error);
    return c.redirect(HERE);
  }
  const id = `custom_${[...crypto.getRandomValues(new Uint8Array(4))].map((x) => x.toString(16).padStart(2, '0')).join('')}`;
  return save(c, { offered: [...offeredIds(list), id], own: [...list.own, { id, name: v.name, url: v.url }] }, `Carrier added: ${v.name}`, `${v.name} added.`);
});

r.post('/own/:id', async (c) => {
  const f = await c.req.parseBody();
  const list = parseCarrierList(c.var.settings.carrier_list);
  const id = c.req.param('id');
  if (!list.own.some((x) => x.id === id)) return c.notFound();
  const v = checkOwnCarrier(f.name, f.url);
  if (!v.ok) { flash(c, 'err', v.error); return c.redirect(HERE); }
  return save(c, { ...list, own: list.own.map((x) => (x.id === id ? { id, name: v.name, url: v.url } : x)) }, `Carrier changed: ${v.name}`, `${v.name} saved.`);
});

r.post('/own/:id/delete', async (c) => {
  const list = parseCarrierList(c.var.settings.carrier_list);
  const id = c.req.param('id');
  const own = list.own.find((x) => x.id === id);
  if (!own) return c.notFound();
  // An order that used it still needs its name and link.
  const used = await c.env.DB.prepare('SELECT 1 FROM order_shipments WHERE carrier = ?1 UNION ALL SELECT 1 FROM cms_order_meta WHERE tracking_carrier = ?1 LIMIT 1').bind(id).first();
  if (used) { flash(c, 'err', `${own.name} is on an order, so it stays. Untick it to stop offering it.`); return c.redirect(HERE); }
  return save(c, { offered: list.offered?.filter((x) => x !== id) ?? null, own: list.own.filter((x) => x.id !== id) }, `Carrier removed: ${own.name}`, `${own.name} removed.`);
});

r.post('/reset', async (c) => {
  const list = parseCarrierList(c.var.settings.carrier_list);
  return save(c, { ...list, offered: null }, 'Carriers offered set back to the default list', 'Using the default list.');
});

export default r;
