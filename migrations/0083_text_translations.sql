-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Translations of the shop's short texts (core/textTranslations.ts): product options and their values, add-ons, details,
-- and the text of the theme and its menus. Kept by the text itself, not by where it stands: "Large" is translated once
-- for every product that has it, and a text that is changed asks for a new translation. Additive.
--
-- scope 'catalog': words of products. 'theme': words of the theme.
-- hash: the first 32 hex characters of the SHA-256 of the text in the default language.
CREATE TABLE text_translations (
  scope      TEXT NOT NULL CHECK (scope IN ('catalog', 'theme')),
  lang       TEXT NOT NULL CHECK (length(lang) = 2 AND lang NOT GLOB '*[^a-z]*'),
  hash       TEXT NOT NULL CHECK (length(hash) = 32 AND hash NOT GLOB '*[^0-9a-f]*'),
  text       TEXT NOT NULL,
  value      TEXT NOT NULL CHECK (length(value) BETWEEN 1 AND 100000),
  source     TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'machine')),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (scope, lang, hash)
);
