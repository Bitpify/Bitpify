// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import type { AppEnv } from '../../types';
import { flash } from '../../lib/auth';
import { canOpen } from '../../lib/permissions';
import { str } from '../../lib/util';
import { MAX_REDIRECTS, normalizePath, validateRedirect } from '../../core/redirects';
import { PageHeader } from '../../views/ui';
import { render, who } from './common';

/** Online store → Redirects. Needs the same permission as pages and the blog. */
const r = new Hono<AppEnv>();

type Row = { from_path: string; to_url: string; status: number; created_at: number };

r.get('/', async (c) => {
  const rows = (await c.env.DB.prepare('SELECT from_path, to_url, status, created_at FROM redirects ORDER BY created_at DESC LIMIT ?1').bind(MAX_REDIRECTS).all<Row>()).results ?? [];
  return render(c, 'Redirects', 'redirects', (
    <div class="page">
      <PageHeader title="Redirects" sub="Send visitors from an old URL to a new one, so links and search results keep working.">
        {canOpen(c.var.admin!, '/admin/import') ? <a class="btn" href="/admin/import">Import from another shop</a> : null}
      </PageHeader>
      <div class="card">
        <form method="post" action="/admin/redirects/new">
          <div class="row">
            <div class="field"><label for="rd-from">Old URL</label><input id="rd-from" type="text" name="from" placeholder="/shop/old-name" maxlength={200} required /></div>
            <div class="field"><label for="rd-to">New URL</label><input id="rd-to" type="text" name="to" placeholder="/shop/new-name" maxlength={500} required /></div>
          </div>
          <div class="field"><label for="rd-status">Type</label>
            <select id="rd-status" name="status"><option value="301">Permanent (301): the page moved for good</option><option value="302">Temporary (302)</option></select>
          </div>
          <button class="btn btn-primary" type="submit">Add redirect</button>
          <span class="hint">Redirects apply only when the old URL is not a page that exists. The old URL starts with /; the new one is a path on this shop or an https:// address.</span>
        </form>
      </div>
      {rows.length ? (
        <div class="card flush">
          <table class="table">
            <thead><tr><th>Old URL</th><th>New URL</th><th>Type</th><th></th></tr></thead>
            <tbody>
              {rows.map((x) => (
                <tr>
                  <td class="mono">{x.from_path}</td><td class="mono">{x.to_url}</td><td>{x.status}</td>
                  <td>
                    <form method="post" action="/admin/redirects/delete" data-confirm="Delete this redirect? Visitors to the old URL will see a Not found page again.">
                      <input type="hidden" name="from" value={x.from_path} />
                      <button class="btn btn-plain" type="submit" aria-label={`Delete redirect from ${x.from_path}`}>Delete</button>
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <div class="empty"><b>No redirects yet</b>Add one above when you rename or remove a page that other sites or search engines link to.</div>}
    </div>
  ));
});

r.post('/new', async (c) => {
  const f = await c.req.parseBody();
  const v = validateRedirect({ from: str(f.from, 300), to: str(f.to, 600), status: str(f.status, 3) });
  if (!v.ok) { flash(c, 'err', v.error); return c.redirect('/admin/redirects', 303); }
  const db = c.env.DB;
  const n = (await db.prepare('SELECT COUNT(*) AS n FROM redirects').first<{ n: number }>())?.n ?? 0;
  if (n >= MAX_REDIRECTS) { flash(c, 'err', `You can keep up to ${MAX_REDIRECTS} redirects. Delete some you no longer need.`); return c.redirect('/admin/redirects', 303); }
  // A pair that sends visitors back and forth would never end.
  const back = v.to.startsWith('/') ? await db.prepare('SELECT 1 AS x FROM redirects WHERE from_path = ?1 AND to_url = ?2').bind(normalizePath(v.to.split(/[?#]/)[0]), v.from).first() : null;
  if (back) { flash(c, 'err', 'That would send visitors in a circle: the new URL already redirects back to the old one.'); return c.redirect('/admin/redirects', 303); }
  await db.prepare('INSERT INTO redirects (from_path, to_url, status, created_at, created_by) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(from_path) DO UPDATE SET to_url = ?2, status = ?3, created_at = ?4, created_by = ?5')
    .bind(v.from, v.to, v.status, Date.now(), who(c)).run();
  flash(c, 'ok', `Redirect saved: ${v.from} → ${v.to}`);
  return c.redirect('/admin/redirects', 303);
});

r.post('/delete', async (c) => {
  const f = await c.req.parseBody();
  await c.env.DB.prepare('DELETE FROM redirects WHERE from_path = ?1').bind(normalizePath(str(f.from, 300))).run();
  flash(c, 'ok', 'Redirect deleted.');
  return c.redirect('/admin/redirects', 303);
});

export default r;
