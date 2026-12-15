// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import type { Theme } from './schema';

/**
 * What a staff (non-owner) theme save may not change: the custom CSS and the
 * code of Custom HTML sections. Both keep what is stored; an HTML section the
 * stored draft does not have (by id) starts empty.
 */
export function keepOwnerOnly(theme: Theme, current: Theme): Theme {
  const stored = new Map<string, string>();
  for (const nodes of Object.values(current.groups)) for (const n of nodes) if (n.type === 'html') stored.set(n.id, String(n.settings.code ?? ''));
  const groups: Theme['groups'] = {};
  for (const [g, nodes] of Object.entries(theme.groups)) {
    groups[g] = nodes.map((n) => (n.type === 'html' ? { ...n, settings: { ...n.settings, code: stored.get(n.id) ?? '' } } : n));
  }
  return { ...theme, groups, settings: { ...theme.settings, custom_css: current.settings.custom_css } };
}
