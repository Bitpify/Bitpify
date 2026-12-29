// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import type { Context } from 'hono';
import { productImageUrl } from '../../core/catalog';
import { loadFieldDefs } from '../../core/customFields';
import {
  CONTENT_LIMITS, ENTRY_TYPES, entryPath, entryTypeLabel, getEntry, getType, isEntryType, loadEntries, loadTypes, parseEntryValue, readFields, TYPE_STARTS, typePath, usersOf, validHandle,
  type ContentType, type Entry, type EntryField,
} from '../../core/contentTypes';
import { flash } from '../../lib/auth';
import { deleteMedia, MAX_UPLOAD_BYTES, mediaConfigured, storeImage } from '../../lib/media';
import { isOwner } from '../../lib/permissions';
import { fmtDate, slugify, str } from '../../lib/util';
import type { AppEnv } from '../../types';
import { Icon, PageHeader } from '../../views/ui';
import { logActivity, render } from './common';
import { MarkdownField } from './content';
import { TranslateButton } from './translations';

/** Content → Content types (core/contentTypes.ts): the types, their fields and their entries. For staff with the Content permission. */
const r = new Hono<AppEnv>();
const HOME = '/admin/content/types';
const BLANK_ROWS = 4;
const one = (v: unknown) => (Array.isArray(v) ? v[v.length - 1] : v);
const oneLine = (v: unknown, max: number) => str(one(v), max * 2).replace(/\s+/g, ' ').trim();

// ── The types ────────────────────────────────────────────────────────────
r.get('/', async (c) => {
  const [types, entries] = await Promise.all([loadTypes(c.env.DB), loadEntries(c.env.DB)]), count = (t: string) => entries.filter((e) => e.type === t).length;
  return render(c, 'Content types', 'contenttypes', (
    <div class="page">
      <PageHeader title="Content types" sub="Write something once, such as a size guide or a maker, and show it on every product it belongs to.">{types.length < CONTENT_LIMITS.types ? <a class="btn btn-primary" href={`${HOME}/new`}><Icon name="plus" />Add content type</a> : null}</PageHeader>
      {types.length ? (
        <div class="card card-flush"><table class="tbl"><thead><tr><th>Content type</th><th class="num">Entries</th><th>Pages</th><th>Changed</th></tr></thead>
          <tbody>{types.map((t) => <tr class="click" data-href={`${HOME}/${t.handle}`}><td><a class="strong" href={`${HOME}/${t.handle}`}>{t.name}</a><div class="subtle fs-12">{t.fields.map((f) => f.label).join(', ') || 'Title and picture only'}</div></td><td class="num">{count(t.handle)}</td><td>{t.pages ? <span class="mono fs-12">{typePath(t.handle)}</span> : <span class="muted">None</span>}</td><td class="muted">{fmtDate(t.updatedAt)}</td></tr>)}</tbody></table></div>
      ) : null}
      <div class={`card${types.length ? '' : ' empty'}`}>
        {types.length ? <h2 class="mb-8">Start from an example</h2> : <><b>No content types yet</b><span>Start from an example, or from scratch.</span></>}
        <div class="hstack mt-8" style={`flex-wrap:wrap${types.length ? '' : ';justify-content:center'}`}>{Object.entries(TYPE_STARTS).map(([k, x]) => <a class="btn" href={`${HOME}/new?start=${k}`}>{x.label}</a>)}</div>
      </div>
    </div>
  ));
});

type TypeForm = { name: string; handle: string; description: string; pages: boolean; fields: (Partial<EntryField> & { gone?: boolean })[] };
const typeForm = (c: Context<AppEnv>, t: ContentType | null, f: TypeForm, error?: string) => render(c, t ? `${t.name}: settings` : 'Add content type', 'contenttypes', (
  <div class="page-narrow">
    <PageHeader title={t ? `${t.name}: settings` : 'Add content type'} back={t ? `${HOME}/${t.handle}` : HOME}>{t ? <TranslateButton c={c} entity="content" id={t.handle} /> : null}</PageHeader>
    {error ? <div class="flash flash-err" role="alert">{error}</div> : null}
    <form method="post" action={t ? `${HOME}/${t.handle}/edit` : `${HOME}/new`} {...(t ? {} : { 'data-nosavebar': '' })}>
      <div class="card">
        <div class="field"><label for="ct-name">Name</label><input id="ct-name" type="text" name="name" value={f.name} required maxlength={CONTENT_LIMITS.name} placeholder="Size guides" /><span class="hint">For several of them, such as Size guides or Makers.</span></div>
        {t ? null : <div class="field"><label for="ct-handle">URL name</label><input id="ct-handle" type="text" name="handle" value={f.handle} maxlength={CONTENT_LIMITS.typeHandle} placeholder="Filled in from the name" /><span class="hint">It can’t be changed later.</span></div>}
        <label class="check"><input type="checkbox" name="pages" value="1" checked={f.pages} /><span>Give every entry a page of its own<span class="hint" style="display:block">{t ? <>At <span class="mono">{typePath(t.handle)}/…</span>, w</> : 'W'}ith the products it belongs to. Products then link to it. Without this, an entry opens right on the product page: good for a size guide.</span></span></label>
        <div class="field mt-12"><label for="ct-desc">Description (optional)</label><textarea id="ct-desc" name="description" rows={2} maxlength={CONTENT_LIMITS.description}>{f.description}</textarea><span class="hint">Shown on top of the page that lists the entries.</span></div>
      </div>
      <div class="card">
        <h2 class="mb-8">Fields</h2>
        <p class="hint mt-0">Every entry has a title and a picture. Add what else it should say, in the order it is shown. Up to {CONTENT_LIMITS.fields}.</p>
        {[...f.fields, ...Array.from({ length: Math.min(BLANK_ROWS, Math.max(0, CONTENT_LIMITS.fields - f.fields.length)) }, (): TypeForm['fields'][number] => ({}))].map((x, i) => {
          const kept = t?.fields.find((k) => k.key === x.key);
          return (
            <div class="row" style="grid-template-columns:2fr 1.3fr auto;align-items:end">
              <input type="hidden" name={`key_${i}`} value={x.key ?? ''} />
              <div class="field"><label for={`ct-l-${i}`}>Name of field {i + 1}</label><input id={`ct-l-${i}`} type="text" name={`label_${i}`} value={x.label ?? ''} maxlength={60} placeholder={i >= f.fields.length ? 'Leave empty for none' : undefined} /></div>
              {kept ? <div class="field"><span class="lbl">Type</span><input type="hidden" name={`type_${i}`} value={kept.type} /><div style="padding:8px 0">{entryTypeLabel(kept.type)}</div></div>
                : <div class="field"><label for={`ct-t-${i}`}>Type</label><select id={`ct-t-${i}`} name={`type_${i}`}>{ENTRY_TYPES.map(([v, l]) => <option value={v} selected={x.type === v}>{l}</option>)}</select></div>}
              <label class="check" style="padding-bottom:14px">{kept ? <><input type="checkbox" name={`gone_${i}`} value="1" checked={!!x.gone} /> Remove</> : <span style="width:78px" />}</label>
            </div>
          );
        })}
        <p class="hint">Need more? Save, and empty rows appear again. A field you remove takes its text out of every entry the next time the entry is saved.</p>
      </div>
      <div class="save-bar"><button class="btn btn-primary" type="submit">{t ? 'Save' : 'Add content type'}</button></div>
    </form>
    {t ? <form method="post" action={`${HOME}/${t.handle}/delete`} data-confirm={`Delete “${t.name}” with all its entries? This can’t be undone.`} class="mt-12"><button class="btn btn-critical" type="submit">Delete content type</button></form> : null}
  </div>
));

async function readTypeForm(c: Context<AppEnv>): Promise<TypeForm> {
  const b = await c.req.parseBody();
  return {
    name: oneLine(b.name, CONTENT_LIMITS.name), handle: str(b.handle, 80).trim(), description: str(b.description, CONTENT_LIMITS.description).trim(), pages: b.pages === '1',
    fields: Array.from({ length: CONTENT_LIMITS.fields }, (_, i) => { const type = str(b[`type_${i}`], 20); return { key: str(b[`key_${i}`], 40), label: oneLine(b[`label_${i}`], 60), type: isEntryType(type) ? type : undefined, gone: b[`gone_${i}`] === '1' }; }).filter((x) => x.label),
  };
}
const checkType = (f: TypeForm) => (!f.name || f.name.length > CONTENT_LIMITS.name ? `A name is required (up to ${CONTENT_LIMITS.name} characters).` : null);

r.get('/new', (c) => {
  const k = c.req.query('start') ?? '', s = Object.hasOwn(TYPE_STARTS, k) ? TYPE_STARTS[k]!.type : null;
  return typeForm(c, null, s ? { ...s, handle: '' } : { name: '', handle: '', description: '', pages: false, fields: [] });
});
r.post('/new', async (c) => {
  const f = await readTypeForm(c), handle = f.handle || slugify(f.name).slice(0, CONTENT_LIMITS.typeHandle).replace(/-+$/, ''), error = checkType(f) ?? (validHandle(handle, CONTENT_LIMITS.typeHandle) ? null : 'URL name: lowercase letters, digits and single hyphens, and not a word like “new” or “edit”.');
  if (error) return typeForm(c, null, f, error);
  const t = Date.now(), res = await c.env.DB.prepare(`INSERT OR IGNORE INTO content_types (handle, name, description, fields, pages, created_at, updated_at) SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?6 WHERE (SELECT COUNT(*) FROM content_types) < ${CONTENT_LIMITS.types}`)
    .bind(handle, f.name, f.description, JSON.stringify(readFields(f.fields)), f.pages ? 1 : 0, t).run();
  if (!res.meta.changes) return typeForm(c, null, f, `There is a content type with the URL name “${handle}” already, or you have ${CONTENT_LIMITS.types}.`);
  await logActivity(c, `content type added: ${handle}`);
  flash(c, 'ok', 'Content type added. Now add its first entry.');
  return c.redirect(`${HOME}/${handle}`, 303);
});

const typeOf = (c: Context<AppEnv>) => getType(c.env.DB, c.req.param('type')!);
r.get('/:type/edit', async (c) => { const t = await typeOf(c); return t ? typeForm(c, t, t) : c.notFound(); });
r.post('/:type/edit', async (c) => {
  const t = await typeOf(c);
  if (!t) return c.notFound();
  const f = await readTypeForm(c), error = checkType(f);
  if (error) return typeForm(c, t, f, error);
  // A field that is there keeps its type: its entries were checked against it.
  const fields = readFields(f.fields.filter((x) => !x.gone).map((x) => ({ ...x, type: t.fields.find((k) => k.key === x.key)?.type ?? x.type })));
  await c.env.DB.prepare('UPDATE content_types SET name = ?2, description = ?3, fields = ?4, pages = ?5, updated_at = ?6 WHERE handle = ?1').bind(t.handle, f.name, f.description, JSON.stringify(fields), f.pages ? 1 : 0, Date.now()).run();
  await logActivity(c, `content type edited: ${t.handle}`);
  flash(c, 'ok', 'Saved.');
  return c.redirect(`${HOME}/${t.handle}/edit`, 303);
});
r.post('/:type/delete', async (c) => {
  const t = await typeOf(c);
  if (!t) return c.notFound();
  const used = (await loadFieldDefs(c.env.DB)).filter((d) => d.content?.type === t.handle);
  // The database refuses too: a custom field references its type.
  const gone = used.length ? false : await c.env.DB.prepare('DELETE FROM content_types WHERE handle = ?1').bind(t.handle).run().then(() => true, () => false);
  if (!gone) { flash(c, 'err', `The custom field ${used.map((d) => `“${d.label}”`).join(', ') || 'of a product or collection'} points to it. Delete that field first, in Settings → Custom fields.`); return c.redirect(`${HOME}/${t.handle}/edit`, 303); }
  await logActivity(c, `content type deleted: ${t.handle}`);
  flash(c, 'ok', 'Content type deleted.');
  return c.redirect(HOME, 303);
});

// ── Entries ──────────────────────────────────────────────────────────────
r.get('/:type', async (c) => {
  const t = await typeOf(c);
  if (!t) return c.notFound();
  const [entries, defs] = await Promise.all([loadEntries(c.env.DB, t.handle), loadFieldDefs(c.env.DB)]), linked = defs.filter((d) => d.content?.type === t.handle);
  return render(c, t.name, 'contenttypes', (
    <div class="page">
      <PageHeader title={t.name} back={HOME} sub={t.pages ? typePath(t.handle) : 'Opens on the products it belongs to'}>
        {t.pages ? <a class="btn" href={typePath(t.handle)} target="_blank" rel="noopener"><Icon name="ext" />View</a> : null}
        <a class="btn" href={`${HOME}/${t.handle}/edit`}>Settings</a>
        {entries.length < CONTENT_LIMITS.entries ? <a class="btn btn-primary" href={`${HOME}/${t.handle}/new`}><Icon name="plus" />Add entry</a> : null}
      </PageHeader>
      <div class="card card-flush">
        {entries.length ? (
          <table class="tbl"><thead><tr><th></th><th>Title</th><th>Visibility</th><th>Updated</th></tr></thead>
            <tbody>{entries.map((e) => <tr class="click" data-href={`${HOME}/${t.handle}/${e.handle}`}><td style="width:56px">{e.image ? <img class="thumb" src={productImageUrl(e.image)} alt="" /> : <div class="thumb"><Icon name="image" /></div>}</td><td><a class="strong" href={`${HOME}/${t.handle}/${e.handle}`}>{e.title}</a><div class="subtle mono fs-12">{e.handle}</div></td><td><span class={`badge ${e.status === 'published' ? 'b-ok' : ''}`}>{e.status === 'published' ? 'Visible' : 'Hidden'}</span></td><td class="muted">{fmtDate(e.updatedAt)}</td></tr>)}</tbody></table>
        ) : <div class="empty"><b>No entries yet</b><a href={`${HOME}/${t.handle}/new`}>Add the first one →</a></div>}
      </div>
      <div class="card">
        <h2 class="mb-8">Where it shows</h2>
        {linked.length ? <p class="m-0">On {[...new Set(linked.map((d) => (d.resource === 'product' ? 'products' : 'collections')))].join(' and ')}, in the custom field {linked.map((d) => `“${d.label}”`).join(', ')}. Pick the entry there.</p>
          : <p class="m-0">On no product yet. {isOwner(c.var.admin) ? <>Add a <a href={`/admin/settings/custom-fields?content=${t.handle}`}>custom field</a> of the type “{t.name}”, then pick an entry on each product.</> : `The store owner adds a custom field of the type “${t.name}” in Settings → Custom fields. Then you pick an entry on each product.`}</p>}
        <p class="hint">To list the entries on a page of your theme, add the section <b>Content</b> in Online store → Customize.</p>
      </div>
    </div>
  ));
});

type EntryForm = { title: string; handle: string; status: string; position: string; seoDescription: string; image: string | null; values: Record<string, string> };
async function entryForm(c: Context<AppEnv>, t: ContentType, e: Entry | null, f: EntryForm, error?: string) {
  const uploads = mediaConfigured(c.env), used = e ? await usersOf(c.env.DB, t.handle, e.handle) : [], action = `${HOME}/${t.handle}/${e ? e.handle : 'new'}`;
  return render(c, e ? e.title : `Add to ${t.name}`, 'contenttypes', (
    <div class="page">
      <PageHeader title={e ? e.title : `Add to ${t.name}`} back={`${HOME}/${t.handle}`}>
        {e && t.pages && e.status === 'published' ? <a class="btn" href={entryPath(t.handle, e.handle)} target="_blank" rel="noopener"><Icon name="ext" />View</a> : null}
        {e ? <TranslateButton c={c} entity="content" id={`${t.handle}~${e.handle}`} /> : null}
      </PageHeader>
      {error ? <div class="flash flash-err" role="alert">{error}</div> : null}
      <form method="post" action={action} enctype="multipart/form-data">
        <div class="cols">
          <div>
            <div class="card">
              <div class="field"><label for="en-title">Title</label><input id="en-title" type="text" name="title" value={f.title} required maxlength={CONTENT_LIMITS.title} /></div>
              {t.fields.map((x) => {
                const id = `ef-${x.key}`, name = `ef_${x.key}`, v = f.values[x.key] ?? '';
                if (x.type === 'markdown') return <MarkdownField name={name} value={v} label={x.label} rows={10} uploads={uploads} />;
                return (
                  <div class="field"><label for={id}>{x.label}</label>
                    {x.type === 'long_text' ? <textarea id={id} name={name} rows={4} maxlength={5000}>{v}</textarea>
                      : x.type === 'table' ? <><textarea id={id} name={name} rows={8} maxlength={CONTENT_LIMITS.table} class="mono-ish" placeholder={'Size | Chest | Length\nS | 96 cm | 70 cm'}>{v}</textarea><span class="hint">Paste cells from a spreadsheet, or put | between them. The first line has the column names.</span></>
                      : x.type === 'yes_no' ? <select id={id} name={name}>{[['', 'Not set'], ['yes', 'Yes'], ['no', 'No']].map(([k, l]) => <option value={k} selected={(v === '1' ? 'yes' : v === '0' ? 'no' : v) === k}>{l}</option>)}</select>
                      : x.type === 'date' ? <input id={id} type="date" name={name} value={v} />
                      : <input id={id} type="text" name={name} value={v} maxlength={x.type === 'url' ? 500 : x.type === 'text' ? 200 : 24} inputmode={x.type === 'number' ? 'decimal' : x.type === 'url' ? 'url' : undefined} placeholder={x.type === 'url' ? 'https://… or /pages/…' : undefined} />}
                  </div>
                );
              })}
            </div>
            {t.pages ? <div class="card"><h2 class="mb-12">Search engine listing</h2><div class="field"><label for="en-seo">Meta description</label><textarea id="en-seo" name="seo_description" rows={2} maxlength={320} placeholder="Defaults to the start of the text">{f.seoDescription}</textarea></div></div> : null}
          </div>
          <div>
            <div class="card">
              <h2 class="mb-12">Visibility</h2>
              <label class="check"><input type="radio" name="status" value="published" checked={f.status !== 'hidden'} /> Visible</label>
              <label class="check"><input type="radio" name="status" value="hidden" checked={f.status === 'hidden'} /> Hidden</label>
            </div>
            <div class="card">
              <h2 class="mb-12">Picture</h2>
              {f.image ? <img src={productImageUrl(f.image)} alt="" style="max-width:100%;max-height:160px;border-radius:8px;margin-bottom:6px" /> : null}
              {uploads ? <input type="file" name="image_file" aria-label="Picture" accept="image/png,image/jpeg,image/webp,image/gif,image/avif" /> : <span class="hint">Uploads need an R2 bucket bound as MEDIA.</span>}
              {f.image ? <label class="check mt-8"><input type="checkbox" name="remove_image" value="1" /> Remove the picture</label> : null}
            </div>
            <div class="card">
              <div class="field"><label for="en-pos">Position</label><input id="en-pos" type="number" name="position" value={f.position} /><span class="hint">Smaller numbers come first; the same number goes by title.</span></div>
              {e ? <p class="hint m-0">Name in files and the API: <span class="mono">{e.handle}</span></p> : <div class="field"><label for="en-handle">URL name</label><input id="en-handle" type="text" name="handle" value={f.handle} maxlength={CONTENT_LIMITS.handle} placeholder="Filled in from the title" /><span class="hint">It can’t be changed later.</span></div>}
            </div>
            {e ? <div class="card"><h2 class="mb-8">Used on</h2>{used.length ? <ul style="margin:0;padding-left:18px">{used.slice(0, 20).map((u) => <li><a href={`/admin/${u.resource === 'product' ? 'products' : 'collections'}/${u.id}`}>{u.id}</a></li>)}{used.length > 20 ? <li class="muted">and {used.length - 20} more</li> : null}</ul> : <p class="muted m-0">No product or collection yet.</p>}</div> : null}
          </div>
        </div>
        <div class="save-bar"><button class="btn btn-primary" type="submit">Save</button></div>
      </form>
      {e ? <form method="post" action={`${action}/delete`} data-confirm={`Delete “${e.title}”?${used.length ? ` It is taken off ${used.length} ${used.length === 1 ? 'place' : 'places'} that ${used.length === 1 ? 'uses' : 'use'} it.` : ''}`} class="mt-12"><button class="btn btn-critical" type="submit">Delete</button></form> : null}
    </div>
  ));
}

async function submitEntry(c: Context<AppEnv>, t: ContentType, e: Entry | null) {
  const b = await c.req.parseBody(), title = oneLine(b.title, CONTENT_LIMITS.title), db = c.env.DB, position = Number(str(b.position, 10) || 0);
  const typed = Object.fromEntries(t.fields.map((x) => [x.key, typeof b[`ef_${x.key}`] === 'string' ? (b[`ef_${x.key}`] as string) : '']));
  const f: EntryForm = { title, handle: str(b.handle, 100).trim(), status: b.status === 'hidden' ? 'hidden' : 'published', position: str(b.position, 10), seoDescription: str(b.seo_description, 320).replace(/\s+/g, ' ').trim(), image: e?.image ?? null, values: typed };
  const no = (error: string) => entryForm(c, t, e, f, error);
  if (!title || title.length > CONTENT_LIMITS.title) return no(`A title is required (up to ${CONTENT_LIMITS.title} characters).`);
  if (!Number.isInteger(position) || Math.abs(position) > 100_000) return no('Position is a whole number.');
  const values: Record<string, string> = Object.create(null);
  for (const x of t.fields) {
    const p = parseEntryValue(x.type, typed[x.key]);
    if (!p.ok) return no(`“${x.label}” ${p.error}.`);
    if (p.value !== null) values[x.key] = p.value;
  }
  const handle = e?.handle ?? (f.handle || slugify(title).slice(0, CONTENT_LIMITS.handle).replace(/-+$/, ''));
  if (!validHandle(handle, CONTENT_LIMITS.handle)) return no('URL name: lowercase letters, digits and single hyphens, and not a word like “new” or “edit”.');
  let image = b.remove_image ? null : f.image;
  if (b.image_file instanceof File && b.image_file.size) {
    const len = Number(c.req.header('content-length') ?? NaN);
    if (!Number.isFinite(len) || len > MAX_UPLOAD_BYTES) return no('The picture is too large.');
    const up = await storeImage(c.env, 'theme', b.image_file);
    if (!('ref' in up)) return no(up.error);
    image = up.ref;
  }
  const now = Date.now();
  if (e) await db.prepare('UPDATE content_entries SET title = ?3, image = ?4, fields = ?5, status = ?6, position = ?7, seo_description = ?8, updated_at = ?9 WHERE type = ?1 AND handle = ?2').bind(t.handle, handle, title, image, JSON.stringify(values), f.status, position, t.pages ? f.seoDescription : e.seoDescription, now).run();
  else {
    const res = await db.prepare(`INSERT OR IGNORE INTO content_entries (type, handle, title, image, fields, status, position, seo_description, created_at, updated_at) SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9 WHERE (SELECT COUNT(*) FROM content_entries WHERE type = ?1) < ${CONTENT_LIMITS.entries}`)
      .bind(t.handle, handle, title, image, JSON.stringify(values), f.status, position, f.seoDescription, now).run();
    if (!res.meta.changes && image) await deleteMedia(c.env, image);
    if (!res.meta.changes) return no(`There is an entry with the URL name “${handle}” already, or this type has ${CONTENT_LIMITS.entries}.`);
  }
  await logActivity(c, `content ${e ? 'edited' : 'added'}: ${t.handle}/${handle}`);
  flash(c, 'ok', e ? 'Saved.' : 'Entry added.');
  return c.redirect(`${HOME}/${t.handle}/${handle}`, 303);
}

r.get('/:type/new', async (c) => { const t = await typeOf(c); return t ? entryForm(c, t, null, { title: '', handle: '', status: 'published', position: '0', seoDescription: '', image: null, values: Object.create(null) }) : c.notFound(); });
r.post('/:type/new', async (c) => { const t = await typeOf(c); return t ? submitEntry(c, t, null) : c.notFound(); });
const both = async (c: Context<AppEnv>) => { const t = await typeOf(c), e = t && await getEntry(c.env.DB, t.handle, c.req.param('entry')!); return t && e ? { t, e } : null; };
r.get('/:type/:entry', async (c) => { const x = await both(c); return x ? entryForm(c, x.t, x.e, { title: x.e.title, handle: x.e.handle, status: x.e.status, position: String(x.e.position), seoDescription: x.e.seoDescription, image: x.e.image, values: x.e.fields }) : c.notFound(); });
r.post('/:type/:entry', async (c) => { const x = await both(c); return x ? submitEntry(c, x.t, x.e) : c.notFound(); });
r.post('/:type/:entry/delete', async (c) => {
  const x = await both(c);
  if (!x) return c.notFound();
  const { t, e } = x, db = c.env.DB, where = `EXISTS (SELECT 1 FROM custom_field_defs d WHERE d.resource = custom_field_values.resource AND d.key = custom_field_values.key AND d.content_type = ?1) AND instr(',' || value || ',', ',' || ?2 || ',') > 0`;
  // It leaves the fields that point to it in the same step: alone in one, the field is empty.
  await db.batch([
    db.prepare(`DELETE FROM custom_field_values WHERE value = ?2 AND ${where}`).bind(t.handle, e.handle),
    db.prepare(`UPDATE custom_field_values SET value = trim(replace(',' || value || ',', ',' || ?2 || ',', ','), ','), updated_at = ?3 WHERE ${where}`).bind(t.handle, e.handle, Date.now()),
    db.prepare('DELETE FROM content_entries WHERE type = ?1 AND handle = ?2').bind(t.handle, e.handle),
  ]);
  await logActivity(c, `content deleted: ${t.handle}/${e.handle}`);
  flash(c, 'ok', 'Entry deleted.');
  return c.redirect(`${HOME}/${t.handle}`, 303);
});

export default r;
