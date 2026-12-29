// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/*
 * The till at /admin/pos (src/routes/admin/pos.tsx). Plain JS, no build step, no HTML from strings.
 *
 * It sends which items, how many, codes, a tip choice, a note and an email. Prices, totals and whether a sale is paid
 * only ever come from the server. The one thing kept on the device is the location it sells from.
 */
(function () {
  'use strict';
  const $ = (s, el) => (el || document).querySelector(s);
  const $$ = (s, el) => Array.from((el || document).querySelectorAll(s));
  const el = (tag, cls, text) => { const x = document.createElement(tag); if (cls) x.className = cls; if (text != null) x.textContent = text; return x; };
  const show = (x, on) => { if (x) x.hidden = !on; };

  // ── Asking the server ─────────────────────────────────────────────────
  // Resolves { ok, status, body }, or { ok: false, status: 0 } when no answer came.
  async function ask(path, data) {
    let r;
    try {
      r = await fetch('/admin/pos' + path, {
        method: data === undefined ? 'GET' : 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: data === undefined ? { accept: 'application/json' } : { accept: 'application/json', 'content-type': 'application/json' },
        body: data === undefined ? undefined : JSON.stringify(data),
      });
    } catch (e) { return { ok: false, status: 0, body: {} }; }
    if (!(r.headers.get('content-type') || '').includes('json')) {
      if (r.redirected || r.status === 401) return { ok: false, status: 401, body: { message: 'You are signed out. Reload the page to sign in again.' } };
      return { ok: false, status: r.status >= 500 ? 0 : r.status, body: { message: 'Something went wrong. Try again.' } };
    }
    try { const body = await r.json(); return { ok: r.ok, status: r.status, body }; } catch (e) { return { ok: false, status: 0, body: {} }; }
  }

  // ── Messages ──────────────────────────────────────────────────────────
  let msgTimer = 0;
  let quoteSaid = false;
  function say(text, ok) {
    quoteSaid = false;
    const box = $('[data-msg]');
    clearTimeout(msgTimer);
    box.replaceChildren();
    if (!text) return;
    const p = el('div', 'pos-note' + (ok ? ' is-ok' : ''));
    p.append(el('span', '', text));
    if (ok) msgTimer = setTimeout(() => box.replaceChildren(), 1500);
    else {
      const x = el('button', 'btn', '×');
      x.type = 'button'; x.setAttribute('aria-label', 'Dismiss message');
      x.addEventListener('click', () => box.replaceChildren());
      p.append(x);
    }
    box.append(p);
  }

  // ── Views ─────────────────────────────────────────────────────────────
  const wide = window.matchMedia('(min-width:900px)');
  let view = 'sell';
  let cartOpen = false;
  function layout() {
    $$('[data-view]').forEach((x) => show(x, x.dataset.view === view));
    show($('[data-pick]'), wide.matches || !cartOpen);
    show($('[data-cart]'), wide.matches || cartOpen);
    show($('[data-bar]'), view === 'sell' && !wide.matches && !cartOpen && (cart.size > 0 || !!back));
  }
  function go(v) { view = v; say(''); layout(); window.scrollTo(0, 0); }
  wide.addEventListener('change', layout);

  // ── Location: remembered on this device ───────────────────────────────
  const place = $('[data-location]');
  const store = { get: () => { try { return localStorage.getItem('bitpifyPosLocation'); } catch (e) { return null; } }, set: (v) => { try { localStorage.setItem('bitpifyPosLocation', v); } catch (e) { /* storage off */ } } };
  if (place) {
    const was = store.get();
    if (was && $$('option', place).some((o) => o.value === was)) place.value = was;
    place.addEventListener('change', () => { store.set(place.value); changed(); loadItems(); });
  }

  // ── Products ──────────────────────────────────────────────────────────
  let items = [];
  const find = $('[data-find]');
  const q = find.elements.q;
  const MAX_SHOWN = 120;
  async function loadItems() {
    const at = place ? place.value : '';
    const r = await ask('/catalog.json' + (at ? '?location=' + encodeURIComponent(at) : ''));
    // Another location was picked meanwhile: its own answer is on the way.
    if (place && place.value !== at) return;
    if (r.ok) {
      items = r.body.items;
      const now = new Map(items.flatMap((p) => p.units.map((u) => [u.key, u.left])));
      cart.forEach((l) => { l.left = now.get(l.slug) || 0; });
    }
    else if (!items.length) $('[data-grid-empty]').textContent = r.body.message || 'The products could not be loaded. Reload the page.';
    if (r.ok) draw();
  }
  const left = (p) => p.units.reduce((n, u) => n + u.left, 0);
  function draw() {
    const words = q.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const col = find.elements.collection ? find.elements.collection.value : '';
    const hit = items.filter((p) => (!col || p.collections.includes(col)) && words.every((w) => p.name.toLowerCase().includes(w)
      || p.codes.concat(...p.units.map((u) => u.codes.concat(u.title))).some((c) => c.toLowerCase().includes(w))));
    $('[data-grid]').replaceChildren(...hit.slice(0, MAX_SHOWN).map((p) => {
      const li = el('li'), b = el('button', 'pos-item');
      b.type = 'button';
      if (p.image) { const i = el('img'); i.src = p.image; i.alt = ''; i.loading = 'lazy'; b.append(i); }
      const n = left(p);
      b.append(el('span', 'pos-name', p.name), el('span', '', p.why ? 'Not sold here' : n ? p.price + ' · ' + n + ' left' : 'Sold out'));
      if (p.why || !n) b.setAttribute('aria-disabled', 'true');
      b.addEventListener('click', () => pick(p));
      li.append(b);
      return li;
    }));
    const empty = $('[data-grid-empty]');
    show(empty, !hit.length || hit.length > MAX_SHOWN);
    empty.textContent = !items.length ? 'No products to sell yet.' : !hit.length ? 'Nothing matches. Check the spelling, or pick another collection.' : 'Showing the first ' + MAX_SHOWN + '. Search to narrow it down.';
  }
  const label = (p, u) => (u.title ? p.name + ' — ' + u.title : p.name);
  function pick(p) {
    if (p.why) return say(p.name + ' can’t be sold here: ' + p.why + '.');
    if (p.units.length === 1) return add(p, p.units[0]);
    const d = $('[data-variants]');
    $('[data-v-title]').textContent = p.name;
    $('[data-v-list]').replaceChildren(...p.units.map((u) => {
      const b = el('button', 'btn');
      b.type = 'button';
      b.append(el('span', '', u.title), el('span', 'muted', u.left ? u.price + ' · ' + u.left + ' left' : 'Sold out'));
      b.disabled = !u.left;
      b.addEventListener('click', () => { d.close(); add(p, u); });
      return b;
    }));
    d.showModal();
  }
  q.addEventListener('input', draw);
  if (find.elements.collection) find.elements.collection.addEventListener('change', draw);
  // Enter: a scanner types the code and presses it. An exact SKU or barcode adds the item.
  find.addEventListener('submit', (e) => {
    e.preventDefault();
    const code = q.value.trim().toLowerCase();
    if (!code) return;
    // The number of an order, as on a receipt: an exchange.
    if (exch && /-\d{8}-[a-f0-9]{8}$/.test(code)) { const id = q.value.trim(); q.value = ''; draw(); return openExchange(id); }
    let unit = null, product = null;
    for (const p of items) {
      const u = p.units.find((x) => x.codes.some((c) => c.toLowerCase() === code));
      if (u) { unit = u; product = p; break; }
      if (!product && p.codes.some((c) => c.toLowerCase() === code)) product = p;
    }
    if (!product) {
      const shown = $$('[data-grid] .pos-item');
      if (shown.length === 1) return shown[0].click();
      return say('No product has the code “' + q.value.trim() + '”.');
    }
    q.value = ''; draw();
    if (unit && !product.why) add(product, unit); else pick(product);
  });
  // A scanner used while no field has the focus: send what it types to the search field.
  document.addEventListener('keydown', (e) => {
    if (view !== 'sell' || e.ctrlKey || e.metaKey || e.altKey || !/^[\w-]$/.test(e.key) || $('dialog[open]')) return;
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement.tagName) || locked) return;
    if (!wide.matches && cartOpen) { cartOpen = false; layout(); }
    q.value = ''; q.focus();
  });

  // ── The sale being rung up ────────────────────────────────────────────
  const cart = new Map(); // line → { slug (stock key), name, qty, left, picks, extras }: the same item with other add-ons is its own line
  let lineNo = 0;
  const form = $('[data-charge-form]');
  const charge = $('[data-charge]');
  let tip = null;
  let key = newKey();
  let quoted = null;      // the server's last answer for exactly this sale
  let turn = 0, wait = 0; // only the newest quote counts
  let back = null;        // what comes back: { order, lines: [{ slug, name, qty }], reason, restock }
  let locked = false;     // a charge was sent and its answer is not known
  let sent = null;

  function newKey() { return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join(''); }
  const taken = (slug) => Array.from(cart.values()).reduce((n, l) => n + (l.slug === slug ? l.qty : 0), 0);
  // What the product offers on top (core/addons.ts): asked before it goes into the sale. The server checks and prices it.
  let adding = null;
  function askExtras(p, u) {
    if (taken(u.key) >= u.left) return add(p, u, {});
    adding = { p, u };
    $('[data-x-title]').textContent = label(p, u);
    $('[data-x-list]').replaceChildren(...p.addons.map((a) => {
      const box = el('div', 'field'), id = 'x-' + a.id, name = el('label', a.kind === 'check' ? 'check' : '', a.kind === 'check' ? '' : a.name + (a.required ? '' : ' (optional)'));
      name.htmlFor = id;
      const input = el(a.kind === 'choice' ? 'select' : 'input');
      input.id = id; input.name = a.id; input.required = a.required;
      if (a.kind === 'check') { input.type = 'checkbox'; name.append(input, ' ' + a.name); box.append(name); return box; }
      if (a.kind === 'text') { input.type = 'text'; input.maxLength = a.max * 2; input.autocomplete = 'off'; }
      else for (const c of [{ id: '', label: '—' }].concat(a.choices)) { const o = el('option', '', c.label); o.value = c.id; input.append(o); }
      box.append(name, input);
      if (a.kind === 'text') box.append(el('span', 'hint', 'Up to ' + a.max + ' characters.'));
      return box;
    }));
    $('[data-extras]').showModal();
  }
  $('[data-x-form]').addEventListener('submit', (e) => {
    e.preventDefault();
    const { p, u } = adding, picks = {}, words = [];
    for (const a of p.addons) {
      const x = e.target.elements[a.id], v = a.kind === 'check' ? x.checked : x.value.replace(/\s+/g, ' ').trim();
      if (a.kind === 'text' && Array.from(v).length > a.max) { x.setCustomValidity('Use at most ' + a.max + ' characters.'); x.reportValidity(); x.addEventListener('input', () => x.setCustomValidity(''), { once: true }); return; }
      if (!v) continue;
      picks[a.id] = v;
      words.push(a.kind === 'check' ? a.name : a.name + ': ' + (a.kind === 'choice' ? a.choices.find((c) => c.id === v).label : v));
    }
    $('[data-extras]').close();
    add(p, u, picks, words.join(', '));
  });
  function add(p, u, picks, words) {
    if (locked) return say('Finish the sale that was just charged first.');
    if (!picks && p.addons.length) return askExtras(p, u);
    const same = JSON.stringify(picks || {});
    const had = Array.from(cart).find(([, l]) => l.slug === u.key && JSON.stringify(l.picks) === same);
    const l = had ? had[1] : { slug: u.key, name: label(p, u), qty: 0, left: u.left, picks: picks || {}, extras: words || '' };
    if (taken(u.key) >= u.left) return say(u.left ? 'Only ' + u.left + ' of ' + l.name + ' in stock.' : l.name + ' is sold out.');
    l.qty++; l.left = u.left;
    cart.set(had ? had[0] : 'l' + ++lineNo, l);
    say(l.name + ' added.', true);
    changed();
  }
  function step(k, by) {
    const l = cart.get(k);
    if (!l) return;
    if (by > 0 && taken(l.slug) >= l.left) return say('Only ' + l.left + ' of ' + l.name + ' in stock.');
    l.qty += by;
    if (l.qty < 1) cart.delete(k);
    changed();
    const again = $('[data-step="' + (by > 0 ? '1' : '-1') + '"][data-key="' + k + '"]');
    if (again) again.focus(); else if (cart.size) $('[data-lines] button').focus(); else q.focus();
  }
  function saleBody() {
    return {
      lines: Array.from(cart.values(), (l) => (Object.keys(l.picks).length ? { slug: l.slug, qty: l.qty, addons: l.picks } : { slug: l.slug, qty: l.qty })),
      codes: form.elements.code.value.trim() ? [form.elements.code.value.trim()] : [],
      tip: back ? null : tip, email: form.elements.email.value.trim() || null, note: form.elements.note.value.trim() || null,
      location: place && place.value ? Number(place.value) : null,
      exchange: back ? { order: back.order, lines: back.lines.map((l) => ({ slug: l.slug, qty: l.qty })), reason: back.reason, restock: back.restock } : null,
    };
  }
  /** Anything about the sale changed: the shown total is no longer the server's, so Charge waits for a new one. */
  function changed() {
    quoted = null; turn++;
    clearTimeout(wait);
    drawCart();
    if (cart.size) wait = setTimeout(quote, 250);
  }
  async function quote() {
    const mine = ++turn;
    const r = await ask('/quote', saleBody());
    if (mine !== turn) return;
    // A working quote clears the complaint of the one before, never another message.
    if (r.ok) { quoted = r.body; if (quoteSaid) { quoteSaid = false; say(''); } }
    else { say(r.status ? r.body.message : 'No connection. The total can’t be worked out until it is back.'); quoteSaid = true; }
    if (!r.status) wait = setTimeout(quote, 5000);
    drawCart();
  }
  function drawCart() {
    show($('[data-cart-empty]'), !cart.size);
    $('[data-cart-empty]').textContent = back ? 'Now pick what the customer takes instead.' : 'Nothing here yet. Tap a product, or scan one.';
    show($('[data-back-box]'), !!back); show($('[data-tip-box]'), !back);
    if (back) {
      $('[data-back-order]').textContent = back.order;
      $('[data-back-lines]').replaceChildren(...back.lines.map((l) => { const li = el('li'); li.append(el('span', 'pos-name', l.qty + ' × ' + l.name)); return li; }));
      $$('[data-back-box] button').forEach((b) => { b.disabled = locked; });
    }
    show(form, cart.size > 0);
    const n = Array.from(cart.values()).reduce((a, l) => a + l.qty, 0);
    // The answer has the lines in the order they were sent.
    const totals = quoted ? quoted.lines : [];
    $('[data-lines]').replaceChildren(...Array.from(cart, ([k, l], at) => {
      const li = el('li'), qty = el('div', 'pos-qty');
      const btn = (d, text, what) => { const b = el('button', 'btn', text); b.type = 'button'; b.dataset.step = d; b.dataset.key = k; b.setAttribute('aria-label', what + ' ' + l.name); b.addEventListener('click', () => step(k, d)); return b; };
      qty.append(btn(-1, '−', l.qty === 1 ? 'Remove' : 'One fewer'), el('output', '', String(l.qty)), btn(1, '+', 'One more'));
      const name = el('span', 'pos-name', l.name);
      if (l.extras) name.append(el('span', 'muted pos-extra-text', l.extras));
      li.append(name, el('b', '', totals[at] ? totals[at].total : '…'), qty);
      return li;
    }));
    const sum = $('[data-sum]');
    sum.replaceChildren();
    for (const [a, b] of quoted ? quoted.rows : []) sum.append(el('dt', '', a), el('dd', '', b));
    sum.append(el('dt', 'grand', back ? 'To pay' : 'Total'), el('dd', 'grand', quoted ? quoted.total : '…'));
    if (quoted && quoted.left) sum.append(el('dt', '', 'Left for the customer'), el('dd', '', quoted.left), el('dt', 'pos-sum-note', 'The owner refunds it on the old order, in Orders.'));
    const bad = quoted && quoted.codeErrors[0];
    $('[data-code-msg]').textContent = bad ? bad.message : '';
    form.elements.code.setAttribute('aria-invalid', bad ? 'true' : 'false');
    if (bad) $('.pos-extra').open = true;
    $('[data-lock]').disabled = locked;
    charge.disabled = !locked && (!quoted || !!bad);
    charge.textContent = locked ? 'Check what happened' : quoted ? (back && !quoted.due ? 'Finish the exchange' : 'Charge ' + quoted.total) : 'Charge';
    $('[data-show-cart]').textContent = (back ? 'View exchange · ' : 'View sale · ') + n + (n === 1 ? ' item' : ' items') + (quoted ? ' · ' + quoted.total : '');
    layout();
  }
  function reset() {
    cart.clear(); back = null; tip = null; locked = false; sent = null; quoted = null; key = newKey(); cartOpen = false; turn++;
    clearTimeout(wait);
    form.reset(); $('.pos-extra').open = false;
    pressTip('');
    drawCart();
  }
  function pressTip(v) { $$('[data-tip]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tip === v))); }
  $$('[data-tip]').forEach((b) => b.addEventListener('click', () => {
    tip = b.dataset.tip ? { percent: Number(b.dataset.tip) } : null;
    const own = $('[data-tip-own]'); if (own) own.value = '';
    pressTip(b.dataset.tip); changed();
  }));
  const own = $('[data-tip-own]');
  if (own) own.addEventListener('input', () => {
    const v = own.value.trim().replace(',', '.');
    if (v && !/^\d{1,7}(\.\d{0,2})?$/.test(v)) { quoted = null; turn++; clearTimeout(wait); drawCart(); return say('Type the tip as an amount, like 2.50.'); }
    tip = Number(v) > 0 ? { cents: Math.round(Number(v) * 100) } : null;
    pressTip(tip ? '-' : ''); changed();
  });
  for (const n of ['code', 'email', 'note']) form.elements[n].addEventListener('input', () => { quoted = null; turn++; clearTimeout(wait); drawCart(); wait = setTimeout(quote, 600); });

  // ── Exchange: what comes back ─────────────────────────────────────────
  const exch = $('[data-exchange]');
  let found = null;
  function drawFound() {
    show($('[data-e-form]'), !!found);
    if (!found) return;
    $('[data-e-sold]').textContent = found.id + ' · ' + found.sold;
    const why = $('[data-e-form]').elements.reason;
    if (!why.options.length) for (const x of found.reasons) { const o = el('option', '', x.label); o.value = x.id; why.append(o); }
    $('[data-e-lines]').replaceChildren(...found.lines.map((l) => {
      const li = el('li'), box = el('div', 'pos-qty'), out = el('output', '', String(l.qty)), name = el('span', 'pos-name', l.name);
      name.append(el('span', 'muted pos-extra-text', 'Up to ' + l.left + (l.extras ? ' · ' + l.extras : '')));
      const btn = (d, text, what) => { const b = el('button', 'btn', text); b.type = 'button'; b.setAttribute('aria-label', what + ' ' + l.name); b.addEventListener('click', () => { l.qty = Math.min(l.left, Math.max(0, l.qty + d)); out.textContent = String(l.qty); }); return b; };
      box.append(btn(-1, '−', 'One fewer'), out, btn(1, '+', 'One more'));
      li.append(name, el('span'), box);
      return li;
    }));
  }
  async function findOrder(id) {
    const msg = $('[data-e-msg]'), b = $('[data-e-find] button');
    msg.textContent = ''; found = null; drawFound(); b.disabled = true;
    const r = await ask('/exchange?order=' + encodeURIComponent(id));
    b.disabled = false;
    if (!r.ok) { msg.textContent = r.status ? r.body.message : 'No answer from the shop. Try again.'; return; }
    found = r.body;
    const was = back && back.order === found.id ? back : null;
    for (const l of found.lines) { const x = was && was.lines.find((y) => y.slug === l.slug); l.qty = x ? Math.min(x.qty, l.left) : found.lines.length === 1 && l.left === 1 ? 1 : 0; }
    drawFound();
    if (was) { $('[data-e-form]').elements.reason.value = was.reason; $('[data-e-form]').elements.restock.checked = was.restock; }
    $('[data-e-lines] button').focus();
  }
  function openExchange(id) {
    if (locked) return say('Finish the sale that was just charged first.');
    found = null; drawFound(); $('[data-e-msg]').textContent = '';
    const f = $('[data-e-find]').elements.order;
    f.value = id || '';
    if (view !== 'sell') go('sell');
    exch.showModal();
    if (id) findOrder(id); else f.focus();
  }
  if (exch) {
    $('[data-open-exchange]').addEventListener('click', () => openExchange(back ? back.order : ''));
    $('[data-back-edit]').addEventListener('click', () => openExchange(back.order));
    $('[data-e-find]').addEventListener('submit', (e) => { e.preventDefault(); findOrder(e.target.elements.order.value.trim()); });
    $('[data-e-form]').addEventListener('submit', (e) => {
      e.preventDefault();
      const lines = found.lines.filter((l) => l.qty > 0).map((l) => ({ slug: l.slug, name: l.name, qty: l.qty }));
      if (!lines.length) { $('[data-e-msg]').textContent = 'Say with + how many of which item come back.'; return; }
      back = { order: found.id, lines, reason: e.target.elements.reason.value, restock: e.target.elements.restock.checked };
      exch.close(); changed();
      if (!wide.matches) { cartOpen = cart.size > 0; layout(); }
    });
  }
  $('[data-back-drop]').addEventListener('click', () => { back = null; changed(); });

  // One tap, one order: the button locks, and the same key goes with every retry of the same sale.
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (charge.disabled || charge.dataset.busy) return;
    if (!sent) sent = Object.assign(saleBody(), { key, expect: quoted.due });
    charge.dataset.busy = '1'; charge.disabled = true; charge.textContent = 'Charging…'; $('[data-lock]').disabled = true;
    const r = await ask('/charge', sent);
    delete charge.dataset.busy;
    if (r.ok) { reset(); loadItems(); return open(r.body.sale); }
    if (!r.status || r.status === 401) {
      // It may have gone through: nothing may change until the answer is known.
      locked = true;
      drawCart();
      return say(r.status ? r.body.message : 'No answer from the shop. The sale may have gone through: press the button to check. It can’t be charged twice.');
    }
    locked = false; sent = null;
    if (r.body.error === 'already_charged') key = newKey();
    say(r.body.message || 'The sale could not be charged.');
    if (r.body.error === 'out_of_stock' || r.body.error === 'not_sellable') await loadItems();
    changed();
    say(r.body.message || 'The sale could not be charged.');
  });
  $('[data-clear]').addEventListener('click', () => {
    if (locked) return say('Check what happened to this sale first.');
    reset(); say('');
  });
  $('[data-show-cart]').addEventListener('click', () => { cartOpen = true; layout(); window.scrollTo(0, 0); });
  $('[data-back]').addEventListener('click', () => { cartOpen = false; layout(); });

  // ── One sale: the code, and what came of it ───────────────────────────
  const LIVE = ['creating', 'no_invoice', 'held', 'waiting', 'part_paid', 'seen', 'expired', 'attention', 'underpaid'];
  let sale = null, codes = null, payKey = null, askedAt = 0, usePage = false, timer = 0, seenAt = 0;
  function open(s) {
    sale = null; codes = null; payKey = null; askedAt = 0; usePage = false; seenAt = Date.now();
    go('pay'); drawSale(s); poll(0);
    $('[data-state-title]').focus();
  }
  function drawSale(s) {
    const was = sale && sale.state;
    sale = s;
    $('[data-state]').className = 'pos-state' + (s.tone ? ' t-' + s.tone : '');
    // Written only when it changes, so a screen reader says it once.
    if (was !== s.state) { $('[data-state-title]').textContent = s.title; $('[data-state-text]').textContent = s.text; }
    show($('[data-pay]'), s.state !== 'cancelled');
    if (!s.payKey) codes = null;
    const c = codes;
    const page = c && (usePage || !c.qr);
    const img = $('[data-qr]');
    const src = c ? (page ? c.pageQr : c.qr) : null;
    show(img, !!src);
    if (src) { if (img.src !== src) img.src = src; img.alt = page ? 'Code of the payment page' : 'Bitcoin payment code for ' + (c.btc || '') + ' BTC'; }
    $('[data-btc]').textContent = c && c.btc ? c.btc + ' BTC' : '';
    $('[data-fiat]').textContent = s.total;
    const swap = $('[data-qr-swap]');
    show(swap, !!(c && c.qr && c.pageQr));
    swap.textContent = usePage ? 'Show the Bitcoin code' : 'Other ways to pay';
    show($('[data-retry]'), s.canRetry); show($('[data-cancel]'), s.canCancel);
    const receipt = $('[data-receipt]');
    const note = $('[data-back-note]');
    show(note, !!s.back);
    if (s.back) note.replaceChildren(el('b', '', s.back.text), el('div', '', s.back.items.join(', ') + ' · ' + s.back.order), ...(s.back.left ? [el('div', '', 'Left for the customer: ' + s.back.left + '. The owner refunds it on that order, in Orders.')] : []));
    show(receipt, s.receipt); receipt.href = '/admin/pos/sales/' + encodeURIComponent(s.id) + '/receipt';
    $('[data-id]').textContent = s.id;
    $('[data-sold]').replaceChildren(...s.lines.map((l) => { const li = el('li'); const name = el('span', 'pos-name', l.quantity + ' × ' + l.name); for (const x of l.extras) name.append(el('span', 'muted pos-extra-text', x)); li.append(name, el('span', '', l.total)); return li; }));
    tick();
  }
  function tick() {
    const out = $('[data-left]');
    if (!sale || !sale.expiresAt) { out.textContent = ''; return; }
    const s = Math.max(0, Math.floor((sale.expiresAt - Date.now()) / 1000));
    const two = (n) => String(n).padStart(2, '0');
    out.textContent = s ? 'The code works for ' + (s >= 3600 ? Math.floor(s / 3600) + ':' + two(Math.floor(s / 60) % 60) : Math.floor(s / 60)) + ':' + two(s % 60) : 'Time is up. Checking…';
  }
  setInterval(() => { if (view === 'pay') tick(); }, 1000);
  function poll(ms) {
    clearTimeout(timer);
    if (view !== 'pay' || !sale) return;
    timer = setTimeout(async () => {
      if (document.hidden) return poll(4000);
      const id = sale.id;
      const need = sale.payKey && sale.payKey !== payKey && Date.now() - askedAt > 15000;
      if (need) askedAt = Date.now();
      const r = await ask('/sales/' + encodeURIComponent(id) + (need ? '?pay=1' : ''));
      if (view !== 'pay' || !sale || sale.id !== id) return;
      const off = $('[data-offline]');
      if (r.ok) {
        seenAt = Date.now(); show(off, false);
        // Without the Bitcoin code (the app did not give one), the page's code shows and it is asked for again later.
        if (r.body.pay && r.body.sale.payKey) { codes = r.body.pay; payKey = codes.qr ? r.body.sale.payKey : null; }
        if (r.body.sale.payKey !== sale.payKey) askedAt = r.body.pay ? askedAt : 0;
        drawSale(r.body.sale);
      } else {
        off.textContent = r.status ? r.body.message : 'No connection. This is how the sale stood at ' + new Date(seenAt).toLocaleTimeString() + '.';
        show(off, true);
        if (r.status === 404 || r.status === 401) return;
      }
      if (LIVE.includes(sale.state)) poll(sale.state === 'seen' || sale.state === 'attention' || sale.state === 'underpaid' ? 10000 : 4000);
    }, ms);
  }
  async function act(b, path) {
    const id = sale.id;
    b.disabled = true;
    const r = await ask('/sales/' + encodeURIComponent(id) + path, {});
    b.disabled = false;
    if (view !== 'pay' || !sale || sale.id !== id) return;
    if (r.ok) { say(''); payKey = null; askedAt = 0; codes = null; drawSale(r.body.sale); loadItems(); $('[data-state-title]').focus(); }
    else say(r.status ? r.body.message : 'No answer from the shop. Try again.');
    poll(0);
  }
  $('[data-qr-swap]').addEventListener('click', () => { usePage = !usePage; drawSale(sale); });
  $('[data-retry]').addEventListener('click', (e) => act(e.currentTarget, '/retry'));
  const dlg = $('[data-ask]');
  $('[data-cancel]').addEventListener('click', () => dlg.showModal());
  $('[data-yes]').addEventListener('click', () => { dlg.close(); act($('[data-cancel]'), '/cancel'); });
  $$('[data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));
  $$('[data-next]').forEach((b) => b.addEventListener('click', () => { clearTimeout(timer); sale = null; go('sell'); drawCart(); count(); }));
  document.addEventListener('visibilitychange', () => { if (!document.hidden && view === 'pay') poll(0); });

  // ── Open sales and today's ────────────────────────────────────────────
  async function count() {
    const r = await ask('/sales');
    if (!r.ok) return null;
    const n = r.body.sales.filter((s) => s.open).length;
    $('[data-open-count]').textContent = n ? ' (' + n + ' open)' : '';
    return r.body.sales;
  }
  async function sales() {
    const list = await count();
    if (view !== 'sales') return;
    const empty = $('[data-sales-empty]');
    show(empty, !list || !list.length);
    empty.textContent = list ? 'No counter sales today.' : 'The sales could not be loaded. Try again.';
    if (!list) return;
    list.sort((a, b) => Number(b.open) - Number(a.open) || b.at - a.at);
    const focus = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.sale : null;
    $('[data-sales]').replaceChildren(...list.map((s) => {
      const li = el('li'), b = el('button');
      b.type = 'button'; b.dataset.sale = s.id;
      const a = el('span');
      a.append(el('b', '', s.total), el('br'), el('span', 'muted', s.when));
      b.append(a, el('span', 'badge' + (s.tone ? ' b-' + s.tone : ''), s.title));
      b.addEventListener('click', async () => {
        b.disabled = true;
        const r = await ask('/sales/' + encodeURIComponent(s.id));
        b.disabled = false;
        if (r.ok) open(r.body.sale); else say(r.status ? r.body.message : 'No answer from the shop. Try again.');
      });
      li.append(b);
      return li;
    }));
    const again = focus && $('[data-sale="' + focus + '"]');
    if (again) again.focus();
  }
  $('[data-open-sales]').addEventListener('click', () => { clearTimeout(timer); sale = null; go('sales'); $('[data-sales-title]').focus(); sales(); });
  setInterval(() => { if (document.hidden) return; if (view === 'sales') sales(); else if (view === 'sell') count(); }, 20000);

  drawCart(); loadItems(); count();
})();
