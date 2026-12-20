// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { Miniflare, type MiniflareOptions } from "miniflare";

/**
 * Starts a one-worker Miniflare for a unit test.
 *
 * Newer Miniflare versions take the worker's own options (script, modules, bindings, d1Databases...)
 * inside `workers: [...]`, and keep only shared options (ports, `*Persist`) at the top level. The
 * older flat form is not accepted any more, so tests pass it here and this splits it. The result is
 * valid for the current and the next Miniflare version.
 */
const SHARED = new Set(["host", "port", "https", "httpsKey", "httpsKeyPath", "httpsCert", "httpsCertPath", "inspectorPort", "verbose", "log", "handleRuntimeStdio", "upstream", "cf", "liveReload"]);
const isShared = (key: string) => SHARED.has(key) || key.endsWith("Persist") || key.startsWith("unsafe");

export function newMiniflare(options: Record<string, unknown>): Miniflare {
  const shared: Record<string, unknown> = {};
  const worker: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(options)) (isShared(key) ? shared : worker)[key] = value;
  return new Miniflare({ ...shared, workers: [worker] } as unknown as MiniflareOptions);
}
