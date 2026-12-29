// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * The shop front of index.html. It reads the shop, keeps the cart in this browser, and hands the buyer to the shop's
 * own checkout. Set SHOP to your shop's address, and list the address of this page in Online store → Preferences →
 * Storefront API. No key is needed, and none belongs in a page.
 */
const SHOP = new URLSearchParams(location.search).get('shop') ?? 'https://shop.example.com';
const API = `${SHOP}/api/storefront/v1`;
const KEY = 'cart';
const $ = (id) => document.getElementById(id);

/** An element with text in it. Never HTML from a string: names come from the shop's data. */
const el = (tag, text = '', props = {}) => Object.assign(document.createElement(tag), { textContent: text }, props);

async function api(path, body) {
  const r = await fetch(API + path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
  const answer = await r.json();
  if (!r.ok) throw new Error(answer.message ?? answer.error);
  return answer;
}

/** `local` is there when the shop shows this buyer another currency. Amounts are in hundredths. */
const money = (m) => { const x = m.local ?? m; return new Intl.NumberFormat(undefined, { style: 'currency', currency: x.currency }).format(x.amount / 100); };
const priceText = (p) => (!p ? 'No price right now' : p.min.amount === p.max.amount ? money(p.min) : `From ${money(p.min)}`);

// ── Cart: lines of { item, quantity }, and what the buyer chose ─────────
const lines = () => { try { return JSON.parse(localStorage.getItem(KEY)) ?? []; } catch { return []; } };
const save = (next) => { localStorage.setItem(KEY, JSON.stringify(next)); return showCart(); };
const add = (item) => { const all = lines(), had = all.find((l) => l.item === item); if (had) had.quantity += 1; else all.push({ item, quantity: 1 }); return save(all); };

let asked = 0;
async function showCart() {
  const mine = ++asked, now = lines();
  if (!now.length) { $('cart').replaceChildren(el('p', 'Nothing in it yet.')); $('total').textContent = '—'; $('checkout').hidden = true; return; }
  // The shop prices the cart: its discounts, its tax, its stock. `returnUrl` brings the buyer back here.
  const back = new URL(location.href);
  back.searchParams.delete('ordered');
  const cart = await api('/cart', { lines: now, returnUrl: back.href });
  if (mine !== asked) return;
  $('cart').replaceChildren(...cart.lines.map((l, i) => {
    const row = el('div', '', { className: 'row' }), text = el('span', `${l.quantity} × ${l.name ?? 'No longer sold'}${l.variant ? ` (${l.variant})` : ''}`);
    if (l.problem) text.append(' ', el('span', l.problem.message, { className: 'bad' }));
    const drop = el('button', 'Remove', { onclick: () => save(now.filter((_, n) => n !== i)) });
    drop.setAttribute('aria-label', `Remove ${l.name ?? 'this item'}`);
    row.append(text, el('span', l.total ? money(l.total) : ''), drop);
    return row;
  }));
  $('total').textContent = money(cart.total);
  $('checkout').href = cart.links.checkout;
  $('checkout').hidden = !cart.ready;
}

// ── Products ────────────────────────────────────────────────────────────
async function card(p) {
  const box = el('article');
  if (p.image) box.append(el('img', '', { src: p.image, alt: '', loading: 'lazy' }));
  box.append(el('h2', p.name), el('span', priceText(p.price)));
  const buy = el('button', p.available ? 'Add to cart' : 'Sold out', { disabled: !p.available });
  if (!p.needsChoice) buy.onclick = () => add(p.handle);
  else {
    // Something to choose: this example offers variants, and leaves add-ons and own prices to the shop's page.
    const { product } = await api(`/products/${p.handle}`);
    if (!product.variants.length || product.addons.some((a) => a.required)) { box.append(el('a', 'See options', { href: p.url, className: 'go' })); return box; }
    const pick = el('select');
    pick.setAttribute('aria-label', `Version of ${p.name}`);
    pick.append(...product.variants.map((v) => el('option', `${v.title}${v.price ? `, ${money(v.price)}` : ''}`, { value: v.item, disabled: !v.available })));
    pick.value = product.variants.find((v) => v.available)?.item ?? '';
    buy.onclick = () => add(pick.value);
    box.append(pick);
  }
  box.append(buy);
  return box;
}

let list = 0;
async function showProducts() {
  const mine = ++list, q = new URLSearchParams({ limit: '48' });
  if ($('q').value.trim()) q.set('q', $('q').value.trim());
  if ($('collection').value) q.set('collection', $('collection').value);
  const { products, total } = await api(`/products?${q}`), cards = await Promise.all(products.map(card));
  if (mine !== list) return;
  $('products').replaceChildren(...cards);
  $('status').textContent = total === 1 ? '1 product' : `${total} products`;
}

const failed = (e) => { $('status').textContent = `The shop did not answer: ${e.message}`; };
// The shop adds ?ordered=1 to the way back once an order was sent: the cart has done its work.
if (new URLSearchParams(location.search).has('ordered')) {
  localStorage.removeItem(KEY);
  const clean = new URL(location.href);
  clean.searchParams.delete('ordered');
  history.replaceState(null, '', clean);
}
let typing = 0;
$('q').addEventListener('input', () => { clearTimeout(typing); typing = setTimeout(() => showProducts().catch(failed), 300); });
$('collection').addEventListener('change', () => showProducts().catch(failed));
try {
  const [shop, { collections }] = await Promise.all([api('/shop'), api('/collections')]);
  document.title = $('name').textContent = shop.name;
  $('collection').append(...collections.filter((c) => c.products).map((c) => el('option', c.title, { value: c.handle })));
  await Promise.all([showProducts(), showCart()]);
} catch (e) { failed(e); }
