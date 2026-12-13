// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
/**
 * Custom field values on the storefront (core/customFields.ts). Everything is rendered as text, which JSX escapes;
 * a web address is checked again here before it becomes a link, whatever is in the database.
 */
import type { FC } from 'hono/jsx';
import { safeFieldUrl, type FieldValue } from '../core/customFields';
import { dateLocale, numberLocale, t } from '../i18n/index.ts';

export const FieldText: FC<{ field: FieldValue }> = ({ field: f }) => {
  if (f.type === 'yes_no') return <>{f.value === '1' ? t('Yes') : t('No')}</>;
  if (f.type === 'number') {
    const n = Number(f.value);
    return <>{Number.isFinite(n) ? n.toLocaleString(numberLocale(), { maximumFractionDigits: 6 }) : f.value}</>;
  }
  if (f.type === 'date') {
    const d = new Date(`${f.value}T00:00:00Z`);
    return <>{Number.isNaN(d.getTime()) ? f.value : <time datetime={f.value}>{d.toLocaleDateString(dateLocale(), { timeZone: 'UTC', year: 'numeric', month: 'long', day: 'numeric' })}</time>}</>;
  }
  if (f.type === 'url') {
    const href = safeFieldUrl(f.value);
    return href ? <a href={href} rel="noopener noreferrer">{href.replace(/^https?:\/\//i, '').replace(/(.)\/$/, '$1')}</a> : <>{f.value}</>;
  }
  if (f.type === 'long_text') return <>{f.value.split(/\n{2,}/).map((p) => <p>{p}</p>)}</>;
  return <>{f.value}</>;
};

/** Short fields as a table like the specifications, long texts under their own headings. */
export const FieldList: FC<{ fields: FieldValue[]; labels?: boolean }> = ({ fields, labels = true }) => {
  const short = fields.filter((f) => f.type !== 'long_text');
  const long = fields.filter((f) => f.type === 'long_text');
  return (
    <>
      {short.length ? <dl class="specs custom-fields">{short.map((f) => <div data-field={f.key}><dt class={labels ? undefined : 'sr-only'}>{f.label}</dt><dd><FieldText field={f} /></dd></div>)}</dl> : null}
      {long.map((f) => <div class="custom-long" data-field={f.key}>{labels ? <h2>{f.label}</h2> : null}<FieldText field={f} /></div>)}
    </>
  );
};
