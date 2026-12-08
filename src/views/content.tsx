// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { imageSrcSet, SIZES } from '../core/images';
import { raw } from 'hono/html';
import type { Article, Blog, Page } from '../core/content';
import { plainText, renderMarkdown } from '../core/markdown';
import { productImageUrl } from '../core/catalog';
import { dateLocale, t, tj } from '../i18n/index.ts';

const day = (ms: number | null) => (ms ? new Date(ms).toLocaleDateString(dateLocale(), { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : '');
const iso = (ms: number | null) => (ms ? new Date(ms).toISOString() : '');

/** A page or a policy: title and Markdown body. */
export const ContentPage = ({ title, body, updated, layout }: { title: string; body: string; updated?: number | null; layout?: { width: string; alignment: string; showTitle: boolean } }) => (
  <article class={`content-page${layout?.width === 'wide' ? ' wide' : ''}${layout?.alignment === 'center' ? ' al-center' : ''}`}>
    {layout?.showTitle === false ? <h1 class="sr-only">{title}</h1> : <h1>{title}</h1>}
    {updated ? <p class="content-meta">{t('Last updated {date}', { date: day(updated) })}</p> : null}
    <div class="rte">{raw(renderMarkdown(body))}</div>
  </article>
);
export const pageDescription = (p: Page) => p.seoDescription || plainText(p.body, 160);

export const excerptOf = (a: Article, max = 200) => a.excerpt.trim() || plainText(a.body, max);

const ArticleCard = ({ a }: { a: Article }) => (
  <a class="article-card" href={`/blogs/${a.blog}/${a.handle}`}>
    {a.image ? <img src={productImageUrl(a.image)} srcset={imageSrcSet(productImageUrl(a.image)) || undefined} sizes={SIZES.card} alt="" loading="lazy" decoding="async" /> : <span class="ph" aria-hidden="true" />}
    <span class="date"><time datetime={iso(a.publishedAt)}>{day(a.publishedAt)}</time>{a.author ? ` · ${a.author}` : ''}</span>
    <h3>{a.title}</h3>
    <p>{excerptOf(a, 180)}</p>
  </a>
);
export { ArticleCard };

export const BlogPage = ({ blog, articles, page, pages, tag, tags }: { blog: Blog; articles: Article[]; page: number; pages: number; tag: string | null; tags: string[] }) => {
  const q = (n: number) => `/blogs/${blog.handle}?${new URLSearchParams({ ...(tag ? { tag } : {}), ...(n > 1 ? { page: String(n) } : {}) })}`.replace(/\?$/, '');
  return (
    <div class="blog-wrap">
      <h1>{blog.title}{tag ? <span class="muted" style="font-weight:400"> · {tag}</span> : null}</h1>
      <p class="content-meta" style="margin:0"><a href={`/blogs/${blog.handle}/feed.atom`}>{t('Feed')}</a>{tag ? <a href={`/blogs/${blog.handle}`}>{t('All posts')}</a> : null}</p>
      {tags.length ? <nav class="tag-list" aria-label={t('Tags')} style="margin-top:16px">{tags.map((t) => <a href={`/blogs/${blog.handle}?tag=${encodeURIComponent(t)}`} aria-current={t === tag ? 'page' : undefined}>{t}</a>)}</nav> : null}
      {articles.length
        ? <div class="article-grid">{articles.map((a) => <ArticleCard a={a} />)}</div>
        : <p class="muted" style="margin-top:24px">{t('No posts yet.')}</p>}
      {pages > 1 ? (
        <nav class="pager" aria-label={t('Pages')}>
          {page > 1 ? <a class="btn" href={q(page - 1)}>{t('Newer posts')}</a> : <span />}
          {page < pages ? <a class="btn" href={q(page + 1)}>{t('Older posts')}</a> : <span />}
        </nav>
      ) : null}
    </div>
  );
};

export const ArticlePage = ({ blog, a }: { blog: Blog; a: Article }) => (
  <article class="content-page">
    <p class="content-meta" style="margin:0 0 10px"><a href={`/blogs/${blog.handle}`}>{blog.title}</a></p>
    <h1>{a.title}</h1>
    <p class="content-meta"><time datetime={iso(a.publishedAt)}>{day(a.publishedAt)}</time>{a.author ? <span>{a.author}</span> : null}</p>
    {a.image ? <img class="content-hero" src={productImageUrl(a.image)} srcset={imageSrcSet(productImageUrl(a.image)) || undefined} sizes={SIZES.hero} alt="" fetchpriority="high" decoding="async" /> : null}
    <div class="rte">{raw(renderMarkdown(a.body))}</div>
    {a.tags.length ? <nav class="tag-list" aria-label={t('Tags')}>{a.tags.map((t) => <a href={`/blogs/${blog.handle}?tag=${encodeURIComponent(t)}`}>{t}</a>)}</nav> : null}
  </article>
);

const xml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);

/** Atom feed of a blog's live posts. */
export function atomFeed(base: string, store: string, blog: Blog, articles: Article[]): string {
  const updated = iso(Math.max(blog.createdAt, ...articles.map((a) => a.updatedAt))) || new Date(0).toISOString();
  return `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>${xml(`${store} · ${blog.title}`)}</title>
  <id>${xml(`${base}/blogs/${blog.handle}`)}</id>
  <link href="${xml(`${base}/blogs/${blog.handle}`)}"/>
  <link rel="self" href="${xml(`${base}/blogs/${blog.handle}/feed.atom`)}"/>
  <updated>${updated}</updated>
${articles.map((a) => `  <entry>
    <title>${xml(a.title)}</title>
    <id>${xml(`${base}/blogs/${a.blog}/${a.handle}`)}</id>
    <link href="${xml(`${base}/blogs/${a.blog}/${a.handle}`)}"/>
    <published>${iso(a.publishedAt)}</published>
    <updated>${iso(Math.max(a.updatedAt, a.publishedAt ?? 0))}</updated>
    ${a.author ? `<author><name>${xml(a.author)}</name></author>` : `<author><name>${xml(store)}</name></author>`}
    <summary>${xml(excerptOf(a, 300))}</summary>
    <content type="html">${xml(renderMarkdown(a.body).replace(/(src|href)="\//g, `$1="${base}/`))}</content>
  </entry>`).join('\n')}
</feed>
`;
}
