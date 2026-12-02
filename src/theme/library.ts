// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Every theme in the library: the built-in ones, then those a deployment adds
 * (theme/extraThemes.ts). An added theme with a bad or duplicate id is left out.
 */
import { EXTRA_THEMES } from 'bitpify-themes';
import { PRESETS, PRESET_ID_RE, type Preset } from './presets';

let cached: Preset[] | null = null;

export function themeLibrary(): Preset[] {
  if (cached) return cached;
  const out = [...PRESETS];
  for (const p of EXTRA_THEMES ?? []) {
    if (!p || !PRESET_ID_RE.test(p.id) || out.some((x) => x.id === p.id) || typeof p.build !== 'function') {
      console.warn('theme library: skipped an added theme', p?.id);
      continue;
    }
    out.push(p);
  }
  return (cached = out);
}
