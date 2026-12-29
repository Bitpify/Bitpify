// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * The commercial invoice of a parcel, for a carrier that makes none: a small PDF written by hand, because it is plain
 * lines of text. One of the fonts every PDF reader has, in the Latin alphabet; anything else is refused, never guessed.
 */
import { countryName } from '../../core/countries';
import { plainText } from './fedex';
import { CarrierRefused, type Customs } from './types';

type Line = { x: number; y: number; size: number; bold?: boolean; text: string };

/** Windows-1252 as PDF knows it, without the few characters it has above Latin-1. */
const latin = (v: string) => [...v].map((ch) => (ch.charCodeAt(0) < 0x100 ? ch : plainText(ch) ?? '\u0000')).join('');
const escaped = (v: string) => v.replace(/[\\()]/g, (ch) => `\\${ch}`);

/** Pages of text as a PDF, A4, in points from the lower left. */
export function textPdf(pages: Line[][]): Uint8Array {
  const objects: string[] = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${pages.map((_, i) => `${5 + i * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`,
    ...['Helvetica', 'Helvetica-Bold'].map((f) => `<< /Type /Font /Subtype /Type1 /BaseFont /${f} /Encoding /WinAnsiEncoding >>`)];
  pages.forEach((lines, i) => {
    const body = lines.map((l) => `BT /F${l.bold ? 2 : 1} ${l.size} Tf ${l.x} ${l.y} Td (${escaped(l.text)}) Tj ET`).join('\n');
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${6 + i * 2} 0 R >>`, `<< /Length ${body.length} >>\nstream\n${body}\nendstream`);
  });
  let out = '%PDF-1.4\n';
  const at = objects.map((o, i) => { const n = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return n; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  // One character is one byte: the text is Latin-1 by now.
  return Uint8Array.from(out, (ch) => ch.charCodeAt(0));
}

export interface Party { lines: string[]; country: string }
const REASON = { sale: 'Sale of goods', gift: 'Gift, not for sale', sample: 'Commercial sample' } as const;
const amount = (cents: number) => (cents / 100).toFixed(2);
const cut = (v: string, n: number) => (v.length > n ? `${v.slice(0, n - 1)}.` : v);

export function commercialInvoice(q: { number: string; date: string; from: Party; to: Party; customs: Customs; weightG: number }): Uint8Array {
  const pages: Line[][] = [];
  let page: Line[] = [], y = 0;
  const t = (x: number, text: string, bold = false, size = 9) => {
    const v = latin(text);
    if (v.includes('\u0000')) throw new CarrierRefused(`The customs invoice takes only Latin letters. Write “${text.slice(0, 40)}” in Latin letters.`);
    page.push({ x, y, size, bold, text: v });
  };
  const columns = () => { for (const [x, h] of [[50, 'Description'], [262, 'HS code'], [325, 'Origin'], [402, 'Qty'], [432, 'Unit value'], [495, 'Value']] as const) t(x, h, true); y -= 14; };
  const start = () => { page = []; pages.push(page); y = 790; t(50, 'COMMERCIAL INVOICE', true, 15); t(400, q.number); y -= 13; t(400, `Date: ${q.date}`); y -= 25; };
  start();
  const top = y;
  for (const [x, title, p] of [[50, 'Sender', q.from], [310, 'Recipient', q.to]] as const) {
    y = top; t(x, title, true); y -= 13;
    for (const l of [...p.lines.filter(Boolean), countryName(p.country)]) { t(x, cut(l, 52)); y -= 12; }
  }
  y = top - 13 - 12 * (Math.max(q.from.lines.filter(Boolean).length, q.to.lines.filter(Boolean).length) + 1) - 12;
  const c = q.customs;
  t(50, `Reason for export: ${REASON[c.reason]}`); t(310, `Terms: ${c.dutiesBy === 'shop' ? 'DDP, duties and taxes paid by the sender' : 'DAP, duties and taxes paid by the recipient'}`); y -= 12;
  t(50, `Weight of the parcel: ${(q.weightG / 1000).toFixed(2)} kg`); t(310, `Currency: ${c.currency}`); y -= 24;
  columns();
  for (const l of c.lines) {
    if (y < 90) { start(); columns(); }
    t(50, cut(l.description, 42)); t(262, l.hsCode); t(325, cut(countryName(l.origin), 15)); t(402, String(l.quantity)); t(432, amount(l.unitCents)); t(495, amount(l.unitCents * l.quantity)); y -= 13;
  }
  if (y < 150) { start(); }
  y -= 8;
  const goods = c.lines.reduce((n, l) => n + l.unitCents * l.quantity, 0);
  for (const [label, cents] of [['Goods', goods], ['Shipping', c.postageCents], ['Total', goods + c.postageCents]] as const) { t(402, label, label === 'Total'); t(495, `${amount(cents)} ${c.currency}`, label === 'Total'); y -= 13; }
  y -= 22;
  t(50, 'I declare that this invoice shows the actual value of the goods and that all details are true and correct.'); y -= 40;
  t(50, 'Date and signature: ____________________________________');
  return textPdf(pages);
}
