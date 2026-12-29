// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Reads a file from an address someone typed or a directory named: no redirects, a time limit, and never more bytes than asked
 * for. The caller has checked the address (core/apps.ts checkAppUrl). `error` is a sentence for the person in the admin.
 */
export async function fetchCapped(url: string, opts: { max: number; tooBig: string; agent: string; timeout?: number; accept?: string; fetchImpl?: typeof fetch }): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; error: string }> {
  const no = (error: string) => ({ ok: false as const, error });
  try {
    const r = await (opts.fetchImpl ?? fetch)(url, { redirect: 'manual', signal: AbortSignal.timeout(opts.timeout ?? 10_000), headers: { accept: opts.accept ?? 'application/json', 'user-agent': `${opts.agent}/1` } });
    if (r.status !== 200) { await r.body?.cancel().catch(() => {}); return no(r.status >= 300 && r.status < 400 ? 'That address sends you on to another one. Enter the final address.' : `That address answered with an error (${r.status}).`); }
    if (Number(r.headers.get('content-length')) > opts.max) { await r.body?.cancel().catch(() => {}); return no(opts.tooBig); }
    const parts: Uint8Array[] = [], reader = r.body?.getReader();
    let size = 0;
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      if ((size += value.byteLength) > opts.max) { await reader.cancel().catch(() => {}); return no(opts.tooBig); }
      parts.push(value);
    }
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const p of parts) { bytes.set(p, at); at += p.byteLength; }
    return { ok: true, bytes };
  } catch { return no('That address could not be reached. Check it, and try again.'); }
}
