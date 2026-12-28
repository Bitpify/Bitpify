// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * The till (routes/admin/pos.tsx), on top of the admin stylesheet, whose colours it uses. Full screen, touch targets of
 * at least 48px, one column down to 320px wide; from 900px the sale sits beside the products.
 */
export const POS_CSS = /* css */ `
body.pos{background:var(--surface-2);font-size:16px;min-height:100vh;display:flex;flex-direction:column}
.pos [hidden]{display:none!important}
.pos .btn{min-height:48px;height:auto;padding:8px 16px;font-size:16px;border-radius:12px;white-space:normal}
.pos .btn-lg{min-height:60px;font-size:19px}
.pos input:not([type=checkbox]):not([type=radio]),.pos select{height:48px;font-size:16px;border-radius:12px}
.pos h1{font-size:18px}.pos h2{font-size:17px}
.pos-top{position:sticky;top:0;z-index:5;display:flex;align-items:center;gap:8px;padding:8px 10px;background:var(--frame);color:#fff}
.pos-top h1{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pos-top .btn{background:var(--frame-3);color:#fff;box-shadow:none}
.pos-top select{width:auto;max-width:38vw;flex:none}
/* Over the page, not in it: a message must never move the products under a finger. */
.pos-msg{position:fixed;top:64px;left:0;right:0;z-index:6;pointer-events:none}
.pos-msg .pos-note{pointer-events:auto;display:flex;align-items:center;gap:8px;max-width:720px;margin:8px auto;width:calc(100% - 20px);box-shadow:0 6px 24px rgba(0,0,0,.18)}
.pos-msg .pos-note span{flex:1}.pos-msg .btn{flex:none;min-width:48px;padding:0;font-size:22px;background:none;box-shadow:none;color:inherit}
.pos-note{margin:10px;padding:12px 14px;border-radius:12px;background:var(--bad-soft);color:var(--bad);font-weight:600}
.pos-note.is-ok{background:var(--ok-soft);color:var(--ok)}
.pos-main{flex:1;display:grid;grid-template-columns:minmax(0,1fr)}
.pos-pick{padding:10px 10px 96px;min-width:0}
.pos-tools{display:grid;grid-template-columns:minmax(0,1fr);gap:8px;margin:0 0 10px}
.pos-grid{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:10px}
.pos-item{width:100%;height:100%;min-height:132px;display:flex;flex-direction:column;gap:4px;padding:8px;border:1px solid var(--border-2);border-radius:14px;background:var(--surface);color:var(--text);font:600 15px/1.3 var(--font);text-align:left;cursor:pointer}
.pos-item:active{background:var(--surface-3)}
.pos-item[aria-disabled=true]{color:var(--text-2);background:var(--surface-2)}
.pos-item img{width:100%;height:84px;object-fit:contain;border-radius:8px;background:#fff}
.pos-item span{font-weight:500;font-size:14px;color:var(--text-2)}
.pos-item .pos-name{font-weight:600;font-size:15px;color:inherit;overflow-wrap:anywhere}
.pos-empty{padding:28px 12px;text-align:center;color:var(--text-2)}
.pos-cart{background:var(--surface);padding:12px 12px 24px;border:0;margin:0;min-width:0}
.pos-cart fieldset{border:0;margin:0;padding:0;min-width:0}
.pos-lines{list-style:none;margin:0 0 8px;padding:0}
.pos-lines li{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:4px 10px;align-items:center;padding:10px 0;border-bottom:1px solid var(--border)}
.pos-extra-text{display:block;font-weight:400;font-size:13px}
.pos-extras{display:grid;gap:12px;margin:12px 0;max-height:60vh;overflow:auto}.pos-extras input:not([type=checkbox]),.pos-extras select{width:100%;min-height:44px}
.pos-lines .pos-name{overflow-wrap:anywhere;font-weight:600;text-align:left}
.pos-qty{display:flex;align-items:center;gap:6px}
.pos-qty .btn{width:48px;padding:0;font-size:22px}
.pos-qty output{min-width:34px;text-align:center;font-weight:650;font-size:18px}
.pos-extra{margin:10px 0}.pos-extra summary{padding:13px 0;cursor:pointer;font-weight:600}
.pos-back-box{padding:12px;margin:0 0 12px;border-radius:12px;background:var(--info-soft)}.pos-acts-row{display:flex;flex-wrap:wrap;gap:8px}
.pos-note.is-back{background:var(--info-soft);color:var(--text);text-align:left;margin:0 0 14px;font-weight:500}
.pos-tips{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 12px}
.pos-tips .btn[aria-pressed=true]{background:var(--accent-soft);box-shadow:inset 0 0 0 2px var(--accent)}
.pos-tips input{flex:1 1 120px;width:auto}
.pos-sum{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:4px 12px;margin:0 0 12px}
.pos-sum dt{color:var(--text-2)}.pos-sum dd{margin:0;text-align:right;font-variant-numeric:tabular-nums}
.pos-sum .grand{font-size:24px;font-weight:700;color:var(--text)}
.pos-sum .pos-sum-note{grid-column:1/-1;font-size:14px}
.pos-bar{position:sticky;bottom:0;z-index:4;padding:8px 10px;background:var(--surface);border-top:1px solid var(--border-2)}
.pos-pay{max-width:560px;width:100%;margin:0 auto;padding:14px;text-align:center}
.pos-state{border-radius:16px;padding:16px;margin:0 0 14px;background:var(--surface-3)}
.pos-state h2{font-size:26px;line-height:1.2}.pos-state p{margin:6px 0 0}
.pos-state.t-ok{background:var(--ok);color:#fff}.pos-state.t-ok h2{font-size:34px}
.pos-state.t-info{background:var(--info-soft);color:var(--info)}.pos-state.t-warn{background:var(--warn-soft);color:var(--warn)}.pos-state.t-bad{background:var(--bad-soft);color:var(--bad)}
.pos-qr{display:block;width:min(100%,360px);height:auto;margin:0 auto 10px;border-radius:12px;background:#fff}
.pos-btc{font-size:24px;font-weight:700;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.pos-fiat{font-size:20px;font-weight:600;color:var(--text-2)}
.pos-acts{display:grid;gap:10px;margin:14px 0}
.pos-sales{list-style:none;margin:0;padding:0;text-align:left}
.pos-sales button{width:100%;display:grid;grid-template-columns:minmax(0,1fr) auto;gap:4px 10px;align-items:center;min-height:64px;padding:10px 12px;margin:0 0 8px;border:1px solid var(--border-2);border-radius:12px;background:var(--surface);color:var(--text);font:500 15px/1.35 var(--font);text-align:left;cursor:pointer}
.pos dialog.modal{max-height:calc(100vh - 24px)}.pos-variants{display:grid;gap:8px;margin:12px 0;max-height:60vh;overflow:auto}
.pos-variants .btn{justify-content:space-between;text-align:left}
@media (min-width:900px){
  .pos-main{grid-template-columns:minmax(0,1fr) 400px}
  .pos-pick{padding:14px}.pos-tools{grid-template-columns:minmax(0,1fr) 220px}
  .pos-cart{border-left:1px solid var(--border-2);position:sticky;top:64px;align-self:start;height:calc(100vh - 64px);overflow:auto}
  .pos-bar,.pos-back{display:none}
}
`;
