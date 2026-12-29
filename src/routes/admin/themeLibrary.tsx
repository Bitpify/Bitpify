// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import type { Context } from 'hono';
import { raw } from 'hono/html';
import { getPage, loadPages } from '../../core/content';
import { flash } from '../../lib/auth';
import { contentDisposition } from '../../core/digital.ts';
import { formatMb } from '../../lib/limits';
import { mediaConfigured } from '../../lib/media';
import { can, isOwner } from '../../lib/permissions';
import { addFromFile, addPages, deleteKept, exportKept, getKept, keepTheme, renameKept, type KeptRow } from '../../lib/themeLibrary';
import { fmtDate } from '../../lib/util';
import { assetsOf, FILE_LIMITS, fileName, forSharing, hasCode, line, linksOut, mentions, pagesLinked, withoutCode } from '../../theme/files';
import { keepOwnerOnly } from '../../theme/guard';
import type { PresetPage } from '../../theme/presets';
import type { Theme } from '../../theme/schema';
import { loadDraft, saveDraft } from '../../theme/store';
import type { AppEnv } from '../../types';
import { Banner, PageHeader } from '../../views/ui';
import { logActivity, render, who } from './common';

/**
 * Online store → Themes → Your themes: keep the draft as a theme, download it as a file, add one from a file, and load it into
 * the draft. A file can come from anyone, so its page shows what is in it before it is used: the other sites it links to, its
 * pages, and its custom code, which only the owner can take along.
 */
const r = new Hono<AppEnv>();
const HOME = '/admin/theme/library';

export const pagesNote = (made: number, replaced: number): string =>
  [made ? `${made} page${made === 1 ? ' was' : 's were'} created` : '', replaced ? `${replaced} page${replaced === 1 ? ' was' : 's were'} replaced` : ''].filter(Boolean).join(' and ');
/** Pages go live at once, so making them takes the permission for pages, as it does under Content. */
export const mayAddPages = (c: Context<AppEnv>) => can(c.var.admin!, 'content');
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** The card on the Themes page. */
export const KeptThemes = ({ kept }: { kept: KeptRow[] }) => (
  <section class="card card-flush mt-16" aria-labelledby="kept-h" id="your-themes">
    <div class="card-h" style="padding:16px 16px 12px">
      <div><h2 id="kept-h">Your themes</h2><span class="muted">Keep your theme as a file, move it to another shop, share it, or add one you were given.</span></div>
      <div class="hstack"><a class="btn" href={`${HOME}/add`}>Add from a file</a><a class="btn" href={`${HOME}/save`}>Save this theme</a></div>
    </div>
    {kept.length ? (
      <table class="tbl">
        <thead><tr><th>Theme</th><th>From</th><th>Added</th><th></th></tr></thead>
        <tbody>
          {kept.map((k) => (
            <tr>
              <td><a href={`${HOME}/${k.id}`}><b>{k.name}</b></a>{k.about ? <div class="muted">{k.about}</div> : null}</td>
              <td class="muted">{k.source === 'file' ? `A file${k.author ? ` by ${k.author}` : ''}` : 'This shop'}</td>
              <td class="muted">{fmtDate(k.createdAt)}</td>
              <td class="num"><a class="btn btn-plain" href={`${HOME}/${k.id}/download`}>Download</a></td>
            </tr>
          ))}
        </tbody>
      </table>
    ) : <div class="empty"><b>No themes kept yet</b>Save the theme you see in the editor, or add a theme file.</div>}
  </section>
);

const Names = ({ name = '', about = '', author = '' }: { name?: string; about?: string; author?: string }) => (
  <>
    <div class="field"><label for="tl-name">Name</label><input id="tl-name" type="text" name="name" value={name} maxlength={FILE_LIMITS.name} required /></div>
    <div class="field"><label for="tl-about">What it is for (optional)</label><input id="tl-about" type="text" name="about" value={about} maxlength={FILE_LIMITS.about} placeholder="A calm theme for a small shop with large pictures" /></div>
    <div class="field"><label for="tl-author">Made by (optional)</label><input id="tl-author" type="text" name="author" value={author} maxlength={FILE_LIMITS.author} /><span class="hint">Everyone who gets the file can read this.</span></div>
  </>
);
const namesOf = (f: Record<string, unknown>) => ({ name: line(f.name, FILE_LIMITS.name), about: line(f.about, FILE_LIMITS.about), author: line(f.author, FILE_LIMITS.author) });

// ── Save the draft ──────────────────────────────────────────────────────
r.get('/save', async (c) => {
  const [draft, pages] = await Promise.all([loadDraft(c.env.DB, c.var.settings), loadPages(c.env.DB, { published: true })]);
  const linked = new Set(pagesLinked(draft.theme));
  return render(c, 'Save this theme', 'theme', (
    <form class="page" method="post" action={`${HOME}/save`} data-nosavebar>
      <PageHeader title="Save this theme" back="/admin/theme" sub={draft.hasDraft ? 'Keeps your draft as it is now, unpublished changes included.' : 'Keeps the theme of your live store as it is now.'} />
      <div class="card stack"><Names /></div>
      <div class="card stack mt-16">
        <h2>What goes in</h2>
        <label class="check"><input type="checkbox" name="share" value="1" checked /> Take out what belongs to your shop <span class="muted">(logo, favicon, social links, and the products, collections, blogs and fields chosen in sections)</span></label>
        <span class="hint">Leave this ticked for a theme you share. Untick it for a copy you keep for yourself.</span>
        {hasCode(draft.theme) && isOwner(c.var.admin!) ? <label class="check"><input type="checkbox" name="code" value="1" /> Include your custom CSS and Custom HTML sections</label> : null}
      </div>
      {pages.length ? (
        <fieldset class="card stack mt-16"><legend class="sr-only">Pages</legend>
          <h2>Pages that come with it</h2>
          <span class="muted">Their title and text go into the file. Pages your theme links to are ticked. Up to {FILE_LIMITS.pages}.</span>
          {pages.map((p) => <label class="check"><input type="checkbox" name="pages" value={p.handle} checked={linked.has(p.handle)} /> {p.title} <span class="muted">/pages/{p.handle}</span></label>)}
        </fieldset>
      ) : null}
      <div class="hstack mt-16"><button class="btn btn-primary" type="submit">Save theme</button></div>
    </form>
  ));
});

r.post('/save', async (c) => {
  const f = await c.req.parseBody({ all: true }), names = namesOf(f);
  const back = (msg: string, field?: string) => { flash(c, 'err', msg, field ? { field } : undefined); return c.redirect(`${HOME}/save`, 303); };
  if (!names.name) return back('Give the theme a name.', 'name');
  const handles = [...new Set(([] as unknown[]).concat(f.pages ?? []).map(String))];
  if (handles.length > FILE_LIMITS.pages) return back(`Choose up to ${FILE_LIMITS.pages} pages.`);
  let theme = (await loadDraft(c.env.DB, c.var.settings)).theme;
  if (!(isOwner(c.var.admin!) && f.code)) theme = withoutCode(theme);
  if (f.share) theme = forSharing(theme);
  const pages: PresetPage[] = [];
  for (const h of handles) {
    const p = await getPage(c.env.DB, h);
    if (p?.status === 'published') pages.push({ handle: p.handle, label: p.title, title: p.title, template: p.template, body: p.body, seoDescription: p.seoDescription });
  }
  const kept = await keepTheme(c.env.DB, { ...names, source: 'saved' }, theme, pages, who(c));
  if ('error' in kept) return back(kept.error);
  await logActivity(c, `theme saved to the library: ${names.name}`);
  flash(c, 'ok', `${names.name} is saved. Look it over, then download it.`);
  return c.redirect(`${HOME}/${kept.id}`, 303);
});

// ── Add from a file ─────────────────────────────────────────────────────
r.get('/add', (c) => render(c, 'Add a theme from a file', 'theme', (
  <form class="page" method="post" action={`${HOME}/add`} enctype="multipart/form-data" data-nosavebar>
    <PageHeader title="Add a theme from a file" back="/admin/theme" sub="It goes into your library. Your draft and your live store stay as they are." />
    {mediaConfigured(c.env) ? null : <Banner tone="warn" title="Uploads are not set up.">A theme that comes with pictures or fonts can't be added until an R2 bucket is bound as MEDIA.</Banner>}
    <div class="card stack">
      <div class="field"><label for="tl-file">Theme file</label><input id="tl-file" type="file" name="file" accept=".json,application/json" required /><span class="hint">A file ending in .bitpify-theme.json, up to {formatMb(FILE_LIMITS.bytes)}. Its pictures and fonts are checked and copied into your shop.</span></div>
      <p class="muted m-0">Add files from people you trust. You see what is inside before you use it.</p>
      <div class="hstack"><button class="btn btn-primary" type="submit">Add theme</button></div>
    </div>
  </form>
)));

r.post('/add', async (c) => {
  const back = (msg: string) => { flash(c, 'err', msg); return c.redirect(`${HOME}/add`, 303); };
  const len = Number(c.req.header('content-length') ?? NaN);
  if (!Number.isFinite(len) || len > FILE_LIMITS.bytes + 100_000) return back(`Choose a theme file of up to ${formatMb(FILE_LIMITS.bytes)}.`);
  const file = (await c.req.parseBody()).file;
  if (!(file instanceof File) || !file.size) return back('Choose a theme file.');
  const res = await addFromFile(c.env, c.var.settings, file, who(c));
  if ('error' in res) return back(res.error);
  await logActivity(c, `theme added from a file: ${res.name}`);
  flash(c, res.unknown.length ? 'warn' : 'ok', res.unknown.length ? `${res.name} is in your library. This version of Bitpify doesn't have ${res.unknown.length === 1 ? 'one of its sections' : 'some of its sections'}, so ${res.unknown.length === 1 ? 'it was' : 'they were'} left out: ${res.unknown.join(', ')}.` : `${res.name} is in your library. Look it over, then load it into your draft.`);
  return c.redirect(`${HOME}/${res.id}`, 303);
});

// ── One theme ───────────────────────────────────────────────────────────
const codeOf = (t: Theme): { title: string; code: string }[] => [
  ...(String(t.settings.custom_css ?? '').trim() ? [{ title: 'Custom CSS', code: String(t.settings.custom_css) }] : []),
  ...Object.values(t.groups).flat().filter((n) => n.type === 'html' && String(n.settings.code ?? '').trim()).map((n) => ({ title: 'Custom HTML section', code: String(n.settings.code) })),
];

const load = async (c: Context<AppEnv>) => getKept(c.env.DB, c.var.settings, Number(c.req.param('id')));

r.get('/:id{[0-9]+}', async (c) => {
  const k = await load(c);
  if (!k) return c.notFound();
  const owner = isOwner(c.var.admin!), sites = linksOut(k.theme, k.pages), said = mentions(k.theme, k.pages, c.var.settings.store_name), code = codeOf(k.theme), assets = assetsOf(k.theme, k.pages);
  const url = `${HOME}/${k.id}`, sections = Object.values(k.theme.groups).reduce((n, g) => n + g.length, 0);
  return render(c, k.name, 'theme', (
    <div class="page">
      <PageHeader title={k.name} back="/admin/theme" sub={k.about || (k.source === 'file' ? 'Added from a file.' : 'Saved from this shop.')}>
        <a class="btn" href={`/admin/theme/frame?kept=${k.id}`} target="_blank" rel="noopener">Preview</a>
        <a class="btn" href={`${url}/download`}>Download file</a>
      </PageHeader>
      {k.source === 'saved' && (said.emails.length || said.name) ? (
        <Banner tone="info" title="Before you share it:">{said.name ? `its texts name ${c.var.settings.store_name}. ` : ''}{said.emails.length ? `It holds ${said.emails.length === 1 ? 'an email address' : 'email addresses'}: ${said.emails.join(', ')}. ` : ''}Change them in the editor and save the theme again if they should not go along.</Banner>
      ) : null}
      <div class="kept-grid">
        <div class="kept-thumb" aria-hidden="true"><iframe src={`/admin/theme/frame?kept=${k.id}`} tabindex={-1} loading="lazy" title={k.name}></iframe></div>
        <div class="card">
          <h2>What is inside</h2>
          <dl class="kept-facts">
            <dt>From</dt><dd>{k.source === 'file' ? 'A file' : 'This shop'}{k.author ? `, made by ${k.author}` : ''}. Added {fmtDate(k.createdAt)}{k.createdBy ? ` by ${k.createdBy}` : ''}.</dd>
            <dt>Holds</dt><dd>{count(sections, 'section')}, {count(assets.filter((a) => !a.startsWith('fonts/')).length, 'picture')}, {count(assets.filter((a) => a.startsWith('fonts/')).length, 'uploaded font')}</dd>
            <dt>Pages</dt><dd>{k.pages.length ? k.pages.map((p) => p.title).join(', ') : 'None'}</dd>
            <dt>Links to other sites</dt><dd>{sites.length ? sites.join(', ') : 'None'}</dd>
            <dt>Custom code</dt><dd>{code.length ? code.map((x) => x.title).join(', ') : 'None'}</dd>
          </dl>
        </div>
      </div>
      {code.length ? (
        <section class="card stack mt-16"><h2>Custom code</h2>
          <span class="muted">Code can change every page of your store. The preview leaves it out. {owner ? 'Read it before you take it along.' : 'Only the owner can take it along.'}</span>
          {code.map((x) => <details><summary>{x.title}</summary><pre class="kept-code">{x.code}</pre></details>)}
        </section>
      ) : null}
      <form class="card stack mt-16" method="post" action={`${url}/load`} data-nosavebar data-confirm={`Replace your draft with “${k.name}”? Your live theme does not change until you publish.`}>
        <h2>Use it</h2>
        <span class="muted">It replaces your draft. Your live theme stays as it is until you publish.</span>
        {k.pages.length && !mayAddPages(c) ? <span class="hint">Its pages stay out: that takes the <i>Pages, blog and policies</i> permission.</span> : k.pages.length ? (
          <>
            <label class="check"><input type="checkbox" name="pages" value="1" checked={k.source === 'saved'} /> Also create its pages if they don't exist yet <span class="muted">(they are on the live store at once)</span></label>
            <label class="check"><input type="checkbox" name="replace_pages" value="1" /> Replace the text of those pages if they already exist <span class="muted">(changes them on the live store now)</span></label>
          </>
        ) : null}
        {code.length && owner ? <label class="check"><input type="checkbox" name="code" value="1" /> Take its custom code along</label> : null}
        <div class="hstack"><button class="btn btn-primary" type="submit">Load into draft</button></div>
      </form>
      <form class="card stack mt-16" method="post" action={url}>
        <h2>Name and description</h2>
        <Names name={k.name} about={k.about} author={k.author} />
        <div class="hstack"><button class="btn" type="submit">Save</button></div>
      </form>
      <form class="mt-16" method="post" action={`${url}/delete`} data-nosavebar data-confirm={`Delete “${k.name}” from your library? This can't be undone. Your draft and your live store stay as they are.`}><button class="btn btn-danger" type="submit">Delete theme</button></form>
      <style>{raw('.kept-grid{display:grid;grid-template-columns:minmax(0,480px) 1fr;gap:16px;align-items:start}.kept-thumb{aspect-ratio:16/10;border:1px solid var(--border);border-radius:10px;overflow:hidden;position:relative;background:var(--bg-2)}.kept-thumb iframe{position:absolute;top:0;left:0;width:1280px;height:800px;border:0;transform:scale(.375);transform-origin:0 0;pointer-events:none}.kept-facts{display:grid;grid-template-columns:minmax(90px,150px) 1fr;gap:8px 14px;margin:12px 0 0}.kept-facts dt{color:var(--muted)}.kept-facts dd{margin:0;overflow-wrap:anywhere}.kept-code{max-height:320px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px}@media(max-width:900px){.kept-grid{grid-template-columns:1fr}}')}</style>
    </div>
  ));
});

r.post('/:id{[0-9]+}', async (c) => {
  const k = await load(c);
  if (!k) return c.notFound();
  const names = namesOf(await c.req.parseBody());
  if (!names.name) flash(c, 'err', 'Give the theme a name.', { field: 'name' });
  else { await renameKept(c.env.DB, k.id, names); flash(c, 'ok', 'Saved.'); }
  return c.redirect(`${HOME}/${k.id}`, 303);
});

r.get('/:id{[0-9]+}/download', async (c) => {
  const k = await load(c);
  if (!k) return c.notFound();
  const out = await exportKept(c.env, k);
  if ('error' in out) { flash(c, 'err', out.error); return c.redirect(`${HOME}/${k.id}`, 303); }
  return c.body(out.text, 200, { 'content-type': 'application/json; charset=utf-8', 'content-disposition': contentDisposition(fileName(k.name)), 'cache-control': 'no-store' });
});

r.post('/:id{[0-9]+}/load', async (c) => {
  const k = await load(c);
  if (!k) return c.notFound();
  const f = await c.req.parseBody(), owner = isOwner(c.var.admin!);
  let theme = owner && f.code ? k.theme : withoutCode(k.theme);
  // Staff can't change the custom CSS, by loading a theme either.
  if (!owner) theme = keepOwnerOnly(theme, (await loadDraft(c.env.DB, c.var.settings)).theme);
  await saveDraft(c.env.DB, c.var.settings, theme, who(c));
  const { made, replaced } = f.pages && mayAddPages(c) ? await addPages(c.env.DB, k.pages, !!f.replace_pages) : { made: 0, replaced: 0 };
  const note = pagesNote(made, replaced);
  await logActivity(c, `theme loaded into the draft: ${k.name}${note ? ` (${note})` : ''}${owner && f.code ? ', with its custom code' : ''}`);
  flash(c, 'ok', `${k.name} is in your draft${note ? `, and ${note}` : ''}. Customize it, then publish.`, { cta: { label: 'Customize', href: '/admin/theme/editor' } });
  return c.redirect('/admin/theme', 303);
});

r.post('/:id{[0-9]+}/delete', async (c) => {
  const k = await load(c);
  if (!k) return c.notFound();
  await deleteKept(c.env.DB, k.id);
  await logActivity(c, `theme deleted from the library: ${k.name}`);
  flash(c, 'ok', `${k.name} is deleted from your library.`);
  return c.redirect('/admin/theme', 303);
});

export default r;
