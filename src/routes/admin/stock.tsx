// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import type { AppEnv } from '../../types';
import { flash } from '../../lib/auth';
import { loadProducts, productImageUrl, readAllStock, seedCatalog } from '../../lib/site';
import { ensureStockRows } from '../../core/stock';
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
  // An item's units include those inside bundles; a bundle's own row counts the bundles.
  const counts = (statuses: string) => db.prepare(
    `SELECT v.slug, SUM(v.units) AS n FROM order_line_stock v JOIN orders o ON o.id = v.order_id WHERE o.status IN (${statuses}) GROUP BY v.slug
     UNION ALL SELECT l.slug, SUM(l.quantity) AS n FROM order_lines l JOIN orders o ON o.id = l.order_id
       WHERE o.status IN (${statuses}) AND EXISTS (SELECT 1 FROM order_line_components c WHERE c.order_id = l.order_id AND c.line_slug = l.slug) GROUP BY l.slug`,
  );
  const [held, sold] = await db.batch<{ slug: string; n: number }>([counts("'reserved','awaiting_payment'"), counts("'paid','shipped'")]);
  const n = (rows: { slug: string; n: number }[], slug: string) => rows.reduce((sum, x) => (x.slug === slug ? sum + x.n : sum), 0);
  const s = c.var.settings;
  return render(c, 'Inventory', 'stock', (
    <form class="page" method="post" action="/admin/stock">
      <PageHeader title="Inventory" sub="Available is what buyers can order. Committed is held by unpaid order requests and invoices; it returns to Available if they expire." />
      <div class="card card-flush">
        <table class="tbl">
          <thead><tr><th></th><th>Product</th><th class="num">Price</th><th class="num">Committed</th><th class="num">Sold</th><th style="width:130px">Available</th></tr></thead>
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
                  <td>
                    {p.bundle
                      ? <><b>{qty ?? 0}</b><div class="subtle fs-12">Bundle: from its items</div></>
                      : qty === undefined
                      ? <span class="badge b-bad">no stock row</span>
                      : <input type="number" name={`qty_${key}`} value={String(qty)} min="0" max="100000"
                          style={qty <= s.low_stock_threshold ? 'border-color:var(--warn)' : ''} aria-label={`${p.name}${title ? ` ${title}` : ''} available`} />}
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
  // A bundle has no count of its own to set.
  const known = new Set((await loadProducts(c.env.DB)).flatMap((p) => (p.bundle ? [] : purchaseKeys(p))));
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
  if (!stmts.length) { flash(c, 'ok', 'No changes.'); return c.redirect('/admin/stock', 303); }
  const res = await c.env.DB.batch(stmts);
  const missed = res.filter((x) => !x.meta.changes).length;
  await logActivity(c, `stock edit: ${changes.join(', ')}`);
  flash(c, missed ? 'err' : 'ok', missed ? `${missed} row(s) changed by a checkout while you edited — reload and try again.` : `Stock saved (${changes.join(', ')}).`);
  return c.redirect('/admin/stock', 303);
});

export default r;
