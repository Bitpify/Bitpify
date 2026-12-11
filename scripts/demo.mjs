// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

// Local demo: fills the dev Worker with a month of believable orders.
//   npm run demo   (= ./test/reset.sh && node scripts/demo.mjs)
// Then open http://127.0.0.1:8787/admin and sign in as owner@example.com /
// "correct horse battery". Uses the mock BTCPay from test/; nothing leaves your machine.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
const W = 'http://127.0.0.1:8787', M = 'http://127.0.0.1:9911', ORIGIN = 'http://localhost:8787';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sql = (q) => JSON.parse(execFileSync('npx', ['wrangler', 'd1', 'execute', 'bitpify-test', '-c', 'wrangler.test.toml', '--local', '--json', '--command', q], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }))[0].results;
class B { jar = new Map();
  store(res) { for (const c of res.headers.getSetCookie?.() || []) { const [kv] = c.split(';'); const i = kv.indexOf('='); this.jar.set(kv.slice(0, i), kv.slice(i + 1)); } }
  async req(m, p, form) { const h = { connection: 'close', cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ') }; if (m !== 'GET') h.origin = ORIGIN;
    const res = await fetch(W + p, { method: m, headers: h, body: form ? new URLSearchParams(form) : undefined, redirect: 'manual' }); this.store(res); return { status: res.status, text: await res.text() }; }
  get(p) { return this.req('GET', p); } post(p, f) { return this.req('POST', p, f); }
  cookie() { return [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '); }
  async json(p, body) { const res = await fetch(W + p, { method: 'POST', headers: { connection: 'close', origin: W, 'content-type': 'application/json', cookie: this.cookie() }, body: JSON.stringify(body), redirect: 'manual' }); this.store(res); return { status: res.status, text: await res.text() }; } }
const mock = async (p, o) => (await fetch(M + p, { method: 'POST', headers: { connection: 'close' }, body: JSON.stringify(o || {}) })).json();
const a = new B();
await a.post('/admin/setup', { token: 'setup_token_0123456789', email: 'owner@example.com', password: 'correct horse battery', name: 'Alex' });
await a.post('/admin/login', { email: 'owner@example.com', password: 'correct horse battery' });
await a.get('/admin/stock');
sql("UPDATE stock SET qty = CASE slug WHEN 'silver-bar-1oz' THEN 92 WHEN 'gold-chip' THEN 9 WHEN 'poker-chip-set' THEN 27 ELSE 162 END");
const P = { 'silver-bar-1oz': 5900, 'gold-chip': 24900, 'poker-chip-set': 12900, 'silver-round': 3900 };
const buyers = [
  ['Lena Hoffmann', 'Germany', 'Berlin'], ['Marco Bianchi', 'Italy', 'Milan'], ['Olena Kovalenko', 'Canada', 'Toronto'], ['Tomás Silva', 'Portugal', 'Porto'],
  ['Nina Larsen', 'Denmark', 'Aarhus'], ['Pierre Dubois', 'France', 'Lyon'], ['Jakub Nowak', 'Poland', 'Kraków'], ['Sara Meier', 'Switzerland', 'Zürich'],
  ['Mina Adler', 'United States', 'Austin'], ['Emma de Vries', 'Netherlands', 'Utrecht'], ['Luis García', 'Spain', 'Valencia'], ['Anna Novák', 'Czechia', 'Brno'],
];
const carts = [[['silver-bar-1oz', 2]], [['gold-chip', 1]], [['poker-chip-set', 1], ['silver-round', 3]], [['silver-round', 5]], [['silver-bar-1oz', 1], ['gold-chip', 1]],
  [['poker-chip-set', 2]], [['silver-bar-1oz', 3]], [['gold-chip', 2]], [['silver-round', 2], ['silver-bar-1oz', 1]], [['poker-chip-set', 1]], [['silver-round', 10]], [['gold-chip', 1], ['silver-round', 2]]];
const days = [27, 24, 21, 19, 16, 13, 11, 8, 6, 4, 1, 0];
const ids = [];
for (let i = 0; i < buyers.length; i++) {
  const d = new Date(Date.now() - days[i] * 86400e3 - (i * 3700e3));
  const ymd = d.toISOString().slice(0, 10).replace(/-/g, '');
  const id = `EXM-${ymd}-${(0x1a2b3c00 + i * 0x1111).toString(16).slice(-8)}`; ids.push(id);
  const [name, country, city] = buyers[i]; const email = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z]+/g, '.') + '@example.com';
  const lines = carts[i]; const total = lines.reduce((s, [sl, q]) => s + P[sl] * q, 0); const iso = d.toISOString();
  sql([`INSERT INTO orders (id, status, currency, total_cents, buyer_name, buyer_email, buyer_country, buyer_address, buyer_city, buyer_postal_code, buyer_phone, ack_pay_invoiced, ack_read_pay_page, ack_optional, created_at, updated_at) VALUES ('${id}', 'reserved', 'EUR', ${total}, '${name}', '${email}', '${country}', '${12 + i} Main Street', '${city}', '${10000 + i * 37}', '+00 000 000 ${100 + i}', 1, 1, 0, '${iso}', '${iso}')`,
    ...lines.map(([sl, q]) => `INSERT INTO order_lines (order_id, slug, quantity, unit_price_cents, line_cents) VALUES ('${id}', '${sl}', ${q}, ${P[sl]}, ${q * P[sl]})`),
    ...lines.map(([sl, q]) => `UPDATE stock SET qty = qty - ${q} WHERE slug = '${sl}'`)].join('; '));
}
await fetch(`${W}/__scheduled?cron=*+*+*+*+*`, { headers: { connection: 'close' } }); await sleep(2500); // seal
// 0-8: invoice + pay; 0-6 shipped; 9: awaiting payment; 10-11: new requests
for (let i = 0; i <= 9; i++) {
  await a.post(`/admin/orders/${ids[i]}/invoice`, { shipping: buyers[i][1] === 'United States' ? '3.00' : '25.00' });
  if (i === 9) continue;
  const inv = sql(`SELECT btcpay_invoice_id AS v FROM cms_order_meta WHERE order_id = '${ids[i]}'`)[0].v;
  await mock(`/_set/${inv}`, { status: 'Settled' }); await mock(`/_webhook/${inv}`, {});
}
for (let i = 0; i <= 6; i++) await a.post(`/admin/orders/${ids[i]}/ship`, { carrier: i % 2 ? 'dhl' : 'usps', tracking: `2045012${3456789 + i}` });
// Spread payment/ship timestamps to match order dates.
for (let i = 0; i <= 8; i++) {
  const t = Date.now() - days[i] * 86400e3 - i * 3700e3 + 5 * 3600e3;
  sql(`UPDATE cms_order_meta SET paid_at = ${Math.min(t, Date.now() - 60e3)} WHERE order_id = '${ids[i]}'`);
  sql(`UPDATE orders SET updated_at = '${new Date(Math.min(t, Date.now() - 60e3)).toISOString()}' WHERE id = '${ids[i]}'`);
}
// Two hand-picked collections (Collections page, /collections/silver).
{
  const t = Date.now();
  sql([
    `INSERT INTO collections (handle, title, description, kind, status, sort, sort_key, created_at, updated_at) VALUES ('silver', 'Silver', 'Bars and rounds in .999 silver.', 'manual', 'active', 'manual', 0, ${t}, ${t}), ('limited-editions', 'Limited editions', 'Small runs, made once.', 'manual', 'active', 'manual', 1, ${t}, ${t})`,
    `INSERT INTO collection_products (handle, product_slug, position) VALUES ('silver', 'silver-bar-1oz', 0), ('silver', 'silver-round', 1), ('limited-editions', 'gold-chip', 0), ('limited-editions', 'poker-chip-set', 1)`,
  ].join('; '));
}
// Three open payment issues (Orders → Payment issues): overpaid, underpaid, paid after the order closed.
{
  const at = Date.now();
  sql([[ids[2], 'overpaid', 5], [ids[8], 'underpaid', 10], [ids[7], 'late', 15]].map(([id, kind, h]) =>
    `UPDATE cms_order_meta SET issue = '${kind}', issue_at = ${at - h * 3600e3} WHERE order_id = '${id}'`).join('; '));
}
// A draft campaign from the "New drop" template, made through the admin form, then filled in.
{
  await a.post('/admin/newsletter/campaigns/new', { template: 'drop' });
  const cp = sql("SELECT id, blocks FROM cms_campaigns WHERE subject = 'Just dropped' ORDER BY created_at DESC LIMIT 1")[0];
  if (!cp) throw new Error('The demo could not create the campaign (see /tmp/wrangler.log).');
  const blocks = JSON.parse(cp.blocks).map((b) => (b.t === 'product' ? { ...b, slug: 'silver-bar-1oz' } : b));
  sql(`UPDATE cms_campaigns SET subject = 'The 2026 silver round is here', preheader = '500 pieces, paid on-chain. First come, first served.', blocks = '${JSON.stringify(blocks).replace(/'/g, "''")}' WHERE id = '${cp.id}'`);
}
// Transaction link for buyers (Settings → Payments), so the explorer link shows on the page.
sql("INSERT INTO cms_settings (key, value) VALUES ('txid_explorer', 'https://explorer.example.com/tx/{txid}') ON CONFLICT(key) DO UPDATE SET value = excluded.value");

// (d) Three abandoned checkouts. The checkout page sends its cart and the email the shopper typed to POST /api/cms/checkouts;
// the same request is made here. The list counts a checkout as abandoned after an hour, so the rows are aged to two hours.
{
  const shoppers = [
    ['Ivan Petrenko', 'ivan.petrenko@example.com', 'Netherlands', [['poker-chip-set', 1]]],
    ['Theo Martin', 'theo.martin@example.com', 'United Kingdom', [['silver-bar-1oz', 1], ['silver-round', 4]]],
    ['Mara Lindqvist', 'mara.lindqvist@example.com', 'Sweden', [['gold-chip', 1]]],
  ];
  for (const [name, email, country, lines] of shoppers) {
    const token = randomBytes(24).toString('base64url');
    const saved = await fetch(`${W}/api/cms/checkouts`, { method: 'POST', headers: { connection: 'close', origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ token, email, name, country, lines: lines.map(([slug, quantity]) => ({ slug, quantity })), discountCode: '' }) });
    if (saved.status !== 204) throw new Error(`Abandoned checkout not saved: ${saved.status}`);
  }
  const twoHoursAgo = Date.now() - 2 * 3600e3;
  sql(`UPDATE checkouts SET created_at = ${twoHoursAgo}, updated_at = ${twoHoursAgo} WHERE completed_at IS NULL`);
}
// (e) An active subscription: a monthly plan (10% off) on Silver Bar 1 oz, a customer who verifies her email, and her first order bought
// through the storefront's order request. The first payment activates the subscription, as it does for a real buyer.
{
  await a.post('/admin/products/silver-bar-1oz/plans', { interval_count: '1', interval: 'month', discount_pct: '10' });
  const planId = sql("SELECT id FROM subscription_plans WHERE product_slug = 'silver-bar-1oz' AND active = 1 ORDER BY id DESC LIMIT 1")[0].id;
  const email = 'mara.l@example.com', password = 'correct horse battery';
  const cu = new B();
  await cu.post('/account/register', { email, password });
  // Local dev prints the confirmation link to the Worker log instead of sending it.
  let link = null;
  for (let i = 0; i < 40 && !link; i++) {
    const log = readFileSync('/tmp/wrangler.log', 'utf8'), at = log.lastIndexOf(`to=${email}`);
    const m = at < 0 ? null : /\/account\/verify\?t=([A-Za-z0-9_-]+)/.exec(log.slice(at));
    link = m ? m[1] : null; if (!link) await sleep(500);
  }
  if (!link) throw new Error('No confirmation link in /tmp/wrangler.log');
  await cu.post('/account/verify', { t: link, password });
  const order = await cu.json('/api/cms/orders', {
    website: '', lines: [{ slug: 'silver-bar-1oz', qty: 2, plan: planId }], tip: null, shippingRate: null, turnstileToken: '',
    buyer: { name: 'Mara Lindqvist', email, country: 'Germany', address: 'Friedrichstraße 12', city: 'Berlin', postalCode: '10117', phone: '+49 30 1234567' },
    acks: { payInvoicedAmount: true, readPayPage: true, optional: false },
  });
  if (order.status !== 201) throw new Error(`Subscription order not placed: ${order.status} ${order.text.slice(0, 200)}`);
  const subOrder = JSON.parse(order.text).orderId;
  if (!/^EXM-[A-Za-z0-9-]+$/.test(subOrder)) throw new Error('Unexpected order id from the order request');
  await a.post(`/admin/orders/${subOrder}/invoice`, { shipping: '25.00' });
  const inv = sql(`SELECT btcpay_invoice_id AS v FROM cms_order_meta WHERE order_id = '${subOrder}'`)[0].v;
  await mock(`/_set/${inv}`, { status: 'Settled' }); await mock(`/_webhook/${inv}`, {});
}
// (f) A digital product: a PDF, 30 days to download, 5 downloads per order, and a pool of 50 fake license keys (one per unit sold).
{
  const slug = 'bitcoin-field-guide';
  await a.post('/admin/products/new', {
    name: 'Bitcoin Field Guide', slug, price: '19.00', status: 'active', kind: 'digital', ptype: 'Ebook', unit: 'fiat',
    description: 'A short guide to holding your own bitcoin: keys, backups and paying on-chain. Delivered as a PDF.',
    download_days: '30', download_limit: '5', license_keys: '1',
  });
  const pdf = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >> endobj\n4 0 obj << /Length 44 >> stream\nBT /F1 24 Tf 72 700 Td (Demo file) Tj ET\nendstream endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');
  const fd = new FormData();
  fd.append('file', new Blob([pdf], { type: 'application/pdf' }), 'Bitcoin Field Guide.pdf');
  const upload = await fetch(`${W}/admin/products/${slug}/files`, { method: 'POST', headers: { connection: 'close', origin: ORIGIN, cookie: a.cookie() }, body: fd, redirect: 'manual' });
  if (upload.status !== 303 && upload.status !== 302) throw new Error(`PDF not uploaded: ${upload.status}`);
  const keys = Array.from({ length: 50 }, () => [0, 1, 2, 3].map(() => randomBytes(3).toString('hex').slice(0, 5).toUpperCase()).join('-'));
  await a.post(`/admin/products/${slug}/keys`, { keys: keys.join('\n') });
  // One unit per key: stock is the number of keys (Stock page).
  await a.post('/admin/stock', { [`qty_${slug}`]: String(keys.length) });
}

console.log(`Demo ready: ${ids.length} orders. Open ${W}/admin — owner@example.com / correct horse battery`);

// Visits for the Home and Analytics charts: cookie-free daily visitors, like the real counter stores them.
{
  const rows = [];
  const paths = ['/', '/shop', '/shop/silver-bar-1oz', '/shop/gold-chip', '/collections', '/pay-with-bitcoin'];
  for (let d = 29; d >= 0; d--) {
    const day = new Date(Date.now() - d * 86400_000).toISOString().slice(0, 10);
    const n = 18 + ((d * 7) % 13) + (d < 10 ? 8 : 0);
    for (let i = 0; i < n; i++) {
      const v = `${String(d).padStart(2, '0')}${String(i).padStart(3, '0')}demovisit`.slice(0, 16).padEnd(16, 'x');
      const ts = Date.parse(`${day}T12:00:00Z`) + i * 60_000;
      rows.push(`('${day}', ${ts}, '${v}', 'view', '${paths[i % paths.length]}', NULL, NULL, NULL, 'DE', '${i % 3 ? 'desktop' : 'mobile'}')`);
      if (i % 5 === 0) rows.push(`('${day}', ${ts + 1000}, '${v}', 'cart', '/shop/cart', NULL, NULL, NULL, 'DE', 'desktop')`);
    }
  }
  for (let i = 0; i < rows.length; i += 200) sql(`INSERT INTO analytics_hits (day, ts, visitor, kind, path, product, referrer, source, country, device) VALUES ${rows.slice(i, i + 200).join(',')}`);
  console.log(`Visits: ${rows.length} hits over 30 days.`);
}

