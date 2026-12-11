// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

// Local demo: fills the dev Worker with a month of believable orders.
//   npm run demo   (= ./test/reset.sh && node scripts/demo.mjs)
// Then open http://127.0.0.1:8787/admin and sign in as owner@example.com /
// "correct horse battery". Uses the mock BTCPay from test/; nothing leaves your machine.
import { execSync } from 'node:child_process';
const W = 'http://127.0.0.1:8787', M = 'http://127.0.0.1:9911', ORIGIN = 'http://localhost:8787';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sql = (q) => JSON.parse(execSync(`npx wrangler d1 execute bitpify-test -c wrangler.test.toml --local --json --command ${JSON.stringify(q).replace(/\$/g, '\\$')}`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }))[0].results;
class B { jar = new Map();
  store(res) { for (const c of res.headers.getSetCookie?.() || []) { const [kv] = c.split(';'); const i = kv.indexOf('='); this.jar.set(kv.slice(0, i), kv.slice(i + 1)); } }
  async req(m, p, form) { const h = { connection: 'close', cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ') }; if (m !== 'GET') h.origin = ORIGIN;
    const res = await fetch(W + p, { method: m, headers: h, body: form ? new URLSearchParams(form) : undefined, redirect: 'manual' }); this.store(res); return { status: res.status, text: await res.text() }; }
  get(p) { return this.req('GET', p); } post(p, f) { return this.req('POST', p, f); } }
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
  sql([[ids[2], 'overpaid', 5], [ids[4], 'underpaid', 10], [ids[7], 'late', 15]].map(([id, kind, h]) =>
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

