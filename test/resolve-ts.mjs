// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

// Node's type stripper does not add .ts to extensionless imports, and does not know Wrangler's module aliases.
// src/lib uses both (Wrangler resolves them); this hook does the same for unit tests.
export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'bitpify-store-config') {
    return nextResolve(new URL('../store.config.ts', import.meta.url).href, context);
  }
  if ((specifier.startsWith('./') || specifier.startsWith('../')) && !/\.(?:[cm]?[jt]sx?|json)$/.test(specifier)) {
    return nextResolve(`${specifier}.ts`, context);
  }
  return nextResolve(specifier, context);
}
