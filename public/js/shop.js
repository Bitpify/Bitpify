// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/*
 * Bitpify storefront: cart, product page, cart page, checkout and the
 * order-received page. Plain JS, no build step.
 *
 * Prices and stock come from the server (#shop-data). The cart in
 * localStorage holds only { slug, quantity } and the buyer's choices (plan,
 * own price, add-ons); the server re-prices every order from the products table.
 */
(function () {
// Only http(s) or same-site URLs from data attributes are put into src.
function safeUrl(u) {
  try { var x = new URL(u, location.href); return /^https?:$/.test(x.protocol) ? x.href : null; } catch (e) { return null; }
}
  'use strict';

  var CART_KEY = 'bitpifyCart';
  var dataEl = document.getElementById('shop-data');
  var DATA = { currency: 'EUR', maxPerPiece: 10, rate: null, invoiceHours: 6, products: {} };
  try { if (dataEl) DATA = JSON.parse(dataEl.textContent); } catch (e) { /* keep defaults */ }

  // Products with hundreds of variants arrive packed (views/shop.tsx): one short array per variant.
  function unpack(d) {
    Object.keys(d.packed || {}).forEach(function (slug) {
      var g = d.packed[slug];
      g.rows.forEach(function (r) {
        var x = r[4] || {};
        var options = r[1].map(function (at, i) { return g.values[i][at]; });
        var item = { name: g.name, variant: r[1].map(function (at, i) { return (g.labels || g.values)[i][at]; }).join(' / '), options: options, product: slug, priceCents: r[2], image: x.i || g.image, stock: r[3] };
        if (x.s !== undefined) item.priceSats = x.s;
        if (x.w !== undefined) item.wasCents = x.w;
        if (x.ws !== undefined) item.wasSats = x.ws;
        if (x.b) item.backorder = x.b;
        if (g.preorder) item.preorder = g.preorder;
        if (g.deposit) item.deposit = g.deposit;
        if (g.rule) item.rule = g.rule;
        var key = slug + ':' + r[0];
        if (!d.products[key]) d.products[key] = item;
      });
    });
    return d;
  }
  unpack(DATA);

  // Text in the page language (src/i18n): the English sentence is the key, {name} placeholders are filled in.
  // #bp-i18n is only on pages in another language than English; links keep the page's language prefix.
  var I18N = {};
  try { var i18nEl = document.getElementById('bp-i18n'); if (i18nEl) I18N = JSON.parse(i18nEl.textContent) || {}; } catch (e) { /* English */ }
  function tr(text, vars) {
    var out = Object.prototype.hasOwnProperty.call(I18N, text) ? I18N[text] : text;
    return vars ? out.replace(/\{(\w+)\}/g, function (m, k) { return Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m; }) : out;
  }
  // The prefix is one of these fixed values, never the attribute's own text (it goes into links and location).
  var LANG_CODES = ['de', 'en', 'es', 'fr', 'it', 'pt', 'uk'];
  var LANG_PREFIX = '';
  var langAttr = document.documentElement.getAttribute('data-lang-prefix');
  LANG_CODES.forEach(function (code) { if (langAttr === '/' + code) LANG_PREFIX = '/' + code; });
  var NUM_LOCALE = document.documentElement.getAttribute('data-number-locale') || 'en-US';
  // Ship dates of backorders (YYYY-MM-DD), written out in the page language.
  function shipDate(iso) {
    var lang = document.documentElement.lang || 'en';
    try { return new Date(iso + 'T00:00:00Z').toLocaleDateString(lang === 'en' ? 'en-GB' : lang, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }); } catch (e) { return iso; }
  }
  /** Sold out and not on backorder. */
  // How many of an item can be ordered (src/core/quantityRules.ts): from min up, in cases of step, at most max.
  function ruleFor(slug) { var p = DATA.products[slug]; return (p && p.rule) || { min: 1, step: 1, max: DATA.maxPerPiece }; }
  function ruleText(r, n) {
    if (n > r.max) return tr('At most {n} per order.', { n: r.max });
    return [n % r.step ? tr('Sold in cases of {n}.', { n: r.step }) : '', n < r.min && (r.min > r.step || !(n % r.step)) ? tr('Minimum order: {n}.', { n: r.min }) : ''].filter(Boolean).join(' ');
  }
  function gone(p) { return typeof p.stock === 'number' && !p.backorder && p.stock < (p.rule ? p.rule.min : 1); }
  /** "2 on backorder, ships by …" for the units of a cart line that stock does not cover. */
  function backorderLabel(l) { return l.backorderQty ? tr('{n} on backorder, ships by {date}', { n: l.backorderQty, date: shipDate(l.backorder) }) : ''; }
  function here(path) { return LANG_PREFIX + path; }
  function removedText(names) {
    return names.length === 1 ? tr('{items} is sold out and was left out of the cart.', { items: names[0] }) : tr('{items} are sold out and were left out of the cart.', { items: names.join(', ') });
  }

  // ── Analytics (core/analytics.ts): no cookies, nothing stored here ─────
  // Staff browsers (flagged by the admin), the theme editor's preview frame
  // and automated browsers are not counted.
  var counted = (function () {
    try { if (localStorage.getItem('bitpifyStaff') === '1') return false; } catch (e) { /* storage off: still count */ }
    return window.self === window.top && !navigator.webdriver;
  })();
  function track(kind, slug) {
    if (!counted || !navigator.sendBeacon) return;
    var body = { k: kind, p: location.pathname, r: document.referrer || '', u: new URLSearchParams(location.search).get('utm_source') || '' };
    if (slug) body.s = String(slug).split(':')[0];
    try { navigator.sendBeacon('/api/cms/v', new Blob([JSON.stringify(body)], { type: 'application/json' })); } catch (e) { /* never break the page */ }
  }
  (function () {
    var productEl = document.querySelector('section.product[data-product]');
    track('view', productEl ? productEl.getAttribute('data-product') : null);
    if (document.querySelector('[data-page="checkout"]')) track('checkout');
  })();

  // ── Small page helpers (no inline scripts: CSP) ─────────────────────────
  // <div data-autoreload="30">: refresh while waiting for a payment.
  var reloadEl = document.querySelector('[data-autoreload]');
  if (reloadEl) setTimeout(function () { location.reload(); }, Math.max(5, +reloadEl.getAttribute('data-autoreload') || 30) * 1000);
  // <form data-confirm="…">: ask before submitting (account deletion and the like).
  document.addEventListener('submit', function (e) {
    var f = e.target;
    if (f && f.dataset && f.dataset.confirm && !confirm(f.dataset.confirm)) e.preventDefault();
  });

  // Header sub-menus and filter drop-downs are <details>: also close them on a click elsewhere and on Escape.
  function closeDrops(keep) {
    document.querySelectorAll('.t-drop[open], .facet[open]').forEach(function (d) { if (d !== keep) d.open = false; });
  }
  document.addEventListener('click', function (e) { closeDrops(e.target.closest && e.target.closest('.t-drop, .facet')); });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    var open = document.querySelector('.t-drop[open], .facet[open]');
    if (!open) return;
    var inside = open.contains(document.activeElement);
    closeDrops(null);
    if (inside) open.querySelector('summary').focus();
  });
  // Tabbing out of an open sub-menu closes it too.
  document.addEventListener('focusout', function (e) {
    var d = e.target.closest && e.target.closest('.t-drop, .facet');
    if (d && e.relatedTarget && !d.contains(e.relatedTarget)) d.open = false;
  });

  // "Buy again" on an account order: put its lines in the cart and open it.
  // The cart page caps to stock and the server re-prices at checkout.
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-buy-again]');
    if (!b) return;
    var lines = readLines(), again = [];
    try { again = JSON.parse(b.getAttribute('data-buy-again')) || []; } catch (x) { /* nothing to add */ }
    again.forEach(function (a) {
      var room = a.max - lines.reduce(function (n, l) { return l.slug === a.slug ? n + l.quantity : n; }, 0);
      var qty = Math.min(room, Math.floor(a.quantity));
      if (!a.slug || !(qty > 0)) return;
      var had = lines.find(function (l) { return lineId(l) === lineId(a); });
      if (had) had.quantity += qty;
      else lines.push(a.addons ? { slug: a.slug, quantity: qty, addons: a.addons } : { slug: a.slug, quantity: qty });
    });
    writeLines(lines);
    location.href = here('/shop/cart');
  });

  // ── Money ─────────────────────────────────────────────────────────────
  // Prices show in BTC, with the store-currency value below. Products priced
  // in BTC carry exact sats; others are converted at the shop rate. Without a
  // rate, store-currency prices only. Same rules as views/shop.tsx <Price>.
  // Amounts are cents of the store currency. A visitor of a market (src/core/market.ts) reads them in its currency: at
  // its rate, and where the market has its own prices, exactly as the server says (SHOWN: store cents to hundredths).
  var MONEY = null, SHOWN = {}, fiatFmt;
  function numberFormat(currency, whole) {
    return new Intl.NumberFormat(NUM_LOCALE, Object.assign({ style: 'currency', currency: currency }, whole ? { minimumFractionDigits: 0, maximumFractionDigits: 0 } : {}));
  }
  function learn(pairs) { (pairs || []).forEach(function (x) { SHOWN[x[0]] = x[1]; }); }
  function useMoney(m) {
    MONEY = m || null; SHOWN = {};
    if (MONEY) learn(MONEY.shown);
    fiatFmt = numberFormat(MONEY ? MONEY.currency : DATA.currency, MONEY && MONEY.whole);
  }
  useMoney(DATA.market);
  function shownOf(cents) {
    if (!MONEY) return cents;
    if (cents < 0) return -shownOf(-cents);
    if (Object.prototype.hasOwnProperty.call(SHOWN, cents)) return SHOWN[cents];
    return MONEY.whole ? Math.round(cents * MONEY.rate / 100) * 100 : Math.round(cents * MONEY.rate);
  }
  function fiatText(cents) { return fiatFmt.format(shownOf(cents || 0) / 100); }
  function shopText(cents) { return numberFormat(DATA.currency).format((cents || 0) / 100); }
  /** An amount typed in the visitor's currency, in store cents; one that reads the same as a limit is that limit. */
  function typedCents(hundredths, lo, hi) {
    if (hundredths === null || !MONEY) return hundredths;
    if (lo !== undefined && shownOf(lo) === hundredths) return lo;
    if (hi !== undefined && shownOf(hi) === hundredths) return hi;
    return Math.round(hundredths / MONEY.rate);
  }
  function seenMarket() { return DATA.market ? { id: DATA.market.id, rate: DATA.market.rate, currency: DATA.market.currency } : null; }
  function sats(cents) { return DATA.rate ? Math.round((cents * 1e6) / DATA.rate.perBtc) : null; }
  function btcText(s) {
    var t = (Math.abs(s) / 1e8).toFixed(8).replace(/\.?0+$/, '');
    return (s < 0 ? '−' : '') + Number(t).toLocaleString(NUM_LOCALE, { maximumFractionDigits: 8 }) + ' BTC';
  }
  /** One amount as text: BTC when there is a rate (or exact sats), else the store currency. */
  function fiat(cents, exactSats) {
    var s = exactSats != null ? exactSats : sats(cents);
    return s === null ? fiatText(cents) : btcText(s);
  }
  /** Fills a [data-price] block: BTC on top, store currency below. */
  function fillPrice(root, cents, exactSats, from) {
    if (!root) return;
    var s = exactSats != null ? exactSats : sats(cents);
    root.classList.toggle('no-btc', s === null);
    var m = root.querySelector('[data-price-main]');
    if (m) m.textContent = (from ? tr('From') + ' ' : '') + (s === null ? fiatText(cents) : btcText(s));
    var sub = root.querySelector('[data-price-sub]');
    if (sub) {
      var show = s !== null && !!DATA.rate;
      sub.hidden = !show;
      sub.textContent = show ? (exactSats != null ? '≈ ' : '') + fiatText(cents) : '';
    }
  }
  function lineSats(l) { return l.lineSats != null ? l.lineSats : sats(l.lineCents); }
  // ── Pay what you want (src/core/pwyw.ts) ──────────────────────────────
  // The buyer's price, in the product's unit: cents of the store currency, or sats. The server checks it again.
  function parseAmount(text, unit) {
    var t = String(text || '').trim().replace(',', '.');
    var re = unit === 'btc' ? /^\d{1,8}(\.\d{1,8})?$/ : /^\d{1,9}(\.\d{1,2})?$/;
    if (!re.test(t)) return null;
    var parts = t.split('.'), places = unit === 'btc' ? 8 : 2;
    var n = Number(parts[0]) * Math.pow(10, places) + Number((parts[1] || '').padEnd(places, '0'));
    return Number.isSafeInteger(n) ? n : null;
  }
  function amountText(n, unit) { return unit === 'btc' ? btcText(n) : fiatText(n); }
  /** The amount a pay-what-you-want line is priced at: the one chosen if it fits the bounds, else the suggestion or minimum. */
  function lineAmount(p, amount) {
    var t = p && p.pwyw;
    if (!t) return null;
    return Number.isSafeInteger(amount) && amount >= t.min && amount <= t.max ? amount : (t.suggested != null ? t.suggested : t.min);
  }
  function totalSats(lines) {
    var t = 0;
    for (var i = 0; i < lines.length; i++) { var x = lineSats(lines[i]); if (x === null) return null; t += x; }
    return t;
  }

  // ── Checkout token (abandoned checkouts) ──────────────────────────────
  // A random id for this browser's checkout; the server stores only its hash.
  var CHECKOUT_KEY = 'bitpifyCheckout';
  function checkoutToken(create) {
    var t = '';
    try { t = localStorage.getItem(CHECKOUT_KEY) || ''; } catch (e) { return ''; }
    if (!/^[A-Za-z0-9_-]{32,64}$/.test(t)) t = '';
    if (!t && create) {
      var b = crypto.getRandomValues(new Uint8Array(32));
      t = btoa(String.fromCharCode.apply(null, Array.from(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      try { localStorage.setItem(CHECKOUT_KEY, t); } catch (e) { return ''; }
    }
    return t;
  }
  function forgetCheckoutToken() { try { localStorage.removeItem(CHECKOUT_KEY); } catch (e) { /* private mode */ } }

  // ── Cart storage ──────────────────────────────────────────────────────
  function readLines() {
    try {
      var raw = JSON.parse(localStorage.getItem(CART_KEY) || '{}');
      if (!raw || !Array.isArray(raw.lines)) return [];
      return raw.lines.filter(function (l) {
        return l && typeof l.slug === 'string' && typeof l.quantity === 'number' && isFinite(l.quantity);
      });
    } catch (e) { return []; }
  }
  function writeLines(lines) {
    try { localStorage.setItem(CART_KEY, JSON.stringify({ lines: lines })); } catch (e) { /* private mode */ }
    // An empty cart is a new start: the next one is not from a shop front of the owner's own (see below).
    if (!lines.length) { try { ['bitpifyVia', 'bitpifyAgent', 'bitpifyPrepared'].forEach(function (k) { sessionStorage.removeItem(k); }); } catch (e) { /* private mode */ } }
    updateBadge();
    window.dispatchEvent(new CustomEvent('bitpify:cart'));
  }
  // ── Add-ons (src/core/addons.ts) ──────────────────────────────────────
  // The buyer's answers, { add-on id: text | choice id | true }. The same item with other answers is its own cart line.
  function picksOf(l) { return l && l.addons && typeof l.addons === 'object' && !Array.isArray(l.addons) ? l.addons : {}; }
  function lineId(l) {
    var picks = picksOf(l), keys = Object.keys(picks).sort();
    return l.slug + (keys.length ? '|' + JSON.stringify(keys.map(function (k) { return [k, picks[k]]; })) : '');
  }
  function lineById(id) { return readLines().find(function (l) { return lineId(l) === id; }); }
  // As on the product page: in the unit the shop priced it in.
  function ownPrice(x) { return x.priceSats != null ? btcText(x.priceSats) : fiatText(x.priceCents); }
  /** What the answers add to one item, in words and money, or what is wrong with them. The server checks and prices them again. */
  function extrasOf(slug, picks) {
    var defs = (DATA.addons || {})[slug.split(':')[0]] || [], out = { cents: 0, sats: 0, text: [], problem: '', at: '' };
    var wrong = function (id, msg) { if (!out.problem) { out.problem = msg; out.at = id; } };
    Object.keys(picks).forEach(function (id) { if (!defs.some(function (a) { return a.id === id; })) wrong(id, tr('An extra on this item is no longer offered.')); });
    defs.forEach(function (a) {
      var v = picks[a.id], paid = a, said = '';
      if (v === undefined || v === '' || v === false) { if (a.required) wrong(a.id, tr('{name}: this is required.', { name: a.name })); return; }
      if (a.kind === 'choice') {
        paid = a.choices.find(function (c) { return c.id === v; });
        if (!paid) { wrong(a.id, tr('An extra on this item is no longer offered.')); return; }
        said = ': ' + paid.label;
      } else if (a.kind === 'text') {
        said = ': ' + v;
        if (Array.from(String(v)).length > a.max) wrong(a.id, tr('{name}: at most {n} characters.', { name: a.name, n: a.max }));
      }
      out.cents += paid.priceCents; out.sats += paid.priceSats || 0;
      out.text.push(a.name + said + (paid.priceCents ? ' (+' + ownPrice(paid) + ')' : ''));
    });
    return out;
  }
  function capFor(slug) {
    var p = DATA.products[slug];
    var stock = p && !p.backorder ? p.stock : null, r = ruleFor(slug);
    return stock === null || stock === undefined ? r.max : Math.min(r.max, Math.floor(stock / r.step) * r.step);
  }
  /** Lines for products this page knows, capped to stock and the per-order limit. */
  function resolvedCart() {
    var lines = [], removed = [], seen = {}, used = {};
    readLines().forEach(function (l) {
      var id = lineId(l);
      if (seen[id]) return;
      seen[id] = true;
      var p = DATA.products[l.slug];
      if (!p) return;
      var before = used[l.slug] || 0;
      if (gone(p)) { if (!before) removed.push(p.variant ? p.name + ' (' + p.variant + ')' : p.name); used[l.slug] = 1; return; }
      // Lines of the same item with other add-ons share its stock and limit.
      var qty = Math.min(capFor(l.slug) - before, Math.max(0, Math.floor(l.quantity)));
      used[l.slug] = before + Math.max(0, qty);
      // A subscription line keeps its plan; the server checks it and prices the saving.
      var plan = Number.isInteger(l.plan) && l.plan > 0 ? l.plan : null;
      // Pay what you want: priced at the buyer's amount (a BTC amount converts at the shop rate for the estimate).
      var amount = lineAmount(p, l.amount);
      var priceCents = p.priceCents, priceSats = p.priceSats != null ? p.priceSats : null;
      if (amount !== null) {
        if (p.pwyw.unit === 'btc') { priceSats = amount; priceCents = DATA.rate ? Math.round((amount * DATA.rate.perBtc) / 1e6) : 0; }
        else { priceCents = amount; priceSats = null; }
        plan = null;
      }
      var short = p.backorder && p.stock !== null && p.stock !== undefined ? Math.max(0, qty - Math.max(0, p.stock - before)) : 0;
      var extras = extrasOf(l.slug, picksOf(l));
      priceCents += extras.cents;
      if (priceSats !== null) priceSats += extras.sats;
      if (qty > 0) lines.push({ id: id, addons: picksOf(l), extras: extras.text, problem: extras.problem, backorder: short ? p.backorder : '', backorderQty: short, slug: l.slug, name: p.name, variant: p.variant || '', preorder: p.preorder || '', deposit: p.deposit || 0, image: p.image, priceCents: priceCents, extraCents: extras.cents, priceSats: priceSats, quantity: qty, lineCents: priceCents * qty, lineSats: priceSats != null ? priceSats * qty : null, plan: plan, planLabel: plan ? String(l.planLabel || 'Subscription').slice(0, 80) : '', amount: amount, amountLabel: amount !== null ? 'Your price: ' + amountText(amount, p.pwyw.unit) + ' each' : '' });
    });
    // The item's rule counts all its lines together.
    lines.forEach(function (l) {
      l.ruleText = ruleText(ruleFor(l.slug), used[l.slug]);
      if (l.ruleText && lines.some(function (x) { return x !== l && x.slug === l.slug; })) l.ruleText += ' ' + tr('Lines of the same item count together.');
    });
    var total = lines.reduce(function (s, l) { return s + l.lineCents; }, 0);
    // A line reads as its shown price times the quantity, and the total as the sum of the lines, as on the order.
    if (MONEY) {
      var sum = 0;
      lines.forEach(function (l) {
        var one = shownOf(l.priceCents - l.extraCents) + shownOf(l.extraCents);
        SHOWN[l.priceCents] = one; SHOWN[l.lineCents] = one * l.quantity; sum += one * l.quantity;
      });
      SHOWN[total] = sum;
    }
    return { lines: lines, removed: removed, totalCents: total, totalSats: lines.length ? totalSats(lines) : null };
  }
  function othersOf(ref) {
    var id = lineId(ref);
    return readLines().reduce(function (n, l) { return l.slug === ref.slug && lineId(l) !== id ? n + Math.max(0, Math.floor(l.quantity)) : n; }, 0);
  }
  /** The quantity for this line nearest `want` that the item's rule allows with its other lines: the next one up, or down. */
  function fit(ref, want, up) {
    if (!(want > 0)) return 0;
    var r = ruleFor(ref.slug), others = othersOf(ref);
    var n = (up ? Math.ceil : Math.floor)((others + Math.floor(want)) / r.step) * r.step;
    // Going below the smallest order takes the item out; with other lines of it, the cart says what is missing instead.
    if (n < r.min) n = up ? r.min : others ? n : 0;
    return Math.max(0, Math.min(n, capFor(ref.slug)) - others);
  }
  /**
   * `ref`: the line, as { slug, addons }.
   * `plan`: undefined keeps the line's purchase option; null makes it one-time; {id, label} subscribes.
   * `amount`: pay what you want, the buyer's price for one item; undefined keeps the line's amount.
   */
  function setQuantity(ref, qty, plan, amount) {
    if (!ref) return 0;
    var lines = readLines(), id = lineId(ref), slug = ref.slug;
    var at = lines.findIndex(function (l) { return lineId(l) === id; });
    var same = lines.filter(function (l) { return l.slug === slug && lineId(l) !== id; });
    var old = at >= 0 ? lines[at] : same[0] || {};
    var others = same.reduce(function (n, l) { return n + Math.max(0, Math.floor(l.quantity)); }, 0);
    var next = Math.max(0, Math.min(capFor(slug) - others, Math.floor(qty)));
    if (next > 0) {
      var line = { slug: slug, quantity: next };
      if (Object.keys(picksOf(ref)).length) line.addons = picksOf(ref);
      var keep = plan === undefined ? (old.plan ? { id: old.plan, label: old.planLabel } : null) : plan;
      if (keep && keep.id) { line.plan = keep.id; line.planLabel = keep.label; }
      var amt = amount === undefined ? old.amount : amount;
      if (Number.isSafeInteger(amt)) line.amount = amt;
      if (at < 0) lines.push(line); else lines[at] = line;
      // An order has one purchase option and one price per item, so its other lines follow.
      same.forEach(function (l) {
        delete l.plan; delete l.planLabel; delete l.amount;
        if (line.plan) { l.plan = line.plan; l.planLabel = line.planLabel; }
        if (line.amount !== undefined) l.amount = line.amount;
      });
    } else if (at >= 0) lines.splice(at, 1);
    writeLines(lines);
    return next;
  }
  function addToCart(slug, qty, plan, amount, addons) {
    var ref = { slug: slug, addons: addons };
    var p = DATA.products[slug];
    if (!p || gone(p)) return { ok: false, message: tr('This piece is not available.') };
    var existing = lineById(lineId(ref)) || {};
    var current = existing.quantity || 0;
    var other = readLines().find(function (l) { return l.slug === slug; }) || {};
    // Pay what you want: a cart line has one price for all its items, so a new price applies to the ones already in it.
    var repriced = Number.isSafeInteger(amount) && Number.isSafeInteger(other.amount) && amount !== other.amount;
    var cap = capFor(slug);
    var want = current + Math.max(1, Math.floor(qty || 1));
    var next = setQuantity(ref, fit(ref, want, true), plan === undefined ? null : plan, amount);
    if (next > current) track('cart', slug);
    if (next === current) return { ok: true, capped: true, message: tr('Already at the limit ({n}).', { n: cap }) };
    if (next < want) return { ok: true, capped: true, message: tr('Added up to the limit ({n}).', { n: cap }) };
    if (next > want) return { ok: true, message: tr('Added to cart.') + ' ' + tr('The quantity is now {n}.', { n: next }) + ' ' + ruleText(ruleFor(slug), othersOf(ref) + want) };
    return { ok: true, message: repriced ? tr('Added to cart. Your price now applies to all {n} in your cart.', { n: readLines().reduce(function (n, l) { return l.slug === slug ? n + l.quantity : n; }, 0) }) : tr('Added to cart.') };
  }
  /** The header badge counts stored lines (other pages may not know every product). */
  function updateBadge() {
    var n = readLines().reduce(function (s, l) { return s + Math.max(0, Math.floor(l.quantity)); }, 0);
    document.querySelectorAll('[data-cart-count]').forEach(function (el) { el.textContent = String(n); el.hidden = n === 0; });
  }
  window.addEventListener('storage', function (e) { if (e.key === CART_KEY) { updateBadge(); window.dispatchEvent(new CustomEvent('bitpify:cart')); } });
  updateBadge();

  // Sort and filter forms on product lists apply as soon as they change.
  document.addEventListener('change', function (e) {
    var f = e.target.closest && e.target.closest('form[data-autosubmit]');
    // Inside a filter drop-down several boxes are ticked before "Apply".
    if (f && !e.target.closest('.facet')) { dropEmpty(f); f.submit(); }
  });
  // Empty price boxes stay out of the address (they would also keep the page out of the cache).
  function dropEmpty(f) {
    f.querySelectorAll('input[type=number]').forEach(function (i) { if (!i.value) i.disabled = true; });
  }
  document.addEventListener('submit', function (e) {
    if (e.target.matches && e.target.matches('form[data-autosubmit]')) dropEmpty(e.target);
  });
  // Coming back with the Back button must not leave them disabled.
  window.addEventListener('pageshow', function () {
    document.querySelectorAll('form[data-autosubmit] input[type=number]').forEach(function (i) { i.disabled = false; });
  });

  // ── Theme: announcement rotation, reveal on scroll ────────────────────
  document.documentElement.classList.add('js');
  var rotators = [];
  // Scroll depth for layered showcases: --py runs from 1 (below the fold) through 0 (centred) to -1 (scrolled past).
  // --pa is the same distance without its sign, for effects that zoom in on the way in and out on the way out.
  // Timelines get --prog (how far the reading line has travelled down the list) and light each step it passes.
  var depthArts = [], timelines = [], depthQueued = false;
  function depthFrame() {
    depthQueued = false;
    var vh = window.innerHeight || 1;
    depthArts.forEach(function (art) {
      var r = art.getBoundingClientRect();
      if (r.bottom < -200 || r.top > vh + 200) return;
      var p = Math.max(-1, Math.min(1, ((r.top + r.height / 2) - vh / 2) / (vh / 2 + r.height / 2)));
      art.style.setProperty('--py', p.toFixed(3));
      art.style.setProperty('--pa', Math.abs(p).toFixed(3));
    });
    var line = vh * 0.62;
    timelines.forEach(function (tl) {
      var r = tl.getBoundingClientRect();
      if (r.bottom < -200 || r.top > vh + 200) return;
      tl.style.setProperty('--prog', Math.max(0, Math.min(1, (line - r.top) / Math.max(1, r.height))).toFixed(3));
      tl.querySelectorAll('.t-tl-step').forEach(function (st) { st.classList.toggle('on', st.getBoundingClientRect().top < line); });
    });
  }
  function queueDepth() { if ((depthArts.length || timelines.length) && !depthQueued) { depthQueued = true; requestAnimationFrame(depthFrame); } }
  window.addEventListener('scroll', queueDepth, { passive: true });
  window.addEventListener('resize', queueDepth, { passive: true });
  function setupTheme() {
    rotators.forEach(clearInterval);
    rotators = [];
    document.querySelectorAll('[data-rotate]').forEach(function (box) {
      var items = Array.prototype.filter.call(box.children, function (x) { return x.style.display !== 'none'; });
      if (items.length < 2) return;
      var i = 0;
      items[0].classList.add('on');
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      rotators.push(setInterval(function () { items[i].classList.remove('on'); i = (i + 1) % items.length; items[i].classList.add('on'); }, 5000));
    });
    // Slideshows: the track scrolls and snaps natively; this adds arrows, dots and optional autoplay.
    var calm = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    document.querySelectorAll('[data-slideshow]').forEach(function (box) {
      var track = box.querySelector('[data-ss-track]'), slides = box.querySelectorAll('[data-ss-slide]');
      if (!track || slides.length < 2) return;
      var dots = box.querySelectorAll('[data-ss-dot]'), n = slides.length, paused = false, hold = false;
      function current() { return Math.max(0, Math.min(n - 1, Math.round(track.scrollLeft / Math.max(1, track.clientWidth)))); }
      function mark() { var c = current(); dots.forEach(function (d, i) { if (i === c) d.setAttribute('aria-current', 'true'); else d.removeAttribute('aria-current'); }); }
      function go(i) { track.scrollTo({ left: ((i % n) + n) % n * track.clientWidth, behavior: calm ? 'auto' : 'smooth' }); }
      var raf = 0;
      track.addEventListener('scroll', function () { cancelAnimationFrame(raf); raf = requestAnimationFrame(mark); }, { passive: true });
      var prev = box.querySelector('[data-ss-prev]'), next = box.querySelector('[data-ss-next]');
      if (prev) prev.addEventListener('click', function () { go(current() - 1); });
      if (next) next.addEventListener('click', function () { go(current() + 1); });
      dots.forEach(function (d) { d.addEventListener('click', function () { go(parseInt(d.getAttribute('data-ss-dot'), 10)); }); });
      track.addEventListener('keydown', function (e) {
        if (e.key === 'ArrowLeft') { e.preventDefault(); go(current() - 1); }
        if (e.key === 'ArrowRight') { e.preventDefault(); go(current() + 1); }
      });
      var secs = parseInt(box.getAttribute('data-autoplay') || '', 10), pause = box.querySelector('[data-ss-pause]');
      if (secs && !calm) {
        box.addEventListener('mouseenter', function () { hold = true; });
        box.addEventListener('mouseleave', function () { hold = false; });
        box.addEventListener('focusin', function () { hold = true; });
        box.addEventListener('focusout', function () { hold = false; });
        if (pause) pause.addEventListener('click', function () {
          paused = !paused;
          pause.setAttribute('aria-pressed', String(paused));
          pause.setAttribute('aria-label', paused ? tr('Play slideshow') : tr('Pause slideshow'));
        });
        rotators.push(setInterval(function () { if (!paused && !hold && !document.hidden) go(current() + 1); }, secs * 1000));
      } else if (pause) pause.hidden = true;
      mark();
    });
    // Hero: rotating last line, and the background video for visitors who can use it.
    var heroCalm = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    document.querySelectorAll('[data-rot]').forEach(function (box) {
      var items = box.children, k = 0;
      if (items.length < 2) return;
      box.classList.add('live');
      items[0].classList.add('on');
      if (heroCalm) return;
      var hero = box.closest('.t-hero') || box, hold = false;
      hero.addEventListener('mouseenter', function () { hold = true; });
      hero.addEventListener('mouseleave', function () { hold = false; });
      hero.addEventListener('focusin', function () { hold = true; });
      hero.addEventListener('focusout', function () { hold = false; });
      rotators.push(setInterval(function () {
        if (hold || document.hidden) return;
        items[k].classList.remove('on'); k = (k + 1) % items.length; items[k].classList.add('on');
      }, 4000));
    });
    document.querySelectorAll('[data-hero-video]').forEach(function (v) {
      var c = navigator.connection;
      if (v.getAttribute('src') || heroCalm || window.innerWidth < 760 || (c && (c.saveData || /(^|-)2g$/.test(c.effectiveType || '')))) return;
      var clip = safeUrl(v.getAttribute('data-hero-video'));
      if (!clip) return;
      v.setAttribute('src', clip);
      v.muted = true;
      var play = v.play && v.play();
      if (play && play.catch) play.catch(function () { v.removeAttribute('src'); });
    });
    // Slogan tabs: choosing a phrase slides its row of pictures in; optional autoplay.
    document.querySelectorAll('[data-slogans]').forEach(function (box) {
      var tabs = Array.prototype.slice.call(box.querySelectorAll('[role="tab"]'));
      var rows = Array.prototype.slice.call(box.querySelectorAll('[role="tabpanel"]'));
      var track = box.querySelector('.t-slogan-track');
      if (!tabs.length || tabs.length !== rows.length || !track) return;
      var cur = 0, hold = false, last = Date.now(), secs = parseInt(box.getAttribute('data-autoplay') || '', 10);
      box.classList.add('live');
      function show(i, focus) {
        cur = ((i % tabs.length) + tabs.length) % tabs.length;
        last = Date.now();
        tabs.forEach(function (t, k) {
          t.classList.toggle('on', k === cur);
          t.setAttribute('aria-selected', k === cur ? 'true' : 'false');
          t.tabIndex = k === cur ? 0 : -1;
        });
        rows.forEach(function (r, k) {
          r.classList.toggle('on', k === cur);
          if (k === cur) r.removeAttribute('inert'); else r.setAttribute('inert', '');
        });
        track.style.transform = 'translate3d(' + (-cur * 100) + '%,0,0)';
        if (focus) tabs[cur].focus();
      }
      tabs.forEach(function (t, k) {
        t.addEventListener('click', function () { show(k); });
        t.addEventListener('keydown', function (e) {
          var d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
          if (d) { e.preventDefault(); show(cur + d, true); }
          else if (e.key === 'Home') { e.preventDefault(); show(0, true); }
          else if (e.key === 'End') { e.preventDefault(); show(tabs.length - 1, true); }
        });
      });
      show(0);
      if (secs && !calm && tabs.length > 1) {
        box.addEventListener('mouseenter', function () { hold = true; });
        box.addEventListener('mouseleave', function () { hold = false; last = Date.now(); });
        box.addEventListener('focusin', function () { hold = true; });
        box.addEventListener('focusout', function () { hold = false; last = Date.now(); });
        rotators.push(setInterval(function () {
          if (hold || document.hidden || Date.now() - last < secs * 1000) return;
          var r = box.getBoundingClientRect();
          if (r.bottom > 0 && r.top < (window.innerHeight || 0)) show(cur + 1);
        }, 500));
      }
    });
    // Expanding panels: hover, focus or a press opens one; on narrow screens all are open.
    document.querySelectorAll('[data-panels]').forEach(function (box) {
      var panels = Array.prototype.slice.call(box.querySelectorAll('[data-panel]'));
      if (!panels.length) return;
      var wide = window.matchMedia('(min-width: 861px)');
      box.classList.add('live');
      function sync() {
        panels.forEach(function (p) {
          var b = p.querySelector('.t-panel-btn');
          if (b) b.setAttribute('aria-expanded', !wide.matches || p.classList.contains('open') ? 'true' : 'false');
        });
      }
      function open(p) { panels.forEach(function (q) { q.classList.toggle('open', q === p); }); sync(); }
      panels.forEach(function (p) {
        p.addEventListener('mouseenter', function () { if (wide.matches) open(p); });
        p.addEventListener('focusin', function () { if (wide.matches) open(p); });
        var b = p.querySelector('.t-panel-btn');
        if (b) b.addEventListener('click', function () { open(p); });
      });
      if (wide.addEventListener) wide.addEventListener('change', sync);
      sync();
    });
    // Layered showcase: chips arrive once the pictures are on screen; the layers then follow scroll and pointer.
    depthArts = calm ? [] : Array.prototype.slice.call(document.querySelectorAll('[data-parallax],[data-scroll]'));
    timelines = calm ? [] : Array.prototype.slice.call(document.querySelectorAll('[data-timeline]'));
    if (calm) document.querySelectorAll('[data-timeline] .t-tl-step').forEach(function (st) { st.classList.add('on'); });
    // Feature grids: cards rise one after another the first time the grid is on screen.
    document.querySelectorAll('[data-stagger]').forEach(function (g) {
      if (calm || !('IntersectionObserver' in window)) { g.classList.add('on'); return; }
      var io2 = new IntersectionObserver(function (en) { if (en[0].isIntersecting) { g.classList.add('on'); io2.disconnect(); } }, { threshold: 0.12 });
      io2.observe(g);
    });
    depthArts.forEach(function (art) {
      if (!art.hasAttribute('data-parallax')) return;
      if (!('IntersectionObserver' in window)) { art.classList.add('on'); return; }
      var seen = new IntersectionObserver(function (en) { if (en[0].isIntersecting) { art.classList.add('on'); seen.disconnect(); } }, { threshold: 0.25 });
      seen.observe(art);
      if (!window.matchMedia('(pointer: fine)').matches) return;
      var sec = art.closest('.t-section') || art;
      sec.addEventListener('pointermove', function (e) {
        var r = sec.getBoundingClientRect();
        art.style.setProperty('--mx', (((e.clientX - r.left) / Math.max(1, r.width)) * 2 - 1).toFixed(3));
        art.style.setProperty('--my', (((e.clientY - r.top) / Math.max(1, r.height)) * 2 - 1).toFixed(3));
      });
      sec.addEventListener('pointerleave', function () { art.style.setProperty('--mx', '0'); art.style.setProperty('--my', '0'); });
    });
    depthFrame();
    // Stats with "Count up when shown": the number climbs from zero once; the full figure is already in the markup.
    document.querySelectorAll('dd[data-count]').forEach(function (dd) {
      if (calm || !('IntersectionObserver' in window) || dd.getAttribute('data-counted')) return;
      var full = dd.textContent, num = dd.getAttribute('data-count'), at = full.indexOf(num);
      var target = parseFloat(num.replace(/,/g, '')), dec = (num.split('.')[1] || '').length, commas = num.indexOf(',') > -1;
      if (at < 0 || !(target > 0)) return;
      var pre = full.slice(0, at), post = full.slice(at + num.length);
      function fmt(x) { var s = x.toFixed(dec); return commas ? s.replace(/\B(?=(\d{3})+(?!\d))/g, ',') : s; }
      dd.textContent = pre + fmt(0) + post;
      var watch = new IntersectionObserver(function (en) {
        if (!en[0].isIntersecting) return;
        watch.disconnect();
        dd.setAttribute('data-counted', '1');
        var t0 = performance.now();
        (function tick(t) {
          var p = Math.min(1, (t - t0) / 1400), e = p === 1 ? 1 : 1 - Math.pow(2, -10 * p);
          dd.textContent = p === 1 ? full : pre + fmt(target * e) + post;
          if (p < 1) requestAnimationFrame(tick);
        })(t0);
      }, { threshold: 0.6 });
      watch.observe(dd);
    });
    var reveal = document.querySelectorAll('.t-reveal:not(.is-in)');
    if (!reveal.length) return;
    if (!('IntersectionObserver' in window)) { reveal.forEach(function (el) { el.classList.add('is-in'); }); return; }
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) { if (en.isIntersecting) { en.target.classList.add('is-in'); io.unobserve(en.target); } });
    }, { rootMargin: '0px 0px -8% 0px' });
    reveal.forEach(function (el) { io.observe(el); });
  }
  setupTheme();
  // The theme editor swaps the page body after each change.
  window.addEventListener('bitpify:rerender', function () { updateBadge(); setupTheme(); });

  // ── Code block sections: Copy puts the code on the clipboard ──────────
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-copy-code]');
    if (!b) return;
    var code = b.parentNode.querySelector('code');
    if (!code || !navigator.clipboard) return;
    navigator.clipboard.writeText(code.textContent).then(function () {
      b.textContent = tr('Copied');
      setTimeout(function () { b.textContent = tr('Copy'); }, 1600);
    }, function () { /* clipboard refused: the code stays selectable */ });
  });

  // ── Code block tabs: show the panel of the tab that was pressed (arrow keys, Home and End move between tabs) ──
  function showCodeTab(tab) {
    var box = tab.closest('[data-code-tabs]');
    if (!box) return;
    var i = tab.getAttribute('data-code-tab');
    box.querySelectorAll('[data-code-tab]').forEach(function (t) {
      var on = t === tab;
      t.setAttribute('aria-selected', on ? 'true' : 'false');
      t.tabIndex = on ? 0 : -1;
    });
    box.querySelectorAll('[data-code-panel]').forEach(function (p) { p.hidden = p.getAttribute('data-code-panel') !== i; });
  }
  // Without script every panel is shown one under the other; with it, only the chosen one.
  function setupCodeTabs() {
    document.querySelectorAll('[data-code-tabs]:not(.live)').forEach(function (box) {
      box.classList.add('live');
      var first = Array.prototype.find.call(box.querySelectorAll('[data-code-tab]'), function (t) { return t.style.display !== 'none'; });
      if (first) showCodeTab(first);
    });
  }
  setupCodeTabs();
  window.addEventListener('bitpify:rerender', setupCodeTabs);
  document.addEventListener('click', function (e) {
    var tab = e.target.closest && e.target.closest('[data-code-tab]');
    if (tab) showCodeTab(tab);
  });
  document.addEventListener('keydown', function (e) {
    var tab = e.target.closest && e.target.closest('[data-code-tab]');
    if (!tab || e.altKey || e.ctrlKey || e.metaKey) return;
    var all = Array.prototype.slice.call(tab.closest('[data-code-tabs]').querySelectorAll('[data-code-tab]'));
    var at = all.indexOf(tab), to = -1;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') to = (at + 1) % all.length;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') to = (at - 1 + all.length) % all.length;
    else if (e.key === 'Home') to = 0;
    else if (e.key === 'End') to = all.length - 1;
    if (to < 0) return;
    e.preventDefault();
    all[to].focus();
    showCodeTab(all[to]);
  });

  // ── Light/dark switch: the choice is kept in this browser only ───────────
  (function () {
    var btn = document.querySelector('[data-mode-toggle]');
    if (!btn) return;
    var root = document.documentElement;
    function apply(alt) {
      if (alt) root.setAttribute('data-mode', 'alt'); else root.removeAttribute('data-mode');
      btn.setAttribute('aria-pressed', alt ? 'true' : 'false');
    }
    try { apply(localStorage.getItem('bitpifyMode') === 'alt'); } catch (e) { apply(false); }
    btn.addEventListener('click', function () {
      var alt = root.getAttribute('data-mode') !== 'alt';
      apply(alt);
      try { if (alt) localStorage.setItem('bitpifyMode', 'alt'); else localStorage.removeItem('bitpifyMode'); } catch (e) { /* storage off: the choice lasts for this page only */ }
    });
  })();

  // ── Feature grid: filter buttons by tag, and arrows for the scrolling row ──
  function setupFeatureGrids() {
    document.querySelectorAll('[data-fgrid]:not(.live)').forEach(function (box) {
      box.classList.add('live');
      var items = box.querySelector('.t-fgrid-list');
      var list = box.querySelector('.t-fgrid-scroll') || items;
      if (!items) return;
      box.querySelectorAll('[data-fgrid-tag]').forEach(function (chip) {
        chip.addEventListener('click', function () {
          var tag = chip.getAttribute('data-fgrid-tag');
          box.querySelectorAll('[data-fgrid-tag]').forEach(function (c) { c.setAttribute('aria-pressed', c === chip ? 'true' : 'false'); });
          items.querySelectorAll('.t-fcard').forEach(function (card) { card.hidden = tag !== '' && card.getAttribute('data-tag') !== tag; });
          list.scrollLeft = 0;
        });
      });
      var step = function (dir) { list.scrollBy({ left: dir * Math.max(240, list.clientWidth * 0.8), behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); };
      var prev = box.querySelector('[data-fgrid-prev]'), next = box.querySelector('[data-fgrid-next]');
      if (prev) prev.addEventListener('click', function () { step(-1); });
      if (next) next.addEventListener('click', function () { step(1); });
    });
  }
  setupFeatureGrids();
  window.addEventListener('bitpify:rerender', setupFeatureGrids);

  // ── Video sections: YouTube and Vimeo load only after the visitor presses play ──
  document.addEventListener('click', function (e) {
    var btn = e.target.closest && e.target.closest('[data-video-play]');
    if (!btn) return;
    var box = btn.closest('[data-video]'), id = box.getAttribute('data-video-id'), kind = box.getAttribute('data-video');
    var src = kind === 'youtube'
      ? 'https://www.youtube-nocookie.com/embed/' + encodeURIComponent(id) + '?autoplay=1&rel=0'
      : kind === 'vimeo' ? 'https://player.vimeo.com/video/' + encodeURIComponent(id) + '?autoplay=1&dnt=1' : '';
    if (!src) return;
    var f = document.createElement('iframe');
    f.src = src;
    f.title = box.getAttribute('data-video-title') || tr('Video');
    f.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
    f.allowFullscreen = true;
    f.referrerPolicy = 'strict-origin-when-cross-origin';
    box.replaceChildren(f);
    f.focus();
  });

  var show = function (el, msg) { if (el) { el.textContent = msg || ''; el.hidden = !msg; } };

  // ── Product page ──────────────────────────────────────────────────────
  var product = document.querySelector('.product[data-slug]');
  if (product) {
    var productSlug = product.getAttribute('data-product') || product.getAttribute('data-slug');
    var qtyInput = document.getElementById('qty');
    var status = document.getElementById('add-status');
    var readQty = function () { var v = parseInt(qtyInput ? qtyInput.value : '1', 10); return isFinite(v) && v > 0 ? v : 1; };
    // Purchase options: one-time (null) or a subscription plan ({ id, label }).
    var selectedPlan = function () {
      var r = product.querySelector('input[name="purchase"]:checked');
      var id = r ? Number(r.value) : 0;
      return id > 0 ? { id: id, label: r.getAttribute('data-plan-label') || 'Subscription' } : null;
    };
    var currentKey = function () { return product.getAttribute('data-slug'); };
    // Pay what you want: the typed price, checked against the bounds (the server checks again). Undefined: not such a product.
    var pwywBox = product.querySelector('[data-pwyw]');
    var readAmount = function () {
      if (!pwywBox) return { ok: true, amount: undefined };
      var unit = pwywBox.getAttribute('data-pwyw-unit');
      var min = Number(pwywBox.getAttribute('data-pwyw-min')), max = Number(pwywBox.getAttribute('data-pwyw-max'));
      var input = document.getElementById('pwyw-amount');
      var n = parseAmount(input ? input.value : '', unit);
      if (unit !== 'btc') n = typedCents(n, min, max);
      var msg = n === null ? (unit === 'btc' ? tr('Enter an amount in BTC, like 0.0005.') : tr('Enter an amount, like 12.50.'))
        : n < min ? tr('The minimum is {amount}.', { amount: amountText(min, unit) }) : n > max ? tr('The most this item takes is {amount}.', { amount: amountText(max, unit) }) : '';
      var err = document.getElementById('pwyw-error');
      if (err) { err.textContent = msg; err.hidden = !msg; }
      if (input) { if (msg) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid'); }
      if (msg && input) input.focus();
      return msg ? { ok: false } : { ok: true, amount: n };
    };
    // Add-ons: the answers as the cart keeps them, checked for a quick answer (the server checks again).
    var extrasBox = product.querySelector('[data-addons]');
    var readPicks = function () {
      var picks = {};
      if (extrasBox) extrasBox.querySelectorAll('[data-addon]').forEach(function (el) {
        var v = el.type === 'checkbox' ? el.checked : el.value.replace(/\s+/g, ' ').trim();
        if (v) picks[el.getAttribute('data-addon')] = v;
      });
      return picks;
    };
    var checkPicks = function (picks) {
      var x = extrasOf(productSlug, picks);
      if (!extrasBox) return true;
      extrasBox.querySelectorAll('[data-addon]').forEach(function (el) {
        var id = el.getAttribute('data-addon'), bad = !!x.problem && x.at === id, err = document.getElementById('addon-error-' + id);
        show(err, bad ? x.problem : '');
        if (bad) { el.setAttribute('aria-invalid', 'true'); el.focus(); } else el.removeAttribute('aria-invalid');
      });
      return !x.problem;
    };
    // The price with the chosen add-ons, under them.
    var both = function (cents, exact) { var a = fiat(cents, exact), b = fiatText(cents); return a === b ? a : a + ' (' + b + ')'; };
    var showExtras = function () {
      var out = document.getElementById('addons-total'), item = DATA.products[currentKey()];
      if (!out) return;
      var x = extrasOf(productSlug, readPicks());
      if (!x.cents || !item || item.pwyw) { show(out, x.cents ? tr('Extras: {amount} for each item.', { amount: '+' + both(x.cents, x.sats || null) }) : ''); return; }
      if (MONEY) SHOWN[item.priceCents + x.cents] = shownOf(item.priceCents) + shownOf(x.cents);
      show(out, tr('With extras: {amount} for each item.', { amount: both(item.priceCents + x.cents, item.priceSats != null ? item.priceSats + x.sats : null) }));
    };
    if (extrasBox) {
      extrasBox.addEventListener('input', function (e) {
        var id = e.target.getAttribute && e.target.getAttribute('data-addon');
        if (id && e.target.hasAttribute('aria-invalid')) { e.target.removeAttribute('aria-invalid'); show(document.getElementById('addon-error-' + id), ''); }
        showExtras();
      });
      extrasBox.addEventListener('change', showExtras);
      product.addEventListener('change', function (e) { if (e.target.matches('input[data-opt]')) showExtras(); });
      showExtras();
    }
    /** Puts the nearest quantity the item can be ordered in into the box. */
    var snapQty = function (n, up) {
      var r = ruleFor(currentKey()), top = parseInt(qtyInput.max || '99', 10);
      qtyInput.value = String(Math.max(r.min, Math.min(top, (up ? Math.ceil : Math.floor)(n / r.step) * r.step)));
    };
    if (qtyInput) qtyInput.addEventListener('change', function () { snapQty(readQty(), true); });
    product.addEventListener('click', function (e) {
      var step = e.target.closest('[data-step]');
      if (step && qtyInput) {
        snapQty(readQty() + parseInt(step.getAttribute('data-step'), 10), step.getAttribute('data-step') === '1');
      }
      var thumb = e.target.closest('.thumb-btn');
      if (thumb) showImage(thumb.getAttribute('data-src'));
      if (e.target.closest('[data-add-to-cart]')) {
        var am = readAmount();
        var picks = readPicks();
        if (!am.ok || !checkPicks(picks)) return;
        var r = addToCart(currentKey(), readQty(), selectedPlan(), am.amount, picks);
        if (status) status.textContent = r.message + (r.ok ? ' ' : '');
        if (r.ok && drawerEl()) { if (status) status.textContent = r.message; openDrawer(); }
        else if (status && r.ok) { var a = document.createElement('a'); a.href = here('/shop/cart'); a.textContent = tr('View cart →'); status.appendChild(a); }
      }
      if (e.target.closest('[data-buy-now]')) {
        var bm = readAmount();
        var bp = readPicks();
        if (!bm.ok || !checkPicks(bp)) return;
        var b = addToCart(currentKey(), readQty(), selectedPlan(), bm.amount, bp);
        if (b.ok) location.assign(here('/shop/checkout')); else if (status) status.textContent = b.message;
      }
    });
    function showImage(src) {
      var main = document.getElementById('gallery-main');
      var thumb = null;
      product.querySelectorAll('.thumb-btn').forEach(function (b) { if (b.getAttribute('data-src') === src) thumb = b; });
      var safeSrc = src && safeUrl(src);
      if (main && safeSrc) {
        main.src = safeSrc;
        var set = thumb && thumb.getAttribute('data-srcset');
        if (set) main.setAttribute('srcset', set); else main.removeAttribute('srcset');
        if (thumb && thumb.getAttribute('data-alt')) main.alt = thumb.getAttribute('data-alt');
      }
      product.querySelectorAll('.thumb-btn').forEach(function (b) { var on = b.getAttribute('data-src') === src; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); });
    }

    // Variants: the option radios pick a stock key; price, stock, photo and the buttons follow it.
    var variants = Object.keys(DATA.products).filter(function (k) { return DATA.products[k].product === productSlug && DATA.products[k].options; });
    if (variants.length) {
      var selected = function () {
        return Array.prototype.map.call(product.querySelectorAll('fieldset.variant-opt'), function (fs) {
          var c = fs.querySelector('input:checked'); return c ? c.value : null;
        });
      };
      // Looked up by the chosen values: every pill asks on each change, which a search through hundreds of variants would slow.
      var byOptions = new Map(variants.map(function (k) { return [JSON.stringify(DATA.products[k].options), k]; }));
      var find = function (opts) { return byOptions.get(JSON.stringify(opts)) || null; };
      var stockText = function (q) { return q === null || q === undefined ? tr('Ask') : q <= 0 ? tr('Sold out') : q === 1 ? tr('1 unit remaining') : tr('{n} units available', { n: q }); };
      var applyVariant = function (moveImage) {
        var opts = selected();
        var key = find(opts);
        var item = key ? DATA.products[key] : null;
        var q = item ? item.stock : 0;
        var date = item && item.backorder;
        var out = !item || gone(item);
        var note = document.getElementById('backorder-note');
        if (note) {
          note.hidden = !date;
          note.querySelector('[data-backorder-text]').textContent = !date ? '' : q !== null && q <= 0 ? tr('You pay now; we ship by {date}.', { date: shipDate(date) }) : tr('Orders beyond the stock shown ship by {date}.', { date: shipDate(date) });
        }
        product.setAttribute('data-slug', key || productSlug);
        // As the pill says it: its value stays in the shop's own language.
        product.querySelectorAll('[data-opt-value]').forEach(function (el) { var on = product.querySelector('input[data-opt="' + el.getAttribute('data-opt-value') + '"]:checked'); el.textContent = on ? ': ' + on.parentElement.textContent.trim() : ''; });
        // Pills whose combination with the other choices is sold out are struck through (still selectable).
        product.querySelectorAll('input[data-opt]').forEach(function (inp) {
          var i = +inp.getAttribute('data-opt'), trial = opts.slice(); trial[i] = inp.value;
          var k = find(trial);
          inp.parentElement.classList.toggle('oos', !k || gone(DATA.products[k]));
        });
        var price = document.getElementById('product-price');
        if (price && item) {
          var pb = price.querySelector('[data-price]');
          fillPrice(pb, item.priceCents, item.priceSats);
          var was = price.querySelector('[data-price-was]'), pill = price.querySelector('[data-sale-pill]');
          if (was) { var onSale = item.wasCents && item.wasCents > item.priceCents; was.hidden = !onSale; was.textContent = onSale ? fiat(item.wasCents, item.wasSats) : ''; if (pill) { pill.hidden = !onSale; pill.textContent = onSale ? tr('Save {percent}%', { percent: Math.max(1, Math.round((1 - item.priceCents / item.wasCents) * 100)) }) : ''; } }
        }
        var badge = document.getElementById('stock-badge');
        if (badge) { badge.textContent = !item ? tr('Unavailable') : date && q !== null && q <= 0 ? tr('On backorder') : stockText(q); badge.className = 'stock-badge ' + (q === null ? 'unknown' : out ? 'out' : 'in'); }
        if (qtyInput && key) { qtyInput.max = String(Math.max(ruleFor(key).min, capFor(key))); snapQty(readQty(), true); }
        product.querySelectorAll('[data-add-to-cart],[data-buy-now]').forEach(function (btn) {
          btn.disabled = out;
          btn.setAttribute(btn.hasAttribute('data-buy-now') ? 'data-buy-now' : 'data-add-to-cart', key || '');
          if (btn.hasAttribute('data-buy-now')) btn.textContent = out ? tr('Sold out') : (btn.getAttribute('data-buy-label') || tr('Buy now'));
        });
        if (moveImage && item && item.image) showImage(item.image);
        if (key && history.replaceState) {
          var url = new URL(location.href); url.searchParams.set('variant', key.split(':')[1]);
          history.replaceState(null, '', url.pathname + url.search);
        }
        if (status) status.textContent = '';
      };
      product.addEventListener('change', function (e) { if (e.target.matches('input[data-opt]')) applyVariant(true); });
      applyVariant(false);
    }
  }

  // ── Line rendering (cart and checkout) ────────────────────────────────
  var linesEl = document.getElementById('cart-lines');
  var template = document.getElementById('line-template');
  function stockText(slug) {
    var p = DATA.products[slug];
    if (p && p.backorder && p.stock !== null && p.stock <= 0) return tr('On backorder');
    return !p || p.stock === null || p.stock === undefined ? tr('Ask about stock') : tr('{n} available', { n: p.stock });
  }
  function extrasProblem(msg) { return msg + ' ' + tr('Remove it and add it again from its page.'); }
  function renderLines(editable) {
    if (!linesEl || !template) return null;
    var cart = resolvedCart();
    var has = cart.lines.length > 0;
    var loading = document.getElementById('cart-loading');
    if (loading) loading.hidden = true;
    var empty = document.getElementById('cart-empty');
    if (empty) empty.hidden = has;
    var filled = document.getElementById('cart-filled');
    if (filled) filled.hidden = !has;
    linesEl.replaceChildren();
    cart.lines.forEach(function (l) {
      var frag = template.content.cloneNode(true);
      var art = frag.querySelector('[data-line]');
      art.dataset.slug = l.slug;
      art.dataset.id = l.id;
      art.dataset.qty = String(l.quantity);
      frag.querySelector('[data-line-name]').textContent = l.name;
      var vEl = frag.querySelector('[data-line-variant]');
      art.dataset.backorder = l.backorder;
      if (vEl) { var vt = [l.variant].concat(l.extras, l.planLabel, l.amountLabel, l.preorder ? tr('Pre-order: {date}', { date: l.preorder }) : '', l.preorder && l.deposit ? tr('{percent}% deposit', { percent: l.deposit }) : '', backorderLabel(l)).filter(Boolean).join(' · '); vEl.textContent = vt; vEl.hidden = !vt; }
      if (l.problem || l.ruleText) show(frag.querySelector('[data-line-error]'), l.problem ? extrasProblem(l.problem) : l.ruleText);
      art.dataset.plan = l.plan ? String(l.plan) : '';
      art.dataset.amount = l.amount !== null && l.amount !== undefined ? String(l.amount) : '';
      var img = frag.querySelector('[data-line-image]');
      if (l.image) { img.src = l.image; img.alt = l.name; } else { img.remove(); art.classList.add('no-img'); }
      var q = frag.querySelector('[data-line-qty]');
      if (q) q.textContent = String(l.quantity);
      var qi = frag.querySelector('[data-line-qty-input]');
      if (qi) { qi.value = String(l.quantity); qi.max = String(capFor(l.slug)); qi.step = String(ruleFor(l.slug).step); qi.setAttribute('aria-label', tr('Quantity for {name}', { name: l.name })); }
      var each = frag.querySelector('[data-line-each]');
      if (each) each.textContent = fiat(l.priceCents, l.priceSats);
      var stock = frag.querySelector('[data-line-stock]');
      if (stock) stock.textContent = stockText(l.slug);
      var total = frag.querySelector('[data-line-total]');
      if (total) total.textContent = fiat(l.lineCents, l.lineSats);
      var unit = frag.querySelector('[data-line-unit]');
      if (unit) { unit.hidden = l.quantity <= 1; fillPrice(unit.querySelector('[data-price]'), l.priceCents, l.priceSats); }
      fillPrice(frag.querySelector('.line-total [data-price]'), l.lineCents, l.lineSats);
      linesEl.appendChild(frag);
    });
    fillPrice(document.getElementById('cart-total'), cart.totalCents, cart.totalSats);
    var note = document.getElementById('estimate-note');
    if (note) note.hidden = !has || !DATA.rate;
    return cart;
  }

  /** One cart line as the API reads it. */
  function apiLine(l) {
    var out = { slug: l.slug, qty: l.quantity };
    if (l.plan) out.plan = l.plan;
    if (l.amount !== null && l.amount !== undefined) out.amount = l.amount;
    if (Object.keys(l.addons).length) out.addons = l.addons;
    return out;
  }
  // ── Discounts ─────────────────────────────────────────────────────────
  // The server prices every discount; this only asks it what the cart would get.
  // Several codes are kept and sent as one comma separated list.
  var CODE_KEY = 'bitpify.discount';
  var MAX_CODES = 5;
  function codeList(text) {
    return String(text || '').toUpperCase().split(',').filter(function (c, i, all) { return /^[A-Z0-9_-]{3,40}$/.test(c) && all.indexOf(c) === i; }).slice(0, MAX_CODES);
  }
  function storedCodes() { try { return codeList(sessionStorage.getItem(CODE_KEY)); } catch (e) { return []; } }
  function storeCodes(codes) { try { if (codes.length) sessionStorage.setItem(CODE_KEY, codes.join(',')); else sessionStorage.removeItem(CODE_KEY); } catch (e) { /* private mode */ } }
  // What the server says to a company's buyers (src/core/placeOrder.ts), in the page's language.
  function said(m) {
    return m === 'Discount codes can’t be used with your company’s prices.' ? tr('Discount codes can’t be used with your company’s prices.')
      : m === 'Subscriptions aren’t offered with your company’s prices. Buy it once.' ? tr('Subscriptions aren’t offered with your company’s prices. Buy it once.')
      : m === 'Enter your postal code to see if we deliver to you.' ? tr('Enter your postal code to see if we deliver to you.') : m === 'We don’t deliver to this postal code.' ? tr('We don’t deliver to this postal code.')
      : m === 'No delivery option is offered for this order. Email us and we’ll look for one.' ? tr('No delivery option is offered for this order. Email us and we’ll look for one.')
      : m === 'No delivery time is free right now. Try again later or email us.' ? tr('No delivery time is free right now. Try again later or email us.') : m;
  }
  function minOrderText(cents) { return tr('The smallest order is {amount}.', { amount: fiatText(cents) }); }
  function codeMessages(r) {
    // Each message says which code it is about: it may not be the one just typed.
    var all = (r.codeErrors || []).map(function (e) { return e.code + ': ' + said(e.message); });
    return all.length ? all.join(' ') : said(r.codeError || '');
  }
  /** The entered codes, each with its Remove button. */
  function showCodeTags(box, codes, onRemove) {
    if (!box) return;
    box.hidden = !codes.length;
    box.replaceChildren();
    codes.forEach(function (code) {
      var tag = document.createElement('p'); tag.className = 'discount-tag';
      var name = document.createElement('span'); name.textContent = code;
      var remove = document.createElement('button'); remove.type = 'button'; remove.className = 'link-btn'; remove.textContent = tr('Remove');
      remove.setAttribute('aria-label', tr('Remove the discount code') + ' ' + code);
      remove.addEventListener('click', function () { onRemove(code); });
      tag.appendChild(name); tag.appendChild(remove); box.appendChild(tag);
    });
  }
  /** One row for each discount the server says these lines get. */
  function showDiscounts(box, r, rowClass, labelClass) {
    if (!box) return;
    var rows = (r.discounts || []).filter(function (d) { return d.amountCents > 0; });
    box.replaceChildren();
    rows.forEach(function (d) {
      var row = document.createElement('div'); row.className = rowClass;
      var label = document.createElement('span'); label.className = labelClass; label.textContent = d.subscription ? tr('Subscribe and save') : d.title || tr('Discount');
      var amount = document.createElement('span'); amount.textContent = '−' + fiat(d.amountCents);
      row.appendChild(label); row.appendChild(amount); box.appendChild(row);
    });
    box.hidden = !rows.length;
  }
  var previewSeq = 0;
  /** Loads the prices of the market for this delivery country (none given: this visitor's) and shows them everywhere on the page. */
  function switchMarket(country) {
    var keys = readLines().map(function (l) { return l.slug; }).filter(function (k, i, all) { return all.indexOf(k) === i; }).slice(0, 20);
    if (!keys.length) return Promise.resolve(false);
    return fetch('/api/cms/cart-lines?lang=' + encodeURIComponent(document.documentElement.lang || '') + (country ? '&country=' + encodeURIComponent(country) : '') + '&keys=' + encodeURIComponent(keys.join(',')), { credentials: 'same-origin', headers: { accept: 'application/json' } })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        if (!j || !j.products) return false;
        DATA.market = j.market; DATA.addons = Object.assign({}, DATA.addons, j.addons);
        Object.assign(DATA.products, unpack(j).products);
        useMoney(DATA.market);
        // The other pages of the shop follow, as with the country picker at their foot.
        if (country) fetch('/market', { method: 'POST', credentials: 'same-origin', redirect: 'manual', body: new URLSearchParams({ country: country }) }).catch(function () { /* this page is right either way */ });
        var credit = document.getElementById('credit-label'), tip = document.querySelector('label[for="tip-custom"]');
        if (credit) credit.textContent = tr('Use my store credit ({amount})', { amount: fiatText(Number(credit.dataset.cents)) });
        if (tip) tip.textContent = tr('Tip ({currency})', { currency: MONEY ? MONEY.currency : DATA.currency });
        renderLines(!!document.querySelector('[data-page="cart"]'));
        show(document.getElementById('market-note'), country ? tr('These are the prices for delivery to {country}.', { country: country }) : '');
        window.dispatchEvent(new CustomEvent('bitpify:market'));
        return true;
      }).catch(function () { return false; });
  }
  /** What the order is billed as, when the page shows another currency. */
  function billedNote(cents) {
    var el = document.getElementById('billed-note');
    if (!el) return;
    var on = !!MONEY && MONEY.currency !== DATA.currency && cents > 0;
    show(el, on ? tr('Billed as {amount}. The invoice and the bitcoin amount are worked out from that.', { amount: shopText(cents) }) : '');
  }
  function previewDiscount(lines, codes, extra, again) {
    var seq = ++previewSeq;
    var body = { lines: lines, codes: codes.length ? codes : undefined };
    body.market = seenMarket();
    body.lang = document.documentElement.lang || undefined;
    if (extra) { body.country = extra.country || undefined; body.shippingRate = extra.shippingRate || undefined; if (extra.city) body.city = extra.city; if (extra.postalCode) body.postalCode = extra.postalCode; if (extra.tip) body.tip = extra.tip; if (extra.useCredit) body.useCredit = true; if (extra.giftCard) body.giftCard = extra.giftCard; if (extra.business) body.business = extra.business; if (extra.payDeposit) body.payDeposit = true; }
    return fetch('/api/cms/discounts/preview', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (b) {
        if (seq !== previewSeq) return null;
        // Prices for another country than the page shows: load those, then ask again. Once, so it can never go round.
        if (b && b.marketChanged) return again ? {} : switchMarket(extra && extra.country).then(function (ok) { return ok ? previewDiscount(lines, codes, extra, true) : {}; });
        if (b) learn(b.shown);
        return b || {};
      });
    }).catch(function () { return seq === previewSeq ? {} : null; });
  }
  // The VAT of a quote or an order as rows: one per rate, or what reverse charge takes off. A single rate is one row.
  function taxRows(tax) {
    if (!tax) return [];
    if (tax.reverse) return (tax.reliefCents ? [[tr('VAT taken off (reverse charge)'), '−' + fiat(tax.reliefCents)]] : []).concat([[tr('VAT (reverse charge)'), fiat(0)]]);
    return (tax.bands || [tax]).map(function (b) { return [tax.added ? tr('VAT ({rate})', { rate: b.rate }) : tr('Includes {rate} VAT', { rate: b.rate }), fiat(b.vatCents)]; });
  }
  function showFreeShipping(r) {
    var el = document.getElementById('free-shipping');
    if (el) show(el, r && r.freeShipping ? tr('Free shipping') + (r.shippingTitle ? ' — ' + r.shippingTitle : '') : '');
  }

  // ── Cart page ─────────────────────────────────────────────────────────
  if (document.querySelector('[data-page="cart"]')) {
    var message = document.getElementById('cart-message');
    var codeInput = document.getElementById('cart-code');
    var codeError = document.getElementById('cart-code-error');
    function showCartCodes(codes) {
      showCodeTags(document.getElementById('cart-code-tag'), codes, function (code) {
        var rest = storedCodes().filter(function (c) { return c !== code; });
        storeCodes(rest); showCartCodes(rest); show(codeError, ''); renderCart(); if (codeInput) codeInput.focus();
      });
      var entry = document.getElementById('cart-code-entry');
      if (entry) entry.hidden = codes.length >= MAX_CODES;
    }
    var renderCart = function () {
      var cart = renderLines(true);
      if (!cart) return;
      var has = cart.lines.length > 0;
      var count = cart.lines.reduce(function (n, l) { return n + l.quantity; }, 0);
      var statusEl = document.getElementById('cart-status');
      if (statusEl) statusEl.textContent = has ? (cart.lines.some(function (l) { return l.problem || l.ruleText; }) ? tr('Check the items marked below') : tr('Ready for checkout')) : tr('Your cart is empty');
      var pill = document.getElementById('cart-pill');
      if (pill) { pill.textContent = has ? tr('On this device') : tr('No items'); pill.classList.toggle('on', has); }
      var countEl = document.getElementById('cart-count');
      if (countEl) countEl.textContent = count === 1 ? tr('1 item') : tr('{n} items', { n: count });
      var totalEl = document.getElementById('cart-total');
      if (totalEl) totalEl.textContent = fiat(cart.totalCents, cart.totalSats);
      var btn = document.getElementById('checkout-btn');
      if (btn) {
        btn.setAttribute('aria-disabled', has ? 'false' : 'true');
        if (has) btn.setAttribute('href', here('/shop/checkout')); else btn.removeAttribute('href');
      }
      if (cart.removed.length && message && message.hidden) show(message, removedText(cart.removed));
      var dRow = document.getElementById('cart-discount');
      if (!has) { if (dRow) dRow.hidden = true; showFreeShipping(null); return; }
      var codes = storedCodes();
      previewDiscount(cart.lines.map(apiLine), codes).then(function (r) {
        if (!r) return;
        if (codes.length && r.codes) { storeCodes(r.codes); showCartCodes(r.codes); }
        if (codes.length && r.codeError) show(codeError, codeMessages(r));
        var on = r.discountCents > 0;
        if (dRow) { if (on) showDiscounts(dRow, r, 'spread summary-discount', 'muted'); else dRow.hidden = true; }
        if (on && totalEl) totalEl.textContent = fiat(r.totalCents);
        if (r.minOrderCents && message && message.hidden) show(message, minOrderText(r.minOrderCents));
        // A rule of the shop's own that already stops this cart (src/core/checkoutParts.ts).
        if (message && (r.stops || []).length && (message.hidden || message.dataset.stop)) { show(message, r.stops.join(' ')); message.dataset.stop = '1'; } else if (message && message.dataset.stop) { delete message.dataset.stop; show(message, ''); }
        showFreeShipping(r);
      });
    };
    var apply = function (id, want, up, typed) {
      var ref = lineById(id);
      if (!ref) return;
      var asked = othersOf(ref) + want;
      var applied = setQuantity(ref, fit(ref, want, up));
      if (want > applied && applied > 0 && up) {
        show(message, capFor(ref.slug) < ruleFor(ref.slug).max
          ? tr('That is the published stock for this piece. Stock is confirmed again before invoicing.')
          : tr('That is the most you can order of one piece.'));
      } else show(message, typed && applied > want ? ruleText(ruleFor(ref.slug), asked) : '');
    };
    showCartCodes(storedCodes());
    try { if (sessionStorage.getItem('bitpifyCartNote')) { show(message, tr('Some items could not be added. Check your cart before you order.')); sessionStorage.removeItem('bitpifyCartNote'); } } catch (e) { /* storage off */ }
    renderCart();
    window.addEventListener('bitpify:cart', renderCart);
    linesEl.addEventListener('click', function (e) {
      var line = e.target.closest('[data-line]');
      if (!line) return;
      var id = line.dataset.id, qty = parseInt(line.dataset.qty, 10);
      var step = e.target.closest('[data-line-step]');
      if (step) apply(id, qty + parseInt(step.getAttribute('data-line-step'), 10), step.getAttribute('data-line-step') === '1');
      if (e.target.closest('[data-line-remove]')) apply(id, 0);
    });
    linesEl.addEventListener('change', function (e) {
      var input = e.target.closest('[data-line-qty-input]');
      if (!input) return;
      var v = parseInt(input.value, 10);
      apply(input.closest('[data-line]').dataset.id, isFinite(v) ? Math.max(0, v) : 0, true, true);
    });
    var checkoutBtn = document.getElementById('checkout-btn');
    if (checkoutBtn) checkoutBtn.addEventListener('click', function (e) { if (checkoutBtn.getAttribute('aria-disabled') === 'true') e.preventDefault(); });
    // A code entered here is kept for the checkout (same session key) and priced by the server.
    var applyCartCode = function () {
      var code = String((codeInput && codeInput.value) || '').replace(/\s+/g, '').toUpperCase();
      show(codeError, '');
      if (!code) { show(codeError, tr('Enter a discount code.')); return; }
      if (!/^[A-Z0-9_-]{3,40}$/.test(code)) { show(codeError, tr('This code isn’t valid.')); return; }
      var cart = renderLines(true);
      if (!cart || !cart.lines.length) return;
      var codes = storedCodes();
      if (codes.indexOf(code) >= 0) { if (codeInput) codeInput.value = ''; return; }
      if (codes.length >= MAX_CODES) { show(codeError, tr('You can use up to {n} discount codes on one order.', { n: MAX_CODES })); return; }
      var btn = document.getElementById('cart-code-apply');
      if (btn) btn.disabled = true;
      previewDiscount(cart.lines.map(apiLine), codes.concat(code)).then(function (r) {
        if (btn) btn.disabled = false;
        if (!r) return;
        if (!r.codes || r.codes.indexOf(code) < 0) {
          var mine = (r.codeErrors || []).filter(function (e) { return e.code === code; })[0];
          show(codeError, (mine && mine.message) || r.codeError || tr('This code can’t be used on this cart.'));
          return;
        }
        // The new code may have replaced an earlier one that saves less: say so.
        storeCodes(r.codes); showCartCodes(r.codes); show(codeError, codeMessages(r));
        if (codeInput) codeInput.value = '';
        renderCart();
      });
    };
    var cartApply = document.getElementById('cart-code-apply');
    if (cartApply) cartApply.addEventListener('click', applyCartCode);
    if (codeInput) codeInput.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); applyCartCode(); } });
  }

  // ── Cart drawer (theme setting "Cart type: Drawer") ───────────────────
  // The drawer lives in every storefront page except the cart and checkout. It
  // reads the same cart as the cart page, asks the server for the products this
  // page doesn't know (/api/cms/cart-lines), and lets the server price discounts.
  var drawerFrom = null, drawerTimer = null;
  function drawerEl() { return document.querySelector('[data-cart-drawer]'); }
  function dq(sel) { var d = drawerEl(); return d ? d.querySelector(sel) : null; }
  function drawerOpen() { var d = drawerEl(); return !!d && !d.hidden && d.classList.contains('open'); }
  function drawerNote(msg) { var m = dq('[data-drawer-msg]'); if (m) { m.textContent = msg || ''; m.hidden = !msg; } }
  function loadMissingProducts() {
    var missing = readLines().map(function (l) { return l.slug; }).filter(function (k) { return !DATA.products[k]; });
    if (!missing.length || typeof fetch !== 'function') return Promise.resolve();
    return fetch('/api/cms/cart-lines?lang=' + encodeURIComponent(document.documentElement.lang || '') + '&market=' + (DATA.market ? DATA.market.id : 0) + '&keys=' + encodeURIComponent(missing.slice(0, 20).join(',')), { credentials: 'same-origin', headers: { accept: 'application/json' } })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        if (!j || !j.products) return;
        Object.keys(unpack(j).products).forEach(function (k) { if (!DATA.products[k]) DATA.products[k] = j.products[k]; });
        DATA.addons = Object.assign({}, j.addons, DATA.addons);
        if (!DATA.rate && j.rate) DATA.rate = j.rate;
        if (j.market) learn(j.market.shown);
      })
      .catch(function () { /* the lines we know are still shown */ });
  }
  var drawerSeq = 0;
  function renderDrawer() {
    var d = drawerEl(), tpl = document.getElementById('drawer-line-template');
    if (!d || !tpl) return;
    var cart = resolvedCart(), has = cart.lines.length > 0, box = dq('[data-drawer-lines]');
    dq('[data-drawer-loading]').hidden = true;
    dq('[data-drawer-empty]').hidden = has;
    dq('[data-drawer-foot]').hidden = !has;
    box.replaceChildren();
    cart.lines.forEach(function (l) {
      var frag = tpl.content.cloneNode(true), art = frag.querySelector('[data-line]');
      art.dataset.slug = l.slug; art.dataset.id = l.id; art.dataset.qty = String(l.quantity);
      frag.querySelector('[data-line-name]').textContent = l.name;
      var v = frag.querySelector('[data-line-variant]'); if (v) { var vt2 = [l.variant].concat(l.extras, l.planLabel, l.amountLabel, backorderLabel(l), l.problem ? extrasProblem(l.problem) : l.ruleText).filter(Boolean).join(' · '); v.textContent = vt2; v.hidden = !vt2; }
      var img = frag.querySelector('[data-line-image]'); if (l.image) { img.src = l.image; img.alt = l.name; } else { img.remove(); art.classList.add('no-img'); }
      var qi = frag.querySelector('[data-line-qty-input]'); qi.value = String(l.quantity); qi.max = String(capFor(l.slug)); qi.step = String(ruleFor(l.slug).step); qi.setAttribute('aria-label', tr('Quantity for {name}', { name: l.name }));
      frag.querySelector('[data-line-total]').textContent = fiat(l.lineCents, l.lineSats);
      box.appendChild(frag);
    });
    dq('[data-drawer-total]').textContent = fiat(cart.totalCents, cart.totalSats);
    var dRow = dq('[data-drawer-discount]'); dRow.hidden = true;
    if (cart.removed.length) drawerNote(removedText(cart.removed));
    if (!has) return;
    var seq = ++drawerSeq;
    previewDiscount(cart.lines.map(apiLine), []).then(function (r) {
      if (!r || seq !== drawerSeq || !drawerEl()) return;
      if (r.discountCents > 0) {
        showDiscounts(dRow, r, 'cd-row', '');
        dq('[data-drawer-total]').textContent = fiat(r.totalCents);
      }
    });
  }
  function openDrawer() {
    var d = drawerEl();
    if (!d) return false;
    if (!drawerOpen()) drawerFrom = document.activeElement;
    clearTimeout(drawerTimer);
    d.hidden = false;
    document.documentElement.classList.add('cd-lock');
    drawerNote('');
    renderDrawer();
    loadMissingProducts().then(function () { if (drawerEl() === d && !d.hidden) renderDrawer(); });
    requestAnimationFrame(function () { d.classList.add('open'); var panel = d.querySelector('.cd-panel'); if (panel) panel.focus(); });
    // No animation frame (hidden tab, tests): still open.
    d.classList.add('open');
    return true;
  }
  function closeDrawer() {
    var d = drawerEl();
    if (!d || d.hidden) return;
    d.classList.remove('open');
    document.documentElement.classList.remove('cd-lock');
    var done = function () { d.hidden = true; };
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) done(); else drawerTimer = setTimeout(done, 230);
    if (drawerFrom && drawerFrom.focus && document.contains(drawerFrom)) drawerFrom.focus();
    drawerFrom = null;
  }
  document.addEventListener('click', function (e) {
    var link = e.target.closest && e.target.closest('[data-cart-link]');
    if (link && drawerEl() && e.button === 0 && !(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)) { e.preventDefault(); openDrawer(); return; }
    if (e.target.closest && e.target.closest('[data-drawer-close]')) { closeDrawer(); return; }
    var line = e.target.closest && e.target.closest('.cd [data-line]');
    if (!line) return;
    var ref = lineById(line.dataset.id), qty = parseInt(line.dataset.qty, 10), step = e.target.closest('[data-line-step]');
    if (step && ref) setQuantity(ref, fit(ref, qty + parseInt(step.getAttribute('data-line-step'), 10), step.getAttribute('data-line-step') === '1'));
    if (e.target.closest('[data-line-remove]')) setQuantity(ref, 0);
  });
  document.addEventListener('change', function (e) {
    var input = e.target.closest && e.target.closest('.cd [data-line-qty-input]');
    if (!input) return;
    var v = parseInt(input.value, 10);
    var ref = lineById(input.closest('[data-line]').dataset.id);
    if (ref) setQuantity(ref, fit(ref, isFinite(v) ? v : 0, true));
  });
  document.addEventListener('keydown', function (e) {
    if (!drawerOpen()) return;
    if (e.key === 'Escape') { e.preventDefault(); closeDrawer(); return; }
    if (e.key !== 'Tab') return;
    var panel = dq('.cd-panel');
    var items = Array.prototype.filter.call(panel.querySelectorAll('a[href],button,input,select,textarea,[tabindex]:not([tabindex="-1"])'), function (n) { return !n.disabled && !n.hidden && !n.closest('[hidden]') && n.tabIndex >= 0; });
    if (!items.length) { e.preventDefault(); panel.focus(); return; }
    var first = items[0], last = items[items.length - 1];
    if (e.shiftKey && (document.activeElement === first || document.activeElement === panel)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    else if (!panel.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
  });
  window.addEventListener('bitpify:cart', function () { if (drawerOpen()) renderDrawer(); });
  window.addEventListener('bitpify:market', function () { if (drawerOpen()) renderDrawer(); });
  // The theme editor swaps the page's body: a drawer that was open does not survive it.
  window.addEventListener('bitpify:rerender', function () { document.documentElement.classList.remove('cd-lock'); });

  // ── Another address of this shop (src/routes/market.ts) ───────────────
  // The browser keeps a cart per address. The country picker sends it along, and the page it leads to takes it over,
  // when it has none yet. The server checks and prices every line again, as always.
  document.addEventListener('submit', function (e) {
    if (!e.target.matches || !e.target.matches('.market-switch')) return;
    var lines = readLines(), field = document.createElement('input');
    if (!lines.length) return;
    field.type = 'hidden'; field.name = 'cart';
    field.value = btoa(String.fromCharCode.apply(null, Array.from(new TextEncoder().encode(JSON.stringify(lines.slice(0, 20)))))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    if (field.value.length <= 6000) e.target.appendChild(field);
  });
  if (location.hash.indexOf('#cart=') === 0) {
    try {
      var brought = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(location.hash.slice(6).replace(/-/g, '+').replace(/_/g, '/')), function (ch) { return ch.charCodeAt(0); })));
      if (!readLines().length && Array.isArray(brought)) {
        writeLines(brought.slice(0, 20).filter(function (l) {
          return l && /^[a-z0-9][a-z0-9-]*(:[A-Za-z0-9_-]+)?$/.test(l.slug) && Number.isInteger(l.quantity) && l.quantity > 0;
        }));
      }
    } catch (e) { /* not a cart */ }
    history.replaceState(null, '', location.pathname + location.search);
  }

  // ── A shop front of the owner's own (src/core/storefrontApi.ts) ───────
  // It sends the buyer to /shop/cart/open with the cart after the #. The server says what of it is on sale; that becomes
  // the cart of this browser, and the links back lead to the page the buyer came from for as long as this tab is open.
  // An AI assistant's link (src/lib/agentCheckout.ts) has only a key there, "a.<key>": the server keeps what it prepared.
  var FRONT_KEY = 'bitpifyFront', VIA_KEY = 'bitpifyVia';
  function frontUrl(ordered) {
    try {
      var u = new URL(sessionStorage.getItem(FRONT_KEY) || '');
      if (!/^https?:$/.test(u.protocol)) return null;
      if (ordered) u.searchParams.set('ordered', '1');
      return u.href;
    } catch (e) { return null; }
  }
  function linkFront() {
    if (!frontUrl()) return;
    document.querySelectorAll('[data-back-to-front]').forEach(function (a) { a.href = frontUrl(a.getAttribute('data-back-to-front') === 'ordered'); });
    document.querySelectorAll('[data-front-only]').forEach(function (el) { el.hidden = false; });
  }
  linkFront();
  var opening = document.querySelector('[data-open-cart]');
  if (opening) {
    var sentCart = location.hash.slice(1), agentKey = /^a\.[a-f0-9]{64}$/.test(sentCart) ? sentCart.slice(2) : '', openFailed = function () { linkFront(); opening.querySelector('[data-opening]').hidden = true; opening.querySelector('[data-open-failed]').hidden = false; };
    history.replaceState(null, '', location.pathname);
    Promise.resolve().then(function () {
      if (agentKey) return JSON.stringify({ agent: agentKey });
      return new TextDecoder().decode(Uint8Array.from(atob(sentCart.replace(/-/g, '+').replace(/_/g, '/')), function (ch) { return ch.charCodeAt(0); }));
    }).then(function (body) {
      return fetch('/api/cms/cart/open', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: body });
    }).then(function (r) { return r.ok ? r.json() : null; }).then(function (r) {
      try { if (r && r.returnUrl) sessionStorage.setItem(FRONT_KEY, r.returnUrl); else if (agentKey) sessionStorage.removeItem(FRONT_KEY); } catch (e) { /* storage off */ }
      if (!r || !r.lines.length) return openFailed();
      writeLines(r.lines); storeCodes(codeList(r.codes.join(',')));
      try {
        sessionStorage.setItem(VIA_KEY, agentKey ? 'agent' : 'storefront');
        // For this tab, until the order is sent: the fields the assistant filled in, and which of its checkouts this is.
        if (agentKey) { sessionStorage.setItem('bitpifyAgent', agentKey); sessionStorage.setItem('bitpifyPrepared', JSON.stringify({ fields: r.fields || {}, rate: r.rate || null, country: r.country || '' })); }
        else ['bitpifyAgent', 'bitpifyPrepared'].forEach(function (k) { sessionStorage.removeItem(k); });
        if (r.country) sessionStorage.setItem('bitpifyPrefillCountry', r.country);
        if (!r.all) sessionStorage.setItem('bitpifyCartNote', '1');
      } catch (e) { /* storage off */ }
      // Something was left out: the buyer sees the cart first.
      location.replace(here(r.to === 'checkout' && r.all ? '/shop/checkout' : '/shop/cart'));
    }).catch(openFailed);
  }

  // ── Cart recovery link ────────────────────────────────────────────────
  // /shop/recover/<token> (emailed by the shop): puts the saved cart back, adopts the checkout, opens checkout.
  var recover = document.querySelector('[data-recover]');
  if (recover) {
    try {
      var rec = JSON.parse(recover.getAttribute('data-recover') || '{}');
      if (Array.isArray(rec.lines) && rec.lines.length) writeLines(rec.lines);
      if (typeof rec.token === 'string' && /^[A-Za-z0-9_-]{32,64}$/.test(rec.token)) localStorage.setItem(CHECKOUT_KEY, rec.token);
      if (typeof rec.email === 'string' && rec.email) sessionStorage.setItem('bitpifyPrefillEmail', rec.email);
    } catch (e) { /* the link on the page still works */ }
    location.replace(here('/shop/checkout'));
  }

  // ── Checkout ──────────────────────────────────────────────────────────
  var checkout = document.querySelector('[data-page="checkout"]');
  var form = document.getElementById('order-form');
  if (checkout && form) {
    var turnstileMode = checkout.getAttribute('data-turnstile'); // on | skip | off
    var formError = document.getElementById('form-error');
    var linesError = document.getElementById('lines-error');
    var submit = document.getElementById('submit');
    // The server renders data-payments="off" when BTCPay isn't connected yet: the button stays off.
    var checkoutPage = document.querySelector('[data-page="checkout"]');
    var paymentsClosed = !!checkoutPage && checkoutPage.dataset.payments === 'off';
    var EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    var fields = [
      ['buyer.name', 'f-name', tr('Name')], ['buyer.email', 'f-email', tr('Email')], ['buyer.country', 'f-country', tr('Country')],
      ['buyer.address', 'f-address', tr('Street address')], ['buyer.city', 'f-city', tr('City')],
      ['buyer.postalCode', 'f-postal', tr('Postal code')], ['buyer.locker', 'f-locker', tr('Locker or parcel shop id')], ['buyer.phone', 'f-phone', tr('Phone')], ['business.company', 'f-company', tr('Company name')],
    ];
    var prepared = null;
    try {
      var pre = sessionStorage.getItem('bitpifyPrefillEmail');
      var emailEl = document.getElementById('f-email');
      if (pre && emailEl && !emailEl.value) emailEl.value = pre;
      sessionStorage.removeItem('bitpifyPrefillEmail');
      // What an AI assistant filled in. The buyer is told, and nothing is saved from it before they change something themselves.
      if (sessionStorage.getItem('bitpifyVia') === 'agent') {
        prepared = JSON.parse(sessionStorage.getItem('bitpifyPrepared') || '{}');
        [['name', 'f-name'], ['email', 'f-email'], ['phone', 'f-phone'], ['address', 'f-address'], ['city', 'f-city'], ['postalCode', 'f-postal']].forEach(function (x) {
          var el = document.getElementById(x[1]), v = (prepared.fields || {})[x[0]];
          if (el && !el.value && typeof v === 'string') el.value = v;
        });
        document.querySelectorAll('[data-agent-note]').forEach(function (el) { el.hidden = false; });
      }
      // The country a shop front priced the cart for.
      var from = sessionStorage.getItem('bitpifyPrefillCountry') || (prepared && prepared.country), countryIn = document.getElementById('f-country');
      if (from && countryIn && !countryIn.value) { countryIn.value = from; if (countryIn.selectedIndex === -1) countryIn.value = ''; }
      sessionStorage.removeItem('bitpifyPrefillCountry');
    } catch (e) { /* storage off */ }
    // Every item digital (the server says so in the totals preview): no address or phone, no shipping.
    var digitalOnly = false;
    var SHIP_FIELDS = ['buyer.address', 'buyer.city', 'buyer.postalCode', 'buyer.locker', 'buyer.phone'];
    var ADDRESS_FIELDS = ['buyer.address', 'buyer.city', 'buyer.postalCode'];
    // The server renders data-phone="required|optional|off" on the checkout page. The country's shipping zone can
    // ask for less (the totals preview says so in shipping.phone), never more.
    var storePhone = (checkoutPage && checkoutPage.dataset.phone) || 'required';
    var phonePolicy = storePhone;
    // How the picked rate delivers: 'ship' (street address), 'pickup' (no address) or 'locker' (a locker id instead).
    var shipKind = 'ship';
    var lastShipping = null;
    function applyPhone(p) {
      phonePolicy = p === 'off' || p === 'optional' || p === 'required' ? p : storePhone;
      var el = document.getElementById('f-phone');
      if (!el) return;
      var box = el.closest('.field');
      if (box) box.hidden = phonePolicy === 'off';
      el.required = phonePolicy === 'required';
      var lab = document.querySelector('label[for="f-phone"]');
      if (lab) {
        lab.textContent = phonePolicy === 'optional' ? tr('Phone (optional)') : tr('Phone');
        if (phonePolicy === 'required') { var req = document.createElement('span'); req.className = 'req'; req.setAttribute('aria-hidden', 'true'); req.textContent = ' *'; lab.appendChild(req); }
      }
      if (phonePolicy !== 'required') setError('f-phone', '');
    }
    // The shop's own delivery: the buyer picks one of the times the server says are open, day by day.
    var locale = document.documentElement.lang || 'en';
    function dayText(on) { return new Date(on + 'T12:00:00Z').toLocaleDateString(locale === 'en' ? 'en-GB' : locale, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }); }
    function showTimes(rate) {
      var box = document.getElementById('delivery-box'), sel = document.getElementById('f-delivery');
      if (!box || !sel) return;
      var times = (rate && rate.local) || [], was = sel.value;
      box.hidden = !times.length;
      setError('f-delivery', '');
      var pick = document.createElement('option'); pick.value = ''; pick.textContent = tr('Pick a time');
      // The day is in each one, so the box says it once a time is picked.
      sel.replaceChildren.apply(sel, [pick].concat(times.map(function (x) {
        var o = document.createElement('option'); o.value = [x.on, x.from, x.to].join(' '); o.textContent = dayText(x.on) + ', ' + x.from + '–' + x.to; return o;
      })));
      if (times.some(function (x) { return [x.on, x.from, x.to].join(' ') === was; })) sel.value = was;
    }
    function applyKind() {
      var rate = lastShipping && (lastShipping.rates || []).find(function (x) { return x.id === selectedRate(); });
      shipKind = rate && (rate.kind === 'pickup' || rate.kind === 'locker') ? rate.kind : 'ship';
      showTimes(rate);
      var addr = document.getElementById('address-fields'), locker = document.getElementById('locker-fields'), note = document.getElementById('pickup-note');
      if (addr) addr.hidden = shipKind !== 'ship';
      if (locker) locker.hidden = shipKind !== 'locker';
      if (note) {
        note.hidden = shipKind !== 'pickup';
        // Only the area is known before payment; the address is on the order page once it is paid.
        note.textContent = shipKind === 'pickup' ? (rate.area ? tr('You collect this order in {area}.', { area: rate.area }) : tr('You collect this order.')) + ' ' + tr('The exact address and your pickup code are on your order page and in the payment email once the order is paid.') : '';
      }
      if (shipKind !== 'ship') ADDRESS_FIELDS.forEach(function (f) { setError(idFor[f], ''); });
      if (shipKind !== 'locker') setError('f-locker', '');
    }
    function setDigitalOnly(on) {
      digitalOnly = !!on;
      var box = document.getElementById('ship-fields'), note = document.getElementById('digital-note');
      if (box) box.hidden = digitalOnly;
      if (note) note.hidden = !digitalOnly;
      if (digitalOnly) SHIP_FIELDS.forEach(function (f) { var id = idFor[f]; if (id) setError(id, ''); });
    }
    var idFor = { delivery: 'f-delivery', 'buyer.note': 'f-note', poNumber: 'f-po', 'business.vatId': 'f-vat', 'acks.payInvoicedAmount': 'f-ack-pay', 'acks.readPayPage': 'f-ack-read', turnstileToken: 'turnstile' };
    fields.forEach(function (f) { idFor[f[0]] = f[1]; });
    // What the shop adds itself: texts, questions and tick boxes, each shown when the server says this order sees it.
    var parts = [].slice.call(document.querySelectorAll('[data-part]')), stops = [];
    parts.forEach(function (p) { if (p.dataset.kind !== 'text') idFor['answers.' + p.dataset.part] = 'cb-' + p.dataset.part; });
    function partLabel(key) { var l = document.querySelector('[data-part="' + key + '"] [data-label]'); return l ? clean(l.textContent) : ''; }
    function showParts(r) {
      if (r.blocks) parts.forEach(function (p) {
        p.hidden = r.blocks.indexOf(p.dataset.part) < 0;
        if (p.hidden && p.dataset.kind !== 'text') setError('cb-' + p.dataset.part, '');
      });
      stops = r.stops || [];
      show(document.getElementById('order-stops'), stops.join(' '));
    }

    var clean = function (v) { return String(v || '').replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim(); };
    var val = function (id) { var el = document.getElementById(id); return el ? el.value : ''; };
    var checked = function (id) { var el = document.getElementById(id); return !!(el && el.checked); };
    var unavailable = document.getElementById('unavailable');
    function setError(id, msg) {
      var el = document.getElementById(id);
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT')) {
        if (msg) { el.setAttribute('aria-invalid', 'true'); el.setAttribute('aria-describedby', id + '-error'); } else el.removeAttribute('aria-invalid');
      }
      show(document.getElementById(id + '-error'), msg);
    }
    function clearErrors() {
      Object.keys(idFor).forEach(function (k) { setError(idFor[k], ''); });
      show(formError, ''); show(linesError, '');
      if (unavailable) unavailable.hidden = true;
      document.querySelectorAll('[data-line-error]').forEach(function (n) { show(n, ''); });
    }
    function token() {
      var w = document.querySelector('#turnstile [name="cf-turnstile-response"]');
      return w ? clean(w.value) : '';
    }
    function currentLines() {
      return Array.prototype.map.call(document.querySelectorAll('#cart-lines [data-line]'), function (n) {
        var plan = Number(n.dataset.plan), out = { slug: n.dataset.slug, qty: Number(n.dataset.qty) };
        if (plan > 0) out.plan = plan;
        if (n.dataset.amount) out.amount = Number(n.dataset.amount);
        // The ship date this page shows for the line: the server refuses a backorder the buyer was not shown.
        if (n.dataset.backorder) out.backorder = n.dataset.backorder;
        var picks = picksOf(lineById(n.dataset.id));
        if (Object.keys(picks).length) out.addons = picks;
        return out;
      });
    }
    // Tip (src/core/pwyw.ts): null for none, { percent } or { cents }; 'bad' when the custom amount can't be read.
    function selectedTip() {
      var r = document.querySelector('#tip-box input[name="tip"]:checked');
      if (!r || r.value === 'none') return null;
      if (r.value.charAt(0) === 'p') return { percent: Number(r.value.slice(1)) };
      var cents = typedCents(parseAmount(val('tip-custom'), 'fiat'));
      return cents === null ? 'bad' : { cents: cents };
    }
    // A company with payment terms (src/core/terms.ts): the days the server offers for this order; null when it is paid now.
    var laterDays = null;
    function payLater() { var r = document.querySelector('#terms-box input[name="payterms"]:checked'); return laterDays !== null && !!r && r.value === 'later'; }
    function showTerms(r) {
      var box = document.getElementById('terms-box');
      if (!box) return;
      laterDays = r.terms && r.terms.ok ? r.terms.days : null;
      box.hidden = !r.terms;
      document.getElementById('terms-options').hidden = laterDays === null;
      show(document.getElementById('terms-note'), !r.terms || r.terms.ok ? '' : r.terms.why === 'late' ? tr('A payment of your company is overdue, so this order is paid now.')
        : r.terms.why === 'limit' ? tr('Your company can owe {amount} more, and this order is above that, so it is paid now.', { amount: fiatText(r.terms.leftCents) })
        : tr('Something in this order is delivered on payment, so it is paid now.'));
      // A balance pays now or not at all.
      ['credit-box', 'gift-box'].forEach(function (id) { var el = document.getElementById(id); if (el) el.hidden = payLater(); });
    }
    document.querySelectorAll('#terms-box input').forEach(function (el) { el.addEventListener('change', function () { refreshTotals(); }); });
    // A pre-order paid in two (src/core/deposits.ts): what the server last said is due now; null when all of it is.
    var depositCents = null;
    // Import duties and taxes as this page shows them (src/core/duties.ts): the server refuses another amount.
    var dutyCents = 0;
    function payInTwo() { var r = document.querySelector('#deposit-box input[name="paysplit"]:checked'); return !!r && r.value === 'deposit'; }
    function showDeposit(r) {
      var box = document.getElementById('deposit-box');
      depositCents = r.deposit ? r.deposit.nowCents : null;
      if (!box) return;
      box.hidden = !r.deposit || payLater();
      // In the store currency: the rest is a fixed amount in it, worked out in BTC when it is paid.
      if (!r.deposit) return;
      var ship = r.shippingCents !== null && r.shippingCents !== undefined;
      document.getElementById('deposit-now').textContent = tr('Pay a deposit of {amount} now', { amount: fiatText(r.deposit.nowCents) });
      document.getElementById('deposit-later').textContent = ship || digitalOnly ? tr('And {amount} when your pre-order is ready. We ship once that is paid.', { amount: fiatText(r.deposit.laterCents) }) : tr('And {amount} plus shipping when your pre-order is ready. We ship once that is paid.', { amount: fiatText(r.deposit.laterCents) });
      document.getElementById('deposit-full').textContent = tr('Pay everything now, {amount}', { amount: fiatText(r.grandTotalCents) });
    }
    document.querySelectorAll('#deposit-box input').forEach(function (el) { el.addEventListener('change', function () { refreshTotals(); }); });
    /** Same checks as the server; returns { errors } or { payload }. */
    function build() {
      if (clean(val('website')) !== '') return { honeypot: true, errors: [] };
      var errors = [];
      fields.forEach(function (f) {
        if (digitalOnly && SHIP_FIELDS.indexOf(f[0]) >= 0) return;
        if (f[0] === 'buyer.phone' && phonePolicy !== 'required') return; // optional or not asked (Settings → Checkout text, or the zone)
        if (shipKind !== 'ship' && ADDRESS_FIELDS.indexOf(f[0]) >= 0) return; // a pickup or locker asks for no street address
        if (f[0] === 'buyer.locker' && shipKind !== 'locker') return;
        if (f[0] === 'business.company' && !checked('f-business')) return;
        if (!clean(val(f[1]))) errors.push({ field: f[0], msg: tr('This field is required.') });
      });
      if (clean(val('f-email')) && !EMAIL.test(clean(val('f-email')))) errors.push({ field: 'buyer.email', msg: tr('Enter a valid email address.') });
      if (!checked('f-ack-pay')) errors.push({ field: 'acks.payInvoicedAmount', msg: tr('This confirmation is required.') });
      if (!checked('f-ack-read')) errors.push({ field: 'acks.readPayPage', msg: tr('This confirmation is required.') });
      var lines = currentLines();
      if (!lines.length) errors.push({ field: 'lines', msg: tr('Add at least one piece before sending.') });
      lines.forEach(function (l, at) {
        // Each item once: its rule counts all its lines.
        if (lines.findIndex(function (x) { return x.slug === l.slug; }) !== at) return;
        var n = lines.reduce(function (sum, x) { return x.slug === l.slug ? sum + x.qty : sum; }, 0);
        var why = Number.isInteger(n) && n > 0 ? ruleText(ruleFor(l.slug), n) : tr('This field is required.');
        if (why) errors.push({ field: 'lines', slug: l.slug, msg: why });
      });
      var answers = {};
      parts.forEach(function (p) {
        var key = p.dataset.part, id = 'cb-' + key, el = document.getElementById(id);
        if (p.hidden || p.dataset.kind === 'text' || !el) return;
        var v = el.type === 'checkbox' ? el.checked : el.tagName === 'TEXTAREA' ? el.value.trim() : clean(el.value);
        if (!v && p.dataset.required !== undefined) errors.push({ field: 'answers.' + key, msg: el.type === 'checkbox' ? tr('Tick this box to go on.') : tr('This field is required.') });
        answers[key] = v;
      });
      if (!errors.length && stops.length) errors.push({ field: 'stops', msg: tr('This order can’t be sent. The reason is above.') });
      if (errors.length) return { errors: errors };
      var buyer = { name: clean(val('f-name')), email: clean(val('f-email')), country: clean(val('f-country')) };
      if (!digitalOnly) {
        // Only what the picked rate needs leaves the browser: no street address for a pickup or a locker.
        if (shipKind === 'ship') { buyer.address = clean(val('f-address')); buyer.city = clean(val('f-city')); buyer.postalCode = clean(val('f-postal')); }
        if (shipKind === 'locker') buyer.locker = clean(val('f-locker'));
        buyer.phone = phonePolicy === 'off' ? '' : clean(val('f-phone'));
      }
      var note = clean(val('f-note'));
      if (note) buyer.note = note;
      var acks = { payInvoicedAmount: true, readPayPage: true };
      if (checked('f-ack-optional')) acks.optional = true;
      var payload = { lines: lines, buyer: buyer, acks: acks, turnstileToken: token(), website: '', lang: document.documentElement.lang || '', market: seenMarket() };
      if (Object.keys(answers).length) payload.answers = answers;
      var tip = selectedTip();
      if (tip === 'bad') return { errors: [{ field: 'tip', msg: tr('Enter the tip as an amount, like 2.00, or pick another option.') }] };
      if (tip) payload.tip = tip;
      if (appliedCodes.length) payload.discountCodes = appliedCodes;
      var rate = selectedRate();
      if (rate) payload.shippingRate = rate;
      // A price from a carrier can change: the server takes the order only at the price shown here.
      var shown = lastShipping && (lastShipping.rates || []).find(function (x) { return x.id === rate; });
      if (shown && shown.live) payload.shippingCents = shown.priceCents;
      if (shown && shown.local && shown.local.length) {
        var at = val('f-delivery').split(' ');
        if (at.length !== 3) return { errors: [{ field: 'delivery', msg: tr('Pick a delivery time.') }] };
        payload.delivery = { on: at[0], from: at[1], to: at[2] };
      }
      if (dutyCents) payload.duty = dutyCents;
      // The deposit as this page showed it: the server refuses another one.
      if (payLater()) payload.payLater = laterDays;
      else {
        if (depositCents !== null && payInTwo()) payload.deposit = depositCents;
        if (checked('use-credit')) payload.useCredit = true;
        if (appliedGift) payload.giftCard = appliedGift;
      }
      try { var via = sessionStorage.getItem(VIA_KEY); if (via === 'storefront' || via === 'agent') payload.via = via; } catch (e) { /* storage off */ }
      if (clean(val('f-po'))) payload.poNumber = clean(val('f-po'));
      // The server checks the VAT number itself; "reverse" only says which total this page showed.
      // Ordering for a company: the server puts its own name and VAT number on the order.
      if (companyNote) payload.business = { company: companyNote.dataset.company, reverse: sawReverse };
      else if (checked('f-business')) payload.business = { company: clean(val('f-company')), vatId: clean(val('f-vat')), reverse: sawReverse };
      return { payload: payload };
    }
    function showErrors(errors) {
      var focused = false, missing = [];
      errors.forEach(function (e) {
        if (e.field === 'lines') { if (e.slug) lineError(e.slug, changeInCart(e.msg)); else show(linesError, e.msg); return; }
        if (e.field === 'tip') { show(document.getElementById('tip-error'), e.msg); var tc = document.getElementById('tip-custom'); if (tc && !focused) { tc.focus(); focused = true; } return; }
        var id = idFor[e.field];
        if (!id) { show(formError, e.msg); return; }
        setError(id, e.msg);
        var label = fields.find(function (f) { return f[0] === e.field; });
        if (label) missing.push(label[2]);
        else if (e.field.indexOf('answers.') === 0) missing.push(partLabel(e.field.slice(8)));
        else if (e.field.indexOf('acks.') === 0 && missing.indexOf(tr('the confirmations under “Before you send”')) < 0) missing.push(tr('the confirmations under “Before you send”'));
        if (!focused) { var el = document.getElementById(id); if (el) el.focus(); focused = true; }
      });
      if (missing.length) show(formError, tr('Please fill in all required fields before sending: {fields}.', { fields: missing.join(', ') }));
    }
    function setLoading(on) {
      form.setAttribute('aria-busy', on ? 'true' : 'false');
      submit.disabled = on || paymentsClosed;
      submit.querySelector('[data-label]').hidden = on;
      submit.querySelector('[data-sending]').hidden = !on;
    }
    /** All of an item in this order. */
    function qtyOf(slug) { return currentLines().reduce(function (n, l) { return l.slug === slug ? n + l.qty : n; }, 0); }
    /** The server's rule is the one that counts, when it changed since this page was opened. */
    function newRule(slug, rule) { if (DATA.products[slug]) DATA.products[slug].rule = rule; }
    function changeInCart(msg) { return msg + ' ' + tr('Change the quantity in your cart.'); }
    function lineError(slug, msg) {
      var line = document.querySelector('#cart-lines [data-line][data-slug="' + CSS.escape(slug) + '"] [data-line-error]');
      if (line) { show(line, msg); line.closest('[data-line]').scrollIntoView({ block: 'nearest' }); } else show(linesError, msg);
    }

    form.addEventListener('focusout', function (e) {
      var t = e.target;
      if (!t || !t.id || t.name === 'website') return;
      var built = build();
      var field = Object.keys(idFor).find(function (k) { return idFor[k] === t.id; });
      if (!field) return;
      var m = (built.errors || []).find(function (x) { return x.field === field; });
      setError(t.id, m ? m.msg : '');
    });

    form.addEventListener('change', function (e) {
      if (e.target && e.target.type === 'checkbox' && e.target.checked) setError(e.target.id, '');
    });

    function orderHeaders() {
      var h = { 'content-type': 'application/json', accept: 'application/json' }, agent = '';
      if (checkoutToken(false)) h['x-bp-checkout'] = checkoutToken(false);
      try { agent = sessionStorage.getItem('bitpifyAgent') || ''; } catch (e) { /* storage off */ }
      if (agent) h['x-bp-agent'] = agent;
      return h;
    }
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      clearErrors();
      var built = build();
      if (built.honeypot) return;
      if (built.errors) { showErrors(built.errors); return; }
      if (turnstileMode === 'on' && !built.payload.turnstileToken) { show(document.getElementById('turnstile-error'), tr('The check failed. Please retry it.')); return; }
      if (turnstileMode === 'off') { if (unavailable) unavailable.hidden = false; return; }
      setLoading(true);
      fetch('/api/cms/orders', {
        method: 'POST',
        credentials: 'same-origin',
        headers: orderHeaders(),
        body: JSON.stringify(built.payload),
      }).then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (body) { return { status: res.status, body: body || {} }; });
      }).then(function (r) {
        if (r.status === 201 && r.body.orderId && r.body.receiptToken) {
          writeLines([]);
          forgetCheckoutToken();
          storeCodes([]);
          // The server only returns a checkout URL on the BTCPay origin. Anything else
          // keeps the manual flow: the receipt token stays in the fragment.
          var pay = r.body.checkoutUrl;
          if (typeof pay === 'string' && /^https?:\/\//i.test(pay)) {
            location.assign(pay);
            return;
          }
          location.assign(here('/shop/order/received') + '?id=' + encodeURIComponent(r.body.orderId) + '#t=' + encodeURIComponent(r.body.receiptToken));
          return;
        }
        if (r.status === 409 && r.body.error === 'discount_unavailable') {
          setCodes([]); show(discountError, tr('That discount just ran out, so it was removed. Check the new total and send again.'));
          return;
        }
        if (r.status === 429 && r.body.error === 'gift_card_rate_limited') { show(giftError, tr('Too many tries. Wait a few minutes.')); return; }
        if (r.status === 400 && r.body.field === 'giftCard') { setGift(''); show(giftError, tr('This gift card code can’t be used.')); refreshTotals(); return; }
        if (r.status === 400 && r.body.field === 'balance') { show(formError, tr('Store credit and gift cards can’t pay for a gift card. Remove them to send this order.')); return; }
        if (r.status === 409 && r.body.error === 'balance_changed') { show(formError, tr('Your balance changed. Check the new total and send again.')); refreshTotals(); return; }
        if (r.status === 409 && r.body.error === 'deposit_changed') { refreshTotals().then(function () { show(formError, tr('The deposit changed. Check what is due now and send again.')); }); return; }
        if (r.status === 409 && r.body.error === 'terms_changed') { refreshTotals().then(function () { show(formError, tr('This order can’t be paid later any more. Check when it is due and send again.')); }); return; }
        if (r.status === 409 && r.body.error === 'market_changed') { switchMarket(clean(val('f-country'))).then(function () { return refreshTotals(); }).then(function () { show(formError, tr('The prices for your country changed. Check the new total and send again.')); }); return; }
        if (r.status === 409 && r.body.error === 'duty_changed') { refreshTotals().then(function () { show(formError, tr('Import duties and taxes changed. Check the new total and send again.')); }); return; }
        if (r.status === 409 && r.body.error === 'shipping_changed') { show(formError, tr('The delivery price changed. Check the new total and send again.')); refreshTotals(); return; }
        if (r.status === 409 && r.body.error === 'delivery_changed') { refreshTotals().then(function () { setError('f-delivery', tr('This time is taken now. Pick another one.')); var s = document.getElementById('f-delivery'); if (s) s.focus(); }); return; }
        if (r.status === 409 && r.body.error === 'order_stopped') { refreshTotals(); stops = r.body.messages || []; show(document.getElementById('order-stops'), stops.join(' ')); show(formError, tr('This order can’t be sent. The reason is above.')); return; }
        if (r.status === 409 && r.body.error === 'checkout_changed') { show(formError, tr('The shop changed this page while you were on it. Reload it, then send your order again.')); return; }
        if (r.status === 409 && r.body.error === 'vat_changed') { sawReverse = false; refreshTotals().then(function () { show(formError, tr('VAT is charged on this order after all. Check the new total and send again.')); }); return; }
        if (r.status === 409 && r.body.error === 'price_changed') { show(formError, r.body.message || tr('The price of an item changed. Check your cart and send again.')); refreshTotals(); return; }
        if (r.status === 409 && r.body.error === 'backorder_changed') {
          // Show what is true now; sending again then accepts that date.
          var item = DATA.products[r.body.slug];
          if (item) { item.stock = r.body.stock; item.backorder = r.body.backorder || ''; }
          renderLines(false); refreshTotals();
          show(formError, r.body.backorder ? tr('Some items are now on backorder. Check the ship date in your order, then send again.') : tr('That quantity is no longer available.'));
          return;
        }
        if (r.status === 409 && r.body.error === 'not_shippable') { lineError(r.body.slug || '', tr('We can’t ship that many of this item to your country right now. Lower the quantity, remove it or choose another country.')); return; }
        if (r.status === 409) { lineError(r.body.slug || '', tr('That quantity is no longer available.')); return; }
        if (r.status === 400) {
          var f = r.body.field || '';
          if (f === 'answers') {
            var asked = document.querySelector('[data-part="' + CSS.escape(r.body.part || '') + '"]');
            // Asked since this page was opened.
            if (!asked) { show(formError, tr('The shop changed this page while you were on it. Reload it, then send your order again.')); return; }
            asked.hidden = false; setError('cb-' + r.body.part, tr('Please check this field.')); document.getElementById('cb-' + r.body.part).focus(); return;
          }
          if (f === 'lines.amount') { lineError(r.body.slug || '', (r.body.message || tr('Check the price you entered.')) + ' ' + tr('Change it on the product page.')); return; }
          if (f === 'lines.qty' && r.body.rule) { newRule(r.body.slug, r.body.rule); lineError(r.body.slug, changeInCart(ruleText(r.body.rule, qtyOf(r.body.slug)) || r.body.message)); return; }
          if (f === 'lines.total') { show(linesError, minOrderText(r.body.minOrderCents) + ' ' + tr('Add more to your cart.')); linesError.scrollIntoView({ block: 'nearest' }); return; }
          if (f === 'lines.addons') { lineError(r.body.slug || '', extrasProblem(r.body.message || tr('An extra on this item is no longer offered.'))); return; }
          if (f === 'tip') { show(document.getElementById('tip-error'), r.body.message || tr('Check the tip.')); refreshTotals(); return; }
          if (f === 'discountCode') {
            setCodes(r.body.code ? appliedCodes.filter(function (c) { return c !== r.body.code; }) : []);
            var why = r.body.message || tr('This code can’t be used on this order.');
            show(discountError, why);
            refreshTotals().then(function () { show(discountError, why); });
            return;
          }
          if (f === 'shippingRate') { show(document.getElementById('shipping-error'), r.body.message || tr('Pick a shipping option.')); refreshTotals(); return; }
          if (f === 'buyer.country' && r.body.message) { setError('f-country', r.body.message); document.getElementById('f-country').focus(); return; }
          if (f === 'business.vatId') { setError('f-vat', tr('This is not the format of an EU VAT number. Check it, or leave it empty.')); document.getElementById('f-vat').focus(); return; }
          if (f.indexOf('lines') === 0) lineError(r.body.slug || '', tr('This piece is no longer for sale. Remove it from your cart.'));
          else if (idFor[f]) setError(idFor[f], tr('Please check this field.'));
          else show(formError, tr('The order was not sent. Please check your details.'));
          return;
        }
        if (r.status === 403 && r.body.error === 'subscription_needs_account') {
          show(formError, tr('Subscriptions need an account, so we can email each renewal invoice. Sign in or create an account, then check out again.'));
          var signIn = document.createElement('a'); signIn.href = here('/account/login') + '?next=' + encodeURIComponent(here('/shop/checkout')); signIn.textContent = ' ' + tr('Sign in →'); formError.appendChild(signIn);
          return;
        }
        if (r.status === 400 && r.body.field === 'lines.plan') { lineError(r.body.slug || '', said(r.body.message) || tr('That subscription option isn’t available any more.')); return; }
        if (r.status === 403) { show(document.getElementById('turnstile-error') || formError, tr('The check failed. Please retry it.')); if (window.turnstile) window.turnstile.reset(); return; }
        if (r.status === 429 && r.body.error === 'rate_limited') { show(formError, tr('Too many orders from this connection in the last hour. Please try again later, or email us.')); return; }
        if (r.status === 429) { show(formError, tr('You already have orders waiting for an invoice or payment. Pay or cancel one first, or email us.')); return; }
        if (r.status === 503 && r.body.error === 'payments_not_connected') { var closed = document.getElementById('not-taking-orders'); if (closed) closed.hidden = false; paymentsClosed = true; return; }
        if (r.status === 503) { if (unavailable) unavailable.hidden = false; return; }
        show(formError, tr('The order was not sent. Please try again.'));
      }).catch(function () {
        show(formError, tr('The order was not sent. Please try again.'));
      }).then(function () { setLoading(false); });
    });

    // Discount code: checked by the server against the current lines.
    var appliedCodes = [];
    // The last totals shown were without VAT (reverse charge).
    var sawReverse = false;
    var codeInput = document.getElementById('discount-code');
    var discountError = document.getElementById('discount-error');
    // A gift card code pays; it is checked by the server, kept in memory only and never stored in the browser.
    var appliedGift = '';
    var giftInput = document.getElementById('gift-code');
    var giftError = document.getElementById('gift-error');
    function setGift(code) {
      appliedGift = code;
      var tag = document.getElementById('gift-tag');
      if (!tag) return;
      tag.hidden = !code;
      document.getElementById('gift-tag-code').textContent = code ? '····' + code.replace(/[\s-]/g, '').slice(-4).toUpperCase() : '';
      if (code) giftInput.value = '';
    }
    var refreshTotals = function (tryCodes, tryGift) {
      var lines = currentLines();
      var dLines = document.getElementById('discount-lines');
      if (!lines.length) { if (dLines) dLines.hidden = true; showFreeShipping(null); return Promise.resolve(); }
      var codes = tryCodes || appliedCodes;
      var tip = selectedTip();
      show(document.getElementById('tip-error'), tip === 'bad' ? 'Enter the tip as an amount, like 2.00.' : '');
      var sent = hasLiveRate() ? liveAddress() : { city: '', postalCode: '' };
      return previewDiscount(lines, codes, { country: clean(val('f-country')), shippingRate: selectedRate() || (prepared && prepared.rate) || null, city: sent.city, postalCode: sent.postalCode, tip: tip === 'bad' ? null : tip, useCredit: checked('use-credit') && !payLater(), payDeposit: payInTwo() && !payLater(), giftCard: payLater() ? '' : tryGift || appliedGift, business: checked('f-business') && clean(val('f-vat')) ? { vatId: clean(val('f-vat')) } : null }).then(function (r) {
        if (!r) return;
        showBusiness(r);
        if (r.balanceError) show(formError, tr('Store credit and gift cards can’t pay for a gift card. Remove them to send this order.'));
        if (r.giftError) { setGift(''); show(giftError, r.giftError === 'rate' ? tr('Too many tries. Wait a few minutes.') : tr('This gift card code can’t be used.')); }
        else if (tryGift && r.giftCents > 0) { setGift(tryGift); show(giftError, ''); }
        if (codes.length) {
          if (r.codes) setCodes(r.codes);
          show(discountError, r.codeError ? codeMessages(r) : '');
        }
        if (r.subtotalCents === undefined) return;
        setDigitalOnly(r.digitalOnly);
        renderShipping(r.shipping);
        showParts(r);
        // The first answer says whether a carrier prices the delivery; only then are the city and postal code needed, and sent.
        if (hasLiveRate() && (liveAddress().city !== sent.city || liveAddress().postalCode !== sent.postalCode)) return refreshTotals(tryCodes, tryGift);
        var on = r.discountCents > 0, ship = r.shippingCents !== null && r.shippingCents !== undefined, tipOn = r.tipCents > 0;
        var creditOn = r.creditCents > 0, giftOn = r.giftCents > 0, paidOn = creditOn || giftOn;
        if (dLines) dLines.hidden = !on && !ship && !tipOn && !paidOn && !(r.duty && r.duty.cents) && !(r.tax && r.tax.reverse);
        var creditRow = document.getElementById('credit-row'), dueRow = document.getElementById('due-row');
        if (creditRow) { creditRow.hidden = !creditOn; if (creditOn) document.getElementById('credit-fiat').textContent = '−' + fiat(r.creditCents); }
        if (dueRow) { dueRow.hidden = !paidOn; if (paidOn) document.getElementById('due-fiat').textContent = fiat(r.dueCents); }
        var giftRow = document.getElementById('gift-row');
        if (giftRow) { giftRow.hidden = !giftOn; if (giftOn) document.getElementById('gift-fiat').textContent = '−' + fiat(r.giftCents); }
        var tipRow = document.getElementById('tip-row');
        if (tipRow) { tipRow.hidden = !tipOn; if (tipOn) document.getElementById('tip-fiat').textContent = fiat(r.tipCents); }
        dutyCents = r.duty ? r.duty.cents : 0;
        var dutyRow = document.getElementById('duty-row');
        if (dutyRow) { dutyRow.hidden = !dutyCents; if (dutyCents) document.getElementById('duty-fiat').textContent = fiat(dutyCents); }
        show(document.getElementById('duty-note'), r.duty && r.duty.mode === 'notice' ? tr('Import duties and taxes are not included. You pay them to the carrier on delivery.') : '');
        if (r.tipError) show(document.getElementById('tip-error'), r.tipError);
        (r.lineErrors || []).forEach(function (x) { if (x.rule) newRule(x.slug, x.rule); lineError(x.slug, x.rule ? changeInCart(ruleText(x.rule, qtyOf(x.slug)) || x.message) : x.addon !== undefined ? extrasProblem(x.message) : said(x.message) + ' ' + tr('Change it on the product page.')); });
        if (r.minOrderCents) { show(linesError, minOrderText(r.minOrderCents) + ' ' + tr('Add more to your cart.')); linesError.dataset.min = '1'; } else if (linesError.dataset.min) { delete linesError.dataset.min; show(linesError, ''); }
        document.getElementById('subtotal-fiat').textContent = fiat(r.subtotalCents);
        var dRow = document.getElementById('discount-row');
        if (dRow) { if (on) showDiscounts(dRow, r, 'spread discount-line', 'muted'); else dRow.hidden = true; }
        var sRow = document.getElementById('shipping-row');
        if (sRow) sRow.hidden = !ship;
        if (ship) {
          var picked = (r.shipping.rates || []).find(function (x) { return x.id === r.shipping.selected; });
          document.getElementById('shipping-label').textContent = tr('Shipping') + (picked ? ' · ' + picked.name : '');
          document.getElementById('shipping-fiat').textContent = r.shippingCents ? fiat(r.shippingCents) : tr('Free');
        }
        var sNote = document.getElementById('shipping-note');
        if (sNote) sNote.textContent = digitalOnly ? tr('Nothing to ship: downloads only.') : ship ? tr('Shipping is confirmed on the invoice.') : tr('Shipping is quoted with the invoice.');
        var tRow = document.getElementById('tax-row');
        if (tRow) {
          var vatRows = taxRows(r.tax), more = document.getElementById('tax-rows');
          tRow.hidden = !vatRows.length;
          if (vatRows.length) {
            document.getElementById('tax-label').textContent = vatRows[0][0];
            document.getElementById('tax-fiat').textContent = vatRows[0][1];
          }
          if (more) {
            more.replaceChildren();
            vatRows.slice(1).forEach(function (x) {
              var row = document.createElement('div'); row.className = 'spread';
              var a = document.createElement('span'); a.className = 'muted'; a.textContent = x[0];
              var b = document.createElement('span'); b.textContent = x[1];
              row.appendChild(a); row.appendChild(b); more.appendChild(row);
            });
          }
        }
        fillPrice(document.getElementById('cart-total'), ship ? r.grandTotalCents : r.totalCents);
        billedNote(ship ? r.grandTotalCents : r.totalCents);
        showTerms(r); showDeposit(r);
        showFreeShipping(r);
      });
    };
    /** True when what is offered depends on the address: a carrier's price, or the shop's own delivery. */
    function liveAddress() { return { city: clean(val('f-city')), postalCode: clean(val('f-postal')) }; }
    /** Also when the shop delivers itself: which postal codes it does. */
    function hasLiveRate() { return !!lastShipping && (lastShipping.asksPostal || (lastShipping.rates || []).some(function (x) { return x.live; })); }
    function selectedRate() {
      var el = document.querySelector('#shipping-options input[name="shipping-rate"]:checked');
      return el ? Number(el.value) : null;
    }
    function renderShipping(s) {
      var box = document.getElementById('shipping-box'), opts = document.getElementById('shipping-options'), err = document.getElementById('shipping-error');
      lastShipping = s || null;
      applyPhone(s && s.phone);
      if (!box || !opts) { applyKind(); return; }
      if (!s) { box.hidden = true; opts.replaceChildren(); show(err, ''); applyKind(); return; }
      box.hidden = false;
      show(err, said(s.error || ''));
      var current = selectedRate();
      opts.replaceChildren();
      (s.rates || []).forEach(function (rate) {
        var label = document.createElement('label'); label.className = 'ship-opt';
        var input = document.createElement('input'); input.type = 'radio'; input.name = 'shipping-rate'; input.value = String(rate.id);
        input.checked = rate.id === (s.rates.some(function (x) { return x.id === current; }) ? current : s.selected);
        var name = document.createElement('span'); name.className = 'ship-name'; name.textContent = rate.name;
        if (rate.local) {
          var own = document.createElement('span'); own.className = 'ship-sub'; own.textContent = tr('We deliver it ourselves'); name.appendChild(own);
        }
        if (rate.kind === 'pickup' || rate.kind === 'locker') {
          var sub = document.createElement('span'); sub.className = 'ship-sub';
          sub.textContent = rate.kind === 'pickup' ? tr('Pickup') + (rate.area ? ' · ' + rate.area : '') : tr('Parcel locker or parcel shop');
          name.appendChild(sub);
        }
        var price = document.createElement('span'); price.className = 'ship-price'; price.textContent = rate.priceCents ? fiat(rate.priceCents) : tr('Free');
        label.appendChild(input); label.appendChild(name); label.appendChild(price); opts.appendChild(label);
      });
      applyKind();
    }
    var giftApply = document.getElementById('gift-apply');
    if (giftApply) {
      var tryGiftCode = function () { var v = clean(giftInput.value); if (v) refreshTotals(undefined, v); };
      giftApply.addEventListener('click', tryGiftCode);
      giftInput.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); tryGiftCode(); } });
      document.getElementById('gift-remove').addEventListener('click', function () { setGift(''); show(giftError, ''); refreshTotals(); });
    }
    var useCredit = document.getElementById('use-credit');
    if (useCredit) useCredit.addEventListener('change', function () { refreshTotals(); });
    // Buying for a business: company and VAT number. The server checks the number and says why VAT is or is not charged.
    var businessBox = document.getElementById('f-business'), companyNote = document.getElementById('company-note');
    function showBusiness(r) {
      sawReverse = !!(r.tax && r.tax.reverse);
      var why = r.business && r.business.status, el = document.getElementById('vat-note');
      if (!el) return;
      setError('f-vat', why === 'format' ? tr('This is not the format of an EU VAT number. Check it, or leave it empty.') : '');
      el.textContent = why === 'reverse' ? tr('Reverse charge: no VAT is charged. Your company accounts for it.')
        : why === 'invalid' ? tr('The EU’s VIES service does not confirm this number, so VAT is charged. Check the number.')
        : why === 'unavailable' ? tr('The number could not be checked right now, so VAT is charged. You can order anyway, or try again in a few minutes.')
        : why === 'other_country' ? tr('The number is from another country than the delivery, so VAT is charged.')
        : why === 'pickup' ? tr('You collect this order yourself, so VAT is charged.')
        : companyNote ? '' : tr('With its country letters, like DE123456789.');
    }
    if (businessBox) {
      businessBox.addEventListener('change', function () { document.getElementById('business-fields').hidden = !businessBox.checked; refreshTotals(); });
      document.getElementById('f-vat').addEventListener('change', function () { refreshTotals(); });
    }
    var countryEl = document.getElementById('f-country');
    if (countryEl) countryEl.addEventListener('change', function () { setError('f-country', ''); refreshTotals(); });
    ['f-city', 'f-postal'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.addEventListener('change', function () { if (hasLiveRate()) refreshTotals(); });
    });
    var shipOpts = document.getElementById('shipping-options');
    if (shipOpts) shipOpts.addEventListener('change', function () { show(document.getElementById('shipping-error'), ''); applyKind(); refreshTotals(); });
    var tipBox = document.getElementById('tip-box');
    if (tipBox) {
      tipBox.addEventListener('change', function (e) {
        if (e.target && e.target.name === 'tip') {
          var cf = document.getElementById('tip-custom-field');
          if (cf) cf.hidden = e.target.value !== 'custom';
          if (e.target.value === 'custom') { var ci = document.getElementById('tip-custom'); if (ci) ci.focus(); }
        }
        refreshTotals();
      });
    }
    function setCodes(codes) {
      appliedCodes = codes.slice();
      storeCodes(appliedCodes);
      showCodeTags(document.getElementById('discount-tag'), appliedCodes, function (code) {
        setCodes(appliedCodes.filter(function (c) { return c !== code; })); show(discountError, ''); refreshTotals(); if (codeInput) codeInput.focus();
      });
      var entry = document.querySelector('.discount-entry');
      if (entry) entry.hidden = appliedCodes.length >= MAX_CODES;
    }
    var applyCode = function () {
      var code = clean(codeInput && codeInput.value).toUpperCase();
      show(discountError, '');
      if (!code) { show(discountError, 'Enter a discount code.'); return; }
      if (!/^[A-Z0-9_-]{3,40}$/.test(code)) { show(discountError, 'This code isn’t valid.'); return; }
      if (appliedCodes.indexOf(code) >= 0) { if (codeInput) codeInput.value = ''; return; }
      if (appliedCodes.length >= MAX_CODES) { show(discountError, tr('You can use up to {n} discount codes on one order.', { n: MAX_CODES })); return; }
      var btn = document.getElementById('discount-apply');
      if (btn) btn.disabled = true;
      refreshTotals(appliedCodes.concat(code)).then(function () {
        if (btn) btn.disabled = false;
        if (codeInput && appliedCodes.indexOf(code) >= 0) codeInput.value = '';
      });
    };
    var applyBtn = document.getElementById('discount-apply');
    if (applyBtn) applyBtn.addEventListener('click', applyCode);
    if (codeInput) codeInput.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); applyCode(); } });

    renderLines(false);
    var fromUrl = new URLSearchParams(location.search).get('discount');
    var startCodes = codeList(fromUrl).concat(storedCodes()).filter(function (c, i, all) { return all.indexOf(c) === i; }).slice(0, MAX_CODES);
    refreshTotals(startCodes);
    window.addEventListener('bitpify:cart', function () { renderLines(false); refreshTotals(); });

    // Signed-in account: fill empty fields from the saved default address.
    fetch('/api/cms/me', { credentials: 'same-origin', headers: { accept: 'application/json' } })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (me) {
        if (!me || me.signedIn !== true) return;
        var a = me.address || {};
        var fill = function (id, v) {
          var el = document.getElementById(id);
          if (!el || el.value || typeof v !== 'string' || !v) return;
          if (el.tagName === 'SELECT') {
            var want = v.trim().toLowerCase();
            var opt = Array.prototype.find.call(el.options, function (o) { return o.value.toLowerCase() === want || (o.dataset.code || '').toLowerCase() === want; });
            if (opt) { el.value = opt.value; el.dispatchEvent(new Event('change', { bubbles: true })); }
          } else el.value = v;
        };
        // A company's saved addresses: the default one is filled in, and picking another replaces every field.
        var places = me.companyAddresses || [], pick = document.getElementById('company-address');
        if (pick && places.length) {
          places.forEach(function (p, i) { var o = document.createElement('option'); o.value = String(i); o.textContent = [p.label, p.name, p.address, p.city].filter(Boolean).join(', '); pick.appendChild(o); });
          document.getElementById('company-address-box').hidden = false;
          var use = function (p) {
            ['f-name', 'f-country', 'f-address', 'f-city', 'f-postal', 'f-phone'].forEach(function (id) { var el = document.getElementById(id); if (el) el.value = ''; });
            fill('f-name', p.name); fill('f-country', p.country); fill('f-address', p.address); fill('f-city', p.city); fill('f-postal', p.postalCode); fill('f-phone', p.phone);
            refreshTotals();
          };
          pick.addEventListener('change', function () { if (pick.value !== '') use(places[+pick.value]); });
          // Nothing typed yet: start from the default.
          if (!val('f-name') && !val('f-address')) { pick.value = '0'; use(places[0]); fill('f-email', me.email); return; }
        }
        fill('f-email', me.email); fill('f-name', a.name || me.name); fill('f-country', a.country); fill('f-address', a.address);
        fill('f-city', a.city); fill('f-postal', a.postalCode); fill('f-phone', a.phone);
      })
      .catch(function () { /* prefill is a convenience */ });

    // Abandoned checkouts: once the email is valid, the cart and contact details are saved for this browser's
    // token (the page says so under the email field). Sending the order completes it (header x-bp-checkout).
    var saveDraft = checkout.dataset.abandoned === 'on', typed = !prepared;
    if (prepared) form.addEventListener('input', function () { typed = true; });
    var lastSent = '', draftTimer = 0;
    function sendDraft() {
      var email = clean(val('f-email')).toLowerCase();
      var lines = currentLines();
      if (!saveDraft || !typed || !EMAIL.test(email) || !lines.length) return;
      var body = JSON.stringify({ token: checkoutToken(true), email: email, name: clean(val('f-name')), country: clean(val('f-country')), lines: lines, discountCode: appliedCodes.join(',') });
      if (body === lastSent) return;
      lastSent = body;
      fetch('/api/cms/checkouts', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: body, keepalive: true }).catch(function () { /* best effort */ });
    }
    function queueDraft() { clearTimeout(draftTimer); draftTimer = setTimeout(sendDraft, 800); }
    if (saveDraft) {
      ['f-email', 'f-name', 'f-country'].forEach(function (id) { var el = document.getElementById(id); if (el) el.addEventListener('change', queueDraft); });
      window.addEventListener('bitpify:cart', queueDraft);
      document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') sendDraft(); });
      // A recovery link prefilled the email: save right away, so the restored checkout stays linked.
      setTimeout(queueDraft, 1500);
    }
  }

  // ── Order received ────────────────────────────────────────────────────
  if (document.querySelector('[data-page="received"]')) {
    var id = new URLSearchParams(location.search).get('id') || '';
    var t = new URLSearchParams(location.hash.slice(1)).get('t') || '';
    // Drop the token from the address bar and history.
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);
    var refEl = document.getElementById('order-ref');
    if (refEl && id) refEl.textContent = id;
    var loading = document.getElementById('summary-loading');
    var fallback = function () { if (loading) loading.hidden = true; var fb = document.getElementById('summary-fallback'); if (fb) fb.hidden = false; };
    if (!id || !t) fallback();
    else {
      fetch('/api/cms/orders/' + encodeURIComponent(id) + '/summary?lang=' + encodeURIComponent(document.documentElement.lang || '') + '&t=' + encodeURIComponent(t), { headers: { accept: 'application/json' }, credentials: 'same-origin' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (s) {
          if (!s || !Array.isArray(s.lines)) return fallback();
          if (loading) loading.hidden = true;
          // As the buyer saw it: an order keeps its currency and rate.
          DATA.currency = s.currency; useMoney(s.market);
          var list = document.getElementById('summary-lines');
          s.lines.forEach(function (l) {
            var li = document.createElement('li');
            var name = document.createElement('span'); name.textContent = l.qty + ' × ' + l.name + (l.backorderQty ? ' · ' + tr('{n} on backorder, ships by {date}', { n: l.backorderQty, date: shipDate(l.backorderDate) }) : '');
            var price = document.createElement('span'); price.textContent = fiat(l.lineCents);
            li.appendChild(name); li.appendChild(price); list.appendChild(li);
          });
          (s.discounts || (s.discountCents ? [{ title: s.discountTitle, amountCents: s.discountCents }] : [])).forEach(function (d) {
            var dl = document.createElement('li');
            var dn = document.createElement('span'); dn.textContent = tr('Discount') + (d.title ? ' (' + d.title + ')' : '');
            var dp = document.createElement('span'); dp.textContent = d.freeShipping ? tr('Free shipping') : '−' + fiat(d.amountCents);
            dl.appendChild(dn); dl.appendChild(dp); list.appendChild(dl);
          });
          if (s.tipCents) {
            var pl = document.createElement('li');
            var pn = document.createElement('span'); pn.textContent = tr('Tip');
            var pp = document.createElement('span'); pp.textContent = fiat(s.tipCents);
            pl.appendChild(pn); pl.appendChild(pp); list.appendChild(pl);
          }
          if (s.dutyCents) {
            var ul = document.createElement('li');
            var un = document.createElement('span'); un.textContent = tr('Import duties and taxes');
            var up = document.createElement('span'); up.textContent = fiat(s.dutyCents);
            ul.appendChild(un); ul.appendChild(up); list.appendChild(ul);
          }
          if (s.depositCents) {
            var ql = document.createElement('li');
            var qn = document.createElement('span'); qn.textContent = tr('Deposit, to pay now');
            var qp = document.createElement('span'); qp.textContent = fiat(s.depositCents);
            ql.appendChild(qn); ql.appendChild(qp); list.appendChild(ql);
          }
          if (s.tenderCents) {
            var cl = document.createElement('li');
            var cn = document.createElement('span'); cn.textContent = tr('Balance applied');
            var cp = document.createElement('span'); cp.textContent = fiat(s.tenderCents);
            cl.appendChild(cn); cl.appendChild(cp); list.appendChild(cl);
          }
          taxRows(s.tax).forEach(function (x) {
            var tl = document.createElement('li');
            var tn = document.createElement('span'); tn.textContent = x[0];
            var tp = document.createElement('span'); tp.textContent = x[1];
            tl.appendChild(tn); tl.appendChild(tp); list.appendChild(tl);
          });
          fillPrice(document.getElementById('summary-total'), s.totalCents);
          billedNote(s.totalCents);
          document.getElementById('summary').hidden = false;
        })
        .catch(fallback);
    }
  }
})();
