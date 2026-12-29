// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/*
 * Bitpify theme editor (Admin → Online store → Customize).
 *
 * Plain JS, no build step. The theme being edited lives here: every change
 * is a snapshot on the undo stack, the preview iframe re-renders it through
 * POST /admin/theme/frame, and Save stores it as the draft. Forms are built
 * from the schemas in src/theme/schema.ts (sent in #editor-data), so the
 * editor never needs to know a section type in advance.
 *
 * Nothing from the theme is inserted as HTML: every node is built with
 * createElement/textContent.
 */
(function () {
  'use strict';

  var DATA = JSON.parse(document.getElementById('editor-data').textContent);
  var S = DATA.schema;
  var root = document.getElementById('te');
  var theme = DATA.theme;
  var saved = JSON.stringify(theme);
  var hasDraft = DATA.hasDraft;
  var undoStack = [], redoStack = [], lastKey = '', lastAt = 0;
  var tab = 'sections', page = 'home', device = 'desktop', pageSel = null;
  // ?page=password (from Online store → Preferences) opens that template; only pages the editor offers.
  var askedPage = new URLSearchParams(location.search).get('page');
  if (askedPage && DATA.pages.some(function (p) { return p[0] === askedPage; })) page = askedPage;
  var open = {};
  var sel = null;
  var busy = false;
  var drag = null;

  // ── Small DOM helper ───────────────────────────────────────────────────
  function h(tag, attrs) {
    var el = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v === null || v === undefined || v === false) return;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k === 'style') el.setAttribute('style', v);
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else if (k in el && typeof v !== 'string') el[k] = v;
      else el.setAttribute(k, v === true ? '' : v);
    });
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i];
      if (c === null || c === undefined || c === false) continue;
      if (Array.isArray(c)) c.forEach(function (x) { if (x) el.appendChild(typeof x === 'string' ? document.createTextNode(x) : x); });
      else el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    }
    return el;
  }
  var ICON = {
    back: 'M15 18l-6-6 6-6', eye: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
    eyeoff: 'M3 3l18 18M10.6 5.1A10.7 10.7 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-2.6 3.4M6.6 6.6C3.8 8.4 2 12 2 12s3.5 7 10 7a9.8 9.8 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2',
    plus: 'M12 5v14M5 12h14', caret: 'M9 18l6-6-6-6', drag: 'M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01',
    up: 'M18 15l-6-6-6 6', down: 'M6 9l6 6 6-6', x: 'M18 6 6 18M6 6l12 12', copy: 'M8 8h12v12H8zM4 16V4h12',
    trash: 'M4 7h16M10 11v6M14 11v6M5 7l1 13h12l1-13M9 7V4h6v3', undo: 'M9 14 4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3',
    redo: 'M15 14l5-5-5-5M20 9H9a5 5 0 0 0 0 10h3', desktop: 'M3 4h18v12H3zM8 20h8M12 16v4', mobile: 'M7 2h10v20H7zM11 18h2',
    full: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5', more: 'M5 12h.01M12 12h.01M19 12h.01', gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
    layers: 'M12 3 2 8l10 5 10-5zM2 16l10 5 10-5M2 12l10 5 10-5', image: 'M3 5h18v14H3zM3 16l5-5 4 4 3-3 6 6',
  };
  function icon(name) {
    var s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor');
    s.setAttribute('stroke-width', '2'); s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round'); s.setAttribute('aria-hidden', 'true');
    var p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', ICON[name] || ''); s.appendChild(p);
    return s;
  }
  function toast(msg, err) {
    var t = h('div', { class: 'toast' + (err ? ' err' : ''), role: 'status', text: msg });
    document.body.appendChild(t);
    setTimeout(function () { t.remove(); }, err ? 5000 : 2200);
  }
  var clone = function (x) { return JSON.parse(JSON.stringify(x)); };
  var newId = function () { return Array.from(crypto.getRandomValues(new Uint8Array(4)), function (b) { return b.toString(16).padStart(2, '0'); }).join(''); };
  var refUrl = function (ref) { return !ref ? '' : ref.indexOf('media:') === 0 ? '/media/' + ref.slice(6) : ref; };

  // ── Theme lookups ──────────────────────────────────────────────────────
  // The page being previewed decides which template group the middle of the sidebar edits.
  var PAGE_GROUP = { home: 'home', shop: 'collection', collection: 'collection', product: 'product', page: 'page', password: 'password' };
  function templateGroup() { return page.indexOf('page-') === 0 ? page : PAGE_GROUP[page] || null; }
  function groupKeys() { return Object.keys(theme.groups); }
  function shownGroups() {
    var t = templateGroup();
    // The password page has no header or footer.
    if (t === 'password') return [[t, 'Template']];
    return [['header', 'Header']].concat(t ? [[t, 'Template']] : [], [['footer', 'Footer']]);
  }
  function pageOptions() {
    return DATA.pages.concat((theme.pageTemplates || []).map(function (t) { return ['page-' + t.id, 'Page: ' + t.name]; }));
  }
  function sectionOf(group, id) { return (theme.groups[group] || []).find(function (n) { return n.id === id; }) || null; }
  function blockOf(sec, id) { return sec && (sec.blocks || []).find(function (b) { return b.id === id; }) || null; }
  function secSchema(n) { return S.sections[n.type]; }
  function blkSchema(sec, b) { return (secSchema(sec).blocks || []).find(function (x) { return x.type === b.type; }); }
  function defaults(settings) {
    var out = {};
    settings.forEach(function (d) {
      if (d.type === 'header') return;
      if (d.type === 'products' || d.type === 'links') out[d.id] = [];
      else if (d.type === 'image' || d.type === 'css') out[d.id] = '';
      else out[d.id] = d.default !== undefined ? d.default : '';
    });
    return out;
  }
  function label(n, sch) {
    var s = n.settings || {};
    var b = (n.blocks || []).find(function (x) { return x.type === 'heading'; });
    return s.heading || s.title || s.question || s.text || (b && b.settings.text) || '';
  }

  // ── Changes, undo, redo ───────────────────────────────────────────────
  function isDirty() { return JSON.stringify(theme) !== saved; }
  /** Applies fn to the theme. Typing in one field within a second is one undo step. */
  function change(fn, opts) {
    opts = opts || {};
    var now = Date.now();
    if (!(opts.key && opts.key === lastKey && now - lastAt < 1000)) {
      undoStack.push(JSON.stringify(theme));
      if (undoStack.length > 100) undoStack.shift();
      redoStack = [];
    }
    lastKey = opts.key || ''; lastAt = now;
    fn(theme);
    renderTop();
    if (opts.structure !== false) renderLeft();
    if (opts.panel) renderRight();
    schedulePreview();
  }
  function step(from, to) {
    if (!from.length) return;
    to.push(JSON.stringify(theme));
    theme = JSON.parse(from.pop());
    lastKey = '';
    // Undoing past the creation (or redoing past the deletion) of a custom page template.
    if (page.indexOf('page-') === 0 && !(theme.pageTemplates || []).some(function (t) { return 'page-' + t.id === page; })) { page = 'page'; frame.src = frameUrl(); }
    fillPageSel();
    if (sel && !selectionExists()) sel = null;
    renderAll();
    schedulePreview();
  }
  function selectionExists() {
    if (!sel) return true;
    if (sel.kind === 'section') return !!sectionOf(sel.group, sel.id);
    if (sel.kind === 'block') return !!blockOf(sectionOf(sel.group, sel.sid), sel.id);
    if (sel.kind === 'scheme') return theme.schemes.some(function (s) { return s.id === sel.id; });
    return true;
  }

  // ── Preview ────────────────────────────────────────────────────────────
  var frame, previewTimer = null, previewSeq = 0, item = '', itemSel = null;
  function frameUrl() { return '/admin/theme/frame?page=' + encodeURIComponent(page) + (item ? '&item=' + encodeURIComponent(item) : ''); }
  function schedulePreview() {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(refreshPreview, 220);
  }
  function refreshPreview() {
    var seq = ++previewSeq;
    fetch(frameUrl(), { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(theme) })
      .then(function (r) { if (!r.ok) throw new Error('preview ' + r.status); return r.text(); })
      .then(function (html) { if (seq === previewSeq) applyPreview(html); })
      .catch(function () { toast('The preview could not be updated.', true); });
  }
  function applyPreview(html) {
    var doc = frame && frame.contentDocument;
    if (!doc || !doc.body) return;
    var next = new DOMParser().parseFromString(html, 'text/html');
    var css = next.getElementById('theme-css'), cur = doc.getElementById('theme-css');
    if (css && cur) cur.textContent = css.textContent;
    var fav = next.getElementById('theme-favicon'), curFav = doc.getElementById('theme-favicon');
    if (fav && curFav) curFav.setAttribute('href', fav.getAttribute('href'));
    doc.body.className = next.body.className;
    doc.body.replaceChildren.apply(doc.body, Array.from(next.body.childNodes).map(function (n) { return doc.importNode(n, true); }));
    highlight(false);
    try { frame.contentWindow.dispatchEvent(new Event('bitpify:rerender')); } catch (e) { /* preview not ready */ }
  }
  function highlight(scroll) {
    if (!frame || !frame.contentWindow) return;
    var msg = { type: 'highlight', section: null, block: null, scroll: !!scroll };
    if (sel && sel.kind === 'section') msg.section = sel.id;
    if (sel && sel.kind === 'block') { msg.section = sel.sid; msg.block = sel.id; }
    frame.contentWindow.postMessage(msg, location.origin);
  }
  window.addEventListener('message', function (e) {
    if (e.origin !== location.origin || !frame || e.source !== frame.contentWindow || !e.data) return;
    if (e.data.type === 'select') {
      var found = null;
      groupKeys().forEach(function (g) {
        var sec = sectionOf(g, e.data.section);
        if (sec) found = { group: g, sec: sec };
      });
      if (!found) return;
      tab = 'sections';
      open[found.sec.id] = true;
      if (e.data.block && blockOf(found.sec, e.data.block)) select({ kind: 'block', group: found.group, sid: found.sec.id, id: e.data.block }, false);
      else select({ kind: 'section', group: found.group, id: found.sec.id }, false);
    }
  });

  // ── Selection ──────────────────────────────────────────────────────────
  function select(s, scroll) {
    sel = s;
    renderLeft();
    renderRight();
    highlight(scroll !== false);
  }

  // ── Save, publish, history ────────────────────────────────────────────
  function post(url, body, json) {
    return fetch(url, {
      method: 'POST', credentials: 'same-origin',
      headers: json ? { 'content-type': 'application/json', accept: 'application/json' } : { accept: 'application/json' },
      body: json ? JSON.stringify(body) : body,
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (b) { if (!r.ok) throw new Error(b.message || b.error || 'Request failed (' + r.status + ')'); return b; });
    });
  }
  function save() {
    if (busy) return Promise.resolve(false);
    busy = true; renderTop();
    return post('/admin/theme/draft', theme, true).then(function (r) {
      theme = r.theme; saved = JSON.stringify(theme); hasDraft = true;
      if (sel && !selectionExists()) sel = null;
      busy = false; renderAll(); toast('Draft saved');
      return true;
    }).catch(function (e) { busy = false; renderTop(); toast(e.message, true); return false; });
  }
  function publish() {
    var go = function () {
      if (!confirm('Publish this theme? Your live store changes right away.')) return;
      busy = true; renderTop();
      post('/admin/theme/publish', null).then(function () {
        busy = false; hasDraft = false; renderTop(); toast('Published. Your store is updated.');
      }).catch(function (e) { busy = false; renderTop(); toast(e.message, true); });
    };
    if (isDirty() || !hasDraft) save().then(function (ok) { if (ok) go(); }); else go();
  }
  function discard() {
    if (!confirm('Discard the draft and go back to the live theme? This can\'t be undone.')) return;
    post('/admin/theme/discard', null).then(function () { saved = ''; window.onbeforeunload = null; location.reload(); })
      .catch(function (e) { toast(e.message, true); });
  }
  function history() {
    fetch('/admin/theme/history', { credentials: 'same-origin' }).then(function (r) { return r.json(); }).then(function (d) {
      var rows = (d.history || []).map(function (v, i) {
        return h('tr', null,
          h('td', null, new Date(v.published_at).toLocaleString(), i === 0 ? ' · live' : ''),
          h('td', { class: 'muted', style: 'color:var(--text-3)' }, v.published_by || ''),
          h('td', { style: 'text-align:right' }, h('button', { class: 'tb', type: 'button', text: 'Restore to draft', onclick: function () {
            if (isDirty() && !confirm('Replace your unsaved changes with this version?')) return;
            post('/admin/theme/restore/' + v.id, null).then(function (r) {
              undoStack.push(JSON.stringify(theme)); redoStack = [];
              theme = r.theme; saved = JSON.stringify(theme); hasDraft = true; sel = null;
              close(); renderAll(); refreshPreview(); toast('Version restored into the draft');
            }).catch(function (e) { toast(e.message, true); });
          } })));
      });
      var close = dialog('Version history', rows.length ? h('table', { class: 'hist' }, h('tbody', null, rows)) : h('p', { text: 'Nothing has been published yet.' }));
    });
  }

  // ── Dialogs and popovers ──────────────────────────────────────────────
  var FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]):not([type=hidden]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
  // A modal: focus moves in, Tab stays inside, Escape or the close button ends it, and focus goes back where it was.
  function dialog(title, body, foot) {
    var from = document.activeElement;
    var back = h('div', { class: 'dlg-back', onclick: function (e) { if (e.target === back) close(); } });
    var close = function () {
      back.remove(); document.removeEventListener('keydown', keys);
      if (from && from.focus && document.contains(from)) from.focus();
    };
    var box = h('div', { class: 'dlg', role: 'dialog', 'aria-modal': 'true', 'aria-label': title, tabindex: '-1' },
      h('div', { class: 'dlg-h' }, h('h3', { text: title }), h('button', { class: 'mini', type: 'button', 'aria-label': 'Close', onclick: function () { close(); } }, icon('x'))),
      h('div', { class: 'dlg-b' }, body),
      foot ? h('div', { class: 'dlg-f' }, foot) : null);
    var keys = function (e) {
      if (e.key === 'Escape') { e.preventDefault(); close(); return; }
      if (e.key !== 'Tab') return;
      var items = [].slice.call(box.querySelectorAll(FOCUSABLE)).filter(function (x) { return x.offsetParent !== null || x === document.activeElement; });
      if (!items.length) { e.preventDefault(); box.focus(); return; }
      var first = items[0], last = items[items.length - 1];
      if (e.shiftKey && (document.activeElement === first || document.activeElement === box)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      else if (!box.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
    };
    back.appendChild(box);
    document.body.appendChild(back);
    document.addEventListener('keydown', keys);
    // The first field if there is one, else the dialog itself (so a screen reader announces its title).
    var field = box.querySelector('.dlg-b input,.dlg-b select,.dlg-b textarea');
    (field || box).focus();
    return close;
  }
  var popEl = null, popFrom = null;
  // A menu: the first item takes focus, arrow keys move, Escape closes it and returns focus to its button.
  function popover(anchor, items) {
    closePop();
    var r = anchor.getBoundingClientRect();
    popFrom = anchor;
    popEl = h('div', { class: 'pop', role: 'menu' }, items.map(function (it) {
      return h('button', { type: 'button', role: 'menuitem', disabled: it.disabled, onclick: function () { closePop(); it.run(); } },
        h('span', null, it.label, it.sub ? h('span', { class: 'sub', text: it.sub }) : null));
    }));
    popEl.addEventListener('keydown', popKeys);
    document.body.appendChild(popEl);
    var top = Math.min(r.bottom + 4, window.innerHeight - popEl.offsetHeight - 8);
    popEl.style.top = Math.max(8, top) + 'px';
    popEl.style.left = Math.min(r.left, window.innerWidth - popEl.offsetWidth - 8) + 'px';
    var firstItem = popEl.querySelector('button:not([disabled])');
    if (firstItem) firstItem.focus();
    setTimeout(function () { document.addEventListener('click', closePopOutside); }, 0);
  }
  function popKeys(e) {
    var items = [].slice.call(popEl.querySelectorAll('button:not([disabled])'));
    var i = items.indexOf(document.activeElement);
    if (e.key === 'Escape') { e.preventDefault(); closePop(); return; }
    // Back on the menu button first, so Tab moves on from there.
    if (e.key === 'Tab') { closePop(); return; }
    if (!items.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length].focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
    else if (e.key === 'Home') { e.preventDefault(); items[0].focus(); }
    else if (e.key === 'End') { e.preventDefault(); items[items.length - 1].focus(); }
  }
  /** Close the menu. If focus was in it, it goes back to the menu button (so a dialog an item opens returns there too). */
  function closePop() {
    if (!popEl) return;
    var inside = popEl.contains(document.activeElement);
    popEl.remove(); popEl = null; document.removeEventListener('click', closePopOutside);
    if (inside && popFrom && popFrom.focus && document.contains(popFrom)) popFrom.focus();
    popFrom = null;
  }
  function closePopOutside(e) { if (popEl && !popEl.contains(e.target)) closePop(); }

  // ── Top bar ────────────────────────────────────────────────────────────
  var topEl, leftEl, rightEl, canvasEl, statusEl, saveBtn, pubBtn, undoBtn, redoBtn;
  function renderTop() {
    if (!topEl) return;
    var dirty = isDirty();
    statusEl.textContent = busy ? 'Working…' : dirty ? 'Unsaved changes' : hasDraft ? 'Draft saved · not published' : 'Live theme';
    statusEl.className = 'te-status' + (dirty ? ' dirty' : '');
    saveBtn.disabled = busy || !dirty;
    pubBtn.disabled = busy;
    undoBtn.disabled = !undoStack.length;
    redoBtn.disabled = !redoStack.length;
    window.onbeforeunload = dirty ? function () { return 'You have unsaved changes.'; } : null;
  }
  /** The template previews show the first product, collection, page or blog; this lets you pick another one. */
  function loadItems() {
    if (!itemSel) return;
    var forPage = page;
    itemSel.hidden = true;
    fetch('/admin/theme/preview-items?page=' + encodeURIComponent(page), { credentials: 'same-origin' })
      .then(function (r) { return r.ok ? r.json() : { items: [] }; })
      .then(function (d) {
        if (forPage !== page) return;
        var list = d.items || [];
        itemSel.replaceChildren.apply(itemSel, list.map(function (i) { return h('option', { value: i.value, text: i.label, selected: i.value === item }); }));
        itemSel.hidden = list.length < 2;
        if (list.length && !item) itemSel.value = list[0].value;
      })
      .catch(function () { /* the preview still works with the first one */ });
  }
  function fillPageSel() {
    if (!pageSel) return;
    pageSel.replaceChildren.apply(pageSel, pageOptions().map(function (p) { return h('option', { value: p[0], text: p[1], selected: p[0] === page }); }));
    pageSel.value = page;
  }
  function buildTop() {
    statusEl = h('span', { class: 'te-status' });
    saveBtn = h('button', { class: 'tb', type: 'button', text: 'Save', onclick: save, title: 'Save the draft (Ctrl+S)' });
    pubBtn = h('button', { class: 'tb primary', type: 'button', text: 'Publish', onclick: publish });
    undoBtn = h('button', { class: 'tb icon plain', type: 'button', 'aria-label': 'Undo', title: 'Undo (Ctrl+Z)', onclick: function () { step(undoStack, redoStack); } }, icon('undo'));
    redoBtn = h('button', { class: 'tb icon plain', type: 'button', 'aria-label': 'Redo', title: 'Redo (Ctrl+Shift+Z)', onclick: function () { step(redoStack, undoStack); } }, icon('redo'));
    pageSel = h('select', { class: 'te-select', 'aria-label': 'Page to preview', onchange: function () {
      page = pageSel.value;
      var keep = shownGroups().map(function (g) { return g[0]; });
      if (sel && sel.group && keep.indexOf(sel.group) < 0) { sel = null; renderRight(); }
      renderLeft();
      item = '';
      loadItems();
      frame.src = frameUrl();
    } });
    itemSel = h('select', { class: 'te-select', 'aria-label': 'Example to preview', onchange: function () {
      item = itemSel.value;
      frame.src = frameUrl();
    } });
    itemSel.hidden = true;
    fillPageSel();
    var seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Preview size' }, [['desktop', 'Desktop'], ['mobile', 'Mobile'], ['full', 'Full screen']].map(function (d) {
      return h('button', { type: 'button', class: device === d[0] ? 'on' : '', 'aria-label': d[1], title: d[1], 'aria-pressed': device === d[0] ? 'true' : 'false', onclick: function () {
        device = d[0];
        canvasEl.className = 'te-canvas ' + (device === 'desktop' ? '' : device);
        root.classList.toggle('full', device === 'full');
        layoutFrame();
        Array.from(seg.children).forEach(function (b, i) { var on = ['desktop', 'mobile', 'full'][i] === device; b.className = on ? 'on' : ''; b.setAttribute('aria-pressed', on ? 'true' : 'false'); });
      } }, icon(d[0]));
    }));
    var moreBtn = h('button', { class: 'tb icon', type: 'button', 'aria-label': 'More actions', onclick: function () {
      popover(moreBtn, [
        { label: 'Preview draft in a new tab', sub: 'Saves first', run: function () { save().then(function (ok) { if (ok) window.open(frameUrl(), '_blank', 'noopener'); }); } },
        { label: 'View live store', run: function () { window.open('/', '_blank', 'noopener'); } },
        { label: 'Version history', sub: 'Restore an earlier published version', run: history },
        { label: 'Discard draft', sub: 'Back to the live theme', disabled: !hasDraft && !isDirty(), run: discard },
      ]);
    } }, icon('more'));
    topEl = h('header', { class: 'te-top' },
      h('a', { class: 'tb icon plain', href: '/admin/theme', 'aria-label': 'Exit the editor', title: 'Exit' }, icon('back')),
      h('div', { class: 'te-title' }, h('b', { text: DATA.storeName }), statusEl),
      h('div', { class: 'te-center' }, pageSel, itemSel, seg),
      h('div', { class: 'te-right-tools' }, undoBtn, redoBtn, moreBtn, saveBtn, pubBtn));
    return topEl;
  }

  // ── Left sidebar: sections tree and theme settings ────────────────────
  function renderLeft() {
    if (!leftEl) return;
    leftEl.replaceChildren();
    leftEl.appendChild(h('div', { class: 'te-tabs', role: 'tablist' },
      h('button', { type: 'button', role: 'tab', class: tab === 'sections' ? 'on' : '', 'aria-selected': String(tab === 'sections'), text: 'Sections', onclick: function () { tab = 'sections'; renderLeft(); } }),
      h('button', { type: 'button', role: 'tab', class: tab === 'settings' ? 'on' : '', 'aria-selected': String(tab === 'settings'), text: 'Theme settings', onclick: function () { tab = 'settings'; renderLeft(); } })));
    if (tab === 'settings') {
      S.settings.forEach(function (cat) {
        leftEl.appendChild(h('button', { type: 'button', class: 'cat' + (sel && sel.kind === 'cat' && sel.id === cat.id ? ' sel' : ''), onclick: function () { select({ kind: 'cat', id: cat.id }); } },
          h('span', { text: cat.name }), icon('caret')));
      });
      return;
    }
    if (!templateGroup()) {
      leftEl.appendChild(h('p', { class: 'te-note', text: 'This page has a fixed layout. It uses your theme settings, header and footer.' }));
    }
    shownGroups().forEach(function (g) {
      var tplName = g[0].indexOf('page-') === 0 ? (theme.pageTemplates.find(function (t) { return 'page-' + t.id === g[0]; }) || {}).name : '';
      var box = h('div', { class: 'te-group' }, h('h4', { text: tplName ? 'Template: ' + tplName : g[1] }));
      (theme.groups[g[0]] || []).forEach(function (n) { box.appendChild(sectionRow(g[0], n)); if (open[n.id]) blockRows(g[0], n).forEach(function (r) { box.appendChild(r); }); });
      var addable = Object.keys(S.sections).filter(function (t) { var x = S.sections[t]; return x.groups.indexOf(g[0]) >= 0 && !x.fixed && !atLimit(g[0], t); });
      if (addable.length) {
        var full = (theme.groups[g[0]] || []).length >= S.limits.sectionsPerGroup;
        var addBtn = h('button', { type: 'button', class: 'add', disabled: full, onclick: function () {
          popover(addBtn, addable.map(function (t) { return { label: S.sections[t].name, run: function () { addSection(g[0], t); } }; }));
        } }, icon('plus'), 'Add section');
        box.appendChild(addBtn);
      }
      if (g[0] === 'page' || g[0].indexOf('page-') === 0) templateTools(box, g[0]);
      leftEl.appendChild(box);
    });
  }
  // ── Custom page templates ─────────────────────────────────────────────
  function templateTools(box, group) {
    var custom = group.indexOf('page-') === 0, id = custom ? group.slice(5) : '';
    var full = (theme.pageTemplates || []).length >= S.limits.pageTemplates;
    var bar = h('div', { class: 'te-tpl', style: 'display:flex;gap:6px;flex-wrap:wrap;margin-top:8px' },
      h('button', { type: 'button', class: 'tb', disabled: full, title: full ? 'Up to ' + S.limits.pageTemplates + ' templates' : '', onclick: addTemplate }, icon('plus'), 'New page template'),
      custom ? h('button', { type: 'button', class: 'tb', onclick: function () { renameTemplate(id); } }, 'Rename') : null,
      custom ? h('button', { type: 'button', class: 'tb danger', onclick: function () { deleteTemplate(id); } }, icon('trash'), 'Delete') : null);
    box.appendChild(bar);
    if (custom) box.appendChild(h('p', { class: 'te-note', text: 'Choose this template for a page under Admin → Pages.' }));
  }
  function templateId(name) {
    var base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 20) || 'template', id = base, n = 2;
    while ((theme.pageTemplates || []).some(function (t) { return t.id === id; })) id = base + '-' + n++;
    return id;
  }
  function addTemplate() {
    var name = (prompt('Name of the new page template', 'Landing page') || '').trim().slice(0, 40);
    if (!name) return;
    var id = templateId(name), main = S.sections['page-content'];
    change(function (t) {
      t.pageTemplates = t.pageTemplates || [];
      t.pageTemplates.push({ id: id, name: name });
      t.groups['page-' + id] = [{ id: newId(), type: 'page-content', settings: defaults(main.settings) }];
    }, { structure: false });
    page = 'page-' + id; sel = null;
    fillPageSel(); renderLeft(); renderRight();
    frame.src = frameUrl();
  }
  function renameTemplate(id) {
    var t = theme.pageTemplates.find(function (x) { return x.id === id; });
    var name = (prompt('Template name', t.name) || '').trim().slice(0, 40);
    if (!name) return;
    change(function () { t.name = name; }, { structure: false });
    fillPageSel(); renderLeft();
  }
  function deleteTemplate(id) {
    if (!confirm('Delete this page template? Pages that use it go back to the default page template.')) return;
    change(function (t) {
      t.pageTemplates = t.pageTemplates.filter(function (x) { return x.id !== id; });
      delete t.groups['page-' + id];
    }, { structure: false });
    page = 'page'; sel = null;
    fillPageSel(); renderLeft(); renderRight();
    frame.src = frameUrl();
  }
  function rowDnD(row, item) {
    row.draggable = true;
    row.addEventListener('dragstart', function (e) { drag = item; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', item.id); });
    row.addEventListener('dragend', function () { drag = null; clearDrop(); });
    row.addEventListener('dragover', function (e) {
      if (!drag || drag.kind !== item.kind || drag.group !== item.group || drag.sid !== item.sid || drag.id === item.id) return;
      e.preventDefault();
      clearDrop();
      var r = row.getBoundingClientRect();
      row.classList.add(e.clientY < r.top + r.height / 2 ? 'drop-before' : 'drop-after');
    });
    row.addEventListener('dragleave', function () { row.classList.remove('drop-before', 'drop-after'); });
    row.addEventListener('drop', function (e) {
      if (!drag) return;
      e.preventDefault();
      var after = row.classList.contains('drop-after');
      var d = drag; drag = null; clearDrop();
      change(function (t) {
        var list = d.kind === 'section' ? t.groups[d.group] : sectionOf(d.group, d.sid).blocks;
        var from = list.findIndex(function (x) { return x.id === d.id; });
        var moved = list.splice(from, 1)[0];
        var to = list.findIndex(function (x) { return x.id === item.id; }) + (after ? 1 : 0);
        list.splice(to, 0, moved);
      });
    });
  }
  function clearDrop() { leftEl.querySelectorAll('.drop-before,.drop-after').forEach(function (x) { x.classList.remove('drop-before', 'drop-after'); }); }
  function sectionRow(group, n) {
    var sch = secSchema(n);
    var isSel = sel && sel.kind === 'section' && sel.id === n.id;
    var hasBlocks = (sch.blocks || []).length > 0;
    var row = h('div', { class: 'row' + (isSel ? ' sel' : '') + (n.hidden ? ' hidden' : ''), role: 'button', tabindex: '0', 'aria-label': sch.name,
      onclick: function () { select({ kind: 'section', group: group, id: n.id }); },
      onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select({ kind: 'section', group: group, id: n.id }); } } },
      hasBlocks ? h('button', { type: 'button', class: 'caret' + (open[n.id] ? ' open' : ''), 'aria-label': open[n.id] ? 'Collapse' : 'Expand', 'aria-expanded': String(!!open[n.id]),
        onclick: function (e) { e.stopPropagation(); open[n.id] = !open[n.id]; renderLeft(); } }, icon('caret')) : h('span', { class: 'caret' }),
      h('span', { class: 'row-name' }, sch.name, label(n) ? h('span', { class: 'row-sub', text: label(n) }) : null),
      sch.fixed ? null : h('button', { type: 'button', class: 'row-act eye', 'aria-label': n.hidden ? 'Show section' : 'Hide section', title: n.hidden ? 'Show' : 'Hide',
        onclick: function (e) { e.stopPropagation(); change(function () { if (n.hidden) delete n.hidden; else n.hidden = true; }, { panel: isSel }); } }, icon(n.hidden ? 'eyeoff' : 'eye')),
      sch.fixed && !sch.movable ? null : h('span', { class: 'drag', title: 'Drag to reorder', 'aria-hidden': 'true' }, icon('drag')));
    if (!sch.fixed || sch.movable) rowDnD(row, { kind: 'section', group: group, id: n.id });
    return row;
  }
  function blockRows(group, sec) {
    var sch = secSchema(sec);
    var rows = (sec.blocks || []).map(function (b) {
      var bs = blkSchema(sec, b);
      var isSel = sel && sel.kind === 'block' && sel.id === b.id;
      var row = h('div', { class: 'row block' + (isSel ? ' sel' : '') + (b.hidden ? ' hidden' : ''), role: 'button', tabindex: '0', 'aria-label': bs.name,
        onclick: function () { select({ kind: 'block', group: group, sid: sec.id, id: b.id }); },
        onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select({ kind: 'block', group: group, sid: sec.id, id: b.id }); } } },
        h('span', { class: 'row-name' }, bs.name, label(b) ? h('span', { class: 'row-sub', text: label(b) }) : null),
        h('button', { type: 'button', class: 'row-act eye', 'aria-label': b.hidden ? 'Show block' : 'Hide block', onclick: function (e) { e.stopPropagation(); change(function () { if (b.hidden) delete b.hidden; else b.hidden = true; }, { panel: isSel }); } }, icon(b.hidden ? 'eyeoff' : 'eye')),
        h('span', { class: 'drag', 'aria-hidden': 'true' }, icon('drag')));
      rowDnD(row, { kind: 'block', group: group, sid: sec.id, id: b.id });
      return row;
    });
    var types = (sch.blocks || []).filter(function (bs) { return !bs.limit || (sec.blocks || []).filter(function (b) { return b.type === bs.type; }).length < bs.limit; });
    var full = (sec.blocks || []).length >= (sch.maxBlocks || 16);
    var addBtn = h('button', { type: 'button', class: 'add block', disabled: full || !types.length, onclick: function () {
      if (types.length === 1) return addBlock(group, sec.id, types[0].type);
      popover(addBtn, types.map(function (bs) { return { label: bs.name, run: function () { addBlock(group, sec.id, bs.type); } }; }));
    } }, icon('plus'), 'Add block');
    rows.push(addBtn);
    return rows;
  }

  // ── Adding, duplicating, moving, removing ─────────────────────────────
  var PRESETS = {
    'announcement-bar': [['announcement', { text: 'Welcome to our store' }]],
    'image-banner': [['heading', { text: 'Image banner' }], ['text', { text: 'Give customers details about the banner image or the content on the template.' }], ['buttons', {}]],
    'rich-text': [['heading', { text: 'Talk about your brand', size: 'medium' }], ['text', { text: 'Share information about your brand with your customers.' }]],
    'image-with-text': [['heading', { text: 'Image with text', size: 'medium' }], ['text', { text: 'Pair text with an image to focus on a product, a collection or a story.' }], ['buttons', { label_1: 'Shop now' }]],
    slideshow: [['slide', { heading: 'First slide' }], ['slide', { heading: 'Second slide' }]],
    multicolumn: [['column', { title: 'Column' }], ['column', { title: 'Column' }], ['column', { title: 'Column' }]],
    'collapsible-content': [['row', { question: 'How do I pay?' }], ['row', { question: 'When does my order ship?' }], ['row', { question: 'Can I return a piece?' }]],
  };
  function makeBlock(sch, type, over) {
    var bs = sch.blocks.find(function (x) { return x.type === type; });
    var s = defaults(bs.settings);
    Object.keys(over || {}).forEach(function (k) { s[k] = over[k]; });
    return { id: newId(), type: type, settings: s };
  }
  function addSection(group, type) {
    var sch = S.sections[type];
    var n = { id: newId(), type: type, settings: defaults(sch.settings) };
    if (sch.blocks) n.blocks = (PRESETS[type] || []).map(function (p) { return makeBlock(sch, p[0], p[1]); });
    open[n.id] = true;
    change(function (t) { t.groups[group].splice(group === 'header' ? Math.max(0, t.groups[group].length - 1) : group === 'footer' ? t.groups[group].length : t.groups[group].length, 0, n); });
    select({ kind: 'section', group: group, id: n.id });
  }
  function addBlock(group, sid, type) {
    var sec = sectionOf(group, sid);
    var b = makeBlock(secSchema(sec), type);
    open[sid] = true;
    change(function () { sec.blocks = sec.blocks || []; sec.blocks.push(b); });
    select({ kind: 'block', group: group, sid: sid, id: b.id });
  }
  function reId(n) { var c = clone(n); c.id = newId(); (c.blocks || []).forEach(function (b) { b.id = newId(); }); return c; }
  // A section with a limit (Shopify's `limit`) can be added only that many times to a template.
  function atLimit(group, type) { var x = S.sections[type]; return !!(x && x.limit && (theme.groups[group] || []).filter(function (n) { return n.type === type; }).length >= x.limit); }
  function duplicate() {
    if (!sel) return;
    if (sel.kind === 'section') {
      var list = theme.groups[sel.group], i = list.findIndex(function (x) { return x.id === sel.id; });
      var c = reId(list[i]);
      change(function () { list.splice(i + 1, 0, c); });
      select({ kind: 'section', group: sel.group, id: c.id });
    } else if (sel.kind === 'block') {
      var sec = sectionOf(sel.group, sel.sid), j = sec.blocks.findIndex(function (x) { return x.id === sel.id; });
      var d = reId(sec.blocks[j]);
      change(function () { sec.blocks.splice(j + 1, 0, d); });
      select({ kind: 'block', group: sel.group, sid: sel.sid, id: d.id });
    }
  }
  function move(dir) {
    var list = sel.kind === 'section' ? theme.groups[sel.group] : sectionOf(sel.group, sel.sid).blocks;
    var i = list.findIndex(function (x) { return x.id === sel.id; }), j = i + dir;
    if (j < 0 || j >= list.length || (sel.kind === 'section' && secSchema(list[j]).fixed && !secSchema(list[j]).movable)) return;
    change(function () { var x = list.splice(i, 1)[0]; list.splice(j, 0, x); }, { panel: true });
    highlight(true);
  }
  function remove() {
    if (!sel) return;
    if (sel.kind === 'section') change(function (t) { t.groups[sel.group] = t.groups[sel.group].filter(function (x) { return x.id !== sel.id; }); });
    else { var sec = sectionOf(sel.group, sel.sid); change(function () { sec.blocks = sec.blocks.filter(function (x) { return x.id !== sel.id; }); }); }
    sel = sel.kind === 'block' ? { kind: 'section', group: sel.group, id: sel.sid } : null;
    renderRight(); highlight(false);
  }

  // ── Fields ─────────────────────────────────────────────────────────────
  /** target: the settings object; path: a key for undo coalescing. */
  function field(def, target, path) {
    var key = path + ':' + def.id;
    var set = function (v, opts) { change(function () { target[def.id] = v; }, Object.assign({ key: key, structure: true }, opts || {})); };
    var info = def.info ? h('span', { class: 'info', text: def.info }) : null;
    var id = 'f-' + key.replace(/[^a-z0-9]+/gi, '-');
    var v = target[def.id];
    switch (def.type) {
      case 'header': return h('div', { class: 'f-h', text: def.label });
      case 'text': case 'url':
        return h('div', { class: 'f' }, h('label', { for: id, text: def.label }),
          h('input', { id: id, type: 'text', value: v || '', list: def.type === 'url' ? 'te-links' : null, maxlength: def.max || (def.type === 'url' ? 300 : 200), placeholder: def.placeholder || (def.type === 'url' ? '/shop or https://…' : ''), oninput: function (e) { set(e.target.value); } }), info);
      case 'textarea':
        return h('div', { class: 'f' }, h('label', { for: id, text: def.label }), h('textarea', { id: id, maxlength: def.max || 2000, rows: '4', disabled: !!def.ownerOnly && !DATA.owner, oninput: function (e) { set(e.target.value); } }, v || ''), def.ownerOnly && !DATA.owner ? h('span', { class: 'info', text: 'Only the store owner can change this.' }) : info);
      case 'css':
        return h('div', { class: 'f' }, h('label', { for: id, text: def.label }),
          h('textarea', { id: id, class: 'code', spellcheck: 'false', maxlength: S.limits.css, disabled: !DATA.owner, oninput: function (e) { set(e.target.value); } }, v || ''),
          h('span', { class: 'info', text: DATA.owner ? def.info : 'Only the store owner can change custom CSS.' }));
      case 'checkbox':
        return h('div', { class: 'f' }, h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: !!v, onchange: function (e) { set(e.target.checked, { key: '' }); } }), def.label), info);
      case 'select':
        return h('div', { class: 'f' }, h('label', { for: id, text: def.label }),
          h('select', { id: id, onchange: function (e) { set(e.target.value, { key: '' }); } }, def.options.map(function (o) { return h('option', { value: o.value, selected: o.value === v, text: o.label }); })), info);
      case 'range': {
        var out = h('output', { text: v + (def.unit || '') });
        return h('div', { class: 'f' }, h('label', { for: id, text: def.label }),
          h('div', { class: 'rng' }, h('input', { id: id, type: 'range', min: def.min, max: def.max, step: def.step, value: v, oninput: function (e) { out.textContent = e.target.value + (def.unit || ''); set(Number(e.target.value)); } }), out), info);
      }
      case 'color_scheme': return h('div', { class: 'f' }, h('span', { class: 'lbl', text: def.label }), schemePicker(v, function (sid) { set(sid, { key: '', panel: true }); }));
      case 'font': return fontField(def, v, function (fid) { set(fid, { key: '', panel: true }); });
      case 'image': return imageField(def, v, function (ref) { set(ref, { key: '', panel: true }); });
      case 'products': return productsField(def, v || [], function (list) { set(list, { key: '', panel: true }); });
      case 'collection':
        return h('div', { class: 'f' }, h('label', { for: id, text: def.label }),
          h('select', { id: id, onchange: function (e) { set(e.target.value, { key: '', panel: true }); } },
            h('option', { value: '', text: 'All products', selected: !v }),
            (DATA.collections || []).map(function (c) { return h('option', { value: c.handle, selected: c.handle === v, text: c.title + (c.status !== 'active' ? ' (draft)' : '') }); })),
          (DATA.collections || []).length ? info : h('span', { class: 'info', text: 'Create collections in Admin → Collections.' }));
      case 'content_type': {
        var kinds = DATA.contentTypes || [];
        return h('div', { class: 'f' }, h('label', { for: id, text: def.label }),
          h('select', { id: id, onchange: function (e) { set(e.target.value, { key: '', panel: true }); } },
            h('option', { value: '', text: 'Pick a content type', selected: !v }),
            kinds.map(function (d) { return h('option', { value: d.value, selected: d.value === v, text: d.label }); })),
          kinds.length ? info : h('span', { class: 'info', text: 'No content types yet. Make one in Admin → Content → Content types.' }));
      }
      case 'custom_field': {
        var defs = DATA.customFields || [];
        return h('div', { class: 'f' }, h('label', { for: id, text: def.label }),
          h('select', { id: id, onchange: function (e) { set(e.target.value, { key: '', panel: true }); } },
            h('option', { value: '', text: 'Pick a field', selected: !v }),
            defs.map(function (d) { return h('option', { value: d.value, selected: d.value === v, text: d.label }); })),
          defs.length ? info : h('span', { class: 'info', text: 'No custom fields yet. The store owner adds them in Settings → Custom fields.' }));
      }
      case 'blog':
        return h('div', { class: 'f' }, h('label', { for: id, text: def.label }),
          h('select', { id: id, onchange: function (e) { set(e.target.value, { key: '', panel: true }); } },
            h('option', { value: '', text: 'First blog', selected: !v }),
            (DATA.blogs || []).map(function (b) { return h('option', { value: b.handle, selected: b.handle === v, text: b.title }); })), info);
      case 'collections': return collectionsField(def, v || [], function (list) { set(list, { key: '', panel: true }); });
      case 'links': return linksField(def, v || [], key, function (list, opts) { set(list, opts); });
    }
    return null;
  }
  function swatch(s, selected, onclick) {
    return h('button', { type: 'button', class: 'sw' + (selected ? ' sel' : ''), style: 'background:' + s.background + ';color:' + s.text, onclick: onclick, 'aria-pressed': String(selected), 'aria-label': s.name },
      h('span', { class: 'aa', text: 'Aa' }),
      h('span', { class: 'dots' }, h('i', { style: 'background:' + s.accent }), h('i', { style: 'background:' + s.accentText })),
      h('span', { class: 'nm', text: s.name }));
  }
  function schemePicker(current, onpick) {
    return h('div', { class: 'scheme-pick' }, theme.schemes.map(function (s) { return swatch(s, s.id === current, function () { onpick(s.id); }); }));
  }
  function fontName(fid) {
    if (fid === S.fonts.system.id) return S.fonts.system.name;
    var c = theme.fonts.find(function (f) { return f.id === fid; });
    if (c) return c.name + ' (uploaded)';
    var f = S.fonts.library.find(function (f) { return f.id === fid; });
    return f ? f.name : fid;
  }
  function fontField(def, v, onpick) {
    var list = null;
    var wrap = h('div', { class: 'f' }, h('span', { class: 'lbl', text: def.label }));
    var cur = h('button', { type: 'button', class: 'tb', style: 'justify-content:space-between;width:100%', onclick: function () {
      if (list) { list.remove(); list = null; return; }
      var groups = [['Uploaded', theme.fonts.map(function (f) { return { id: f.id, name: f.name, family: '"' + f.id + '"' }; })],
        ['System', [{ id: S.fonts.system.id, name: S.fonts.system.name, family: S.fonts.system.stack }]]];
      ['sans-serif', 'serif', 'monospace'].forEach(function (cat) {
        groups.push([cat === 'sans-serif' ? 'Sans serif' : cat === 'serif' ? 'Serif' : 'Monospace',
          S.fonts.library.filter(function (f) { return f.category === cat; }).map(function (f) { return { id: f.id, name: f.name, family: '"pv-' + f.id + '"' }; })]);
      });
      list = h('div', { class: 'font-list', role: 'listbox', 'aria-label': def.label });
      groups.forEach(function (g) {
        if (!g[1].length) return;
        list.appendChild(h('div', { class: 'grp', text: g[0] }));
        g[1].forEach(function (f) {
          list.appendChild(h('button', { type: 'button', role: 'option', class: f.id === v ? 'sel' : '', 'aria-selected': String(f.id === v), onclick: function () { onpick(f.id); } },
            h('span', { class: 'sample', style: 'font-family:' + f.family, text: f.name })));
        });
      });
      if (DATA.uploads) {
        var input = h('input', { type: 'file', accept: '.woff2,font/woff2', class: 'sr', onchange: function () {
          var file = input.files[0]; if (!file) return;
          var fd = new FormData(); fd.append('kind', 'font'); fd.append('file', file);
          post('/admin/theme/assets', fd).then(function (r) {
            if (theme.fonts.length >= S.limits.customFonts) { toast('You can upload up to ' + S.limits.customFonts + ' fonts.', true); return; }
            change(function (t) { t.fonts.push(r.font); });
            onpick(r.font.id);
          }).catch(function (e) { toast(e.message, true); });
        } });
        list.appendChild(h('label', { class: 'add', style: 'padding:8px 12px' }, input, icon('plus'), 'Upload a font (.woff2)'));
      }
      wrap.appendChild(list);
    } }, h('span', { text: fontName(v) }), icon('down'));
    wrap.appendChild(cur);
    return wrap;
  }
  function imageField(def, v, onpick) {
    var thumb = h('div', { class: 'thumb' }, v ? h('img', { src: refUrl(v), alt: '' }) : icon('image'));
    return h('div', { class: 'f' }, h('span', { class: 'lbl', text: def.label }),
      h('div', { class: 'img-pick' }, thumb,
        h('div', { class: 'acts' },
          h('button', { type: 'button', class: 'tb', text: v ? 'Change' : 'Select image', onclick: function () { imageDialog(v, onpick); } }),
          v ? h('button', { type: 'button', class: 'tb plain', text: 'Remove', onclick: function () { onpick(''); } }) : null)),
      def.info ? h('span', { class: 'info', text: def.info }) : null);
  }
  function imageDialog(current, onpick) {
    var grid = h('div', { class: 'grid-img' });
    var close;
    var fill = function () {
      grid.replaceChildren();
      var refs = DATA.images.slice();
      DATA.products.forEach(function (p) { (p.images || []).forEach(function (r) { if (refs.indexOf(r) < 0) refs.push(r); }); });
      if (!refs.length) grid.appendChild(h('p', { text: 'No images yet. Upload one.' }));
      refs.forEach(function (ref) {
        grid.appendChild(h('button', { type: 'button', class: ref === current ? 'sel' : '', 'aria-label': 'Use this image', onclick: function () { onpick(ref); close(); } }, h('img', { src: refUrl(ref), alt: '', loading: 'lazy' })));
      });
    };
    fill();
    var input = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif,image/avif', class: 'sr', onchange: function () {
      var file = input.files[0]; if (!file) return;
      var fd = new FormData(); fd.append('kind', 'image'); fd.append('file', file);
      up.textContent = 'Uploading…';
      post('/admin/theme/assets', fd).then(function (r) { DATA.images.unshift(r.ref); current = r.ref; fill(); up.textContent = 'Upload'; onpick(r.ref); close(); })
        .catch(function (e) { up.textContent = 'Upload'; toast(e.message, true); });
    } });
    var up = h('span', { text: 'Upload' });
    var foot = DATA.uploads
      ? h('label', { class: 'tb primary' }, input, up)
      : h('span', { class: 'info', style: 'margin-right:auto;color:var(--text-3)', text: 'Uploads need an R2 bucket bound as MEDIA.' });
    close = dialog('Select image', h('div', null, h('p', { style: 'margin:0 0 12px;color:var(--text-2)', text: 'Uploaded images and product photos. PNG, JPEG, WebP, GIF or AVIF, up to 8 MB.' }), grid), foot);
  }
  function productsField(def, list, onset) {
    var byslug = {}; DATA.products.forEach(function (p) { byslug[p.slug] = p; });
    var rows = list.map(function (slug, i) {
      var p = byslug[slug] || { name: slug + ' (missing)', image: '' };
      return h('div', { class: 'li' }, p.image ? h('img', { src: p.image, alt: '' }) : null, h('span', { class: 'grow', text: p.name + (p.status && p.status !== 'active' ? ' · ' + p.status : '') }),
        h('button', { type: 'button', class: 'mini', 'aria-label': 'Move up', disabled: i === 0, onclick: function () { var l = list.slice(); l.splice(i - 1, 0, l.splice(i, 1)[0]); onset(l); } }, icon('up')),
        h('button', { type: 'button', class: 'mini', 'aria-label': 'Move down', disabled: i === list.length - 1, onclick: function () { var l = list.slice(); l.splice(i + 1, 0, l.splice(i, 1)[0]); onset(l); } }, icon('down')),
        h('button', { type: 'button', class: 'mini', 'aria-label': 'Remove', onclick: function () { onset(list.filter(function (x) { return x !== slug; })); } }, icon('x')));
    });
    var add = h('select', { 'aria-label': 'Add a product', onchange: function (e) { if (e.target.value) onset(list.concat([e.target.value])); } },
      h('option', { value: '', text: list.length >= def.max ? 'Maximum reached' : '+ Add a product' }),
      DATA.products.filter(function (p) { return list.indexOf(p.slug) < 0; }).map(function (p) { return h('option', { value: p.slug, text: p.name + (p.status !== 'active' ? ' (' + p.status + ')' : '') }); }));
    add.disabled = list.length >= def.max;
    return h('div', { class: 'f' }, h('span', { class: 'lbl', text: def.label }), h('div', { class: 'list' }, rows, add), def.info ? h('span', { class: 'info', text: def.info }) : null);
  }
  function collectionsField(def, list, onset) {
    var by = {}; (DATA.collections || []).forEach(function (c) { by[c.handle] = c; });
    var rows = list.map(function (handle, i) {
      var c = by[handle] || { title: handle + ' (missing)' };
      return h('div', { class: 'li' }, h('span', { class: 'grow', text: c.title }),
        h('button', { type: 'button', class: 'mini', 'aria-label': 'Move up', disabled: i === 0, onclick: function () { var l = list.slice(); l.splice(i - 1, 0, l.splice(i, 1)[0]); onset(l); } }, icon('up')),
        h('button', { type: 'button', class: 'mini', 'aria-label': 'Remove', onclick: function () { onset(list.filter(function (x) { return x !== handle; })); } }, icon('x')));
    });
    var add = h('select', { 'aria-label': 'Add a collection', disabled: list.length >= def.max, onchange: function (e) { if (e.target.value) onset(list.concat([e.target.value])); } },
      h('option', { value: '', text: '+ Add a collection' }),
      (DATA.collections || []).filter(function (c) { return list.indexOf(c.handle) < 0; }).map(function (c) { return h('option', { value: c.handle, text: c.title }); }));
    return h('div', { class: 'f' }, h('span', { class: 'lbl', text: def.label }), h('div', { class: 'list' }, rows, add), def.info ? h('span', { class: 'info', text: def.info }) : null);
  }
  function linksField(def, list, key, onset) {
    // at = [i] for a link, [i, j] for its j-th sub-link.
    var siblings = function (c, at) { return at.length === 1 ? c : c[at[0]].links; };
    var change = function (fn) { var c = clone(list); fn(c); onset(c, { key: '', panel: true }); };
    var row = function (l, at) {
      var n = at[at.length - 1];
      var upd = function (k, val) { var c = clone(list); siblings(c, at)[n][k] = val; onset(c, { key: key + ':' + at.join(':') + ':' + k, structure: false }); };
      return h('div', { class: at.length > 1 ? 'li sub' : 'li' },
        h('div', { class: 'grow' },
          h('input', { type: 'text', value: l.label, placeholder: 'Label', maxlength: 60, 'aria-label': 'Link label', oninput: function (e) { upd('label', e.target.value); } }),
          h('input', { type: 'text', value: l.url, list: 'te-links', placeholder: '/shop or https://…', maxlength: 300, 'aria-label': 'Link address', oninput: function (e) { upd('url', e.target.value); } })),
        h('button', { type: 'button', class: 'mini', 'aria-label': 'Move up', disabled: n === 0, onclick: function () { change(function (c) { var s = siblings(c, at); s.splice(n - 1, 0, s.splice(n, 1)[0]); }); } }, icon('up')),
        h('button', { type: 'button', class: 'mini', 'aria-label': 'Remove link', onclick: function () { change(function (c) { siblings(c, at).splice(n, 1); }); } }, icon('x')));
    };
    var rows = list.map(function (l, i) {
      if (!def.sub) return row(l, [i]);
      var kids = l.links || [];
      return h('div', { class: 'list' }, row(l, [i]), kids.map(function (k, j) { return row(k, [i, j]); }),
        h('button', { type: 'button', class: 'add block', disabled: kids.length >= def.sub, onclick: function () { change(function (c) { c[i].links = (c[i].links || []).concat([{ label: 'New link', url: '/' }]); }); } }, icon('plus'), 'Add sub-link'));
    });
    return h('div', { class: 'f' }, h('span', { class: 'lbl', text: def.label }),
      h('div', { class: 'list' }, rows,
        h('button', { type: 'button', class: 'add', disabled: list.length >= def.max, onclick: function () { onset(list.concat([{ label: 'New link', url: '/' }]), { key: '', panel: true }); } }, icon('plus'), 'Add link')),
      h('span', { class: 'info', text: (def.info ? def.info + ' ' : '') + 'Links with an empty label or an invalid address are dropped when saved.' }));
  }

  // ── Right panel ────────────────────────────────────────────────────────
  function panel(title, back, body, foot) {
    var parts = [
      h('div', { class: 'panel-h' }, back ? h('button', { type: 'button', class: 'mini', 'aria-label': 'Back', onclick: back }, icon('back')) : null, h('h3', { text: title })),
      h('div', { class: 'panel-b' }, body)];
    if (foot) parts.push(h('div', { class: 'panel-foot' }, foot));
    rightEl.replaceChildren.apply(rightEl, parts);
  }
  function renderRight() {
    if (!rightEl) return;
    var scroll = rightEl.scrollTop;
    if (!sel) {
      rightEl.replaceChildren(h('div', { class: 'panel-empty' }, h('p', { text: 'Select a section or block in the sidebar or the preview to change its settings.' }), h('p', { text: 'Theme settings has your logo, colors, fonts and styles.' })));
      return;
    }
    if (sel.kind === 'cat') return catPanel(S.settings.find(function (c) { return c.id === sel.id; }));
    if (sel.kind === 'scheme') return schemePanel();
    if (sel.kind === 'section') {
      var n = sectionOf(sel.group, sel.id); if (!n) { sel = null; return renderRight(); }
      var sch = secSchema(n);
      var list = theme.groups[sel.group], i = list.indexOf(n);
      var moveBtns = h('div', { class: 'hstack', style: 'display:flex;gap:6px' },
          h('button', { type: 'button', class: 'tb', disabled: i === 0, onclick: function () { move(-1); } }, icon('up'), 'Move up'),
          h('button', { type: 'button', class: 'tb', disabled: i === list.length - 1, onclick: function () { move(1); } }, icon('down'), 'Move down'));
      panel(sch.name, null, sch.settings.map(function (d) { return field(d, n.settings, n.id); }), sch.fixed && sch.movable ? [moveBtns] : sch.fixed ? null : [
        h('div', { class: 'hstack', style: 'display:flex;gap:6px' },
          h('button', { type: 'button', class: 'tb', disabled: i === 0, onclick: function () { move(-1); } }, icon('up'), 'Move up'),
          h('button', { type: 'button', class: 'tb', disabled: i === list.length - 1 || (list[i + 1] && secSchema(list[i + 1]).fixed), onclick: function () { move(1); } }, icon('down'), 'Move down')),
        h('button', { type: 'button', class: 'tb', onclick: duplicate, disabled: list.length >= S.limits.sectionsPerGroup || atLimit(sel.group, n.type) }, icon('copy'), 'Duplicate section'),
        h('button', { type: 'button', class: 'tb', onclick: function () { change(function () { if (n.hidden) delete n.hidden; else n.hidden = true; }, { panel: true }); } }, icon(n.hidden ? 'eye' : 'eyeoff'), n.hidden ? 'Show section' : 'Hide section'),
        h('button', { type: 'button', class: 'tb danger', onclick: function () { if (confirm('Remove this section?')) remove(); } }, icon('trash'), 'Remove section')]);
    } else if (sel.kind === 'block') {
      var sec = sectionOf(sel.group, sel.sid), b = blockOf(sec, sel.id); if (!b) { sel = null; return renderRight(); }
      var bs = blkSchema(sec, b), ssch = secSchema(sec);
      var same = sec.blocks.filter(function (x) { return x.type === b.type; }).length;
      var j = sec.blocks.indexOf(b);
      panel(bs.name, function () { select({ kind: 'section', group: sel.group, id: sel.sid }); }, bs.settings.map(function (d) { return field(d, b.settings, b.id); }), [
        h('div', { style: 'display:flex;gap:6px' },
          h('button', { type: 'button', class: 'tb', disabled: j === 0, onclick: function () { move(-1); } }, icon('up'), 'Move up'),
          h('button', { type: 'button', class: 'tb', disabled: j === sec.blocks.length - 1, onclick: function () { move(1); } }, icon('down'), 'Move down')),
        h('button', { type: 'button', class: 'tb', onclick: duplicate, disabled: (bs.limit && same >= bs.limit) || sec.blocks.length >= (ssch.maxBlocks || 16) }, icon('copy'), 'Duplicate block'),
        h('button', { type: 'button', class: 'tb', onclick: function () { change(function () { if (b.hidden) delete b.hidden; else b.hidden = true; }, { panel: true }); } }, icon(b.hidden ? 'eye' : 'eyeoff'), b.hidden ? 'Show block' : 'Hide block'),
        h('button', { type: 'button', class: 'tb danger', onclick: remove }, icon('trash'), 'Remove block')]);
    }
    rightEl.scrollTop = scroll;
  }
  function catPanel(cat) {
    var body = cat.settings.map(function (d) { return field(d, theme.settings, 'settings'); });
    if (cat.id === 'colors') {
      body.push(h('div', { class: 'f-h', text: 'Color schemes' }));
      body.push(h('p', { class: 'info', style: 'margin:0 0 10px;color:var(--text-3)', text: 'Each section picks a scheme. Change a scheme and every section using it follows.' }));
      body.push(h('div', { class: 'schemes' }, theme.schemes.map(function (s) { return swatch(s, false, function () { select({ kind: 'scheme', id: s.id }); }); })));
      body.push(h('button', { type: 'button', class: 'add', disabled: theme.schemes.length >= S.limits.schemes, onclick: function () {
        var base = theme.schemes[theme.schemes.length - 1], n = 1;
        while (theme.schemes.some(function (s) { return s.id === 'scheme-' + n; })) n++;
        var s = Object.assign(clone(base), { id: 'scheme-' + n, name: 'Scheme ' + n });
        change(function (t) { t.schemes.push(s); });
        select({ kind: 'scheme', id: s.id });
      } }, icon('plus'), 'Add scheme'));
    }
    panel(cat.name, function () { sel = null; renderRight(); renderLeft(); }, body);
  }
  function schemePanel() {
    var s = theme.schemes.find(function (x) { return x.id === sel.id; });
    var color = function (k, lbl) {
      var txt = h('input', { type: 'text', value: s[k], maxlength: 7, 'aria-label': lbl + ' hex', oninput: function (e) {
        if (/^#[0-9a-f]{6}$/i.test(e.target.value)) { pick.value = e.target.value; change(function () { s[k] = e.target.value.toLowerCase(); }, { key: s.id + k }); }
      } });
      var pick = h('input', { type: 'color', value: s[k], 'aria-label': lbl, oninput: function (e) { txt.value = e.target.value; change(function () { s[k] = e.target.value; }, { key: s.id + k }); } });
      return h('div', { class: 'f' }, h('span', { class: 'lbl', text: lbl }), h('div', { class: 'color' }, pick, txt));
    };
    var used = [];
    groupKeys().forEach(function (g) { theme.groups[g].forEach(function (n) { if (n.settings.color_scheme === s.id) used.push(secSchema(n).name); }); });
    if (theme.settings.page_scheme === s.id) used.unshift('Page');
    panel(s.name, function () { select({ kind: 'cat', id: 'colors' }); }, [
      h('div', { class: 'f' }, h('label', { text: 'Name' }), h('input', { type: 'text', value: s.name, maxlength: 40, oninput: function (e) { change(function () { s.name = e.target.value; }, { key: s.id + 'name' }); } })),
      color('background', 'Background'), color('text', 'Text'), color('accent', 'Buttons and links'), color('accentText', 'Button label'),
      h('p', { class: 'info', style: 'color:var(--text-3)', text: used.length ? 'Used by: ' + used.join(', ') + '.' : 'Not used by any section yet.' }),
    ], [
      h('button', { type: 'button', class: 'tb', disabled: theme.schemes.length >= S.limits.schemes, onclick: function () {
        var n = 1; while (theme.schemes.some(function (x) { return x.id === 'scheme-' + n; })) n++;
        var c = Object.assign(clone(s), { id: 'scheme-' + n, name: s.name + ' copy' });
        change(function (t) { t.schemes.push(c); }); select({ kind: 'scheme', id: c.id });
      } }, icon('copy'), 'Duplicate scheme'),
      h('button', { type: 'button', class: 'tb danger', disabled: theme.schemes.length <= 1, onclick: function () {
        if (!confirm(used.length ? 'Delete this scheme? Sections using it switch to the first scheme.' : 'Delete this scheme?')) return;
        change(function (t) {
          t.schemes = t.schemes.filter(function (x) { return x.id !== s.id; });
          var first = t.schemes[0].id;
          if (t.settings.page_scheme === s.id) t.settings.page_scheme = first;
          Object.keys(t.groups).forEach(function (g) { t.groups[g].forEach(function (n) { if (n.settings.color_scheme === s.id) n.settings.color_scheme = first; }); });
        });
        select({ kind: 'cat', id: 'colors' });
      } }, icon('trash'), 'Delete scheme'),
    ]);
  }

  // ── Layout ─────────────────────────────────────────────────────────────
  /** Desktop preview: render at 1280 px wide and scale down to fit, like a real desktop. */
  var DESKTOP = 1280;
  function layoutFrame() {
    if (!frame) return;
    frame.style.transform = ''; frame.style.width = ''; frame.style.height = '';
    if (device !== 'desktop') return;
    var box = canvasEl.getBoundingClientRect();
    var w = box.width - 28, hgt = box.height - 28;
    if (w >= DESKTOP) return;
    var k = w / DESKTOP;
    frame.style.width = DESKTOP + 'px';
    frame.style.height = (hgt / k) + 'px';
    frame.style.transform = 'scale(' + k + ')';
  }
  window.addEventListener('resize', layoutFrame);
  function renderAll() { renderTop(); renderLeft(); renderRight(); }
  function build() {
    leftEl = h('aside', { class: 'te-left', 'aria-label': 'Sections and theme settings' });
    rightEl = h('aside', { class: 'te-right', 'aria-label': 'Settings' });
    frame = h('iframe', { class: 'te-frame', title: 'Store preview', src: frameUrl() });
    frame.addEventListener('load', function () {
      if (isDirty()) refreshPreview(); else highlight(false);
    });
    canvasEl = h('main', { class: 'te-canvas' }, frame);
    var links = h('datalist', { id: 'te-links' }, (DATA.links || []).map(function (l) { return h('option', { value: l.url, label: l.label }); }));
    root.replaceChildren(buildTop(), leftEl, canvasEl, rightEl);
    document.body.appendChild(links);
    layoutFrame();
    loadItems();
    var first = theme.groups.home[0];
    if (first) sel = { kind: 'section', group: 'home', id: first.id };
    renderAll();
  }

  function inField(t) { return !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable); }
  document.addEventListener('keydown', function (e) {
    var mod = e.ctrlKey || e.metaKey;
    if (!mod) return;
    var k = e.key.toLowerCase();
    if (k === 's') { e.preventDefault(); if (isDirty()) save(); }
    else if (inField(e.target)) return; // in a text box, Ctrl+Z / Ctrl+Y undo the typing, not the whole editor
    else if (k === 'z' && !e.shiftKey) { e.preventDefault(); step(undoStack, redoStack); }
    else if ((k === 'z' && e.shiftKey) || k === 'y') { e.preventDefault(); step(redoStack, undoStack); }
  });

  build();
})();
