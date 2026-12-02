-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Online store content (Shopify: Pages, Blog posts, Settings → Policies).
-- Bodies are Markdown (core/markdown.ts renders a safe subset: no raw HTML).

-- /pages/<handle>
CREATE TABLE pages (
  handle TEXT PRIMARY KEY CHECK (handle GLOB '[a-z0-9]*' AND handle NOT GLOB '*[^a-z0-9-]*' AND length(handle) <= 80),
  title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 120),
  body TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('published', 'hidden')),
  seo_title TEXT NOT NULL DEFAULT '',
  seo_description TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- /blogs/<handle>; a shop starts with one blog, "news".
CREATE TABLE blogs (
  handle TEXT PRIMARY KEY CHECK (handle GLOB '[a-z0-9]*' AND handle NOT GLOB '*[^a-z0-9-]*' AND length(handle) <= 80),
  title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 120),
  created_at INTEGER NOT NULL
);
INSERT INTO blogs (handle, title, created_at) VALUES ('news', 'News', CAST(strftime('%s', 'now') AS INTEGER) * 1000);

-- /blogs/<blog>/<handle>. A post is live when status = 'published' and
-- published_at has passed (a future date schedules it).
CREATE TABLE articles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  blog TEXT NOT NULL REFERENCES blogs (handle) ON UPDATE CASCADE,
  handle TEXT NOT NULL CHECK (handle GLOB '[a-z0-9]*' AND handle NOT GLOB '*[^a-z0-9-]*' AND length(handle) <= 80),
  title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 160),
  body TEXT NOT NULL DEFAULT '',
  excerpt TEXT NOT NULL DEFAULT '',
  image TEXT,
  author TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'hidden' CHECK (status IN ('published', 'hidden')),
  published_at INTEGER,
  seo_title TEXT NOT NULL DEFAULT '',
  seo_description TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (blog, handle)
);
CREATE INDEX articles_live ON articles (blog, status, published_at);

-- /policies/<kind's URL>. An empty body hides the policy.
CREATE TABLE policies (
  kind TEXT PRIMARY KEY CHECK (kind IN ('refund', 'privacy', 'terms', 'shipping', 'contact')),
  body TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);
