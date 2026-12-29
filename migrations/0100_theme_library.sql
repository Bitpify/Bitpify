-- Themes kept in the shop (Online store > Themes > Theme library, lib/themeLibrary.ts): saved from the draft or added from a file.
-- Loading one fills the draft; nothing here is live by itself. Adds only.
CREATE TABLE theme_library (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 60),
  about TEXT NOT NULL DEFAULT '',
  author TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL CHECK (source IN ('saved', 'file')),
  json TEXT NOT NULL,
  -- JSON: the pages that come with it, as theme/files.ts checked them.
  pages TEXT NOT NULL DEFAULT '[]',
  created_by TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
