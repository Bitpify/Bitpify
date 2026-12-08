-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Machine translation budget (core/translations.ts, docs/i18n.md). Additive only: a new table.
-- Characters sent to the translation provider per calendar month (UTC, 'YYYY-MM'). Each press reserves its
-- characters here before the request leaves, so the owner's monthly limit (setting machine_translation_monthly_chars)
-- holds even when two presses race; a failed request gives its characters back.
CREATE TABLE machine_translation_usage (
  month TEXT PRIMARY KEY CHECK (length(month) = 7),
  chars INTEGER NOT NULL DEFAULT 0 CHECK (chars >= 0)
);
