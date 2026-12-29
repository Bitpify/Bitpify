// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import type { AppEnv } from '../../types';
import { flash } from '../../lib/auth';
import { str } from '../../lib/util';
import { PageHeader } from '../../views/ui';
import {
  FIELD_KEY_RE, FIELD_MAX, FIELD_TYPES, fieldInputValue, fieldTypeLabel, isFieldResource, isFieldType, keyFromLabel, loadFieldDefs,
  MAX_FIELDS_PER_RESOURCE, type FieldDef, type FieldResource,
} from '../../core/customFields';
import { getType, loadTypes } from '../../core/contentTypes';
import { logActivity, render } from './common';

/**
 * Settings → Custom fields (owner only: lib/permissions.ts treats this path as owner-only). The values are edited on
 * the product and collection pages by whoever may edit those.
 */
const r = new Hono<AppEnv>();

// lib/permissions.ts keeps this path for the owner; checked here again because deleting a field deletes its values.
r.use('*', async (c, next) => {
  if (c.var.admin?.role !== 'owner') return c.text('Forbidden', 403);
  await next();
});
const BACK = '/admin/settings/custom-fields';
const PLURAL: Record<FieldResource, string> = { product: 'products', collection: 'collections' };

/** Content entries to pick from (core/contentTypes.ts). The empty input makes an empty choice count as one. */
const EntryPicker = ({ d, id, name, formId, chosen }: { d: FieldDef; id: string; name: string; formId?: string; chosen: string }) => {
  const on = chosen.split(',').map((x) => x.trim()).filter(Boolean), all = d.content?.choices ?? [];
  // The ones chosen first, in their order: it is the order the page shows them in.
  const list = [...on.flatMap((h) => all.find((x) => x.handle === h) ?? []), ...all.filter((x) => !on.includes(x.handle))];
  return (
    <>
      <input type="hidden" form={formId} name={name} value="" />
      {list.length ? <select id={id} form={formId} name={name} multiple size={Math.min(6, Math.max(3, list.length))} data-picker="entries" data-picker-order>{list.map((x) => <option value={x.handle} selected={on.includes(x.handle)}>{x.title}{x.hidden ? ' (hidden)' : ''}</option>)}</select>
        : <span class="hint">Nothing to pick yet. <a href={`/admin/content/types/${d.content?.type}/new`}>Add the first entry →</a></span>}
    </>
  );
};

/** The inputs of one entity's custom fields, on the product and collection forms (inputs named cf_<key>). */
export const CustomFieldsCard = ({ defs, stored = {}, values, formId }: { defs: FieldDef[]; stored?: Record<string, string>; values?: Record<string, unknown>; formId?: string }) => {
  if (!defs.length) return null;
  return (
    <div class="card">
      <div class="card-h"><h2>Custom fields</h2><a class="muted" href={BACK}>Manage →</a></div>
      {defs.map((d) => {
        const id = `cf-${d.key}`, name = `cf_${d.key}`;
        const typed = values?.[name];
        const v = typeof typed === 'string' ? typed : fieldInputValue(d.type, stored[d.key]);
        return (
          <div class="field">
            <label for={id}>{d.label}</label>
            {d.type === 'entries' ? <EntryPicker d={d} id={id} name={name} formId={formId} chosen={typeof typed === 'string' ? typed : stored[d.key] ?? ''} />
              : d.type === 'long_text' ? <textarea id={id} form={formId} name={name} rows={4} maxlength={FIELD_MAX.long_text}>{v}</textarea>
              : d.type === 'yes_no' ? (
                <select id={id} form={formId} name={name}>
                  <option value="" selected={v === ''}>Not set</option>
                  <option value="yes" selected={v === 'yes'}>Yes</option>
                  <option value="no" selected={v === 'no'}>No</option>
                </select>
              )
              : d.type === 'date' ? <input id={id} form={formId} type="date" name={name} value={v} />
              : <input id={id} form={formId} type="text" name={name} value={v} inputmode={d.type === 'number' ? 'decimal' : d.type === 'url' ? 'url' : undefined}
                maxlength={d.type === 'url' ? FIELD_MAX.url : d.type === 'text' ? FIELD_MAX.text : 24} placeholder={d.type === 'url' ? 'https://… or /pages/…' : undefined} />}
            {d.show ? null : <span class="hint">Not listed on the page; a theme section can still show it.</span>}
          </div>
        );
      })}
    </div>
  );
};

const FieldRows = ({ defs, resource, names }: { defs: FieldDef[]; resource: FieldResource; names: Map<string, string> }) => {
  const list = defs.filter((d) => d.resource === resource);
  return (
    <div class="card">
      <div class="card-h"><h2>Fields for {PLURAL[resource]}</h2><span class="muted">{list.length} of {MAX_FIELDS_PER_RESOURCE}</span></div>
      {list.length ? list.map((d) => (
        <div class="cf-row" style="padding:12px 0;border-bottom:1px solid var(--border)">
          <div class="subtle fs-12" style="margin-bottom:6px">{d.content ? <>Entries of <a href={`/admin/content/types/${d.content.type}`}>{names.get(d.content.type) ?? d.content.type}</a></> : fieldTypeLabel(d.type)} · <span class="mono">{d.key}</span></div>
          <form method="post" action={`${BACK}/${resource}/${d.key}`} data-nosavebar class="row" style="grid-template-columns:2fr 90px auto auto;align-items:end">
            <div class="field m-0"><label for={`l-${resource}-${d.key}`}>Name</label><input id={`l-${resource}-${d.key}`} type="text" name="label" value={d.label} required maxlength={FIELD_MAX.label} /></div>
            <div class="field m-0"><label for={`p-${resource}-${d.key}`}>Position</label><input id={`p-${resource}-${d.key}`} type="number" name="position" value={String(d.position)} /></div>
            <label class="check"><input type="checkbox" name="show" value="1" checked={d.show} /> Show on the page</label>
            <button class="btn" type="submit">Save</button>
          </form>
          <form method="post" action={`${BACK}/${resource}/${d.key}/delete`} data-confirm={`Delete “${d.label}”? Its value on every one of your ${PLURAL[resource]} is deleted too.`} style="margin-top:6px">
            <button class="btn btn-plain" type="submit" aria-label={`Delete ${d.label}`}>Delete</button>
          </form>
        </div>
      )) : <p class="muted m-0">None yet.</p>}
    </div>
  );
};

r.get('/', async (c) => {
  const [defs, types] = await Promise.all([loadFieldDefs(c.env.DB), loadTypes(c.env.DB)]), names = new Map(types.map((t) => [t.handle, t.name])), wanted = types.find((t) => t.handle === c.req.query('content'));
  return render(c, 'Custom fields', 'settings', (
    <div class="page-narrow">
      <PageHeader title="Custom fields" back="/admin/settings" sub="Extra fields of your own, filled in on each product or collection and shown on its page." />
      <FieldRows defs={defs} resource="product" names={names} />
      <FieldRows defs={defs} resource="collection" names={names} />
      <form class="card" method="post" action={BACK} data-nosavebar>
        <div class="card-h"><h2>Add a field</h2></div>
        <div class="row">
          <div class="field"><label for="n-resource">For</label><select id="n-resource" name="resource"><option value="product">Products</option><option value="collection">Collections</option></select></div>
          <div class="field"><label for="n-type">Type</label><select id="n-type" name="type">{FIELD_TYPES.filter(([v]) => v !== 'entries').map(([v, label]) => <option value={v}>{label}</option>)}
            {types.length ? <optgroup label="Entries of a content type">{types.map((t) => <option value={`entries:${t.handle}`} selected={t === wanted}>{t.name}</option>)}</optgroup> : null}</select>
            {types.length ? null : <span class="hint">Something many products share, like a size guide? Make a <a href="/admin/content/types">content type</a> first.</span>}</div>
        </div>
        <div class="row">
          <div class="field"><label for="n-label">Name</label><input id="n-label" type="text" name="label" value={wanted?.name.replace(/s$/, '')} required maxlength={FIELD_MAX.label} placeholder="Care instructions" /><span class="hint">Shoppers see it next to the value.</span></div>
          <div class="field"><label for="n-key">Key</label><input id="n-key" type="text" name="key" maxlength={40} pattern={FIELD_KEY_RE.source.slice(1, -1)} placeholder="Filled in from the name" /><span class="hint">Lowercase letters, digits and _. Used in the CSV column <span class="mono">field:key</span>. The key and the type can’t change later.</span></div>
        </div>
        <label class="check"><input type="checkbox" name="show" value="1" checked /> Show on the page</label>
        <p class="hint">Fields are public once shown: don’t put anything private in them.</p>
        <button class="btn btn-primary" type="submit">Add field</button>
      </form>
    </div>
  ));
});

const position = (v: unknown) => {
  const n = Number(str(v, 10) || 0);
  return Number.isInteger(n) && Math.abs(n) <= 100_000 ? n : 0;
};
const cleanLabel = (v: unknown) => str(v, 200).replace(/\s+/g, ' ').trim();

r.post('/', async (c) => {
  const f = await c.req.parseBody();
  const resource = str(f.resource, 20), [type, content] = str(f.type, 60).split(':') as [string, string | undefined], label = cleanLabel(f.label);
  const key = str(f.key, 100).trim() || keyFromLabel(label);
  const fail = (text: string) => { flash(c, 'err', text); return c.redirect(BACK, 303); };
  if (!isFieldResource(resource) || !isFieldType(type) || (type === 'entries') !== !!content || (content && !(await getType(c.env.DB, content)))) return fail('Pick what the field is for and its type.');
  if (!label || label.length > FIELD_MAX.label) return fail(`A name is required (up to ${FIELD_MAX.label} characters).`);
  if (!FIELD_KEY_RE.test(key)) return fail('Key: lowercase letters, digits and _, starting with a letter, up to 40 characters.');
  // The limit and the unique key are settled in one statement.
  const res = await c.env.DB.prepare(
    `INSERT OR IGNORE INTO custom_field_defs (resource, key, label, type, show_on_page, position, created_at, content_type)
     SELECT ?1, ?2, ?3, ?4, ?5, (SELECT COALESCE(MAX(position), -1) + 1 FROM custom_field_defs WHERE resource = ?1), ?6, ?8
      WHERE (SELECT COUNT(*) FROM custom_field_defs WHERE resource = ?1) < ?7`,
  ).bind(resource, key, label, content ? 'text' : type, f.show ? 1 : 0, Date.now(), MAX_FIELDS_PER_RESOURCE, content ?? null).run();
  if (!res.meta.changes) return fail(`A field with the key “${key}” already exists, or you have ${MAX_FIELDS_PER_RESOURCE} fields already.`);
  await logActivity(c, `custom field added: ${resource} ${key} (${content ? `entries of ${content}` : type})`);
  flash(c, 'ok', `Field added. Fill it in on your ${PLURAL[resource]}.`);
  return c.redirect(BACK, 303);
});

r.post('/:resource/:key', async (c) => {
  const { resource, key } = c.req.param();
  const f = await c.req.parseBody();
  const label = cleanLabel(f.label);
  if (!label || label.length > FIELD_MAX.label) { flash(c, 'err', `A name is required (up to ${FIELD_MAX.label} characters).`); return c.redirect(BACK, 303); }
  const res = await c.env.DB.prepare('UPDATE custom_field_defs SET label = ?3, show_on_page = ?4, position = ?5 WHERE resource = ?1 AND key = ?2')
    .bind(resource, key, label, f.show ? 1 : 0, position(f.position)).run();
  if (!res.meta.changes) return c.notFound();
  await logActivity(c, `custom field edited: ${resource} ${key}`);
  flash(c, 'ok', 'Saved.');
  return c.redirect(BACK, 303);
});

r.post('/:resource/:key/delete', async (c) => {
  const { resource, key } = c.req.param();
  // Its values go with it (ON DELETE CASCADE).
  const res = await c.env.DB.prepare('DELETE FROM custom_field_defs WHERE resource = ?1 AND key = ?2').bind(resource, key).run();
  if (!res.meta.changes) return c.notFound();
  await logActivity(c, `custom field deleted: ${resource} ${key}`);
  flash(c, 'ok', 'Field deleted.');
  return c.redirect(BACK, 303);
});

export default r;
