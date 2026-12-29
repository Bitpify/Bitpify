// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { AppEnv } from '../../types';
import { flash } from '../../lib/auth';
import { isValidSlug, loadProducts, productImageUrl, IMAGE_REF_RE } from '../../core/catalog';
import { readShopStock } from '../../core/stock';
import {
  cleanRule, collectionProducts, getCollection, loadCollections, MAX_RULES, RULE_FIELDS, RULE_OPS, SORTS, unitsSold,
  type Collection, type CollectionSort, type Rule,
} from '../../core/collections';
import { mediaConfigured, storeImage, MAX_UPLOAD_BYTES } from '../../lib/media';
import { money, slugify, str } from '../../lib/util';
import { fieldStatements, fieldValuesOf, loadFieldDefs, parseFieldForm, type FieldDef } from '../../core/customFields';
import { CustomFieldsCard } from './customFields';
import { Icon, PageHeader, ProductBadge } from '../../views/ui';
import { TranslateButton } from './translations';
import { render, who, logActivity } from './common';

/**
 * Products → Collections. Manual collections list products picked here;
 * automated ones match rules (core/collections.ts) and update themselves.
 */
const r = new Hono<AppEnv>();

type Form = {
  title: string; handle: string; description: string; kind: string; match: string; sort: string; status: string; sortKey: string;
  seoTitle: string; seoDescription: string; image: string; rules: { field: string; op: string; value: string }[];
  custom?: Record<string, unknown>;
};

const EMPTY: Form = { title: '', handle: '', description: '', kind: 'manual', match: 'all', sort: 'manual', status: 'active', sortKey: '0', seoTitle: '', seoDescription: '', image: '', rules: [] };

const toForm = (c: Collection): Form => ({
  title: c.title, handle: c.handle, description: c.description, kind: c.kind, match: c.match, sort: c.sort, status: c.status,
  sortKey: String(c.sortKey), seoTitle: c.seoTitle, seoDescription: c.seoDescription, image: c.image ?? '', rules: c.rules,
});

async function readForm(c: Context<AppEnv>): Promise<{ f: Form; file: File | null }> {
  const b = await c.req.parseBody();
  const rules = Array.from({ length: MAX_RULES }, (_, i) => ({ field: str(b[`rule_field_${i}`], 20), op: str(b[`rule_op_${i}`], 20), value: str(b[`rule_value_${i}`], 120) }))
    .filter((x) => x.value);
  return {
    f: {
      title: str(b.title, 200), handle: str(b.handle, 100), description: String(b.description ?? '').slice(0, 6000), kind: str(b.kind, 20),
      match: str(b.match, 10), sort: str(b.sort, 20), status: str(b.status, 10), sortKey: str(b.sort_key, 10),
      seoTitle: str(b.seo_title, 120), seoDescription: str(b.seo_description, 400), image: str(b.image, 300), rules,
      // A field with content entries sends one value for each.
      custom: Object.fromEntries(Object.entries(await c.req.parseBody({ all: true })).filter(([k]) => k.startsWith('cf_')).map(([k, v]) => [k, (Array.isArray(v) ? v.map(String).join(',') : String(v)).slice(0, 6000)])),
    },
    file: b.image_file instanceof File && b.image_file.size ? b.image_file : null,
  };
}

type Valid = { title: string; handle: string; description: string; kind: 'manual' | 'automated'; match: 'all' | 'any'; sort: CollectionSort; status: 'active' | 'draft'; sortKey: number; seoTitle: string; seoDescription: string; image: string | null; rules: Rule[] };

function validate(f: Form, isNew: boolean): { ok: true; v: Valid } | { ok: false; error: string } {
  const title = f.title.replace(/\s+/g, ' ').trim();
  if (!title || title.length > 120) return { ok: false, error: 'Title is required (up to 120 characters).' };
  const handle = (f.handle || slugify(title)).trim();
  if (isNew && (!isValidSlug(handle) || handle === 'all')) return { ok: false, error: 'URL name: lowercase letters, digits and single hyphens, and not “all”.' };
  const kind = f.kind === 'automated' ? 'automated' : 'manual';
  const rules = f.rules.map(cleanRule);
  if (rules.some((x) => !x)) return { ok: false, error: 'A condition doesn’t fit: numbers need a number, text conditions need text, and tags can only be equal or not equal.' };
  if (kind === 'automated' && !rules.length) return { ok: false, error: 'An automated collection needs at least one condition.' };
  const sort = SORTS.find((s) => s.value === f.sort)?.value ?? 'manual';
  const sortKey = f.sortKey.trim() === '' ? 0 : Number(f.sortKey);
  if (!Number.isInteger(sortKey) || Math.abs(sortKey) > 100_000) return { ok: false, error: 'Position must be a whole number.' };
  const description = f.description.replace(/\r\n/g, '\n').trim();
  if (description.length > 5000) return { ok: false, error: 'Description is limited to 5,000 characters.' };
  return {
    ok: true,
    v: {
      title, handle, description, kind, match: f.match === 'any' ? 'any' : 'all', sort: kind === 'automated' && sort === 'manual' ? 'title' : sort,
      status: f.status === 'draft' ? 'draft' : 'active', sortKey, seoTitle: f.seoTitle, seoDescription: f.seoDescription,
      image: f.image && IMAGE_REF_RE.test(f.image) ? f.image : null, rules: rules as Rule[],
    },
  };
}

const Fields = ({ f, isNew, uploads, fieldDefs, stored }: { f: Form; isNew: boolean; uploads: boolean; fieldDefs: FieldDef[]; stored?: Record<string, string> }) => {
  const rules = [...f.rules, ...Array.from({ length: Math.max(1, Math.min(3, MAX_RULES - f.rules.length)) }, () => ({ field: 'tag', op: 'equals', value: '' }))].slice(0, MAX_RULES);
  return (
    <>
      <div class="card">
        <div class="field"><label for="c-title">Title</label><input id="c-title" type="text" name="title" value={f.title} required maxlength={120} placeholder="Summer collection" /></div>
        {isNew ? (
          <div class="field"><label for="c-handle">URL name</label><input id="c-handle" type="text" name="handle" value={f.handle} maxlength={80} placeholder="Filled in from the title" /><span class="hint">The address is /collections/<b>url-name</b>. It can't change later.</span></div>
        ) : null}
        <div class="field"><label for="c-desc">Description</label><textarea id="c-desc" name="description" rows={4} maxlength={5000}>{f.description}</textarea><span class="hint">Plain text, shown above the products. A blank line starts a new paragraph.</span></div>
      </div>
      <div class="card">
        <h2 class="mb-12">Collection type</h2>
        <label class="radio-card"><input type="radio" name="kind" value="manual" checked={f.kind !== 'automated'} /><div><b>Manual</b><div class="muted">Add products one by one, in the order you want.</div></div></label>
        <label class="radio-card"><input type="radio" name="kind" value="automated" checked={f.kind === 'automated'} /><div><b>Automated</b><div class="muted">Products that match the conditions join on their own, now and later.</div></div></label>
        <div class="field mt-12">
          <span class="lbl">Products must match</span>
          <div class="hstack">
            <label class="check"><input type="radio" name="match" value="all" checked={f.match !== 'any'} /> all conditions</label>
            <label class="check"><input type="radio" name="match" value="any" checked={f.match === 'any'} /> any condition</label>
          </div>
        </div>
        {rules.map((rule, i) => (
          <div class="row3" style="grid-template-columns:1fr 1fr 1fr">
            <select name={`rule_field_${i}`} aria-label={`Condition ${i + 1} field`}>{RULE_FIELDS.map((x) => <option value={x.value} selected={rule.field === x.value}>{x.label}</option>)}</select>
            <select name={`rule_op_${i}`} aria-label={`Condition ${i + 1} operator`}>{RULE_OPS.map((x) => <option value={x.value} selected={rule.op === x.value}>{x.label}</option>)}</select>
            <input type="text" name={`rule_value_${i}`} value={rule.value} maxlength={120} placeholder={i === 0 ? 'silver' : ''} aria-label={`Condition ${i + 1} value`} />
          </div>
        ))}
        <p class="hint mt-8">Conditions apply to automated collections. Prices are in the shop currency (e.g. 50 or 49.99); stock counts every variant. Leave a value empty to drop that condition; save to get more rows.</p>
      </div>
      <CustomFieldsCard defs={fieldDefs} stored={stored} values={f.custom} />
      <div class="card">
        <h2 class="mb-12">Search engine listing</h2>
        <div class="field"><label for="c-seo-t">Page title</label><input id="c-seo-t" type="text" name="seo_title" value={f.seoTitle} maxlength={70} placeholder="Defaults to the collection title" /></div>
        <div class="field"><label for="c-seo-d">Meta description</label><textarea id="c-seo-d" name="seo_description" rows={2} maxlength={320}>{f.seoDescription}</textarea></div>
      </div>
      <div class="card">
        <h2 class="mb-12">Publishing</h2>
        <div class="row">
          <div class="field"><label for="c-status">Status</label><select id="c-status" name="status"><option value="active" selected={f.status !== 'draft'}>Active</option><option value="draft" selected={f.status === 'draft'}>Draft</option></select></div>
          <div class="field"><label for="c-sort-key">Position</label><input id="c-sort-key" type="number" name="sort_key" value={f.sortKey} /><span class="hint">Order on the collections page.</span></div>
        </div>
        <div class="field"><label for="c-sort">Sort products</label><select id="c-sort" name="sort">{SORTS.map((s) => <option value={s.value} selected={f.sort === s.value}>{s.label}{s.value === 'manual' ? ' (manual collections)' : ''}</option>)}</select></div>
        <div class="field">
          <label for="c-img">Image</label>
          {f.image ? <img src={productImageUrl(f.image)} alt="" style="max-height:120px;border-radius:8px;margin-bottom:6px" /> : null}
          <input type="hidden" name="image" value={f.image} />
          {uploads ? <input id="c-img" type="file" name="image_file" accept="image/png,image/jpeg,image/webp,image/gif,image/avif" /> : <span class="hint">Uploads need an R2 bucket bound as MEDIA.</span>}
          {f.image ? <label class="check mt-8"><input type="checkbox" name="remove_image" value="1" /> Remove the image</label> : null}
        </div>
      </div>
    </>
  );
};

// ── List ────────────────────────────────────────────────────────────────
r.get('/', async (c) => {
  const db = c.env.DB;
  const [cols, products] = await Promise.all([loadCollections(db), loadProducts(db, { status: 'active' })]);
  const stock = (await readShopStock(db, products)).bySlug;
  return render(c, 'Collections', 'collections', (
    <div class="page">
      <PageHeader title="Collections" sub="Group products, by hand or by conditions. Each collection has its own page at /collections/…">
        <a class="btn btn-primary" href="/admin/collections/new"><Icon name="plus" />Create collection</a>
      </PageHeader>
      <div class="card card-flush">
        {cols.length ? (
          <table class="tbl">
            <thead><tr><th></th><th>Title</th><th>Type</th><th>Status</th><th class="num">Products</th></tr></thead>
            <tbody>
              {cols.map((col) => (
                <tr>
                  <td style="width:56px">{col.image ? <img class="thumb" src={productImageUrl(col.image)} alt="" /> : <div class="thumb"><Icon name="image" /></div>}</td>
                  <td class="nowrap"><a class="strong" href={`/admin/collections/${col.handle}`}>{col.title}</a><div class="subtle mono fs-12">/collections/{col.handle}</div></td>
                  <td class="muted">{col.kind === 'automated' ? `Automated · ${col.rules.length} condition${col.rules.length === 1 ? '' : 's'}` : 'Manual'}</td>
                  <td><span class={`badge ${col.status === 'active' ? 'b-ok' : ''}`}>{col.status === 'active' ? 'Active' : 'Draft'}</span></td>
                  <td class="num">{collectionProducts(col, products, stock).length}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <div class="empty"><b>No collections yet</b><a href="/admin/collections/new">Create your first collection →</a></div>}
      </div>
    </div>
  ));
});

// ── Create ──────────────────────────────────────────────────────────────
const NewPage = async (c: Context<AppEnv>, f: Form, error?: string) => render(c, 'Create collection', 'collections', (
  <form class="page" method="post" action="/admin/collections/new" enctype="multipart/form-data">
    <PageHeader title="Create collection" back="/admin/collections" />
    {error ? <div class="flash flash-err" role="alert">{error}</div> : null}
    <Fields f={f} isNew uploads={mediaConfigured(c.env)} fieldDefs={await loadFieldDefs(c.env.DB, 'collection')} />
    <div class="save-bar"><button class="btn btn-primary" type="submit">Save collection</button></div>
  </form>
));

r.get('/new', (c) => NewPage(c, EMPTY));

async function imageFrom(c: Context<AppEnv>, file: File | null): Promise<{ ref?: string; error?: string }> {
  if (!file) return {};
  const len = Number(c.req.header('content-length') ?? NaN);
  if (!Number.isFinite(len) || len > MAX_UPLOAD_BYTES) return { error: 'The image is too large.' };
  const res = await storeImage(c.env, 'theme', file);
  return 'ref' in res ? { ref: res.ref } : { error: res.error };
}

r.post('/new', async (c) => {
  const { f, file } = await readForm(c);
  const res = validate(f, true);
  if (!res.ok) return NewPage(c, f, res.error);
  const custom = parseFieldForm(await loadFieldDefs(c.env.DB, 'collection'), f.custom ?? {});
  if (!custom.ok) return NewPage(c, f, custom.error);
  const img = await imageFrom(c, file);
  if (img.error) return NewPage(c, f, img.error);
  const v = res.v;
  const t = Date.now();
  try {
    await c.env.DB.prepare(
      `INSERT INTO collections (handle, title, description, image, kind, rules, match, sort, status, sort_key, seo_title, seo_description, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?13)`,
    ).bind(v.handle, v.title, v.description, img.ref ?? null, v.kind, JSON.stringify(v.rules), v.match, v.sort, v.status, v.sortKey, v.seoTitle, v.seoDescription, t).run();
  } catch {
    return NewPage(c, f, `A collection at /collections/${v.handle} already exists.`);
  }
  const customStmts = fieldStatements(c.env.DB, 'collection', v.handle, custom.values);
  if (customStmts.length) await c.env.DB.batch(customStmts);
  await logActivity(c, `collection created: ${v.handle}`);
  flash(c, 'ok', v.kind === 'manual' ? 'Collection saved. Add products below.' : 'Collection saved.');
  return c.redirect(`/admin/collections/${v.handle}`, 303);
});

// ── Edit ────────────────────────────────────────────────────────────────
r.get('/:handle', async (c) => {
  const col = await getCollection(c.env.DB, c.req.param('handle'));
  if (!col) return c.notFound();
  const all = await loadProducts(c.env.DB);
  const active = all.filter((p) => p.status === 'active');
  const stock = (await readShopStock(c.env.DB, all)).bySlug;
  const shown = collectionProducts(col, active, stock, await unitsSold(c.env.DB));
  const bySlug = new Map(all.map((p) => [p.slug, p]));
  const [fieldDefs, stored] = await Promise.all([loadFieldDefs(c.env.DB, 'collection'), fieldValuesOf(c.env.DB, 'collection', col.handle)]);
  return render(c, col.title, 'collections', (
    <div class="page">
      <PageHeader title={col.title} back="/admin/collections" sub={`/collections/${col.handle}`}>
        {col.status === 'active' ? <a class="btn" href={`/collections/${col.handle}`} target="_blank" rel="noopener"><Icon name="ext" />View</a> : null}
        <TranslateButton c={c} entity="collection" id={col.handle} />
      </PageHeader>
      <div class="cols">
        <form method="post" action={`/admin/collections/${col.handle}`} enctype="multipart/form-data">
          <Fields f={toForm(col)} isNew={false} uploads={mediaConfigured(c.env)} fieldDefs={fieldDefs} stored={stored} />
          <div class="save-bar"><button class="btn btn-primary" type="submit">Save</button></div>
        </form>
        <div>
          <div class="card">
            <div class="card-h"><h2>Products</h2><span class="muted">{shown.length} in the shop</span></div>
            {col.kind === 'manual' ? (
              <>
                {col.productSlugs.length ? col.productSlugs.map((slug, i) => {
                  const p = bySlug.get(slug);
                  return (
                    <div class="spread" style="padding:6px 0;border-bottom:1px solid var(--border)">
                      <span class="hstack" style="gap:10px;min-width:0">
                        {p?.image ? <img class="thumb" src={productImageUrl(p.image)} alt="" /> : <span class="thumb" />}
                        <span>{p?.name ?? slug}{p && p.status !== 'active' ? <ProductBadge status={p.publishAt ? 'scheduled' : p.status} class="ml-8" /> : null}</span>
                      </span>
                      <form method="post" action={`/admin/collections/${col.handle}/products`} class="hstack" style="gap:2px">
                        <input type="hidden" name="slug" value={slug} />
                        <button class="btn btn-plain" name="action" value="up" disabled={i === 0} aria-label="Move up">↑</button>
                        <button class="btn btn-plain" name="action" value="down" disabled={i === col.productSlugs.length - 1} aria-label="Move down">↓</button>
                        <button class="btn btn-plain" name="action" value="remove" aria-label={`Remove ${p?.name ?? slug}`}><Icon name="x" /></button>
                      </form>
                    </div>
                  );
                }) : <p class="muted mt-0">No products yet. Pick a product below and press Add.</p>}
                <form method="post" action={`/admin/collections/${col.handle}/products`} class="hstack" style="margin-top:12px">
                  <input type="hidden" name="action" value="add" />
                  <select class="flex-1" name="slug" aria-label="Product to add">
                    {all.filter((p) => !col.productSlugs.includes(p.slug) && p.status !== 'archived').map((p) => <option value={p.slug}>{p.name}{p.publishAt ? ' (scheduled)' : p.status === 'draft' ? ' (draft)' : ''}</option>)}
                  </select>
                  <button class="btn" type="submit">Add</button>
                </form>
              </>
            ) : shown.length ? shown.map((p) => (
              <div class="spread" style="padding:6px 0;border-bottom:1px solid var(--border)">
                <span class="hstack" style="gap:10px">{p.image ? <img class="thumb" src={productImageUrl(p.image)} alt="" /> : <span class="thumb" />}<a href={`/admin/products/${p.slug}`}>{p.name}</a></span>
                <span class="muted">{money(p.minPriceCents)}</span>
              </div>
            )) : <p class="muted mt-0">No active product matches the conditions yet. Change a condition, or publish products that match.</p>}
          </div>
          <div class="card">
            <div class="card-h"><h2>Delete</h2></div>
            <p class="muted mt-0">Products stay; only the collection and its page go.</p>
            <form method="post" action={`/admin/collections/${col.handle}/delete`} data-confirm={`Delete ${col.title}?`}><button class="btn btn-danger" type="submit">Delete collection</button></form>
          </div>
        </div>
      </div>
    </div>
  ));
});

r.post('/:handle', async (c) => {
  const col = await getCollection(c.env.DB, c.req.param('handle'));
  if (!col) return c.notFound();
  const { f, file } = await readForm(c);
  f.handle = col.handle;
  const res = validate(f, false);
  if (!res.ok) { flash(c, 'err', res.error); return c.redirect(`/admin/collections/${col.handle}`, 303); }
  const custom = parseFieldForm(await loadFieldDefs(c.env.DB, 'collection'), f.custom ?? {});
  if (!custom.ok) { flash(c, 'err', custom.error); return c.redirect(`/admin/collections/${col.handle}`, 303); }
  const img = await imageFrom(c, file);
  if (img.error) { flash(c, 'err', img.error); return c.redirect(`/admin/collections/${col.handle}`, 303); }
  const body = await c.req.parseBody();
  const v = res.v;
  const image = img.ref ?? (body.remove_image ? null : col.image);
  await c.env.DB.prepare(
    `UPDATE collections SET title = ?1, description = ?2, image = ?3, kind = ?4, rules = ?5, match = ?6, sort = ?7, status = ?8, sort_key = ?9,
       seo_title = ?10, seo_description = ?11, updated_at = ?12 WHERE handle = ?13`,
  ).bind(v.title, v.description, image, v.kind, JSON.stringify(v.rules), v.match, v.sort, v.status, v.sortKey, v.seoTitle, v.seoDescription, Date.now(), col.handle).run();
  const customStmts = fieldStatements(c.env.DB, 'collection', col.handle, custom.values);
  if (customStmts.length) await c.env.DB.batch(customStmts);
  await logActivity(c, `collection edited: ${col.handle}`);
  flash(c, 'ok', 'Saved.');
  return c.redirect(`/admin/collections/${col.handle}`, 303);
});

r.post('/:handle/products', async (c) => {
  const col = await getCollection(c.env.DB, c.req.param('handle'));
  if (!col) return c.notFound();
  const b = await c.req.parseBody();
  const slug = str(b.slug, 100);
  const action = str(b.action, 10);
  let list = [...col.productSlugs];
  if (action === 'add') {
    const exists = await c.env.DB.prepare('SELECT 1 AS x FROM products WHERE slug = ?1').bind(slug).first();
    if (exists && !list.includes(slug) && list.length < 500) list.push(slug);
  } else if (action === 'remove') list = list.filter((x) => x !== slug);
  else if (action === 'up' || action === 'down') {
    const i = list.indexOf(slug), j = action === 'up' ? i - 1 : i + 1;
    if (i >= 0 && j >= 0 && j < list.length) [list[i], list[j]] = [list[j], list[i]];
  }
  const db = c.env.DB;
  await db.batch([
    db.prepare('DELETE FROM collection_products WHERE handle = ?1').bind(col.handle),
    ...list.map((s, i) => db.prepare('INSERT INTO collection_products (handle, product_slug, position) VALUES (?1, ?2, ?3)').bind(col.handle, s, i)),
    db.prepare('UPDATE collections SET updated_at = ?1 WHERE handle = ?2').bind(Date.now(), col.handle),
  ]);
  return c.redirect(`/admin/collections/${col.handle}`, 303);
});

r.post('/:handle/delete', async (c) => {
  const col = await getCollection(c.env.DB, c.req.param('handle'));
  if (!col) return c.notFound();
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM collection_products WHERE handle = ?1').bind(col.handle),
    c.env.DB.prepare('DELETE FROM collections WHERE handle = ?1').bind(col.handle),
  ]);
  await logActivity(c, `collection deleted: ${col.handle}`);
  flash(c, 'ok', `${col.title} deleted.`);
  return c.redirect('/admin/collections', 303);
});

export default r;
