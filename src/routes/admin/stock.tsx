// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import type { AppEnv } from '../../types';
import { flash } from '../../lib/auth';
import { loadProducts, productImageUrl, readAllStock, seedCatalog } from '../../lib/site';
import { ensureStockRows } from '../../core/stock';
import { isShipDate, readBackorderDates, today, waitingSql } from '../../core/backorders';
import { fillBackorders } from '../../lib/backorders';
import { purchaseKeys } from '../../core/catalog';
import { money, str } from '../../lib/util';
import { PageHeader, ProductBadge } from '../../views/ui';
import { render, who, logActivity } from './common';

/**
 * Stock only. Names, prices and photos are edited in Products; quantities
 * live in the D1 `stock` table, which the storefront reads and the checkout
 * decrements.
 */
const r = new Hono<AppEnv>();

r.get('/', async (c) => {
  const db = c.env.DB;
  await seedCatalog(db);
  await ensureStockRows(db);
  const products = (await loadProducts(db)).filter((p) => p.status !== 'archived');
  const stock = await readAllStock(db);
  const backorder = await readBackorderDates(db);
  const day = today();
  const [held, sold, waiting] = await db.batch<{ slug: string; n: number }>([
    db.prepare("SELECT l.slug, SUM(l.quantity) AS n FROM order_lines l JOIN orders o ON o.id = l.order_id WHERE o.status IN ('reserved','awaiting_payment') GROUP BY l.slug"),
    db.prepare("SELECT l.slug, SUM(l.quantity) AS n FROM order_lines l JOIN orders o ON o.id = l.order_id WHERE o.status IN ('paid','shipped') GROUP BY l.slug"),
    db.prepare(`SELECT l.slug, SUM(${waitingSql('l')}) AS n FROM order_lines l JOIN orders o ON o.id = l.order_id WHERE l.backorder_owed > 0 AND o.status IN ('reserved','awaiting_payment','paid') GROUP BY l.slug`),
  ]);
  const n = (rows: { slug: string; n: number }[], slug: string) => rows.find((x) => x.slug === slug)?.n ?? 0;
  const s = c.var.settings;
  return render(c, 'Inventory', 'stock', (
    <form class="page" method="post" action="/admin/stock">
      <PageHeader title="Inventory" sub="Available is what buyers can order. Committed is held by unpaid order requests and invoices; it returns to Available if they expire." />
      <p class="muted">To keep selling an item once its stock is used up, give it a date under “Backorder: ships by”. Buyers see the date before they order. Available never goes below 0: the units still owed are counted under Waiting, and new stock goes to them first (paid orders, then oldest). Clear the date to stop; orders already placed keep theirs.</p>
      <div class="card card-flush">
        <table class="tbl">
          <thead><tr><th></th><th>Product</th><th class="num">Price</th><th class="num">Committed</th><th class="num">Sold</th><th class="num">Waiting</th><th style="width:130px">Available</th><th style="width:170px">Backorder: ships by</th></tr></thead>
          <tbody>
            {products.flatMap((p) => (p.variants.length ? p.variants.map((v) => ({ p, key: v.key, title: v.title, price: v.priceCents, sku: v.sku, image: v.image ?? p.image })) : [{ p, key: p.slug, title: null as string | null, price: p.priceCents, sku: '', image: p.image }]).map(({ p, key, title, price, sku, image }) => {
              const qty = stock[key];
              return (
                <tr>
                  <td style="width:56px"><img class="thumb" src={productImageUrl(image)} alt="" /></td>
                  <td class="nowrap">
                    <a class="strong" href={`/admin/products/${p.slug}`}>{p.name}</a>{p.status === 'draft' ? <ProductBadge status="draft" class="ml-8" /> : null}
                    {title ? <div>{title}</div> : null}
                    <div class="subtle mono fs-12">{sku || key}</div>
                    {p.mintage ? <div class="subtle fs-12">Limited edition of {p.mintage}</div> : null}
                  </td>
                  <td class="num">{money(price)}</td>
                  <td class="num">{n(held.results, key)}</td>
                  <td class="num">{n(sold.results, key)}</td>
                  <td class="num">{n(waiting.results, key)}</td>
                  <td>
                    {qty === undefined
                      ? <span class="badge b-bad">no stock row</span>
                      : <input type="number" name={`qty_${key}`} value={String(qty)} min="0" max="100000"
                          style={qty <= s.low_stock_threshold ? 'border-color:var(--warn)' : ''} aria-label={`${p.name}${title ? ` ${title}` : ''} available`} />}
                  </td>
                  <td>
                    {qty === undefined || p.kind !== 'physical' ? <span class="subtle">—</span> : (
                      <>
                        <input type="hidden" name={`was_bo_${key}`} value={backorder[key] ?? ''} />
                        <input type="date" name={`bo_${key}`} value={backorder[key] ?? ''} aria-label={`${p.name}${title ? ` ${title}` : ''} backorder ship date`} />
                        {backorder[key] && backorder[key] < day ? <div class="subtle fs-12">Date passed: no longer on backorder</div> : null}
                      </>
                    )}
                  </td>
                </tr>
              );
            }))}
          </tbody>
        </table>
      </div>
      <p class="hint mt-12">Names, prices and photos are edited in <a href="/admin/products">Products</a>.</p>
      <div class="save-bar"><button class="btn btn-primary" type="submit">Save</button></div>
    </form>
  ));
});

r.post('/', async (c) => {
  const f = await c.req.parseBody();
  const before = await readAllStock(c.env.DB);
  const products = await loadProducts(c.env.DB);
  const known = new Set(products.flatMap(purchaseKeys));
  // Ship dates: only fields changed on this page are written, so a change made meanwhile elsewhere stays.
  const shipped = new Set(products.filter((p) => p.kind === 'physical').flatMap(purchaseKeys));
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
  const changes: string[] = [];
  const iso = new Date().toISOString();
  const stmts: D1PreparedStatement[] = [];
  for (const [k, v] of Object.entries(f)) {
    if (!k.startsWith('qty_')) continue;
    const slug = k.slice(4);
    const qty = Number(str(v, 10));
    if (!known.has(slug) || !Number.isInteger(qty) || qty < 0 || qty > 100_000 || before[slug] === undefined) continue;
    if (before[slug] === qty) continue;
    // Conditional on the value we showed, so a checkout that reserved in the
    // meantime isn't silently overwritten.
    stmts.push(c.env.DB.prepare('UPDATE stock SET qty = ?1, updated_at = ?2 WHERE slug = ?3 AND qty = ?4').bind(qty, iso, slug, before[slug]));
    changes.push(`${slug}: ${before[slug]} → ${qty}`);
  }
  const refused = badDates.length ? ` Ship date not saved for ${badDates.join(', ')}: pick today or a later day.` : '';
  if (!stmts.length && !dates.length) { flash(c, refused ? 'err' : 'ok', refused.trim() || 'No changes.'); return c.redirect('/admin/stock', 303); }
  const res = await c.env.DB.batch([...stmts, ...dates]);
  const missed = res.slice(0, stmts.length).filter((x) => !x.meta.changes).length;
  await logActivity(c, `stock edit: ${[...changes, ...dated].join(', ')}`);
  const filled = stmts.length ? await fillBackorders(c.env.DB) : 0;
  const note = filled ? ` ${filled} unit${filled === 1 ? '' : 's'} set aside for waiting backorders.` : '';
  flash(c, missed || refused ? 'err' : 'ok', (missed ? `${missed} row(s) changed by a checkout while you edited — reload and try again.` : `Stock saved (${[...changes, ...dated].join(', ')}).`) + note + refused);
  return c.redirect('/admin/stock', 303);
});

export default r;
