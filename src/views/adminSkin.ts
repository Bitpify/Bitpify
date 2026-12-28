// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * The admin's look, layered on top of the base stylesheet (css.ts) in the admin stylesheet only. The base
 * stylesheet is also the start of the storefront's, so its tokens stay as they are and nothing here can reach a
 * shop's pages.
 *
 * The layout: a full-height dark frame holds the side menu (logo, search, sections, settings and the store), and
 * every page sits on a white panel with rounded corners, set a few pixels in from the window. Buttons are
 * near-black and white; Bitcoin orange marks the active section, counts, charts and keyboard focus.
 */
export const ADMIN_SKIN = /* css */ `
:root{
  --frame:#0c0c0c;--frame-2:#1d1d1d;--frame-3:#2a2a2a;--frame-text:#e3e3e3;--frame-muted:#a3a3a3;
  --bg:#ffffff;--bg-2:#ffffff;--surface:#ffffff;--surface-2:#f6f6f6;--surface-3:#ebebeb;
  --border:#e5e5e5;--border-2:#d1d1d1;--field:#8a8a8a;--text:#1a1a1a;--text-2:#575757;--text-3:#707070;
  --accent:#f7931a;--accent-2:#e7850c;--accent-ink:#1b0f00;--accent-soft:#fff1de;--accent-line:#f9c27e;--accent-text:#9a4a00;
  --ok:#0b7a4b;--ok-soft:#dff5e8;--warn:#7a5000;--warn-soft:#fff1c9;--bad:#b3261e;--bad-soft:#fde7e5;--info:#1c4fa0;--info-soft:#e3edff;
  --ink:#1a1a1a;--ink-2:#000;
  --r:14px;--r-sm:9px;--panel-r:16px;--gap:6px;
  --shadow:0 1px 2px rgba(26,26,26,.05);
  --font:-apple-system,BlinkMacSystemFont,"Segoe UI Variable Text","Segoe UI",Inter,Roboto,"Helvetica Neue",Arial,sans-serif;
  color-scheme:light;
}
html,body{background:var(--frame);color:var(--text);font-size:13.5px;letter-spacing:-.006em}
a{color:var(--accent-text)}a:hover{color:#7a3a00}
h1{font-size:20px;font-weight:650;letter-spacing:-.018em}h2{font-size:14.5px;font-weight:620}
::selection{background:var(--accent-soft);color:var(--text)}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}

/* ── frame and panel ───────────────────────────────────── */
.adm{min-height:100vh;background:var(--frame);display:grid;grid-template-columns:236px minmax(0,1fr);grid-template-rows:auto 1fr;
  grid-template-areas:"side top" "side main";padding:0 var(--gap) var(--gap) 0}
.adm-top{grid-area:top;position:sticky;top:0;z-index:20;display:block;padding:var(--gap) 0 0;background:var(--frame);border:0;gap:0}
.adm-bar{display:flex;align-items:center;gap:12px;height:52px;padding:0 12px 0 20px;background:var(--bg);border-radius:var(--panel-r) var(--panel-r) 0 0;border-bottom:1px solid var(--border)}
.adm-top .ctx-save.in-top,.adm-top .pw-notice.in-top{top:calc(50% + var(--gap) / 2)}
.adm-main{grid-area:main;background:var(--bg);border-radius:0 0 var(--panel-r) var(--panel-r);padding:24px 28px 64px}
.adm-bar .right{display:flex;align-items:center;gap:6px}
.adm-bar .btn-plain{color:var(--text-2)}
.avatar{width:30px;height:30px;border-radius:50%;background:var(--surface-3);color:var(--text);font-size:11.5px;font-weight:700}
.avatar:hover{background:var(--border-2);color:var(--text)}
.brand-m{display:none}

/* ── side menu, on the dark frame ──────────────────────── */
.adm-side{grid-area:side;position:sticky;top:0;height:100vh;padding:14px 10px 12px;background:var(--frame);border:0;color:var(--frame-text);display:flex;flex-direction:column;overflow-y:auto;scrollbar-color:var(--frame-3) transparent}
.adm-side .bp-brand{padding:0 6px 14px;color:#fff}.adm-side .bp-brand svg{height:28px}
.adm-search{flex:none;max-width:none;margin:0 0 12px;position:relative}
.adm-side .adm-search input{height:34px;padding-left:32px;border:1px solid transparent!important;border-radius:10px;background:var(--frame-2);color:#fff;font-size:13px}
.adm-side .adm-search input::placeholder{color:var(--frame-muted)}
.adm-side .adm-search input:focus{border-color:var(--frame-3)!important;background:#242424;box-shadow:0 0 0 2px var(--accent)}
.adm-search svg{left:10px;top:9px;color:var(--frame-muted)}
.nav a{position:relative;gap:9px;height:30px;padding:0 8px;margin-bottom:2px;border-radius:9px;color:var(--frame-text);font-size:13.5px;font-weight:550}
.nav a svg{width:17px;height:17px;color:var(--frame-muted)}
.nav a:hover{background:var(--frame-2);color:#fff}
.nav a.on{background:var(--frame-3);color:#fff}
.nav a.on svg{color:var(--accent)}
.nav a.on::before{content:"";position:absolute;left:-10px;top:7px;bottom:7px;width:3px;border-radius:0 3px 3px 0;background:var(--accent)}
.nav a.nav-sub{padding-left:34px;color:var(--frame-muted);font-weight:500;font-size:13px}
.nav a.nav-sub:hover{color:#fff}.nav a.nav-sub.on{background:transparent;color:#fff;font-weight:600}.nav a.nav-sub.on::before{display:none}
.nav .count{background:var(--accent);color:var(--accent-ink);font-size:11px;padding:0 7px;line-height:18px}
.nav-sep{text-transform:none;letter-spacing:0;font-size:12.5px;font-weight:550;color:var(--frame-muted);padding:16px 8px 6px}
.side-foot{margin-top:auto;padding-top:12px}
.side-foot form{margin:0}
.side-foot .btn-plain{height:30px;padding:0 8px;gap:9px;justify-content:flex-start;color:var(--frame-text);font-weight:550;border-radius:9px}
.side-foot .btn-plain:hover{background:var(--frame-2);color:#fff}
.side-foot .btn-plain svg{color:var(--frame-muted)}
.store-chip{display:flex;width:100%;max-width:none;height:34px;margin:6px 0 0;padding:0 8px;border-radius:9px;background:transparent;color:var(--frame-text)}
.store-chip:hover{background:var(--frame-2);color:#fff}
.store-chip-dot{background:var(--accent);color:var(--accent-ink);border-radius:6px}
.powered-by{margin:12px 8px 0;padding-top:12px;border-top:1px solid var(--frame-2);color:var(--frame-muted)}
.powered-by strong{color:var(--accent)}

/* ── page structure ────────────────────────────────────── */
.page-h{margin-bottom:20px}
.page-h .back{border:0;background:var(--surface-2);color:var(--text)}.page-h .back:hover{background:var(--surface-3)}
.card{background:var(--surface);border:1px solid var(--border);border-radius:var(--r);box-shadow:var(--shadow);padding:16px 18px}
.card-flush{padding:0}
.card-flush .card-h{padding:14px 18px 0}
.card-h h2{font-size:14.5px}
.card-section{border-color:var(--border)}
.empty{color:var(--text-2)}
hr{border-top-color:var(--border)}

/* ── controls ──────────────────────────────────────────── */
.btn{height:32px;padding:0 12px;border:0;border-radius:10px;background:var(--surface);color:var(--text);font:600 13px var(--font);
  box-shadow:inset 0 0 0 1px var(--border-2),0 1px 0 rgba(26,26,26,.06);transition:background .12s,box-shadow .12s}
.btn:hover{background:var(--surface-2);color:var(--text)}
.btn:active{background:var(--surface-3);box-shadow:inset 0 0 0 1px var(--border-2),inset 0 1px 2px rgba(26,26,26,.12)}
.btn-primary{background:var(--ink);color:#fff;box-shadow:inset 0 1px 0 rgba(255,255,255,.18),0 1px 0 rgba(0,0,0,.25)}
.btn-primary:hover{background:var(--ink-2);color:#fff}
.btn-primary:active{background:#333;box-shadow:inset 0 1px 2px rgba(0,0,0,.45)}
.btn-critical,.btn-danger{background:var(--surface);color:var(--bad);box-shadow:inset 0 0 0 1px #e7a8a3}
.btn-critical:hover,.btn-danger:hover{background:var(--bad-soft);color:var(--bad)}
dialog .btn-danger,.modal-actions .btn-danger{background:var(--bad);color:#fff;box-shadow:none}
.btn-plain{background:none;box-shadow:none;color:var(--text-2)}
.btn-plain:hover{background:var(--surface-2);color:var(--text)}
.btn-lg{height:40px;padding:0 18px;font-size:14px}
.btn-sm{height:28px;padding:0 10px;font-size:12.5px;border-radius:8px}
input:not([type]),input[type=text],input[type=email],input[type=password],input[type=number],input[type=tel],input[type=search],input[type=url],input[type=datetime-local],input[type=date],select,textarea{
  height:34px;border-radius:var(--r-sm);background:var(--bg-2);color:var(--text)}
input:not([type=checkbox]):not([type=radio]):not([type=file]),select,textarea{border-color:var(--field)}
input:hover:not(:focus):not([type=checkbox]):not([type=radio]):not([type=file]),select:hover:not(:focus),textarea:hover:not(:focus){border-color:#5c5c5c}
input:focus,select:focus,textarea:focus{border-color:var(--ink);box-shadow:0 0 0 2px var(--accent)}
.adm-side .adm-search input:hover:not(:focus){border-color:transparent!important}
.field label,.lbl{color:var(--text);font-weight:550}
.hint{color:var(--text-3)}
.adm-main .field-error{color:var(--bad)}
.choice-list,.plan-list{border-color:var(--border)}.choice+.choice{border-color:var(--border)}
.choice:has(input:checked){background:var(--accent-soft)}

/* ── badges, notices, toasts ───────────────────────────── */
.badge{height:22px;padding:0 8px;border-radius:8px;font-weight:550;background:var(--surface-3);color:#3d3d3d}
.b-ok{background:var(--ok-soft);color:var(--ok)}.b-warn{background:var(--warn-soft);color:var(--warn)}
.b-bad{background:var(--bad-soft);color:var(--bad)}.b-info{background:var(--info-soft);color:var(--info)}
.b-accent{background:var(--accent-soft);color:var(--accent-text)}
.flash-ok{background:var(--ok-soft);border-color:#a7dfc0;color:var(--ok)}
.flash-err{background:var(--bad-soft);border-color:#efb3ad;color:var(--bad)}
.notice{border-radius:12px}
.notice-warn{background:var(--warn-soft);border-color:#ecd17f;color:#4d3300}
.notice-err{background:var(--bad-soft);border-color:#efb3ad;color:#7d1a14}
.notice-info{background:var(--info-soft);border-color:#a9c4f2;color:#163d7a}
.notice-ok{background:var(--ok-soft);border-color:#a7dfc0;color:#0a5634}
.notice .toast-x:hover{background:rgba(0,0,0,.06)}
.banner{box-shadow:none}
@media (max-width:480px){.lines .line{flex-wrap:wrap}.lines .line>.flex-1{flex:1 1 180px}}
.toast-pop{background:var(--ink);color:#fff;box-shadow:0 8px 24px rgba(0,0,0,.2)}
.confirm-box,.confirm-danger{background:var(--bad-soft);border-color:#efb3ad}
.chip{background:var(--surface-2);border-color:var(--border-2)}
.chip-x:hover,.chip-x:focus-visible{background:rgba(0,0,0,.07)}

/* ── tables, lists, tabs ───────────────────────────────── */
table.tbl{font-size:13.5px}
.tbl th{background:var(--surface-2);color:var(--text-2);font-weight:550;font-size:12.5px;border-bottom:1px solid var(--border);padding:9px 14px}
.tbl td{border-bottom:1px solid #efefef;padding:10px 14px}
.tbl tr.click:hover td{background:#fafafa}
.tbl a.strong{color:var(--text)}
.tabs{border-color:var(--border)}
.tabs a{color:var(--text-2);border-radius:8px 8px 0 0}
.tabs a:hover{background:var(--surface-2);color:var(--text)}
.tabs a.on{color:var(--text);border-bottom-color:var(--ink)}
.tabs .tab-n{background:var(--surface-3);color:var(--text-2)}
.seg{background:var(--surface-2);border-color:transparent;border-radius:10px}
.seg a{color:var(--text-2);border-radius:8px}
.seg a.on{background:var(--surface);color:var(--text);box-shadow:0 0 0 1px var(--border-2),0 1px 0 rgba(26,26,26,.06)}
.toolbar{border-color:var(--border)}
.thumb{background:var(--surface-2);border-color:var(--border)}
.code-box{background:var(--surface-2)}
.imgs .im label{color:#fff}
.tl-item::before{background:var(--surface-3);border-color:var(--bg)}

/* ── home ──────────────────────────────────────────────── */
.dash-metric{border-top:3px solid transparent}
.dash-metric:hover{background:#fafafa}
.dash-metric.on{background:#fafafa;border-top-color:var(--accent)}
.dash-val{font-weight:650;letter-spacing:-.02em}
.dash-task{border-radius:10px;box-shadow:var(--shadow)}
.dash-task:hover{background:var(--surface-2);border-color:var(--border-2)}
.setup{margin:4px 0 28px}
.setup-head{position:relative;justify-content:center;margin:12px 0 22px;text-align:center}
.setup-head h2{font-size:28px;font-weight:620;letter-spacing:-.03em;line-height:1.15}
.setup-head form{position:absolute;right:0;top:50%;transform:translateY(-50%)}
.setup-grid{gap:14px}
.setup-card{padding:6px 6px 16px;gap:0;border-radius:18px}
.setup-card .setup-ico{width:100%;height:116px;padding:26px 0;margin:0 0 12px;border-radius:13px;background:linear-gradient(160deg,#fafafa,#efefef);color:var(--accent);stroke-width:1.6}
.setup-card h3,.setup-card p,.setup-card .btn{margin-left:12px;margin-right:12px}
.setup-card h3{margin-top:0;margin-bottom:4px;font-size:15px;font-weight:600}
.setup-card p{margin-bottom:16px;color:var(--text-2)}
.setup-card .btn{height:30px;border-radius:999px;padding:0 13px}

/* ── overlays ──────────────────────────────────────────── */
dialog.modal{background:var(--surface);border:0;border-radius:16px;box-shadow:0 24px 64px rgba(0,0,0,.28),0 0 0 1px rgba(0,0,0,.06)}
dialog.modal::backdrop{background:rgba(12,12,12,.45)}
.picker-list,.picker-row{border-color:var(--border)}
.ctx-save{background:var(--surface);border-color:var(--border);box-shadow:0 6px 24px rgba(0,0,0,.12)}
.ctx-save.in-top,.pw-notice.in-top{background:var(--ink);color:#fff;border:0;border-radius:12px;box-shadow:0 4px 16px rgba(0,0,0,.18)}
.ctx-save.in-top .btn,.pw-notice.in-top .btn{background:#363636;color:#fff;box-shadow:none}
.ctx-save.in-top .btn:hover,.pw-notice.in-top .btn:hover{background:#474747}
.ctx-save.in-top .btn-primary,.pw-notice.in-top .btn-primary{background:#fff;color:var(--ink)}
.ctx-save.in-top .btn-primary:hover,.pw-notice.in-top .btn-primary:hover{background:#ececec}
.ctx-save.in-top .btn.is-loading::after{border-color:rgba(0,0,0,.25);border-top-color:#000}
.pw-notice:not(.in-top){background:var(--surface);border-color:var(--border-2)}
.save-bar{background:linear-gradient(transparent,var(--bg) 30%)}

/* ── sign-in pages, on the dark frame ──────────────────── */
.auth-wrap{background:radial-gradient(700px 360px at 50% -8%,rgba(247,147,26,.16),transparent),var(--frame)}
.auth-logo{display:flex;justify-content:center;margin:0 0 18px;color:#fff}.auth-logo svg{height:40px;width:auto}
.auth-card{background:var(--surface);border-radius:18px;padding:26px 24px;box-shadow:0 24px 64px rgba(0,0,0,.45)}
.auth-card .card{border:0;box-shadow:none;padding:0}
.auth-wrap .powered-by{border:0;justify-content:center}

/* ── phones and small windows ──────────────────────────── */
@media (max-width:900px){
  .adm{grid-template-columns:minmax(0,1fr);grid-template-areas:"top" "main";padding:0;background:var(--bg)}
  .adm-top{padding:0;background:var(--bg)}
  .adm-bar{border-radius:0;padding:0 10px}
  .adm-main{border-radius:0;padding:16px}
  .adm-side{position:fixed;left:0;top:0;width:264px;height:100vh;z-index:30;transform:translateX(-100%);transition:transform .2s}
  .adm.nav-open .adm-side{transform:none;box-shadow:8px 0 32px rgba(0,0,0,.3)}
  .adm-search{display:block}
  .brand-m{display:flex;align-items:center}.brand-m svg{width:28px;height:28px}
  .adm-bar .btn-plain .lbl-wide{display:none}
  .setup-head{justify-content:space-between;text-align:left}.setup-head h2{font-size:22px}.setup-head form{position:static;transform:none}
}
@media (prefers-reduced-motion:reduce){.adm-side{transition:none}}
`;
