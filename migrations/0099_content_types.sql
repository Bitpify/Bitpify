-- Content you write once and use in many places (Content > Content types, core/contentTypes.ts): size guides, makers, ingredients,
-- questions and answers. A type says which fields its entries have. Products and collections point to entries with a custom field.
-- Adds only. Without a content type nothing changes.
CREATE TABLE content_types (
  handle TEXT PRIMARY KEY CHECK (length(handle) BETWEEN 1 AND 40),
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 60),
  description TEXT NOT NULL DEFAULT '',
  -- JSON: [{"key","label","type"}], in order.
  fields TEXT NOT NULL DEFAULT '[]',
  -- 1: every entry has a page of its own, /info/<type>/<entry>. 0: entries only open where they are used.
  pages INTEGER NOT NULL DEFAULT 0 CHECK (pages IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE content_entries (
  type TEXT NOT NULL REFERENCES content_types (handle) ON DELETE CASCADE,
  handle TEXT NOT NULL CHECK (length(handle) BETWEEN 1 AND 60),
  title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 120),
  image TEXT,
  -- JSON: field key -> value, as core/contentTypes.ts checked it.
  fields TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('published', 'hidden')),
  position INTEGER NOT NULL DEFAULT 0,
  seo_description TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (type, handle)
);

-- A custom field that holds entries of this type: its value is their handles, with commas between them. A type that a field
-- points to can't be deleted.
ALTER TABLE custom_field_defs ADD COLUMN content_type TEXT REFERENCES content_types (handle);
