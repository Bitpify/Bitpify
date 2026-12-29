// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** The directory of apps and themes: what is taken from it, what it says about an app, theme files by link, and apps that were taken out. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { applyMigrations } from "./sql.ts";
import { readManifest } from "../src/core/apps.ts";
import { OFFICIAL_DIRECTORY, readDirectory, standingOf, type Directory } from "../src/core/directory.ts";
import { checkWithdrawn, directoryUrl, forgetDirectory, loadDirectory, themePicture } from "../src/lib/directory.ts";
import { fetchCapped } from "../src/lib/fetchCapped.ts";
import { loadSettings } from "../src/lib/settings.ts";
import { addFromLink, listKept } from "../src/lib/themeLibrary.ts";
import { defaultTheme } from "../src/theme/defaults.ts";
import { writeFile } from "../src/theme/files.ts";
import { required } from "../src/lib/permissions.ts";

const AT = "https://dir.example.com/directory/v1/index.json", APP = "https://app.example.com/bitpify-app.json", SHA = "a".repeat(64);
const manifest = (x: object = {}) => ({ format: "bitpify-app", version: 1, id: "counter", name: "Counter", about: "Counts.", developer: { name: "Example", support: "help@example.com" }, scopes: ["orders:read"], connect_url: "https://app.example.com/connect", ...x });
const appEntry = (x: object = {}) => ({ url: APP, reviewed: "2027-01-10", manifest: manifest(), ...x });
const themeEntry = (x: object = {}) => ({ id: "calm", name: "Calm", about: "Quiet.", author: "Example", website: "https://example.com/", license: "CC0", url: "https://dir.example.com/f/calm.json", picture: "https://dir.example.com/f/calm.webp", sha256: SHA, bytes: 10, reviewed: "2027-01-10", ...x });
const index = (x: object = {}) => ({ format: "bitpify-directory", version: 1, name: "Example directory", site: "https://dir.example.com/apps", apps: [appEntry()], themes: [themeEntry()], withdrawn: [], ...x });
const dir = (x: object = {}): Directory => { const d = readDirectory(index(x), AT); assert.ok(d); return d; };

test("a directory: what is read of it", () => {
  const d = dir();
  assert.deepEqual([d.name, d.site, d.apps.map((a) => a.app.handle), d.themes.map((t) => t.id), d.newer], ["Example directory", "https://dir.example.com/apps", ["counter"], ["calm"], 0]);
  for (const bad of [null, [], "x", { ...index(), format: "other" }, { ...index(), version: 2 }]) assert.equal(readDirectory(bad, AT), null);
  assert.equal(dir({ site: "https://evil.example/" }).site, "", "only pages of its own");
  assert.deepEqual(dir({ apps: "x", themes: { a: 1 }, withdrawn: 7 }).apps, []);
});

test("an entry that does not hold is left out", () => {
  const apps = (x: object) => dir({ apps: [appEntry(x)] }).apps.length;
  assert.equal(apps({}), 1);
  for (const x of [{ url: "http://app.example.com/a.json" }, { url: "https://127.0.0.1/a.json" }, { reviewed: "yesterday" }, { reviewed: undefined }, { manifest: manifest({ connect_url: "https://other.example.com/c" }) }]) assert.equal(apps(x), 0, JSON.stringify(x));
  assert.equal(dir({ apps: [appEntry(), appEntry({ url: "https://second.example.com/a.json", manifest: manifest({ connect_url: "https://second.example.com/c" }) })] }).apps.length, 1, "one of each id");
  // From a newer Bitpify: counted, not shown.
  assert.equal(dir({ apps: [appEntry({ manifest: manifest({ scopes: ["moon:read"] }) })] }).newer, 1);
  const themes = (x: object) => dir({ themes: [themeEntry(x)] }).themes.length;
  // A file or a picture somewhere else could change after it was looked at.
  for (const x of [{ url: "https://cdn.example.net/calm.json" }, { picture: "https://cdn.example.net/calm.webp" }, { sha256: "abc" }, { id: "../x" }, { name: "" }, { reviewed: "2027-13-01" }]) assert.equal(themes(x), 0, JSON.stringify(x));
  assert.equal(dir({ themes: [themeEntry({ website: "javascript:alert(1)" })] }).themes[0]!.website, "");
  assert.equal(dir({ themes: Array.from({ length: 700 }, (_, i) => themeEntry({ id: `t-${i}` })) }).themes.length, 500);
});

test("what it says about an app before an owner lets it in", () => {
  const app = (x: object = {}, url = APP) => { const r = readManifest(manifest(x), url); assert.ok(r.ok); return r.app; };
  assert.deepEqual(standingOf(dir(), APP, app()), { is: "reviewed", at: "2027-01-10" });
  const more = standingOf(dir(), APP, app({ scopes: ["orders:read", "buyers:read"], developer: { name: "Example", support: "help@example.com", privacy: "https://app.example.com/p" } }));
  assert.ok(more.is === "changed" && more.changes.some((c) => c.includes("email")), JSON.stringify(more));
  const twin = "https://evil.example.com/bitpify-app.json";
  assert.deepEqual(standingOf(dir(), twin, app({ connect_url: "https://evil.example.com/c" }, twin)), { is: "other", name: "Counter", host: "app.example.com" });
  assert.deepEqual(standingOf(dir({ apps: [] }), APP, app()), { is: "unlisted" });
  const gone = dir({ withdrawn: [{ id: "counter", host: "app.example.com", reason: "It kept buyers' details.", at: "2027-02-01" }] });
  assert.equal(gone.apps.length, 0, "listed and taken out is taken out");
  assert.deepEqual(standingOf(gone, APP, app()), { is: "withdrawn", reason: "It kept buyers' details.", at: "2027-02-01" });
});

// ── With a network and a database ───────────────────────────────────────
const net = (files: Record<string, unknown>, seen: Request[] = []) => (async (url: any, init: any) => {
  seen.push(new Request(url, init));
  const f = files[String(url)];
  return f === undefined ? new Response("no", { status: 404 }) : f instanceof Response ? f : new Response(typeof f === "string" || f instanceof Uint8Array ? (f as BodyInit) : JSON.stringify(f));
}) as typeof fetch;

test("fetched with a limit, without following, and with nothing about the shop in it", async () => {
  const seen: Request[] = [];
  forgetDirectory();
  const got = await loadDirectory({}, { fetchImpl: net({ [OFFICIAL_DIRECTORY]: { ...index(), site: "", themes: [], apps: [appEntry()] } }, seen), now: 1000 });
  assert.ok(got.ok && got.dir.apps.length === 1);
  assert.equal(seen.length, 1);
  assert.deepEqual([...seen[0]!.headers.keys()].sort(), ["accept", "user-agent"]);
  assert.equal(seen[0]!.headers.get("user-agent"), "Bitpify-Directory/1");
  assert.equal(await loadDirectory({}, { fetchImpl: net({}), now: 2000 }), got, "kept for a while");
  assert.equal((await loadDirectory({}, { fetchImpl: net({}), now: 1000 + 11 * 60_000 })).ok, false);
  forgetDirectory();
  assert.equal((await loadDirectory({}, { fetchImpl: net({ [OFFICIAL_DIRECTORY]: "<html>" }) })).ok, false);
  forgetDirectory();
  assert.equal(directoryUrl({ DIRECTORY_URL: " OFF " }), null);
  assert.equal((await loadDirectory({ DIRECTORY_URL: "off" }, { fetchImpl: net({ [OFFICIAL_DIRECTORY]: index() }) })).ok, false);
  assert.equal((await loadDirectory({ DIRECTORY_URL: "http://127.0.0.1/x" }, { fetchImpl: net({ "http://127.0.0.1/x": index() }) })).ok, false, "an internal address only while developing");
  forgetDirectory();
  const o = { max: 10, tooBig: "big", agent: "T" };
  assert.deepEqual(await fetchCapped("https://a.example/x", { ...o, fetchImpl: net({ "https://a.example/x": "12345678901" }) }), { ok: false, error: "big" });
  const r = await fetchCapped("https://a.example/x", { ...o, fetchImpl: net({ "https://a.example/x": new Response(null, { status: 302, headers: { location: "https://b.example/" } }) }) });
  assert.ok(!r.ok && /another one/.test(r.error));
  assert.equal(await themePicture({ picture: "https://dir.example.com/none.webp" } as any, net({})), null);
});

let mf: Miniflare, env: any;
before(async () => {
  mf = newMiniflare({ modules: true, script: "export default {fetch(){return new Response()}}", d1Databases: ["DB"] });
  env = { DB: await mf.getD1Database("DB") };
  await applyMigrations(env.DB);
  await env.DB.prepare("INSERT INTO cms_admins (id, email, password_hash, role, created_at) VALUES ('own', 'own@example.com', 'x', 'owner', 0)").run();
});
beforeEach(async () => { forgetDirectory(); await env.DB.batch(["apps", "theme_library"].map((t) => env.DB.prepare(`DELETE FROM ${t}`))); });
after(async () => { await mf.dispose(); });

test("a theme by link, and from the directory only the very file that was looked at", async () => {
  const s = await loadSettings(env.DB), text = writeFile({ name: "Calm", about: "Quiet.", author: "Example", madeWith: "", theme: defaultTheme(s), pages: [], assets: {} }), url = "https://dir.example.com/f/calm.json";
  const sha256 = createHash("sha256").update(text).digest("hex"), add = (u: string, o: object = {}) => addFromLink(env, s, u, "own@example.com", { fetchImpl: net({ [url]: text, "https://x.example.com/no.json": "{}" }), ...o });
  assert.ok("id" in (await add(url)));
  assert.ok("id" in (await add(url, { sha256 })));
  assert.deepEqual((await listKept(env.DB)).map((k) => [k.name, k.source, k.origin]), [["Calm", "file", "directory dir.example.com"], ["Calm", "file", "dir.example.com"]]);
  const changed = await add(url, { sha256: SHA });
  assert.ok("error" in changed && /not the file that was reviewed/.test(changed.error));
  for (const [u, said] of [["http://dir.example.com/f/calm.json", /https/], ["https://10.0.0.1/x", /public host/], ["https://x.example.com/no.json", /not a theme file/], ["https://x.example.com/gone", /error \(404\)/]] as const) {
    const r = await add(u);
    assert.ok("error" in r && said.test(r.error), JSON.stringify(r));
  }
  assert.equal((await listKept(env.DB)).length, 2);
});

test("an app that was taken out: the owner hears of it once, and nothing is switched off", async () => {
  const read = readManifest(manifest(), APP);
  assert.ok(read.ok);
  const sent: string[] = [], real = globalThis.fetch;
  globalThis.fetch = (async (_u: any, init: any) => { sent.push(String(init?.body)); return new Response("{}"); }) as typeof fetch;
  try {
    const seen: Request[] = [], e = { ...env, DIRECTORY_URL: AT, NTFY_TOPIC_URL: "https://ntfy.example.com/t" }, look = (d: object, now: number) => { forgetDirectory(); return checkWithdrawn(e, { fetchImpl: net({ [AT]: d }, seen), now }); };
    assert.equal(await look(index(), 1), 0);
    assert.equal(seen.length, 0, "a shop without apps asks nobody");
    await env.DB.prepare("INSERT INTO apps (id, handle, manifest_url, manifest, secret, status, created_by, created_at, updated_at, renew_at) VALUES ('a1', 'counter', ?1, ?2, 'x', 'on', 'own', 1, 1, 1)").bind(APP, JSON.stringify(read.app)).run();
    const out = index({ withdrawn: [{ id: "counter", host: "app.example.com", reason: "It kept buyers' details.", at: "2027-02-01" }] }), row = () => env.DB.prepare("SELECT status, withdrawn FROM apps").first();
    assert.equal(await look(index(), 2), 0);
    assert.equal(await look(index({ withdrawn: [{ id: "counter", host: "other.example.com", reason: "x", at: "2027-02-01" }] }), 3), 0, "another app of that name");
    forgetDirectory();
    const both = await Promise.all([1, 2].map(() => checkWithdrawn(e, { fetchImpl: net({ [AT]: out }), now: 4 })));
    assert.equal(both[0]! + both[1]!, 1, "two runs at once say it once");
    assert.equal(await look(out, 5), 0, "once");
    assert.deepEqual(await row(), { status: "on", withdrawn: "It kept buyers' details." });
    assert.equal(sent.filter((x) => x.includes("kept buyers")).length, 1);
    await look(index(), 6);
    assert.equal((await row()).withdrawn, "");
    forgetDirectory();
    assert.equal(await checkWithdrawn(e, { fetchImpl: net({}) }), 0, "unreachable: nothing changes");
  } finally { globalThis.fetch = real; }
});

test("who may open them", () => {
  assert.equal(required("/settings/apps/directory"), "owner");
  for (const [p, m] of [["directory", "GET"], ["directory/calm/picture", "GET"], ["directory/calm", "POST"], ["link", "POST"], ["add", "POST"]]) assert.deepEqual(required(`/theme/library/${p}`), ["theme"], `${m} ${p}`);
});
