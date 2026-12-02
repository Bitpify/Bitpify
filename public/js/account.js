// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/* Account pages inside an external storefront's HTML: the two helpers shop.js
 * gives the built-in storefront (confirm before submit, refresh while waiting). */
(function () {
  'use strict';
  var r = document.querySelector('[data-autoreload]');
  if (r) setTimeout(function () { location.reload(); }, Math.max(5, +r.getAttribute('data-autoreload') || 30) * 1000);
  document.addEventListener('submit', function (e) {
    var f = e.target;
    if (f && f.dataset && f.dataset.confirm && !confirm(f.dataset.confirm)) e.preventDefault();
  });
  // "Buy again" on an account order: put its lines in the cart (slug~qty,…) and open it.
  // The cart page caps to stock and the server re-prices at checkout.
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-buy-again]');
    if (!b) return;
    var max = Math.max(1, +b.getAttribute('data-max') || 10);
    var lines = [];
    try { var raw = JSON.parse(localStorage.getItem('bitpifyCart') || '{}'); if (raw && Array.isArray(raw.lines)) lines = raw.lines.filter(function (l) { return l && typeof l.slug === 'string' && typeof l.quantity === 'number'; }); } catch (x) { lines = []; }
    b.getAttribute('data-buy-again').split(',').forEach(function (pair) {
      var i = pair.lastIndexOf('~'), slug = pair.slice(0, i), qty = Math.floor(+pair.slice(i + 1));
      if (!slug || !(qty > 0)) return;
      var at = lines.findIndex(function (l) { return l.slug === slug; });
      if (at < 0) lines.push({ slug: slug, quantity: Math.min(max, qty) });
      else lines[at].quantity = Math.min(max, lines[at].quantity + qty);
    });
    try { localStorage.setItem('bitpifyCart', JSON.stringify({ lines: lines })); } catch (x) { /* private mode */ }
    location.href = '/shop/cart';
  });
})();
