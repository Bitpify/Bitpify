// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { AppEnv } from '../../types';
import { flash } from '../../lib/auth';
import { getProduct } from '../../core/catalog';
import { getCollection } from '../../core/collections';
import { getBlog, getPage, loadPolicies, toArticle } from '../../core/content';
import { entityTranslations, filledCount, saveStatements, TRANSLATABLE, type Entity } from '../../core/translations';
import { LANGUAGES, shopLanguages, type Lang } from '../../i18n/index';
import { PageHeader } from '../../views/ui';
import { render, logActivity } from './common';

/**
 * Translate (core/translations.ts, docs/i18n.md): one page per product, collection, page, blog, blog post and policy,
 * at `<edit page>/translate`. Each route is mounted under its own area (routes/admin/index.tsx), so it needs the same
 * permission as the edit page it belongs to (lib/permissions.ts): products for products and collections, content for
 * the rest. Only the languages that are on can be edited; the default language's text is edited on the edit page.
 */

type Source = { id: string; title: string; edit: string; nav: string; values: Record<string, string> };

/** The entity as the admin edits it (default language), or null when it does not exist. */
async function source(c: Context<AppEnv>, entity: Entity, id: string): Promise<Source | null> {
  const db = c.env.DB;
  switch (entity) {
    case 'product': {
      const p = await getProduct(db, id);
      return p && { id: p.slug, title: p.name, edit: `/admin/products/${p.slug}`, nav: 'products', values: { name: p.name, description: p.description, preorderNote: p.preorderNote, seoTitle: p.seoTitle, seoDescription: p.seoDescription } };
    }
    case 'collection': {
      const col = await getCollection(db, id);
      return col && { id: col.handle, title: col.title, edit: `/admin/collections/${col.handle}`, nav: 'collections', values: { title: col.title, description: col.description, seoTitle: col.seoTitle, seoDescription: col.seoDescription } };
    }
    case 'page': {
      const p = await getPage(db, id);
      return p && { id: p.handle, title: p.title, edit: `/admin/pages/${p.handle}`, nav: 'pages', values: { title: p.title, body: p.body, seoTitle: p.seoTitle, seoDescription: p.seoDescription } };
    }
    case 'blog': {
      const b = await getBlog(db, id);
      return b && { id: b.handle, title: b.title, edit: '/admin/blog/blogs', nav: 'blog', values: { title: b.title } };
    }
    case 'article': {
      if (!/^[1-9][0-9]{0,15}$/.test(id)) return null;
      const r = await db.prepare('SELECT * FROM articles WHERE id = ?1').bind(Number(id)).first();
      const a = r ? toArticle(r) : null;
      return a && { id: String(a.id), title: a.title, edit: `/admin/blog/posts/${a.id}`, nav: 'blog', values: { title: a.title, excerpt: a.excerpt, body: a.body, seoTitle: a.seoTitle, seoDescription: a.seoDescription } };
    }
    case 'policy': {
      const p = (await loadPolicies(db)).find((x) => x.kind === id);
      return p ? { id: p.kind, title: p.title, edit: '/admin/settings/policies', nav: 'settings', values: { body: p.body } } : null;
    }
  }
}

/** Where an entity's Translate page lives. */
export function translatePath(entity: Entity, id: string): string {
  switch (entity) {
    case 'product': return `/admin/products/${id}/translate`;
    case 'collection': return `/admin/collections/${id}/translate`;
    case 'page': return `/admin/pages/${id}/translate`;
    case 'blog': return `/admin/blog/blogs/${id}/translate`;
    case 'article': return `/admin/blog/posts/${id}/translate`;
    case 'policy': return `/admin/settings/policies/${id}/translate`;
  }
}

/** The Translate button for an edit page's header: only while the shop has another language on. */
export function TranslateButton({ c, entity, id }: { c: Context<AppEnv>; entity: Entity; id: string }) {
  if (!shopLanguages(c.var.settings).others.length) return null;
  return <a class="btn" href={translatePath(entity, id)}>Translate</a>;
}

/** The language picked in `?lang=` (or the form), when it is on; otherwise the first language that is on. */
function pickLang(c: Context<AppEnv>, asked: unknown): Lang | null {
  const { others } = shopLanguages(c.var.settings);
  return others.find((l) => l === asked) ?? others[0] ?? null;
}

/** Routes for one entity, mounted under its area at `/:id/translate` (policies: `/:id/translate` under /settings/policies). */
export function translateRoutes(entity: Entity) {
  const r = new Hono<AppEnv>();

  r.get('/:id/translate', async (c) => {
    const src = await source(c, entity, c.req.param('id'));
    if (!src) return c.notFound();
    const { def, others } = shopLanguages(c.var.settings);
    const lang = pickLang(c, c.req.query('lang'));
    const stored = await entityTranslations(c.env.DB, entity, src.id);
    const action = translatePath(entity, src.id);
    return render(c, `Translate ${src.title}`, src.nav, (
      <div class="page">
        <PageHeader title={`Translate: ${src.title}`} back={src.edit} sub={`The text in ${LANGUAGES[def].name} is edited on the item's own page.`} />
        {!lang ? (
          <div class="card"><p>The shop sells in one language. Turn another language on in <a href="/admin/theme/preferences#languages">Online store → Preferences → Languages</a> to translate.</p></div>
        ) : (
          <>
            <nav class="tabs" aria-label="Languages" style="margin-bottom:12px">
              {others.map((l) => {
                const n = filledCount(stored[l]);
                return <a href={`${action}?lang=${l}`} aria-current={l === lang ? 'page' : undefined} class={l === lang ? 'btn btn-primary' : 'btn'} style="margin-right:6px">{LANGUAGES[l].name}{n ? ` (${n}/${TRANSLATABLE[entity].length})` : ''}</a>;
              })}
            </nav>
            <form method="post" action={action}>
              <input type="hidden" name="lang" value={lang} />
              <div class="card">
                <p class="hint">Leave a field empty to show the {LANGUAGES[def].name} text in {LANGUAGES[lang].name}.{TRANSLATABLE[entity].some((f) => f.markdown) ? ' Text fields use Markdown, like the original.' : ''}</p>
                {TRANSLATABLE[entity].map((f) => {
                  const original = src.values[f.field] ?? '';
                  const cur = stored[lang]?.[f.field];
                  const id = `tr-${f.field}`;
                  return (
                    <div class="field">
                      {cur ? <input type="hidden" name={`had_${f.field}`} value="1" /> : null}
                      <label for={id}>{f.label}{cur?.source === 'machine' ? <span class="badge" style="margin-left:6px">Machine translation</span> : null}</label>
                      {f.multiline
                        ? <textarea id={id} name={f.field} rows={f.markdown ? 10 : 3} maxlength={f.max} lang={lang} class={f.markdown ? 'mono-ish' : undefined}>{cur?.value ?? ''}</textarea>
                        : <input id={id} type="text" name={f.field} value={cur?.value ?? ''} maxlength={f.max} lang={lang} />}
                      {original.trim()
                        ? <details><summary class="muted" style="cursor:pointer">{LANGUAGES[def].name}</summary><pre class="md-template" lang={def}>{original}</pre></details>
                        : <span class="hint">Empty in {LANGUAGES[def].name}.</span>}
                    </div>
                  );
                })}
              </div>
              <div class="save-bar"><button class="btn btn-primary" type="submit">Save {LANGUAGES[lang].name}</button></div>
            </form>
          </>
        )}
      </div>
    ));
  });

  r.post('/:id/translate', async (c) => {
    const src = await source(c, entity, c.req.param('id'));
    if (!src) return c.notFound();
    const b = await c.req.parseBody();
    const lang = shopLanguages(c.var.settings).others.find((l) => l === b.lang);
    const action = translatePath(entity, src.id);
    if (!lang) { flash(c, 'err', 'That language is not on.'); return c.redirect(action, 303); }
    // Only plain text fields: a file or a repeated field is skipped, never read as an empty value (which would delete).
    // An empty field deletes only a translation this form showed (had_<field>): one added by someone else since the
    // form was opened is kept, not erased by an empty box.
    const values: Record<string, string> = {};
    for (const f of TRANSLATABLE[entity]) {
      const v = b[f.field];
      if (typeof v !== 'string' || (!v.trim() && b[`had_${f.field}`] !== '1')) continue;
      values[f.field] = v;
    }
    const stmts = saveStatements(c.env.DB, entity, src.id, lang, values);
    if (!stmts.length) { flash(c, 'err', 'Nothing to save.'); return c.redirect(`${action}?lang=${lang}`, 303); }
    await c.env.DB.batch(stmts);
    await logActivity(c, `${entity} translated: ${src.id} (${lang})`);
    flash(c, 'ok', `${LANGUAGES[lang].name} saved.`);
    return c.redirect(`${action}?lang=${lang}`, 303);
  });

  return r;
}
