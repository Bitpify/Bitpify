// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/*
 * Bitpify admin: every script the admin pages run. Served from this origin, so
 * the Content-Security-Policy allows no inline scripts (script-src 'self').
 * Each part only acts on pages that have its elements.
 */
(function () {
  'use strict';

  // ── Shared: confirmations, clickable rows, nav, variants, copy ──────────
  try{localStorage.setItem('bitpifyStaff','1')}catch(e){}
document.addEventListener('click',function(e){
  var r=e.target.closest('tr[data-href]');if(r&&!e.target.closest('a,button,input,label,select')){var u;try{u=new URL(r.getAttribute('data-href'),location.href)}catch(x){}if(u&&u.origin===location.origin)location.href=u.href}
  if(e.target.closest('.menu-btn')){document.querySelector('.adm').classList.toggle('nav-open')}
  var add=e.target.closest('[data-add-variant]');if(add){var tpl=document.getElementById('variant-tpl');var box=document.getElementById('variants');
    var n=box.querySelectorAll('.variant-row:not(.head)').length;box.insertAdjacentHTML('beforeend',tpl.innerHTML.replace(/__i__/g,'n'+Date.now()));}
  var rm=e.target.closest('[data-remove-row]');if(rm){var row=rm.closest('.variant-row');var keep=row.querySelector('input[name$="[delete]"]');
    if(keep){keep.value='1';row.style.display='none'}else{row.remove()}}
  var cp=e.target.closest('[data-copy]');if(cp){navigator.clipboard.writeText(cp.getAttribute('data-copy'));cp.textContent='Copied'}
});

  // ── Add-ons in order forms (src/views/addonForm.tsx) ───────────────────
  // Draws a product's fields under the row that picks it. The server checks and prices the answers.
  var addonEl=document.getElementById('addon-defs'),ADDONS={};
  try{if(addonEl)ADDONS=JSON.parse(addonEl.textContent)||{}}catch(e){/* no fields */}
  function field(tag,attrs){var el=document.createElement(tag);Object.keys(attrs).forEach(function(k){if(attrs[k]!==null&&attrs[k]!==undefined&&attrs[k]!==false)el.setAttribute(k,attrs[k]===true?'':attrs[k])});return el}
  function drawAddons(row){
    var pick=row.dataset.addonItem&&document.getElementById(row.dataset.addonItem),qty=row.dataset.addonQty&&document.getElementById(row.dataset.addonQty);
    var slug=pick?pick.value.split(':')[0]:qty&&!(parseInt(qty.value,10)>0)?'':row.dataset.addonSlug;
    var defs=Object.prototype.hasOwnProperty.call(ADDONS,slug)?ADDONS[slug]:null;
    row.hidden=!defs;
    var block=row.closest('[data-addon-block]');if(block)block.hidden=!defs;
    if(row.dataset.drawn===(defs?slug:''))return;
    row.dataset.drawn=defs?slug:'';
    row.replaceChildren();
    if(!defs)return;
    var had={};try{had=JSON.parse(row.dataset.addonValues||'{}')}catch(e){/* start empty */}
    defs.forEach(function(a){
      var name=row.dataset.addonRow+'.'+a.id+(a.kind==='check'?'!':''),id='f-'+name.replace(/[^\w-]/g,'-'),was=had[a.id],box=field('div',{'class':'field'}),label=field('label',{'for':id});
      if(a.kind==='check'){
        label.className='check';label.append(field('input',{type:'checkbox',id:id,name:name,value:'1',checked:was===true,required:a.required}),' '+a.name);box.append(label);
      }else{
        label.textContent=a.name+(a.required?'':' (optional)');
        var input=a.kind==='text'?field('input',{type:'text',id:id,name:name,maxlength:a.max*2,required:a.required,value:typeof was==='string'?was:null}):field('select',{id:id,name:name,required:a.required});
        if(a.kind==='choice'){var none=field('option',{value:''});none.textContent='—';input.append(none);a.choices.forEach(function(c){var o=field('option',{value:c.id,selected:was===c.id});o.textContent=c.label;input.append(o)})}
        box.append(label,input);
        if(a.kind==='text'){var hint=field('span',{'class':'hint'});hint.textContent='Up to '+a.max+' characters.';box.append(hint)}
      }
      row.append(box);
    });
  }
  function drawAllAddons(){document.querySelectorAll('[data-addon-row]').forEach(drawAddons)}
  if(addonEl){
    drawAllAddons();
    document.addEventListener('input',function(e){if(e.target.matches('select,input[type=number]'))drawAllAddons()});
    // More of the same item with other answers: its own quantity and fields.
    document.addEventListener('click',function(e){
      var b=e.target.closest('[data-addon-more]');if(!b)return;
      var key=b.dataset.addonMore,first=b.parentNode.querySelector('[data-addon-row]'),n=b.parentNode.querySelectorAll('[data-addon-row]').length,id='q-'+key+'~'+n;
      var box=field('div',{'class':'card-section'}),f=field('div',{'class':'field'}),label=field('label',{'for':id});label.textContent='Quantity';
      f.append(label,field('input',{type:'number',id:id,name:'qty_'+key+'~'+n,min:'0',max:'200',value:'1',style:'width:90px'}));
      box.append(f,field('div',{'class':'addon-row','data-addon-row':'ad_'+key+'~'+n,'data-addon-slug':first.dataset.addonSlug,'data-addon-qty':id}));
      b.before(box);drawAllAddons();box.querySelector('input').focus();
    });
  }

  // ── Confirmation modal (replaces the browser's confirm()) ──────────────
  // [data-confirm="Delete this page? This can't be undone."] on a form, button or
  // link opens a dialog: the text up to the first "?" is its heading, the rest its
  // explanation, and the confirm button takes the label of the control that was
  // pressed (a specific verb, never "OK"). Destructive actions are styled as such.
  var modal=null;
  function ask(o){
    return new Promise(function(done){
      if(typeof HTMLDialogElement==='undefined'||!HTMLDialogElement.prototype.showModal){done(confirm(o.text));return}
      if(!modal){
        modal=document.createElement('dialog');modal.className='modal';modal.setAttribute('aria-labelledby','modal-h');modal.setAttribute('aria-describedby','modal-b');
        modal.innerHTML='<form method="dialog" class="modal-card"><h2 id="modal-h"></h2><p id="modal-b" class="muted"></p><div class="modal-actions"><button type="submit" value="cancel" class="btn" data-modal-cancel>Cancel</button><button type="submit" value="ok" class="btn" data-modal-ok></button></div></form>';
        document.body.appendChild(modal);
        modal.addEventListener('click',function(e){if(e.target===modal)modal.close('cancel')});
      }
      var q=o.text.indexOf('?'),head=q>-1?o.text.slice(0,q+1):o.text,rest=q>-1?o.text.slice(q+1).trim():'';
      modal.querySelector('h2').textContent=head;
      var b=modal.querySelector('#modal-b');b.textContent=rest;b.hidden=!rest;
      var ok=modal.querySelector('[data-modal-ok]');ok.textContent=o.label||'Confirm';ok.className='btn '+(o.critical?'btn-danger':'btn-primary');
      modal.returnValue='';
      var finish=function(){modal.removeEventListener('close',finish);done(modal.returnValue==='ok')};
      modal.addEventListener('close',finish);
      modal.showModal();
      if(!o.critical)ok.focus();
    });
  }
  function labelOf(el){var t=(el&&(el.getAttribute('aria-label')||el.textContent)||'').replace(/\s+/g,' ').trim();return t.length>40?t.slice(0,40):t}
  var CRITICAL=/^(delete|remove|discard|erase|cancel|refund|revoke|unsubscribe|permanently)/i;
  var okd=new WeakSet();
  document.addEventListener('click',function(e){
    var t=e.target.closest('[data-confirm]');
    if(!t||t.tagName==='FORM')return;
    if(okd.has(t)){okd.delete(t);return}
    e.preventDefault();e.stopImmediatePropagation();
    var label=labelOf(t);
    ask({text:t.getAttribute('data-confirm'),label:label,critical:t.classList.contains('btn-danger')||CRITICAL.test(label)}).then(function(yes){
      if(!yes)return;
      okd.add(t);
      var f=t.form;if(f&&t.type==='submit'){okd.add(f);if(f.requestSubmit)f.requestSubmit(t);else t.click()}else t.click();
    });
  },true);
  document.addEventListener('submit',function(e){
    var f=e.target;
    if(!f.dataset||!f.dataset.confirm)return;
    if(okd.has(f)){okd.delete(f);return}
    e.preventDefault();e.stopImmediatePropagation();
    var by=e.submitter||f.querySelector('button[type=submit],input[type=submit]');var label=labelOf(by);
    ask({text:f.dataset.confirm,label:label,critical:!!(by&&by.classList.contains('btn-danger'))||CRITICAL.test(label)}).then(function(yes){
      if(!yes)return;
      okd.add(f);if(f.requestSubmit)f.requestSubmit(by);else f.submit();
    });
  },true);

  // ── Loading bar ─────────────────────────────────────────────────────────
  // A thin bar across the top while the next page loads or a form is sent, like
  // the admin's loading indicator. It ends with the page; the timeout and
  // pageshow cover navigations that never replace it (downloads, the back button).
  var loadBar=null,loadTimer=0;
  function loading(on){
    if(!loadBar){loadBar=document.createElement('div');loadBar.className='top-load';loadBar.setAttribute('role','progressbar');loadBar.setAttribute('aria-label','Loading');loadBar.hidden=true;document.body.appendChild(loadBar)}
    loadBar.hidden=!on;clearTimeout(loadTimer);if(on)loadTimer=setTimeout(function(){loading(false)},12000);
  }
  document.addEventListener('submit',function(e){setTimeout(function(){if(!e.defaultPrevented)loading(true)},0)});
  document.addEventListener('click',function(e){
    if(e.defaultPrevented||e.button||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;
    var a=e.target.closest('a[href]');
    if(!a||a.hasAttribute('download')||(a.target&&a.target!=='_self')||(a.getAttribute('href')||'').charAt(0)==='#')return;
    var u;try{u=new URL(a.href,location.href)}catch(x){return}
    if(u.origin!==location.origin||/\.(csv|pdf|zip|json)$/i.test(u.pathname))return;
    setTimeout(function(){if(!e.defaultPrevented)loading(true)},0);
  });
  window.addEventListener('pageshow',function(){loading(false)});

  // Toasts: successes leave on their own after 5 s (paused while hovered or focused), errors stay
  // until dismissed. Escape or the close button dismisses either.
  (function () {
    function gone(t) { if (!t.parentNode) return; t.classList.add('is-leaving'); setTimeout(function () { var r = t.parentNode; if (r) r.removeChild(t); }, 220); }
    // Toasts: a short success, top centre, gone after 5 seconds (paused while hovered or focused).
    document.querySelectorAll('[data-toast-pop]').forEach(function (t) {
      var id = 0;
      function start() { id = setTimeout(function () { gone(t); }, 5000); }
      function stop() { clearTimeout(id); }
      t.addEventListener('mouseenter', stop); t.addEventListener('mouseleave', start);
      start();
    });
    // After an error, the form comes back with what was typed. Kept in this tab only until the next page
    // loads, and never for passwords, codes, keys or hidden fields.
    (function () {
      var KEY = 'bp-typed';
      var SKIP = /^(current|code|password|t|token)$|secret|_key$|api_key|^clear_/i;
      document.addEventListener('submit', function (e) {
        var f = e.target;
        if (!(f instanceof HTMLFormElement) || (f.getAttribute('method') || '').toLowerCase() !== 'post') return;
        var vals = [];
        Array.prototype.forEach.call(f.elements, function (el) {
          var t = (el.type || '').toLowerCase();
          if (!el.name || el.disabled || SKIP.test(el.name) || /^(password|hidden|file|submit|button|reset)$/.test(t)) return;
          vals.push([el.name, String(el.value).slice(0, 20000), !!el.checked, t === 'checkbox' || t === 'radio' ? 1 : 0]);
        });
        try { sessionStorage.setItem(KEY, JSON.stringify({ path: location.pathname, action: f.getAttribute('action') || '', vals: vals.slice(0, 400) })); } catch (x) { /* storage off or full */ }
      }, true);
      var saved = null;
      try { saved = JSON.parse(sessionStorage.getItem(KEY) || 'null'); sessionStorage.removeItem(KEY); } catch (x) { saved = null; }
      if (!saved || saved.path !== location.pathname || !document.querySelector('.banner-err')) return;
      var form = Array.prototype.find.call(document.querySelectorAll('form'), function (f) {
        return (f.getAttribute('method') || '').toLowerCase() === 'post' && (f.getAttribute('action') || '') === saved.action;
      });
      if (!form) return;
      var seen = {};
      saved.vals.forEach(function (v) {
        var els = Array.prototype.filter.call(form.elements, function (el) { return el.name === v[0]; });
        if (v[3]) { els.forEach(function (el) { if (el.value === v[1]) el.checked = v[2]; }); return; }
        var i = seen[v[0]] = (seen[v[0]] || 0) + 1;
        var el = els.filter(function (x) { return x.type !== 'checkbox' && x.type !== 'radio'; })[i - 1];
        if (el && el.value !== v[1]) { el.value = v[1]; el.dispatchEvent(new Event('input', { bubbles: true })); }
      });
    })();
    // An error about one field is also shown under that field, which gets focus.
    document.querySelectorAll('.banner[data-field]').forEach(function (b) {
      var name = b.getAttribute('data-field');
      var el = document.querySelector('.adm-main [name="' + name + '"]');
      if (!el) return;
      var msg = document.createElement('span');
      msg.className = 'field-error'; msg.id = 'fe-' + name; msg.textContent = b.querySelector('.toast-msg').textContent;
      el.insertAdjacentElement('afterend', msg);
      el.setAttribute('aria-invalid', 'true'); el.setAttribute('aria-describedby', msg.id);
      el.addEventListener('input', function () { el.removeAttribute('aria-invalid'); if (msg.parentNode) msg.parentNode.removeChild(msg); }, { once: true });
      el.focus({ preventScroll: false });
    });
    // Page notices with an id can be dismissed for the rest of the browser session.
    document.querySelectorAll('[data-notice]').forEach(function (n) {
      var key = 'bp-notice-' + n.getAttribute('data-notice');
      try { if (sessionStorage.getItem(key)) { n.remove(); return; } } catch (x) { /* storage off */ }
      var x = n.querySelector('[data-notice-close]');
      if (x) x.addEventListener('click', function () { try { sessionStorage.setItem(key, '1'); } catch (y) { /* storage off */ } n.remove(); });
    });
    // Banners sit under the page header, like Shopify's. They stay until dismissed.
    document.querySelectorAll('.banner-region').forEach(function (r) {
      var head = document.querySelector('.adm-main .page-h');
      if (head && head.parentNode) head.parentNode.insertBefore(r, head.nextSibling);
    });
    document.addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('[data-toast-close]');
      if (b) gone(b.closest('.toast'));
    });
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape' || document.querySelector('dialog[open]')) return;
      document.querySelectorAll('.toast').forEach(gone);
    });
  })();

  // Pickers (Shopify's resource picker): a <select multiple data-picker="products"> keeps submitting as
  // before, but is hidden behind a Browse button that opens a searchable list, plus chips for what is picked.
  // data-picker-radio="name:value" also ticks that radio once something is chosen.
  (function () {
    if (!(window.HTMLDialogElement && HTMLDialogElement.prototype.showModal)) return;
    document.querySelectorAll('select[data-picker]').forEach(function (sel) {
      var noun = sel.getAttribute('data-picker') || 'items';
      var label = sel.id && document.querySelector('label[for="' + sel.id + '"]');
      var root = document.createElement('div'); root.className = 'picker';
      root.innerHTML = '<div class="picker-bar"><button type="button" class="btn" data-picker-open></button><span class="muted picker-count"></span></div><ul class="picker-chips"></ul>';
      sel.hidden = true; sel.parentNode.insertBefore(root, sel.nextSibling);
      var fb = sel.closest('form') && sel.closest('form').querySelector('.picker-fallback'); if (fb) fb.hidden = true;
      var open = root.querySelector('[data-picker-open]'), chips = root.querySelector('.picker-chips'), count = root.querySelector('.picker-count');
      function opts() { return Array.prototype.slice.call(sel.options); }
      function paint() {
        var on = opts().filter(function (o) { return o.selected; });
        open.textContent = on.length ? 'Edit ' + noun : 'Browse ' + noun;
        open.setAttribute('aria-label', (on.length ? 'Edit ' : 'Browse ') + noun + (label ? ' (' + label.textContent + ')' : ''));
        count.textContent = on.length ? on.length + ' selected' : 'None selected';
        chips.innerHTML = '';
        on.forEach(function (o) {
          var li = document.createElement('li'); li.className = 'chip';
          var t = document.createElement('span'); t.textContent = o.textContent; li.appendChild(t);
          var x = document.createElement('button'); x.type = 'button'; x.className = 'chip-x'; x.setAttribute('aria-label', 'Remove ' + o.textContent); x.textContent = '×';
          x.addEventListener('click', function () { o.selected = false; sel.dispatchEvent(new Event('change', { bubbles: true })); paint(); open.focus(); });
          li.appendChild(x); chips.appendChild(li);
        });
      }
      open.addEventListener('click', function () {
        var d = document.createElement('dialog'); d.className = 'modal picker-dialog'; d.setAttribute('aria-labelledby', 'pk-h');
        var f = document.createElement('form'); f.method = 'dialog'; f.className = 'modal-card';
        f.innerHTML = '<h2 id="pk-h"></h2><input type="search" class="picker-search" autocomplete="off"><div class="picker-list" role="group"></div><p class="muted picker-none" hidden>Nothing matches your search.</p><div class="modal-actions"><button type="button" class="btn" data-pk-cancel>Cancel</button><button type="button" class="btn btn-primary" data-pk-ok></button></div>';
        d.appendChild(f); document.body.appendChild(d);
        f.querySelector('h2').textContent = 'Select ' + noun;
        var q = f.querySelector('.picker-search'); q.placeholder = 'Search ' + noun; q.setAttribute('aria-label', 'Search ' + noun);
        var list = f.querySelector('.picker-list'), none = f.querySelector('.picker-none'), ok = f.querySelector('[data-pk-ok]');
        var rows = opts().map(function (o) {
          var l = document.createElement('label'); l.className = 'check picker-row';
          var c = document.createElement('input'); c.type = 'checkbox'; c.checked = o.selected; c.disabled = o.disabled;
          var t = document.createElement('span'); t.textContent = o.textContent;
          l.appendChild(c); l.appendChild(t); list.appendChild(l); return { o: o, c: c, l: l };
        });
        function tally() { var n = rows.filter(function (r) { return r.c.checked; }).length; ok.textContent = n ? 'Select (' + n + ')' : 'Select'; }
        q.addEventListener('input', function () {
          var v = q.value.trim().toLowerCase(), shown = 0;
          rows.forEach(function (r) { var m = !v || r.o.textContent.toLowerCase().indexOf(v) >= 0; r.l.hidden = !m; if (m) shown++; });
          none.hidden = shown > 0;
        });
        q.addEventListener('keydown', function (e) { if (e.key === 'Enter') e.preventDefault(); });
        // data-picker-order: the order they are ticked in is the order they are saved in (after the ones chosen before).
        var turn = [], ordered = sel.hasAttribute('data-picker-order');
        list.addEventListener('change', function (e) {
          rows.forEach(function (r) { if (r.c === e.target) { turn = turn.filter(function (x) { return x !== r; }); if (r.c.checked) turn.push(r); } });
          tally();
        }); tally();
        function end() { d.close(); if (d.parentNode) d.parentNode.removeChild(d); open.focus(); }
        f.querySelector('[data-pk-cancel]').addEventListener('click', end);
        d.addEventListener('cancel', function () { setTimeout(end, 0); });
        d.addEventListener('click', function (e) { if (e.target === d) end(); });
        ok.addEventListener('click', function () {
          var before = opts().map(function (o) { return o.selected; }).join();
          if (ordered) {
            var last = null; opts().forEach(function (o) { if (o.selected && turn.every(function (r) { return r.o !== o; })) last = o; });
            turn.forEach(function (r) { sel.insertBefore(r.o, last ? last.nextSibling : sel.firstChild); last = r.o; });
          }
          rows.forEach(function (r) { r.o.selected = r.c.checked; });
          var picked = rows.some(function (r) { return r.c.checked; });
          var rr = sel.getAttribute('data-picker-radio');
          if (picked && rr && sel.form) { var p = rr.split(':'), r = sel.form.querySelector('input[type=radio][name="' + p[0] + '"][value="' + p[1] + '"]'); if (r && !r.checked) { r.checked = true; r.dispatchEvent(new Event('change', { bubbles: true })); } }
          if (opts().map(function (o) { return o.selected; }).join() !== before) sel.dispatchEvent(new Event('change', { bubbles: true }));
          paint(); end();
        });
        d.showModal(); q.focus();
      });
      paint();
    });
  })();

  // Pages that refresh themselves: <div data-autoreload="20"> (seconds).
  var reload = document.querySelector('[data-autoreload]');
  if (reload) setTimeout(function () { location.reload(); }, Math.max(5, +reload.getAttribute('data-autoreload') || 30) * 1000);

  // Print buttons (packing slips and invoices).
  document.addEventListener('click', function (e) { if (e.target.closest('[data-print]')) window.print(); });

  // ── Contextual save bar ────────────────────────────────────────────────
  // Like Shopify's: a form with a .save-bar gets a bar at the top once its values
  // differ from what was loaded, and the bar goes away again if they come back.
  // Save submits the form (the bar shows a loading state), Discard resets it
  // (data-discard-confirmation asks first). While the bar shows, links to other
  // pages do not open and the bar shakes; leaving by other means asks the
  // browser to confirm. Without JavaScript the normal Save button stays at the bottom.
  (function(){
    var forms=[].filter.call(document.querySelectorAll('form'),function(f){return f.querySelector('.save-bar button[type=submit]')&&!f.hasAttribute('data-nosavebar')});
    if(!forms.length)return;
    document.documentElement.classList.add('has-savebar');
    var bar=document.createElement('div');bar.className='ctx-save';bar.hidden=true;bar.setAttribute('role','region');bar.setAttribute('aria-label','Unsaved changes');
    bar.innerHTML='<span class="ctx-msg">Unsaved changes</span><span class="ctx-actions"><button type="button" class="btn" data-ctx-discard>Discard</button><button type="button" class="btn btn-primary" data-ctx-save></button></span>';
    // Like Shopify's: the bar takes the place of the search field in the top bar.
    var top=document.querySelector('.adm-top');
    var live=document.createElement('div');live.className='sr-only';live.setAttribute('role','status');
    if(top){top.appendChild(bar);bar.classList.add('in-top')}else document.body.appendChild(bar);document.body.appendChild(live);
    var saveBtn=bar.querySelector('[data-ctx-save]'),discardBtn=bar.querySelector('[data-ctx-discard]');
    var snap=[],active=null,leaving=false;
    function ser(f){var o=[];new FormData(f).forEach(function(v,k){o.push(k+'='+(typeof v==='string'?v:'file:'+v.name+':'+v.size))});return o.join('&')}
    forms.forEach(function(f){snap.push(ser(f))});
    function announce(t){live.textContent='';setTimeout(function(){live.textContent=t},30)}
    function busy(on){bar.classList.toggle('busy',on);bar.setAttribute('aria-busy',on?'true':'false');saveBtn.disabled=on;discardBtn.disabled=on;saveBtn.classList.toggle('is-loading',on)}
    function check(f){
      var i=forms.indexOf(f);if(i<0)return;
      var dirty=ser(f)!==snap[i];
      if(dirty&&!active){active=f;saveBtn.textContent=f.querySelector('.save-bar button[type=submit]').textContent;bar.querySelector('.ctx-msg').textContent=f.getAttribute('data-unsaved')||'Unsaved changes';bar.hidden=false;if(top)top.classList.add('is-dirty');announce(f.getAttribute('data-unsaved')||'Unsaved changes')}
      else if(!dirty&&active===f){active=null;bar.hidden=true;if(top)top.classList.remove('is-dirty');busy(false);announce('All changes are saved')}
    }
    function owner(el){return el&&(el.form||(el.closest&&el.closest('form')))}
    function on(e){var f=owner(e.target);if(f&&!e.target.hasAttribute('data-no-dirty'))check(f)}
    document.addEventListener('input',on);document.addEventListener('change',on);
    document.addEventListener('click',function(e){var f=owner(e.target);if(f&&forms.indexOf(f)>=0)setTimeout(function(){check(f)},0)});
    saveBtn.addEventListener('click',function(){if(active)active.querySelector('.save-bar button[type=submit]').click()});
    discardBtn.addEventListener('click',function(){
      var f=active;if(!f)return;
      function undo(){
        f.reset();
        // Rows added or removed by script are not undone by reset(): reload the saved state instead.
        if(ser(f)!==snap[forms.indexOf(f)]){leaving=true;location.assign(location.href);return}
        check(f);
      }
      if(f.hasAttribute('data-discard-confirmation'))ask({text:f.getAttribute('data-discard-confirmation')||'Discard all unsaved changes? This cannot be undone.',label:'Discard changes',critical:true}).then(function(yes){if(yes)undo()});
      else undo();
    });
    forms.forEach(function(f){f.addEventListener('submit',function(){leaving=true;if(f===active)busy(true)})});
    // The confirm handler above runs last: if it cancelled the submit, we are still here.
    document.addEventListener('submit',function(e){if(e.defaultPrevented){leaving=false;busy(false)}});
    // Links to other pages do not open while changes are unsaved.
    document.addEventListener('click',function(e){
      if(!active||leaving||e.defaultPrevented||e.button||e.metaKey||e.ctrlKey||e.shiftKey)return;
      var a=e.target.closest('a[href]');
      if(!a||a.closest('.ctx-save')||a.target==='_blank'||(a.getAttribute('href')||'').charAt(0)==='#'||a.hasAttribute('download'))return;
      if(a.closest('.save-bar')){leaving=true;return}
      e.preventDefault();announce('You have unsaved changes. Save or discard them first.');
      bar.classList.remove('shake');void bar.offsetWidth;bar.classList.add('shake');
    });
    window.addEventListener('beforeunload',function(e){if(active&&!leaving){e.preventDefault();e.returnValue=''}});
  })();

  // ── Orders list: bulk selection ─────────────────────────────────────────
  (function(){var f=document.getElementById('bulk-form');if(!f)return;
function sync(){var n=document.querySelectorAll('input[name=ids][form=bulk-form]:checked').length;f.hidden=!n;f.querySelector('[data-bulk-count]').textContent=n+' selected';
var all=document.querySelector('[data-select-all]');if(all){var t=document.querySelectorAll('input[name=ids][form=bulk-form]').length;all.checked=n&&n===t;all.indeterminate=n>0&&n<t}}
document.addEventListener('change',function(e){if(e.target.matches('[data-select-all]'))document.querySelectorAll('input[name=ids][form=bulk-form]').forEach(function(x){x.checked=e.target.checked});sync()});sync()})();

  // ── Markdown editor (pages, blog posts, policies) ───────────────────────
  document.addEventListener('click',function(e){
  var f=e.target.closest('[data-md]');if(!f)return;var ta=f.querySelector('textarea');
  var tab=e.target.closest('[data-md-tab]');
  if(tab){var pv=f.querySelector('.md-preview'),on=tab.dataset.mdTab==='preview';
    f.querySelectorAll('[data-md-tab]').forEach(function(b){b.classList.toggle('on',b===tab)});
    ta.hidden=on;pv.hidden=!on;f.querySelector('.md-bar').hidden=on;
    if(on){pv.textContent='Loading…';fetch('/admin/content/preview',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({body:ta.value})})
      .then(function(r){return r.json()}).then(function(j){pv.innerHTML=j.html||'<p class="muted">Nothing to preview.</p>'}).catch(function(){pv.textContent='Preview failed.'})}
    return}
  var s=ta.selectionStart,en=ta.selectionEnd,v=ta.value,sel=v.slice(s,en);
  var w=e.target.closest('[data-md-wrap]');
  if(w){var m=w.dataset.mdWrap;ta.setRangeText(m+(sel||'text')+m,s,en,'select');ta.focus();return}
  var l=e.target.closest('[data-md-line]');
  if(l){var ls=v.lastIndexOf('\n',s-1)+1;ta.setRangeText(l.dataset.mdLine,ls,ls,'end');ta.focus();return}
  if(e.target.closest('[data-md-link]')){var u=prompt('Link to (a /path or https:// address)','/');if(u){ta.setRangeText('['+(sel||'text')+']('+u+')',s,en,'end');ta.focus()}}
});
document.addEventListener('change',function(e){
  var inp=e.target.closest('[data-md-image]');if(!inp||!inp.files[0])return;
  var f=inp.closest('[data-md]'),ta=f.querySelector('textarea'),fd=new FormData();fd.append('kind','image');fd.append('file',inp.files[0]);
  fetch('/admin/theme/assets',{method:'POST',body:fd}).then(function(r){return r.json()}).then(function(j){
    if(!j.ref){alert(j.error||'Upload failed.');return}
    var at=ta.selectionStart,pre=at&&ta.value[at-1]!=='\n'?'\n\n':'';ta.setRangeText(pre+'![]('+j.ref+')\n',at,at,'end');ta.focus()}).finally(function(){inp.value=''});
});

  // Policies: "Use this template".
  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-use-template]'); if (!b) return;
    var id = b.dataset.useTemplate, ta = document.getElementById(id), t = document.querySelector('[data-template-for="' + id + '"]');
    var apply = function () { ta.value = t.textContent; ta.rows = 12; ta.focus(); };
    if (ta.value.trim()) ask({ text: 'Replace the current text with the template? What you wrote is lost.', label: 'Replace text', critical: true }).then(function (yes) { if (yes) apply(); });
    else apply();
  });

  // ── Returns: refund pre-filled from the returned lines ──────────────────
  document.addEventListener('input', function (e) {
    if (!e.target.name || e.target.name.indexOf('ret_') !== 0) return;
    var t = 0;
    document.querySelectorAll('input[name^=ret_]').forEach(function (i) { t += (+i.value || 0) * (+i.dataset.unit || 0); });
    var out = document.getElementById('r-refund'); if (out) out.value = (t / 100).toFixed(2);
  });

  // ── Shipping zones: country filter and count ────────────────────────────
  document.addEventListener('input',function(e){var f=e.target.closest('[data-country-filter]');if(!f)return;var q=f.value.trim().toLowerCase();
  document.querySelectorAll('[data-country]').forEach(function(l){l.hidden=q&&l.dataset.country.indexOf(q)<0})});
document.addEventListener('change',function(e){
  if(e.target.name==='countries'){var n=document.querySelectorAll('input[name=countries]:checked').length;var c=document.querySelector('[data-country-count]');if(c)c.textContent=n}
  if(e.target.name==='scope'){var p=document.getElementById('country-picker');if(p)p.hidden=e.target.value==='rest'}
  if(e.target.name&&e.target.name.indexOf('rate_kind_')===0){var box=e.target.closest('[data-rate-more]');if(box)box.querySelectorAll('[data-pickup-only]').forEach(function(x){x.hidden=e.target.value!=='pickup'});if(box)box.querySelectorAll('[data-local-only]').forEach(function(x){x.hidden=e.target.value!=='local'})}
});

  // ── Analytics charts: hover tooltips ────────────────────────────────────
  document.querySelectorAll('.an-chart').forEach(function(fig){var tip=fig.querySelector('.chart-tip');
  fig.addEventListener('mousemove',function(e){var g=e.target.closest('.bar');if(!g){tip.hidden=true;return}
    tip.textContent=g.dataset.tip;tip.hidden=false;var b=fig.getBoundingClientRect();
    tip.style.left=Math.min(b.width-tip.offsetWidth-8,Math.max(8,e.clientX-b.left+12))+'px';tip.style.top=(e.clientY-b.top-36)+'px';
    fig.querySelectorAll('.bar.on').forEach(function(x){x.classList.remove('on')});g.classList.add('on')});
  fig.addEventListener('mouseleave',function(){tip.hidden=true;fig.querySelectorAll('.bar.on').forEach(function(x){x.classList.remove('on')})});
});
})();

// ── Product form: formatting toolbar, photo drop zone, search preview, collection filter ──
(function(){
  // Markdown toolbar for a description. Wraps the selection, or inserts a placeholder.
  document.querySelectorAll('[data-md-for]').forEach(function(bar){
    var ta=document.getElementById(bar.getAttribute('data-md-for'));if(!ta)return;
    bar.hidden=false;
    function wrap(before,after,ph){
      var s=ta.selectionStart,e=ta.selectionEnd,t=ta.value,sel=t.slice(s,e)||ph;
      ta.value=t.slice(0,s)+before+sel+after+t.slice(e);
      ta.focus();ta.setSelectionRange(s+before.length,s+before.length+sel.length);
      ta.dispatchEvent(new Event('input',{bubbles:true}));
    }
    function lines(prefix,ph){
      var s=ta.selectionStart,e=ta.selectionEnd,t=ta.value,from=t.lastIndexOf('\n',s-1)+1,to=e,seg=t.slice(from,to)||ph;
      var out=seg.split('\n').map(function(l){return prefix+l.replace(/^(#{1,3}\s+|[-*]\s+)/,'')}).join('\n');
      ta.value=t.slice(0,from)+out+t.slice(to);ta.focus();ta.setSelectionRange(from,from+out.length);
      ta.dispatchEvent(new Event('input',{bubbles:true}));
    }
    bar.addEventListener('click',function(ev){
      var b=ev.target.closest('[data-md]');if(!b)return;var k=b.getAttribute('data-md');
      if(k==='bold')wrap('**','**','bold text');
      else if(k==='italic')wrap('*','*','italic text');
      else if(k==='heading')lines('## ','Heading');
      else if(k==='list')lines('- ','List item');
      else if(k==='link'){var s=ta.selectionStart,e=ta.selectionEnd,sel=ta.value.slice(s,e)||'link text';
        ta.value=ta.value.slice(0,s)+'['+sel+'](https://)'+ta.value.slice(e);ta.focus();
        var at=s+sel.length+3;ta.setSelectionRange(at,at+8);ta.dispatchEvent(new Event('input',{bubbles:true}))}
    });
  });

  // Photo drop zone: drop files onto it, and show thumbnails of what will upload on save.
  document.querySelectorAll('[data-dropzone]').forEach(function(z){
    var input=z.querySelector('input[type=file]'),list=z.querySelector('[data-dz-list]');if(!input)return;
    function show(){
      list.textContent='';
      [].slice.call(input.files).slice(0,12).forEach(function(f){
        var li=document.createElement('li'),img=document.createElement('img'),n=document.createElement('span');
        n.textContent=f.name;img.alt='';li.appendChild(img);li.appendChild(n);list.appendChild(li);
        if(/^image\//.test(f.type)&&f.size<=8*1024*1024){var r=new FileReader();r.onload=function(){img.src=r.result};r.readAsDataURL(f)}
      });
    }
    input.addEventListener('change',show);
    ['dragenter','dragover'].forEach(function(t){z.addEventListener(t,function(e){e.preventDefault();z.classList.add('drag')})});
    ['dragleave','drop'].forEach(function(t){z.addEventListener(t,function(e){e.preventDefault();z.classList.remove('drag')})});
    z.addEventListener('drop',function(e){
      var dropped=e.dataTransfer&&e.dataTransfer.files;if(!dropped||!dropped.length||typeof DataTransfer==='undefined')return;
      var dt=new DataTransfer();
      [].slice.call(input.files).concat([].slice.call(dropped)).forEach(function(f){if(/^image\//.test(f.type))dt.items.add(f)});
      input.files=dt.files;show();
      input.dispatchEvent(new Event('change',{bubbles:true}));
    });
  });

  // Digital product files: sent as the raw request body, so the Worker streams them to storage
  // instead of holding a large file in memory. Without JavaScript the form posts multipart.
  document.querySelectorAll('[data-digital-upload]').forEach(function(f){
    f.addEventListener('submit',function(e){
      var input=f.querySelector('input[type=file]'),file=input&&input.files&&input.files[0];if(!file||!window.fetch)return;
      e.preventDefault();
      var status=f.querySelector('[data-upload-status]'),btn=f.querySelector('button[type=submit]');
      if(btn)btn.disabled=true;if(status)status.textContent='Uploading '+file.name+'…';
      fetch(f.getAttribute('action'),{method:'POST',credentials:'same-origin',headers:{'content-type':'application/octet-stream','x-file-name':encodeURIComponent(file.name),accept:'application/json'},body:file})
        .then(function(r){return r.json().catch(function(){return {ok:false,error:'The upload failed ('+r.status+').'}})})
        .then(function(j){if(j&&j.ok){location.reload();return}if(status)status.textContent=(j&&j.error)||'The upload failed.';if(btn)btn.disabled=false})
        .catch(function(){if(status)status.textContent='The upload failed. Check the connection and try again.';if(btn)btn.disabled=false});
    });
  });

  // URL handle from the title, until the handle is typed by hand.
  var handle=document.querySelector('[data-slug-from]');
  if(handle){
    var src=document.getElementById(handle.getAttribute('data-slug-from')),touched=!!handle.value;
    handle.addEventListener('input',function(){touched=true});
    if(src)src.addEventListener('input',function(){if(touched)return;
      handle.value=src.value.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,80);
      handle.dispatchEvent(new Event('slug',{bubbles:true}));handle.dispatchEvent(new Event('input',{bubbles:true}));touched=false});
  }

  // Search result preview, like Shopify's: title, address and description as a search engine would show them.
  var serp=document.querySelector('[data-serp]');
  if(serp){
    var form=serp.closest('.page')||document,q=function(n){return form.querySelector('[name='+n+']')};
    var t=serp.querySelector('[data-serp-title]'),d=serp.querySelector('[data-serp-desc]'),u=serp.querySelector('[data-serp-url]'),base=serp.getAttribute('data-url-base')||'';
    if(base.charAt(0)==='/')base=location.origin+base;
    if(u.textContent.charAt(0)==='/')u.textContent=location.origin+u.textContent;
    function first(x){var l=(x||'').split('\n').filter(function(z){return z.trim()})[0]||'';return l.replace(/[*_`#>]+/g,'').replace(/\[([^\]]*)\]\([^)]*\)/g,'$1').trim()}
    function upd(){
      var name=q('name'),st=q('seo_title'),sd=q('seo_description'),desc=q('description'),slug=q('slug');
      t.textContent=(st&&st.value.trim())||(name&&name.value.trim())||'Product name';
      d.textContent=(sd&&sd.value.trim())||first(desc&&desc.value).slice(0,200)||'The start of the description appears here.';
      if(slug&&slug.value)u.textContent=base+slug.value;
    }
    ['name','seo_title','seo_description','description','slug'].forEach(function(n){var el=q(n);if(el)el.addEventListener('input',upd)});
  }

  // Collection list filter (shown when a shop has many collections).
  document.querySelectorAll('[data-coll-pick]').forEach(function(box){
    var f=box.querySelector('[data-coll-filter]');if(!f)return;
    f.addEventListener('input',function(){var v=f.value.trim().toLowerCase();
      box.querySelectorAll('.coll-list .check').forEach(function(l){l.hidden=!!v&&l.textContent.toLowerCase().indexOf(v)<0})});
  });
})();

// ── Product form: live margin from price and cost per item ──
(function(){
  var out=document.querySelector('[data-margin-out]'),pr=document.querySelector('[data-margin-price]'),co=document.querySelector('[data-margin-cost]');
  if(!out||!pr||!co)return;
  function num(v){var n=parseFloat(String(v).replace(',','.').replace(/[^0-9.]/g,''));return isFinite(n)?n:null}
  var unit=document.querySelector('[data-price-unit]');
  // A BTC price and a store-currency cost don't compare without a rate: no live margin then.
  function upd(){var p=num(pr.value),c=num(co.value);
    if(unit&&unit.value==='btc'){out.textContent='\u2014 (price in BTC)';return}
    if(p===null||c===null||p<=0){out.textContent='\u2014';return}
    var profit=p-c;out.textContent=profit.toFixed(2)+' profit \u00b7 '+(Math.round(profit/p*1000)/10)+'%';
  }
  pr.addEventListener('input',upd);co.addEventListener('input',upd);if(unit)unit.addEventListener('change',function(){pr.placeholder=unit.value==='btc'?'0.0042':'59.00';upd()});
})();

// ── Forms that need the password: once something changes, say so at the top (the box is at the bottom) ──
(function(){
  var boxes=document.querySelectorAll('[data-confirm-box]');
  if(!boxes.length)return;
  // Like the save bar, the notice takes the place of the search field in the top bar.
  var top=document.querySelector('.adm-top');
  var note=document.createElement('div');
  note.className='pw-notice';note.hidden=true;note.setAttribute('role','status');
  var txt=document.createElement('span');txt.textContent='Confirm with your password at the bottom to save';
  var go=document.createElement('button');go.type='button';go.className='btn btn-primary';go.textContent='Go to password';
  note.appendChild(txt);note.appendChild(go);
  if(top){top.appendChild(note);note.classList.add('in-top')}else document.body.appendChild(note);
  function show(on){note.hidden=!on;if(top)top.classList.toggle('is-dirty',on||!!top.querySelector('.ctx-save:not([hidden])'))}
  var target=null;
  go.addEventListener('click',function(){if(!target)return;target.scrollIntoView({block:'center',behavior:'smooth'});target.focus({preventScroll:true})});
  boxes.forEach(function(box){
    var form=box.closest('form'),pw=box.querySelector('input[name=current]');
    if(!form||!pw||!pw.required)return;
    form.addEventListener('input',function(e){
      if(e.target===pw){if(pw.value)show(false);return}
      if(!pw.value){target=pw;show(true)}
    });
    form.addEventListener('submit',function(){show(false)});
  });
})();
// A long import continues by itself: <form data-autosubmit> sends itself once the page is shown (its button works without this).
(function(){var f=document.querySelector('form[data-autosubmit]');if(f&&f.requestSubmit)setTimeout(function(){f.requestSubmit()},400)})();
// A field that belongs to one choice of a select shows only with that choice: data-when="<select id>" data-when-value="…"
// (several choices with a space between them).
document.querySelectorAll('[data-when]').forEach(function(box){
  var sel=document.getElementById(box.getAttribute('data-when'));if(!sel)return;
  function upd(){box.hidden=box.getAttribute('data-when-value').split(' ').indexOf(sel.value)<0;if(box.tagName==='OPTGROUP')box.disabled=box.hidden}
  sel.addEventListener('change',upd);upd();
});
