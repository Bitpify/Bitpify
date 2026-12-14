import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SHOP_URL, shopLink } from "../src/core/store.ts";
import { rememberShopAddress, withShopAddress } from "../src/lib/setupAfterDeploy.ts";

/** The one table and two statements the module uses. */
function fakeDb() {
  const rows = new Map<string, string>();
  return {
    rows,
    prepare: (sql: string) => ({
      bind: (...a: string[]) => ({
        first: async () => (rows.has(a[0]) ? { value: rows.get(a[0]) } : null),
        run: async () => { assert.match(sql, /INSERT OR IGNORE/); if (!rows.has(a[0])) rows.set(a[0], a[1]); },
      }),
    }),
  } as unknown as D1Database & { rows: Map<string, string> };
}

describe("setup after deploy", () => {
  it("does nothing without the flag, or when PUBLIC_URL is set", async () => {
    const before = SHOP_URL;
    const DB = fakeDb();
    await rememberShopAddress({ DB }, "https://a.example.com/admin/setup");
    assert.equal(DB.rows.size, 0);
    const plain = { DB, PUBLIC_URL: "" };
    assert.equal(await withShopAddress(plain, "https://a.example.com/"), plain);
    const set = { DB, PUBLIC_URL: "https://set.example.com", SETUP_AFTER_DEPLOY: "1" };
    assert.equal(await withShopAddress(set, "https://a.example.com/"), set);
    assert.equal(SHOP_URL, before);
  });

  it("uses the request until the owner exists, then the saved address", async () => {
    const DB = fakeDb();
    const env = { DB, PUBLIC_URL: "", SETUP_AFTER_DEPLOY: "1" };
    assert.equal((await withShopAddress(env, "https://first.example.com/shop")).PUBLIC_URL, "https://first.example.com");
    assert.equal(await withShopAddress(env), env, "cron has no address before setup");
    await rememberShopAddress(env, "https://owner.example.com/admin/setup");
    await rememberShopAddress(env, "https://other.example.com/admin/setup");
    for (const url of ["https://other.example.com/", undefined]) assert.equal((await withShopAddress(env, url)).PUBLIC_URL, "https://owner.example.com");
    assert.equal(SHOP_URL, "https://owner.example.com");
    assert.equal(shopLink("/shop"), "https://owner.example.com/shop");
  });
});
