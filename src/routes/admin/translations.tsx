// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { AppEnv } from '../../types';
import { flash } from '../../lib/auth';
import { DEFAULT_SETTINGS, saveSettings } from '../../lib/settings';
import { getProduct, loadProducts } from '../../core/catalog';
import { partTexts } from '../../core/checkoutParts';
import { listParts } from '../../lib/checkoutParts';
import { allFieldTexts, entityFields, fieldTexts } from '../../core/customFields';
import { entryTexts, getEntry, getType, loadEntries, loadTypes, typeTexts } from '../../core/contentTypes';
import { getCollection, loadCollections } from '../../core/collections';
import { getBlog, getPage, loadBlogs, loadPages, loadPolicies, toArticle } from '../../core/content';
import { approveStatements, cleanValue as cleanValueOf, machineUsage, releaseMachineChars, reserveMachineChars, usageMonth, entityTranslations, fieldsToTranslate, filledCount, langTranslations, machineStatements, saveStatements, sourceValues, TRANSLATABLE, type Entity, type FieldDef } from '../../core/translations';
import { allTexts, approveTextStatements, catalogTexts, machineTextStatements, saveTextStatements, storedTexts, textHash, type TextDef, type TextScope } from '../../core/textTranslations';
import { STORE_DESCRIPTION } from '../../core/store';
import { loadDraft, loadLiveTheme } from '../../theme/store';
import { themeTexts } from '../../theme/texts';
import { LANGUAGES, shopLanguages, type Lang } from '../../i18n/index';
import { charCount, TranslateError, translatorFor, type Translator } from '../../lib/machineTranslate';
import { PageHeader } from '../../views/ui';
import { render, logActivity } from './common';

/**
 * Translate (core/translations.ts, docs/i18n.md): one page per product, collection, page, blog, blog post and policy,
 * at `<edit page>/translate`. Each route is mounted under its own area (routes/admin/index.tsx), so it needs the same
 * permission as the edit page it belongs to (lib/permissions.ts): products for products and collections, content for
 * the rest. A product's page also has its options, add-ons and details, and /admin/theme/text/translate the text of the
 * theme and its menus (core/textTranslations.ts): short texts, each translated once for the whole shop. Content types and their
 * entries have theirs at /admin/content/entries/<type> or <type>~<entry>/translate.
 * Only the languages that are on can be edited; the default language's text is edited on the edit page.
 */

/**
 * What has a Translate page: every entity, the theme, and content types with their entries (core/contentTypes.ts). The last two
 * have only texts that are translated once for the whole shop.
 */
type Target = Entity | 'theme' | 'content' | 'checkout';
const textsOnly = (t: Target): t is 'theme' | 'content' | 'checkout' => t === 'theme' || t === 'content' || t === 'checkout';
type Source = { id: string; title: string; edit: string; nav: string; values: Record<string, string>; texts?: TextDef[] };

const scopeOf = (target: Target): TextScope => (target === 'theme' ? 'theme' : 'catalog');
const longFields = (target: Target): readonly FieldDef[] => (textsOnly(target) ? [] : TRANSLATABLE[target]);

/** One box on a Translate page: a field of the entity, or a short text, whose box is named by its hash. A translation may be longer than the original. */
type Box = FieldDef & { text?: string; where?: string; ownerOnly?: boolean };
async function boxesOf(target: Target, src: Source): Promise<Box[]> {
  const texts = await Promise.all((src.texts ?? []).map(async (x): Promise<Box> => ({ field: `x.${await textHash(x.text)}`, label: x.label, max: Math.min(30_000, Math.max(80, x.max * 2)), multiline: x.multiline, text: x.text, where: x.where, ownerOnly: x.ownerOnly })));
  return [...longFields(target), ...texts];
}
const originalOf = (src: Source, b: Box) => b.text ?? src.values[b.field] ?? '';

type Stored = Record<string, import('../../core/translations').StoredTranslation>;
/** What is stored for these boxes in every language that is on, by box. */
async function storedBoxes(c: Context<AppEnv>, target: Target, src: Source, boxes: Box[], langs: readonly Lang[]): Promise<Partial<Record<Lang, Stored>>> {
  const texts = boxes.filter((b) => b.text !== undefined);
  const long = textsOnly(target) ? {} : await entityTranslations(c.env.DB, target, src.id);
  return Object.fromEntries(await Promise.all(langs.map(async (l) => {
    const found = texts.length ? await storedTexts(c.env.DB, scopeOf(target), texts.map((b) => b.text!), l) : {};
    return [l, { ...long[l], ...Object.fromEntries(texts.filter((b) => found[b.text!]).map((b) => [b.field, found[b.text!]])) }] as const;
  })));
}
/** The boxes a machine translation would fill, by the same rule as fieldsToTranslate. */
const toFill = (src: Source, boxes: readonly Box[], stored: Stored | undefined, redo = false): Box[] => boxes.filter((b) => {
  if (!originalOf(src, b).trim()) return false;
  const cur = stored?.[b.field];
  return !cur || (redo && cur.source === 'machine');
});

/** Each text once: the same one can be a detail and a custom field. */
const once = (x: TextDef, i: number, all: readonly TextDef[]) => all.findIndex((y) => y.text === x.text) === i;

/** The entity as the admin edits it (default language), or null when it does not exist. */
async function source(c: Context<AppEnv>, entity: Target, id: string): Promise<Source | null> {
  const db = c.env.DB;
  switch (entity) {
    case 'content': {
      const [type, handle] = id.split('~'), t = await getType(db, type ?? '');
      if (!t) return null;
      if (handle === undefined) return { id, title: t.name, edit: `/admin/content/types/${t.handle}/edit`, nav: 'contenttypes', values: {}, texts: typeTexts(t).filter(once) };
      const e = await getEntry(db, t.handle, handle);
      return e && { id, title: e.title, edit: `/admin/content/types/${t.handle}/${e.handle}`, nav: 'contenttypes', values: {}, texts: entryTexts(e, t).filter(once) };
    }
    case 'checkout':
      return id === 'text' ? { id, title: 'Checkout questions and rules', edit: '/admin/settings/checkout-blocks', nav: 'settings', values: {}, texts: (await listParts(db)).flatMap(partTexts).filter(once) } : null;
    case 'theme':
      return id === 'text' ? { id, title: 'Theme text', edit: '/admin/theme', nav: 'theme', values: {}, texts: await shopTexts(c) } : null;
    case 'product': {
      const p = await getProduct(db, id);
      return p && { id: p.slug, title: p.name, edit: `/admin/products/${p.slug}`, nav: 'products', values: { name: p.name, description: p.description, preorderNote: p.preorderNote, seoTitle: p.seoTitle, seoDescription: p.seoDescription }, texts: [...catalogTexts(p), ...fieldTexts(await entityFields(db, 'product', p.slug))].filter(once) };
    }
    case 'collection': {
      const col = await getCollection(db, id);
      return col && { id: col.handle, title: col.title, edit: `/admin/collections/${col.handle}`, nav: 'collections', values: { title: col.title, description: col.description, seoTitle: col.seoTitle, seoDescription: col.seoDescription }, texts: fieldTexts(await entityFields(db, 'collection', col.handle)).filter(once) };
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

/** The text of the live theme and of the draft, so a new page can be translated before it is published, and the store description. */
async function shopTexts(c: Context<AppEnv>): Promise<TextDef[]> {
  const [live, draft] = await Promise.all([loadLiveTheme(c.env.DB, c.var.settings), loadDraft(c.env.DB, c.var.settings)]);
  const texts = themeTexts(live, draft.theme);
  const about = STORE_DESCRIPTION.trim();
  return about && !texts.some((x) => x.text === about) ? [...texts, { text: about, where: 'Search engines', label: 'Store description', max: 400, multiline: true }] : texts;
}

/** Where an entity's Translate page lives. */
export function translatePath(entity: Target, id: string): string {
  switch (entity) {
    case 'theme': return '/admin/theme/text/translate';
    case 'checkout': return '/admin/settings/checkout-blocks/text/translate';
    case 'content': return `/admin/content/entries/${id}/translate`;
    case 'product': return `/admin/products/${id}/translate`;
    case 'collection': return `/admin/collections/${id}/translate`;
    case 'page': return `/admin/pages/${id}/translate`;
    case 'blog': return `/admin/blog/blogs/${id}/translate`;
    case 'article': return `/admin/blog/posts/${id}/translate`;
    case 'policy': return `/admin/settings/policies/${id}/translate`;
  }
}

/** The Translate button for an edit page's header: only while the shop has another language on. */
export function TranslateButton({ c, entity, id }: { c: Context<AppEnv>; entity: Target; id: string }) {
  if (!shopLanguages(c.var.settings).others.length) return null;
  return <a class="btn" href={translatePath(entity, id)}>Translate</a>;
}

/** The language picked in `?lang=` (or the form), when it is on; otherwise the first language that is on. */
function pickLang(c: Context<AppEnv>, asked: unknown): Lang | null {
  const { others } = shopLanguages(c.var.settings);
  return others.find((l) => l === asked) ?? others[0] ?? null;
}

/** Routes for one entity, mounted under its area at `/:id/translate` (policies: `/:id/translate` under /settings/policies). */
export function translateRoutes(entity: Target) {
  const r = new Hono<AppEnv>();

  r.get('/:id/translate', async (c) => {
    const src = await source(c, entity, c.req.param('id'));
    if (!src) return c.notFound();
    const { def, others } = shopLanguages(c.var.settings);
    const lang = pickLang(c, c.req.query('lang'));
    const boxes = await boxesOf(entity, src);
    const [stored, used] = await Promise.all([storedBoxes(c, entity, src, boxes, others), machineUsage(c.env.DB)]);
    const action = translatePath(entity, src.id);
    const owner = c.var.admin?.role === 'owner';
    const box = (f: Box) => {
      const original = originalOf(src, f), mine = !f.ownerOnly || owner;
      const cur = stored[lang!]?.[f.field];
      const id = `tr-${f.field}`, short = f.text !== undefined && original.length <= 80 && !original.includes('\n');
      return (
        <div class="field">
          {cur ? <input type="hidden" name={`had_${f.field}`} value="1" /> : null}
          <label for={id}>{short ? <>{original} <span class="muted" style="font-weight:400">{f.label}</span></> : f.label}{cur?.source === 'machine' ? <span class="badge" style="margin-left:6px">Machine translation</span> : null}</label>
          {cur?.source === 'machine' ? <label class="check"><input type="checkbox" name={`approve_${f.field}`} value="1" /> Checked: approve this translation</label> : null}
          {f.multiline
            ? <textarea id={id} name={f.field} rows={f.markdown ? 10 : 3} maxlength={f.max} lang={lang!} disabled={!mine} class={f.markdown ? 'mono-ish' : undefined}>{cur?.value ?? ''}</textarea>
            : <input id={id} type="text" name={f.field} value={cur?.value ?? ''} maxlength={f.max} lang={lang!} disabled={!mine} />}
          {short ? null : original.trim()
            ? <details><summary class="muted" style="cursor:pointer">{LANGUAGES[def].name}</summary><pre class="md-template" lang={def}>{original}</pre></details>
            : <span class="hint">Empty in {LANGUAGES[def].name}.</span>}
        </div>
      );
    };
    const heads = [...new Set(boxes.filter((b) => b.where).map((b) => b.where!))];
    return render(c, `Translate ${src.title}`, src.nav, (
      <div class="page">
        <PageHeader title={`Translate: ${src.title}`} back={src.edit} sub={entity === 'theme' ? `The text of your theme and menus, live and draft. The ${LANGUAGES[def].name} text is edited in Customize.` : `The text in ${LANGUAGES[def].name} is edited on the item's own page.`} />
        {!lang ? (
          <div class="card"><p>The shop sells in one language. Turn another language on in <a href="/admin/theme/preferences#languages">Online store → Preferences → Languages</a> to translate.</p></div>
        ) : (
          <>
            <nav class="hstack" aria-label="Languages" style="margin-bottom:12px;flex-wrap:wrap">
              {others.map((l) => {
                const n = filledCount(stored[l]);
                return <a href={`${action}?lang=${l}`} aria-current={l === lang ? 'page' : undefined} class={l === lang ? 'btn btn-primary' : 'btn'}>{LANGUAGES[l].name}{n ? ` (${n}/${boxes.length})` : ''}</a>;
              })}
            </nav>
            <MachineForm c={c} action={action} lang={lang} todo={toFill(src, boxes, stored[lang]).map((b) => originalOf(src, b))} machine={boxes.filter((f) => stored[lang]?.[f.field]?.source === 'machine').length} used={used} />
            <form method="post" action={action}>
              <input type="hidden" name="lang" value={lang} />
              <div class="card">
                <p class="hint">Leave a field empty to show the {LANGUAGES[def].name} text in {LANGUAGES[lang].name}.{longFields(entity).some((f) => f.markdown) ? ' Text fields use Markdown, like the original.' : ''} A machine translation stays marked as one until you change it or tick “approve”.{c.var.settings.machine_translation_approval ? ' The shop shows machine translations only once approved.' : ''}{heads.length && entity !== 'theme' ? ' Options, add-ons and details are kept by word: a translation here is used by every product that has the same word.' : ''}</p>
                {longFields(entity).map(box)}
              </div>
              {heads.map((h) => (
                <div class="card">
                  <div class="card-h"><h2>{h}</h2></div>
                  {boxes.filter((b) => b.where === h).map(box)}
                </div>
              ))}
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
    // A machine translation sent back unchanged stays a machine translation, unless "approve" is ticked: saving the
    // form for one field must not approve the others.
    const boxes = await boxesOf(entity, src);
    const stored = (await storedBoxes(c, entity, src, boxes, [lang]))[lang] ?? {};
    const values: Record<string, string> = {}, texts = new Map<string, string>();
    const approve: string[] = [], approveTexts: string[] = [];
    for (const f of boxes) {
      if (f.ownerOnly && c.var.admin?.role !== 'owner') continue;
      const v = b[f.field];
      if (typeof v !== 'string' || (!v.trim() && b[`had_${f.field}`] !== '1')) continue;
      const cur = stored[f.field];
      if (cur?.source === 'machine' && cleanValueOf(f, v) === cur.value) {
        if (b[`approve_${f.field}`] === '1') { if (f.text === undefined) approve.push(f.field); else approveTexts.push(f.text); }
        continue;
      }
      if (f.text === undefined) values[f.field] = v; else texts.set(f.text, cleanValueOf(f, v));
    }
    // A shared text is written only when it changed, so its date and its author's words elsewhere stay.
    for (const [text, v] of texts) { const f = boxes.find((x) => x.text === text)!; if (v && stored[f.field]?.source === 'manual' && stored[f.field].value === v) texts.delete(text); }
    const stmts = [
      ...(textsOnly(entity) ? [] : [...saveStatements(c.env.DB, entity, src.id, lang, values), ...approveStatements(c.env.DB, entity, src.id, lang, approve)]),
      ...await saveTextStatements(c.env.DB, scopeOf(entity), lang, texts), ...await approveTextStatements(c.env.DB, scopeOf(entity), lang, approveTexts),
    ];
    if (!stmts.length) { flash(c, 'err', 'Nothing to save.'); return c.redirect(`${action}?lang=${lang}`, 303); }
    for (let i = 0; i < stmts.length; i += 50) await c.env.DB.batch(stmts.slice(i, i + 50));
    if (Object.keys(values).length || texts.size) await logActivity(c, `${entity} translated: ${src.id} (${lang})`);
    if (approve.length || approveTexts.length) await logActivity(c, `${entity} machine translation approved: ${src.id} (${lang}: ${[...approve, ...(approveTexts.length ? [`${approveTexts.length} short texts`] : [])].join(', ')})`);
    flash(c, 'ok', `${LANGUAGES[lang].name} saved.`);
    return c.redirect(`${action}?lang=${lang}`, 303);
  });

  // Translate with Google: fills the empty fields (and, if asked, redoes machine translations). Never replaces a
  // translation someone wrote or approved.
  r.post('/:id/translate/machine', async (c) => {
    const src = await source(c, entity, c.req.param('id'));
    if (!src) return c.notFound();
    const b = await c.req.parseBody();
    const action = translatePath(entity, src.id);
    const lang = shopLanguages(c.var.settings).others.find((l) => l === b.lang);
    if (!lang) { flash(c, 'err', 'That language is not on.'); return c.redirect(action, 303); }
    const back = `${action}?lang=${lang}`;
    const tr = translatorFor(c.env);
    if (!tr) { flash(c, 'err', 'Machine translation is off: the owner adds a Google Cloud Translation API key in Settings → Notifications & integrations.'); return c.redirect(back, 303); }
    const boxes = (await boxesOf(entity, src)).filter((x) => !x.ownerOnly || c.var.admin?.role === 'owner');
    const stored = (await storedBoxes(c, entity, src, boxes, [lang]))[lang];
    // One press stays inside a request's limits; the rest is still empty and takes another press.
    const todo: Box[] = [];
    let chars = 0;
    for (const x of toFill(src, boxes, stored, b.redo === '1')) { chars += charCount([originalOf(src, x)]); if (todo.length && chars > BULK_MAX_CHARS) break; todo.push(x); }
    if (!todo.length) { flash(c, 'err', 'Nothing to translate: every field with text already has a translation.'); return c.redirect(back, 303); }
    const { def } = shopLanguages(c.var.settings);
    const sent = todo.map((f) => originalOf(src, f));
    const out = await sendWithinBudget(c, tr, sent, def, lang);
    if (!out) return c.redirect(back, 303);
    const values = Object.fromEntries(todo.flatMap((f, i) => (f.text === undefined ? [[f.field, out[i]]] : [])));
    const texts = new Map(todo.flatMap((f, i) => (f.text === undefined ? [] : [[f.text, cleanValueOf(f, out[i])] as [string, string]])));
    const stmts = [...(textsOnly(entity) ? [] : machineStatements(c.env.DB, entity, src.id, lang, values)), ...await machineTextStatements(c.env.DB, scopeOf(entity), lang, texts)];
    for (let i = 0; i < stmts.length; i += 50) await c.env.DB.batch(stmts.slice(i, i + 50));
    await logActivity(c, `${entity} machine-translated: ${src.id} (${lang}, ${charCount(sent)} characters)`);
    flash(c, 'ok', `${tr.name} translated ${todo.length} ${todo.length === 1 ? 'field' : 'fields'} into ${LANGUAGES[lang].name}. Check ${todo.length === 1 ? 'it' : 'them'} below.`);
    return c.redirect(back, 303);
  });

  return r;
}

/**
 * Sends `texts` to the provider within the owner's monthly character budget (setting machine_translation_monthly_chars):
 * the characters are reserved first and given back if the request fails. Null, with a flash message, when the budget
 * is used up or the request failed; nothing is saved then.
 */
async function sendWithinBudget(c: Context<AppEnv>, tr: Translator, texts: string[], from: Lang, to: Lang): Promise<string[] | null> {
  const n = charCount(texts);
  const budget = monthlyBudget(c);
  const month = usageMonth();
  if (!(await reserveMachineChars(c.env.DB, n, budget, month))) {
    const used = await machineUsage(c.env.DB, month);
    flash(c, 'err', `This would pass the shop's machine translation limit: ${used.toLocaleString('en-US')} of ${budget.toLocaleString('en-US')} characters used this month, and this needs ${n.toLocaleString('en-US')}. The owner can change the limit under Online store → Preferences → Languages → Translate missing text.`);
    return null;
  }
  try { return await tr.translate(texts, from, to); }
  catch (e) {
    // Give back what Google did not bill: requests it answered before the failure stay counted.
    await releaseMachineChars(c.env.DB, n - Math.min(n, e instanceof TranslateError ? e.billedChars : 0), month);
    flash(c, 'err', e instanceof TranslateError ? e.message : 'Machine translation failed. Nothing was saved.');
    return null;
  }
}

/**
 * The owner's monthly limit; 0 = no limit, set on purpose. Anything else that is not a whole number of zero or more (a
 * hand-edited row) falls back to the default rather than to no limit: this is a spend cap, so it fails closed.
 */
function monthlyBudget(c: Context<AppEnv>): number {
  const v = Number(c.var.settings.machine_translation_monthly_chars);
  return Number.isSafeInteger(v) && v >= 0 ? v : DEFAULT_SETTINGS.machine_translation_monthly_chars;
}

/** "1,234 of 500,000 characters used this month", or "1,234 characters used this month (no limit)". */
const usageText = (used: number, budget: number) =>
  budget > 0 ? `${used.toLocaleString('en-US')} of ${budget.toLocaleString('en-US')} characters used this month` : `${used.toLocaleString('en-US')} characters used this month (no limit)`;

/** "about $0.12", or "free within Google's monthly allowance" for small amounts. */
function cost(tr: Translator, chars: number): string {
  const usd = (chars / 1_000_000) * tr.usdPerMillion;
  return `${chars.toLocaleString('en-US')} characters, about $${usd < 0.01 ? '0.01' : usd.toFixed(2)} after the first ${(tr.freePerMonth / 1000).toLocaleString('en-US')}k free each month`;
}

/** The "Translate with Google" card on a Translate page; nothing while no key is saved. */
function MachineForm({ c, action, lang, todo, machine, used }: { c: Context<AppEnv>; action: string; lang: Lang; /** The texts that would be sent. */ todo: string[]; machine: number; used: number }) {
  const tr = translatorFor(c.env);
  if (!tr) return null;
  const chars = charCount(todo);
  return (
    <form method="post" action={`${action}/machine`} class="card" style="margin-bottom:12px">
      <input type="hidden" name="lang" value={lang} />
      <div class="spread">
        <div>
          <div class="fw-6">Translate with {tr.name}</div>
          <div class="hint">{todo.length
            ? `Fills ${todo.length} empty ${todo.length === 1 ? 'field' : 'fields'} in ${LANGUAGES[lang].name}: ${cost(tr, chars)}. Fields someone translated are never replaced.`
            : `Every field with text has a ${LANGUAGES[lang].name} translation.`} {usageText(used, monthlyBudget(c))}.</div>
          {machine ? <label class="check"><input type="checkbox" name="redo" value="1" /> Also redo the {machine} machine {machine === 1 ? 'translation' : 'translations'} not yet approved</label> : null}
        </div>
        <button class="btn" type="submit" disabled={!todo.length && !machine}>Translate with {tr.name}</button>
      </div>
    </form>
  );
}

// ── Translate missing text, for the whole shop ─────────────────────────

/** Characters sent per press: a large shop is done in a few presses, each well inside a Worker request's limits. */
export const BULK_MAX_CHARS = 100_000;

type Item = { entity: Entity; id: string; title: string; values: Record<string, string> };
/** What one press sends: the empty fields of an item, or some short texts of one scope. */
type Todo = { item: Item; fields: FieldDef[] } | { scope: TextScope; texts: TextDef[] };
const textsOf = (x: Todo): string[] => ('item' in x ? x.fields.map((f) => x.item.values[f.field]) : x.texts.map((d) => d.text));
/** Short texts are sent in groups of this many, so a press can stop between them. */
const TEXT_GROUP = 50;
const TEXT_GROUP_CHARS = 20_000;

/** Every item of every entity as the admin edits it, drafts and hidden items included, and every short text once. */
async function allSources(c: Context<AppEnv>): Promise<{ items: Item[]; texts: Record<TextScope, TextDef[]> }> {
  const db = c.env.DB;
  const [products, collections, pages, blogs, articles, policies, types, entries, parts] = await Promise.all([
    loadProducts(db), loadCollections(db), loadPages(db), loadBlogs(db),
    db.prepare('SELECT * FROM articles ORDER BY id').all().then((r) => (r.results ?? []).map(toArticle)),
    loadPolicies(db), loadTypes(db), loadEntries(db), listParts(db),
  ]);
  const words = new Map([...products.flatMap(catalogTexts), ...await allFieldTexts(db), ...types.flatMap(typeTexts), ...entries.flatMap((e) => entryTexts(e, types.find((t) => t.handle === e.type)!)), ...parts.flatMap(partTexts)].map((d) => [d.text, d]));
  return { texts: { catalog: [...words.values()], theme: await shopTexts(c) }, items: [
    ...products.map((x) => ({ entity: 'product' as const, id: x.slug, title: x.name, values: sourceValues('product', x) })),
    ...collections.map((x) => ({ entity: 'collection' as const, id: x.handle, title: x.title, values: sourceValues('collection', x) })),
    ...pages.map((x) => ({ entity: 'page' as const, id: x.handle, title: x.title, values: sourceValues('page', x) })),
    ...blogs.map((x) => ({ entity: 'blog' as const, id: x.handle, title: x.title, values: sourceValues('blog', x) })),
    ...articles.map((x) => ({ entity: 'article' as const, id: String(x.id), title: x.title, values: sourceValues('article', x) })),
    ...policies.map((x) => ({ entity: 'policy' as const, id: x.kind, title: x.title, values: sourceValues('policy', x) })),
  ] };
}

/** What is still untranslated in `lang`: item and fields, in catalogue order. */
async function missing(c: Context<AppEnv>, lang: Lang): Promise<Todo[]> {
  const [all, stored, catalog, theme] = await Promise.all([allSources(c), langTranslations(c.env.DB, lang), allTexts(c.env.DB, 'catalog', lang), allTexts(c.env.DB, 'theme', lang)]);
  const groups = (scope: TextScope, have: Record<string, unknown>): Todo[] => {
    const left = all.texts[scope].filter((d) => !Object.hasOwn(have, d.text));
    // Long texts of content entries fill a group sooner, so one press never sends much more than its share.
    const out: { scope: TextScope; texts: TextDef[] }[] = [];
    let size = 0;
    for (const d of left) {
      const last = out.at(-1);
      if (last && last.texts.length < TEXT_GROUP && size + d.text.length <= TEXT_GROUP_CHARS) { last.texts.push(d); size += d.text.length; } else { out.push({ scope, texts: [d] }); size = d.text.length; }
    }
    return out;
  };
  return [
    ...all.items.map((item) => ({ item, fields: fieldsToTranslate(item.entity, item.values, stored.get(`${item.entity}:${item.id}`)) })).filter((x) => x.fields.length),
    ...groups('catalog', catalog), ...groups('theme', theme),
  ];
}

/** Owner only: it sends the whole shop's text and spends the owner's Google credit. Mounted at /admin/theme/translate. */
export function bulkTranslateRoutes() {
  const r = new Hono<AppEnv>();
  r.use('*', async (c, next) => (c.var.admin?.role === 'owner' ? next() : c.text('Forbidden', 403)));

  r.get('/', async (c) => {
    const { def, others } = shopLanguages(c.var.settings);
    const tr = translatorFor(c.env);
    const rows = tr ? await Promise.all(others.map(async (l) => ({ l, todo: await missing(c, l) }))) : [];
    const used = await machineUsage(c.env.DB);
    const budget = monthlyBudget(c);
    return render(c, 'Translate missing text', 'theme', (
      <div class="page">
        <PageHeader title="Translate missing text" back="/admin/theme/preferences#languages" sub={`Machine drafts of everything not yet translated from ${LANGUAGES[def].name}: products with their options and add-ons, collections, pages, blogs, posts, policies, and the text of your theme and menus. Each draft is marked as a machine translation on its Translate page until someone checks it.`} />
        {!tr ? <div class="card"><p>Add a Google Cloud Translation API key in <a href="/admin/settings/notifications#int-keys">Settings → Notifications & integrations</a> first.</p></div>
          : null}
        {tr ? (
          <form method="post" action="/admin/theme/translate/limit" class="card" style="margin-bottom:12px">
            <div class="fw-6">Monthly limit</div>
            <p class="hint">{usageText(used, budget)}. Every Translate with {tr.name} button, yours and your staff's, stops at this limit; the count starts again on the 1st (UTC). 0 means no limit.</p>
            <div class="spread">
              <label>Characters a month <input type="number" name="machine_translation_monthly_chars" min="0" max="1000000000" step="1000" value={String(budget)} style="width:180px" /></label>
              <button class="btn" type="submit">Save limit</button>
            </div>
          </form>
        ) : null}
        {!tr ? null
          : !others.length ? <div class="card"><p>The shop sells in one language. Turn another one on in <a href="/admin/theme/preferences#languages">Preferences → Languages</a>.</p></div>
          : rows.map(({ l, todo }) => {
            const items = todo.filter((x) => 'item' in x).length, words = todo.reduce((n, x) => n + ('item' in x ? 0 : x.texts.length), 0);
            const fields = todo.reduce((n, x) => n + ('item' in x ? x.fields.length : 0), 0);
            const chars = charCount(todo.flatMap(textsOf));
            const what = [items ? `${fields} ${fields === 1 ? 'field' : 'fields'} in ${items} ${items === 1 ? 'item' : 'items'}` : '', words ? `${words} short ${words === 1 ? 'text' : 'texts'}` : ''].filter(Boolean).join(' and ');
            return (
              <form method="post" action="/admin/theme/translate" class="card" style="margin-bottom:12px">
                <input type="hidden" name="lang" value={l} />
                <div class="spread">
                  <div>
                    <div class="fw-6">{LANGUAGES[l].name}</div>
                    <div class="hint">{todo.length
                      ? `${what}: ${cost(tr, chars)}.${chars > BULK_MAX_CHARS ? ` Each press sends up to ${(BULK_MAX_CHARS / 1000).toLocaleString('en-US')}k characters.` : ''}`
                      : 'Everything is translated.'}</div>
                  </div>
                  <button class="btn btn-primary" type="submit" disabled={!todo.length}>Translate with {tr.name}</button>
                </div>
              </form>
            );
          })}
      </div>
    ));
  });

  // The monthly character budget (sendWithinBudget). Owner only, like the rest of this page.
  r.post('/limit', async (c) => {
    const back = '/admin/theme/translate';
    const raw = String((await c.req.parseBody()).machine_translation_monthly_chars ?? '').trim();
    const n = /^\d{1,10}$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isSafeInteger(n) || n > 1_000_000_000) { flash(c, 'err', 'Enter a whole number of characters, 0 for no limit.'); return c.redirect(back, 303); }
    await saveSettings(c.env.DB, { machine_translation_monthly_chars: n });
    await logActivity(c, `Machine translation limit: ${n ? `${n} characters a month` : 'no limit'}`);
    flash(c, 'ok', 'Limit saved.');
    return c.redirect(back, 303);
  });

  r.post('/', async (c) => {
    const back = '/admin/theme/translate';
    const b = await c.req.parseBody();
    const { def, others } = shopLanguages(c.var.settings);
    const lang = others.find((l) => l === b.lang);
    if (!lang) { flash(c, 'err', 'That language is not on.'); return c.redirect(back, 303); }
    const tr = translatorFor(c.env);
    if (!tr) { flash(c, 'err', 'Add a Google Cloud Translation API key first.'); return c.redirect(back, 303); }
    const todo = await missing(c, lang);
    // Whole items, in order, up to the cap (the first item always goes, however long).
    const batch: typeof todo = [];
    let chars = 0;
    for (const x of todo) {
      const n = charCount(textsOf(x));
      if (batch.length && chars + n > BULK_MAX_CHARS) break;
      batch.push(x); chars += n;
    }
    if (!batch.length) { flash(c, 'ok', `Everything is translated into ${LANGUAGES[lang].name}.`); return c.redirect(back, 303); }
    const sent = batch.flatMap(textsOf);
    const out = await sendWithinBudget(c, tr, sent, def, lang);
    if (!out) return c.redirect(back, 303);
    let k = 0;
    const stmts = (await Promise.all(batch.map((x) => ('item' in x
      ? machineStatements(c.env.DB, x.item.entity, x.item.id, lang, Object.fromEntries(x.fields.map((f) => [f.field, out[k++]])))
      : machineTextStatements(c.env.DB, x.scope, lang, new Map(x.texts.map((d) => [d.text, out[k++].trim()]))))))).flat();
    // D1 batches are kept small enough for one call each.
    for (let i = 0; i < stmts.length; i += 50) await c.env.DB.batch(stmts.slice(i, i + 50));
    const left = todo.length - batch.length, done = batch.reduce((n, x) => n + ('item' in x ? 1 : x.texts.length), 0);
    await logActivity(c, `Machine translation (${lang}): ${done} items, ${chars} characters`);
    flash(c, 'ok', `${tr.name} translated ${done} ${done === 1 ? 'item' : 'items'} into ${LANGUAGES[lang].name}.${left ? ' There is more: press again.' : ''}`);
    return c.redirect(back, 303);
  });

  return r;
}
