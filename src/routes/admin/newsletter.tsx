// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { eidx, subscriberEmail } from '../../lib/pii';
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { AppEnv, Settings } from '../../types';
import { darkEmail, emailLogoUrl, emailStyle } from '../../core/emailLook';
import { flash } from '../../lib/auth';
import { newId } from '../../lib/crypto';
import { campaignEmail, cartReminderEmail, marketingEmail, renderLite, sendMail } from '../../lib/mail';
import { audienceSize, startCampaign, subscribe, unsubscribe } from '../../lib/newsletter';
import { linkStats, loadAutomations, renderEmail, type Automation, type AutomationKey } from '../../lib/email';
import {
  applyOp, BLOCK_TYPES, blocksFromForm, MAX_BLOCKS, parseBlocks, TEMPLATES, utmName, type Block,
} from '../../core/emailBlocks';
import { loadProducts, productImageUrl } from '../../core/catalog';
import { fmtDate, fromTzInput, isEmail, now, str, toTzInput } from '../../lib/util';
import { raw } from 'hono/html';
import { Banner, EmptyState, Icon, PageHeader, Pager } from '../../views/ui';
import { logAccess, logActivity, PAGE_SIZE, pageNum, render, who } from './common';
import { canOpen } from '../../lib/permissions';

/**
 * Bitpify Email (Shopify Email is the reference): campaigns built from blocks,
 * templates, preview text, test sends, scheduling, two automations (welcome
 * and win-back), click counts per link, and the subscriber list. Sending and
 * rendering live in lib/newsletter.ts and lib/email.ts.
 */
const r = new Hono<AppEnv>();

type Campaign = {
  id: string; subject: string; body: string; status: 'draft' | 'sending' | 'sent'; total: number; sent_count: number;
  created_at: number; started_at: number | null; sent_at: number | null; segment_id: string | null; segment_name: string | null;
  blocks: string | null; preheader: string; scheduled_at: number | null; utm: number;
};

const statusOf = (cp: Campaign): [string, string] =>
  cp.status === 'sent' ? ['b-ok', 'Sent'] : cp.status === 'sending' ? ['b-warn', 'Sending'] : cp.scheduled_at ? ['b-info', 'Scheduled'] : ['', 'Draft'];

/** A campaign written before Bitpify Email opens in the editor as one text block. */
const blocksOf = (cp: Pick<Campaign, 'blocks' | 'body'>): Block[] => (cp.blocks ? parseBlocks(cp.blocks) : cp.body ? [{ t: 'text', text: cp.body }] : []);

r.get('/', async (c) => {
  const db = c.env.DB;
  const tabQ = c.req.query('tab');
  const tab = tabQ === 'subscribers' || tabQ === 'automations' ? tabQ : 'campaigns';
  const [counts, camps, clicks, bounced] = await db.batch<any>([
    db.prepare('SELECT status, COUNT(*) AS n FROM cms_subscribers GROUP BY status'),
    db.prepare('SELECT * FROM cms_campaigns ORDER BY COALESCE(sent_at, started_at, scheduled_at, created_at) DESC LIMIT 50'),
    db.prepare("SELECT substr(owner, 3) AS id, SUM(clicks) AS n FROM cms_email_links WHERE owner LIKE 'c:%' GROUP BY owner"),
    db.prepare('SELECT COUNT(*) AS n FROM cms_subscribers WHERE suppressed IS NOT NULL'),
  ]);
  const n = (st: string) => (counts.results as any[]).find((x) => x.status === st)?.n ?? 0;
  const clickN = new Map((clicks.results as any[]).map((x) => [x.id, x.n as number]));
  let subs: any[] = [];
  const page = pageNum(c);
  const q = str(c.req.query('q'), 100);
  const st = ['subscribed', 'pending', 'unsubscribed'].includes(c.req.query('st') || '') ? c.req.query('st')! : '';
  if (tab === 'subscribers') {
    const where = ['1=1']; const binds: any[] = [];
    if (st) { where.push('status = ?'); binds.push(st); }
    // Addresses are sealed: search by exact email (its blind index).
    if (q) { where.push('email = ?'); binds.push(isEmail(q) ? await eidx(q) : '-'); }
    subs = (await db.prepare(`SELECT * FROM cms_subscribers WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT ? OFFSET ?`).bind(...binds, PAGE_SIZE + 1, (page - 1) * PAGE_SIZE).all()).results;
    for (const x of subs) x.address = await subscriberEmail(x);
    if (subs.length) await logAccess(c, 'Viewed subscribers list', `page ${page}${st ? ` · ${st}` : ''}`);
  }
  const autos = tab === 'automations' ? await loadAutomations(db) : null;
  return render(c, 'Bitpify Email', 'newsletter', (
    <div class="page">
      <PageHeader title="Bitpify Email" sub="Campaigns and automated emails to your subscribers, sent through your own Resend account.">
        {canOpen(c.var.admin!, '/admin/newsletter/export.csv') ? <a class="btn" href="/admin/newsletter/export.csv">Export subscribers</a> : null}
        <a class="btn btn-primary" href="/admin/newsletter/campaigns/new"><Icon name="plus" />Create campaign</a>
      </PageHeader>
      {!c.env.RESEND_WEBHOOK_SECRET ? (
        <Banner tone="info" id="email-bounce" title="Bounce protection is off.">
          Add Resend's webhook signing secret in <a href="/admin/settings/notifications">Settings → Notifications</a> so addresses that bounce or report spam stop getting your emails. It keeps your sender reputation healthy.
        </Banner>
      ) : null}
      <div class="stats" style="grid-template-columns:repeat(4,1fr)">
        <div class="card stat"><div class="lbl">Subscribed</div><div class="val">{n('subscribed')}</div></div>
        <div class="card stat"><div class="lbl">Awaiting confirmation</div><div class="val">{n('pending')}</div></div>
        <div class="card stat"><div class="lbl">Unsubscribed</div><div class="val">{n('unsubscribed')}</div></div>
        <div class="card stat"><div class="lbl">Bounced or complained</div><div class="val">{(bounced.results as any[])[0]?.n ?? 0}</div></div>
      </div>
      <div class="card card-flush">
        <nav class="tabs" aria-label="Bitpify Email">
          <a href="/admin/newsletter" class={tab === 'campaigns' ? 'on' : ''} aria-current={tab === 'campaigns' ? 'page' : undefined}>Campaigns</a>
          <a href="/admin/newsletter?tab=automations" class={tab === 'automations' ? 'on' : ''} aria-current={tab === 'automations' ? 'page' : undefined}>Automations</a>
          <a href="/admin/newsletter?tab=subscribers" class={tab === 'subscribers' ? 'on' : ''} aria-current={tab === 'subscribers' ? 'page' : undefined}>Subscribers</a>
        </nav>
        {tab === 'campaigns' ? (
          camps.results.length ? (
            <table class="tbl">
              <thead><tr><th>Campaign</th><th>Status</th><th class="num">Sent</th><th class="num">Clicks</th><th>Date</th></tr></thead>
              <tbody>
                {(camps.results as Campaign[]).map((cp) => {
                  const [tone, label] = statusOf(cp);
                  return (
                    <tr class="click" data-href={`/admin/newsletter/campaigns/${cp.id}`}>
                      <td><a class="strong" href={`/admin/newsletter/campaigns/${cp.id}`}>{cp.subject || 'Untitled campaign'}</a>{cp.segment_name ? <div class="subtle fs-12">{cp.segment_name}</div> : null}</td>
                      <td><span class={`badge ${tone}`}>{label}</span></td>
                      <td class="num">{cp.status === 'draft' ? '—' : `${cp.sent_count} / ${cp.total}`}</td>
                      <td class="num">{cp.status === 'draft' ? '—' : clickN.get(cp.id) ?? 0}</td>
                      <td class="muted nowrap">{cp.status === 'draft' && cp.scheduled_at ? `Sends ${fmtDate(cp.scheduled_at)}` : fmtDate(cp.sent_at || cp.started_at || cp.created_at)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : <EmptyState title="No campaigns yet" action={{ label: 'Create campaign', href: '/admin/newsletter/campaigns/new' }}>Pick a template, add your products and send it to {n('subscribed')} subscribers.</EmptyState>
        ) : tab === 'automations' ? (
          <div class="auto-grid">
            {(['welcome', 'winback', 'abandoned'] as AutomationKey[]).map((k) => <AutomationCard a={autos![k]} />)}
          </div>
        ) : (
          <>
            <form class="toolbar" method="get">
              <input type="hidden" name="tab" value="subscribers" />
              <select name="st" style="width:180px" aria-label="Status"><option value="">All statuses</option>{['subscribed', 'pending', 'unsubscribed'].map((x) => <option value={x} selected={st === x}>{x}</option>)}</select>
              <input type="search" name="q" value={q} placeholder="Search email" aria-label="Search email" />
              <button class="btn">Filter</button>
            </form>
            <form class="toolbar" method="post" action="/admin/newsletter/add" style="background:var(--bg-2)">
              <input type="email" name="email" placeholder="Add subscriber by email (sends a confirmation email)" aria-label="Email to invite" required />
              <button class="btn" type="submit">Invite</button>
            </form>
            {subs.length ? (
              <table class="tbl">
                <thead><tr><th>Email</th><th>Status</th><th>Source</th><th>Joined</th><th></th></tr></thead>
                <tbody>
                  {subs.slice(0, PAGE_SIZE).map((x) => (
                    <tr>
                      <td>{x.address}</td>
                      <td>
                        <span class={`badge ${x.status === 'subscribed' ? 'b-ok' : x.status === 'pending' ? 'b-warn' : ''}`}>{x.status}</span>
                        {x.suppressed ? <span class="badge b-bad ml-8">{x.suppressed === 'bounce' ? 'Bounced' : 'Marked as spam'}</span> : null}
                      </td>
                      <td class="muted">{x.source}</td>
                      <td class="muted">{fmtDate(x.created_at, false)}</td>
                      <td class="num">{x.status !== 'unsubscribed' ? <form class="inline" method="post" action="/admin/newsletter/remove"><input type="hidden" name="email" value={x.email} /><button class="btn btn-plain" type="submit">Unsubscribe</button></form> : null}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : <div class="empty"><b>No subscribers yet</b>People appear here when they sign up with the form in your shop footer.</div>}
            <Pager page={page} hasNext={subs.length > PAGE_SIZE} base={`/admin/newsletter?tab=subscribers&st=${st}&q=${encodeURIComponent(q)}`} />
          </>
        )}
      </div>
    </div>
  ));
});

const AUTO_ABOUT: Record<AutomationKey, { name: string; about: string }> = {
  welcome: { name: 'Welcome new subscribers', about: 'Sent once, right after someone confirms their subscription.' },
  winback: { name: 'Win back past customers', about: 'Sent once to a subscribed customer whose last order was a while ago.' },
  abandoned: { name: 'Abandoned checkout', about: 'Sent once, a few hours after a shopper leaves checkout without sending the order, with their cart and a link back to it.' },
};

const AutomationCard = ({ a }: { a: Automation }) => (
  <div class="auto-card">
    <div class="spread">
      <b>{AUTO_ABOUT[a.key].name}</b>
      <span class={`badge ${a.enabled ? 'b-ok' : ''}`}>{a.enabled ? 'On' : 'Off'}</span>
    </div>
    <p class="muted">{AUTO_ABOUT[a.key].about}{a.key === 'winback' ? ` After ${a.days} days.` : a.key === 'abandoned' ? ` After ${a.hours} hour${a.hours === 1 ? '' : 's'}.` : ''}</p>
    <p class="subtle fs-12">“{a.subject}” · sent {a.sent_count} time{a.sent_count === 1 ? '' : 's'}</p>
    <a class="btn" href={`/admin/newsletter/automations/${a.key}`}>Edit</a>
  </div>
);

r.get('/export.csv', async (c) => {
  const { results } = await c.env.DB.prepare("SELECT email, pii, status, source, created_at, confirmed_at FROM cms_subscribers WHERE status = 'subscribed' ORDER BY created_at").all<any>();
  await logAccess(c, 'Exported subscribers CSV', `${results.length} subscribers`);
  for (const x of results) x.address = await subscriberEmail(x);
  const rows = results.map((x) => [x.address, x.status, x.source, new Date(x.created_at).toISOString(), x.confirmed_at ? new Date(x.confirmed_at).toISOString() : ''].join(','));
  return c.body(['email,status,source,created_at,confirmed_at', ...rows].join('\n'), 200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="subscribers.csv"' });
});

r.post('/add', async (c) => {
  const f = await c.req.parseBody();
  const email = str(f.email, 254).toLowerCase();
  if (!isEmail(email)) { flash(c, 'err', 'Enter an email like name@example.com.', { field: 'email' }); return c.redirect('/admin/newsletter?tab=subscribers', 303); }
  const res = await subscribe(c.env, c.var.settings, email, `staff:${who(c)}`, false);
  flash(c, 'ok', res === 'already' ? 'Already subscribed.' : 'Confirmation email sent.');
  return c.redirect('/admin/newsletter?tab=subscribers', 303);
});

r.post('/remove', async (c) => {
  const f = await c.req.parseBody();
  // The form posts the stored key (blind index), never the address.
  await unsubscribe(c.env.DB, str(f.email, 64));
  flash(c, 'ok', 'Unsubscribed.');
  return c.redirect('/admin/newsletter?tab=subscribers', 303);
});

// ── Block editor (campaigns and automations) ─────────────────────────────
type Choices = { products: { slug: string; name: string }[]; codes: string[]; images: string[] };

async function choices(c: Context<AppEnv>): Promise<Choices> {
  const products = await loadProducts(c.env.DB, { status: 'active' });
  const t = Date.now();
  const { results } = await c.env.DB.prepare("SELECT code FROM discounts WHERE active = 1 AND code IS NOT NULL AND (ends_at IS NULL OR ends_at > ?) ORDER BY code").bind(t).all<{ code: string }>();
  return {
    products: products.map((p) => ({ slug: p.slug, name: p.name })).sort((a, b) => a.name.localeCompare(b.name)),
    codes: results.map((x) => x.code),
    images: [...new Set(products.flatMap((p) => p.images.map((i) => productImageUrl(i)).filter(Boolean)))].slice(0, 200),
  };
}

const TYPE_LABEL = Object.fromEntries(BLOCK_TYPES.map((x) => [x.t, x.label])) as Record<Block['t'], string>;

/** The block list as form fields, with move, remove and add buttons (no JavaScript needed). */
const BlockEditor = ({ blocks, ch }: { blocks: Block[]; ch: Choices }) => (
  <div class="blocks">
    {blocks.map((b, i) => {
      const id = (f: string) => `b${i}-${f}`;
      const name = (f: string) => `b${i}.${f}`;
      return (
        <fieldset class="block" id={`block-${i}`}>
          <legend class="sr-only">Block {i + 1}: {TYPE_LABEL[b.t]}</legend>
          <input type="hidden" name={name('t')} value={b.t} />
          <div class="block-h">
            <b>{TYPE_LABEL[b.t]}</b>
            <span class="block-tools">
              <button class="btn btn-plain btn-sm" type="submit" name="op" value={`up:${i}`} disabled={i === 0} aria-label={`Move block ${i + 1} up`}>↑</button>
              <button class="btn btn-plain btn-sm" type="submit" name="op" value={`down:${i}`} disabled={i === blocks.length - 1} aria-label={`Move block ${i + 1} down`}>↓</button>
              <button class="btn btn-plain btn-sm" type="submit" name="op" value={`remove:${i}`} aria-label={`Remove block ${i + 1}`}>Remove</button>
            </span>
          </div>
          {b.t === 'heading' ? <div class="field"><label for={id('text')}>Heading</label><input id={id('text')} type="text" name={name('text')} value={b.text} maxlength={150} /></div> : null}
          {b.t === 'text' ? (
            <div class="field"><label for={id('text')}>Text</label><textarea id={id('text')} name={name('text')} rows={6} maxlength={5000}>{b.text}</textarea>
              <span class="hint">Blank line = new paragraph. **bold**, [link text](https://… or /shop).</span></div>
          ) : null}
          {b.t === 'image' ? (
            <>
              <div class="field"><label for={id('src')}>Image address</label><input id={id('src')} type="text" name={name('src')} value={b.src} maxlength={1000} list="email-images" placeholder="/media/… or https://…" />
                <span class="hint">A product photo from the list, or any https:// image.</span></div>
              <div class="row">
                <div class="field"><label for={id('alt')}>Description (alt text)</label><input id={id('alt')} type="text" name={name('alt')} value={b.alt} maxlength={200} /></div>
                <div class="field"><label for={id('href')}>Link (optional)</label><input id={id('href')} type="text" name={name('href')} value={b.href} maxlength={1000} placeholder="/shop" /></div>
              </div>
            </>
          ) : null}
          {b.t === 'button' ? (
            <div class="row">
              <div class="field"><label for={id('label')}>Button text</label><input id={id('label')} type="text" name={name('label')} value={b.label} maxlength={60} /></div>
              <div class="field"><label for={id('href')}>Link</label><input id={id('href')} type="text" name={name('href')} value={b.href} maxlength={1000} placeholder="/shop or https://…" /></div>
            </div>
          ) : null}
          {b.t === 'product' ? (
            <div class="field"><label for={id('slug')}>Product</label>
              <select id={id('slug')} name={name('slug')}>
                <option value="">Choose a product</option>
                {ch.products.map((p) => <option value={p.slug} selected={p.slug === b.slug}>{p.name}</option>)}
              </select>
              <span class="hint">Shows its photo, price and a Shop now link. Only active products.</span></div>
          ) : null}
          {b.t === 'discount' ? (
            <div class="row">
              <div class="field"><label for={id('code')}>Discount code</label>
                <select id={id('code')} name={name('code')}>
                  <option value="">Choose a code</option>
                  {[...new Set([...ch.codes, ...(b.code ? [b.code] : [])])].map((code) => <option value={code} selected={code === b.code}>{code}</option>)}
                </select>
                {ch.codes.length ? null : <span class="hint">No active codes yet: create one in <a href="/admin/discounts">Discounts</a>.</span>}</div>
              <div class="field"><label for={id('note')}>Text above the code</label><input id={id('note')} type="text" name={name('note')} value={b.note} maxlength={200} placeholder="Use this code at checkout" /></div>
            </div>
          ) : null}
          {b.t === 'divider' ? <p class="muted m-0">A thin line between sections.</p> : null}
        </fieldset>
      );
    })}
    {blocks.length < MAX_BLOCKS ? (
      <div class="block-add" role="group" aria-label="Add a block">
        <span class="muted">Add</span>
        {BLOCK_TYPES.map((x) => <button class="btn btn-sm" type="submit" name="op" value={`add:${x.t}`}><Icon name="plus" />{x.label}</button>)}
      </div>
    ) : <p class="hint">Up to {MAX_BLOCKS} blocks.</p>}
    <datalist id="email-images">{ch.images.map((src) => <option value={src} />)}</datalist>
  </div>
);

/** Email preview: the rendered blocks on white, like an inbox shows them. */
const Preview = ({ subject, preheader, html, from, s }: { subject: string; preheader: string; html: string; from: string; s?: Settings }) => {
  const dark = !!s && emailStyle(s.email_style) === 'dark';
  const logo = s ? emailLogoUrl(s.email_logo) : '';
  return (
    <section class="card email-preview" aria-labelledby="pv-h">
      <h2 id="pv-h" class="mb-8">Preview</h2>
      <div class="inbox-line"><b>{from}</b><span>{subject || 'No subject yet'}</span><span class="subtle">{preheader}</span></div>
      <div class={dark ? 'email-canvas email-dark' : 'email-canvas'}>
        <div class="email-bar">{logo ? <img src={logo} alt={from} /> : from}</div>
        {html ? raw(dark ? darkEmail(html) : html) : <p style="color:#71717a">Add blocks to see your email here.</p>}
      </div>
    </section>
  );
};

/**
 * A save from the editor: read the fields, apply the button that was pressed
 * (add, move, remove), and say where to scroll back to.
 */
function readEditor(f: Record<string, unknown>) {
  const op = str(f.op, 30) || 'save';
  const { blocks, focus } = applyOp(blocksFromForm(f), op);
  return { blocks, focus, op, subject: str(f.subject, 150), preheader: str(f.preheader, 150) };
}

// ── Campaigns ────────────────────────────────────────────────────────────
const segmentList = async (c: any) => (await c.env.DB.prepare('SELECT id, name FROM customer_segments ORDER BY name').all()).results as { id: string; name: string }[];
/** A posted segment id, or null for everyone; an unknown id is refused by the caller. */
const segmentId = async (c: any, v: unknown): Promise<string | null | false> => {
  const id = str(v, 40);
  if (!id) return null;
  return (await c.env.DB.prepare('SELECT 1 FROM customer_segments WHERE id = ?').bind(id).first()) ? id : false;
};
const loadCampaign = (c: Context<AppEnv>) => c.env.DB.prepare('SELECT * FROM cms_campaigns WHERE id = ?').bind(c.req.param('id')).first<Campaign>();

r.get('/campaigns/new', (c) => render(c, 'Create campaign', 'newsletter', (
  <div class="page">
    <PageHeader title="Create campaign" back="/admin/newsletter" sub="Pick a starting point. You can change every block afterwards." />
    <div class="tpl-grid">
      {TEMPLATES.map((t) => (
        <form method="post" action="/admin/newsletter/campaigns/new" class="card tpl-card">
          <input type="hidden" name="template" value={t.id} />
          <b>{t.name}</b>
          <p class="muted">{t.about}</p>
          <p class="subtle fs-12">{t.blocks.map((b) => TYPE_LABEL[b.t]).join(' · ')}</p>
          <button class="btn btn-primary" type="submit">Use template</button>
        </form>
      ))}
    </div>
  </div>
)));

r.post('/campaigns/new', async (c) => {
  const f = await c.req.parseBody();
  const id = newId();
  const tpl = TEMPLATES.find((t) => t.id === f.template);
  // A posted subject and body (older forms, the API of earlier versions) become one text block.
  const blocks: Block[] = tpl ? tpl.blocks : [{ t: 'text', text: str(f.body, 5000) }];
  const seg = await segmentId(c, f.segment_id);
  if (seg === false) { flash(c, 'err', 'That segment no longer exists.'); return c.redirect('/admin/newsletter/campaigns/new', 303); }
  await c.env.DB.prepare('INSERT INTO cms_campaigns (id, subject, body, created_at, segment_id, blocks, preheader) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(id, tpl ? tpl.subject : str(f.subject, 150), tpl ? '' : str(f.body, 20000), now(), seg, JSON.stringify(blocks), tpl?.preheader ?? '').run();
  await logActivity(c, `email campaign created: ${id}`);
  return c.redirect(`/admin/newsletter/campaigns/${id}`, 303);
});

r.get('/campaigns/:id', async (c) => {
  const cp = await loadCampaign(c);
  if (!cp) return c.notFound();
  const s = c.var.settings;
  const blocks = blocksOf(cp);
  const preview = cp.blocks ? (await renderEmail(c.env, blocks, {})).html : renderLite(cp.body);
  if (cp.status === 'draft') {
    const [ch, segments, audN] = await Promise.all([choices(c), segmentList(c), audienceSize(c.env.DB, cp.segment_id)]);
    const segName = cp.segment_id ? segments.find((x) => x.id === cp.segment_id)?.name : null;
    return render(c, cp.subject || 'Edit campaign', 'newsletter', (
      <div class="page page-wide">
        <PageHeader title={cp.subject || 'Untitled campaign'} back="/admin/newsletter" sub={<span class={`badge ${statusOf(cp)[0]}`}>{statusOf(cp)[1]}{cp.scheduled_at ? `: ${fmtDate(cp.scheduled_at)}` : ''}</span>} />
        <div class="email-cols">
          <form id="cp-form" method="post" action={`/admin/newsletter/campaigns/${cp.id}`}>
            {/* Enter in a field saves; it never presses a block button. */}
            <button type="submit" name="op" value="save" class="sr-only" tabindex={-1} aria-hidden="true">Save</button>
            <section class="card" aria-labelledby="cp-h">
              <h2 id="cp-h" class="mb-12">Email</h2>
              <div class="field"><label for="subject">Subject</label><input id="subject" type="text" name="subject" required maxlength={150} value={cp.subject} placeholder="New drop: silver rounds are back" /></div>
              <div class="field"><label for="preheader">Preview text</label><input id="preheader" type="text" name="preheader" maxlength={150} value={cp.preheader} placeholder="Shown after the subject in most inboxes" /></div>
              <div class="row">
                <div class="field">
                  <label for="segment">Audience</label>
                  <select id="segment" name="segment_id">
                    <option value="">All confirmed subscribers</option>
                    {segments.map((x) => <option value={x.id} selected={cp.segment_id === x.id}>{x.name}</option>)}
                  </select>
                  <span class="hint">A segment (Customers → Segments) narrows it to the subscribers who match it when sending starts.</span>
                </div>
                <div class="field">
                  <span class="label">Links</span>
                  <label class="check"><input type="checkbox" name="utm" value="1" checked={!!cp.utm} /> Add UTM tags to links to your shop</label>
                  <span class="hint">utm_source=bitpify, utm_medium=email, utm_campaign={utmName(cp.subject || 'email')}.</span>
                </div>
              </div>
            </section>
            <section class="card" aria-labelledby="bl-h">
              <h2 id="bl-h" class="mb-12">Content</h2>
              <BlockEditor blocks={blocks} ch={ch} />
            </section>
            <div class="hstack"><button class="btn btn-primary" type="submit" name="op" value="save">Save</button><span class="hint">Changes show in the preview after saving.</span></div>
          </form>
          <div>
            <Preview subject={cp.subject} preheader={cp.preheader} html={preview} from={s.store_name} s={s} />
            <form class="card" method="post" action={`/admin/newsletter/campaigns/${cp.id}/test`}>
              <h2 class="mb-12">Send a test</h2>
              <div class="field"><label for="test-email">Email</label><input id="test-email" type="email" name="email" required value={c.var.admin!.email} /></div>
              <button class="btn btn-block" type="submit">Send test</button>
            </form>
            <section class="card" aria-labelledby="send-h">
              <h2 id="send-h" class="mb-8">Send</h2>
              {audN === null
                ? <p class="muted">The segment for this campaign was deleted. Choose another audience and save.</p>
                : <p class="muted">Goes to {audN} confirmed subscriber{audN === 1 ? '' : 's'}{segName ? <> in the segment <b>{segName}</b></> : null}, 40 per minute.</p>}
              <form method="post" action={`/admin/newsletter/campaigns/${cp.id}/send`} data-confirm={`Send “${cp.subject}” to ${audN ?? 0} subscribers now? This can't be undone.`}>
                <button class="btn btn-primary btn-block" type="submit" disabled={!audN || !cp.subject}>Send now</button>
              </form>
              <hr />
              {cp.scheduled_at ? (
                <form method="post" action={`/admin/newsletter/campaigns/${cp.id}/unschedule`}>
                  <p class="m-0 mb-8">Scheduled for <b>{fmtDate(cp.scheduled_at)}</b> ({s.time_zone}).</p>
                  <button class="btn btn-block" type="submit">Cancel schedule</button>
                </form>
              ) : (
                <form method="post" action={`/admin/newsletter/campaigns/${cp.id}/schedule`}>
                  <div class="field"><label for="when">Schedule for later</label><input id="when" type="datetime-local" name="when" required min={toTzInput(Date.now())} /><span class="hint">Shop time zone: {s.time_zone}.</span></div>
                  <button class="btn btn-block" type="submit" disabled={!audN || !cp.subject}>Schedule</button>
                </form>
              )}
            </section>
            <form method="post" action={`/admin/newsletter/campaigns/${cp.id}/delete`} data-confirm="Delete this draft?"><button class="btn btn-plain" type="submit">Delete draft</button></form>
          </div>
        </div>
      </div>
    ));
  }
  const failed = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM cms_campaign_sends WHERE campaign_id = ? AND error IS NOT NULL AND error != 'unsubscribed'").bind(cp.id).first<{ n: number }>();
  const stats = await linkStats(c.env.DB, `c:${cp.id}`);
  return render(c, cp.subject, 'newsletter', (
    <div class="page">
      <PageHeader title={cp.subject} back="/admin/newsletter" sub={cp.status === 'sending' ? `Sending… ${cp.sent_count} of ${cp.total}` : `Sent to ${cp.sent_count} on ${fmtDate(cp.sent_at)}`}>
        <form class="inline" method="post" action={`/admin/newsletter/campaigns/${cp.id}/duplicate`}><button class="btn" type="submit">Duplicate</button></form>
      </PageHeader>
      <div class="stats" style="grid-template-columns:repeat(4,1fr)">
        <div class="card stat"><div class="lbl">Recipients</div><div class="val">{cp.total}</div></div>
        <div class="card stat"><div class="lbl">Sent</div><div class="val">{cp.sent_count}</div></div>
        <div class="card stat"><div class="lbl">Failed</div><div class="val">{failed?.n ?? 0}</div></div>
        <div class="card stat"><div class="lbl">Link clicks</div><div class="val">{stats.total}</div></div>
      </div>
      <div class="cols">
        <div>
          <Preview subject={cp.subject} preheader={cp.preheader} html={preview} from={s.store_name} s={s} />
        </div>
        <div>
          <section class="card card-flush" aria-labelledby="links-h">
            <div class="card-h" style="padding-bottom:12px"><h2 id="links-h">Clicks by link</h2></div>
            {stats.links.length ? (
              <table class="tbl">
                <thead><tr><th>Link</th><th class="num">Clicks</th></tr></thead>
                <tbody>{stats.links.map((l) => <tr><td><div class="strong">{l.label || 'Link'}</div><div class="subtle fs-12 break">{l.url.replace(/[?#].*$/, '')}</div></td><td class="num">{l.clicks}</td></tr>)}</tbody>
              </table>
            ) : <p class="muted" style="padding:0 16px 16px">{cp.blocks ? 'This email has no links.' : 'Click counts start with emails built from blocks.'}</p>}
            <p class="hint" style="padding:0 16px 16px">Counted when a link is opened. Bitpify doesn't record who clicked, and doesn't track opens.</p>
          </section>
          <div class="card">
            <h2 class="mb-8">Delivery</h2>
            <dl class="kv">{cp.segment_name ? <><dt>Segment</dt><dd>{cp.segment_name}</dd></> : null}<dt>Started</dt><dd>{fmtDate(cp.started_at)}</dd>{cp.sent_at ? <><dt>Finished</dt><dd>{fmtDate(cp.sent_at)}</dd></> : null}</dl>
            {cp.status === 'sending' ? <div data-autoreload="20" hidden></div> : null}
          </div>
        </div>
      </div>
    </div>
  ));
});

r.post('/campaigns/:id', async (c) => {
  const cp = await loadCampaign(c);
  if (!cp || cp.status !== 'draft') { flash(c, 'err', 'Only drafts can be edited.'); return c.redirect(`/admin/newsletter/campaigns/${c.req.param('id')}`, 303); }
  const f = await c.req.parseBody();
  const seg = await segmentId(c, f.segment_id);
  if (seg === false) { flash(c, 'err', 'That segment no longer exists.', { field: 'segment_id' }); return c.redirect(`/admin/newsletter/campaigns/${cp.id}`, 303); }
  // A form without blocks (an older client) keeps the body as its only text block.
  const e = 'b0.t' in f ? readEditor(f) : { ...readEditor({}), blocks: [{ t: 'text', text: str(f.body, 5000) } as Block], subject: str(f.subject, 150), preheader: cp.preheader, op: 'save', focus: null };
  await c.env.DB.prepare("UPDATE cms_campaigns SET subject = ?, preheader = ?, blocks = ?, body = '', segment_id = ?, utm = ? WHERE id = ? AND status = 'draft'")
    .bind(e.subject, e.preheader, JSON.stringify(e.blocks), seg, 'b0.t' in f || 'op' in f ? (f.utm ? 1 : 0) : cp.utm, cp.id).run();
  if (e.op === 'save') flash(c, 'ok', 'Saved.');
  return c.redirect(`/admin/newsletter/campaigns/${cp.id}${e.focus !== null ? `#block-${e.focus}` : ''}`, 303);
});

r.post('/campaigns/:id/test', async (c) => {
  const cp = await loadCampaign(c);
  if (!cp) return c.notFound();
  const f = await c.req.parseBody();
  const to = str(f.email, 254);
  if (!isEmail(to)) { flash(c, 'err', 'Enter an email like name@example.com.', { field: 'email' }); return c.redirect(`/admin/newsletter/campaigns/${cp.id}`, 303); }
  const unsub = `${c.env.PUBLIC_URL.replace(/\/$/, '')}/account/newsletter/unsubscribe?u=test`;
  const mail = cp.blocks
    ? marketingEmail(c.var.settings, { subject: `[TEST] ${cp.subject}`, preheader: cp.preheader, ...(await renderEmail(c.env, blocksOf(cp), { utm: cp.utm ? utmName(cp.subject) : null })) }, unsub)
    : campaignEmail(c.var.settings, `[TEST] ${cp.subject}`, cp.body, unsub);
  const m = await sendMail(c.env, { to, ...mail });
  flash(c, m.ok ? 'ok' : 'err', m.ok ? `Test sent to ${to}.` : `The test wasn't sent: ${m.error}`);
  return c.redirect(`/admin/newsletter/campaigns/${cp.id}`, 303);
});

r.post('/campaigns/:id/send', async (c) => {
  const cp = await loadCampaign(c);
  if (cp && !cp.subject) { flash(c, 'err', 'Add a subject before sending.', { field: 'subject' }); return c.redirect(`/admin/newsletter/campaigns/${cp.id}`, 303); }
  const started = await startCampaign(c.env, c.req.param('id'));
  if (started) await logActivity(c, `email campaign sent: ${c.req.param('id')}`);
  flash(c, started ? 'ok' : 'err', started ? 'Sending started. The first batch goes out within a minute.' : 'Not sent: the campaign is not a draft or its segment was deleted.');
  return c.redirect(`/admin/newsletter/campaigns/${c.req.param('id')}`, 303);
});

r.post('/campaigns/:id/schedule', async (c) => {
  const cp = await loadCampaign(c);
  if (!cp || cp.status !== 'draft') return c.notFound();
  const when = fromTzInput((await c.req.parseBody()).when);
  if (!when || when < Date.now() + 60_000) { flash(c, 'err', 'Pick a time in the future.', { field: 'when' }); return c.redirect(`/admin/newsletter/campaigns/${cp.id}`, 303); }
  if (when > Date.now() + 365 * 86400_000) { flash(c, 'err', 'Pick a time within the next year.', { field: 'when' }); return c.redirect(`/admin/newsletter/campaigns/${cp.id}`, 303); }
  if (!cp.subject) { flash(c, 'err', 'Add a subject before scheduling.', { field: 'subject' }); return c.redirect(`/admin/newsletter/campaigns/${cp.id}`, 303); }
  await c.env.DB.prepare("UPDATE cms_campaigns SET scheduled_at = ? WHERE id = ? AND status = 'draft'").bind(when, cp.id).run();
  await logActivity(c, `email campaign scheduled: ${cp.id}`);
  flash(c, 'ok', `Scheduled for ${fmtDate(when)}.`);
  return c.redirect(`/admin/newsletter/campaigns/${cp.id}`, 303);
});

r.post('/campaigns/:id/unschedule', async (c) => {
  await c.env.DB.prepare("UPDATE cms_campaigns SET scheduled_at = NULL WHERE id = ? AND status = 'draft'").bind(c.req.param('id')).run();
  flash(c, 'ok', 'Schedule cancelled. The campaign is a draft again.');
  return c.redirect(`/admin/newsletter/campaigns/${c.req.param('id')}`, 303);
});

r.post('/campaigns/:id/duplicate', async (c) => {
  const cp = await loadCampaign(c);
  if (!cp) return c.notFound();
  const id = newId();
  await c.env.DB.prepare('INSERT INTO cms_campaigns (id, subject, body, created_at, segment_id, blocks, preheader, utm) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, cp.subject, cp.blocks ? '' : cp.body, now(), cp.segment_id, JSON.stringify(blocksOf(cp)), cp.preheader, cp.utm).run();
  flash(c, 'ok', 'Copied into a new draft.');
  return c.redirect(`/admin/newsletter/campaigns/${id}`, 303);
});

r.post('/campaigns/:id/delete', async (c) => {
  const res = await c.env.DB.prepare("DELETE FROM cms_campaigns WHERE id = ? AND status = 'draft'").bind(c.req.param('id')).run();
  if (res.meta.changes) await c.env.DB.prepare('DELETE FROM cms_email_links WHERE owner = ?').bind(`c:${c.req.param('id')}`).run();
  flash(c, 'ok', 'Draft deleted.');
  return c.redirect('/admin/newsletter', 303);
});

// ── Automations ──────────────────────────────────────────────────────────
const isKey = (k: string): k is AutomationKey => k === 'welcome' || k === 'winback' || k === 'abandoned';

r.get('/automations/:key', async (c) => {
  const key = c.req.param('key');
  if (!isKey(key)) return c.notFound();
  const a = (await loadAutomations(c.env.DB))[key];
  const blocks = parseBlocks(a.blocks);
  const [ch, preview, stats] = await Promise.all([choices(c), renderEmail(c.env, blocks, {}), linkStats(c.env.DB, `a:${key}`)]);
  return render(c, AUTO_ABOUT[key].name, 'newsletter', (
    <div class="page page-wide">
      <PageHeader title={AUTO_ABOUT[key].name} back="/admin/newsletter?tab=automations" sub={<span class={`badge ${a.enabled ? 'b-ok' : ''}`}>{a.enabled ? `On since ${fmtDate(a.enabled_at, false)}` : 'Off'}</span>}>
        <form class="inline" method="post" action={`/admin/newsletter/automations/${key}/toggle`} data-confirm={a.enabled ? undefined : key === 'welcome' ? 'Turn on? Everyone who confirms from now on gets this email once.' : key === 'abandoned' ? `Turn on? From now on, ${a.audience === 'subscribers' ? 'subscribers' : 'shoppers'} who leave checkout get this once, ${a.hours} hour${a.hours === 1 ? '' : 's'} later.` : `Turn on? Subscribed customers get this once when their last order turns ${a.days} days old, from now on.`}>
          <button class={`btn${a.enabled ? '' : ' btn-primary'}`} type="submit">{a.enabled ? 'Turn off' : 'Turn on'}</button>
        </form>
      </PageHeader>
      <div class="email-cols">
        <form method="post" action={`/admin/newsletter/automations/${key}`}>
          <button type="submit" name="op" value="save" class="sr-only" tabindex={-1} aria-hidden="true">Save</button>
          <section class="card" aria-labelledby="au-h">
            <h2 id="au-h" class="mb-12">Email</h2>
            <p class="muted mt-0">{AUTO_ABOUT[key].about} {key === 'abandoned' ? 'One per checkout, never to someone who ordered since, got one in the last 7 days or was already emailed from the checkout page, and never to unsubscribed or bounced addresses. The cart and its link are added below your content.' : 'Nobody gets it twice, and unsubscribed or bounced addresses never get it.'}</p>
            <div class="field"><label for="subject">Subject</label><input id="subject" type="text" name="subject" required maxlength={150} value={a.subject} /></div>
            <div class="field"><label for="preheader">Preview text</label><input id="preheader" type="text" name="preheader" maxlength={150} value={a.preheader} /></div>
            {key === 'winback' ? <div class="field"><label for="days">Days since the last order</label><input id="days" type="number" name="days" min="14" max="730" value={String(a.days)} required /><span class="hint">14 to 730.</span></div> : null}
            {key === 'abandoned' ? (
              <>
                <div class="field"><label for="hours">Send after (hours)</label><input id="hours" type="number" name="hours" min="1" max="72" value={String(a.hours)} required /><span class="hint">1 to 72 hours after the shopper’s last change at checkout. 10 hours is a good start.</span></div>
                <div class="field"><label for="audience">Send to</label>
                  <select id="audience" name="audience">
                    <option value="everyone" selected={a.audience === 'everyone'}>Everyone who left an email at checkout</option>
                    <option value="subscribers" selected={a.audience === 'subscribers'}>Only email subscribers</option>
                  </select>
                  <span class="hint">The checkout page tells shoppers their cart is saved and that they may get one reminder.{!c.var.settings.abandoned_checkouts ? ' Saving checkouts is off in Settings → Checkout text, so nothing is sent.' : ''}</span>
                </div>
              </>
            ) : null}
          </section>
          <section class="card" aria-labelledby="bl-h">
            <h2 id="bl-h" class="mb-12">Content</h2>
            <BlockEditor blocks={blocks} ch={ch} />
          </section>
          <div class="hstack"><button class="btn btn-primary" type="submit" name="op" value="save">Save</button></div>
        </form>
        <div>
          <Preview subject={a.subject} preheader={a.preheader} html={preview.html} from={c.var.settings.store_name} s={c.var.settings} />
          <form class="card" method="post" action={`/admin/newsletter/automations/${key}/test`}>
            <h2 class="mb-12">Send a test</h2>
            <div class="field"><label for="test-email">Email</label><input id="test-email" type="email" name="email" required value={c.var.admin!.email} /></div>
            <button class="btn btn-block" type="submit">Send test</button>
          </form>
          <section class="card" aria-labelledby="as-h">
            <h2 id="as-h" class="mb-8">Results</h2>
            <dl class="kv"><dt>Sent</dt><dd>{a.sent_count}</dd><dt>Link clicks</dt><dd>{stats.total}</dd></dl>
          </section>
        </div>
      </div>
    </div>
  ));
});

r.post('/automations/:key', async (c) => {
  const key = c.req.param('key');
  if (!isKey(key)) return c.notFound();
  const f = await c.req.parseBody();
  const e = readEditor(f);
  const days = Number(f.days);
  if (key === 'winback' && (!Number.isInteger(days) || days < 14 || days > 730)) { flash(c, 'err', 'Enter a number of days from 14 to 730.', { field: 'days' }); return c.redirect(`/admin/newsletter/automations/${key}`, 303); }
  const hours = Number(f.hours);
  const audience = f.audience === 'subscribers' ? 'subscribers' : 'everyone';
  if (key === 'abandoned' && (!Number.isInteger(hours) || hours < 1 || hours > 72)) { flash(c, 'err', 'Enter a number of hours from 1 to 72.', { field: 'hours' }); return c.redirect(`/admin/newsletter/automations/${key}`, 303); }
  if (!e.subject) { flash(c, 'err', 'Add a subject.', { field: 'subject' }); return c.redirect(`/admin/newsletter/automations/${key}`, 303); }
  await loadAutomations(c.env.DB);
  await c.env.DB.prepare('UPDATE cms_email_automations SET subject = ?, preheader = ?, blocks = ?, days = CASE WHEN ? THEN ? ELSE days END, hours = CASE WHEN ? THEN ? ELSE hours END, audience = CASE WHEN ? THEN ? ELSE audience END, updated_at = ? WHERE key = ?')
    .bind(e.subject, e.preheader, JSON.stringify(e.blocks), key === 'winback' ? 1 : 0, key === 'winback' ? days : 90, key === 'abandoned' ? 1 : 0, key === 'abandoned' ? hours : 10, key === 'abandoned' ? 1 : 0, audience, now(), key).run();
  if (e.op === 'save') { flash(c, 'ok', 'Saved.'); await logActivity(c, `email automation edited: ${key}`); }
  return c.redirect(`/admin/newsletter/automations/${key}${e.focus !== null ? `#block-${e.focus}` : ''}`, 303);
});

r.post('/automations/:key/toggle', async (c) => {
  const key = c.req.param('key');
  if (!isKey(key)) return c.notFound();
  const a = (await loadAutomations(c.env.DB))[key];
  await c.env.DB.prepare('UPDATE cms_email_automations SET enabled = ?, enabled_at = ?, updated_at = ? WHERE key = ?')
    .bind(a.enabled ? 0 : 1, a.enabled ? a.enabled_at : now(), now(), key).run();
  await logActivity(c, `email automation ${a.enabled ? 'off' : 'on'}: ${key}`);
  flash(c, 'ok', a.enabled ? 'Automation turned off.' : 'Automation turned on.');
  return c.redirect(`/admin/newsletter/automations/${key}`, 303);
});

r.post('/automations/:key/test', async (c) => {
  const key = c.req.param('key');
  if (!isKey(key)) return c.notFound();
  const to = str((await c.req.parseBody()).email, 254);
  if (!isEmail(to)) { flash(c, 'err', 'Enter an email like name@example.com.', { field: 'email' }); return c.redirect(`/admin/newsletter/automations/${key}`, 303); }
  const a = (await loadAutomations(c.env.DB))[key];
  const body = await renderEmail(c.env, parseBlocks(a.blocks), { utm: key });
  const site = c.env.PUBLIC_URL.replace(/\/$/, '');
  const head = { subject: `[TEST] ${a.subject}`, preheader: a.preheader, ...body };
  // The abandoned-checkout test shows a sample cart (the first active product) and a link that goes to the cart page.
  const sample = key === 'abandoned' ? (await loadProducts(c.env.DB, { status: 'active' }))[0] : null;
  const m = await sendMail(c.env, { to, ...(key === 'abandoned'
    ? cartReminderEmail(c.var.settings, head, sample ? [{ name: sample.name, variant: null, quantity: 1, lineCents: sample.priceCents }] : [], `${site}/shop/cart`, null)
    : marketingEmail(c.var.settings, head, `${site}/account/newsletter/unsubscribe?u=test`)) });
  flash(c, m.ok ? 'ok' : 'err', m.ok ? `Test sent to ${to}.` : `The test wasn't sent: ${m.error}`);
  return c.redirect(`/admin/newsletter/automations/${key}`, 303);
});

export default r;
