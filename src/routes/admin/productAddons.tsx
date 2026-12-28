// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** Product page → Add-ons (core/addons.ts): engraving, a gift box, a certificate. Its own form, mounted at /admin/products. */
import { Hono } from 'hono';
import { ADDON_KINDS, MAX_ADDON_TEXT, MAX_ADDONS, parseAddons, type Addon, type AddonKind } from '../../core/addons';
import { bundleNames, bundlesUsing } from '../../core/bundles';
import { CURRENCY, getProduct, type Product } from '../../core/catalog';
import { htmlCacheBump } from '../../core/htmlCacheVersion';
import { flash } from '../../lib/auth';
import { addonsFromForm, choicesText, priceText } from '../../lib/addons';
import type { AppEnv } from '../../types';
import { logActivity } from './common';

const r = new Hono<AppEnv>();
export default r;

const KIND_LABEL: Record<AddonKind, string> = { text: 'Text the buyer types', choice: 'A choice from a list', check: 'A yes or no box' };

const Row = ({ p, a, i }: { p: Product; a: Addon | null; i: number }) => {
  const unit = p.priceUnit === 'btc' ? 'BTC' : CURRENCY;
  return (
    <fieldset class="addon-edit">
      <legend class="lbl">{a ? a.name : 'New add-on'}</legend>
      <input type="hidden" name={`id_${i}`} value={a?.id ?? ''} />
      <div class="row">
        <div class="field"><label for={`ao-name-${i}`}>Name</label><input id={`ao-name-${i}`} type="text" name={`name_${i}`} value={a?.name ?? ''} maxlength={80} placeholder={a ? '' : 'Engraving'} /></div>
        <div class="field"><label for={`ao-kind-${i}`}>What the buyer fills in</label><select id={`ao-kind-${i}`} name={`kind_${i}`}>{ADDON_KINDS.map((k) => <option value={k} selected={(a?.kind ?? 'text') === k}>{KIND_LABEL[k]}</option>)}</select></div>
      </div>
      <div class="row">
        <div class="field" data-when={`ao-kind-${i}`} data-when-value="text check"><label for={`ao-price-${i}`}>Price ({unit})</label><input id={`ao-price-${i}`} type="text" inputmode="decimal" name={`price_${i}`} value={a ? priceText(p.priceUnit, a.price) : ''} placeholder="Free" /></div>
        <div class="field" data-when={`ao-kind-${i}`} data-when-value="text"><label for={`ao-max-${i}`}>Longest text, in characters</label><input id={`ao-max-${i}`} type="number" name={`max_${i}`} min="1" max={MAX_ADDON_TEXT} value={String(a?.kind === 'text' ? a.max : 20)} /></div>
      </div>
      <div class="field" data-when={`ao-kind-${i}`} data-when-value="choice"><label for={`ao-choices-${i}`}>Choices, one per line</label><textarea id={`ao-choices-${i}`} name={`choices_${i}`} rows={4} placeholder={'Oak box\nWalnut box = 15.00'}>{choicesText(p.priceUnit, a)}</textarea><span class="hint">Add “= price” for a choice that costs extra, in {unit}.</span></div>
      <div class="field"><label for={`ao-help-${i}`}>Help text (optional)</label><input id={`ao-help-${i}`} type="text" name={`help_${i}`} value={a?.help ?? ''} maxlength={200} /></div>
      <div class="hstack">
        <label class="check"><input type="checkbox" name={`required_${i}`} value="1" checked={!!a?.required} /> The buyer has to fill it in</label>
        {a ? <label class="check"><input type="checkbox" name={`remove_${i}`} value="1" /> Remove</label> : null}
      </div>
    </fieldset>
  );
};

export const AddonsCard = ({ p }: { p: Product }) => {
  const list = parseAddons(p.addonsRaw);
  const rows: (Addon | null)[] = list.length < MAX_ADDONS ? [...list, null] : list;
  return (
    <section class="card" id="addons" aria-labelledby="addons-h">
      <div class="card-h"><h2 id="addons-h">Add-ons</h2>{list.length ? <span class="muted">{list.length}</span> : null}</div>
      <details open={!!list.length}>
        <summary>{list.length ? 'What buyers can add' : 'Offer an engraving, a gift box or another extra'}</summary>
        <p class="hint">Buyers fill these in on the product page, for each piece. An add-on has no stock of its own. Discounts and price rules lower the product’s price only, never an add-on. Changing one here does not change orders already placed.</p>
        <form method="post" action={`/admin/products/${p.slug}/addons`}>
          <input type="hidden" name="was" value={p.addonsRaw ?? '[]'} />
          {rows.map((a, i) => <Row p={p} a={a} i={i} />)}
          <p class="hint">Up to {MAX_ADDONS} per product. Leave the name of the new one empty to add nothing. Save to get another empty one.</p>
          <button class="btn" type="submit">Save add-ons</button>
        </form>
      </details>
    </section>
  );
};

r.post('/:slug/addons', async (c) => {
  const p = await getProduct(c.env.DB, c.req.param('slug'));
  if (!p) return c.notFound();
  const no = (error: string) => { flash(c, 'err', error); return c.redirect(`/admin/products/${p.slug}#addons`, 303); };
  const b = await c.req.parseBody();
  const res = addonsFromForm(b, p.priceUnit, parseAddons(p.addonsRaw));
  if (!res.ok) return no(res.error);
  if (res.list.length && p.giftCard) return no('A gift card can’t have add-ons.');
  if (res.list.some((a) => a.required)) {
    // Nobody fills it in when the product is sold inside a bundle.
    const within = await bundlesUsing(c.env.DB, p.slug);
    if (within.length) return no(`This product is part of ${bundleNames(within)}, where nobody can fill in a required add-on. Make it optional, or put the add-on on the bundle.`);
  }
  const raw = res.list.length ? JSON.stringify(res.list) : '[]';
  // `was`: what the page showed, so two people editing at once don't undo each other.
  const done = await c.env.DB.prepare('UPDATE products SET addons = ?2, updated_at = ?3 WHERE slug = ?1 AND addons = ?4 AND price_unit = ?5')
    .bind(p.slug, raw, Date.now(), String(b.was ?? ''), p.priceUnit).run();
  if (!done.meta.changes) return no('The add-ons were changed in another window meanwhile. Look at them and save again.');
  await htmlCacheBump(c.env.DB).run();
  await logActivity(c, res.list.length ? `add-ons saved: ${p.slug} (${res.list.map((a) => a.name).join(', ')})` : `add-ons removed: ${p.slug}`);
  flash(c, 'ok', res.list.length ? 'Add-ons saved.' : 'No add-ons on this product.');
  return c.redirect(`/admin/products/${p.slug}#addons`, 303);
});
