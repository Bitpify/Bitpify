// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { Hono, type Context } from 'hono';
import { raw } from 'hono/html';
import type { AppEnv } from '../../types';
import { flash } from '../../lib/auth';
import { isShipDate } from '../../core/backorders';
import { loadProducts } from '../../core/catalog';
import { loadLocations } from '../../core/locations';
import { createTransfer, deleteDraft, finish, getTransfer, linesOf, listTransfers, MAX_LINES, receiptsOf, receive, saveDetails, saveLines, send, transferNumber, transferState, type Transfer } from '../../lib/transfers';
import { fmtDate, str } from '../../lib/util';
import { BITPIFY_FAVICON } from '../../views/brand';
import { Icon, PageHeader } from '../../views/ui';
import { logActivity, PAGE_SIZE, pageNum, render, who } from './common';
import { PRINT_CSS } from './orderTools';
import { stockItems } from './purchases';

/** Inventory → Transfers (lib/transfers.ts, docs/purchasing.md#transfers): units on their way between two locations. */
const r = new Hono<AppEnv>();
const BASE = '/admin/transfers';
const KEY = 'stock';
const back = (c: Context<AppEnv>, to: string, tone: 'ok' | 'err', msg: string) => { flash(c, tone, msg); return c.redirect(to, 303); };
const units = (n: number) => `${n} unit${n === 1 ? '' : 's'}`;
const load = async (c: Context<AppEnv>) => { const id = Number(c.req.param('id')); return Number.isInteger(id) && id > 0 ? getTransfer(c.env.DB, id) : null; };
const dayText = (day: string | null) => (day ? fmtDate(Date.parse(`${day}T12:00:00Z`), false) : '—');
const late = (t: Transfer) => t.status === 'sent' && !!t.expected_on && t.expected_on < new Date().toISOString().slice(0, 10);
const State = ({ t, l }: { t: Transfer; l: { qty: number; received: number; returned: number } }) => { const s = transferState(t.status, l); return <><span class={`badge ${s.tone}`}>{s.text}</span>{late(t) ? <> <span class="badge b-warn">Late</span></> : null}</>; };

const TABS = [['', 'All'], ['draft', 'Drafts'], ['sent', 'On the way'], ['closed', 'Closed']] as const;
r.get('/', async (c) => {
  const tab = TABS.find(([k]) => k === c.req.query('tab'))?.[0] ?? '', page = pageNum(c);
  const [{ rows, more }, locations] = await Promise.all([listTransfers(c.env.DB, tab, page, PAGE_SIZE), loadLocations(c.env.DB)]);
  const link = (k: string, n = 1) => `${BASE}?${new URLSearchParams({ ...(k ? { tab: k } : {}), ...(n > 1 ? { page: String(n) } : {}) })}`;
  return render(c, 'Transfers', KEY, (
    <div class="page">
      <PageHeader title="Transfers" back="/admin/stock" sub="Units on their way from one of your locations to another. Buyers can’t order them until they arrive.">{locations.length > 1 ? <a class="btn btn-primary" href={`${BASE}/new`}><Icon name="plus" />Create transfer</a> : null}</PageHeader>
      <div class="card card-flush">
        <div class="tabs">{TABS.map(([k, label]) => <a href={link(k)} class={k === tab ? 'on' : ''}>{label}</a>)}</div>
        {rows.length ? (
          <table class="tbl">
            <thead><tr><th>Transfer</th><th>From</th><th>To</th><th>Status</th><th class="num">Received</th><th>Expected</th></tr></thead>
            <tbody>{rows.map((t) => (
              <tr class="click" data-href={`${BASE}/${t.id}`}>
                <td class="nowrap"><a class="strong mono" href={`${BASE}/${t.id}`}>{transferNumber(t.id)}</a><div class="subtle fs-12">{fmtDate(t.sent_at ?? t.created_at, false)}</div></td>
                <td>{t.from_name}</td><td>{t.to_name}</td><td><State t={t} l={t} /></td><td class="num">{t.received} of {t.qty}</td><td class="nowrap">{dayText(t.expected_on)}</td>
              </tr>
            ))}</tbody>
          </table>
        ) : <div class="empty"><b>{tab ? 'None here' : 'No transfers yet'}</b>{locations.length > 1 ? <>Send units from one location to another and tick them off when they arrive. <a href={`${BASE}/new`}>Create transfer</a></> : <>Transfers need two locations. <a href="/admin/settings/locations">Add them in Settings</a></>}</div>}
      </div>
      {page > 1 || more ? <nav class="hstack mt-12" aria-label="Pages">{page > 1 ? <a class="btn btn-plain" href={link(tab, page - 1)}>Previous</a> : null}{more ? <a class="btn btn-plain" href={link(tab, page + 1)}>Next</a> : null}</nav> : null}
    </div>
  ));
});

r.get('/new', async (c) => {
  const locations = await loadLocations(c.env.DB);
  if (locations.length < 2) return back(c, '/admin/settings/locations', 'err', 'Transfers need two locations.');
  const Pick = ({ id, label, at }: { id: string; label: string; at: number }) => <div class="field"><label for={`t-${id}`}>{label}</label><select id={`t-${id}`} name={id}>{locations.map((l, i) => <option value={String(l.id)} selected={i === at}>{l.name}{l.active ? '' : ' (inactive)'}</option>)}</select></div>;
  return render(c, 'Create transfer', KEY, (
    <form class="page-narrow" method="post" action={`${BASE}/new`} data-nosavebar>
      <PageHeader title="Create transfer" back={BASE} sub="Next, you pick the items. The stock changes when you send it." />
      <div class="card"><div class="row"><Pick id="from" label="From" at={0} /><Pick id="to" label="To" at={1} /></div><button class="btn btn-primary" type="submit">Create draft</button></div>
    </form>
  ));
});
r.post('/new', async (c) => {
  const b = await c.req.parseBody(), locations = await loadLocations(c.env.DB), at = (k: string) => locations.find((l) => String(l.id) === str(b[k], 10));
  const from = at('from'), to = at('to');
  if (!from || !to || from.id === to.id) return back(c, `${BASE}/new`, 'err', 'Pick two different locations.');
  const id = await createTransfer(c.env.DB, from.id, to.id);
  await logActivity(c, `transfer created: ${transferNumber(id)}, ${from.name} → ${to.name}`);
  return c.redirect(`${BASE}/${id}`, 303);
});

r.get('/:id{[0-9]+}', async (c) => {
  const t = await load(c), db = c.env.DB;
  if (!t) return c.notFound();
  const draft = t.status === 'draft', base = `${BASE}/${t.id}`;
  const [lines, receipts, products, levels] = await Promise.all([linesOf(db, t), receiptsOf(db, t.id), draft ? loadProducts(db) : [], draft ? db.prepare('SELECT slug, qty FROM stock_levels WHERE location_id = ?1 AND qty > 0').bind(t.from_id).all<{ slug: string; qty: number }>().then((x) => new Map(x.results.map((v) => [v.slug, v.qty]))) : new Map<string, number>()]);
  const on = new Set(lines.map((l) => l.slug)), left = stockItems(products).filter((x) => !on.has(x.slug) && levels.has(x.slug)), names = new Map(lines.map((l) => [l.slug, l.title]));
  const sums = lines.reduce((n, l) => ({ qty: n.qty + l.qty, received: n.received + l.received, returned: n.returned + l.returned }), { qty: 0, received: 0, returned: 0 }), missing = sums.qty - sums.received - sums.returned;
  const short = draft && lines.some((l) => l.there < l.qty), ended = !draft && t.status !== 'sent';
  return render(c, transferNumber(t.id), KEY, (
    <div class="page">
      <PageHeader title={transferNumber(t.id)} back={BASE} sub={`${t.from_name} → ${t.to_name}${t.sent_at ? ` · sent ${fmtDate(t.sent_at, false)}` : ''}`}>
        {lines.length ? <a class="btn" href={`${base}/print`} target="_blank" rel="noopener">Packing list</a> : null}
        {t.status === 'sent' ? <a class="btn btn-primary" href={`${base}/receive`}>Receive units</a> : null}
      </PageHeader>
      <div class="hstack mb-12"><State t={t} l={sums} />{draft ? null : <span class="muted">{sums.received} of {units(sums.qty)} received{sums.returned ? `, ${sums.returned} went back` : ''}{t.status === 'closed' && missing ? `, ${missing} lost` : ''}</span>}</div>
      <div class="cols">
        <div>
          <div class="card card-flush">
            <div class="card-h" style="padding-bottom:10px"><h2>Items</h2><span class="muted">{lines.length || ''}</span></div>
            {lines.length ? (
              <form method="post" action={`${base}/lines`}>
                <table class="tbl po-items">
                  <thead><tr><th>Item</th>{draft ? <th class="num">At {t.from_name}</th> : null}<th style={draft ? 'width:120px' : ''} class={draft ? '' : 'num'}>Units</th>{draft ? null : <><th class="num">Received</th>{sums.returned ? <th class="num">Went back</th> : null}{t.status === 'closed' && missing ? <th class="num">Lost</th> : null}</>}</tr></thead>
                  <tbody>{lines.map((l) => (
                    <tr><td><b>{l.title}</b></td>
                      {draft ? <><td class="num">{l.there}{l.there < l.qty ? <div class="fs-12" style="color:var(--bad)">Too few</div> : null}</td><td><input type="number" name={`qty_${l.slug}`} value={String(l.qty)} min="0" max="100000" aria-label={`Units, ${l.title}`} /></td></>
                        : <><td class="num">{l.qty}</td><td class="num">{l.received}</td>{sums.returned ? <td class="num">{l.returned}</td> : null}{t.status === 'closed' && missing ? <td class="num">{l.qty - l.received - l.returned}</td> : null}</>}</tr>
                  ))}</tbody>
                </table>
                {draft ? <div class="spread" style="padding:12px 16px"><span class="muted fs-13">0 takes an item off.</span><button class="btn" type="submit">Save items</button></div> : null}
              </form>
            ) : <div class="empty"><b>No items yet</b>Pick what goes to {t.to_name} below.</div>}
          </div>
          {draft && lines.length < MAX_LINES ? (
            <div class="card"><h2 class="mb-8">Add items</h2>
              {left.length ? <form method="post" action={`${base}/add`} data-nosavebar><div class="field"><label for="a-items">Items</label><select id="a-items" name="items" multiple size={6} data-picker="products">{left.map((x) => <option value={x.slug}>{x.title}{x.sku ? ` (${x.sku})` : ''} · {levels.get(x.slug)} there</option>)}</select></div><button class="btn" type="submit">Add items</button></form>
                : <p class="muted m-0">{lines.length ? `Everything at ${t.from_name} is on the list.` : `${t.from_name} holds nothing.`}</p>}
            </div>
          ) : null}
          {receipts.length ? <div class="card"><h2 class="mb-8">What arrived</h2>{receipts.map((x) => (
            <div class="person-row"><b>{fmtDate(x.at)}</b><span class="muted"> · {x.by}</span>{x.note ? <div>{x.note}</div> : null}<ul style="margin:6px 0 0;padding-left:18px">{x.items.map((i) => <li>{i.qty} × {names.get(i.slug) ?? i.slug}</li>)}</ul></div>
          ))}</div> : null}
        </div>
        <div>
          {draft && lines.length ? <form class="card" method="post" action={`${base}/send`} data-nosavebar><h2 class="mb-8">Send it</h2><p class="muted mt-0">{units(sums.qty)} leave {t.from_name} and are on the way until {t.to_name} receives them.</p>{short ? <p class="fs-13" style="color:var(--bad)">{t.from_name} doesn’t hold enough of every item.</p> : null}<button class="btn btn-primary" type="submit" disabled={short}>Mark as sent</button></form> : null}
          <form class="card" method="post" action={base}>
            <h2 class="mb-12">Details</h2>
            <div class="field"><label for="d-expected">Expected on</label><input id="d-expected" type="date" name="expected" value={t.expected_on ?? ''} /></div>
            <div class="field"><label for="d-track">Tracking</label><input id="d-track" type="text" name="tracking" value={t.tracking} maxlength={200} /></div>
            <div class="field"><label for="d-note">Note</label><textarea id="d-note" name="note" rows={3} maxlength={2000}>{t.note}</textarea><span class="hint">On the packing list.</span></div>
            <button class="btn" type="submit">Save details</button>
          </form>
          {draft ? <form class="card" method="post" action={`${base}/delete`} data-confirm="Delete this draft? Nothing was sent, so the stock stays as it is."><button class="btn btn-critical" type="submit">Delete draft</button></form> : null}
          {t.status === 'sent' ? (
            <div class="card"><h2 class="mb-8">{sums.received ? 'The rest isn’t arriving' : 'Not arriving'}</h2>
              <p class="muted">{units(missing)} still on the way.</p>
              <div class="hstack">
                <form class="inline" method="post" action={`${base}/back`} data-confirm={`Put ${units(missing)} back at ${t.from_name}? Do this when they really are there.`}><button class="btn" type="submit">Back to {t.from_name}</button></form>
                <form class="inline" method="post" action={`${base}/lost`} data-confirm={`Write off ${units(missing)}? They are taken out of your stock for good.`}><button class="btn btn-plain" type="submit">They are lost</button></form>
              </div></div>
          ) : null}
          {ended ? <p class="muted">Ended {fmtDate(t.closed_at)}.</p> : null}
        </div>
      </div>
    </div>
  ));
});

r.post('/:id{[0-9]+}', async (c) => {
  const t = await load(c);
  if (!t) return c.notFound();
  const b = await c.req.parseBody(), expected = str(b.expected, 10);
  if (expected && !isShipDate(expected)) return back(c, `${BASE}/${t.id}`, 'err', 'Pick a date from the calendar.');
  await saveDetails(c.env.DB, t.id, { tracking: str(b.tracking, 200), expected_on: expected || null, note: String(b.note ?? '').replace(/\r\n?/g, '\n').trim().slice(0, 2000) });
  await logActivity(c, `transfer edited: ${transferNumber(t.id)}`);
  return back(c, `${BASE}/${t.id}`, 'ok', 'Saved.');
});
r.post('/:id{[0-9]+}/add', async (c) => {
  const t = await load(c);
  if (!t) return c.notFound();
  const b = await c.req.parseBody({ all: true }), wanted = new Set((Array.isArray(b.items) ? b.items : b.items === undefined ? [] : [b.items]).map(String));
  const on = new Set((await linesOf(c.env.DB, t)).map((l) => l.slug)), items = stockItems(await loadProducts(c.env.DB)).filter((x) => wanted.has(x.slug) && !on.has(x.slug)).map((x) => ({ slug: x.slug, title: x.title, qty: 1 }));
  if (!items.length) return back(c, `${BASE}/${t.id}`, 'err', 'Pick at least one item.');
  await saveLines(c.env.DB, t.id, items);
  return back(c, `${BASE}/${t.id}`, 'ok', 'Added. Now enter how many of each.');
});
/** The whole numbers typed under `prefix`, for the items of the transfer. */
const counts = (b: Record<string, unknown>, prefix: string, slugs: readonly { slug: string; title: string }[]): { slug: string; title: string; qty: number }[] | string => {
  const out: { slug: string; title: string; qty: number }[] = [];
  for (const l of slugs) {
    if (b[prefix + l.slug] === undefined) continue;
    const s = str(b[prefix + l.slug], 7) || '0';
    if (!/^\d{1,6}$/.test(s) || Number(s) > 100_000) return `${l.title}: enter a whole number up to 100000.`;
    out.push({ slug: l.slug, title: l.title, qty: Number(s) });
  }
  return out;
};
r.post('/:id{[0-9]+}/lines', async (c) => {
  const t = await load(c);
  if (!t) return c.notFound();
  const to = `${BASE}/${t.id}`, list = counts(await c.req.parseBody(), 'qty_', await linesOf(c.env.DB, t));
  if (typeof list === 'string') return back(c, to, 'err', list);
  if (t.status !== 'draft') return back(c, to, 'err', 'It was sent, so its items can’t change.');
  await saveLines(c.env.DB, t.id, list);
  return back(c, to, 'ok', 'Items saved.');
});
const step = (what: string, run: (c: Context<AppEnv>, t: Transfer) => Promise<string | null>, done: (t: Transfer) => string) => async (c: Context<AppEnv>) => {
  const t = await load(c);
  if (!t) return c.notFound();
  const bad = await run(c, t);
  if (!bad) await logActivity(c, `transfer ${what}: ${transferNumber(t.id)}, ${t.from_name} → ${t.to_name}`);
  return back(c, `${BASE}/${t.id}`, bad ? 'err' : 'ok', bad ?? done(t));
};
r.post('/:id{[0-9]+}/send', step('sent', (c, t) => send(c.env.DB, t.id), (t) => `Sent. The units left ${t.from_name}.`));
r.post('/:id{[0-9]+}/back', step('sent back', (c, t) => finish(c.env.DB, t.id, 'back'), (t) => `The units are at ${t.from_name} again.`));
r.post('/:id{[0-9]+}/lost', step('closed with units lost', (c, t) => finish(c.env.DB, t.id, 'lost'), () => 'Closed. The missing units were written off.'));
r.post('/:id{[0-9]+}/delete', async (c) => {
  const t = await load(c);
  if (!t) return c.notFound();
  if (!(await deleteDraft(c.env.DB, t.id))) return back(c, `${BASE}/${t.id}`, 'err', 'Only a draft can be deleted.');
  await logActivity(c, `transfer draft deleted: ${transferNumber(t.id)}`);
  return back(c, BASE, 'ok', `${transferNumber(t.id)} deleted.`);
});

r.get('/:id{[0-9]+}/receive', async (c) => {
  const t = await load(c);
  if (!t) return c.notFound();
  if (t.status !== 'sent') return back(c, `${BASE}/${t.id}`, 'err', 'This transfer isn’t on the way.');
  const lines = (await linesOf(c.env.DB, t)).filter((l) => l.qty > l.received + l.returned);
  return render(c, `Receive ${transferNumber(t.id)}`, KEY, (
    <form class="page" method="post" action={`${BASE}/${t.id}/receive`} data-nosavebar>
      <PageHeader title={`Receive ${transferNumber(t.id)}`} back={`${BASE}/${t.id}`} sub={`Enter what really arrived at ${t.to_name}.`} />
      <input type="hidden" name="token" value={crypto.randomUUID()} />
      <div class="card card-flush"><table class="tbl">
        <thead><tr><th>Item</th><th class="num">On the way</th><th style="width:140px">Arrived now</th></tr></thead>
        <tbody>{lines.map((l) => { const n = l.qty - l.received - l.returned; return <tr><td><b>{l.title}</b></td><td class="num">{n}</td><td><input type="number" name={`got_${l.slug}`} value={String(n)} min="0" max={String(n)} aria-label={`Arrived now, ${l.title}`} /></td></tr>; })}</tbody>
      </table></div>
      <div class="card"><div class="field"><label for="g-note">Note</label><input id="g-note" type="text" name="note" maxlength={300} /></div><button class="btn btn-primary" type="submit">Receive units</button></div>
    </form>
  ));
});
r.post('/:id{[0-9]+}/receive', async (c) => {
  const t = await load(c);
  if (!t) return c.notFound();
  const b = await c.req.parseBody(), to = `${BASE}/${t.id}`, token = str(b.token, 36), again = t.status === 'sent' ? `${to}/receive` : to;
  if (!/^[0-9a-f-]{36}$/.test(token)) return back(c, again, 'err', 'Reload the page and try again.');
  const list = counts(b, 'got_', await linesOf(c.env.DB, t));
  if (typeof list === 'string') return back(c, again, 'err', list);
  const res = await receive(c.env.DB, t.id, { token, items: list.filter((x) => x.qty).map(({ slug, qty }) => ({ slug, qty })), by: who(c), note: str(b.note, 300) });
  if (!res.ok) return back(c, again, 'err', res.error);
  await logActivity(c, `transfer received: ${transferNumber(t.id)}, ${units(res.units)} at ${t.to_name}`);
  return back(c, to, 'ok', `${units(res.units)} received.${res.filled ? ` ${res.filled} set aside for waiting orders.` : ''}${res.done ? ' Everything is there, so the transfer is closed.' : ''}`);
});

r.get('/:id{[0-9]+}/print', async (c) => {
  const t = await load(c);
  if (!t) return c.notFound();
  const lines = await linesOf(c.env.DB, t);
  const html = '<!DOCTYPE html>' + await (
    <html lang="en">
      <head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /><meta name="robots" content="noindex" /><title>{`Transfer ${transferNumber(t.id)}`}</title><link rel="icon" href={BITPIFY_FAVICON} /><style>{raw(PRINT_CSS)}</style></head>
      <body>
        <div class="bar"><a href={`${BASE}/${t.id}`}>Back</a><button type="button" data-print>Print</button></div>
        <section class="doc">
          <div class="head"><div><h1>Transfer</h1><div>{c.var.settings.store_name}</div></div><div class="meta"><b class="mono">{transferNumber(t.id)}</b><br />{fmtDate(t.sent_at ?? t.created_at, false)}</div></div>
          <div class="cols"><div><h2>From</h2><b>{t.from_name}</b></div><div><h2>To</h2><b>{t.to_name}</b></div>{t.tracking ? <div><h2>Tracking</h2>{t.tracking}</div> : null}</div>
          <table><thead><tr><th>Item</th><th class="num">Units</th><th class="num">Packed</th><th class="num">Arrived</th></tr></thead>
            <tbody>{lines.map((l) => <tr><td>{l.title}</td><td class="num">{l.qty}</td><td class="num"><span class="tick"></span></td><td class="num"><span class="tick"></span></td></tr>)}</tbody></table>
          {t.note ? <div class="note">{t.note}</div> : null}
        </section>
        <script src="/js/admin.js" defer></script>
      </body>
    </html>
  ).toString();
  return c.html(html, 200, { 'cache-control': 'no-store' });
});

export default r;
