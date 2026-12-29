// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

export const CSS = /* css */ `
:root{
  --bg:#0a0a0b;--bg-2:#0f0f11;--surface:#151518;--surface-2:#1b1b1f;--surface-3:#232329;
  --border:#26262d;--border-2:#34343c;--text:#ededf1;--text-2:#a6a6b1;--text-3:#8b8b97;
  --accent:#f7931a;--accent-2:#ffaa45;--accent-ink:#1b0f00;--accent-soft:rgba(247,147,26,.12);--accent-line:rgba(247,147,26,.35);
  --ok:#3ddc97;--ok-soft:rgba(61,220,151,.12);--warn:#f5c451;--warn-soft:rgba(245,196,81,.13);
  --bad:#ff6b6b;--bad-soft:rgba(255,107,107,.13);--info:#6cb4ff;--info-soft:rgba(108,180,255,.12);
  --r:12px;--r-sm:8px;--shadow:0 1px 0 rgba(255,255,255,.03) inset,0 8px 24px rgba(0,0,0,.35);
  --font:ui-sans-serif,-apple-system,"Segoe UI",Inter,Roboto,"Helvetica Neue",Arial,sans-serif;
  --mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
  color-scheme:dark;
}
*{box-sizing:border-box}
html,body{margin:0;background:var(--bg);color:var(--text);font:14px/1.5 var(--font);-webkit-font-smoothing:antialiased}
a{color:var(--accent);text-decoration:none}a:hover{color:var(--accent-2)}
h1,h2,h3{margin:0;font-weight:650;letter-spacing:-.01em}
h1{font-size:22px}h2{font-size:15px}h3{font-size:14px}
p{margin:0 0 10px}
small,.muted{color:var(--text-2)}.subtle{color:var(--text-3)}
.mono{font-family:var(--mono);font-size:12.5px}
hr{border:0;border-top:1px solid var(--border);margin:14px 0}
img{max-width:100%;display:block}
svg{width:18px;height:18px;flex:none}
::selection{background:var(--accent);color:var(--accent-ink)}

/* ── controls ─────────────────────────────────────────── */
.btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:36px;padding:0 14px;border-radius:var(--r-sm);
  border:1px solid var(--border-2);background:var(--surface-2);color:var(--text);font:600 13px var(--font);cursor:pointer;white-space:nowrap;
  box-shadow:0 1px 0 rgba(255,255,255,.04) inset;transition:background .12s,border-color .12s}
.btn:hover{background:var(--surface-3);color:var(--text)}
.btn-primary{background:var(--accent);border-color:var(--accent);color:var(--accent-ink)}
.btn-primary:hover{background:var(--accent-2);border-color:var(--accent-2);color:var(--accent-ink)}
.btn-critical{background:transparent;border-color:rgba(255,107,107,.45);color:var(--bad)}
.btn-critical:hover{background:var(--bad-soft);color:var(--bad)}
.btn-plain{background:none;border-color:transparent;box-shadow:none;color:var(--text-2)}
.btn-plain:hover{background:var(--surface-2);color:var(--text)}
.btn-lg{height:44px;padding:0 20px;font-size:14px}
.btn-block{width:100%}
.btn svg{width:16px;height:16px}
.btn[disabled]{opacity:.5;cursor:not-allowed}
form.inline{display:inline}
.hstack>form.inline,.actions>form.inline{display:flex;margin:0}

.field{display:flex;flex-direction:column;gap:6px;margin-bottom:14px}.field[hidden]{display:none}
.field label,.lbl{font-size:13px;color:var(--text-2);font-weight:500}
.hint{font-size:12px;color:var(--text-3)}
input:not([type]),input[type=text],input[type=email],input[type=password],input[type=number],input[type=tel],input[type=search],input[type=url],input[type=datetime-local],input[type=date],select,textarea{
  width:100%;height:36px;padding:0 11px;border-radius:var(--r-sm);border:1px solid var(--border-2);background:var(--bg-2);color:var(--text);
  font:14px var(--font);outline:none;transition:border-color .12s,box-shadow .12s}
textarea{height:auto;min-height:96px;padding:9px 11px;resize:vertical;line-height:1.5}
select[multiple]{height:auto;min-height:92px;padding:4px}select[multiple] option{padding:4px 8px;border-radius:6px}
input:not([type=checkbox]):not([type=radio]):not([type=file]),select,textarea{border-color:#62626e}
input:focus,select:focus,textarea:focus{border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-soft)}
input::placeholder,textarea::placeholder{color:var(--text-3)}
input[type=checkbox],input[type=radio]{accent-color:var(--accent);width:16px;height:16px;margin:0}
input[type=file]{color:var(--text-2);font-size:13px}
.perm-grid{border:0;margin:0 0 12px;padding:0;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px 18px}.perm-grid legend{font-weight:600;margin-bottom:8px;padding:0}.perm-grid .hint{font-weight:400}.perm-grid>p{grid-column:1/-1}@media(max-width:700px){.perm-grid{grid-template-columns:1fr}}.check{display:flex;align-items:flex-start;gap:9px;cursor:pointer;color:var(--text);font-size:14px}
.check input{margin-top:2px}
.row{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.catalog-items input{min-width:76px;width:90px}.po-items input{min-width:76px}.po-items td:first-child{min-width:170px}.person-row{padding:10px 0;border-bottom:1px solid var(--border);gap:12px;flex-wrap:wrap}.addr-row{padding:10px 0;border-bottom:1px solid var(--border)}.person-row+.card-section,.addr-row+.card-section{border-top:0}
.row3{display:grid;grid-template-columns:repeat(3,1fr);gap:12px}
[data-when][hidden]{display:none!important}
.rb-filters{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:4px 16px}.rb-filters select[name^=n_]{width:auto;margin-bottom:6px}
.stack{display:flex;flex-direction:column;gap:16px}
.hstack{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.spread{display:flex;align-items:center;justify-content:space-between;gap:12px}
.right{margin-left:auto}

.card{background:var(--surface);border:1px solid var(--border);border-radius:var(--r);padding:16px;box-shadow:var(--shadow)}
.card + .card{margin-top:16px}
.stats > .card,.addr-grid > .card,.cols > .card,.grid > .card{margin-top:0}
.card-h{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:12px}
.card-flush{padding:0;overflow-x:auto}
.card-flush .card-h{padding:14px 16px 0}
.card-section{border-top:1px solid var(--border);padding-top:14px;margin-top:14px}

.badge{display:inline-flex;align-items:center;gap:6px;height:22px;padding:0 9px;border-radius:999px;font-size:12px;font-weight:600;
  background:var(--surface-3);color:var(--text-2);white-space:nowrap}
.badge::before{content:"";width:6px;height:6px;border-radius:50%;background:currentColor;opacity:.9}
.badge.plain::before{display:none}
.b-ok{background:var(--ok-soft);color:var(--ok)}.b-warn{background:var(--warn-soft);color:var(--warn)}
body.shop .b-ok,body.shop .stock-badge.in{color:color-mix(in srgb,var(--ok) 45%,var(--text))}body.shop .b-warn,body.shop .stock-badge.unknown{color:color-mix(in srgb,var(--warn) 45%,var(--text))}
.b-bad{background:var(--bad-soft);color:var(--bad)}.b-info{background:var(--info-soft);color:var(--info)}body.shop .b-bad{color:color-mix(in srgb,var(--bad) 45%,var(--text))}body.shop .b-info{color:color-mix(in srgb,var(--info) 45%,var(--text))}
.b-accent{background:var(--accent-soft);color:var(--accent)}
/* utilities: 4px-grid spacing, replace repeated inline styles */
.mb-12{margin-bottom:12px!important}.mt-0{margin-top:0!important}.fs-12{font-size:12px!important}.mb-8{margin-bottom:8px!important}.m-0{margin:0!important}.fw-6{font-weight:600!important}.ml-8{margin-left:8px!important}.pagination{display:flex;align-items:center;justify-content:center;gap:8px;flex-wrap:wrap;margin-top:28px}.pagination ul{display:flex;gap:6px;list-style:none;margin:0;padding:0;flex-wrap:wrap;justify-content:center}.pagination .gap{padding:0 4px;color:var(--muted,#888)}.pagination .is-off{opacity:.4;pointer-events:none}.parcel{border:0;padding:0;margin:0}.parcel-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:6px 0}.parcel-row input{width:80px}.addon-row:not([hidden]){display:grid;gap:10px;margin:0 0 14px;padding:12px;border:1px solid var(--border);border-radius:8px}.addon-row .field{margin:0}.addon-sets{display:grid;gap:6px;flex:0 1 300px}.addon-edit{border:0;border-top:1px solid var(--border);padding:14px 0 4px;margin:14px 0 0;min-width:0}.addon-edit .hstack{flex-wrap:wrap;gap:16px;margin-bottom:10px}.parcel-line{padding:6px 0;border-bottom:1px solid var(--border)}.parcel-line:last-of-type{border-bottom:0}.mt-16{margin-top:16px!important}.mt-8{margin-top:8px!important}.flex-1{flex:1!important}.mt-12{margin-top:12px!important}.mb-4{margin-bottom:4px!important}

.flash{padding:11px 14px;border-radius:var(--r-sm);margin-bottom:16px;font-size:14px;border:1px solid}
.flash-ok{background:var(--ok-soft);border-color:rgba(61,220,151,.3);color:#b9f5dc;color:color-mix(in srgb,var(--ok) 35%,var(--text))}
.key-group{border:0;border-top:1px solid var(--border);margin:14px 0 0;padding:12px 0 0;min-width:0}.key-group legend{padding:0 8px 0 0;float:left;width:100%;margin-bottom:4px}
.confirm-box{margin-top:16px;padding:16px;border:1px solid rgba(255,107,107,.45);border-radius:12px;background:var(--bad-soft)}.confirm-box h3{margin:0;font-size:14px;font-weight:600;color:var(--bad)}.confirm-box>.hint{margin:4px 0 12px}.confirm-box .field{max-width:360px}
.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
.field input[type=number]{max-width:220px}
.choice-list{border:1px solid var(--border);border-radius:10px;margin:0;padding:0;overflow:hidden}.choice{display:flex;gap:12px;align-items:flex-start;padding:12px 14px;cursor:pointer}.choice+.choice{border-top:1px solid var(--border)}.choice:has(input:checked){background:var(--accent-soft)}.choice input{margin-top:3px}.choice .hint{display:block;margin-top:2px}
.card-f{display:flex;justify-content:flex-end;gap:8px;margin-top:16px}
.tax-add{display:flex;gap:12px;align-items:flex-end;flex-wrap:wrap;padding:14px 16px;border-top:1px solid var(--border)}.tax-add .field{margin:0}.tax-add .field:first-child{flex:1;min-width:200px}
.pw-notice{display:flex;gap:12px;align-items:center;padding:0 4px 0 12px;font-size:13px;font-weight:600}
.pw-notice::before{content:"";flex:none;width:8px;height:8px;border-radius:50%;background:var(--bad)}
.pw-notice span{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pw-notice[hidden]{display:none}
.pw-notice.in-top{position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);width:min(520px,calc(100% - 140px));height:38px;border:1px solid var(--border-2);border-radius:10px;background:#1c1c1c;animation:ctx-fade .15s ease-out}
.pw-notice:not(.in-top){position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:60;height:40px;border:1px solid var(--border-2);border-radius:10px;background:var(--card,#1c1c1c)}
.pw-notice .btn{height:28px;padding:0 12px;font-size:13px;flex:none}
.confirm-danger{border-color:rgba(255,107,107,.45);background:linear-gradient(0deg,var(--bad-soft),var(--bad-soft)),var(--card,transparent)}.confirm-danger h3{color:var(--bad)}
.setup-steps{padding-left:20px;margin:0 0 16px}.setup-steps>li{margin:0 0 14px}
.qr-box{width:200px;max-width:100%;margin:10px 0;border-radius:8px;overflow:hidden;background:#fff}.qr-box svg{display:block;width:100%;height:auto}
.qr-key{letter-spacing:.06em;font-size:15px;word-break:break-all;margin:4px 0 0}
.recovery-codes{columns:2;column-gap:32px;font-size:16px;line-height:2;padding-left:24px;margin:12px 0}
.inline-form .row{margin-bottom:6px}
.perm-level{display:flex;flex-direction:column;gap:6px;font-size:14px}.perm-level select{max-width:200px}
.flash-err{background:var(--bad-soft);border-color:rgba(255,107,107,.35);color:#ffc9c9;color:color-mix(in srgb,var(--bad) 35%,var(--text))}
.banner{padding:12px 14px;border-radius:var(--r-sm);border:1px solid var(--accent-line);background:var(--accent-soft);color:#ffd9a8;margin-bottom:16px;font-size:14px}

table.tbl{width:100%;border-collapse:collapse;font-size:13.5px}
.tbl th{text-align:left;font-weight:600;color:var(--text-2);font-size:12.5px;padding:10px 14px;background:var(--surface-2);border-bottom:1px solid var(--border);white-space:nowrap}
.tbl td{padding:11px 14px;border-bottom:1px solid var(--border);vertical-align:middle}
.tbl tr:last-child td{border-bottom:0}
.tbl tr.click{cursor:pointer}.tbl tr.click:hover td{background:var(--surface-2)}
.tbl td.nowrap{white-space:nowrap}
.badge-stack{display:flex;flex-direction:column;align-items:flex-start;gap:4px}
.amt{display:inline-flex;flex-direction:column;align-items:flex-start;line-height:1.25;text-align:left;vertical-align:top}.amt-btc{font-variant-numeric:tabular-nums;white-space:nowrap}.amt-fiat{font-size:11px;font-weight:400;color:var(--text-3);font-variant-numeric:tabular-nums;white-space:nowrap}
.tbl .num{text-align:right;font-variant-numeric:tabular-nums}
.tbl a.strong{color:var(--text);font-weight:600}
.empty{padding:40px 16px;text-align:center;color:var(--text-2)}
.btn-danger{color:var(--bad);border-color:rgba(255,107,107,.35)}.btn-danger:hover{background:var(--bad-soft);color:var(--bad)}
.margin-out{display:flex;align-items:center;min-height:40px;font-variant-numeric:tabular-nums;color:var(--text)}.label{font-weight:600;font-size:14px}
.md-bar{display:flex;flex-wrap:wrap;gap:4px;padding:4px;border:1px solid var(--border);border-bottom:0;border-radius:var(--r-sm) var(--r-sm) 0 0;background:var(--surface-2)}
.md-bar[hidden]{display:none}.md-bar .btn{height:30px;padding:0 10px;font-size:13px}.md-bar + textarea{border-top-left-radius:0;border-top-right-radius:0}
.dropzone{position:relative;display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:10px 12px;padding:26px 16px;border:1.5px dashed var(--border-strong,var(--border));border-radius:var(--r-sm);background:var(--surface-2);text-align:center}
.dropzone.drag{border-color:var(--accent);background:var(--surface-3)}
.dz-input{position:absolute;width:1px;height:1px;opacity:0;overflow:hidden}.dz-input:focus-visible + label{outline:2px solid var(--accent);outline-offset:2px}
.dz-list{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:8px;width:100%;justify-content:center}.dz-list:empty{display:none}
.dz-list li{display:flex;flex-direction:column;align-items:center;gap:4px;width:84px;font-size:11px;color:var(--text-2);overflow:hidden}.dz-list img{width:84px;height:84px;object-fit:contain;border:1px solid var(--border);border-radius:var(--r-sm);background:var(--surface-3)}
.serp{padding:12px 14px;margin-bottom:14px;border:1px solid var(--border);border-radius:var(--r-sm);background:var(--surface-2);overflow:hidden}
.serp-url{font-size:12px;color:var(--text-2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.serp-title{font-size:18px;color:var(--accent);margin:2px 0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.serp-desc{font-size:13px;color:var(--text-2);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.coll-pick{border:0;margin:0 0 14px;padding:0}.coll-pick legend{padding:0;margin-bottom:6px;font-weight:600}
.coll-list{max-height:180px;overflow:auto;display:flex;flex-direction:column;gap:8px;padding:10px;border:1px solid var(--border);border-radius:var(--r-sm);background:var(--surface-2)}.coll-filter{margin-bottom:8px}
.media-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(110px,1fr));gap:10px}
.media-item{margin:0;border:1px solid var(--border);border-radius:var(--r-sm);overflow:hidden;background:var(--surface-2)}
.media-item img{display:block;width:100%;aspect-ratio:1/1;object-fit:contain;background:var(--surface-3)}
.media-item figcaption{display:flex;align-items:center;justify-content:space-between;gap:4px;padding:4px 6px;min-height:36px}
.media-item .btn{height:28px;padding:0 8px;font-size:12px}
.empty b{display:block;color:var(--text);font-size:15px;margin-bottom:4px}

.tabs{display:flex;gap:2px;padding:8px 8px 0;border-bottom:1px solid var(--border);overflow-x:auto}
.tabs a{padding:8px 12px;border-radius:8px 8px 0 0;color:var(--text-2);font-weight:550;font-size:13px;white-space:nowrap;border-bottom:2px solid transparent}
.seg{display:inline-flex;gap:2px;padding:3px;border:1px solid var(--border);border-radius:10px;background:var(--surface);flex-wrap:wrap}
.seg a{padding:5px 10px;border-radius:7px;font-size:12.5px;font-weight:550;color:var(--text-2)}
.seg a:hover{color:var(--text)}.seg a.on{background:var(--surface-3,#26262b);color:var(--text)}
.dash .card{margin-top:0}
.dash-card{padding:0;overflow:hidden;margin-bottom:12px;container-type:inline-size}
.dash-metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));border-bottom:1px solid var(--border)}
.dash-metric{display:flex;flex-direction:column;gap:4px;min-width:0;padding:14px 16px;color:var(--text);border-right:1px solid var(--border);border-top:3px solid transparent}
.dash-metric:last-child{border-right:0}.dash-metric:hover{background:var(--surface-2)}
.dash-metric.on{border-top-color:var(--accent);background:var(--surface-2)}
.dash-lbl{font-size:12.5px;color:var(--text-2);font-weight:550}
.dash-val{font-size:22px;font-weight:700;font-variant-numeric:tabular-nums}
.dash-val .amt-btc{white-space:normal}
@container (max-width:819px){.dash-metrics{grid-template-columns:repeat(auto-fit,minmax(40%,1fr))}.dash-metric:nth-child(even){border-right:0}.dash-metric:nth-child(n+3){box-shadow:0 -1px var(--border)}.dash-val{font-size:clamp(15px,4.6cqw,22px)}}
.dash-ch{font-size:12px;color:var(--text-2)}.dash-ch.up{color:var(--ok)}.dash-ch.down{color:var(--bad)}
.dash-chart{margin:0;padding:16px 16px 10px}
.dash-chart svg{display:block;width:100%;height:170px}
.dash-grid{stroke:var(--border);stroke-width:1;vector-effect:non-scaling-stroke}
.dash-line{fill:none;stroke:var(--accent);stroke-width:2;vector-effect:non-scaling-stroke;stroke-linejoin:round}
.dash-axis{display:flex;justify-content:space-between;font-size:11.5px;color:var(--text-3);margin-top:6px}
.dash-tasks{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 16px}
.dash-task{display:inline-flex;align-items:center;gap:8px;padding:8px 12px;border:1px solid var(--border);border-radius:10px;background:var(--surface);color:var(--text);font-size:13.5px}
.dash-task:hover{border-color:var(--border-2);background:var(--surface-2)}
.dash-task svg{width:16px;height:16px;color:var(--text-2)}
.dash-task.done svg{color:var(--ok)}
.setup{margin:0 0 20px}
.setup-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:0 0 10px}
.setup-head h2{margin:0;font-size:17px}
.setup-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}
.setup-card{display:flex;flex-direction:column;align-items:flex-start;gap:6px;padding:16px}
.setup-card h3{margin:6px 0 0;font-size:15px}
.setup-card p{margin:0 0 8px;color:var(--text-2);font-size:13.5px;flex:1}
.setup-ico{color:var(--accent)}
@media(max-width:1000px){.setup-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:640px){.setup-grid{grid-template-columns:1fr}}
.tabs .tab-n{display:inline-block;min-width:18px;padding:0 6px;margin-left:4px;border-radius:9px;background:var(--surface-2);color:var(--text-2);font-size:11.5px;text-align:center}
.tabs a:hover{color:var(--text);background:var(--surface-2)}
.tabs a.on{color:var(--text);border-bottom-color:var(--accent)}
.toolbar{display:flex;gap:8px;padding:10px 12px;border-bottom:1px solid var(--border)}
.toolbar input{height:32px}
.pager{display:flex;justify-content:center;gap:8px;padding:12px}

.thumb{width:40px;height:40px;min-width:40px;max-width:none;aspect-ratio:1/1;object-fit:contain;padding:2px;border-radius:8px;border:1px solid var(--border);background:var(--surface-2);flex:none;display:grid;place-items:center;color:var(--text-3)}
.thumb svg{width:18px;height:18px}

.kv{display:grid;grid-template-columns:auto 1fr;gap:6px 14px;font-size:13.5px}
.kv dt{color:var(--text-2)}.kv dd{margin:0}.kv dd.num{text-align:right}
.dl-item{padding:10px 0;border-top:1px solid var(--border)}.card-h+.dl-item{border-top:0;padding-top:0}.dl-files{margin:6px 0;padding-left:18px}.dl-files li{margin:3px 0}.dl-keys{margin-top:8px}.dl-key{display:block;font-family:var(--mono,ui-monospace,monospace);font-size:13.5px;background:var(--surface-2);border:1px solid var(--border);border-radius:8px;padding:8px 10px;margin:4px 0;word-break:break-all;user-select:all}
.lines .line{display:flex;gap:12px;align-items:center;padding:10px 0;border-bottom:1px solid var(--border)}
.lines .line:last-child{border-bottom:0}
.totals{display:grid;grid-template-columns:1fr auto;gap:6px 0;font-size:14px}
.totals > :nth-child(even){text-align:right;padding-left:16px}
.totals .grand{font-weight:700;font-size:15px;padding-top:6px;border-top:1px solid var(--border)}

.timeline{position:relative;margin-left:6px;padding-left:20px;border-left:2px solid var(--border)}
.tl-item{position:relative;padding:0 0 14px}
.tl-item::before{content:"";position:absolute;left:-26px;top:5px;width:10px;height:10px;border-radius:50%;background:var(--surface-3);border:2px solid var(--bg)}
.tl-item.k-payment::before{background:var(--accent)}.tl-item.k-comment::before{background:var(--info)}
.tl-item.k-fulfillment::before{background:var(--ok)}.tl-item.k-email::before{background:var(--text-3)}
.tl-item .when{font-size:12px;color:var(--text-3)}
.tl-item .msg{white-space:pre-wrap}

/* ── admin shell ───────────────────────────────────────── */
.adm{min-height:100vh;background:linear-gradient(to right,var(--bg-2) 235px,var(--border) 235px,var(--border) 236px,var(--bg) 236px);display:grid;grid-template-columns:236px 1fr;grid-template-rows:56px 1fr;grid-template-areas:"top top" "side main"}
.adm-top{grid-area:top;display:flex;align-items:center;gap:16px;padding:0 16px;background:#000;border-bottom:1px solid var(--border);position:sticky;top:0;z-index:20}
.brand{display:flex;align-items:center;gap:10px;font-weight:800;letter-spacing:.06em;color:var(--text);font-size:14px}
.brand-mark{width:28px;height:28px;border-radius:8px;background:var(--accent);color:var(--accent-ink);display:grid;place-items:center;font-weight:900;font-size:16px}
.brand small{font-weight:500;letter-spacing:0;color:var(--text-3);font-size:12px}
.brand-logo{height:40px;width:auto;max-width:none;flex:none}
.brand-name{white-space:nowrap;font-size:15px;letter-spacing:.02em}
.brand-label{font-weight:600;letter-spacing:.02em;color:var(--text-2);font-size:13px;padding-left:10px;border-left:1px solid var(--border);line-height:20px;white-space:nowrap}
.powered-by{margin:10px 10px 0;font-size:11px;color:var(--text-3);letter-spacing:.02em;display:flex;align-items:center;gap:6px}
.powered-mark{display:inline-flex;width:16px;height:16px}.powered-mark svg{width:16px;height:16px}
.powered-by strong{color:var(--accent);font-weight:700}
.auth-col{width:100%;display:flex;flex-direction:column;align-items:center}
.auth-col .auth-card{width:100%}
.auth-wrap .powered-by{text-align:center;margin-top:18px}
.auth-card .brand-logo{height:48px}
.adm-search{flex:1;max-width:520px;margin:0 auto;position:relative}
.adm-search input{height:34px;padding-left:34px;background:var(--surface);border-color:var(--border)}
.adm-search svg{position:absolute;left:10px;top:9px;width:16px;height:16px;color:var(--text-3)}
.avatar{width:30px;height:30px;border-radius:8px;background:var(--surface-3);display:grid;place-items:center;font-weight:700;font-size:12px;color:var(--accent)}
.adm-side{grid-area:side;background:var(--bg-2);border-right:1px solid var(--border);align-self:start;padding:12px 10px;position:sticky;top:56px;height:calc(100vh - 56px);display:flex;flex-direction:column;overflow-y:auto}
.nav a{display:flex;align-items:center;gap:10px;padding:7px 10px;border-radius:8px;color:var(--text-2);font-weight:550;font-size:13.5px;margin-bottom:1px}
.nav a svg{width:18px;height:18px;flex:none}
.nav a:hover{background:var(--surface-2);color:var(--text)}
.nav a.on{background:var(--surface-3);color:var(--text)}
.nav a.on svg{color:var(--accent)}
.nav a.nav-sub{padding-left:38px;font-size:13px;font-weight:500}
.nav .count{margin-left:auto;font-size:11px;font-weight:700;background:var(--accent);color:var(--accent-ink);border-radius:999px;padding:1px 7px}
.nav-sep{font-size:11px;text-transform:uppercase;letter-spacing:.08em;color:var(--text-3);padding:14px 10px 6px}
.adm-main{grid-area:main;padding:24px 28px 60px;min-width:0}
.page{max-width:1040px;margin:0 auto}
.page-narrow{max-width:760px;margin:0 auto}
.page-h{display:flex;align-items:center;gap:12px;margin-bottom:18px;flex-wrap:wrap}
.page-h .back{width:30px;height:30px;border-radius:8px;display:grid;place-items:center;color:var(--text-2);border:1px solid var(--border)}
.page-h .back:hover{background:var(--surface-2);color:var(--text)}
.page-h .back svg{width:16px;height:16px}
.page-h .actions{margin-left:auto;display:flex;gap:8px}
.cols{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,1fr);gap:16px;align-items:start}
.page-wide{max-width:1240px}
.email-cols{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,440px);gap:16px;align-items:start}
.email-cols>form>.card,.email-cols>div>.card,.email-cols>div>form{margin-bottom:16px}
.btn-sm{height:28px;padding:0 10px;font-size:13px}
.break{word-break:break-all}
.blocks{display:grid;gap:12px}
.block{border:1px solid var(--border);border-radius:10px;padding:12px 14px;margin:0;min-width:0}
.block:target{border-color:var(--accent)}
.block-h{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px}
.block-tools{display:flex;gap:2px}
.block .field:last-child{margin-bottom:0}
.block-add{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:10px;border:1px dashed var(--border-2);border-radius:10px}
.email-preview .inbox-line{display:grid;gap:2px;padding:10px 12px;margin-bottom:12px;border:1px solid var(--border);border-radius:10px;font-size:13px}
.email-preview .inbox-line span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.email-canvas{background:#fff;color:#18181b;border-radius:10px;padding:20px;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;overflow:hidden}
.email-canvas a{color:#c2410c}
.email-canvas .email-bar{margin:-20px -20px 18px;padding:14px 18px;background:#0b0b0c;color:#f7931a;font-weight:800;letter-spacing:.08em;font-size:14px}.email-canvas .email-bar img{display:block;width:130px;max-width:60%;height:auto}
.email-canvas.email-dark{background:#0f0f10;color:#e4e4e7;border:1px solid #262628}.email-canvas.email-dark td{color:#e4e4e7}.email-canvas.email-dark a{color:#f7931a}
.tpl-grid>.card{margin:0}
.email-canvas td{color:#18181b}
.tpl-grid,.auto-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:16px}
.auto-grid{padding:16px}
.tpl-card,.auto-card{display:flex;flex-direction:column;gap:6px;align-items:flex-start}
.auto-card{border:1px solid var(--border);border-radius:12px;padding:16px}
.auto-card .spread{width:100%}
.tpl-card p,.auto-card p{margin:0}
.tpl-card .btn,.auto-card .btn{margin-top:auto}
.cols > div > .card + .card{margin-top:16px}
.stats > .card,.addr-grid > .card,.cols > .card,.grid > .card{margin-top:0}
.stats{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin-bottom:16px}
.stat .lbl{font-size:12.5px}
.stat .val{font-size:22px;font-weight:700;margin-top:4px;font-variant-numeric:tabular-nums}
.chart{display:flex;align-items:flex-end;gap:4px;height:120px;padding-top:8px}
.chart .bar{flex:1;background:linear-gradient(180deg,var(--accent),rgba(247,147,26,.35));border-radius:4px 4px 0 0;min-height:2px;position:relative}
.chart .bar:hover{filter:brightness(1.2)}
.chart-x{display:flex;justify-content:space-between;color:var(--text-3);font-size:11px;margin-top:6px}
.save-bar{position:sticky;bottom:0;margin-top:16px;padding:12px 0;display:flex;justify-content:flex-end;gap:8px;background:linear-gradient(transparent,var(--bg) 30%)}
/* Contextual save bar (admin.js): appears at the top when a form has unsaved changes, like Shopify's. */
.ctx-save{position:fixed;top:0;left:0;right:0;z-index:60;height:56px;padding:0 16px;display:flex;align-items:center;gap:12px;background:var(--surface);border-bottom:1px solid var(--border-2);box-shadow:0 6px 24px rgba(0,0,0,.45);animation:ctx-in .18s ease-out}
.ctx-save[hidden]{display:none}
.ctx-save.in-top{position:absolute;top:50%;left:50%;right:auto;transform:translate(-50%,-50%);width:min(520px,calc(100% - 140px));height:38px;padding:0 4px 0 12px;border:1px solid var(--border-2);border-radius:10px;background:#1c1c1c;box-shadow:none;animation:ctx-fade .15s ease-out}
.ctx-save.in-top .ctx-msg{font-size:13px}
.ctx-save.in-top .btn{height:28px;padding:0 12px;font-size:13px}
.adm-top.is-dirty .adm-search{visibility:hidden}
@keyframes ctx-fade{from{opacity:0}to{opacity:1}}
.banner-region{margin:0 0 16px}
.banner{display:flex;align-items:center;gap:10px;padding:10px 8px 10px 14px;border-radius:12px;font-size:14px;font-weight:600;color:#fff;box-shadow:0 1px 0 rgba(255,255,255,.06) inset}
.banner-ok{background:#047b5d}.banner-err{background:#c43b3b}.banner-warn{background:#8a5a00}.banner-info{background:#2d4a7a}
/* On the account pages it sits on the theme's own light or dark ground. */
.banner:not([class*="banner-"]){color:var(--text)}
.banner .banner-cta{color:inherit;text-decoration:underline;font-weight:700;margin-left:4px}
.toast-host{position:fixed;top:66px;left:50%;transform:translateX(-50%);z-index:80;pointer-events:none}
.toast-pop{pointer-events:auto;padding:10px 16px;border-radius:10px;background:#f4f4f5;color:#111;font-size:14px;font-weight:600;box-shadow:0 8px 24px rgba(0,0,0,.45);animation:toast-in .18s ease-out}
.toast-pop.is-leaving{opacity:0;transition:opacity .2s}
@keyframes toast-in{from{opacity:0;transform:translateY(-6px)}to{opacity:1;transform:none}}
.notice{display:flex;gap:10px;align-items:flex-start;padding:12px 8px 12px 14px;border-radius:12px;border:1px solid;margin:0 0 16px;font-size:14px;line-height:1.45}
.notice .banner-icon{margin-top:1px}.notice-body{flex:1}.notice .toast-x{width:28px;height:28px;font-size:18px;border-radius:6px;color:inherit;opacity:.8}
.notice-warn{background:rgba(245,184,61,.1);border-color:rgba(245,184,61,.45);color:#f8d58c}
.notice-err{background:var(--bad-soft);border-color:rgba(255,107,107,.45);color:#ffc9c9}
.notice-info{background:rgba(110,160,255,.1);border-color:rgba(110,160,255,.4);color:#c9dbff}
.notice-ok{background:var(--ok-soft);border-color:rgba(61,220,151,.4);color:#b9f5dc}
.notice a{color:inherit;text-decoration:underline}
input:user-invalid,select:user-invalid,textarea:user-invalid{border-color:var(--bad)}
@media (prefers-reduced-motion:reduce){.toast-pop{animation:none}}
/* Settings pages: title and description on the left, the card on the right (Shopify's annotated layout). */
.plan-list{list-style:none;margin:0 0 12px;padding:0;border:1px solid var(--border);border-radius:10px}.plan-list li{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:8px 8px 8px 12px}.plan-list li+li{border-top:1px solid var(--border)}.plan-list li>form{margin:0;display:flex}
.plan-add{display:grid;grid-template-columns:1fr 1fr 1fr auto;gap:10px;align-items:end}.plan-add .field{margin:0}
@media(max-width:640px){.plan-add{grid-template-columns:1fr 1fr}}
.adm-main .field-error{display:block;color:#ffb4b4;font-size:13px;margin:6px 0 0}
.set-sec{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,2fr);gap:24px;padding:8px 0 20px}
.set-sec + .set-sec{border-top:1px solid var(--border);padding-top:24px}
.set-sec > .set-about h2{margin:0 0 6px;font-size:15px}.set-sec > .set-about p{margin:0;color:var(--text-2);font-size:13.5px;line-height:1.5}
.set-sec > .card{margin:0}.tbl td > form:not(.inline){display:inline-block;margin:0;vertical-align:middle}.set-body > .card,.set-body > form.card{margin:0}.set-body > * + *{margin-top:16px}.set-body > form > .card{margin:0 0 12px}
@media (max-width:900px){.set-sec{grid-template-columns:1fr;gap:12px}}
.set-shell{display:grid;grid-template-columns:220px minmax(0,1fr);gap:28px;align-items:start}
.set-list ul,.set-pick ul{list-style:none;margin:0;padding:0}
.set-list{position:sticky;top:72px;max-height:calc(100vh - 88px);overflow-y:auto}
.set-list a,.set-pick a{display:block;padding:7px 10px;border-radius:8px;color:var(--text-2);font-size:14px}
.set-list a:hover,.set-pick a:hover{background:var(--surface-2);color:var(--text)}
.set-list a.on,.set-pick a.on{background:var(--surface-2);color:var(--text);font-weight:600}
.set-pick{display:none;border:1px solid var(--border);border-radius:10px;background:var(--surface)}
.set-pick summary{padding:10px 12px;font-weight:600;cursor:pointer}
.set-pick ul{padding:0 6px 8px}
.set-content{min-width:0}
.set-content > .page,.set-content > .page-narrow{max-width:none}
@media (max-width:900px){.set-shell{grid-template-columns:minmax(0,1fr);gap:14px}.set-list{display:none}.set-pick{display:block}}
@media (max-width:1230px){.set-shell .set-sec{grid-template-columns:minmax(0,1fr);gap:12px}}
.banner .banner-icon{display:inline-flex;flex:none}
.banner .toast-msg{flex:1;line-height:1.4}
.banner .toast-x{margin-left:auto;background:none;border:0;color:inherit;font-size:20px;line-height:1;width:32px;height:32px;border-radius:8px;cursor:pointer;opacity:.85}
.banner .toast-x:hover,.banner .toast-x:focus-visible{background:rgba(255,255,255,.15);opacity:1}
.banner.is-leaving{opacity:0;transition:opacity .2s}
.ctx-save .ctx-msg{font-weight:600;font-size:14px;display:flex;align-items:center;gap:8px}
.ctx-save .ctx-msg::before{content:"";width:8px;height:8px;border-radius:50%;background:var(--warn,#f5b83d)}
.ctx-save .ctx-actions{margin-left:auto;display:flex;gap:8px}
.ctx-save .btn:disabled{opacity:.6;cursor:default}
.ctx-save .btn.is-loading{position:relative;color:transparent}
.ctx-save .btn.is-loading::after{content:"";position:absolute;inset:0;margin:auto;width:14px;height:14px;border-radius:50%;border:2px solid rgba(0,0,0,.35);border-top-color:#000;animation:ctx-spin .7s linear infinite}
/* Confirmation modal (admin.js): a native <dialog>, so focus is trapped and Escape closes it. */
dialog.modal{border:1px solid var(--border-2);border-radius:14px;background:var(--surface);color:var(--text);padding:0;width:min(440px,calc(100vw - 32px));box-shadow:0 20px 60px rgba(0,0,0,.6)}
dialog.modal::backdrop{background:rgba(0,0,0,.6)}
dialog.modal[open]{animation:modal-in .16s ease-out}
.modal-card{padding:20px}.modal-card h2{margin:0 0 8px;font-size:17px}.modal-card p{margin:0 0 4px}
.modal-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:18px}
@keyframes modal-in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
/* Loading bar (admin.js) */
.top-load{position:fixed;top:0;left:0;right:0;height:3px;z-index:80;overflow:hidden;background:transparent}
.top-load[hidden]{display:none}
.top-load::before{content:"";position:absolute;top:0;bottom:0;left:-40%;width:40%;background:var(--accent);animation:top-load 1.1s ease-in-out infinite}
@keyframes top-load{from{left:-40%}to{left:100%}}
@media (prefers-reduced-motion:reduce){dialog.modal[open]{animation:none}.top-load::before{left:0;width:100%;animation:none;opacity:.8}}
.toast-x{flex:none;border:0;background:transparent;color:inherit;cursor:pointer}
.picker-bar{display:flex;align-items:center;gap:12px}
.picker-chips{list-style:none;margin:10px 0 0;padding:0;display:flex;flex-wrap:wrap;gap:8px}
.chip{display:inline-flex;align-items:center;gap:4px;max-width:100%;padding:2px 4px 2px 10px;border:1px solid var(--border-2);border-radius:999px;background:var(--surface-2);font-size:13px}
.chip span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.p-pre{position:absolute;top:8px;left:8px;padding:2px 8px;border-radius:999px;background:var(--accent,#f7931a);color:#0b0b0c;font-size:12px;font-weight:700}
.preorder-note{margin:12px 0}
.price-breaks{margin:10px 0;font-size:.92em}.price-breaks p{margin:0}.price-breaks ul{margin:4px 0 0;padding-left:18px}
.bundle-contents{margin:10px 0}.bundle-contents p{margin:0}.bundle-contents ul{margin:4px 0 0;padding-left:18px}
.tag-row{display:flex;gap:4px;flex-wrap:wrap;margin-top:4px}.tag-row .chip{padding:0 8px;font-size:12px;color:inherit;text-decoration:none}.tag-row .chip:hover{background:var(--surface-3,var(--border))}
.chip-x{flex:none;width:24px;height:24px;border:0;border-radius:50%;background:transparent;color:inherit;font-size:16px;line-height:1;cursor:pointer}
.chip-x:hover,.chip-x:focus-visible{background:rgba(255,255,255,.12)}
dialog.picker-dialog{width:min(520px,calc(100vw - 32px))}
.picker-dialog .modal-card{display:grid;gap:12px}
.picker-list{max-height:min(46vh,360px);overflow:auto;border:1px solid var(--border-2);border-radius:var(--r-sm)}
.picker-row{display:flex;align-items:center;gap:10px;padding:10px 12px;margin:0;cursor:pointer;border-bottom:1px solid var(--border-2)}
.picker-row:last-child{border-bottom:0}
.picker-row[hidden]{display:none}
.ctx-save.shake{animation:ctx-shake .4s}
@keyframes ctx-spin{to{transform:rotate(360deg)}}
@keyframes ctx-shake-top{0%,100%{transform:translate(-50%,-50%)}20%{transform:translate(calc(-50% - 6px),-50%)}40%{transform:translate(calc(-50% + 6px),-50%)}60%{transform:translate(calc(-50% - 4px),-50%)}80%{transform:translate(calc(-50% + 4px),-50%)}}
.ctx-save.in-top.shake{animation:ctx-shake-top .35s}
@keyframes ctx-shake{0%,100%{transform:none}20%{transform:translateX(-8px)}40%{transform:translateX(8px)}60%{transform:translateX(-5px)}80%{transform:translateX(5px)}}
@keyframes ctx-in{from{transform:translateY(-100%)}to{transform:none}}
@media (prefers-reduced-motion:reduce){.ctx-save,.ctx-save.shake,.ctx-save.in-top.shake,.pw-notice.in-top{animation:none}.ctx-save.shake{outline:2px solid var(--warn);outline-offset:-2px}.ctx-save .btn.is-loading::after{animation-duration:2s}}
.has-savebar .save-bar button[type=submit]{display:none}
.has-savebar .save-bar:not(:has(a)){display:none}
.auth-wrap{min-height:100vh;display:grid;place-items:center;padding:24px;background:radial-gradient(800px 400px at 50% -10%,rgba(247,147,26,.10),transparent)}
.auth-card{width:100%;max-width:400px}
.auth-card .brand{justify-content:center;margin-bottom:18px;font-size:16px}
.variant-row{display:grid;grid-template-columns:1.4fr 1fr .8fr .8fr .6fr 34px;gap:8px;align-items:center;margin-bottom:8px}
.variant-row.head{font-size:12px;color:var(--text-2);margin-bottom:6px}
.imgs{display:flex;gap:8px;flex-wrap:wrap}
.imgs .im{position:relative;width:88px;height:88px;border-radius:10px;overflow:hidden;border:1px solid var(--border)}
.imgs .im img{width:100%;height:100%;object-fit:cover}
.imgs .im label{position:absolute;inset:auto 4px 4px auto;background:rgba(0,0,0,.7);border-radius:6px;padding:2px 5px;font-size:11px;display:flex;gap:4px;align-items:center}
.code-box{font-family:var(--mono);font-size:12px;background:var(--bg-2);border:1px solid var(--border);border-radius:var(--r-sm);padding:8px 10px;word-break:break-all}

@media (max-width:900px){
  .adm{grid-template-columns:1fr;grid-template-areas:"top" "main";background:var(--bg)}
  .adm-side{position:fixed;left:0;top:56px;width:250px;z-index:30;transform:translateX(-100%);transition:transform .2s}
  .adm.nav-open .adm-side{transform:none}
  .adm-main{padding:16px}
  .cols{grid-template-columns:minmax(0,1fr)}
  .email-cols{grid-template-columns:1fr}
  .stats{grid-template-columns:1fr 1fr}
  .page-h .actions{flex-wrap:wrap;min-width:0}
  .actions:has(.tabs){flex:1 1 100%;flex-wrap:wrap;min-width:0}.actions .tabs{min-width:0;max-width:100%}
  .adm-search{display:none}
  .menu-btn{display:inline-flex!important}
  .adm-top .hstack .btn-plain,.brand small,.adm-top .brand-label{display:none}
  .adm-top{gap:10px}
  .variant-row{grid-template-columns:1fr 1fr;}
}
.menu-btn{display:none}

/* ── storefront ────────────────────────────────────────── */
.announce{background:var(--accent);color:var(--accent-ink);text-align:center;font-weight:650;font-size:13px;padding:7px 12px}
.s-head{border-bottom:1px solid var(--border);background:rgba(10,10,11,.85);backdrop-filter:blur(10px);position:sticky;top:0;z-index:20}
.s-head .in{max-width:1120px;margin:0 auto;height:64px;display:flex;align-items:center;gap:24px;padding:0 20px}
.s-head .logo{font-weight:900;letter-spacing:.12em;font-size:17px;color:var(--text)}
.s-head .logo span{color:var(--accent)}
.s-nav{display:flex;gap:18px}.s-nav a{color:var(--text-2);font-weight:550}.s-nav a:hover,.s-nav a.on{color:var(--text)}
.s-icons{margin-left:auto;display:flex;gap:6px}
.s-icon{position:relative;width:38px;height:38px;border-radius:10px;display:grid;place-items:center;color:var(--text)}
.s-icon:hover{background:var(--surface-2);color:var(--text)}
.s-icon svg{width:20px;height:20px}
.s-icon .dot{position:absolute;top:3px;right:2px;min-width:17px;height:17px;padding:0 4px;border-radius:999px;background:var(--accent);color:var(--accent-ink);font-size:10.5px;font-weight:800;display:grid;place-items:center}
.s-main{max-width:1120px;margin:0 auto;padding:32px 20px 80px;min-height:60vh}
.s-foot{border-top:1px solid var(--border);background:var(--bg-2)}
.s-foot .in{max-width:1120px;margin:0 auto;padding:36px 20px;display:grid;grid-template-columns:1.2fr 1fr;gap:32px}
.s-foot form{display:flex;gap:8px;max-width:420px}
.s-foot .legal{grid-column:1/-1;color:var(--text-3);font-size:12px}
.hero{padding:36px 0 28px}.hero h1{font-size:34px;letter-spacing:-.02em}.hero p{color:var(--text-2);font-size:16px;max-width:560px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:18px}
.pcard{display:block;color:var(--text);border:1px solid var(--border);border-radius:14px;overflow:hidden;background:var(--surface);transition:border-color .15s,transform .15s}
.pcard:hover{border-color:var(--accent-line);transform:translateY(-2px);color:var(--text)}
.pcard .ph{aspect-ratio:1;background:var(--surface-2);display:grid;place-items:center;color:var(--text-3)}
.pcard .ph img{width:100%;height:100%;object-fit:cover}
.pcard .meta{padding:12px 14px}.pcard .t{font-weight:650}.pcard .p{color:var(--accent);font-weight:700;margin-top:2px}
.pdp{display:grid;grid-template-columns:1.1fr 1fr;gap:40px;align-items:start}
.pdp .gal{display:grid;gap:10px}.pdp .gal img{border-radius:14px;border:1px solid var(--border);width:100%;aspect-ratio:1;object-fit:cover}
.pdp .price{font-size:24px;font-weight:750;color:var(--accent);margin:8px 0 16px}
.pdp .compare{color:var(--text-3);text-decoration:line-through;font-size:16px;margin-left:8px;font-weight:500}
.opt{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px}
.opt label{cursor:pointer}
.opt input{position:absolute;opacity:0;pointer-events:none}
.opt span{display:inline-flex;align-items:center;height:36px;padding:0 14px;border-radius:999px;border:1px solid var(--border-2);font-weight:600;font-size:13px}
.opt input:checked + span{border-color:var(--accent);background:var(--accent-soft);color:var(--accent)}
.opt input:disabled + span{opacity:.4;text-decoration:line-through}
.desc{color:var(--text-2);line-height:1.7}
.qty{display:inline-flex;align-items:center;border:1px solid var(--border-2);border-radius:var(--r-sm);overflow:hidden}
.qty input{width:56px;border:0;border-radius:0;text-align:center;background:transparent}
.co{display:grid;grid-template-columns:1.25fr 1fr;gap:32px;align-items:start}
.co-sum{position:sticky;top:88px}
.acc{display:grid;grid-template-columns:220px minmax(0,1fr);gap:28px;align-items:start}
.stack-12{display:grid;gap:12px}
.sub-card .banner{justify-content:space-between;flex-wrap:wrap}.sub-card .banner a{color:inherit;text-decoration:underline}
.acc-nav a{display:block;padding:9px 12px;border-radius:8px;color:var(--text-2);font-weight:550}
.acc-nav a:hover{background:var(--surface-2);color:var(--text)}
.acc-nav a.on{background:var(--surface-2);color:var(--text);box-shadow:inset 2px 0 0 var(--accent)}
.steps{display:flex;gap:0;margin:6px 0 18px}
.steps .st{flex:1;text-align:center;font-size:12px;color:var(--text-3);position:relative;padding-top:22px}
.steps .st::before{content:"";position:absolute;top:6px;left:50%;width:12px;height:12px;margin-left:-6px;border-radius:50%;background:var(--surface-3);border:2px solid var(--border-2);z-index:1}
.steps .st::after{content:"";position:absolute;top:11px;left:-50%;width:100%;height:2px;background:var(--border-2)}
.steps .st:first-child::after{display:none}
.steps .st.done{color:var(--text)}
.steps .st.done::before{background:var(--accent);border-color:var(--accent)}
.steps .st.done::after{background:var(--accent)}
.addr-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:14px}
.radio-card{display:flex;gap:10px;align-items:flex-start;padding:12px;border:1px solid var(--border-2);border-radius:10px;cursor:pointer;margin-bottom:8px}
.radio-card:has(input:checked){border-color:var(--accent);background:var(--accent-soft)}
.prose p{color:var(--text-2)}
@media (max-width:820px){
  .pdp,.co,.acc{grid-template-columns:minmax(0,1fr)}.co-sum{position:static}
  .s-nav{display:none}.s-foot .in{grid-template-columns:1fr}.row,.row3{grid-template-columns:1fr}
  .hero h1{font-size:26px}
}
.md-bar{display:flex;gap:2px;flex-wrap:wrap;border:1px solid var(--border-2);border-bottom:0;border-radius:var(--r-sm) var(--r-sm) 0 0;padding:3px;background:var(--surface-2)}
.md-bar .btn{height:28px;padding:0 9px;font-size:13px}
.md-bar[hidden],.md-preview[hidden],.md-field textarea[hidden]{display:none}
.md-field textarea{border-top-left-radius:0;border-top-right-radius:0;font:13px/1.6 ui-monospace,SFMono-Regular,Menlo,monospace}
.md-tabs .btn{height:28px;padding:0 10px;font-size:12.5px}.md-tabs .btn.on{background:var(--surface-3);color:var(--text)}
.md-preview{border:1px solid var(--border-2);border-radius:var(--r-sm);padding:14px 16px;min-height:120px;line-height:1.65}
.md-preview img{max-width:100%;border-radius:8px}.md-preview h2,.md-preview h3,.md-preview h4{margin:18px 0 6px}
.md-preview blockquote{margin:0;padding-left:12px;border-left:3px solid var(--border-2);color:var(--text-2)}
.md-template{white-space:pre-wrap;background:var(--surface-2);padding:12px;border-radius:8px;font-size:12.5px;max-height:260px;overflow:auto}
.country-list{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:2px 12px;max-height:320px;overflow:auto;border:1px solid var(--border-2);border-radius:var(--r-sm);padding:8px 10px;margin-top:6px}
.country-list .check{margin:0;padding:3px 0;font-size:13px}.country-list .check[hidden]{display:none}
.rate-grid{display:grid;grid-template-columns:2fr 1fr 1fr 1fr 1fr 1fr auto;gap:8px;align-items:center}
.rate-grid .lbl{margin:0}
.rate-grid .rate-more{grid-column:1/-1;display:grid;grid-template-columns:1fr 1fr 2fr 2fr;gap:8px;margin:-2px 0 10px;padding-bottom:10px;border-bottom:1px dashed var(--border)}
.rate-more .local-fields{grid-column:1/-1;display:grid;grid-template-columns:2fr 2fr 1fr 1fr;gap:4px 12px}.rate-more .local-fields[hidden]{display:none}.rate-more .local-fields .field{margin-bottom:6px}
@media (max-width:700px){.rate-grid .rate-more{grid-template-columns:1fr}}
@media (max-width:900px){.rate-more .local-fields{grid-template-columns:1fr 1fr}}
@media (max-width:700px){.rate-grid{grid-template-columns:1fr 1fr}}
.kpis{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:12px;margin-bottom:12px}
@media (max-width:1300px){.kpis{grid-template-columns:repeat(3,minmax(0,1fr))}}@media (max-width:600px){.kpis{grid-template-columns:repeat(2,minmax(0,1fr))}}
.kpi{display:flex;flex-direction:column;gap:4px;padding:14px 16px}
.kpis>.card{margin:0}
.kpi-label{font-size:12.5px;color:var(--text-2)}.kpi-value{font-size:22px;font-weight:650;letter-spacing:-.01em;font-variant-numeric:tabular-nums}
.kpi-delta{font-size:12px}.kpi-delta.up{color:var(--ok,#3fb950)}.kpi-delta.down{color:var(--bad,#f85149)}
.charts,.cols-2{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:12px}
.cols-3{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(300px,100%),1fr));gap:12px;margin-bottom:12px}
.cols-2>.card,.cols-3>.card,.charts>.card{margin:0}
@media (max-width:900px){.charts,.cols-2{grid-template-columns:1fr}}
.an-chart{position:relative;display:block;margin:0;padding:14px 16px}.an-chart .chart-title{font-weight:600;margin-bottom:6px}
.chart-svg{width:100%;height:200px;display:block;overflow:visible}
.chart-svg .grid{stroke:var(--border);stroke-width:1}.chart-svg .axis{stroke:var(--border-2);stroke-width:1}
.chart-svg .tick{fill:var(--text-3);font-size:11px;font-family:inherit}
.chart-svg .mark{fill:var(--accent)}.chart-svg .hit{fill:transparent}
.chart-svg .bar.on .hit{fill:var(--surface-3);opacity:.5}
.chart-tip{position:absolute;pointer-events:none;background:var(--surface-3);border:1px solid var(--border-2);color:var(--text);font-size:12px;padding:5px 8px;border-radius:6px;white-space:nowrap;box-shadow:0 4px 14px rgba(0,0,0,.3)}
.funnel-row{display:grid;grid-template-columns:150px 1fr 56px 56px;gap:10px;align-items:center;padding:6px 0;font-size:13.5px}
.funnel-bar{height:10px;background:var(--surface-2);border-radius:5px;overflow:hidden}.funnel-bar>div{height:100%;background:var(--accent);border-radius:0 4px 4px 0}
.ranked td{position:relative}.ranked .share{position:absolute;left:0;top:4px;bottom:4px;background:var(--accent);opacity:.12;border-radius:0 4px 4px 0}
.ranked .share-label{position:relative}
.bulk-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:10px 16px;border-bottom:1px solid var(--border);background:var(--surface-2)}.bulk-bar[hidden]{display:none}.bulk-bar span{font-weight:600;margin-right:auto}
.bp-brand{gap:0}.bp-brand svg{height:30px;width:auto;display:block}
.auth-card .bp-brand{margin-bottom:6px}.auth-card .bp-brand svg{height:44px}
.auth-store{text-align:center;color:var(--text-2);margin:0 0 18px;font-size:13px}.auth-store strong{color:var(--text)}
.store-chip{display:inline-flex;align-items:center;gap:8px;height:32px;padding:0 10px;border-radius:8px;background:var(--surface-2);color:var(--text);font-weight:600;font-size:13px;max-width:220px}
.store-chip span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.store-chip:hover{background:var(--surface-3)}
.store-chip-dot{width:20px;height:20px;border-radius:6px;background:var(--accent);color:#171717;display:grid;place-items:center;font-size:11px;font-weight:800;flex:none}
@media (max-width:700px){.store-chip{display:none}}
.powered-mark svg{width:100%;height:100%;display:block}
`;

/** Storefront: home, shop, product, cart, checkout, order received. Loaded after CSS. */
export const SHOP_CSS = /* css */ `
.purchase-opts{border:0;margin:0 0 14px;padding:0;display:grid;gap:8px}.purchase-opts legend{font-weight:600;margin-bottom:8px}
.po-opt{display:flex;align-items:center;gap:10px;padding:10px 12px;border:1px solid var(--border);border-radius:10px;cursor:pointer}.po-opt:has(input:checked){border-color:var(--accent)}
.purchase-opts .hint{margin:2px 0 0}.pay-split{border:0;margin:14px 0 0;padding:0;display:grid;gap:8px;min-width:0}.pay-split[hidden]{display:none}.pay-split legend{font-weight:600;margin-bottom:8px;padding:0}.pay-split .po-opt{align-items:flex-start}
.addon-fields{border:0;margin:0 0 14px;padding:0;display:grid;gap:12px;min-width:0}.addon-fields legend{font-weight:600;margin-bottom:8px;padding:0}
.addon-fields .field{margin:0}.addon-fields input[type=text],.addon-fields select{max-width:360px}
/* Keyboard focus is always visible (Shopify theme accessibility rules). */
a:focus-visible,button:focus-visible,summary:focus-visible,[tabindex]:focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:4px}
main:focus{outline:none}
/* Touch targets: at least 44px on touch screens. */
@media (pointer:coarse){.s-icon,.t-menu summary,.btn,.qty button,.opt-pill{min-height:44px;min-width:44px}}

[hidden]{display:none !important}
/* Sticky footer: short pages (a product, a policy, an empty cart) keep the footer at the bottom of the window. */
body.shop{min-height:100vh;min-height:100dvh;display:flex;flex-direction:column}
body.shop>main{flex:1 0 auto;width:100%}
body.shop{background:radial-gradient(1200px 500px at 50% -200px,color-mix(in srgb,var(--accent) 10%,transparent),transparent 70%),var(--bg)}
.skip{position:absolute;left:-9999px;top:8px;background:var(--accent);color:var(--accent-ink);padding:8px 12px;border-radius:8px;z-index:50}
.skip:focus{left:8px}
.s-icon.on{background:var(--surface-2)}
.s-head .logo img{display:block;height:32px;width:auto}
.kicker{text-transform:uppercase;letter-spacing:.18em;font-size:12px;font-weight:700;color:var(--accent);margin:0 0 8px}
.sf-lg{height:46px;padding:0 22px;font-size:15px;border-radius:999px}
.sf-block{display:flex;width:100%}
.link-btn{background:none;border:0;color:var(--text-2);text-decoration:underline;cursor:pointer;padding:6px 2px;font:inherit;font-size:13px}
.link-btn:hover{color:var(--text)}
.section{margin:0 auto 56px}
.account-head{text-align:center;margin:8px auto 24px;max-width:640px}.account-head h1{font-size:30px;letter-spacing:-.02em;margin:0 0 6px}
.section.narrow > h1{font-size:34px;letter-spacing:-.02em;margin:0 0 18px}
.section.narrow{max-width:720px}
.section-h{display:flex;align-items:baseline;justify-content:space-between;margin-bottom:16px}
.section-h h2,.page-title h1{margin:0}
.page-title{margin-bottom:24px}.page-title h1{font-size:34px;letter-spacing:-.02em}
.shop-hero{text-align:center;padding:56px 0 64px}.shop-hero p{max-width:none}
.shop-hero h1{font-size:clamp(40px,7vw,72px);line-height:1.02;letter-spacing:-.03em;margin:0 0 14px}
.hero-sub{font-size:18px;color:var(--text-2);max-width:560px;margin:0 auto 28px}
.hero-cta{display:flex;gap:12px;justify-content:center;flex-wrap:wrap}
.p-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:18px}
.p-card{display:flex;flex-direction:column;border:1px solid var(--border);border-radius:16px;background:var(--surface);overflow:hidden;color:var(--text);transition:border-color .15s,transform .15s}
.p-card:hover{border-color:var(--accent-line);transform:translateY(-2px);color:var(--text)}
.p-img{position:relative;aspect-ratio:1/1;background:var(--surface-2);display:grid;place-items:center}
.p-img img{width:100%;height:100%;object-fit:contain}.p-img .p-img2{display:none}
.p-img svg{width:32px;height:32px;color:var(--text-3)}
.p-sold{position:absolute;top:10px;left:10px;background:rgba(0,0,0,.75);color:var(--text);font-size:12px;font-weight:700;padding:4px 10px;border-radius:999px}
.p-body{padding:14px 16px 16px;display:flex;flex-direction:column;gap:4px}
.p-body h3{margin:0;font-size:16px}
.p-meta{font-size:12px;color:var(--text-3)}
.sf-price{display:flex;flex-direction:column;gap:2px}
.price-main{font-weight:700;font-size:16px;font-variant-numeric:tabular-nums}
.price-sub{font-size:12px;color:var(--text-3);font-variant-numeric:tabular-nums;text-align:left}.price-sub[hidden]{display:none}
.price-line{display:inline-flex;flex-wrap:wrap;align-items:baseline;gap:4px 10px}.price-was{color:var(--text-2);font-size:.85em;text-decoration:line-through}.price-product .price-was{font-size:18px}
.sale-pill{padding:2px 8px;border-radius:999px;background:var(--accent,#f7931a);color:#0b0b0c;font-size:12px;font-weight:700;white-space:nowrap}.sale-pill[hidden],.price-was[hidden]{display:none}
.price-note{font-size:12px;color:var(--text-3);margin-top:4px;max-width:420px}
.price-product .price-main{font-size:30px;letter-spacing:-.01em}
.price-product .price-sub{font-size:14px}
.price-total{align-items:flex-end}.price-total .price-main{font-size:20px}
.stock-badge{display:inline-flex;align-items:center;gap:8px;width:fit-content;height:28px;padding:0 12px;border-radius:999px;font-size:13px;font-weight:600;border:1px solid}
.stock-badge.in{color:var(--ok);border-color:rgba(61,220,151,.35);background:var(--ok-soft)}
.stock-badge.out{color:var(--text-2);border-color:var(--border-2)}
.stock-badge.unknown{color:var(--warn);border-color:rgba(245,196,81,.35);background:var(--warn-soft)}
.crumbs{display:flex;gap:8px;font-size:13px;color:var(--text-3);margin-bottom:18px}.crumbs a{color:var(--text-2)}
.product-grid{display:grid;grid-template-columns:minmax(0,1.05fr) minmax(0,1fr);gap:40px;align-items:start}
.gallery-main{aspect-ratio:1/1;border:1px solid var(--border);border-radius:20px;background:var(--surface);display:grid;place-items:center;overflow:hidden}
.gallery-main img{width:100%;height:100%;object-fit:contain}
.gallery-main svg{width:40px;height:40px;color:var(--text-3)}
.gallery-thumbs{display:flex;gap:10px;margin-top:12px;flex-wrap:wrap}
.thumb-btn{width:68px;height:68px;padding:4px;border-radius:12px;border:2px solid var(--border);background:var(--surface);cursor:pointer}
.thumb-btn.on{border-color:var(--accent)}
.thumb-btn img{width:100%;height:100%;object-fit:contain}
.buy{display:flex;flex-direction:column;gap:16px}
.buy h1{font-size:clamp(28px,4vw,40px);letter-spacing:-.02em;margin:0}
.buy-box{display:flex;flex-direction:column;gap:12px;padding:18px;border:1px solid var(--border);border-radius:16px;background:var(--surface)}
.buy-actions{display:flex;gap:10px;flex-wrap:wrap}.buy-actions .btn{flex:1 1 160px}
.qty-row{display:flex;align-items:center;flex-wrap:wrap;gap:12px}.qty-row .qty-terms{margin:0}.company-note{display:block}.company-note p{margin:0}.company-note p+p{margin-top:4px}.qty-row label{font-size:13px;color:var(--text-2)}
#add-status:empty{display:none}
.stepper{display:inline-flex;align-items:center;border:1px solid var(--border-2);border-radius:999px;overflow:hidden;background:var(--bg-2)}
.stepper button{width:40px;height:40px;background:none;border:0;color:var(--text);font-size:18px;cursor:pointer}
.stepper button:hover{background:var(--surface-2)}
.stepper input{width:52px;height:40px;border:0 !important;background:none !important;text-align:center;box-shadow:none !important;padding:0;-moz-appearance:textfield}
.stepper input::-webkit-outer-spin-button,.stepper input::-webkit-inner-spin-button{-webkit-appearance:none;margin:0}
.stepper.sm button{width:32px;height:32px;font-size:16px}.stepper.sm input{width:40px;height:32px}
.sf-desc p{color:var(--text-2);line-height:1.65;margin:0 0 12px}
.sf-desc.rte{font-size:inherit;line-height:1.65}.sf-desc.rte ul,.sf-desc.rte ol{padding-left:1.3em}
.p-vendor{margin:0 0 6px;font-size:13px;letter-spacing:.06em;text-transform:uppercase;color:var(--text-3,var(--text-2))}
.specs{display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));margin:0;border:1px solid var(--border);border-radius:14px;overflow:hidden;background:var(--surface)}
.specs div{padding:12px 14px;box-shadow:1px 0 0 var(--border),0 1px 0 var(--border)}
.specs dt{font-size:11px;text-transform:uppercase;letter-spacing:.08em;color:var(--text-3);margin-bottom:4px}
.specs dd{margin:0;font-weight:650;overflow-wrap:anywhere}
.collection-fields{margin:0 0 18px}
.custom-long{margin-top:18px;white-space:pre-line;overflow-wrap:anywhere}
.custom-long h2{font-size:17px;margin:0 0 6px}
.entry-field{margin-top:18px}.entry-open{border-bottom:1px solid var(--border)}.entry-open:first-child{border-top:1px solid var(--border)}
.entry-open>summary{cursor:pointer;padding:12px 2px;font-weight:600;overflow-wrap:anywhere}.entry-in{padding:0 2px 16px;white-space:normal}.entry-in>img{max-width:100%;max-height:320px;border-radius:8px;margin-bottom:12px}
.entry-page{max-width:760px}.entry-img{width:100%;max-height:420px;object-fit:cover;border-radius:12px;margin-bottom:18px}.entry-products{font-size:20px;margin:36px 0 14px}
.entry-part{margin-top:14px;overflow-wrap:anywhere}.entry-part h3{font-size:16px;margin:0 0 6px}.entry-part:first-child{margin-top:0}
.entry-table{overflow-x:auto}.entry-table table{border-collapse:collapse;min-width:min(100%,280px)}.entry-table th,.entry-table td{padding:7px 14px 7px 0;border-bottom:1px solid var(--border);text-align:left;white-space:nowrap}.entry-table tbody th{font-weight:600}
.sf-steps{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}
.sf-step{border:1px solid var(--border);border-radius:16px;padding:20px;background:var(--surface)}
.sf-step h3{margin:10px 0 6px;font-size:16px}.sf-step p{margin:0;color:var(--text-2);font-size:14px;line-height:1.55}
.step-n{display:inline-grid;place-items:center;width:30px;height:30px;border-radius:50%;background:var(--accent-soft);color:var(--accent);font-weight:800}
.cart-grid,.checkout-grid{display:grid;grid-template-columns:minmax(0,1.4fr) minmax(0,1fr);gap:24px;align-items:start}
.checkout-grid{grid-template-columns:minmax(0,1fr) minmax(0,1.1fr)}
.checkout-grid > *{margin:0}.checkout-grid h2{margin:0 0 10px;font-size:17px}#order-form > .hint{display:block;margin:-4px 0 16px}
.sf-lines{display:flex;flex-direction:column;gap:12px}
.sf-line{display:grid;grid-template-columns:76px minmax(0,1fr) auto;gap:14px;align-items:center;padding:12px;border:1px solid var(--border);border-radius:14px;background:var(--surface)}
.checkout-grid .sf-line{background:var(--bg-2)}
.line-img{width:76px;height:76px;object-fit:contain;border-radius:10px;background:var(--surface-2)}
.sf-line h3{margin:0 0 6px;font-size:15px}
.line-qty{display:flex;align-items:center;gap:10px}
.line-total{text-align:right}
.line-error,.field-error{color:#ffb4b4;color:color-mix(in srgb,var(--bad) 60%,var(--text));font-size:13px;margin:6px 0 0}
.addon-fields .field-error{margin:-6px 0 0}
.summary{position:sticky;top:84px;display:flex;flex-direction:column;gap:12px}
.total-row{margin-top:14px;padding-top:14px;border-top:1px solid var(--border)}
.notice{border:1px solid rgba(245,196,81,.35);background:var(--warn-soft);color:#ffe2a0;color:color-mix(in srgb,var(--warn) 35%,var(--text));padding:10px 14px;border-radius:10px}
.req{color:var(--accent)}
.acks{border:0;padding:0;margin:8px 0 14px;display:flex;flex-direction:column;gap:10px}
.acks legend{font-size:13px;color:var(--text-2);font-weight:500;margin-bottom:8px}
.co-block.notice{display:block;margin:0}.co-block.rte{font-size:14px;line-height:1.5;overflow-wrap:anywhere}.co-block.rte>:first-child{margin-top:0}.co-block.rte>:last-child{margin-bottom:0}.checkout-grid .card>.co-block{margin-bottom:16px}#order-form>.fields+.acks{margin-top:18px}
.sf-check{display:flex;gap:10px;align-items:flex-start;font-size:14px;line-height:1.45;color:var(--text)}
.sf-check input{margin-top:2px}
input[aria-invalid=true],textarea[aria-invalid=true]{border-color:var(--bad) !important}
.honeypot{position:absolute;left:-10000px;width:1px;height:1px;overflow:hidden}
.form-error{border:1px solid rgba(255,107,107,.45);background:var(--bad-soft);color:#ffc9c9;color:color-mix(in srgb,var(--bad) 35%,var(--text));padding:10px 14px;border-radius:10px}
.terms{margin:14px 0 0;padding-left:18px;color:var(--text-3);font-size:12px;line-height:1.6}
.ref{font-size:22px;font-weight:700;margin:2px 0 12px}
.summary-lines{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px}
.summary-lines li{display:flex;justify-content:space-between;gap:12px}
.next{padding-left:20px;line-height:1.7;color:var(--text-2)}
.sf-prose h2{font-size:18px;margin:28px 0 8px}.sf-prose p{color:var(--text-2);line-height:1.7}
.s-foot a.powered-by{margin:0;color:var(--text-3)}
@media (max-width:860px){
  .product-grid,.cart-grid,.checkout-grid,.sf-steps{grid-template-columns:1fr}
  .product-grid.gallery-right .gallery{order:0}
  .summary{position:static}
  body.shop .s-nav{display:flex;gap:14px}body.shop .s-nav a:not(:first-child){display:none}
  .p-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}.p-body{padding:10px 12px 12px}.p-body h3{font-size:14px}
  .shop-hero{padding:32px 0 40px}
  .sf-line{grid-template-columns:60px minmax(0,1fr)}.line-img{width:60px;height:60px}.line-total{grid-column:2;text-align:left}
}

/* ── Cart and checkout ── */
.sf-head{text-align:center;margin:8px auto 28px;max-width:720px}
.sf-head .kicker{letter-spacing:.3em;font-weight:600;opacity:.85}
.sf-head h1{margin:0 0 10px;font-size:40px;font-weight:800;letter-spacing:-.02em;color:var(--accent);text-shadow:0 0 14px color-mix(in srgb,var(--accent) 55%,transparent),0 0 34px color-mix(in srgb,var(--accent) 35%,transparent)}
.sf-head .muted{margin:0 auto;max-width:620px;line-height:1.6}
.eyebrow{margin:0 0 2px;font-size:12px;color:var(--text-2)}
.cart-grid{grid-template-columns:minmax(0,2fr) minmax(0,1fr);gap:24px}
.cart-card,.sf-side .card{box-shadow:0 18px 40px -18px color-mix(in srgb,var(--accent) 18%,transparent)}
.cart-status{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:14px}
.cart-status h2{margin:0;font-size:24px;letter-spacing:-.01em}
.pill{font-size:12px;font-weight:600;padding:3px 10px;border-radius:999px;border:1px solid var(--border-2);color:var(--text-2);background:var(--surface-2)}
.pill.on{color:var(--accent-2);border-color:var(--accent-line);background:var(--accent-soft)}
.cart-card .notice{margin:0 0 12px}
.cart-empty{display:flex;flex-direction:column;align-items:center;gap:14px;text-align:center;padding:28px 16px;border:1px solid var(--border);border-radius:14px;background:var(--bg-2)}
.cart-empty b{display:block;margin-bottom:4px}
.cart-empty p{margin:0}
.cart-empty-icon{display:grid;place-items:center;width:60px;height:60px;border-radius:999px;border:1px solid var(--border);background:var(--surface-2);color:var(--text-3)}
.cart-empty-icon svg{width:26px;height:26px}
.btn-soft{background:var(--accent-soft);border:1px solid var(--accent-line);color:var(--accent-2);font-weight:600}
.btn-soft:hover{background:color-mix(in srgb,var(--accent) 20%,transparent)}
.sf-line.cart-line{grid-template-columns:80px minmax(0,1fr) auto;align-items:center;padding:16px;background:var(--bg-2)}
.sf-line.no-img,.sf-line.cart-line.no-img,.sf-line.checkout-line.no-img{grid-template-columns:minmax(0,1fr) auto}
.sf-line .line-img{width:80px;height:80px;border:1px solid var(--border);background:var(--bg)}
.cart-line h3{margin:0 0 6px;font-size:16px}
.line-each{margin:0;font-size:15px;color:var(--text)}
.line-stock{margin:6px 0 0;font-size:13px;color:var(--text-3)}
.line-side{display:flex;flex-direction:column;align-items:flex-end;gap:10px}
.qty-box{display:flex;align-items:center;gap:8px}
.qty-box button{width:32px;height:32px;border-radius:8px;border:1px solid var(--border-2);background:none;color:var(--text);font-size:16px;cursor:pointer}
.qty-box button:hover{background:var(--surface-2)}
.qty-box input{width:46px;height:32px;padding:0;text-align:center;border-radius:8px;border:1px solid var(--border-2);background:var(--bg);color:var(--text);-moz-appearance:textfield;appearance:textfield}
.qty-box input::-webkit-outer-spin-button,.qty-box input::-webkit-inner-spin-button{-webkit-appearance:none;margin:0}
.cart-line .line-total{display:flex;flex-direction:column;align-items:flex-end;gap:2px}
.cart-line .line-total b{font-size:16px}
.cart-line .link-btn{color:var(--accent-2);text-decoration:none;padding:2px 0}
.cart-line .link-btn:hover{color:var(--accent)}
.sf-side{display:flex;flex-direction:column;gap:16px;position:sticky;top:84px}
.sf-side .card{margin:0}
.summary{position:static;gap:14px}
.summary h3,.why h3{margin:0}
.summary h3{font-size:22px}
.summary-total{font-size:18px;color:var(--text-2)}
.summary-total b{color:var(--text);font-size:21px}
.summary .btn{height:46px;border-radius:12px;font-size:16px}
#checkout-btn[aria-disabled="true"]{opacity:.55;pointer-events:none}
.why h3{font-size:14px;font-weight:500;color:var(--text-2);margin-bottom:14px}
.why ul{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:14px}
.why li{display:flex;gap:10px;align-items:flex-start}
.why b{display:block;font-size:16px}
.why p{margin:4px 0 0;font-size:14px;line-height:1.6;color:var(--text-2)}
.why a{color:var(--accent-2);text-decoration:underline;text-underline-offset:2px;white-space:nowrap}
.why-tick{flex:none;display:grid;place-items:center;width:24px;height:24px;margin-top:1px;border-radius:999px;border:1px solid var(--accent-line);background:var(--accent-soft);color:var(--accent-2)}
.why-tick svg{width:12px;height:12px}
.checkout-grid{grid-template-columns:minmax(0,3fr) minmax(0,2fr);gap:20px}
.checkout-grid > .card{margin:0;padding:18px;box-shadow:0 18px 40px -18px color-mix(in srgb,var(--accent) 18%,transparent)}
.checkout-grid h2{font-size:22px;margin:0 0 16px}
.card-head{margin-bottom:16px}.card-head h2{margin:0}
.edit-link{font-size:13px;font-weight:600;color:var(--accent-2)}
.sf-line.checkout-line{grid-template-columns:80px minmax(0,1fr) auto;align-items:start;padding:16px;background:var(--bg-2)}
.checkout-line h3{margin:0 0 8px;font-size:16px}
.checkout-line .muted{margin:0;font-size:14px}
.line-unit{margin-top:12px}
.line-unit .eyebrow{text-transform:uppercase;letter-spacing:.06em;font-size:13px;color:var(--text-3);margin-bottom:6px}
.sf-price.inline .price-main{font-size:16px}
.checkout-line .line-total .sf-price{justify-content:flex-end}
.total-row{margin-top:18px;padding-top:18px;border-top:1px solid var(--border)}
.total-line{display:flex;gap:24px;align-items:flex-start}
.sf-price.inline.price-total{align-items:flex-start}
.sf-price.inline.price-total .price-main{font-size:34px;font-weight:800;letter-spacing:-.01em}
.sf-price.inline.price-total .price-sub{font-size:14px}
.total-row .price-note{margin:8px 0 0;max-width:none;font-size:14px;color:var(--text-2)}
.total-row .hint{display:block;margin-top:14px}
#order-form .fields{display:flex;flex-direction:column}
#order-form .field label,#order-form .lbl,.acks legend{font-size:13px;font-weight:500;text-transform:uppercase;letter-spacing:.08em;color:var(--text-2)}
#order-form .req{color:var(--accent)}
#order-form input[type=text],#order-form input[type=email],#order-form input[type=tel],#order-form textarea{background:var(--bg);min-height:44px}
.acks{margin:6px 0 18px}
.acks legend{margin-bottom:12px}
.ts-box{min-height:65px;border:1px solid var(--border-2);border-radius:10px;background:var(--bg);display:flex;align-items:center;padding:0 6px}
.ts-box.ts-empty{border-style:dashed;padding:0 14px;color:var(--text-3);font-size:13px}
.unavailable{margin:14px 0 0;color:var(--text-2);font-size:14px;line-height:1.6}
.unavailable a{color:var(--accent-2);text-decoration:underline}
.sf-pill{height:48px;border-radius:999px;font-size:15px;font-weight:600;margin-top:16px}
@media (max-width:860px){
  .sf-head h1{font-size:32px}
  .cart-grid,.checkout-grid{grid-template-columns:1fr}
  .sf-side{position:static}
  .sf-line.cart-line,.sf-line.checkout-line{grid-template-columns:64px minmax(0,1fr);padding:12px;gap:12px}
  .sf-line .line-img{width:64px;height:64px}
  .line-side{grid-column:2;flex-direction:row;align-items:center;justify-content:space-between}
  .sf-line.cart-line.no-img,.sf-line.checkout-line.no-img{grid-template-columns:minmax(0,1fr)}.no-img .line-side,.no-img .line-total{grid-column:1!important}
  .checkout-line .line-total{grid-column:2}
  .checkout-line .line-total .sf-price{justify-content:flex-start}
  .total-line{flex-direction:column;gap:6px}
  .sf-price.inline.price-total .price-main{font-size:28px}
}

/* ── Variant picker ── */
.variant-opt{border:0;padding:0;margin:0 0 4px;min-width:0}
.variant-opt legend{font-size:13px;font-weight:600;color:var(--text);margin-bottom:8px;padding:0}
.variant-opt legend .muted{font-weight:500}
.opt-values{display:flex;flex-wrap:wrap;gap:8px}
.tip-box{border:0;margin:12px 0;padding:0}.tip-box legend{font-size:13px;font-weight:600;margin-bottom:8px;padding:0}.tip-box .field{margin:10px 0 0}.tip-box .hint{margin:8px 0 0}
.pwyw-field{margin:0 0 14px}.pwyw-field input{max-width:220px}
.opt-pill{position:relative;cursor:pointer}
.opt-pill input{position:absolute;opacity:0;width:1px;height:1px}
.opt-pill span{display:inline-flex;align-items:center;min-height:38px;padding:0 14px;border:1px solid var(--border-2);border-radius:var(--btn-radius,999px);background:var(--bg-2);font-weight:600;font-size:14px;color:var(--text)}
.opt-pill:hover span{border-color:var(--text-3)}
.opt-pill input:checked + span{border-color:var(--accent);background:var(--accent-soft);box-shadow:0 0 0 1px var(--accent) inset}
.opt-pill input:focus-visible + span{outline:2px solid var(--accent);outline-offset:2px}
.opt-pill.oos span{color:var(--text-3);text-decoration:line-through}
.line-variant{margin:-2px 0 6px;font-size:13px;color:var(--text-2)}
.buy-actions .btn[disabled]{opacity:.5;cursor:not-allowed}

/* ── Collections and the product list ── */
.search-form{position:relative;display:flex;gap:8px;max-width:640px;margin:0 0 18px}.search-form svg{position:absolute;left:14px;top:50%;transform:translateY(-50%);width:18px;height:18px;color:var(--text-2);pointer-events:none}.search-form input{flex:1;min-width:0;min-height:44px;padding-left:42px;background:var(--bg)}.search-form .btn{min-height:44px}.search-count{margin:0 0 8px}.search-h{font-size:18px;margin:28px 0 12px}.search-list{list-style:none;padding:0;margin:0;display:grid;gap:8px}.search-list a{display:grid;gap:3px;padding:14px 16px;background:var(--surface);border:1px solid var(--border);border-radius:var(--r);color:inherit;text-decoration:none}.search-list a:hover b{text-decoration:underline}.search-list .muted{font-size:14px}.search-kind{font-size:12px;letter-spacing:.04em;text-transform:uppercase;color:var(--text-2)}
.facets{display:flex;align-items:center;gap:16px;flex-wrap:wrap;margin:-8px 0 18px;padding:10px 0;border-bottom:1px solid var(--border);font-size:14px}
.facets .check{font-size:14px}
.facet-sort{margin-left:auto;display:flex;align-items:center;gap:8px;color:var(--text-2)}
.facet-sort select{width:auto;height:34px}
.facet{position:relative}
.facet summary{cursor:pointer;list-style:none;display:flex;align-items:center;gap:8px;height:34px;padding:0 12px;border:1px solid var(--border);border-radius:var(--r)}
.facet summary::-webkit-details-marker{display:none}
.facet summary::after{content:'';width:6px;height:6px;margin-top:-3px;border:solid currentColor;border-width:0 1.5px 1.5px 0;transform:rotate(45deg)}
.facet[open] summary::after{margin-top:3px;transform:rotate(225deg)}
.facet-panel{position:absolute;left:0;top:calc(100% + 6px);z-index:30;display:flex;flex-direction:column;gap:10px;min-width:220px;max-height:320px;overflow:auto;padding:12px;background:var(--bg);border:1px solid var(--border);border-radius:var(--r);box-shadow:0 12px 32px rgba(0,0,0,.18)}
.facet-panel label:not(.check){display:flex;flex-direction:column;gap:4px;color:var(--text-2)}
.page-title.with-image{display:grid;grid-template-columns:160px 1fr;gap:20px;align-items:center}
.collection-image{width:160px;height:160px;object-fit:cover;border-radius:var(--container-radius,12px);border:1px solid var(--border)}
@media (max-width:640px){.page-title.with-image{grid-template-columns:1fr}.facet-sort{margin-left:0}.facet[open]{flex-basis:100%}.facet-panel{position:static;margin-top:6px;box-shadow:none}}

/* ── Discounts in cart and checkout ── */
.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.discount-box{margin-bottom:14px}
.discount-entry{display:flex;gap:8px}
.discount-entry input{flex:1;height:42px;text-transform:uppercase;background:var(--bg)}
.discount-entry .btn{height:42px}
.discount-tag{display:inline-flex;align-items:center;gap:10px;margin:10px 0 0;padding:4px 6px 4px 12px;border-radius:var(--badge-radius,999px);background:var(--accent-soft);color:var(--accent-2);font-weight:700;font-size:13px;letter-spacing:.04em}
.discount-tags{display:flex;flex-wrap:wrap;gap:0 8px}
.sub-lines{display:flex;flex-direction:column;gap:6px;margin-bottom:12px;font-size:15px}
.discount-line span:last-child,.summary-discount span:last-child{color:var(--accent-2);font-weight:600}
.free-ship{color:var(--accent-2) !important;font-weight:600}
.rte{line-height:1.75;color:var(--text-2);font-size:16px}
.rte>*:first-child{margin-top:0}
.rte h2,.rte h3,.rte h4{color:var(--text);line-height:1.3;margin:1.8em 0 .5em}.rte h2{font-size:1.5em}.rte h3{font-size:1.25em}.rte h4{font-size:1.05em}
.rte p,.rte ul,.rte ol,.rte blockquote,.rte figure,.rte pre{margin:0 0 1.1em}
.rte ul,.rte ol{padding-left:1.4em}.rte li{margin:.25em 0}
.rte a{color:var(--accent);text-decoration:underline;text-underline-offset:2px}
.rte strong{color:var(--text)}
.rte blockquote{padding:.2em 0 .2em 1em;border-left:3px solid var(--accent);color:var(--text)}
.rte img{max-width:100%;height:auto;border-radius:12px}.rte figure{margin-left:0;margin-right:0}.rte figcaption{font-size:13px;color:var(--text-3);margin-top:6px;text-align:center}
.rte code{font-family:ui-monospace,Menlo,monospace;font-size:.9em;background:var(--surface-2,rgba(127,127,127,.12));padding:.1em .35em;border-radius:5px}
.rte pre{overflow:auto;background:var(--surface-2,rgba(127,127,127,.12));padding:14px;border-radius:10px}.rte pre code{background:none;padding:0}
.rte hr{border:0;border-top:1px solid var(--border);margin:2em 0}
.content-page{max-width:760px;margin:0 auto;padding:48px 20px 72px}
.content-page.wide{max-width:none}.content-page.al-center{text-align:center}
.product-grid.gallery-right .gallery{order:2}
@media (min-width:641px){.p-grid.cols-2{grid-template-columns:repeat(2,minmax(0,1fr))}.p-grid.cols-3{grid-template-columns:repeat(3,minmax(0,1fr))}.p-grid.cols-4{grid-template-columns:repeat(4,minmax(0,1fr))}.p-grid.cols-5{grid-template-columns:repeat(5,minmax(0,1fr))}}
.content-page>h1{font-size:clamp(28px,4vw,40px);line-height:1.15;margin:0 0 24px}
.content-meta{color:var(--text-3);font-size:14px;margin:-12px 0 24px;display:flex;gap:10px;flex-wrap:wrap}
.content-hero{width:100%;border-radius:16px;margin:0 0 28px;aspect-ratio:16/9;object-fit:cover}
.tag-list{display:flex;gap:6px;flex-wrap:wrap;margin-top:28px}.tag-list a{font-size:13px;padding:4px 10px;border-radius:99px;border:1px solid var(--border);color:var(--text-2)}
.blog-wrap{max-width:1100px;margin:0 auto;padding:48px 20px 72px}
.blog-wrap>h1{margin:0 0 8px}
.article-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:22px;margin-top:24px}
.article-card{display:flex;flex-direction:column;gap:10px;color:inherit;text-decoration:none}
.article-card img,.article-card .ph{width:100%;aspect-ratio:16/10;object-fit:cover;border-radius:14px;background:var(--surface-2,rgba(127,127,127,.1))}
.article-card h3{margin:0;font-size:19px;line-height:1.3;color:var(--text)}.article-card p{margin:0;color:var(--text-2);line-height:1.6}
.article-card .date{font-size:13px;color:var(--text-3)}
.article-card:hover h3{color:var(--accent)}
.pager{display:flex;justify-content:space-between;margin-top:32px}
.policy-links{display:flex;gap:6px 16px;flex-wrap:wrap;justify-content:center;margin:28px 0 0;padding-top:16px;border-top:1px solid var(--border);font-size:13px}
.policy-links a{color:var(--text-3)}.policy-links a:hover{color:var(--text)}
@media (max-width:760px){.t-blog .article-grid:not(.car){grid-template-columns:1fr !important}}
.ship-box{border:0;padding:0;margin:4px 0 14px}.ship-box legend{font-weight:600;margin-bottom:8px;padding:0}
.ship-options{display:flex;flex-direction:column;gap:8px}
.ship-opt{display:flex;align-items:center;gap:10px;padding:12px 14px;text-transform:none;letter-spacing:normal;font-size:15px;color:var(--text);border:1px solid var(--border);border-radius:12px;cursor:pointer}
.ship-opt:has(input:checked){border-color:var(--accent);background:rgba(247,147,26,.06)}
.ship-opt .ship-name{flex:1}.ship-opt .ship-price{font-weight:600}
.ship-opt .ship-sub{display:block;font-size:13px;color:var(--text-3)}
.pickup-code{font-size:18px;font-weight:700;letter-spacing:.12em}
/* Product reviews (views/reviews.tsx) */
.stars{display:inline-flex;align-items:center;gap:1px;color:#f5a524;font-size:16px;line-height:1;white-space:nowrap}
.stars.sm{font-size:13px}
.star.empty{color:var(--border-2,#3f3f46)}
.star.half{background:linear-gradient(90deg,#f5a524 50%,var(--border-2,#3f3f46) 50%);-webkit-background-clip:text;background-clip:text;color:transparent}
.stars-n{margin-left:6px;color:var(--text-2);font-size:.85em}
.p-card .stars{margin-top:4px}
.p-rating{display:inline-flex;margin:4px 0 8px;text-decoration:none}
.reviews{display:grid;gap:28px}
.reviews-sum{display:flex;align-items:center;gap:14px;flex-wrap:wrap}
.reviews-avg{font-size:40px;font-weight:700;line-height:1}
.review{padding:18px 0;border-top:1px solid var(--border)}
.review:first-child{border-top:0;padding-top:0}
.review-h{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.review-t{font-size:16px;margin:0}
.review-by{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:6px 0 8px;font-size:14px}
.review-badge{font-size:12px;color:var(--ok,#4ade80);border:1px solid currentColor;border-radius:999px;padding:1px 8px}
.review p{margin:0 0 8px;white-space:pre-line}
.review-reply{margin:10px 0 0 14px;padding:10px 14px;border-left:3px solid var(--border-2,#3f3f46);background:var(--surface);border-radius:0 8px 8px 0;font-size:14px}
.review-reply p{margin:4px 0 0}
.review-form{max-width:640px}
.review-form .field{display:flex;flex-direction:column;gap:6px;margin-bottom:14px;flex:1}
.review-form .row{display:flex;gap:14px;flex-wrap:wrap}
.review-form input[type=text],.review-form input[type=email],.review-form textarea{width:100%}
.rv-rating{border:0;padding:0;margin:0 0 14px}
.rv-rating legend{font-size:13px;color:var(--text-2);margin-bottom:6px}
.rv-stars{display:inline-flex;flex-direction:row-reverse;gap:2px}
.rv-stars input{position:absolute;opacity:0;width:1px;height:1px}
.rv-stars label{font-size:30px;line-height:1;color:var(--border-2,#3f3f46);cursor:pointer;padding:2px}
.rv-stars label:hover,.rv-stars label:hover~label,.rv-stars input:checked~label{color:#f5a524}
.rv-stars input:focus-visible+label{outline:2px solid var(--accent);outline-offset:2px;border-radius:4px}
.reviews-more{display:flex;gap:12px}
.review-write summary{display:inline-flex;list-style:none;cursor:pointer;margin-bottom:16px}.review-write summary::-webkit-details-marker{display:none}.review-write[open] summary{display:none}
`;
