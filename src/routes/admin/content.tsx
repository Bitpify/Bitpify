// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import type { Context } from 'hono';
import { raw } from 'hono/html';
import type { AppEnv } from '../../types';
import { flash } from '../../lib/auth';
import { isValidSlug, productImageUrl, IMAGE_REF_RE } from '../../core/catalog';
import {
  getArticle, getBlog, getPage, isLive, loadArticles, loadBlogs, loadPages, loadPolicies, policyTemplate, POLICIES, RESERVED_HANDLES, toArticle,
  type Article, type PolicyKind,
} from '../../core/content';
import { renderMarkdown } from '../../core/markdown';
import { mediaConfigured, storeImage, MAX_UPLOAD_BYTES } from '../../lib/media';
import { retentionPolicy } from '../../core/retentionPolicy';
import { fmtDate, fromTzInput, slugify, str, toTzInput, SHOP_TZ } from '../../lib/util';
import { paymentPolicy } from '../../core/paymentPolicy';
import { Icon, PageHeader, Annotated } from '../../views/ui';
import type { PageTemplate } from '../../theme/schema';
import { loadDraft } from '../../theme/store';
import { render, who, logActivity } from './common';
import { TranslateButton } from './translations';

/**
 * Online store → Pages and Blog posts, and Settings → Policies.
 * Bodies are Markdown; core/markdown.ts renders a safe subset.
 */

const MAX_BODY = 100_000;
const validHandle = (h: string) => isValidSlug(h) && !RESERVED_HANDLES.has(h);

// ── Markdown editor ─────────────────────────────────────────────────────
/** Textarea with a small toolbar, image upload and a server-rendered preview. */
export const MarkdownField = ({ name, value, label, rows = 16, uploads }: { name: string; value: string; label: string; rows?: number; uploads: boolean }) => (
  <div class="field md-field" data-md>
    <div class="spread"><label for={`md-${name}`}>{label}</label>
      <div class="hstack md-tabs" role="tablist"><button type="button" class="btn btn-plain on" data-md-tab="write">Write</button><button type="button" class="btn btn-plain" data-md-tab="preview">Preview</button></div>
    </div>
    <div class="md-bar" role="toolbar" aria-label="Formatting">
      <button type="button" class="btn btn-plain" data-md-wrap="**" title="Bold"><b>B</b></button>
      <button type="button" class="btn btn-plain" data-md-wrap="*" title="Italic"><i>I</i></button>
      <button type="button" class="btn btn-plain" data-md-line="## " title="Heading">H</button>
      <button type="button" class="btn btn-plain" data-md-line="- " title="Bulleted list">•</button>
      <button type="button" class="btn btn-plain" data-md-line="1. " title="Numbered list">1.</button>
      <button type="button" class="btn btn-plain" data-md-line="> " title="Quote">❝</button>
      <button type="button" class="btn btn-plain" data-md-link title="Link">Link</button>
      {uploads ? <label class="btn btn-plain" title="Insert an image">Image<input type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/avif" data-md-image hidden /></label> : null}
    </div>
    <textarea id={`md-${name}`} name={name} rows={rows} maxlength={MAX_BODY} class="mono-ish">{value}</textarea>
    <div class="md-preview prose" hidden></div>
    <span class="hint"># Heading, **bold**, *italic*, - list, 1. list, &gt; quote, [text](/link). Images must be uploaded here. No HTML.</span>
  </div>
);

/** The editor's script lives in public/js/admin.js (no inline scripts: CSP). */
export const MarkdownScript = () => null;

/** POST /admin/content/preview {body} → {html}: the same renderer the store uses. */
export const contentApi = new Hono<AppEnv>();
contentApi.post('/preview', async (c) => {
  const b = (await c.req.json().catch(() => null)) as { body?: unknown } | null;
  const body = typeof b?.body === 'string' ? b.body.slice(0, MAX_BODY) : '';
  return c.json({ html: renderMarkdown(body) });
});

const SeoCard = ({ title, description, prefix }: { title: string; description: string; prefix: string }) => (
  <div class="card">
    <h2 class="mb-12">Search engine listing</h2>
    <div class="field"><label for={`${prefix}-seo-t`}>Page title</label><input id={`${prefix}-seo-t`} type="text" name="seo_title" value={title} maxlength={70} placeholder="Defaults to the title" /></div>
    <div class="field"><label for={`${prefix}-seo-d`}>Meta description</label><textarea id={`${prefix}-seo-d`} name="seo_description" rows={2} maxlength={320} placeholder="Defaults to the start of the text">{description}</textarea></div>
  </div>
);

// ── Pages ───────────────────────────────────────────────────────────────
export const pagesAdmin = new Hono<AppEnv>();

type PageForm = { title: string; handle: string; body: string; status: string; seoTitle: string; seoDescription: string; template: string };
const readPage = async (c: Context<AppEnv>): Promise<PageForm> => {
  const b = await c.req.parseBody();
  return { title: str(b.title, 200), handle: str(b.handle, 100), body: String(b.body ?? '').replace(/\r\n/g, '\n').slice(0, MAX_BODY), status: str(b.status, 10), seoTitle: str(b.seo_title, 120), seoDescription: str(b.seo_description, 400), template: str(b.template, 24) };
};

const PageFields = ({ f, isNew, uploads, templates }: { f: PageForm; isNew: boolean; uploads: boolean; templates: PageTemplate[] }) => (
  <div class="cols">
    <div>
      <div class="card">
        <div class="field"><label for="p-title">Title</label><input id="p-title" type="text" name="title" value={f.title} required maxlength={120} placeholder="About us, FAQ, Contact…" /></div>
        <MarkdownField name="body" value={f.body} label="Content" uploads={uploads} />
      </div>
      <SeoCard title={f.seoTitle} description={f.seoDescription} prefix="p" />
    </div>
    <div>
      <div class="card">
        <h2 class="mb-12">Visibility</h2>
        <label class="check"><input type="radio" name="status" value="published" checked={f.status !== 'hidden'} /> Visible</label>
        <label class="check"><input type="radio" name="status" value="hidden" checked={f.status === 'hidden'} /> Hidden</label>
      </div>
      {templates.length ? (
        <div class="card">
          <h2 class="mb-12">Template</h2>
          <select name="template" aria-label="Page template">
            <option value="" selected={!f.template}>Default page</option>
            {templates.map((t) => <option value={t.id} selected={f.template === t.id}>{t.name}</option>)}
          </select>
          <span class="hint">Templates are laid out in Online store → Customize → Page.</span>
        </div>
      ) : null}
      <div class="card">
        <h2 class="mb-12">Address</h2>
        {isNew
          ? <div class="field"><label for="p-handle">URL name</label><input id="p-handle" type="text" name="handle" value={f.handle} maxlength={80} placeholder="Filled in from the title" /><span class="hint">/pages/<b>url-name</b>. It can't change later.</span></div>
          : <p class="mono m-0">/pages/{f.handle}</p>}
      </div>
    </div>
  </div>
);

pagesAdmin.get('/', async (c) => {
  const pages = await loadPages(c.env.DB);
  return render(c, 'Pages', 'pages', (
    <div class="page">
      <PageHeader title="Pages" sub="About, FAQ, contact and any other page, at /pages/…. Link them from the theme's menus.">
        <a class="btn btn-primary" href="/admin/pages/new"><Icon name="plus" />Add page</a>
      </PageHeader>
      <div class="card card-flush">
        {pages.length ? (
          <table class="tbl">
            <thead><tr><th>Title</th><th>Visibility</th><th>Updated</th></tr></thead>
            <tbody>{pages.map((p) => (
              <tr class="click" data-href={`/admin/pages/${p.handle}`}>
                <td><a class="strong" href={`/admin/pages/${p.handle}`}>{p.title}</a><div class="subtle mono fs-12">/pages/{p.handle}</div></td>
                <td><span class={`badge ${p.status === 'published' ? 'b-ok' : ''}`}>{p.status === 'published' ? 'Visible' : 'Hidden'}</span></td>
                <td class="muted">{fmtDate(p.updatedAt)}</td>
              </tr>
            ))}</tbody>
          </table>
        ) : <div class="empty"><b>No pages yet</b><a href="/admin/pages/new">Add your first page →</a></div>}
      </div>
    </div>
  ));
});

const pageTemplates = async (c: Context<AppEnv>) => (await loadDraft(c.env.DB, c.var.settings)).theme.pageTemplates;

const NewPageView = async (c: Context<AppEnv>, f: PageForm, error?: string) => {
  const templates = await pageTemplates(c);
  return render(c, 'Add page', 'pages', (
  <form class="page" method="post" action="/admin/pages/new">
    <PageHeader title="Add page" back="/admin/pages" />
    {error ? <div class="flash flash-err" role="alert">{error}</div> : null}
    <PageFields f={f} isNew uploads={mediaConfigured(c.env)} templates={templates} />
    <div class="save-bar"><button class="btn btn-primary" type="submit">Save</button></div>
    <MarkdownScript />
  </form>
));
};

/** Only an id that exists in the theme's page templates is stored; anything else means the default. */
const validTemplate = async (c: Context<AppEnv>, id: string) => ((await pageTemplates(c)).some((t) => t.id === id) ? id : '');

const checkPage = (f: PageForm) => {
  const title = f.title.replace(/\s+/g, ' ').trim();
  if (!title || title.length > 120) return 'Title is required (up to 120 characters).';
  return null;
};

pagesAdmin.get('/new', (c) => NewPageView(c, { title: '', handle: '', body: '', status: 'published', seoTitle: '', seoDescription: '', template: '' }));
pagesAdmin.post('/new', async (c) => {
  const f = await readPage(c);
  const err = checkPage(f);
  if (err) return await NewPageView(c, f, err);
  const handle = (f.handle || slugify(f.title)).trim();
  if (!validHandle(handle)) return await NewPageView(c, f, 'URL name: lowercase letters, digits and single hyphens.');
  const t = Date.now();
  try {
    await c.env.DB.prepare('INSERT INTO pages (handle, title, body, status, seo_title, seo_description, template, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?8, ?7, ?7)')
      .bind(handle, f.title.replace(/\s+/g, ' ').trim(), f.body, f.status === 'hidden' ? 'hidden' : 'published', f.seoTitle, f.seoDescription, t, await validTemplate(c, f.template)).run();
  } catch {
    return await NewPageView(c, f, `A page at /pages/${handle} already exists.`);
  }
  await logActivity(c, `page created: ${handle}`);
  flash(c, 'ok', 'Page saved.');
  return c.redirect(`/admin/pages/${handle}`, 303);
});

pagesAdmin.get('/:handle', async (c) => {
  const p = await getPage(c.env.DB, c.req.param('handle'));
  if (!p) return c.notFound();
  return render(c, p.title, 'pages', (
    <div class="page">
      <PageHeader title={p.title} back="/admin/pages" sub={`/pages/${p.handle}`}>
        {p.status === 'published' ? <a class="btn" href={`/pages/${p.handle}`} target="_blank" rel="noopener"><Icon name="ext" />View</a> : null}
        <TranslateButton c={c} entity="page" id={p.handle} />
      </PageHeader>
      <form method="post" action={`/admin/pages/${p.handle}`}>
        <PageFields f={{ ...p, handle: p.handle }} isNew={false} uploads={mediaConfigured(c.env)} templates={await pageTemplates(c)} />
        <div class="save-bar"><button class="btn btn-primary" type="submit">Save</button></div>
        <MarkdownScript />
      </form>
      <form method="post" action={`/admin/pages/${p.handle}/delete`} data-confirm={`Delete ${p.title}?`} style="margin-top:8px"><button class="btn btn-danger" type="submit">Delete page</button></form>
    </div>
  ));
});

pagesAdmin.post('/:handle', async (c) => {
  const p = await getPage(c.env.DB, c.req.param('handle'));
  if (!p) return c.notFound();
  const f = await readPage(c);
  const err = checkPage(f);
  if (err) { flash(c, 'err', err); return c.redirect(`/admin/pages/${p.handle}`, 303); }
  await c.env.DB.prepare('UPDATE pages SET title = ?1, body = ?2, status = ?3, seo_title = ?4, seo_description = ?5, updated_at = ?6, template = ?8 WHERE handle = ?7')
    .bind(f.title.replace(/\s+/g, ' ').trim(), f.body, f.status === 'hidden' ? 'hidden' : 'published', f.seoTitle, f.seoDescription, Date.now(), p.handle, await validTemplate(c, f.template)).run();
  await logActivity(c, `page edited: ${p.handle}`);
  flash(c, 'ok', 'Saved.');
  return c.redirect(`/admin/pages/${p.handle}`, 303);
});

pagesAdmin.post('/:handle/delete', async (c) => {
  const p = await getPage(c.env.DB, c.req.param('handle'));
  if (!p) return c.notFound();
  await c.env.DB.prepare('DELETE FROM pages WHERE handle = ?1').bind(p.handle).run();
  await logActivity(c, `page deleted: ${p.handle}`);
  flash(c, 'ok', `${p.title} deleted.`);
  return c.redirect('/admin/pages', 303);
});

// ── Blog posts ──────────────────────────────────────────────────────────
export const blogAdmin = new Hono<AppEnv>();

type PostForm = {
  title: string; handle: string; blog: string; body: string; excerpt: string; image: string; author: string; tags: string;
  status: string; publishedAt: string; seoTitle: string; seoDescription: string;
};

const parseTags = (v: string) => [...new Set(v.split(',').map((x) => x.trim().toLowerCase().replace(/\s+/g, ' ')).filter((x) => x && x.length <= 40))].slice(0, 20);

async function readPost(c: Context<AppEnv>): Promise<{ f: PostForm; file: File | null; removeImage: boolean }> {
  const b = await c.req.parseBody();
  return {
    f: {
      title: str(b.title, 200), handle: str(b.handle, 100), blog: str(b.blog, 100), body: String(b.body ?? '').replace(/\r\n/g, '\n').slice(0, MAX_BODY),
      excerpt: String(b.excerpt ?? '').replace(/\r\n/g, '\n').slice(0, 1000), image: str(b.image, 300), author: str(b.author, 80), tags: str(b.tags, 600),
      status: str(b.status, 10), publishedAt: str(b.published_at, 30), seoTitle: str(b.seo_title, 120), seoDescription: str(b.seo_description, 400),
    },
    file: b.image_file instanceof File && b.image_file.size ? b.image_file : null,
    removeImage: !!b.remove_image,
  };
}

const toPostForm = (a: Article): PostForm => ({
  title: a.title, handle: a.handle, blog: a.blog, body: a.body, excerpt: a.excerpt, image: a.image ?? '', author: a.author, tags: a.tags.join(', '),
  status: a.status, publishedAt: toTzInput(a.publishedAt), seoTitle: a.seoTitle, seoDescription: a.seoDescription,
});

const PostFields = ({ f, isNew, uploads, blogs }: { f: PostForm; isNew: boolean; uploads: boolean; blogs: { handle: string; title: string }[] }) => (
  <div class="cols">
    <div>
      <div class="card">
        <div class="field"><label for="a-title">Title</label><input id="a-title" type="text" name="title" value={f.title} required maxlength={160} placeholder="New release: …" /></div>
        <MarkdownField name="body" value={f.body} label="Content" uploads={uploads} rows={20} />
      </div>
      <div class="card">
        <div class="field"><label for="a-excerpt">Excerpt</label><textarea id="a-excerpt" name="excerpt" rows={3} maxlength={1000}>{f.excerpt}</textarea><span class="hint">Shown on the blog page and in the home-page section. Empty uses the start of the post.</span></div>
      </div>
      <SeoCard title={f.seoTitle} description={f.seoDescription} prefix="a" />
    </div>
    <div>
      <div class="card">
        <h2 class="mb-12">Visibility</h2>
        <label class="check"><input type="radio" name="status" value="published" checked={f.status === 'published'} /> Visible</label>
        <label class="check"><input type="radio" name="status" value="hidden" checked={f.status !== 'published'} /> Hidden</label>
        <div class="field mt-12"><label for="a-date">Publish date</label><input id="a-date" type="datetime-local" name="published_at" value={f.publishedAt} /><span class="hint">Empty: now, when it becomes visible. A future date schedules it ({SHOP_TZ.replaceAll('_', ' ')}).</span></div>
      </div>
      <div class="card">
        <h2 class="mb-12">Organization</h2>
        <div class="field"><label for="a-blog">Blog</label><select id="a-blog" name="blog">{blogs.map((b) => <option value={b.handle} selected={b.handle === f.blog}>{b.title}</option>)}</select></div>
        <div class="field"><label for="a-author">Author</label><input id="a-author" type="text" name="author" value={f.author} maxlength={80} /></div>
        <div class="field"><label for="a-tags">Tags</label><input id="a-tags" type="text" name="tags" value={f.tags} maxlength={600} placeholder="release, silver" /><span class="hint">Separated by commas. Shoppers can filter posts by tag.</span></div>
        {isNew
          ? <div class="field"><label for="a-handle">URL name</label><input id="a-handle" type="text" name="handle" value={f.handle} maxlength={80} placeholder="Filled in from the title" /></div>
          : <p class="mono" style="margin:0;font-size:12px">/blogs/{f.blog}/{f.handle}</p>}
      </div>
      <div class="card">
        <h2 class="mb-12">Image</h2>
        {f.image ? <img src={productImageUrl(f.image)} alt="" style="max-width:100%;border-radius:8px;margin-bottom:6px" /> : null}
        <input type="hidden" name="image" value={f.image} />
        {uploads ? <input type="file" name="image_file" accept="image/png,image/jpeg,image/webp,image/gif,image/avif" aria-label="Post image" /> : <span class="hint">Uploads need an R2 bucket bound as MEDIA.</span>}
        {f.image ? <label class="check mt-8"><input type="checkbox" name="remove_image" value="1" /> Remove the image</label> : null}
      </div>
    </div>
  </div>
);

type PostRow = { blog: string; title: string; body: string; excerpt: string; image: string | null; author: string; tags: string; status: 'published' | 'hidden'; published_at: number | null; seo_title: string; seo_description: string };

async function validatePost(c: Context<AppEnv>, f: PostForm, file: File | null, removeImage: boolean, current?: Article): Promise<{ ok: true; row: PostRow } | { ok: false; error: string }> {
  const title = f.title.replace(/\s+/g, ' ').trim();
  if (!title || title.length > 160) return { ok: false, error: 'Title is required (up to 160 characters).' };
  const blog = await getBlog(c.env.DB, f.blog);
  if (!blog) return { ok: false, error: 'Pick a blog.' };
  const status = f.status === 'published' ? 'published' : 'hidden';
  let publishedAt: number | null = null;
  if (f.publishedAt.trim()) {
    publishedAt = fromTzInput(f.publishedAt);
    if (publishedAt === null) return { ok: false, error: 'The publish date isn’t a valid date and time.' };
  } else if (status === 'published') publishedAt = current?.publishedAt && current.status === 'published' ? current.publishedAt : Date.now();
  let image = f.image && IMAGE_REF_RE.test(f.image) ? f.image : null;
  if (removeImage) image = null;
  if (file) {
    const len = Number(c.req.header('content-length') ?? NaN);
    if (!Number.isFinite(len) || len > MAX_UPLOAD_BYTES) return { ok: false, error: 'The image is too large.' };
    const res = await storeImage(c.env, 'theme', file);
    if ('error' in res) return { ok: false, error: res.error };
    image = res.ref;
  }
  return {
    ok: true,
    row: {
      blog: blog.handle, title, body: f.body, excerpt: f.excerpt.trim(), image, author: f.author, tags: JSON.stringify(parseTags(f.tags)),
      status, published_at: publishedAt, seo_title: f.seoTitle, seo_description: f.seoDescription,
    },
  };
}

blogAdmin.get('/', async (c) => {
  const blogs = await loadBlogs(c.env.DB);
  const blog = c.req.query('blog') ?? '';
  const { articles } = await loadArticles(c.env.DB, { blog: blogs.some((b) => b.handle === blog) ? blog : undefined, limit: 100 });
  const titleOf = new Map(blogs.map((b) => [b.handle, b.title]));
  const now = Date.now();
  return render(c, 'Blog posts', 'blog', (
    <div class="page">
      <PageHeader title="Blog posts" sub="News, releases and stories, at /blogs/….">
        <a class="btn" href="/admin/blog/blogs">Manage blogs</a>
        <a class="btn btn-primary" href="/admin/blog/new"><Icon name="plus" />Create blog post</a>
      </PageHeader>
      {blogs.length > 1 ? (
        <div class="tabs mb-12">
          <a href="/admin/blog" class={!blog ? 'on' : ''}>All</a>
          {blogs.map((b) => <a href={`/admin/blog?blog=${b.handle}`} class={blog === b.handle ? 'on' : ''}>{b.title}</a>)}
        </div>
      ) : null}
      <div class="card card-flush">
        {articles.length ? (
          <table class="tbl">
            <thead><tr><th></th><th>Title</th><th>Status</th><th>Blog</th><th>Date</th></tr></thead>
            <tbody>{articles.map((a) => {
              const st = isLive(a, now) ? ['b-ok', 'Visible'] : a.status === 'published' ? ['b-info', 'Scheduled'] : ['', 'Hidden'];
              return (
                <tr class="click" data-href={`/admin/blog/posts/${a.id}`}>
                  <td style="width:56px">{a.image ? <img class="thumb" src={productImageUrl(a.image)} alt="" /> : <div class="thumb"><Icon name="image" /></div>}</td>
                  <td><a class="strong" href={`/admin/blog/posts/${a.id}`}>{a.title}</a>{a.author ? <div class="subtle fs-12">{a.author}</div> : null}</td>
                  <td><span class={`badge ${st[0]}`}>{st[1]}</span></td>
                  <td class="muted">{titleOf.get(a.blog) ?? a.blog}</td>
                  <td class="muted nowrap">{fmtDate(a.publishedAt ?? a.createdAt, false)}</td>
                </tr>
              );
            })}</tbody>
          </table>
        ) : <div class="empty"><b>No blog posts yet</b><a href="/admin/blog/new">Write your first post →</a></div>}
      </div>
    </div>
  ));
});

const NewPostView = async (c: Context<AppEnv>, f: PostForm, error?: string) => render(c, 'Create blog post', 'blog', (
  <form class="page" method="post" action="/admin/blog/new" enctype="multipart/form-data">
    <PageHeader title="Create blog post" back="/admin/blog" />
    {error ? <div class="flash flash-err" role="alert">{error}</div> : null}
    <PostFields f={f} isNew uploads={mediaConfigured(c.env)} blogs={await loadBlogs(c.env.DB)} />
    <div class="save-bar"><button class="btn btn-primary" type="submit">Save</button></div>
    <MarkdownScript />
  </form>
));

blogAdmin.get('/new', async (c) => NewPostView(c, {
  title: '', handle: '', blog: c.req.query('blog') ?? 'news', body: '', excerpt: '', image: '', author: c.var.admin?.name ?? '', tags: '', status: 'hidden', publishedAt: '', seoTitle: '', seoDescription: '',
}));

blogAdmin.post('/new', async (c) => {
  const { f, file, removeImage } = await readPost(c);
  const res = await validatePost(c, f, file, removeImage);
  if (!res.ok) return NewPostView(c, f, res.error);
  const handle = (f.handle || slugify(f.title)).trim().slice(0, 80).replace(/-+$/, '');
  if (!validHandle(handle)) return NewPostView(c, f, 'URL name: lowercase letters, digits and single hyphens.');
  const x = res.row;
  const t = Date.now();
  let id: number | undefined;
  try {
    id = (await c.env.DB.prepare(
      `INSERT INTO articles (blog, handle, title, body, excerpt, image, author, tags, status, published_at, seo_title, seo_description, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?13) RETURNING id`,
    ).bind(x.blog, handle, x.title, x.body, x.excerpt, x.image, x.author, x.tags, x.status, x.published_at, x.seo_title, x.seo_description, t).first<{ id: number }>())?.id;
  } catch {
    return NewPostView(c, { ...f, image: x.image ?? '' }, `A post at /blogs/${x.blog}/${handle} already exists.`);
  }
  await logActivity(c, `blog post created: ${id}`);
  flash(c, 'ok', 'Post saved.');
  return c.redirect(`/admin/blog/posts/${id}`, 303);
});

async function loadPost(c: Context<AppEnv>): Promise<Article | null> {
  const id = Number(c.req.param('id'));
  if (!Number.isInteger(id) || id < 1) return null;
  const r = await c.env.DB.prepare('SELECT * FROM articles WHERE id = ?1').bind(id).first();
  return r ? toArticle(r) : null;
}

blogAdmin.get('/posts/:id', async (c) => {
  const a = await loadPost(c);
  if (!a) return c.notFound();
  const live = isLive(a);
  return render(c, a.title, 'blog', (
    <div class="page">
      <PageHeader title={a.title} back="/admin/blog" sub={live ? `Visible since ${fmtDate(a.publishedAt)}` : a.status === 'published' ? `Scheduled for ${fmtDate(a.publishedAt)}` : 'Hidden'}>
        {live ? <a class="btn" href={`/blogs/${a.blog}/${a.handle}`} target="_blank" rel="noopener"><Icon name="ext" />View</a> : null}
        <TranslateButton c={c} entity="article" id={String(a.id)} />
      </PageHeader>
      <form method="post" action={`/admin/blog/posts/${a.id}`} enctype="multipart/form-data">
        <PostFields f={toPostForm(a)} isNew={false} uploads={mediaConfigured(c.env)} blogs={await loadBlogs(c.env.DB)} />
        <div class="save-bar"><button class="btn btn-primary" type="submit">Save</button></div>
        <MarkdownScript />
      </form>
      <form method="post" action={`/admin/blog/posts/${a.id}/delete`} data-confirm={`Delete ${a.title}?`} style="margin-top:8px"><button class="btn btn-danger" type="submit">Delete blog post</button></form>
    </div>
  ));
});

blogAdmin.post('/posts/:id', async (c) => {
  const a = await loadPost(c);
  if (!a) return c.notFound();
  const { f, file, removeImage } = await readPost(c);
  const res = await validatePost(c, { ...f, image: f.image || (a.image ?? '') }, file, removeImage, a);
  if (!res.ok) { flash(c, 'err', res.error); return c.redirect(`/admin/blog/posts/${a.id}`, 303); }
  const x = res.row;
  try {
    await c.env.DB.prepare(
      `UPDATE articles SET blog = ?1, title = ?2, body = ?3, excerpt = ?4, image = ?5, author = ?6, tags = ?7, status = ?8, published_at = ?9,
         seo_title = ?10, seo_description = ?11, updated_at = ?12 WHERE id = ?13`,
    ).bind(x.blog, x.title, x.body, x.excerpt, x.image, x.author, x.tags, x.status, x.published_at, x.seo_title, x.seo_description, Date.now(), a.id).run();
  } catch {
    flash(c, 'err', `That blog already has a post at /${a.handle}.`);
    return c.redirect(`/admin/blog/posts/${a.id}`, 303);
  }
  await logActivity(c, `blog post edited: ${a.id}`);
  flash(c, 'ok', 'Saved.');
  return c.redirect(`/admin/blog/posts/${a.id}`, 303);
});

blogAdmin.post('/posts/:id/delete', async (c) => {
  const a = await loadPost(c);
  if (!a) return c.notFound();
  await c.env.DB.prepare('DELETE FROM articles WHERE id = ?1').bind(a.id).run();
  await logActivity(c, `blog post deleted: ${a.id}`);
  flash(c, 'ok', `${a.title} deleted.`);
  return c.redirect('/admin/blog', 303);
});

// Blogs: a shop starts with "News"; more can be added (e.g. "Guides").
blogAdmin.get('/blogs', async (c) => {
  const blogs = await loadBlogs(c.env.DB);
  const { results } = await c.env.DB.prepare('SELECT blog, COUNT(*) AS n FROM articles GROUP BY blog').all<{ blog: string; n: number }>();
  const counts = new Map((results ?? []).map((r) => [r.blog, r.n]));
  return render(c, 'Blogs', 'blog', (
    <div class="page-narrow">
      <PageHeader title="Blogs" back="/admin/blog" sub="Each blog has its own page at /blogs/… and its own feed." />
      <div class="card card-flush">
        {blogs.map((b, i) => (
          <div class="spread" style={`padding:12px 16px;${i ? 'border-top:1px solid var(--border)' : ''}`}>
            <form method="post" action={`/admin/blog/blogs/${b.handle}`} class="hstack" style="flex:1;gap:8px">
              <input type="text" name="title" value={b.title} maxlength={120} aria-label={`Title of ${b.handle}`} style="max-width:260px" />
              <span class="subtle mono fs-12">/blogs/{b.handle}</span>
              <button class="btn" type="submit">Rename</button>
            </form>
            <TranslateButton c={c} entity="blog" id={b.handle} />
            <span class="muted" style="margin:0 12px">{counts.get(b.handle) ?? 0} posts</span>
            {counts.get(b.handle) ? null : <form method="post" action={`/admin/blog/blogs/${b.handle}/delete`} data-confirm={`Delete the blog ${b.title}?`}><button class="btn btn-plain" type="submit" aria-label={`Delete ${b.title}`}><Icon name="x" /></button></form>}
          </div>
        ))}
      </div>
      <form class="card" method="post" action="/admin/blog/blogs/new">
        <h2 class="mb-12">Add a blog</h2>
        <div class="row"><div class="field"><label for="b-title">Title</label><input id="b-title" type="text" name="title" required maxlength={120} placeholder="Guides" /></div>
          <div class="field"><label for="b-handle">URL name</label><input id="b-handle" type="text" name="handle" maxlength={80} placeholder="Filled in from the title" /></div></div>
        <button class="btn btn-primary" type="submit">Add blog</button>
      </form>
    </div>
  ));
});

blogAdmin.post('/blogs/new', async (c) => {
  const b = await c.req.parseBody();
  const title = str(b.title, 120).replace(/\s+/g, ' ').trim();
  const handle = (str(b.handle, 80) || slugify(title)).trim();
  if (!title || !validHandle(handle)) { flash(c, 'err', 'A blog needs a title and a URL name of lowercase letters, digits and hyphens.'); return c.redirect('/admin/blog/blogs', 303); }
  try {
    await c.env.DB.prepare('INSERT INTO blogs (handle, title, created_at) VALUES (?1, ?2, ?3)').bind(handle, title, Date.now()).run();
    flash(c, 'ok', `Blog ${title} added.`);
  } catch { flash(c, 'err', `A blog at /blogs/${handle} already exists.`); }
  return c.redirect('/admin/blog/blogs', 303);
});

blogAdmin.post('/blogs/:handle', async (c) => {
  const title = str((await c.req.parseBody()).title, 120).replace(/\s+/g, ' ').trim();
  if (title) await c.env.DB.prepare('UPDATE blogs SET title = ?1 WHERE handle = ?2').bind(title, c.req.param('handle')).run();
  flash(c, 'ok', 'Saved.');
  return c.redirect('/admin/blog/blogs', 303);
});

blogAdmin.post('/blogs/:handle/delete', async (c) => {
  const handle = c.req.param('handle');
  const used = await c.env.DB.prepare('SELECT 1 AS x FROM articles WHERE blog = ?1 LIMIT 1').bind(handle).first();
  const n = (await c.env.DB.prepare('SELECT COUNT(*) AS n FROM blogs').first<{ n: number }>())?.n ?? 0;
  if (used || n <= 1) flash(c, 'err', used ? 'Move or delete its posts first.' : 'A shop keeps at least one blog.');
  else { await c.env.DB.prepare('DELETE FROM blogs WHERE handle = ?1').bind(handle).run(); flash(c, 'ok', 'Blog deleted.'); }
  return c.redirect('/admin/blog/blogs', 303);
});

// ── Policies (Settings → Policies) ──────────────────────────────────────
export const policiesAdmin = new Hono<AppEnv>();

policiesAdmin.get('/', async (c) => {
  const policies = await loadPolicies(c.env.DB);
  const s = c.var.settings;
  const facts = { store: s.store_name, email: s.contact_email, afterDeliveryDays: retentionPolicy(s).afterDeliveryDays, expiredInvoiceDays: retentionPolicy(s).expiredInvoiceDays, invoiceHours: paymentPolicy.invoiceExpiryHours };
  return render(c, 'Policies', 'settings', (
    <form class="page" method="post" action="/admin/settings/policies">
      <PageHeader title="Policies" back="/admin/settings" sub="Each policy with text gets a page at /policies/… and a link at the bottom of the checkout and the store." />
      <p class="hint">Templates are a starting point filled with this shop's settings. They are not legal advice: review them for your business and country.</p>
      {POLICIES.map((p) => {
        const cur = policies.find((x) => x.kind === p.kind)!;
        return (
          <Annotated id={`pol-${p.kind}`} title={p.title} about={p.hint}>
          <div class="card">
            <div class="mb-8 spread">{cur.body.trim() ? <><a class="muted" href={`/policies/${p.path}`} target="_blank" rel="noopener">/policies/{p.path}</a><TranslateButton c={c} entity="policy" id={p.kind} /></> : <span class="muted">Not shown yet: add text to publish it.</span>}</div>
            <MarkdownField name={`policy_${p.kind}`} value={cur.body} label={`${p.title} text`} rows={cur.body ? 10 : 4} uploads={false} />
            <details><summary class="muted" style="cursor:pointer">Template</summary>
              <pre class="md-template" data-template-for={`md-policy_${p.kind}`}>{policyTemplate(p.kind, facts)}</pre>
              <button type="button" class="btn" data-use-template={`md-policy_${p.kind}`}>Use this template</button>
            </details>
          </div>
          </Annotated>
        );
      })}
      <div class="save-bar"><button class="btn btn-primary" type="submit">Save</button></div>
      <MarkdownScript />
    </form>
  ));
});

policiesAdmin.post('/', async (c) => {
  const b = await c.req.parseBody();
  const t = Date.now();
  const current = new Map((await loadPolicies(c.env.DB)).map((p) => [p.kind, p.body]));
  const stmts = POLICIES.flatMap((p) => {
    const body = String(b[`policy_${p.kind}`] ?? '').replace(/\r\n/g, '\n').slice(0, MAX_BODY).trim();
    if (body === (current.get(p.kind as PolicyKind) ?? '').trim()) return [];
    return [c.env.DB.prepare('INSERT INTO policies (kind, body, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT (kind) DO UPDATE SET body = excluded.body, updated_at = excluded.updated_at').bind(p.kind, body, t)];
  });
  if (stmts.length) await c.env.DB.batch(stmts);
  await logActivity(c, `policies edited: ${stmts.length} changed`);
  flash(c, 'ok', stmts.length ? 'Policies saved.' : 'Nothing changed.');
  return c.redirect('/admin/settings/policies', 303);
});
