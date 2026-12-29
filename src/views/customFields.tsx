// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
/**
 * Custom field values on the storefront (core/customFields.ts). Everything is rendered as text, which JSX escapes;
 * a web address is checked again here before it becomes a link, whatever is in the database.
 */
import type { FC } from 'hono/jsx';
import { raw } from 'hono/html';
import { entryPath, tableRows, type EntryField, type ShownEntry } from '../core/contentTypes';
import { safeFieldUrl, type FieldValue } from '../core/customFields';
import { renderMarkdown } from '../core/markdown';
import { productImageUrl } from '../core/catalog';
import { dateLocale, numberLocale, t } from '../i18n/index.ts';

/** A table someone typed or pasted: the first row heads the columns. */
const TextTable: FC<{ text: string; label: string }> = ({ text, label }) => {
  const [head, ...body] = tableRows(text), wide = Math.max(...[head ?? [], ...body].map((r) => r.length)), cells = Array.from({ length: wide }, (_, i) => i);
  return <div class="entry-table"><table aria-label={label}><thead><tr>{cells.map((i) => <th scope="col">{head?.[i] ?? ''}</th>)}</tr></thead><tbody>{body.map((r) => <tr>{cells.map((i) => (i === 0 ? <th scope="row">{r[0] ?? ''}</th> : <td>{r[i] ?? ''}</td>))}</tr>)}</tbody></table></div>;
};

const EntryValue: FC<{ f: EntryField; value: string }> = ({ f, value }) => (f.type === 'markdown' ? <div class="prose">{raw(renderMarkdown(value))}</div> : f.type === 'table' ? <TextTable text={value} label={f.label} /> : <FieldText field={{ type: f.type, value }} />);
const LONG = new Set(['long_text', 'markdown', 'table']);
/** What an entry says: short fields as a list, long ones under their names. One long field alone needs no name. */
export const EntryBody: FC<{ e: ShownEntry }> = ({ e }) => {
  const filled = e.of.fields.filter((f) => e.fields[f.key]), short = filled.filter((f) => !LONG.has(f.type)), long = filled.filter((f) => LONG.has(f.type));
  return (
    <>
      {short.length ? <dl class="specs custom-fields">{short.map((f) => <div data-field={f.key}><dt>{f.label}</dt><dd><EntryValue f={f} value={e.fields[f.key]!} /></dd></div>)}</dl> : null}
      {long.map((f) => <div class="entry-part" data-field={f.key}>{filled.length > 1 ? <h3>{f.label}</h3> : null}<EntryValue f={f} value={e.fields[f.key]!} /></div>)}
    </>
  );
};
/** Entries of a type without pages: each opens where it is. */
export const EntryRows: FC<{ entries: readonly ShownEntry[]; label?: string; openFirst?: boolean }> = ({ entries, label, openFirst }) => (
  <>{entries.map((e, i) => <details class="entry-open" open={openFirst && i === 0}><summary>{label ? <><span>{label}</span>: {e.title}</> : e.title}</summary><div class="entry-in">{e.image ? <img src={productImageUrl(e.image)} alt="" loading="lazy" decoding="async" /> : null}<EntryBody e={e} /></div></details>)}</>
);
const paged = (f: Pick<FieldValue, 'entries'>) => !!f.entries?.[0]?.of.pages;

export const FieldText: FC<{ field: Pick<FieldValue, 'type' | 'value' | 'entries'> }> = ({ field: f }) => {
  if (f.type === 'entries') return paged(f) ? <>{f.entries!.map((e, i) => <>{i ? ', ' : ''}<a href={entryPath(e.type, e.handle)}>{e.title}</a></>)}</> : <EntryRows entries={f.entries ?? []} />;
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
  const opens = fields.filter((f) => f.type === 'entries' && !paged(f));
  const short = fields.filter((f) => f.type !== 'long_text' && !opens.includes(f));
  const long = fields.filter((f) => f.type === 'long_text');
  return (
    <>
      {short.length ? <dl class="specs custom-fields">{short.map((f) => <div data-field={f.key}><dt class={labels ? undefined : 'sr-only'}>{f.label}</dt><dd><FieldText field={f} /></dd></div>)}</dl> : null}
      {opens.map((f) => <div class="entry-field" data-field={f.key}><EntryRows entries={f.entries!} label={labels ? f.label : undefined} /></div>)}
      {long.map((f) => <div class="custom-long" data-field={f.key}>{labels ? <h2>{f.label}</h2> : null}<FieldText field={f} /></div>)}
    </>
  );
};
