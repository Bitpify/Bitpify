// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

// Keyboard and focus rules axe can't see from a static page (the end-to-end run scans the rendered HTML).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : /\.(tsx?|js)$/.test(p) ? [p] : []; });
const files = [...walk("src"), ...walk("public/js")].map((f) => [f, readFileSync(f, "utf8")] as const);

test("every stylesheet shows a focus ring on links and buttons", () => {
  for (const f of ["src/views/css.ts", "src/theme/editorCss.ts"]) {
    const css = readFileSync(f, "utf8");
    assert.match(css, /a:focus-visible,button:focus-visible[^{]*\{outline:2px solid/, f);
  }
});

test("no positive tabindex: the tab order follows the page", () => {
  for (const [f, src] of files) assert.doesNotMatch(src, /tabindex[=:]\s*["'{]?\s*[1-9]|tabIndex\s*[=:]\s*\{?\s*[1-9]/, f);
});

test("every modal dialog is labelled and says it is modal", () => {
  let n = 0;
  for (const [f, src] of files) {
    for (const m of src.matchAll(/role[=:]\s*["']dialog["']/g)) {
      n++;
      const around = src.slice(m.index!, m.index! + 300);
      assert.match(around, /aria-modal/, `${f}: dialog without aria-modal`);
      assert.match(around, /aria-label(ledby)?/, `${f}: dialog without a label`);
    }
  }
  assert.ok(n >= 2, "the cart drawer and the editor dialog are found");
});

test("the editor's dialog and menu handle the keyboard", () => {
  const js = readFileSync("public/js/theme-editor.js", "utf8");
  const dlg = js.slice(js.indexOf("function dialog("), js.indexOf("var popEl"));
  for (const want of ["'Escape'", "'Tab'", "from.focus()", ".focus();"]) assert.ok(dlg.includes(want), `dialog: ${want}`);
  const pop = js.slice(js.indexOf("function popover("), js.indexOf("function closePopOutside"));
  for (const want of ["'Escape'", "'ArrowDown'", "'ArrowUp'", "popFrom.focus()"]) assert.ok(pop.includes(want), `menu: ${want}`);
});
