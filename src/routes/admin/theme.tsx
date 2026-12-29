// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { TranslateButton } from './translations';
import { AVAILABLE, LANGUAGES, shopLanguages, type Lang } from '../../i18n/index.ts';
import { REVIEWED } from '../../i18n/languages.ts';
import { BITPIFY_FAVICON } from '../../views/brand';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { raw } from 'hono/html';
import type { AppEnv } from '../../types';
import { flash } from '../../lib/auth';
import { loadProducts, productImageUrl } from '../../core/catalog';
import { loadCollections } from '../../core/collections';
import { loadBlogs, loadPages, publishedPolicies } from '../../core/content';
import { PAY_INFO_PATH, SHOP_URL } from '../../core/store';
import { parseOrigins, STOREFRONT_API } from '../../core/storefrontApi';
import { FEED_PATH } from '../../core/productFeed';
import { listThemeImages, mediaConfigured, storeFont, storeImage, MAX_UPLOAD_BYTES } from '../../lib/media';
import { fmtDate, relTime } from '../../lib/util';
import { Icon, PageHeader } from '../../views/ui';
import { keepOwnerOnly } from '../../theme/guard';
import { editorSchema, LIMITS, normalizeTheme, type Theme } from '../../theme/schema';
import { entryPath, linkedEntries, loadTypes, typePath } from '../../core/contentTypes';
import { loadFieldDefs } from '../../core/customFields';
import { baseTheme, discardDraft, listHistory, loadDraft, loadLiveTheme, publishDraft, restoreToDraft, saveDraft } from '../../theme/store';
import { PREVIEW_PAGES, renderPreview } from '../../theme/preview';
import { themeLibrary } from '../../theme/library';
import { directoryUrl } from '../../lib/directory';
import { addPages, getKept, listKept } from '../../lib/themeLibrary';
import { withoutCode } from '../../theme/files';
import { KeptThemes, mayAddPages, pagesNote } from './themeLibrary';
import { EDITOR_CSS } from '../../theme/editorCss';
import { render, who, logActivity } from './common';
import { Annotated, Banner } from '../../views/ui';
import { saveSettings } from '../../lib/settings';
import { HTML_CACHE_TTL, htmlCacheTtl } from '../../lib/htmlCache';
import { checkStorefrontPassword, grantStorefrontPass, MESSAGE_MAX, PASSWORD_MAX, passwordMatches, saveStorefrontPassword, storefrontPassword } from '../../lib/storefrontLock';

/**
 * Online store → Themes, and the theme editor (Shopify's "Customize").
 *
 * The editor keeps the theme being edited in the browser (undo/redo), shows
 * it in a same-origin iframe rendered by POST /frame, and saves it as the
 * draft. Publishing copies the draft live and records it in the history.
 * Every theme from the browser goes through normalizeTheme before it is
 * rendered or stored. Custom CSS can only be changed by the owner.
 */
const r = new Hono<AppEnv>();

const isOwner = (c: Context<AppEnv>) => c.var.admin?.role === 'owner';

/** What each previewable template can show: the list the editor offers and the path for one pick (the first when none is chosen). */
async function previewItems(c: Context<AppEnv>, page: string): Promise<{ value: string; label: string; path: string }[]> {
  if (page === 'product') return (await loadProducts(c.env.DB, { status: 'active' })).map((p) => ({ value: p.slug, label: p.name, path: `/shop/${p.slug}` }));
  if (page === 'blog') return (await loadBlogs(c.env.DB)).map((b) => ({ value: b.handle, label: b.title, path: `/blogs/${b.handle}` }));
  if (page === 'collection') return (await loadCollections(c.env.DB, { status: 'active' })).map((x) => ({ value: x.handle, label: x.title, path: `/collections/${x.handle}` }));
  // 'page' is the default page template; 'page-<id>' a custom one. Both show a visible page, with the template forced.
  if (page === 'page' || /^page-[a-z0-9-]{1,24}$/.test(page)) {
    const tpl = page === 'page' ? 'default' : page.slice(5);
    return (await loadPages(c.env.DB, { published: true })).map((pg) => ({ value: pg.handle, label: pg.title, path: `/pages/${pg.handle}?template=${tpl}` }));
  }
  return [];
}

async function previewPath(c: Context<AppEnv>, page: string, item = ''): Promise<string> {
  const items = await previewItems(c, page);
  if (items.length) return (items.find((i) => i.value === item) ?? items[0]).path;
  if (page === 'product') return '/shop';
  if (page === 'blog') return '/';
  if (page === 'collection') return '/collections';
  if (page === 'page' || /^page-[a-z0-9-]{1,24}$/.test(page)) return '/';
  return PREVIEW_PAGES[page] ?? '/';
}

/** Custom CSS and the code of Custom HTML sections are owner-only: a staff save keeps what is stored (see keepOwnerOnly). */
async function guardCss(c: Context<AppEnv>, theme: Theme): Promise<Theme> {
  if (isOwner(c)) return theme;
  return keepOwnerOnly(theme, (await loadDraft(c.env.DB, c.var.settings)).theme);
}

async function readJson(c: Context<AppEnv>): Promise<unknown | null> {
  const len = Number(c.req.header('content-length') ?? NaN);
  if (!Number.isFinite(len) || len > LIMITS.json + 50_000) return null;
  try { return await c.req.json(); } catch { return null; }
}

// ── Themes page ─────────────────────────────────────────────────────────
r.get('/', async (c) => {
  const [draft, history, kept] = await Promise.all([loadDraft(c.env.DB, c.var.settings), listHistory(c.env.DB), listKept(c.env.DB)]);
  return render(c, 'Themes', 'theme', (
    <div class="page">
      <PageHeader title="Themes" sub="How your storefront looks: logo, colors, fonts, header, footer and home page.">
        <TranslateButton c={c} entity="theme" id="text" />
        <a class="btn" href="/admin/theme/view-store" target="_blank" rel="noopener"><Icon name="ext" />View store</a>
      </PageHeader>
      {c.var.settings.storefront_lock ? (
        <Banner tone="info" title="Your online store is password protected.">Visitors see only the password page. <a href="/admin/theme/preferences">Change in Preferences</a></Banner>
      ) : null}
      <div class="card theme-card">
        <div class="theme-thumb" aria-hidden="true"><iframe src="/admin/theme/frame?page=home&amp;live=1" tabindex={-1} loading="lazy" title="Live store"></iframe></div>
        <div class="theme-meta">
          <div class="hstack"><h2 class="m-0">{c.var.settings.store_name}</h2><span class="badge b-ok">Live</span>{draft.hasDraft ? <span class="badge b-warn">Unpublished changes</span> : null}</div>
          <p class="muted" style="margin:6px 0 14px">
            {draft.liveAt ? <>Published {relTime(draft.liveAt)}.</> : <>Using the default theme.</>}
            {draft.hasDraft && draft.updatedAt ? <> Draft saved {relTime(draft.updatedAt)}{draft.updatedBy ? ` by ${draft.updatedBy}` : ''}.</> : null}
          </p>
          <div class="hstack">
            <a class="btn btn-primary" href="/admin/theme/editor">Customize</a>
            {draft.hasDraft ? (
              <>
                <a class="btn" href="/admin/theme/frame?page=home" target="_blank" rel="noopener">Preview draft</a>
                <form method="post" action="/admin/theme/publish" class="inline" data-confirm="Publish the draft? Your live store changes right away."><button class="btn" type="submit">Publish draft</button></form>
                <form method="post" action="/admin/theme/discard" class="inline" data-confirm="Discard the unpublished changes?"><button class="btn btn-plain" type="submit">Discard draft</button></form>
              </>
            ) : null}
          </div>
        </div>
      </div>
      <section class="card mt-16" aria-labelledby="lib-h">
        <div class="card-h"><h2 id="lib-h">Theme library</h2><span class="muted">Load a complete theme into your draft, then edit and publish it.</span></div>
        <div class="preset-grid">
          {themeLibrary().map((p) => (
            <form method="post" action={`/admin/theme/presets/${p.id}`} class="preset" data-confirm={`Replace your draft with “${p.name}”? Your live store does not change until you publish.`}>
              <b>{p.name}</b>
              <p class="muted">{p.about}</p>
              {p.pages.length && mayAddPages(c) ? (
                <>
                  <label class="check"><input type="checkbox" name="pages" value="1" checked /> Also create its pages ({p.pages.map((x) => x.label).join(', ')}) if they don't exist yet</label>
                  <label class="check"><input type="checkbox" name="replace_pages" value="1" /> Replace the text of those pages if they already exist <span class="muted">(changes them on the live store now; your other pages are not touched)</span></label>
                </>
              ) : null}
              <button class="btn" type="submit">Load into draft</button>
            </form>
          ))}
        </div>
      </section>
      <KeptThemes kept={kept} directory={!!directoryUrl(c.env)} />
      <div class="card card-flush mt-16">
        <div class="card-h" style="padding:16px 16px 12px"><h2>Version history</h2><span class="muted">Each publish is kept; restore one into the draft, then publish it.</span></div>
        {history.length ? (
          <table class="tbl">
            <thead><tr><th>Published</th><th>By</th><th></th></tr></thead>
            <tbody>
              {history.map((h, i) => (
                <tr>
                  <td title={fmtDate(h.published_at)}>{relTime(h.published_at)}{i === 0 ? <span class="badge b-ok" style="margin-left:8px">Live</span> : null}</td>
                  <td class="muted">{h.published_by ?? '—'}</td>
                  <td class="num">{i === 0 ? null : (
                    <form method="post" action={`/admin/theme/restore/${h.id}`} class="inline" data-confirm="Replace the current draft with this version?"><button class="btn btn-plain" type="submit">Restore to draft</button></form>
                  )}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <div class="empty"><b>Nothing published yet</b>Your first publish starts the history.</div>}
      </div>
      <style>{raw('.theme-card{display:grid;grid-template-columns:minmax(0,320px) 1fr;gap:20px;align-items:center}.theme-thumb{aspect-ratio:16/10;border:1px solid var(--border);border-radius:10px;overflow:hidden;position:relative;background:var(--bg-2)}.theme-thumb iframe{position:absolute;top:0;left:0;width:1280px;height:800px;border:0;transform:scale(.25);transform-origin:0 0;pointer-events:none}@media(max-width:820px){.theme-card{grid-template-columns:1fr}}.preset-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:12px}.preset{display:flex;flex-direction:column;align-items:flex-start;gap:8px;padding:16px;border:1px solid var(--border);border-radius:10px}.preset p{margin:0}.preset .btn{margin-top:auto}')}</style>
    </div>
  ));
});

/**
 * Loads a theme from the library into the draft (publish makes it live). With
 * "pages", also creates the pages its menus link to; existing pages with the
 * same address are left alone unless "replace_pages" is ticked too, which
 * rewrites their title, text, description and template (pages have no draft,
 * so that change is live at once). Both take the permission for pages.
 */
r.post('/presets/:id', async (c) => {
  const preset = themeLibrary().find((p) => p.id === c.req.param('id'));
  if (!preset) return c.notFound();
  const f = await c.req.parseBody();
  let built;
  try { built = preset.build(c.var.settings); } catch (e) {
    console.error('theme preset failed to build', preset.id, e instanceof Error ? e.message : e);
    flash(c, 'err', `${preset.name} could not be loaded. Your draft is unchanged.`);
    return c.redirect('/admin/theme', 303);
  }
  await saveDraft(c.env.DB, c.var.settings, built, who(c));
  let made = 0, replaced = 0;
  if (f.pages && preset.pages.length && mayAddPages(c)) {
    ({ made, replaced } = await addPages(c.env.DB, preset.pages, !!f.replace_pages));
  }
  const pageNote = pagesNote(made, replaced);
  await logActivity(c, `theme preset loaded into the draft: ${preset.name}${pageNote ? ` (${pageNote})` : ''}`);
  flash(c, 'ok', `${preset.name} is in your draft${pageNote ? `, and ${pageNote}` : ''}. Customize it, then publish.`, { cta: { label: 'Customize', href: '/admin/theme/editor' } });
  return c.redirect('/admin/theme', 303);
});

// ── Online store → Preferences: password protection ───────────────────────
r.get('/preferences', async (c) => {
  const s = c.var.settings;
  const hasPassword = !!(await storefrontPassword(c.env.DB));
  const langs = shopLanguages(s);
  return render(c, 'Preferences', 'preferences', (
    <div class="page">
      <PageHeader title="Preferences" sub="Settings for your online store." />
      <form method="post" action="/admin/theme/preferences">
        <Annotated id="pw-protect" title="Password protection" about="Keep the store hidden while you build it. Visitors see a password page with your message and an email sign-up; anyone with the password can look around. Staff open the store from the admin without it. Search engines are asked not to index it.">
          <div class="card">
            <label class="check"><input type="checkbox" name="storefront_lock" value="1" checked={!!s.storefront_lock} /> Restrict access to visitors with the password</label>
            <div class="field mt-16">
              <label for="sf-pw">Password</label>
              <input id="sf-pw" type="text" name="storefront_password" value="" placeholder={hasPassword ? 'A password is set. Type a new one to change it.' : ''} maxlength={PASSWORD_MAX} autocomplete="off" spellcheck={false} />
              <span class="hint">Share it with the people who should see the store before it opens. It is stored scrambled, so it can't be shown here again: keep a note of it. Changing it asks everyone to enter the new one.</span>
            </div>
            <div class="field">
              <label for="sf-msg">Message for your visitors</label>
              <textarea id="sf-msg" name="storefront_message" rows={3} maxlength={MESSAGE_MAX} placeholder="We’re getting ready. Sign up to hear when we open.">{s.storefront_message}</textarea>
              <span class="hint">Shown on the password page. Leave it empty for the default. Sign-ups there are tagged “password-page” in Email → Subscribers. The page’s layout is edited in <a href="/admin/theme/editor?page=password">Customize → Password page</a>.</span>
            </div>
            <div class="row" style="gap:8px"><button class="btn btn-primary" type="submit">Save</button>{s.storefront_lock ? <a class="btn" href="/password" target="_blank" rel="noopener">See the password page</a> : null}</div>
          </div>
        </Annotated>
      </form>
      <form method="post" action="/admin/theme/preferences/caching">
        <Annotated id="page-caching" title="Page caching" about="Serve public pages faster by keeping a copy for a short time. Only pages any visitor sees the same way are kept: home, shop, collections, products, pages, blog posts and policies, for visitors who are not signed in. Carts, checkout, accounts, orders, search and the admin are never kept. Every change you save in the admin, and every order, shows at once.">
          <div class="card">
            <label class="check"><input type="checkbox" name="html_cache" value="1" checked={!!s.html_cache} /> Keep a short-lived copy of public pages</label>
            <div class="field mt-16">
              <label for="hc-ttl">Keep each copy for (seconds)</label>
              <input id="hc-ttl" type="number" name="html_cache_ttl" value={String(htmlCacheTtl(s.html_cache_ttl))} min={HTML_CACHE_TTL.min} max={HTML_CACHE_TTL.max} step={1} required />
              <span class="hint">{HTML_CACHE_TTL.min} to {HTML_CACHE_TTL.max}; {HTML_CACHE_TTL.default} is a good start. Pages with BTC prices are kept only while the BTC rate is fresh. While the store is password protected nothing is kept.</span>
            </div>
            <button class="btn btn-primary" type="submit">Save</button>
          </div>
        </Annotated>
      </form>
      <form method="post" action="/admin/theme/preferences/languages">
        <Annotated id="languages" title="Languages" about="Sell in more than one language. The default language keeps your current addresses; each other language gets its own, like /fr/shop, with links between them for search engines and a switcher for shoppers. Shop text that Bitpify writes (buttons, cart, checkout) comes translated. Translate your own products, with their options and add-ons, collections, pages, blog and policies with the Translate button on each one's page, and the text of your theme and menus on its own page.">
          <div class="card">
            <div class="field">
              <label for="lang-default">Default language</label>
              <select id="lang-default" name="default_language">
                {AVAILABLE.map((l) => <option value={l} selected={l === langs.def}>{LANGUAGES[l].name}</option>)}
              </select>
            </div>
            <fieldset class="field"><legend>Also sell in</legend>
              {AVAILABLE.map((l) => <label class="check"><input type="checkbox" name="languages" value={l} checked={langs.others.includes(l)} /> {LANGUAGES[l].name} <span class="muted">/{l}/</span>{REVIEWED.includes(l) ? null : <span class="muted"> · beta: drafted by Claude, not yet checked by a native speaker</span>}</label>)}
            </fieldset>
            <label class="check"><input type="checkbox" name="language_switcher" value="1" checked={!!s.language_switcher} /> Show a language switcher at the bottom of every page</label>
            <label class="check"><input type="checkbox" name="machine_translation_approval" value="1" checked={!!s.machine_translation_approval} /> Show machine translations only after someone approves them</label>
            {langs.others.length ? <span class="hint">Headings, buttons, menus and the store description: <a href="/admin/theme/text/translate">Translate theme text</a>.</span> : null}
            {langs.others.length && c.var.admin?.role === 'owner' ? <span class="hint">Machine drafts: <a href="/admin/theme/translate">Translate missing text</a> (needs a Google Cloud Translation API key).</span> : null}
            <span class="hint">The default language is never listed twice. Turning a language off makes its addresses answer “not found”.</span>
            <div class="mt-16"><button class="btn btn-primary" type="submit">Save</button></div>
          </div>
        </Annotated>
      </form>
      <form method="post" action="/admin/theme/preferences/agents">
        <Annotated id="ai-agents" title="AI shopping agents" about="Let AI shopping assistants find your products and prepare orders through the Universal Commerce Protocol (UCP). They see what any visitor sees: active products, prices in your store currency and whether each one is in stock. They never place an order or pay. The buyer does, on your own checkout.">
          <div class="card">
            <label class="check"><input type="checkbox" name="ucp_catalog" value="1" checked={!!s.ucp_catalog} /> Answer catalog requests from AI shopping agents</label>
            <span class="hint">Agents find it at <code>/.well-known/ucp</code>. Products priced in BTC are shown in your store currency at the current rate, and left out while there is no rate. While the store is password protected, agents get nothing.</span>
            <label class="check mt-16"><input type="checkbox" name="ucp_checkout" value="1" checked={!!s.ucp_checkout} /> Let them prepare an order for the buyer</label>
            <span class="hint">The assistant fills the cart, the delivery address and the delivery option, and gives the buyer a link. The buyer checks everything on your checkout, sends the order and pays there. What the assistant typed is kept sealed for a day at most, and erased when the order is sent from that link. Needs the first tick too.</span>
            <div class="mt-16"><button class="btn btn-primary" type="submit">Save</button></div>
          </div>
        </Annotated>
      </form>
      <form method="post" action="/admin/theme/preferences/storefront-api">
        <Annotated id="storefront-api" title="Storefront API" about="For a shop front you or your developer builds yourself: another website, an app, a kiosk. It reads your products, collections, pages and blog from here, keeps a cart, and sends the buyer to your checkout with it. You keep one admin, one stock and one checkout.">
          <div class="card">
            <label class="check"><input type="checkbox" name="storefront_api" value="1" checked={!!s.storefront_api} /> Answer requests from other shop fronts</label>
            <span class="hint">Address: <code>{SHOP_URL}{STOREFRONT_API}</code>. It gives what any visitor of your shop sees, and also published content entries of types without pages of their own. No orders, no buyers, no drafts. While the store is password protected it answers “not found”.</span>
            <div class="field mt-16">
              <label for="storefront-origins">Websites that may use it</label>
              <textarea id="storefront-origins" name="storefront_origins" rows={3} placeholder="https://www.example.com" spellcheck={false}>{s.storefront_origins}</textarea>
              <span class="hint">One address per line, without a path. Buyers can only be sent back to a page on one of these. While you build, <code>http://localhost:3000</code> works too. Leave it empty if only a server reads from here.</span>
            </div>
            <div class="mt-16"><button class="btn btn-primary" type="submit">Save</button></div>
          </div>
        </Annotated>
      </form>
      <form method="post" action="/admin/theme/preferences/feed">
        <Annotated id="product-feed" title="Product feed" about="A list of your products that shopping comparison services can read, in the common RSS 2.0 product feed format. It holds what any visitor sees: active products with a picture, their prices in your store currency and whether they are in stock. Some shopping services require at least one conventional payment method and may reject a Bitcoin-only shop, so acceptance is not guaranteed.">
          <div class="card">
            <label class="check"><input type="checkbox" name="product_feed" value="1" checked={!!s.product_feed} /> Publish a product feed</label>
            <span class="hint">Address to give the service: <code>{SHOP_URL}{FEED_PATH}</code>. Left out: products without a picture, pay-what-you-want products, gift cards, and BTC-priced products while there is no rate. While the store is password protected, the address answers “not found”.</span>
            <div class="mt-16"><button class="btn btn-primary" type="submit">Save</button></div>
          </div>
        </Annotated>
      </form>
    </div>
  ));
});

r.post('/preferences/languages', async (c) => {
  const body = await c.req.parseBody({ all: true });
  const list = ([] as unknown[]).concat(body.languages ?? []).map(String);
  const next = shopLanguages({ default_language: String(body.default_language ?? ''), languages: list.join(',') });
  const before = shopLanguages(c.var.settings);
  const approval = body.machine_translation_approval === '1' ? 1 : 0;
  await saveSettings(c.env.DB, { default_language: next.def, languages: next.others.join(','), language_switcher: body.language_switcher === '1' ? 1 : 0, machine_translation_approval: approval });
  if (approval !== (c.var.settings.machine_translation_approval ? 1 : 0)) await logActivity(c, `Online store: machine translations ${approval ? 'need approval' : 'show at once'}`);
  const names = (l: { def: Lang; others: Lang[] }) => [l.def, ...l.others].map((x) => LANGUAGES[x].name).join(', ');
  if (names(before) !== names(next)) await logActivity(c, `Online store: languages ${names(next)} (default ${LANGUAGES[next.def].name})`);
  flash(c, 'ok', next.others.length ? `Saved. The shop is in ${names(next)}.` : `Saved. The shop is in ${LANGUAGES[next.def].name} only.`);
  return c.redirect('/admin/theme/preferences#languages', 303);
});

r.post('/preferences/storefront-api', async (c) => {
  const body = await c.req.parseBody(), before = c.var.settings, on = body.storefront_api === '1' ? 1 : 0;
  const read = parseOrigins(String(body.storefront_origins ?? '').slice(0, 5000));
  if (!read.ok) {
    flash(c, 'err', `Nothing was saved. This is not the address of a website: ${read.bad}. Write it like https://www.example.com, with no path after it.`);
    return c.redirect('/admin/theme/preferences#storefront-api', 303);
  }
  const origins = read.origins.join('\n');
  await saveSettings(c.env.DB, { storefront_api: on, storefront_origins: origins });
  if (!!before.storefront_api !== !!on) await logActivity(c, `Online store: Storefront API ${on ? 'turned on' : 'turned off'}`);
  if (before.storefront_origins !== origins) await logActivity(c, `Online store: Storefront API websites: ${read.origins.join(', ') || 'none'}`);
  flash(c, 'ok', on ? 'Saved. Your shop answers other shop fronts.' : 'Saved. The Storefront API is turned off.');
  return c.redirect('/admin/theme/preferences#storefront-api', 303);
});

r.post('/preferences/feed', async (c) => {
  const body = await c.req.parseBody();
  const on = body.product_feed === '1' ? 1 : 0;
  const before = c.var.settings;
  await saveSettings(c.env.DB, { product_feed: on });
  if (!!before.product_feed !== !!on) await logActivity(c, `Online store: product feed ${on ? 'turned on' : 'turned off'}`);
  flash(c, 'ok', on ? 'Saved. The product feed is published.' : 'Saved. The product feed is turned off.');
  return c.redirect('/admin/theme/preferences#product-feed', 303);
});

r.post('/preferences/agents', async (c) => {
  const body = await c.req.parseBody();
  const on = body.ucp_catalog === '1' ? 1 : 0;
  const before = c.var.settings, orders = on && body.ucp_checkout === '1' ? 1 : 0;
  await saveSettings(c.env.DB, { ucp_catalog: on, ucp_checkout: orders });
  if (!!before.ucp_catalog !== !!on) await logActivity(c, `Online store: AI shopping agents ${on ? 'turned on' : 'turned off'}`);
  if (!!before.ucp_checkout !== !!orders) await logActivity(c, `Online store: orders prepared by AI assistants ${orders ? 'turned on' : 'turned off'}`);
  flash(c, 'ok', on ? `Saved. AI shopping agents can read your catalog${orders ? ' and prepare orders' : ''}.` : 'Saved. AI shopping agents are turned off.');
  return c.redirect('/admin/theme/preferences#ai-agents', 303);
});

r.post('/preferences/caching', async (c) => {
  const body = await c.req.parseBody();
  const on = body.html_cache === '1' ? 1 : 0;
  const raw = typeof body.html_cache_ttl === 'string' ? body.html_cache_ttl.trim() : '';
  const ttl = Number(raw);
  if (!/^\d{1,4}$/.test(raw) || ttl < HTML_CACHE_TTL.min || ttl > HTML_CACHE_TTL.max) {
    flash(c, 'err', `Enter a number of seconds from ${HTML_CACHE_TTL.min} to ${HTML_CACHE_TTL.max}.`, { field: 'html_cache_ttl' });
    return c.redirect('/admin/theme/preferences#page-caching', 303);
  }
  const before = c.var.settings;
  await saveSettings(c.env.DB, { html_cache: on, html_cache_ttl: ttl });
  const what = [
    !!before.html_cache !== !!on ? (on ? 'page caching turned on' : 'page caching turned off') : null,
    htmlCacheTtl(before.html_cache_ttl) !== ttl ? `page cache time set to ${ttl} s` : null,
  ].filter(Boolean).join(', ');
  if (what) await logActivity(c, `Online store: ${what}`);
  flash(c, 'ok', on ? `Saved. Public pages are kept for up to ${ttl} seconds.` : 'Saved. Page caching is off.');
  return c.redirect('/admin/theme/preferences#page-caching', 303);
});

r.post('/preferences', async (c) => {
  const body = await c.req.parseBody();
  const lock = body.storefront_lock === '1' ? 1 : 0;
  const password = typeof body.storefront_password === 'string' ? body.storefront_password.trim() : '';
  const message = typeof body.storefront_message === 'string' ? body.storefront_message.replace(/\r\n?/g, '\n').trim().slice(0, MESSAGE_MAX) : '';
  const oldPassword = await storefrontPassword(c.env.DB);
  // The field is always shown empty (the password is stored hashed): left empty, the saved password stays.
  const bad = password || (lock && !oldPassword) ? checkStorefrontPassword(password) : null;
  if (bad) { flash(c, 'err', bad, { field: 'storefront_password' }); return c.redirect('/admin/theme/preferences', 303); }
  const before = c.var.settings.storefront_lock;
  // Typing the same password again changes nothing, so visitors who entered it stay in.
  const changed = !!password && !(await passwordMatches(password, oldPassword, c.env.PASSWORD_PEPPER));
  await saveSettings(c.env.DB, { storefront_lock: lock, storefront_message: message });
  if (changed) await saveStorefrontPassword(c.env.DB, password, c.env.PASSWORD_PEPPER);
  const what = [
    before !== lock ? (lock ? 'password protection turned on' : 'password protection turned off') : null,
    changed ? 'store password changed' : null,
    message !== c.var.settings.storefront_message ? 'password page message changed' : null,
  ].filter(Boolean).join(', ');
  if (what) await logActivity(c, `Online store: ${what}`);
  flash(c, 'ok', lock ? 'Saved. Your store is password protected.' : 'Saved. Your store is open to everyone.');
  return c.redirect('/admin/theme/preferences', 303);
});

/** "View store" for staff: lets this browser past the password page, then opens the store. */
r.get('/view-store', async (c) => {
  if (c.var.settings.storefront_lock) {
    const password = await storefrontPassword(c.env.DB);
    if (password) await grantStorefrontPass(c, password);
  }
  return c.redirect('/', 302);
});

r.post('/publish', async (c) => {
  const ok = await publishDraft(c.env.DB, c.var.settings, who(c));
  if (ok) await logActivity(c, `theme published`);
  if (c.req.header('accept')?.includes('application/json')) return c.json({ ok });
  flash(c, ok ? 'ok' : 'err', ok ? 'Theme published.' : 'There is no draft to publish.');
  return c.redirect('/admin/theme', 303);
});

r.post('/discard', async (c) => {
  await discardDraft(c.env.DB);
  if (c.req.header('accept')?.includes('application/json')) return c.json({ ok: true });
  flash(c, 'ok', 'Draft discarded.');
  return c.redirect('/admin/theme', 303);
});

r.post('/restore/:id{[0-9]+}', async (c) => {
  const theme = await restoreToDraft(c.env.DB, c.var.settings, Number(c.req.param('id')), who(c));
  if (c.req.header('accept')?.includes('application/json')) return theme ? c.json({ theme }) : c.json({ error: 'not_found' }, 404);
  flash(c, theme ? 'ok' : 'err', theme ? 'Version restored into the draft. Publish it to make it live.' : 'That version no longer exists.');
  return c.redirect('/admin/theme', 303);
});

r.get('/preview-items', async (c) => {
  const items = await previewItems(c, c.req.query('page') ?? '');
  return c.json({ items: items.slice(0, 100).map(({ value, label }) => ({ value, label })) });
});

r.get('/history', async (c) => c.json({ history: await listHistory(c.env.DB) }));

// ── Preview ─────────────────────────────────────────────────────────────
r.get('/frame', async (c) => {
  const page = c.req.query('page') ?? 'home';
  // A theme of the library, before it is loaded. Its custom code stays out: the owner hasn't read it yet.
  if (c.req.query('kept')) {
    const kept = await getKept(c.env.DB, c.var.settings, Number(c.req.query('kept')) || 0);
    return kept ? renderPreview(c.req.raw, await previewPath(c, page), withoutCode(kept.theme), c.env, c.executionCtx) : c.notFound();
  }
  const theme = c.req.query('live') ? await loadLiveTheme(c.env.DB, c.var.settings) : (await loadDraft(c.env.DB, c.var.settings)).theme;
  return renderPreview(c.req.raw, await previewPath(c, page, c.req.query('item') ?? ''), theme, c.env, c.executionCtx);
});

r.post('/frame', async (c) => {
  const body = await readJson(c);
  if (!body) return c.json({ error: 'invalid' }, 400);
  const theme = normalizeTheme(body, baseTheme(c.var.settings));
  return renderPreview(c.req.raw, await previewPath(c, c.req.query('page') ?? 'home', c.req.query('item') ?? ''), theme, c.env, c.executionCtx);
});

// ── Save ────────────────────────────────────────────────────────────────
r.post('/draft', async (c) => {
  const body = await readJson(c);
  if (!body) return c.json({ error: 'invalid', message: 'The theme could not be read.' }, 400);
  try {
    const normalized = await guardCss(c, normalizeTheme(body, baseTheme(c.var.settings)));
    const theme = await saveDraft(c.env.DB, c.var.settings, normalized, who(c));
    return c.json({ theme, savedAt: Date.now() });
  } catch (e) {
    if (e instanceof RangeError) return c.json({ error: 'too_large', message: 'The theme is too large to save. Remove some sections or text.' }, 413);
    throw e;
  }
});

// ── Assets (images and fonts) ───────────────────────────────────────────
r.get('/assets', async (c) => c.json({ images: await listThemeImages(c.env) }));

r.post('/assets', async (c) => {
  const len = Number(c.req.header('content-length') ?? NaN);
  if (!Number.isFinite(len) || len > MAX_UPLOAD_BYTES) return c.json({ error: 'Upload one file of up to 8 MB.' }, 413);
  const body = await c.req.parseBody();
  const file = body.file;
  if (!(file instanceof File) || !file.size) return c.json({ error: 'Choose a file.' }, 400);
  if (body.kind === 'font') {
    const res = await storeFont(c.env, file);
    if ('error' in res) return c.json(res, 400);
    const name = file.name.replace(/\.woff2$/i, '').replace(/[^\p{L}\p{N} _-]/gu, '').slice(0, 40) || 'Custom font';
    await logActivity(c, `theme font uploaded`);
    return c.json({ font: { id: `custom-${res.ref.slice(12, 28)}`, name, ref: res.ref } });
  }
  const res = await storeImage(c.env, 'theme', file);
  if ('error' in res) return c.json(res, 400);
  return c.json({ ref: res.ref, url: productImageUrl(res.ref) });
});

// ── Editor ──────────────────────────────────────────────────────────────
r.get('/editor', async (c) => {
  const [draft, products, images, collections, blogs, pages, policies, fieldDefs, contentTypes, entries] = await Promise.all([
    loadDraft(c.env.DB, c.var.settings),
    loadProducts(c.env.DB),
    listThemeImages(c.env),
    loadCollections(c.env.DB),
    loadBlogs(c.env.DB),
    loadPages(c.env.DB, { published: true }),
    publishedPolicies(c.env.DB),
    loadFieldDefs(c.env.DB),
    loadTypes(c.env.DB),
    linkedEntries(c.env.DB),
  ]);
  const data = {
    theme: draft.theme,
    hasDraft: draft.hasDraft,
    schema: editorSchema(),
    products: products.map((p) => ({ slug: p.slug, name: p.name, status: p.status, image: p.image ? productImageUrl(p.image) : '', images: p.images })),
    images,
    collections: collections.map((x) => ({ handle: x.handle, title: x.title, status: x.status })),
    blogs: blogs.map((b) => ({ handle: b.handle, title: b.title })),
    customFields: fieldDefs.map((d) => ({ value: `${d.resource}:${d.key}`, label: `${d.resource === 'product' ? 'Product' : 'Collection'}: ${d.label}` })),
    contentTypes: contentTypes.map((x) => ({ value: x.handle, label: x.name })),
    /** Suggestions for link fields. */
    links: [
      { label: 'Home', url: '/' }, { label: 'All products', url: '/shop' }, { label: 'Collections', url: '/collections' },
      { label: 'Paying with Bitcoin', url: PAY_INFO_PATH }, { label: 'Account', url: '/account' }, { label: 'Cart', url: '/shop/cart' },
      ...pages.map((p) => ({ label: `Page: ${p.title}`, url: `/pages/${p.handle}` })),
      ...blogs.map((b) => ({ label: `Blog: ${b.title}`, url: `/blogs/${b.handle}` })),
      ...policies.map((p) => ({ label: `Policy: ${p.title}`, url: `/policies/${p.path}` })),
      ...contentTypes.filter((x) => x.pages).map((x) => ({ label: `Content: ${x.name}`, url: typePath(x.handle) })),
      ...entries.map((e) => ({ label: `${contentTypes.find((x) => x.handle === e.type)?.name ?? e.type}: ${e.title}`, url: entryPath(e.type, e.handle) })),
      ...collections.map((x) => ({ label: `Collection: ${x.title}`, url: `/collections/${x.handle}` })),
      ...products.filter((p) => p.status === 'active').map((p) => ({ label: `Product: ${p.name}`, url: `/shop/${p.slug}` })),
    ],
    owner: isOwner(c),
    uploads: mediaConfigured(c.env),
    storeName: c.var.settings.store_name,
    pages: [['home', 'Home page'], ['shop', 'All products'], ['collections', 'Collections'], ['collection', 'Collection page'], ['product', 'Product page'], ['page', 'Page'], ['cart', 'Cart'], ['blog', 'Blog'], ['pay', 'Paying with Bitcoin'], ['password', 'Password page']],
  };
  const json = JSON.stringify(data).replace(/</g, '\\u003c');
  return c.html(
    <>
      {raw('<!DOCTYPE html>')}
      <html lang="en">
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width,initial-scale=1" />
          <meta name="robots" content="noindex" />
          <title>{`Customize theme · ${c.var.settings.store_name}`}</title>
          <link rel="icon" href={BITPIFY_FAVICON} />
          <style>{raw(EDITOR_CSS)}</style>
          <script type="application/json" id="editor-data">{raw(json)}</script>
          <script src="/js/theme-editor.js" defer></script>
        </head>
        <body>
          <div id="te" class="te"><p class="te-loading">Loading the theme editor…</p></div>
          <noscript>The theme editor needs JavaScript.</noscript>
        </body>
      </html>
    </>,
  );
});

export default r;
