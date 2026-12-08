// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

// Colour contrast (WCAG 2.x AA, 4.5:1 for text). axe in the end-to-end run has no layout or stylesheet, so it can't
// check contrast: these tests do it from the colours themselves (theme/contrast.ts mirrors css.ts's OKLab mixing).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { AA, contrast, mixOklab, mutedMix, SURFACE_PCTS } from "../src/theme/contrast.ts";
import { DEFAULT_SCHEMES } from "../src/theme/defaults.ts";
import { themeCss } from "../src/theme/css.ts";
import { defaultTheme } from "../src/theme/defaults.ts";

const r = (n: number) => Math.round(n * 100) / 100;

test("the maths matches known values", () => {
  assert.equal(r(contrast("#000000", "#ffffff")), 21);
  assert.equal(r(contrast("#777777", "#ffffff")), 4.48);
  assert.deepEqual(mixOklab("#ff0000", 100, "#0000ff").map((v) => Math.round(v * 255)), [255, 0, 0]);
  assert.deepEqual(mixOklab("#ff0000", 0, "#0000ff").map((v) => Math.round(v * 255)), [0, 0, 255]);
});

test("every built-in scheme reaches AA: text, muted text, buttons and links", () => {
  for (const s of DEFAULT_SCHEMES) {
    const { text2, text3 } = mutedMix(s);
    const t2 = mixOklab(s.text, text2, s.background), t3 = mixOklab(s.text, text3, s.background);
    const checks: [string, number][] = [
      ["text on background", contrast(s.text, s.background)],
      ["--text-2 on background", contrast(t2, s.background)],
      ["--text-3 on background", contrast(t3, s.background)],
      ...SURFACE_PCTS.flatMap((p, i): [string, number][] => {
        const panel = mixOklab(s.background, p, s.text), name = ["--surface", "--surface-2", "--surface-3"][i];
        return [[`text on ${name}`, contrast(s.text, panel)], [`--text-2 on ${name}`, contrast(t2, panel)], [`--text-3 on ${name}`, contrast(t3, panel)]];
      }),
      ["button text on accent", contrast(s.accentText, s.accent)],
      ["accent (links, prices) on background", contrast(s.accent, s.background)],
    ];
    for (const [what, ratio] of checks) assert.ok(ratio >= AA, `${s.name}: ${what} is ${r(ratio)}:1`);
    assert.ok(text2 > text3, `${s.name}: --text-2 stays stronger than --text-3`);
  }
});

test("muted text follows the scheme: a low-contrast scheme gets stronger shades, never below AA", () => {
  assert.deepEqual(mutedMix({ background: "#0a0a0b", text: "#ededf1" }), { text2: 76, text3: 62 }, "a high-contrast scheme keeps the defaults");
  const orange = mutedMix({ background: "#f7931a", text: "#1b0f00" });
  assert.ok(orange.text3 > 62, "Bitcoin orange needs more");
  assert.deepEqual(mutedMix({ background: "#777777", text: "#ffffff" }), { text2: 100, text3: 100 }, "text that can't reach AA itself is not muted further");
});

test("the stylesheet uses the computed shades", () => {
  const css = themeCss(defaultTheme({ store_name: "Shop", announcement: "", contact_email: "" } as any));
  for (const s of DEFAULT_SCHEMES) {
    const { text2, text3 } = mutedMix(s);
    const block = css.match(new RegExp(`\\.scheme-${s.id}\\{[^}]*\\}`))?.[0] ?? "";
    assert.ok(block.includes(`--text-2:color-mix(in oklab,var(--text) ${text2}%,var(--bg))`) && block.includes(`--text-3:color-mix(in oklab,var(--text) ${text3}%,var(--bg))`), s.id);
  }
});

for (const [file, fgs] of [["src/views/css.ts", ["text", "text-2", "text-3", "accent", "ok", "warn", "bad", "info"]], ["src/theme/editorCss.ts", ["text", "text-2", "text-3", "accent", "ok", "warn", "bad"]]] as const) {
  test(`the fixed palette in ${file} reaches AA on every panel colour`, () => {
    const src = readFileSync(file, "utf8");
    const v = (name: string) => src.match(new RegExp(`--${name}:(#[0-9a-f]{6})`, "i"))?.[1] ?? "";
    for (const fg of fgs)
      for (const bg of ["bg", "surface", "surface-2", "surface-3"]) {
        assert.ok(v(fg) && v(bg), `--${fg} / --${bg} found`);
        assert.ok(contrast(v(fg), v(bg)) >= AA, `--${fg} on --${bg} is ${r(contrast(v(fg), v(bg)))}:1`);
      }
  });
}
