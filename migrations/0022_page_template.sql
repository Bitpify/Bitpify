-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Custom page templates (0022).
--
-- pages.template: the id of a custom page template made in the theme editor
-- (theme.pageTemplates). '' = the default page template. A page whose template
-- no longer exists in the live theme falls back to the default one.
ALTER TABLE pages ADD COLUMN template TEXT NOT NULL DEFAULT '';
