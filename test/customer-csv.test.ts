// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_CUSTOMER_ROWS, planCustomerImport } from "../src/core/customerCsv.ts";

test("a valid file plans one customer per email, lowercased and cleaned", () => {
  const p = planCustomerImport("email,first_name,last_name,phone\r\nAda@Example.com,  Ada ,Lovelace,+44 20\r\nbob@example.com,Bob,,\r\n");
  assert.deepEqual(p.errors, []);
  assert.deepEqual(p.customers.map((c) => [c.email, c.firstName, c.lastName, c.phone]), [["ada@example.com", "Ada", "Lovelace", "+44 20"], ["bob@example.com", "Bob", "", ""]]);
});

test("only email is required; unknown columns are ignored with a note", () => {
  const p = planCustomerImport("email,vip\r\nada@example.com,yes\r\n");
  assert.deepEqual(p.errors, []);
  assert.equal(p.customers.length, 1);
  assert.match(p.warnings[0], /vip/);
  assert.equal(planCustomerImport("name\r\nAda\r\n").errors.length, 1);
});

test("bad emails are reported with their line, and repeated ones are counted once", () => {
  const p = planCustomerImport("email\r\nnot-an-email\r\nada@example.com\r\nADA@example.com\r\n\r\nfoo@bar\r\n");
  assert.deepEqual(p.errors.map((e) => e.line), [2, 5]);
  assert.equal(p.customers.length, 1);
  assert.equal(p.duplicates, 1);
});

test("spreadsheet formula guards are undone and control characters are stripped", () => {
  const p = planCustomerImport("email,first_name\r\nada@example.com,'=HYPERLINK(1)\r\nbob@example.com,Bo\u0007b\r\n");
  assert.equal(p.customers[0].firstName, "=HYPERLINK(1)");
  assert.equal(p.customers[1].firstName, "Bo b");
});

test("limits: empty file, no rows, too many rows", () => {
  assert.equal(planCustomerImport("").errors.length, 1);
  assert.equal(planCustomerImport("email\r\n").errors.length, 1);
  const rows = Array.from({ length: MAX_CUSTOMER_ROWS + 1 }, (_, i) => `u${i}@example.com`).join("\r\n");
  assert.equal(planCustomerImport(`email\r\n${rows}\r\n`).errors.length, 1);
});
