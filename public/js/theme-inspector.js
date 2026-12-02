// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/*
 * Loaded only in the theme editor's preview (same origin, framed by
 * /admin/theme/editor). A click on a section or block selects it in the
 * editor instead of following links or submitting forms; the editor sends
 * back which one to outline.
 */
(function () {
  'use strict';
  if (window.parent === window) return;
  var origin = location.origin;
  var current = { section: null, block: null };

  function mark(scroll) {
    document.querySelectorAll('.t-selected').forEach(function (el) { el.classList.remove('t-selected'); });
    var sec = current.section && document.querySelector('[data-t-section="' + CSS.escape(current.section) + '"]');
    var blk = current.block && document.querySelector('[data-t-block="' + CSS.escape(current.block) + '"]');
    if (sec) sec.classList.add('t-selected');
    if (blk) blk.classList.add('t-selected');
    var target = blk || sec;
    if (scroll && target && target.getClientRects().length) target.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  document.addEventListener('click', function (e) {
    var blk = e.target.closest('[data-t-block]');
    var sec = e.target.closest('[data-t-section]');
    if (e.target.closest('a, button, form, input, label')) e.preventDefault();
    if (!sec) return;
    e.preventDefault();
    current = { section: sec.getAttribute('data-t-section'), block: blk ? blk.getAttribute('data-t-block') : null };
    mark(false);
    window.parent.postMessage({ type: 'select', section: current.section, block: current.block }, origin);
  }, true);
  document.addEventListener('submit', function (e) { e.preventDefault(); }, true);

  window.addEventListener('message', function (e) {
    if (e.origin !== origin || e.source !== window.parent || !e.data || e.data.type !== 'highlight') return;
    current = { section: e.data.section, block: e.data.block };
    mark(e.data.scroll);
  });
  window.addEventListener('bitpify:rerender', function () { mark(false); });
})();
