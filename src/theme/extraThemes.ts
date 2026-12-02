// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Extra themes for the theme library, added by a deployment.
 *
 * Bitpify imports this module as `bitpify-themes`. A deployment that pins
 * Bitpify (for example as a git submodule) can point that name at its own file
 * with a module alias in its wrangler.toml, and add themes without changing
 * Bitpify:
 *
 *   [alias]
 *   "bitpify-themes" = "./themes/index.ts"
 *
 * That file exports `EXTRA_THEMES: Preset[]` (see theme/presets.ts). Its
 * pictures go in the deployment's static assets, referenced by path
 * (`/site/hero.webp`). Bitpify itself ships none.
 */
import type { Preset } from './presets';

export const EXTRA_THEMES: Preset[] = [];
