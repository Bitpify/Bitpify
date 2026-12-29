// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import type { AppEnv } from '../../types';
import { flash } from '../../lib/auth';
import { loadProducts, productImageUrl, readAllStock, seedCatalog } from '../../lib/site';
import { ensureStockRows } from '../../core/stock';
import { canBackorder, fillStatement, isShipDate, readBackorderDates, today, waitingSql } from '../../core/backorders';
import { purchaseKeys } from '../../core/catalog';
import { loadLocations, readLevels } from '../../core/locations';
import { incoming } from '../../lib/purchases';
import { moving } from '../../lib/transfers';
import { levelEdits, MAX_LEVEL, moveStock, setLevel } from '../../lib/locations';
import { money, str } from '../../lib/util';
import { PageHeader, ProductBadge } from '../../views/ui';
import { render, who, logActivity } from './common';

/**
 * Stock only. Names, prices and photos are edited in Products; quantities
 * live in the D1 `stock` table, which the storefront reads and the checkout
 * decrements. With several locations (core/locations.ts) there is one count per location, and Available is what
 * buyers can order: the sum at active locations that sell online.
 */
const r = new Hono<AppEnv>();

/** Items per page: a product can have hundreds of variants. */
const PER_PAGE = 250;

r.get('/', async (c) => {
  const db = c.env.DB;
  await seedCatalog(db);
  await ensureStockRows(db);
  const products = (await loadProducts(db)).filter((p) => p.status !== 'archived');
  const stock = await readAllStock(db);
  // An item's units include those inside bundles; a bundle's own row counts the bundles.
  const counts = (statuses: string) => db.prepare(
    `SELECT v.slug, SUM(v.units) AS n FROM order_line_stock v JOIN orders o ON o.id = v.order_id WHERE o.status IN (${statuses}) GROUP BY v.slug
     UNION ALL SELECT l.slug, SUM(l.quantity) AS n FROM order_lines l JOIN orders o ON o.id = l.order_id
       WHERE o.status IN (${statuses}) AND EXISTS (SELECT 1 FROM order_line_components c WHERE c.order_id = l.order_id AND c.line_slug = l.slug) GROUP BY l.slug`,
  );
  const backorder = await readBackorderDates(db);
  const day = today();
  const [held, sold, waiting] = await db.batch<{ slug: string; n: number }>([
    counts("'reserved','awaiting_payment'"),
    counts("'paid','shipped'"),
    db.prepare(`SELECT l.slug, SUM(${waitingSql('l')}) AS n FROM order_lines l JOIN orders o ON o.id = l.order_id WHERE l.backorder_owed > 0 AND o.status IN ('reserved','awaiting_payment','paid') GROUP BY l.slug`),
  ]);
  // Ordered from suppliers and not here yet (lib/purchases.ts).
  const coming = await incoming(db);
  // Between two of the shop's own locations (lib/transfers.ts): at neither of them.
  const onTheWay = await moving(db);
  const n = (rows: { slug: string; n: number }[], slug: string) => rows.reduce((sum, x) => (x.slug === slug ? sum + x.n : sum), 0);
  const s = c.var.settings;
  const items = products.flatMap((p) => (p.variants.length ? p.variants.map((v) => ({ p, key: v.key, title: v.title as string | null, price: v.priceCents, sku: v.sku, image: v.image ?? p.image })) : [{ p, key: p.slug, title: null as string | null, price: p.priceCents, sku: '', image: p.image }]));
  const pages = Math.max(1, Math.ceil(items.length / PER_PAGE));
  const pg = Math.min(pages, Math.max(1, Number(c.req.query('page')) || 1));
  const locations = await loadLocations(db);
  const levels = locations.length ? await readLevels(db) : {};
  // An inactive location shows only where it still holds units.
  const placesOf = (key: string) => locations.filter((l) => l.active || levels[key]?.[l.id]);
  return render(c, 'Inventory', 'stock', (<>
    <form class="page" method="post" action="/admin/stock">
      <PageHeader title="Inventory" sub="Available is what buyers can order. Committed is held by unpaid order requests and invoices; it returns to Available if they expire.">{locations.length > 1 ? <a class="btn" href="/admin/transfers">Transfers</a> : null}</PageHeader>
      <p class="muted">To keep selling an item once its stock is used up, give it a date under “Backorder: ships by”. Buyers see the date before they order. Available never goes below 0: the units still owed are counted under Waiting, and new stock goes to them first (paid orders, then oldest). Clear the date to stop; orders already placed keep theirs.</p>
      {coming.size ? <p class="muted">Incoming is on its way from suppliers: see <a href="/admin/purchases?tab=open">Purchase orders</a>.</p> : null}
      <div class="card card-flush">
        <table class="tbl">
          <thead><tr><th></th><th>Product</th><th class="num">Price</th><th class="num">Committed</th><th class="num">Sold</th><th class="num">Waiting</th>{coming.size ? <th class="num">Incoming</th> : null}{onTheWay.size ? <th class="num">In transfer</th> : null}<th style="width:130px">Available</th><th style="width:170px">Backorder: ships by</th></tr></thead>
          <tbody>
            {items.slice((pg - 1) * PER_PAGE, pg * PER_PAGE).map(({ p, key, title, price, sku, image }) => {
              const qty = stock[key];
              return (
                <tr>
                  <td style="width:56px"><img class="thumb" src={productImageUrl(image)} alt="" /></td>
                  <td class="nowrap">
                    <a class="strong" href={`/admin/products/${p.slug}`}>{p.name}</a>{p.status === 'draft' ? <ProductBadge status={p.publishAt ? 'scheduled' : 'draft'} class="ml-8" /> : null}
                    {title ? <div>{title}</div> : null}
                    <div class="subtle mono fs-12">{sku || key}</div>
                    {p.mintage ? <div class="subtle fs-12">Limited edition of {p.mintage}</div> : null}
                  </td>
                  <td class="num">{money(price)}</td>
                  <td class="num">{n(held.results, key)}</td>
                  <td class="num">{n(sold.results, key)}</td>
                  <td class="num">{n(waiting.results, key)}</td>
                  {coming.size ? <td class="num">{coming.get(key) ?? 0}</td> : null}
                  {onTheWay.size ? <td class="num">{onTheWay.get(key) ?? 0}</td> : null}
                  <td>
                    {p.bundle
                      ? <><b>{qty ?? 0}</b><div class="subtle fs-12">Bundle: from its items</div></>
                      : qty === undefined
                      ? <span class="badge b-bad">no stock row</span>
                      : locations.length
                      ? <><b>{qty}</b>{placesOf(key).map((l) => {
                          const n = levels[key]?.[l.id] ?? 0;
                          const id = `lv_${l.id}_${key}`;
                          return (
                            <div class="mt-8">
                              <label class="subtle fs-12" for={id}>{l.name}{!l.active ? ' (inactive)' : l.online ? '' : ' (not sold online)'}</label>
                              <input type="hidden" name={`was_${id}`} value={String(n)} />
                              <input type="number" id={id} name={id} value={String(n)} min="0" max={MAX_LEVEL} aria-label={`${p.name}${title ? ` ${title}` : ''} at ${l.name}`} />
                            </div>
                          );
                        })}</>
                      : <><input type="hidden" name={`was_qty_${key}`} value={String(qty)} /><input type="number" name={`qty_${key}`} value={String(qty)} min="0" max="100000"
                          style={qty <= s.low_stock_threshold ? 'border-color:var(--warn)' : ''} aria-label={`${p.name}${title ? ` ${title}` : ''} available`} /></>}
                  </td>
                  <td>
                    {qty === undefined || !canBackorder(p) ? <span class="subtle">—</span> : (
                      <>
                        <input type="hidden" name={`was_bo_${key}`} value={backorder[key] ?? ''} />
                        <input type="date" name={`bo_${key}`} value={backorder[key] ?? ''} aria-label={`${p.name}${title ? ` ${title}` : ''} backorder ship date`} />
                        {backorder[key] && backorder[key] < day ? <div class="subtle fs-12">Date passed: no longer on backorder</div> : null}
                      </>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {pages > 1 ? (
        <nav class="hstack mt-12" aria-label="Inventory pages">
          {pg > 1 ? <a class="btn btn-plain" href={`/admin/stock?page=${pg - 1}`}>Previous</a> : null}
          <span class="muted">Page {pg} of {pages} · {items.length} items. Save before changing page.</span>
          {pg < pages ? <a class="btn btn-plain" href={`/admin/stock?page=${pg + 1}`}>Next</a> : null}
        </nav>
      ) : null}
      <p class="hint mt-12">Names, prices and photos are edited in <a href="/admin/products">Products</a>.</p>
      <div class="save-bar"><button class="btn btn-primary" type="submit">Save</button></div>
    </form>
    {locations.length > 1 ? (
      <form class="page" method="post" action="/admin/stock/move" data-nosavebar style="padding-top:0">
        <div class="card">
          <h2 class="mb-4">Move units between locations</h2>
          <p class="muted mt-0">At once: all of the units move, or none if the first location doesn’t hold that many. For units that travel, <a href="/admin/transfers/new">create a transfer</a>.</p>
          <div class="field"><label for="mv-key">Item</label>
            <select id="mv-key" name="key" required>
              {products.filter((p) => !p.bundle).flatMap((p) => purchaseKeys(p).map((key) => <option value={key}>{p.name}{p.variants.length ? ` — ${p.variants.find((v) => v.key === key)?.title ?? ''}` : ''}</option>))}
            </select></div>
          <div class="row3">
            <div class="field"><label for="mv-from">From</label><select id="mv-from" name="from">{locations.map((l) => <option value={String(l.id)}>{l.name}{l.active ? '' : ' (inactive)'}</option>)}</select></div>
            <div class="field"><label for="mv-to">To</label><select id="mv-to" name="to">{locations.map((l, i) => <option value={String(l.id)} selected={i === 1}>{l.name}{l.active ? '' : ' (inactive)'}</option>)}</select></div>
            <div class="field"><label for="mv-units">Units</label><input id="mv-units" type="number" name="units" min="1" max={MAX_LEVEL} required /></div>
          </div>
          <button class="btn" type="submit">Move units</button>
        </div>
      </form>
    ) : null}
  </>));
});

r.post('/', async (c) => {
  const f = await c.req.parseBody();
  const before = await readAllStock(c.env.DB);
  const products = await loadProducts(c.env.DB);
  // A bundle has no count of its own to set, and is never backordered.
  const known = new Set(products.flatMap((p) => (p.bundle ? [] : purchaseKeys(p))));
  // Ship dates: only fields changed on this page are written, so a change made meanwhile elsewhere stays.
  const shipped = new Set(products.filter(canBackorder).flatMap(purchaseKeys));
  const dates: D1PreparedStatement[] = [];
  const dated: string[] = [];
  const badDates: string[] = [];
  for (const [k, v] of Object.entries(f)) {
    if (!k.startsWith('bo_')) continue;
    const slug = k.slice(3);
    const date = str(v, 10);
    if (!shipped.has(slug) || date === str(f[`was_bo_${slug}`], 10)) continue;
    if (date && (!isShipDate(date) || date < today())) { badDates.push(slug); continue; }
    dates.push(c.env.DB.prepare('UPDATE stock SET backorder_date = ?1 WHERE slug = ?2').bind(date || null, slug));
    dated.push(`${slug}: ${date ? `backorder, ships by ${date}` : 'backorder off'}`);
  }
  const locations = await loadLocations(c.env.DB);
  const changes: string[] = [];
  const iso = new Date().toISOString();
  const stmts: D1PreparedStatement[] = [];
  for (const [k, v] of Object.entries(f)) {
    // The one count of a page opened before the first location was added: not a count at any location.
    if (!k.startsWith('qty_') || locations.length) continue;
    const slug = k.slice(4);
    const qty = Number(str(v, 10));
    if (!known.has(slug) || !Number.isInteger(qty) || qty < 0 || qty > 100_000 || before[slug] === undefined) continue;
    // Conditional on the value the page showed, so a checkout that reserved since it was opened isn't silently overwritten.
    const was = /^\d{1,6}$/.test(str(f[`was_qty_${slug}`], 10)) ? Number(str(f[`was_qty_${slug}`], 10)) : before[slug];
    if (was === qty) continue;
    stmts.push(c.env.DB.prepare('UPDATE stock SET qty = ?1, updated_at = ?2 WHERE slug = ?3 AND qty = ?4').bind(qty, iso, slug, was));
    changes.push(`${slug}: ${was} → ${qty}`);
  }
  if (locations.length) {
    const nameOf = new Map(locations.map((l) => [l.id, l.name]));
    for (const e of levelEdits(f, locations, known)) {
      stmts.push(setLevel(c.env.DB, e.slug, e.locationId, e.qty, e.was));
      changes.push(`${e.slug} at ${nameOf.get(e.locationId)}: ${e.was} → ${e.qty}`);
    }
  }
  const refused = badDates.length ? ` Ship date not saved for ${badDates.join(', ')}: pick today or a later day.` : '';
  if (!stmts.length && !dates.length) { flash(c, refused ? 'err' : 'ok', refused.trim() || 'No changes.'); return c.redirect('/admin/stock', 303); }
  // Last in the batch: new units go to waiting backorders before anyone can buy them.
  const res = await c.env.DB.batch<{ quantity: number }>([...stmts, ...dates, fillStatement(c.env.DB)]);
  const missed = res.slice(0, stmts.length).filter((x) => !x.meta.changes).length;
  await logActivity(c, `stock edit: ${[...changes, ...dated].join(', ')}`);
  const filled = (res[res.length - 1].results ?? []).reduce((n, r) => n + r.quantity, 0);
  const note = filled ? ` ${filled} unit${filled === 1 ? '' : 's'} set aside for waiting backorders.` : '';
  flash(c, missed || refused ? 'err' : 'ok', (missed ? `${missed} row(s) changed by a checkout while you edited — reload and try again.` : `Stock saved (${[...changes, ...dated].join(', ')}).`) + note + refused);
  return c.redirect('/admin/stock', 303);
});

/** Moves units from one location to another (lib/locations.ts moveStock). */
r.post('/move', async (c) => {
  const f = await c.req.parseBody();
  const back = (tone: 'ok' | 'err', text: string) => { flash(c, tone, text); return c.redirect('/admin/stock', 303); };
  const locations = await loadLocations(c.env.DB);
  const at = (k: string) => locations.find((l) => String(l.id) === str(f[k], 10));
  const from = at('from'), to = at('to');
  const key = str(f.key, 120);
  const units = Number(str(f.units, 10));
  if (!from || !to || from.id === to.id) return back('err', 'Pick two different locations.');
  if (!Number.isInteger(units) || units < 1 || units > MAX_LEVEL) return back('err', `Units must be a whole number from 1 to ${MAX_LEVEL}.`);
  if (!(await loadProducts(c.env.DB)).some((p) => !p.bundle && purchaseKeys(p).includes(key))) return back('err', 'Pick an item.');
  const done = await moveStock(c.env.DB, key, from.id, to.id, units);
  if (!done) return back('err', `${from.name} doesn’t hold ${units} of ${key}. Nothing was moved.`);
  await logActivity(c, `stock moved: ${units} × ${key}, ${from.name} → ${to.name}`);
  return back('ok', `${units} × ${key} moved from ${from.name} to ${to.name}.${done.filled ? ` ${done.filled} unit${done.filled === 1 ? '' : 's'} set aside for waiting backorders.` : ''}`);
});

export default r;
