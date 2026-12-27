// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { AppEnv } from '../../types';
import { flash } from '../../lib/auth';
import { COUNTRIES, countryName } from '../../core/countries';
import { loadLocations, type StockLocation } from '../../core/locations';
import { addLocation, MAX_LOCATIONS, reorderLocation, updateLocation, type LocationInput } from '../../lib/locations';
import { describeCountries } from '../../core/shipping';
import { str } from '../../lib/util';
import { Icon, PageHeader } from '../../views/ui';
import { logActivity, render } from './common';

/**
 * Settings → Locations: where stock is kept, which places the online store sells from, and where each can ship
 * (core/locations.ts has the rules). A location is never deleted, only turned off: orders refer to it.
 */
const r = new Hono<AppEnv>();

const Status = ({ l }: { l: StockLocation }) => (l.active
  ? <><span class="badge b-ok">Active</span>{l.online ? null : <> <span class="badge">Not sold online</span></>}</>
  : <span class="badge">Inactive</span>);

r.get('/', async (c) => {
  const locations = await loadLocations(c.env.DB);
  const units = new Map((await c.env.DB.prepare('SELECT location_id AS id, SUM(qty) AS n FROM stock_levels GROUP BY location_id').all<{ id: number; n: number }>()).results.map((x) => [x.id, x.n]));
  return render(c, 'Locations', 'settings', (
    <div class="page-narrow">
      <PageHeader title="Locations" back="/admin/settings" sub="The places that hold your stock. Buyers can order what active locations that sell online hold, and only from those that ship to their country.">
        {locations.length < MAX_LOCATIONS ? <a class="btn btn-primary" href="/admin/settings/locations/new"><Icon name="plus" />Add location</a> : null}
      </PageHeader>
      {locations.length ? (
        <div class="card card-flush">
          <table class="tbl">
            <thead><tr><th>Location</th><th>Ships to</th><th class="num">Units</th><th>Status</th><th style="width:1%"></th></tr></thead>
            <tbody>
              {locations.map((l, i) => (
                <tr>
                  <td><a class="strong" href={`/admin/settings/locations/${l.id}`}>{l.name}</a>{l.country ? <div class="subtle fs-12">{countryName(l.country)}</div> : null}</td>
                  <td class="muted" title={l.shipsTo.map(countryName).join(', ') || undefined}>{l.shipsTo.length ? describeCountries(l.shipsTo, 4) : 'Everywhere'}</td>
                  <td class="num">{units.get(l.id) ?? 0}</td>
                  <td class="nowrap"><Status l={l} /></td>
                  <td class="num nowrap">
                    <form method="post" action={`/admin/settings/locations/${l.id}/move`} class="hstack" data-nosavebar>
                      <button class="btn btn-plain" type="submit" name="to" value="up" disabled={i === 0} aria-label={`Move ${l.name} up`}>↑</button>
                      <button class="btn btn-plain" type="submit" name="to" value="down" disabled={i === locations.length - 1} aria-label={`Move ${l.name} down`}>↓</button>
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div class="card empty"><b>One count per item</b>Your shop keeps a single stock count. Add a location when you store items in more than one place: the first one takes over all the stock you have now. <a href="/admin/settings/locations/new">Add your first location</a></div>
      )}
      {locations.length ? <p class="hint">An order ships from one location when one holds everything in it, tried from the top of this list. Otherwise it is split, again from the top. Set the count at each location, and move units between them, in <a href="/admin/stock">Inventory</a>.</p> : null}
    </div>
  ));
});

const EMPTY: LocationInput = { name: '', country: null, shipsTo: [], active: true, online: true };

const LocationPage = (c: Context<AppEnv>, o: { v: LocationInput; first: boolean; id?: number; error?: string }) => {
  const { v, id } = o;
  return render(c, id ? v.name : 'Add location', 'settings', (
    <form class="page-narrow" method="post" action={id ? `/admin/settings/locations/${id}` : '/admin/settings/locations/new'}>
      <PageHeader title={id ? v.name : 'Add location'} back="/admin/settings/locations" sub={o.first ? 'This first location takes over all the stock your shop has now.' : undefined} />
      {o.error ? <div class="flash flash-err" role="alert">{o.error}</div> : null}
      <div class="card">
        <div class="row">
          <div class="field"><label for="l-name">Name</label><input id="l-name" type="text" name="name" value={v.name} required maxlength={80} placeholder="Main warehouse" /><span class="hint">Shown in the admin and on packing slips.</span></div>
          <div class="field"><label for="l-country">Country it is in</label>
            <select id="l-country" name="country"><option value="">Not set</option>{COUNTRIES.map((x) => <option value={x.code} selected={v.country === x.code}>{x.name}</option>)}</select></div>
        </div>
        <div class="stack-12">
          <label class="check"><input type="checkbox" name="active" value="1" checked={v.active} /> Active</label>
          <label class="check"><input type="checkbox" name="online" value="1" checked={v.online} /> Sells online</label>
        </div>
        <p class="hint">Stock at an inactive location, or one that does not sell online, stays counted there but buyers can’t order it. Orders already placed keep the units they took.</p>
      </div>
      <div class="card">
        <span class="lbl">Ships to</span>
        <div class="hstack" style="gap:14px;margin-bottom:10px">
          <label class="check"><input type="radio" name="scope" value="rest" checked={!v.shipsTo.length} /> Everywhere</label>
          <label class="check"><input type="radio" name="scope" value="list" checked={!!v.shipsTo.length} /> Specific countries</label>
        </div>
        <div id="country-picker" hidden={!v.shipsTo.length}>
          <div class="field">
            <label for="l-filter">Countries</label>
            <input id="l-filter" type="search" placeholder="Filter countries" data-country-filter autocomplete="off" />
            <div class="country-list" role="group" aria-label="Countries">
              {COUNTRIES.map((x) => <label class="check" data-country={x.name.toLowerCase()}><input type="checkbox" name="countries" value={x.code} checked={v.shipsTo.includes(x.code)} /> {x.name}</label>)}
            </div>
            <span class="hint"><span data-country-count>{v.shipsTo.length}</span> selected.</span>
          </div>
        </div>
        <p class="hint">Which countries the shop ships to at all, and for how much, is set in <a href="/admin/settings/shipping">Shipping</a>. Pickup orders and digital items may use any location that sells online.</p>
      </div>
      <div class="save-bar">
        <a class="btn" href="/admin/settings/locations">Cancel</a>
        <button class="btn btn-primary" type="submit">Save location</button>
      </div>
    </form>
  ));
};

/** The form, checked: unknown country codes are dropped, and "specific countries" needs at least one. */
async function readForm(c: Context<AppEnv>): Promise<{ v: LocationInput; error: string | null }> {
  const b = await c.req.parseBody({ all: true });
  const one = (k: string, n: number) => str(Array.isArray(b[k]) ? (b[k] as unknown[])[0] : b[k], n);
  const known = new Set(COUNTRIES.map((x) => x.code));
  const picked = (Array.isArray(b.countries) ? b.countries : b.countries === undefined ? [] : [b.countries]).map(String);
  const list = one('scope', 10) === 'list';
  const country = one('country', 2);
  const v: LocationInput = {
    name: one('name', 100).replace(/\s+/g, ' ').trim(), country: known.has(country) ? country : null,
    shipsTo: list ? [...new Set(picked.filter((x) => known.has(x)))].sort() : [], active: b.active === '1', online: b.online === '1',
  };
  // Never read "nothing picked" as "everywhere".
  return { v, error: list && !v.shipsTo.length ? 'Pick at least one country, or let it ship everywhere.' : null };
}

const summary = (v: LocationInput) => `${v.name} (${v.active ? 'active' : 'inactive'}, ${v.online ? 'sells online' : 'not sold online'}, ships ${v.shipsTo.length ? `to ${v.shipsTo.join(' ')}` : 'everywhere'})`;

r.get('/new', async (c) => LocationPage(c, { v: EMPTY, first: !(await loadLocations(c.env.DB)).length }));

r.post('/new', async (c) => {
  const first = !(await loadLocations(c.env.DB)).length;
  const { v, error } = await readForm(c);
  const bad = error ?? await addLocation(c.env.DB, v);
  if (bad) return LocationPage(c, { v, first, error: bad });
  await logActivity(c, `stock location added: ${summary(v)}`);
  flash(c, 'ok', first ? `${v.name} added. All your stock is there now.` : `${v.name} added. Set its counts in Inventory.`);
  return c.redirect('/admin/settings/locations', 303);
});

const byId = async (c: Context<AppEnv>) => (await loadLocations(c.env.DB)).find((l) => String(l.id) === c.req.param('id'));

r.get('/:id', async (c) => {
  const l = await byId(c);
  return l ? LocationPage(c, { v: l, first: false, id: l.id }) : c.notFound();
});

r.post('/:id', async (c) => {
  const l = await byId(c);
  if (!l) return c.notFound();
  const { v, error } = await readForm(c);
  const bad = error ?? await updateLocation(c.env.DB, l.id, v);
  if (bad) return LocationPage(c, { v, first: false, id: l.id, error: bad });
  await logActivity(c, `stock location edited: ${summary(v)}`);
  flash(c, 'ok', `${v.name} saved.`);
  return c.redirect('/admin/settings/locations', 303);
});

r.post('/:id/move', async (c) => {
  const l = await byId(c);
  if (!l) return c.notFound();
  const up = str((await c.req.parseBody()).to, 5) === 'up';
  await reorderLocation(c.env.DB, l.id, up);
  await logActivity(c, `stock location moved ${up ? 'up' : 'down'}: ${l.name}`);
  return c.redirect('/admin/settings/locations', 303);
});

export default r;
