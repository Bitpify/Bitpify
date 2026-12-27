// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

// Register before importing any shop code: the shop config is then store-config-uah.ts.
export async function resolve(specifier, context, nextResolve) {
  return specifier === 'bitpify-store-config' ? nextResolve(new URL('./store-config-uah.ts', import.meta.url).href, context) : nextResolve(specifier, context);
}
