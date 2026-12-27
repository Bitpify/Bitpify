// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { readdirSync, readFileSync } from "node:fs";

/** Split a migration file on semicolons that are outside BEGIN/END blocks. */
export function sqlStatements(sql: string): string[] {
  const source = sql
    // Tolerate a CRLF checkout even though .gitattributes keeps files LF:
    // a line ending in CR would otherwise defeat the comment stripping below.
    .replace(/\r\n/g, "\n")
    .split("\n")
    // Drop `--` comments (whole-line and trailing). No migration has `--` inside a string.
    .map((line) => line.replace(/--.*$/, ""))
    .join("\n");
  const statements: string[] = [];
  let current = "";
  let depth = 0;
  for (const token of source.split(/(\s+|;)/)) {
    if (/^begin$/i.test(token)) depth += 1;
    if (/^end$/i.test(token)) depth = Math.max(0, depth - 1);
    if (token === ";" && depth === 0) {
      const statement = current.trim();
      if (statement) statements.push(statement);
      current = "";
      continue;
    }
    current += token;
  }
  const tail = current.trim();
  if (tail) statements.push(tail);
  return statements;
}

export function migrationFiles(): string[] {
  return readdirSync("migrations")
    .filter((name) => name.endsWith(".sql"))
    .sort()
    .map((name) => `migrations/${name}`);
}

export async function applyMigrations(db: {
  prepare(sql: string): { run(): Promise<unknown> };
}): Promise<void> {
  for (const file of migrationFiles()) {
    for (const statement of sqlStatements(readFileSync(file, "utf8"))) {
      await db.prepare(statement).run();
    }
  }
  // TEST_LOCATIONS=1 runs any suite in a shop with two stock locations (migrations/0073): results must not change.
  if (process.env.TEST_LOCATIONS) {
    await db.prepare("INSERT INTO stock_locations (name, created_at) VALUES ('A', 0)").run();
    await db.prepare("INSERT INTO stock_locations (name, position, created_at) VALUES ('B', 1, 0)").run();
    // Suites that empty the orders table between tests.
    await db.prepare("CREATE TRIGGER test_orders_deleted BEFORE DELETE ON orders BEGIN DELETE FROM order_stock WHERE order_id = OLD.id; END").run();
  }
}
