import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { placeOrder } from "../src/core/placeOrder.ts";
import { SHOP_URL, shopLink } from "../src/core/store.ts";
import { verifyTurnstile } from "../src/lib/auth.ts";
import { rememberShopAddress, withShopAddress } from "../src/lib/setupAfterDeploy.ts";

/** A real SQLite with the two tables as far as the module uses them. */
function db() {
  const sql = new DatabaseSync(":memory:");
  sql.exec("CREATE TABLE cms_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE cms_admins (id TEXT)");
  const d1 = {
    prepare: (q: string) => {
      let args: string[] = [];
      const st = {
        bind: (...a: string[]) => { args = a; return st; },
        first: async () => sql.prepare(q).get(...args) ?? null,
        run: async () => { sql.prepare(q).run(...args); },
      };
      return st;
    },
  } as unknown as D1Database;
  return { sql, DB: d1, saved: () => (sql.prepare("SELECT value FROM cms_settings").get() as { value: string } | undefined)?.value };
}

describe("setup after deploy", () => {
  it("does nothing without the flag, or when PUBLIC_URL is set", async () => {
    const before = SHOP_URL;
    const { DB, saved } = db();
    await rememberShopAddress({ DB }, "https://a.example.com/admin/setup");
    assert.equal(saved(), undefined);
    const plain = { DB, PUBLIC_URL: "" };
    assert.equal(await withShopAddress(plain), plain);
    const set = { DB, PUBLIC_URL: "https://set.example.com", SETUP_AFTER_DEPLOY: "1" };
    assert.equal(await withShopAddress(set), set);
    assert.equal(SHOP_URL, before);
  });

  it("has no address until setup saves one, and keeps it once there is an owner", async () => {
    const { DB, sql, saved } = db();
    const env = { DB, PUBLIC_URL: "", SETUP_AFTER_DEPLOY: "1" };
    assert.equal(await withShopAddress(env), env);
    await rememberShopAddress(env, "https://first.example.com/admin/setup");
    await rememberShopAddress(env, "https://owner.example.com/admin/setup");
    sql.exec("INSERT INTO cms_admins VALUES ('a')");
    await rememberShopAddress(env, "https://other.example.com/admin/setup");
    assert.equal(saved(), "https://owner.example.com");
    assert.equal((await withShopAddress(env)).PUBLIC_URL, "https://owner.example.com");
    assert.equal(shopLink("/shop"), "https://owner.example.com/shop");
  });

  it("ignores a saved value that is not an address", async () => {
    const { DB, sql } = db();
    sql.exec("INSERT INTO cms_settings VALUES ('public_url', 'javascript:alert(1)')");
    const env = { DB, PUBLIC_URL: "", SETUP_AFTER_DEPLOY: "1" };
    assert.equal(await withShopAddress(env), env);
  });

  it("still refuses checkout, sign-up and reset without the Turnstile secret", async () => {
    // Sign-up and password reset both go through verifyTurnstile.
    const c = { env: { SETUP_AFTER_DEPLOY: "1" }, req: { url: "https://shop.example.com/account", header: () => undefined } };
    assert.equal(await verifyTurnstile(c as never, "x".repeat(40)), false);
    const request = new Request("https://shop.example.com/api/cms/orders", { method: "POST", headers: { origin: "https://shop.example.com" }, body: "{}" });
    const res = await placeOrder({ request, env: { SETUP_AFTER_DEPLOY: "1" } } as never);
    assert.equal(res.status, 503);
  });
});
