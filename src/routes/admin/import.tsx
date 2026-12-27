// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { AppEnv } from '../../types';
import { flash } from '../../lib/auth';
import { str } from '../../lib/util';
import { CURRENCY } from '../../core/catalog';
import {
  autoMapping, detectKind, FIELDS, KINDS, MAX_IMPORT_BYTES, MAX_IMPORT_CUSTOMERS, MAX_IMPORT_PRODUCTS, MAX_IMPORT_REDIRECTS, MAX_IMPORT_ROWS,
  readCustomers, readProducts, readRedirects, readTable, REQUIRED, unusedColumns, type Kind, type Mapping, type ProductItem, type RedirectItem, type Table,
} from '../../core/shopImport';
import { applyCustomers, applyProducts, applyRedirects, planCustomers, previewProducts, previewRedirects, STEP, type CustomerItem } from '../../lib/shopImport';
import { dropFailed, failedImages, imageCounts, imageStep, retryFailed } from '../../lib/importImages';
import { PageHeader } from '../../views/ui';
import { logAccess, logActivity, render, who } from './common';

/**
 * Admin → Import: a CSV exported from another shop (docs/importing.md). Owner only (lib/permissions.ts): it brings
 * in customer data. The file is never stored: it travels back to the server with each step, in the page.
 */
const r = new Hono<AppEnv>();
const BASE = '/admin/import';
const LABEL: Record<Kind, string> = { products: 'Products', customers: 'Customers', redirects: 'URL redirects' };
const SHOWN = 300;

type Choices = { update: boolean; publish: boolean; setStock: boolean; redirects: boolean; subscribe: boolean; currency: boolean };
type Job = { kind: Kind; map: Mapping; table: Table; csv: string; choices: Choices; error?: string };

const UploadForm = ({ error }: { error?: string }) => (
  <form class="page-narrow" method="post" action={BASE} enctype="multipart/form-data" data-nosavebar>
    <PageHeader title="Import from another shop" sub="Bring products, customers or URL redirects from a CSV exported from another shop. You see a preview before anything is saved." />
    {error ? <div class="flash flash-err" role="alert">{error}</div> : null}
    <div class="card">
      <div class="field"><label for="csv-file">CSV file</label><input id="csv-file" type="file" name="file" accept=".csv,text/csv" required />
        <span class="hint">UTF-8, comma, semicolon or tab separated. Up to {MAX_IMPORT_BYTES / 1_000_000} MB and {MAX_IMPORT_ROWS} rows: {MAX_IMPORT_PRODUCTS} products, {MAX_IMPORT_CUSTOMERS} customers or {MAX_IMPORT_REDIRECTS} redirects per file. Split larger files.</span></div>
      <ul class="hint">
        <li>The kind of file is recognised from its column names. If it isn’t, you choose which column is which.</li>
        <li>Passwords can’t be moved between shops. Imported customers set one with “Forgot password” on the sign-in page. The import sends no email.</li>
        <li>The file is not kept after the import.</li>
      </ul>
    </div>
    <p class="hint">Files made by this shop’s own export go to <a href="/admin/products/import">Products → Import</a> or <a href="/admin/customers/import">Customers → Import</a>. <a href={`${BASE}/images`}>Images waiting to be copied</a></p>
    <div class="save-bar"><button class="btn btn-primary" type="submit">Preview</button></div>
  </form>
);

const Hidden = ({ job, choices = true }: { job: Pick<Job, 'kind' | 'map' | 'csv' | 'choices'>; choices?: boolean }) => (
  <>
    <textarea name="csv" hidden aria-hidden="true" tabindex={-1}>{job.csv}</textarea>
    <input type="hidden" name="kind" value={job.kind} />
    <input type="hidden" name="map" value={JSON.stringify(job.map)} />
    {choices ? Object.entries(job.choices).map(([k, v]) => (v ? <input type="hidden" name={k} value="1" /> : null)) : null}
  </>
);

const Check = ({ name, on, required, children }: { name: string; on: boolean; required?: boolean; children: any }) => (
  <label class="check mb-8"><input type="checkbox" name={name} value="1" checked={on} required={required} /> <span>{children}</span></label>
);

const MapPage = ({ table, csv, kind, error }: { table: Table; csv: string; kind: Kind; error?: string }) => {
  const auto = autoMapping(kind, table.header);
  return (
    <form class="page-narrow" method="post" action={`${BASE}/preview`} enctype="multipart/form-data" data-nosavebar>
      <PageHeader title="Match the columns" back={BASE} sub="The column names of this file aren’t recognised. Say what the file holds and which column is which." />
      {error ? <div class="flash flash-err" role="alert">{error}</div> : null}
      <div class="card">
        <p class="mt-0">The file holds: <b>{LABEL[kind]}</b></p>
        <p class="hint">Something else? {KINDS.filter((k) => k !== kind).map((k) => <button class="btn btn-plain" type="submit" name="switch" value={k}>{LABEL[k]}</button>)}</p>
        {Object.entries(FIELDS[kind]).map(([field, [label]]) => (
          <div class="field"><label for={`m-${field}`}>{label}{REQUIRED[kind].includes(field) ? ' (required)' : ''}</label>
            <select id={`m-${field}`} name={`col_${field}`}>
              <option value="">Not in the file</option>
              {table.header.map((h, i) => <option value={String(i)} selected={auto[field] === i}>{h || `Column ${i + 1}`}{table.rows[0]?.cells[i] ? ` (e.g. ${table.rows[0].cells[i].slice(0, 30)})` : ''}</option>)}
            </select>
          </div>
        ))}
      </div>
      <textarea name="csv" hidden aria-hidden="true" tabindex={-1}>{csv}</textarea>
      <input type="hidden" name="kind" value={kind} />
      <div class="save-bar"><button class="btn btn-primary" type="submit">Preview</button></div>
    </form>
  );
};

const Badge = ({ action }: { action: 'create' | 'update' | 'skip' }) => <span class={`badge ${action === 'create' ? 'b-ok' : action === 'update' ? 'b-info' : ''}`}>{action === 'create' ? 'New' : action === 'update' ? 'Update' : 'Skipped'}</span>;

const counts = (items: readonly { action: string }[]) => ({
  create: items.filter((i) => i.action === 'create').length, update: items.filter((i) => i.action === 'update').length, skip: items.filter((i) => i.action === 'skip').length,
});

const Summary = ({ job, items, noun }: { job: Job; items: readonly { action: string }[]; noun: string }) => {
  const n = counts(items);
  const unused = unusedColumns(job.table.header, job.map);
  return (
    <>
      <p class="mt-0"><b>{n.create}</b> {noun} to add · <b>{n.update}</b> to change · <b>{n.skip}</b> skipped</p>
      {unused.length ? <p class="hint">Columns that are not carried over: {unused.join(', ')}.</p> : null}
    </>
  );
};

const Preview = ({ job, children, options, total, button }: { job: Job; children: any; options: any; total: number; button: string }) => (
  <form class="page" method="post" action={`${BASE}/apply`} enctype="multipart/form-data" data-nosavebar>
    <PageHeader title={`Review the ${LABEL[job.kind].toLowerCase()} import`} back={BASE} sub="Nothing has been saved yet." />
    {job.error ? <div class="flash flash-err" role="alert">{job.error}</div> : null}
    <div class="card">
      {options}
      <button class="btn" type="submit" formaction={`${BASE}/preview`} formnovalidate>Update the preview</button>
    </div>
    {children}
    <Hidden job={job} choices={false} />
    <div class="save-bar"><a class="btn" href={BASE}>Cancel</a>{total ? <button class="btn btn-primary" type="submit">{button}</button> : null}</div>
  </form>
);

const More = ({ n }: { n: number }) => (n > SHOWN ? <p class="hint">…and {n - SHOWN} more rows. The counts above cover all of them.</p> : null);
/** Rows that change something or have something to say come first. */
const shown = <T extends { action: string }>(items: readonly T[]) => [...items].sort((a, b) => Number(a.action !== 'skip') - Number(b.action !== 'skip')).slice(0, SHOWN);

const productsPreview = (job: Job, items: ProductItem[]) => {
  const todo = items.filter((i) => i.plan).length;
  const images = items.reduce((n, i) => n + i.images.length, 0);
  return (
    <Preview job={job} total={todo || (job.choices.redirects ? items.length : 0)} button={todo ? `Import ${todo} product${todo === 1 ? '' : 's'}` : 'Add missing redirects'} options={
      <>
        <Check name="currency" on={job.choices.currency} required><b>The prices in this file are in {CURRENCY}</b>, the shop currency. The file does not say which currency it uses, and nothing is converted. (required)</Check>
        <Check name="publish" on={job.choices.publish}>Publish new products that are active in the file. Without this, everything new is a draft.</Check>
        <Check name="update" on={job.choices.update}>Change products that are already in the shop. Without this they are skipped.</Check>
        <Check name="setStock" on={job.choices.setStock}>When changing a product, also set its stock to the file’s quantity.</Check>
        <Check name="redirects" on={job.choices.redirects}>Redirect the old product addresses (/products/name) to the new ones.</Check>
      </>
    }>
      <div class="card">
        <Summary job={job} items={items} noun="products" />
        {images ? <p class="hint m-0">{images} image{images === 1 ? '' : 's'} will be copied afterwards, a few at a time, from https:// addresses only.</p> : null}
      </div>
      <div class="card flush">
        <table class="tbl">
          <thead><tr><th>Line</th><th></th><th>Product</th><th class="num">Variants</th><th class="num">Images</th><th>Notes</th></tr></thead>
          <tbody>{shown(items).map((i) => (
            <tr><td class="num">{i.line}</td><td><Badge action={i.action} /></td>
              <td><span class="strong">{i.name}</span><div class="subtle mono fs-12">{i.slug}</div></td>
              <td class="num">{i.variants || ''}</td><td class="num">{i.images.length || ''}</td>
              <td class="fs-12">{[i.reason, ...i.notes].filter(Boolean).map((x) => <div>{x}</div>)}</td></tr>
          ))}</tbody>
        </table>
        <More n={items.length} />
      </div>
    </Preview>
  );
};

const customersPreview = (job: Job, items: CustomerItem[]) => {
  const todo = items.filter((i) => i.action !== 'skip').length;
  const subs = items.filter((i) => i.subscribe).length;
  return (
    <Preview job={job} total={todo} button={`Import ${todo} customer${todo === 1 ? '' : 's'}`} options={
      <>
        <Check name="subscribe" on={job.choices.subscribe}>Add to the newsletter the people the file marks as having agreed to marketing email. Nobody else is added.</Check>
        <Check name="update" on={job.choices.update}>Change customers who already have an account (name, phone, tags; a note or address is added). Without this they are skipped. Their email and password never change.</Check>
      </>
    }>
      <div class="card">
        <Summary job={job} items={items} noun="accounts" />
        <p class="hint">{subs} will be subscribed to the newsletter. Someone who unsubscribed stays unsubscribed.</p>
        <p class="hint m-0">Passwords can’t be moved. Each person chooses one with “Forgot password” on the sign-in page, which also confirms their email. The import sends no email, so tell your customers yourself. Only import people whose data you may hold.</p>
      </div>
      <div class="card flush">
        <table class="tbl">
          <thead><tr><th>Line</th><th></th><th>Email</th><th>Address</th><th>Newsletter</th><th>Notes</th></tr></thead>
          <tbody>{shown(items).map((i) => (
            <tr><td class="num">{i.src.line}</td><td><Badge action={i.action} /></td><td>{i.src.email.slice(0, 80)}</td>
              <td>{i.address ? 'Added' : ''}</td><td>{i.subscribe ? 'Subscribed' : ''}</td><td class="fs-12">{i.reason}</td></tr>
          ))}</tbody>
        </table>
        <More n={items.length} />
      </div>
    </Preview>
  );
};

const redirectsPreview = (job: Job, items: RedirectItem[]) => {
  const todo = items.filter((i) => i.action === 'create').length;
  return (
    <Preview job={job} total={todo} button={`Add ${todo} redirect${todo === 1 ? '' : 's'}`} options={<p class="hint">Redirects that exist are not changed. Old <code>/products/name</code> addresses are pointed at <code>/shop/name</code>.</p>}>
      <div class="card"><Summary job={job} items={items} noun="redirects" /></div>
      <div class="card flush">
        <table class="tbl">
          <thead><tr><th>Line</th><th></th><th>Old address</th><th>New address</th><th>Notes</th></tr></thead>
          <tbody>{shown(items).map((i) => (
            <tr><td class="num">{i.line}</td><td><Badge action={i.action} /></td><td class="mono">{i.from.slice(0, 200)}</td><td class="mono">{i.to.slice(0, 200)}</td><td class="fs-12">{i.reason}</td></tr>
          ))}</tbody>
        </table>
        <More n={items.length} />
      </div>
    </Preview>
  );
};

const shopHost = (c: Context<AppEnv>) => new URL(c.req.url).hostname;

/** The records of a job, or why there are too many. */
function records(c: Context<AppEnv>, job: Job) {
  const tooMany = (n: number, max: number, what: string) => (n > max ? `At most ${max} ${what} per file (this has ${n}). Split it.` : '');
  if (job.kind === 'products') { const list = readProducts(job.table, job.map); return { kind: 'products' as const, list, error: tooMany(list.length, MAX_IMPORT_PRODUCTS, 'products') }; }
  if (job.kind === 'customers') { const list = readCustomers(job.table, job.map); return { kind: 'customers' as const, list, error: tooMany(list.length, MAX_IMPORT_CUSTOMERS, 'customers') }; }
  const list = readRedirects(job.table, job.map, shopHost(c));
  return { kind: 'redirects' as const, list, error: tooMany(list.length, MAX_IMPORT_REDIRECTS, 'redirects') };
}

const upload = (c: Context<AppEnv>, error: string) => render(c, 'Import', 'products', <UploadForm error={error} />);

async function preview(c: Context<AppEnv>, job: Job) {
  const rec = records(c, job);
  if (rec.error) return upload(c, rec.error);
  const body = rec.kind === 'products' ? productsPreview(job, await previewProducts(c.env.DB, rec.list, job.map, job.choices))
    : rec.kind === 'customers' ? customersPreview(job, (await planCustomers(c.env.DB, rec.list, job.choices)).map((x) => x.item))
      : redirectsPreview(job, await previewRedirects(c.env.DB, rec.list));
  if (rec.kind === 'customers') await logAccess(c, 'Previewed customer import', `${rec.list.length} rows`);
  return render(c, 'Review the import', rec.kind, body);
}

/** The job a form carries, or the page to show instead. */
async function jobFrom(c: Context<AppEnv>, f: Record<string, unknown>): Promise<Job | Response | Promise<Response>> {
  // A form sends a text area with CRLF line ends; undo it, so the file doesn't grow past the size limit on the way.
  const csv = String(f.csv ?? '').replace(/\r\n/g, '\n');
  const table = readTable(csv);
  if ('error' in table) return upload(c, table.error);
  const kind = KINDS.find((k) => k === f.kind);
  if (!kind) return upload(c, 'Choose a CSV file.');
  const switched = KINDS.find((k) => k === f.switch);
  if (switched) return render(c, 'Match the columns', switched, <MapPage table={table} csv={csv} kind={switched} />);
  let map: Mapping = {};
  const chosen = (field: string, i: number) => { if (Number.isInteger(i) && i >= 0 && i < table.header.length && field in FIELDS[kind]) map[field] = i; };
  if (typeof f.map === 'string') {
    try { for (const [k, v] of Object.entries(JSON.parse(f.map) as Record<string, unknown>)) chosen(k, Number(v)); } catch { map = {}; }
  } else {
    for (const field of Object.keys(FIELDS[kind])) { const v = str(f[`col_${field}`], 8); if (v !== '') chosen(field, Number(v)); }
  }
  const missing = REQUIRED[kind].filter((x) => map[x] === undefined);
  if (missing.length) return render(c, 'Match the columns', kind, <MapPage table={table} csv={csv} kind={kind} error={`Choose a column for: ${missing.map((m) => FIELDS[kind][m][0]).join(', ')}.`} />);
  // The first preview comes without choices: redirects and the newsletter are on, the rest off.
  const fresh = f.map === undefined;
  const on = (k: keyof Choices, byDefault = false) => (fresh ? byDefault : f[k] === '1');
  return { kind, map, table, csv, choices: { update: on('update'), publish: on('publish'), setStock: on('setStock'), redirects: on('redirects', true), subscribe: on('subscribe', true), currency: on('currency') } };
}

r.get('/', (c) => render(c, 'Import', 'products', <UploadForm />));

r.post('/', async (c) => {
  if (Number(c.req.header('content-length') ?? 0) > MAX_IMPORT_BYTES + 100_000) return upload(c, `That file is larger than ${MAX_IMPORT_BYTES / 1_000_000} MB. Split it.`);
  const file = (await c.req.parseBody()).file;
  if (!(file instanceof File) || !file.size) return upload(c, 'Choose a CSV file.');
  if (file.size > MAX_IMPORT_BYTES) return upload(c, `That file is larger than ${MAX_IMPORT_BYTES / 1_000_000} MB. Split it.`);
  let csv: string;
  try { csv = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()); }
  catch { return upload(c, 'The file is not UTF-8 text. In your spreadsheet, save as “CSV UTF-8”.'); }
  const table = readTable(csv);
  if ('error' in table) return upload(c, table.error);
  const kind = detectKind(table.header);
  if (kind === 'own-products' || kind === 'own-customers') return upload(c, `That is this shop’s own ${kind === 'own-products' ? 'product' : 'customer'} file. Import it under ${kind === 'own-products' ? 'Products' : 'Customers'} → Import.`);
  if (!kind) return render(c, 'Match the columns', 'products', <MapPage table={table} csv={csv} kind="products" />);
  const job = await jobFrom(c, { csv, kind, map: JSON.stringify(autoMapping(kind, table.header)), redirects: '1', subscribe: '1' });
  return 'kind' in job ? preview(c, job) : job;
});

r.post('/preview', async (c) => {
  const job = await jobFrom(c, await c.req.parseBody());
  return 'kind' in job ? preview(c, job) : job;
});

const TALLY = ['created', 'updated', 'skipped', 'subscribed', 'redirects'] as const;
type Tally = Record<(typeof TALLY)[number], number> & { failed: string[] };

const doneText = (kind: Kind, t: Tally) => [
  `${t.created} added`, t.updated ? `${t.updated} changed` : '', `${t.skipped} skipped`,
  t.subscribed ? `${t.subscribed} subscribed` : '', kind === 'products' && t.redirects ? `${t.redirects} redirects added` : '',
].filter(Boolean).join(', ');

r.post('/apply', async (c) => {
  const f = await c.req.parseBody();
  const job = await jobFrom(c, f);
  if (!('kind' in job)) return job;
  if (job.kind === 'products' && !job.choices.currency) return preview(c, { ...job, error: `Confirm that the prices are in ${CURRENCY}.` });
  const rec = records(c, job);
  if (rec.error) return upload(c, rec.error);
  const offset = Math.max(0, Math.min(rec.list.length, Math.floor(Number(f.offset)) || 0));
  const tally: Tally = { created: 0, updated: 0, skipped: 0, subscribed: 0, redirects: 0, failed: str(f.failed, 2000).split('\n').filter(Boolean) };
  for (const k of TALLY) tally[k] = Math.max(0, Math.floor(Number(f[`n_${k}`])) || 0);
  let next = rec.list.length;
  if (rec.kind === 'products') {
    const s = await applyProducts(c.env.DB, rec.list, job.map, job.choices, offset, who(c));
    tally.created += s.created; tally.updated += s.updated; tally.skipped += s.skipped; tally.redirects += s.redirects;
    tally.failed.push(...s.failed);
    next = offset + STEP.products;
  } else if (rec.kind === 'customers') {
    const s = await applyCustomers(c.env.DB, rec.list, job.choices, offset);
    tally.created += s.created; tally.updated += s.updated; tally.skipped += s.skipped; tally.subscribed += s.subscribed;
    await logAccess(c, 'Imported customers', `${s.created} accounts created, ${s.updated} changed, ${s.subscribed} subscribed`);
    next = offset + STEP.customers;
  } else {
    const items = await previewRedirects(c.env.DB, rec.list);
    tally.created = await applyRedirects(c.env.DB, items, who(c));
    tally.skipped = items.length - tally.created;
  }

  if (next < rec.list.length) {
    return render(c, 'Importing', job.kind, (
      <form class="page-narrow" method="post" action={`${BASE}/apply`} enctype="multipart/form-data" data-nosavebar data-autosubmit>
        <PageHeader title="Importing…" sub={`${next} of ${rec.list.length} done. Keep this page open.`} />
        <div class="card">
          <p class="mt-0">{doneText(job.kind, tally)}</p>
          <p class="hint">If it stops, press Continue. If you close the page, upload the same file again: what is already imported is skipped.</p>
          <button class="btn btn-primary" type="submit">Continue</button>
        </div>
        <Hidden job={job} />
        <input type="hidden" name="offset" value={String(next)} />
        {TALLY.map((k) => <input type="hidden" name={`n_${k}`} value={String(tally[k])} />)}
        <input type="hidden" name="failed" value={tally.failed.slice(0, 10).join('\n')} />
      </form>
    ));
  }

  await logActivity(c, `${job.kind} imported from a file: ${doneText(job.kind, tally)}`);
  const problem = tally.failed.length ? ` Problems: ${tally.failed.slice(0, 5).join('; ')}.` : '';
  flash(c, problem ? 'err' : 'ok', `Import done: ${doneText(job.kind, tally)}.${problem}`);
  if (job.kind === 'products' && (await imageCounts(c.env.DB)).pending) return c.redirect(`${BASE}/images`, 303);
  return c.redirect(job.kind === 'products' ? '/admin/products' : job.kind === 'customers' ? '/admin/customers' : '/admin/redirects', 303);
});

// ── Images ───────────────────────────────────────────────────────────────
async function imagesPage(c: Context<AppEnv>, running: boolean) {
  const [n, failed] = await Promise.all([imageCounts(c.env.DB), failedImages(c.env.DB)]);
  return render(c, 'Images to copy', 'products', (
    <div class="page">
      <PageHeader title="Images to copy" back="/admin/products" sub="Product images named in an imported file, copied into this shop a few at a time." />
      <div class="card">
        <p class="mt-0"><b>{n.pending}</b> waiting · <b>{n.done}</b> copied · <b>{n.failed}</b> failed</p>
        {!c.env.MEDIA ? <p class="hint">Photo uploads need an R2 bucket bound as MEDIA (see wrangler.example.toml).</p> : null}
        {n.pending ? (
          <form method="post" action={`${BASE}/images/step`} data-nosavebar data-autosubmit={running ? true : undefined}>
            <button class="btn btn-primary" type="submit">{running ? 'Continue' : 'Copy images'}</button>
            <span class="hint">Keep this page open while it works. You can stop and come back.</span>
          </form>
        ) : <p class="hint m-0">Nothing is waiting.</p>}
      </div>
      {failed.length ? (
        <div class="card flush">
          <table class="tbl">
            <thead><tr><th>Product</th><th>Image address</th><th>Why</th></tr></thead>
            <tbody>{failed.map((x) => <tr><td class="mono">{x.product_slug}</td><td class="mono fs-12">{x.url.slice(0, 120)}</td><td>{x.error}</td></tr>)}</tbody>
          </table>
          <form method="post" action={`${BASE}/images/retry`}><button class="btn" type="submit">Try the failed ones again</button></form>
          <form method="post" action={`${BASE}/images/drop`} data-confirm="Forget the failed images? They are removed from this list; upload the file again to queue them."><button class="btn btn-plain" type="submit">Forget failed images</button></form>
        </div>
      ) : null}
    </div>
  ));
}

r.get('/images', (c) => imagesPage(c, false));
r.post('/images/step', async (c) => {
  await imageStep(c.env, (input, init) => fetch(input, init));
  // Every step settles its rows, so the page stops by itself.
  return imagesPage(c, (await imageCounts(c.env.DB)).pending > 0);
});
r.post('/images/retry', async (c) => { flash(c, 'ok', `${await retryFailed(c.env.DB)} image(s) queued again.`); return c.redirect(`${BASE}/images`, 303); });
r.post('/images/drop', async (c) => { await dropFailed(c.env.DB); flash(c, 'ok', 'Failed images forgotten.'); return c.redirect(`${BASE}/images`, 303); });

export default r;
