// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { parseCsv } from './productCsv.ts';

/**
 * Customer import: a CSV of people (email, first_name, last_name, phone) becomes customer accounts.
 * Imported accounts have no usable password and an unconfirmed email: the person sets a password with
 * "Forgot password" on the sign-in page, which also confirms the email. Nothing here subscribes anyone
 * to marketing email. Pure: the caller checks which emails already exist.
 */
export const CUSTOMER_CSV_COLUMNS = ['email', 'first_name', 'last_name', 'phone'] as const;
export const MAX_CUSTOMER_CSV_BYTES = 500_000;
export const MAX_CUSTOMER_ROWS = 1000;

export type PlannedCustomer = { line: number; email: string; firstName: string; lastName: string; phone: string };
export type CustomerPlan = { customers: PlannedCustomer[]; errors: { line: number; message: string }[]; warnings: string[]; duplicates: number };

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;
const clean = (v: string | undefined, max: number) => (v ?? '').replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const unguard = (v: string) => v.replace(/^'(?=[=+\-@\t\r])/, '');

export function planCustomerImport(text: string): CustomerPlan {
  const plan: CustomerPlan = { customers: [], errors: [], warnings: [], duplicates: 0 };
  const err = (line: number, message: string) => { plan.errors.push({ line, message }); };
  if (new TextEncoder().encode(text).length > MAX_CUSTOMER_CSV_BYTES) { err(1, `The file is larger than ${MAX_CUSTOMER_CSV_BYTES / 1000} KB. Split it.`); return plan; }
  let rows: string[][];
  try { rows = parseCsv(text); } catch (e) { err(1, e instanceof Error ? e.message : 'Not a CSV file.'); return plan; }
  if (!rows.length) { err(1, 'The file is empty.'); return plan; }
  const header = rows[0].map((h) => unguard(h).trim().toLowerCase());
  const col = new Map<string, number>();
  header.forEach((h, i) => { if (h && !col.has(h)) col.set(h, i); });
  if (!col.has('email')) { err(1, 'The first row must be the column names, including "email".'); return plan; }
  const unknown = header.filter((h) => h && !(CUSTOMER_CSV_COLUMNS as readonly string[]).includes(h));
  if (unknown.length) plan.warnings.push(`Ignored columns: ${[...new Set(unknown)].join(', ')}.`);
  const data = rows.slice(1).map((cells, i) => ({ cells, line: i + 2 })).filter((r) => r.cells.some((c) => c.trim() !== ''));
  if (!data.length) { err(1, 'There are no customer rows.'); return plan; }
  if (data.length > MAX_CUSTOMER_ROWS) { err(1, `At most ${MAX_CUSTOMER_ROWS} rows per file (this has ${data.length}).`); return plan; }
  const get = (cells: string[], name: string) => (col.has(name) ? unguard(cells[col.get(name)!] ?? '') : '');
  const seen = new Set<string>();
  for (const { cells, line } of data) {
    const email = clean(get(cells, 'email'), 254).toLowerCase();
    if (!EMAIL.test(email)) { err(line, `"${email.slice(0, 60)}" is not a valid email address.`); continue; }
    if (seen.has(email)) { plan.duplicates++; continue; }
    seen.add(email);
    plan.customers.push({ line, email, firstName: clean(get(cells, 'first_name'), 60), lastName: clean(get(cells, 'last_name'), 60), phone: clean(get(cells, 'phone'), 30) });
  }
  return plan;
}
