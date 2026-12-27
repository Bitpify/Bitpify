// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import type { Miniflare } from "miniflare";

/**
 * A real D1, reached with one request per call. `mf.getD1Database()` makes several blocking round trips for every
 * statement, and about once in many thousand of them Miniflare fails on its own assertion (`message?.id === id`): too
 * often for a test that runs a great many statements. Here statements are kept as text and sent together.
 */
export const D1_WORKER = `export default { async fetch(request, env) {
  try {
    const list = await request.json();
    return Response.json({ ok: await env.DB.batch(list.map(([sql, args]) => (args.length ? env.DB.prepare(sql).bind(...args) : env.DB.prepare(sql)))) });
  } catch (e) { return Response.json({ error: String(e && e.message || e) }); }
} }`;

type Statement = { sql: string; args: unknown[] };

export function remoteD1(mf: Miniflare): Awaited<ReturnType<Miniflare["getD1Database"]>> {
  const send = async (list: Statement[]) => {
    const res = await mf.dispatchFetch("http://d1.test/", { method: "POST", body: JSON.stringify(list.map((s) => [s.sql, s.args])) });
    const body = await res.json() as { ok?: { results: Record<string, unknown>[] }[]; error?: string };
    if (!body.ok) throw new Error(body.error);
    return body.ok;
  };
  const statement = (sql: string, args: unknown[]): unknown => {
    const all = async () => (await send([{ sql, args }]))[0];
    return {
      sql, args, all, run: all,
      bind: (...next: unknown[]) => statement(sql, next),
      first: async (column?: string) => { const row = (await all()).results[0]; return row === undefined ? null : column ? row[column] : row; },
    };
  };
  return { prepare: (sql: string) => statement(sql, []), batch: (list: Statement[]) => send(list) } as never;
}
