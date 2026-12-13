// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { FONT_LIBRARY } from './fonts';

/** The theme editor's own styles (the admin's colours, full-screen layout). */
export const EDITOR_CSS = /* css */ `
:root{--bg:#0a0a0b;--bg-2:#0f0f11;--surface:#151518;--surface-2:#1b1b1f;--surface-3:#232329;--border:#26262d;--border-2:#34343c;
  --text:#ededf1;--text-2:#a6a6b1;--text-3:#8b8b97;--accent:#f7931a;--accent-2:#ffaa45;--accent-ink:#1b0f00;--accent-soft:rgba(247,147,26,.12);
  --sel:#3b82f6;--sel-soft:rgba(59,130,246,.14);--ok:#3ddc97;--warn:#f5c451;--bad:#ff6b6b;
  --font:ui-sans-serif,-apple-system,"Segoe UI",Inter,Roboto,"Helvetica Neue",Arial,sans-serif;color-scheme:dark}
*{box-sizing:border-box}
a:focus-visible,button:focus-visible,summary:focus-visible,[tabindex]:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.dlg:focus{outline:none}
html,body{margin:0;height:100%;background:var(--bg);color:var(--text);font:13px/1.45 var(--font);-webkit-font-smoothing:antialiased;overflow:hidden}
button,input,select,textarea{font:inherit;color:inherit}
a{color:var(--accent)}
svg{width:16px;height:16px;flex:none}
.te{display:grid;grid-template-rows:52px 1fr;grid-template-columns:288px 1fr 320px;height:100vh}
.te-loading{grid-column:1/-1;padding:40px;color:var(--text-2)}

/* Top bar */
.te-top{grid-column:1/-1;display:flex;align-items:center;gap:10px;padding:0 12px;border-bottom:1px solid var(--border);background:var(--bg-2)}
.te-title{display:flex;flex-direction:column;line-height:1.2;min-width:0}
.te-title b{font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.te-status{font-size:11.5px;color:var(--text-3)}
.te-status.dirty{color:var(--warn)}
.te-center{margin:0 auto;display:flex;align-items:center;gap:8px}
.te-right-tools{display:flex;align-items:center;gap:6px}
.tb{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:32px;padding:0 12px;border-radius:8px;border:1px solid var(--border-2);background:var(--surface-2);cursor:pointer;font-weight:600;white-space:nowrap}
.tb:hover{background:var(--surface-3)}
.tb[disabled]{opacity:.4;cursor:default}
.tb.icon{width:32px;padding:0}
.tb.primary{background:var(--accent);border-color:var(--accent);color:var(--accent-ink)}
.tb.primary:hover{background:var(--accent-2)}
.tb.plain{background:none;border-color:transparent}
.tb.plain:hover{background:var(--surface-2)}
.tb.danger{color:var(--bad)}
.seg{display:inline-flex;border:1px solid var(--border-2);border-radius:8px;overflow:hidden}
.seg button{height:30px;width:36px;border:0;background:none;cursor:pointer;display:grid;place-items:center;color:var(--text-2)}
.seg button.on{background:var(--surface-3);color:var(--text)}
.te-select{height:32px;border-radius:8px;border:1px solid var(--border-2);background:var(--surface-2);padding:0 10px;max-width:200px}

/* Sidebars */
.te-left,.te-right{overflow:auto;background:var(--bg-2);min-height:0}
.te-left{border-right:1px solid var(--border)}
.te-right{border-left:1px solid var(--border)}
.te-tabs{display:flex;gap:4px;padding:10px 10px 0;position:sticky;top:0;background:var(--bg-2);z-index:2;border-bottom:1px solid var(--border)}
.te-tabs button{flex:1;height:34px;border:0;background:none;color:var(--text-2);cursor:pointer;border-bottom:2px solid transparent;font-weight:600}
.te-tabs button.on{color:var(--text);border-bottom-color:var(--accent)}
.te-group{padding:12px 8px 4px}
.te-group h4{margin:0 6px 6px;font-size:11px;text-transform:uppercase;letter-spacing:.08em;color:var(--text-3)}
.te-note{margin:6px;padding:10px;border:1px dashed var(--border-2);border-radius:8px;color:var(--text-3);font-size:12px}
.row{display:flex;align-items:center;gap:6px;min-height:34px;padding:0 6px;border-radius:7px;cursor:pointer;color:var(--text);position:relative;user-select:none}
.row:hover{background:var(--surface-2)}
.row.sel{background:var(--sel-soft);box-shadow:inset 0 0 0 1px rgba(59,130,246,.45)}
.row.hidden .row-name{opacity:.45;text-decoration:line-through}
.row.block{padding-left:28px}
.row .caret{width:18px;height:18px;display:grid;place-items:center;border:0;background:none;cursor:pointer;color:var(--text-3);padding:0}
.row .caret.open svg{transform:rotate(90deg)}
.row .drag{cursor:grab;color:var(--text-3);display:grid;place-items:center;width:14px}
.row-name{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.row-sub{color:var(--text-3);font-size:11.5px;margin-left:4px}
.row .row-act{opacity:0;border:0;background:none;color:var(--text-2);width:24px;height:24px;border-radius:6px;cursor:pointer;display:grid;place-items:center;padding:0}
.row:hover .row-act,.row.hidden .row-act.eye,.row:focus-within .row-act{opacity:1}
.row .row-act:hover{background:var(--surface-3);color:var(--text)}
.row.drop-before::before,.row.drop-after::after{content:"";position:absolute;left:6px;right:6px;height:2px;background:var(--sel);border-radius:2px}
.row.drop-before::before{top:-1px}.row.drop-after::after{bottom:-1px}
.add{display:flex;align-items:center;gap:6px;height:32px;padding:0 8px;margin:2px 0;border:0;background:none;color:var(--accent);cursor:pointer;border-radius:7px;width:100%;font-weight:600}
.add:hover{background:var(--surface-2)}
.add.block{padding-left:28px;font-weight:500}
.cat{display:flex;align-items:center;justify-content:space-between;width:100%;height:40px;padding:0 14px;border:0;border-bottom:1px solid var(--border);background:none;cursor:pointer;color:var(--text);font-weight:600;text-align:left}
.cat:hover,.cat.sel{background:var(--surface-2)}

/* Settings panel */
.panel-h{display:flex;align-items:center;gap:8px;padding:12px 14px;border-bottom:1px solid var(--border);position:sticky;top:0;background:var(--bg-2);z-index:2}
.panel-h h3{margin:0;font-size:14px;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.panel-b{padding:14px}
.panel-empty{padding:28px 18px;color:var(--text-3);text-align:center}
.f{display:flex;flex-direction:column;gap:6px;margin-bottom:16px}
.f > label,.f .lbl{font-weight:600;color:var(--text-2);font-size:12.5px}
.f .info{font-size:11.5px;color:var(--text-3)}
.f-h{margin:20px 0 10px;padding-top:14px;border-top:1px solid var(--border);font-size:11px;text-transform:uppercase;letter-spacing:.08em;color:var(--text-3)}
.f-h:first-child{margin-top:0;padding-top:0;border-top:0}
input[type=text],input[type=url],input[type=number],select,textarea{width:100%;height:34px;padding:0 10px;border-radius:7px;border:1px solid var(--border-2);background:var(--bg);outline:none}
textarea{height:auto;min-height:84px;padding:8px 10px;resize:vertical;line-height:1.5}
textarea.code{font:12px/1.5 ui-monospace,Menlo,Consolas,monospace;min-height:220px}
input:focus,select:focus,textarea:focus{border-color:var(--sel);box-shadow:0 0 0 3px var(--sel-soft)}
.chk{display:flex;align-items:center;gap:9px;font-weight:600;color:var(--text);cursor:pointer}
.chk input{width:16px;height:16px;accent-color:var(--accent);margin:0}
.rng{display:flex;align-items:center;gap:10px}
.rng input[type=range]{flex:1;accent-color:var(--accent)}
.rng output{min-width:58px;text-align:right;color:var(--text-2);font-variant-numeric:tabular-nums}
.img-pick{display:flex;flex-direction:column;gap:8px}
.img-pick .thumb{border:1px solid var(--border-2);border-radius:8px;background:repeating-conic-gradient(#1b1b1f 0 25%,#151518 0 50%) 0 0/16px 16px;height:120px;display:grid;place-items:center;overflow:hidden;color:var(--text-3)}
.img-pick .thumb img{max-width:100%;max-height:100%;object-fit:contain}
.img-pick .acts{display:flex;gap:6px}
.list{display:flex;flex-direction:column;gap:6px}
.li{display:flex;align-items:center;gap:6px;padding:6px;border:1px solid var(--border);border-radius:8px;background:var(--surface)}
.li img{width:30px;height:30px;border-radius:5px;object-fit:contain;background:var(--surface-2)}
.li .grow{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px}
.li .grow input{height:28px}
.li.sub{margin-left:20px}
.mini{border:0;background:none;color:var(--text-2);width:24px;height:24px;border-radius:6px;cursor:pointer;display:grid;place-items:center;padding:0;flex:none}
.mini:hover{background:var(--surface-3);color:var(--text)}
.mini[disabled]{opacity:.3;cursor:default}
.panel-foot{display:flex;flex-direction:column;gap:6px;padding:14px;border-top:1px solid var(--border)}
.panel-foot .tb{width:100%;justify-content:flex-start}

/* Color schemes */
.schemes{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.sw{border:1px solid var(--border-2);border-radius:9px;padding:10px;cursor:pointer;text-align:left;display:flex;flex-direction:column;gap:6px}
.sw:hover{outline:2px solid var(--border-2)}
.sw.sel{outline:2px solid var(--sel)}
.sw .aa{font-weight:800;font-size:18px;line-height:1}
.sw .dots{display:flex;gap:4px}
.sw .dots i{width:14px;height:14px;border-radius:50%;border:1px solid rgba(127,127,127,.4)}
.sw .nm{font-size:11px;opacity:.85}
.color{display:flex;gap:8px;align-items:center}
.color input[type=color]{width:38px;height:34px;padding:2px;border-radius:7px;border:1px solid var(--border-2);background:var(--bg);cursor:pointer}
.color input[type=text]{font-family:ui-monospace,Menlo,monospace;text-transform:lowercase}
.scheme-pick{display:flex;flex-direction:column;gap:6px}
.scheme-pick .sw{flex-direction:row;align-items:center;padding:8px 10px}
.scheme-pick .sw .aa{font-size:15px}

/* Font picker */
.font-list{max-height:320px;overflow:auto;border:1px solid var(--border-2);border-radius:8px;background:var(--bg)}
.font-list button{display:flex;align-items:center;justify-content:space-between;width:100%;padding:9px 12px;border:0;border-bottom:1px solid var(--border);background:none;cursor:pointer;text-align:left}
.font-list button:hover{background:var(--surface-2)}
.font-list button.sel{background:var(--sel-soft)}
.font-list .sample{font-size:17px}
.font-list .cat-n{font-size:11px;color:var(--text-3)}
.font-list .grp{padding:8px 12px 4px;font-size:11px;text-transform:uppercase;letter-spacing:.08em;color:var(--text-3);background:var(--bg-2)}

/* Canvas */
.te-canvas{background:#1f1f24;display:flex;justify-content:center;align-items:flex-start;overflow:hidden;padding:14px;min-height:0;position:relative}
.te-frame{width:100%;height:100%;flex:none;border:0;background:#fff;border-radius:8px;box-shadow:0 10px 40px rgba(0,0,0,.45);transform-origin:0 0}
.te-canvas:not(.mobile):not(.full){justify-content:flex-start}
.te-canvas.mobile .te-frame{width:390px;border-radius:22px;border:8px solid #0a0a0b;height:100%}
.te-canvas.full{padding:0}.te-canvas.full .te-frame{border-radius:0}
.te.full{grid-template-columns:0 1fr 0}.te.full .te-left,.te.full .te-right{display:none}

/* Popovers and dialogs */
.pop{position:fixed;z-index:50;min-width:240px;max-width:320px;max-height:70vh;overflow:auto;background:var(--surface);border:1px solid var(--border-2);border-radius:10px;box-shadow:0 18px 50px rgba(0,0,0,.6);padding:6px}
.pop button{display:flex;align-items:center;gap:8px;width:100%;padding:9px 10px;border:0;background:none;border-radius:7px;cursor:pointer;text-align:left}
.pop button:hover{background:var(--surface-2)}
.pop button[disabled]{opacity:.4;cursor:default}
.pop .sub{display:block;font-size:11.5px;color:var(--text-3)}
.dlg-back{position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:60;display:grid;place-items:center;padding:20px}
.dlg{width:min(720px,100%);max-height:85vh;display:flex;flex-direction:column;background:var(--surface);border:1px solid var(--border-2);border-radius:14px;box-shadow:0 24px 70px rgba(0,0,0,.6)}
.dlg-h{display:flex;align-items:center;gap:10px;padding:14px 16px;border-bottom:1px solid var(--border)}
.dlg-h h3{margin:0;flex:1;font-size:15px}
.dlg-b{padding:16px;overflow:auto}
.dlg-f{display:flex;justify-content:flex-end;gap:8px;padding:12px 16px;border-top:1px solid var(--border)}
.grid-img{display:grid;grid-template-columns:repeat(auto-fill,minmax(110px,1fr));gap:10px}
.grid-img button{aspect-ratio:1;border:2px solid var(--border);border-radius:10px;background:var(--bg) center/contain no-repeat;cursor:pointer;padding:0;overflow:hidden}
.grid-img button:hover{border-color:var(--border-2)}
.grid-img button.sel{border-color:var(--sel)}
.grid-img img{width:100%;height:100%;object-fit:contain}
.hist{width:100%;border-collapse:collapse}
.hist td{padding:10px 6px;border-bottom:1px solid var(--border)}
.toast{position:fixed;bottom:18px;left:50%;transform:translateX(-50%);background:var(--surface-3);border:1px solid var(--border-2);padding:10px 16px;border-radius:10px;z-index:80;box-shadow:0 10px 30px rgba(0,0,0,.5)}
.toast.err{border-color:rgba(255,107,107,.5);color:#ffc9c9}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}

@media (max-width:1100px){.te{grid-template-columns:260px 1fr 290px}}
@media (max-width:860px){.te{grid-template-columns:1fr;grid-template-rows:52px 40vh 1fr 1fr}.te-canvas{grid-row:2}.te-left{grid-row:3}.te-right{grid-row:4}}

/* Font previews in the picker: latin subsets only, downloaded when shown. */
${FONT_LIBRARY.map((f) => `@font-face{font-family:"pv-${f.id}";src:url(/fonts/${f.id}/latin.woff2) format("woff2");font-weight:${f.weights[0]} ${f.weights[1]};font-display:swap}`).join('\n')}
`;
