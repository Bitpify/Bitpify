import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { webcrypto } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import vm from "node:vm";
import { isSealed, loadIndexer, loadOpener, loadSealer, open, rowAad, seal } from "../src/core/seal.ts";
import { REQUIRED_PRODUCTION, runtimeConfigError } from "../src/lib/devmode.ts";
import { AFTER_DEPLOY } from "../src/lib/setupAfterDeploy.ts";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
/** wrangler.jsonc: drop // comments that are outside strings. */
function jsonc(text: string): any {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) { out += ch; if (ch === "\\") out += text[++i]; else if (ch === '"') inString = false; continue; }
    if (ch === '"') { inString = true; out += ch; continue; }
    if (ch === "/" && text[i + 1] === "/") { while (i < text.length && text[i] !== "\n") i++; out += "\n"; continue; }
    out += ch;
  }
  return JSON.parse(out);
}
const formFields = (text: string) => text.split("\n").filter((l) => /^[A-Z][A-Z0-9_]*=/.test(l)).map((l) => l.split("=")[0]);

describe("key generator page", () => {
  const html = read("docs/key-generator.html");
  const script = /<script>([\s\S]*?)<\/script\s*>/i.exec(html)![1];

  it("makes keys the Worker accepts, and that belong together", async () => {
    const ctx = vm.createContext({ btoa, Uint8Array, Array, String, crypto: webcrypto });
    const generateKeys = vm.runInContext(`${script}\n;generateKeys`, ctx) as (c: unknown) => Promise<{ kid: string; values: Record<string, string> }>;
    const { kid, values } = await generateKeys(webcrypto);
    const sealer = (await loadSealer(values.PII_SEAL_PUBLIC_KEY))!;
    const opener = (await loadOpener(values.PII_SEAL_PRIVATE_KEY))!;
    assert.equal(sealer.kid, opener.kid);
    assert.equal(sealer.kid, kid);
    const blob = await seal(sealer, { name: "Example Buyer" }, rowAad("orders", "x"));
    assert.ok(isSealed(blob));
    assert.deepEqual(await open(opener, blob, rowAad("orders", "x")), { name: "Example Buyer" });
    assert.ok(await loadIndexer(values.PII_INDEX_KEY));
    assert.match(values.PASSWORD_PEPPER, /^[0-9a-f]{64}$/);
    assert.match(values.ORDER_LINK_SECRET, /^[0-9a-f]{64}$/);
    assert.ok(values.ADMIN_SETUP_TOKEN.length >= 16);
    assert.equal(new Set(Object.values(values)).size, Object.keys(values).length);
  });

  it("fills the template form so that a production Worker agrees to serve", async () => {
    const ctx = vm.createContext({ btoa, Uint8Array, Array, String, crypto: webcrypto });
    const generateKeys = vm.runInContext(`${script}\n;generateKeys`, ctx) as (c: unknown) => Promise<{ values: Record<string, string> }>;
    const { values } = await generateKeys(webcrypto);
    const env = {
      ...jsonc(read("deploy/wrangler.jsonc")).vars,
      ...values,
      PUBLIC_URL: "https://bitpify.example.workers.dev",
      MAIL_FROM: "Example Shop <shop@example.com>",
      PUBLIC_TURNSTILE_SITE_KEY: "0xSITEKEY",
      TURNSTILE_SECRET_KEY: "0xSECRETKEY",
    };
    assert.equal(await runtimeConfigError(env, false), null);
    // The setup token is only needed once; deleting it must not stop the shop.
    const { ADMIN_SETUP_TOKEN: _gone, ...withoutToken } = env;
    assert.equal(await runtimeConfigError(withoutToken, false), null);
    assert.match((await runtimeConfigError({ ...env, PII_INDEX_KEY: "" }, false)) ?? "", /PII_INDEX_KEY is not set/);
    // Without the template's flag the address and sender stay required.
    const { SETUP_AFTER_DEPLOY: _flag, ...plain } = env;
    assert.match((await runtimeConfigError({ ...plain, PUBLIC_URL: "" }, false)) ?? "", /PUBLIC_URL is not set/);
    assert.match((await runtimeConfigError({ ...plain, MAIL_FROM: "" }, false)) ?? "", /MAIL_FROM is not set/);
    // With it, the generated keys alone are enough to serve.
    assert.equal(await runtimeConfigError({ ...jsonc(read("deploy/wrangler.jsonc")).vars, ...values }, false), null);
  });

  it("cannot reach the network", () => {
    assert.match(html, /http-equiv="Content-Security-Policy" content="default-src 'none'[^"]*form-action 'none'/);
    assert.ok(!/(?:src|href)\s*=\s*["']?(?:https?:)?\/\//i.test(html), "no external src or href");
    assert.ok(!/\b(?:fetch|XMLHttpRequest|WebSocket|sendBeacon)\b/.test(script));
  });
});

describe("deploy template", () => {
  const wrangler = jsonc(read("deploy/wrangler.jsonc"));
  const fields = formFields(read("deploy/dev.vars.example"));
  const patch = JSON.parse(read("deploy/package-patch.json"));

  it("covers every value a production Worker requires", () => {
    const provided = new Set([...fields, ...Object.keys(wrangler.vars), ...AFTER_DEPLOY]);
    const missing = REQUIRED_PRODUCTION.filter((n) => !n.startsWith("CF_ACCESS_") && !provided.has(n));
    assert.deepEqual(missing, []);
    // Only the template's flag makes these optional.
    assert.equal(wrangler.vars.SETUP_AFTER_DEPLOY, "1");
    for (const n of AFTER_DEPLOY) assert.ok((REQUIRED_PRODUCTION as readonly string[]).includes(n), n);
    assert.equal(wrangler.vars.ADMIN_WITHOUT_ACCESS, "1");
    assert.equal(wrangler.vars.ADMIN_REQUIRE_2FA, "1");
  });

  it("asks for each secret once, with no value filled in, and explains every field", () => {
    assert.equal(new Set(fields).size, fields.length);
    for (const l of read("deploy/dev.vars.example").split("\n")) if (/^[A-Z][A-Z0-9_]*=/.test(l)) assert.match(l, /=$/, `${l.split("=")[0]} must be empty`);
    assert.deepEqual(Object.keys(patch.cloudflare.bindings).sort(), [...fields].sort());
    for (const f of fields) assert.ok(!(f in wrangler.vars), `${f} is both a var and a form field`);
  });

  it("declares the bindings the Worker uses, with no fixed resource id", () => {
    assert.equal(wrangler.d1_databases[0].binding, "DB");
    assert.equal(wrangler.d1_databases[0].migrations_dir, "migrations");
    assert.ok(!("database_id" in wrangler.d1_databases[0]));
    assert.equal(wrangler.r2_buckets[0].binding, "MEDIA");
    assert.equal(wrangler.images.binding, "IMAGES");
    assert.ok(!("routes" in wrangler) && !("route" in wrangler));
    assert.equal(wrangler.workers_dev, true);
    assert.match(patch.scripts.deploy, /d1 migrations apply DB --remote && wrangler deploy$/);
  });

  it("matches the real example config: same aliases and bindings, neutral shop", () => {
    const example = read("wrangler.example.toml").split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
    const aliases = [...example.matchAll(/^"([^"]+)"\s*=\s*"([^"]+)"/gm)].map((m) => [m[1], m[2]]);
    assert.ok(aliases.length >= 2);
    for (const [name, target] of aliases) assert.equal(wrangler.alias[name], target, `alias ${name}`);
    const bindings = [...example.matchAll(/^binding\s*=\s*"([^"]+)"/gm)].map((m) => m[1]).sort();
    const ours = [wrangler.d1_databases[0].binding, wrangler.r2_buckets[0].binding, wrangler.images.binding].sort();
    assert.deepEqual(ours, bindings);
    assert.equal(wrangler.triggers.crons.join("|"), [...example.matchAll(/crons\s*=\s*\[([^\]]+)\]/g)][0][1].replaceAll('"', "").split(",").map((c) => c.trim()).join("|"));
    const config = read("deploy/store.config.ts");
    assert.match(config, /shopUrl,/);
    assert.match(config, /from 'cloudflare:workers'/);
    assert.ok(!/shop\.example\.com|Example Mint|catalog: \[\s*\{/.test(config.replace(/\/\/ .*$/gm, "")), "no example shop in the template config");
    assert.match(config, /catalog: \[\],/);
  });

  it("builds a tree without CI, agent rules or test keys", () => {
    const dir = mkdtempSync(join(tmpdir(), "bitpify-template-"));
    const out = join(dir, "out");
    try {
      execFileSync("node", ["scripts/build-deploy-template.mjs", out], { cwd: new URL("..", import.meta.url), stdio: "pipe" });
      for (const f of ["wrangler.jsonc", ".dev.vars.example", "README.md", "TEMPLATE_SOURCE", "package.json", "src/index.tsx", "migrations/0001_shop.sql"]) assert.ok(existsSync(join(out, f)), f);
      for (const f of [".github", "CLAUDE.md", "CLA.md", "REVIEW.md", "scripts/claude-review.mjs", "scripts/build-deploy-template.mjs", "test", "tsconfig.test.json", "wrangler.test.toml", "wrangler.example.toml", "deploy", "website"]) assert.ok(!existsSync(join(out, f)), `${f} must not be in the template`);
      assert.ok(!/test_|dev-pepper|testkey/.test(readFileSync(join(out, ".dev.vars.example"), "utf8")));
      assert.equal(readFileSync(join(out, "store.config.ts"), "utf8"), read("deploy/store.config.ts"));
      const pkg = JSON.parse(readFileSync(join(out, "package.json"), "utf8"));
      assert.equal(pkg.scripts.deploy, patch.scripts.deploy);
      assert.equal(pkg.scripts.typecheck, "tsc -p .");
      for (const s of ["test", "test:unit", "typecheck:test", "demo", "regtest", "build:deploy-template"]) assert.ok(!(s in pkg.scripts), `${s} needs files the template does not have`);
      const key = Object.values<any>(pkg.cloudflare.bindings).map((b) => b.description).join(" ");
      assert.match(key, /\/blob\/[0-9a-f]{40}\/docs\/key-generator\.html/);
      assert.ok(!key.includes("/blob/main/"));
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
