-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Content translations (core/translations.ts, docs/i18n.md). Additive only: a new table and a nullable column, so
-- every existing page and order stays as it was.

-- The shop's own text in another language than the default: one row per entity, field and language. The default
-- language's text stays in the entity's own table; a field with no row here shows that text. entity_id is the
-- product slug, the collection, page or blog handle, the article id, or the policy kind. source records who wrote the
-- value: 'manual' (someone in the admin) or 'machine' (a translation service, a later release).
CREATE TABLE translations (
  entity TEXT NOT NULL CHECK (entity IN ('product', 'collection', 'page', 'blog', 'article', 'policy')),
  entity_id TEXT NOT NULL CHECK (length(entity_id) BETWEEN 1 AND 80),
  field TEXT NOT NULL CHECK (length(field) BETWEEN 1 AND 40),
  lang TEXT NOT NULL CHECK (length(lang) = 2 AND lang NOT GLOB '*[^a-z]*'),
  value TEXT NOT NULL CHECK (length(value) <= 100000),
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'machine')),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (entity, entity_id, lang, field)
);

-- A deleted entity takes its translations with it. Slugs and handles are never renamed, so no update trigger.
CREATE TRIGGER translations_product_gone AFTER DELETE ON products
BEGIN DELETE FROM translations WHERE entity = 'product' AND entity_id = OLD.slug; END;
CREATE TRIGGER translations_collection_gone AFTER DELETE ON collections
BEGIN DELETE FROM translations WHERE entity = 'collection' AND entity_id = OLD.handle; END;
CREATE TRIGGER translations_page_gone AFTER DELETE ON pages
BEGIN DELETE FROM translations WHERE entity = 'page' AND entity_id = OLD.handle; END;
CREATE TRIGGER translations_blog_gone AFTER DELETE ON blogs
BEGIN DELETE FROM translations WHERE entity = 'blog' AND entity_id = OLD.handle; END;
CREATE TRIGGER translations_article_gone AFTER DELETE ON articles
BEGIN DELETE FROM translations WHERE entity = 'article' AND entity_id = CAST(OLD.id AS TEXT); END;

-- The language of the page the order was placed from (a two-letter code), for the order page and, later, its emails.
-- NULL on every order placed before this migration and on orders made in the admin: they read as the default language.
ALTER TABLE orders ADD COLUMN lang TEXT CHECK (lang IS NULL OR (length(lang) = 2 AND lang NOT GLOB '*[^a-z]*'));
