// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { sha256Hex } from '../src/lib/crypto.ts';
import {
  PUBLISHED_PLACEHOLDER_SHA256,
  REQUIRED_PRODUCTION,
  backgroundDevMode,
  devMailAllowed,
  isLocalDev,
  localDevOrderIpLimit,
  noteDevRequest,
  resetDevRequestStateForTests,
  runtimeConfigError,
  skipTurnstile,
  useInsecureCookies,
} from '../src/lib/devmode.ts';

const EXAMPLE = new URL('../.dev.vars.example', import.meta.url);

function exampleAssignments(): Map<string, string> {
  const found = new Map<string, string>();
  for (const line of fs.readFileSync(EXAMPLE, 'utf8').split('\n')) {
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    assert.ok(i > 0, 'assignment');
    found.set(line.slice(0, i), line.slice(i + 1));
  }
  return found;
}

function exampleEnv(): Record<string, string> {
  return Object.fromEntries(exampleAssignments());
}

/** Obvious stand-ins. These are not secrets and must never appear in an error. */
function productionEnv(overrides: Record<string, string | undefined> = {}): Record<string, string> {
  const env: Record<string, string> = {
    PUBLIC_URL: 'https://shop.example.com',
    BTCPAY_URL: 'https://btcpay.example.com',
    BTCPAY_STORE_ID: 'store-prod-9f3a',
    BTCPAY_API_KEY: 'btcpay-prod-key-9f3a2c1b',
    BTCPAY_WEBHOOK_SECRET: 'whsec-prod-9f3a2c1b8e',
    ORDER_LINK_SECRET: 'order-link-prod-9f3a2c1b8e7d6c5b4a',
    PASSWORD_PEPPER: 'pepper-prod-9f3a2c1b8e7d6c5b4a39281706',
    PII_SEAL_PUBLIC_KEY: 'prod-public-key-not-the-example-value',
    PII_SEAL_PRIVATE_KEY: 'prod-private-key-not-the-example-value',
    PII_INDEX_KEY: 'prod-index-key-not-the-example-value-xx',
    TURNSTILE_SECRET_KEY: 'turnstile-prod-secret-9f3a',
    PUBLIC_TURNSTILE_SITE_KEY: 'sitekey-prod-9f3a2c1b',
    MAIL_FROM: 'Shop <shop@example.com>',
    CF_ACCESS_TEAM_DOMAIN: 'https://team.cloudflareaccess.com',
    CF_ACCESS_AUD: 'aud-prod-9f3a2c1b',
  };
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return env;
}

const LOCAL = { url: 'http://127.0.0.1:8787/admin', host: '127.0.0.1:8787' };
const PUBLIC = { url: 'https://shop.example.com/admin', host: 'shop.example.com' };

function leaks(message: string, secrets: string[]): string[] {
  return secrets.filter((secret) => secret.length > 0 && message.includes(secret));
}

test('dev-mode matrix: flag on/off × localhost/non-localhost host × PUBLIC_URL localhost', () => {
  const flags = [
    { label: 'on', value: '1' as string | undefined },
    { label: 'off', value: undefined },
  ];
  const hosts = [
    { label: 'localhost', url: 'http://localhost:8787/admin/login', host: 'localhost:8787', local: true },
    { label: 'docker alias', url: 'http://host.docker.internal:8787/api/cms/btcpay/webhook', host: 'host.docker.internal:8787', local: true },
    { label: 'non-localhost', url: 'https://shop.example.com/admin/login', host: 'shop.example.com', local: false },
  ];
  const publicUrls = [
    { label: 'localhost', value: 'http://localhost:8787' },
    { label: 'public', value: 'https://shop.example.com' },
  ];
  for (const flag of flags) {
    for (const host of hosts) {
      for (const pub of publicUrls) {
        const name = `DEV ${flag.label}, host ${host.label}, PUBLIC_URL ${pub.label}`;
        const env = { DEV: flag.value, PUBLIC_URL: pub.value };
        const local = flag.value === '1' && host.local;
        assert.equal(isLocalDev(env, host.url, host.host), local, name);
        assert.equal(skipTurnstile(env, host.url, host.host), local, `${name} turnstile`);
        assert.equal(skipTurnstile({ ...env, TURNSTILE_SECRET_KEY: 'real-turnstile-secret' }, host.url, host.host), false, `${name} secret set`);
        assert.equal(useInsecureCookies({ ...env, DEV_INSECURE_COOKIES: '1' }, host.url, host.host), local, `${name} cookies`);
        assert.equal(localDevOrderIpLimit({ ...env, ORDER_IP_LIMIT_PER_HOUR: '1000' }, host.url, host.host), local ? 1000 : undefined, name);
      }
    }
  }
});

test('PUBLIC_URL is not read when deciding local dev', () => {
  const env = new Proxy({ DEV: '1' }, {
    get(target, key) {
      if (key === 'PUBLIC_URL') throw new Error('PUBLIC_URL was read');
      return target[key as keyof typeof target];
    },
  });
  assert.equal(isLocalDev(env, LOCAL.url, LOCAL.host), true);
  assert.equal(isLocalDev(env, PUBLIC.url, PUBLIC.host), false);
  assert.equal(isLocalDev({ DEV: '1', PUBLIC_URL: 'http://localhost:8787' } as { DEV?: string }, PUBLIC.url, PUBLIC.host), false);
  assert.equal(isLocalDev({ PUBLIC_URL: 'http://localhost:8787' } as { DEV?: string }, LOCAL.url, LOCAL.host), false);
});

test('localhost means localhost, 127.0.0.1 or ::1 on the request URL, and on the Host header when it is present', () => {
  const dev = { DEV: '1' };
  assert.equal(isLocalDev(dev, 'http://127.0.0.1:8787/shop', '127.0.0.1:8787'), true);
  assert.equal(isLocalDev(dev, 'http://localhost/shop', 'localhost'), true);
  assert.equal(isLocalDev(dev, 'http://[::1]:8787/shop', '[::1]:8787'), true);
  assert.equal(isLocalDev(dev, 'http://127.0.0.1:8787/shop', 'localhost:8787'), true);
  assert.equal(isLocalDev(dev, 'http://LOCALHOST:8787/shop', 'localhost:8787'), true);
  assert.equal(isLocalDev({ DEV: ' 1 ' }, LOCAL.url, LOCAL.host), true);

  assert.equal(isLocalDev(dev, PUBLIC.url, 'localhost'), false);
  assert.equal(isLocalDev(dev, LOCAL.url, 'shop.example.com'), false);
  assert.equal(isLocalDev(dev, LOCAL.url, undefined), true);
  assert.equal(isLocalDev(dev, LOCAL.url, ''), true);
  assert.equal(isLocalDev(dev, PUBLIC.url, undefined), false);
  assert.equal(isLocalDev(dev, PUBLIC.url, ''), false);
  assert.equal(isLocalDev(dev, 'http://localhost.evil.com/', 'localhost.evil.com'), false);
  assert.equal(isLocalDev(dev, 'http://127.0.0.2:8787/', '127.0.0.2:8787'), false);
  assert.equal(isLocalDev(dev, 'http://evil.example@127.0.0.1/', 'evil.example'), false);
  assert.equal(isLocalDev(dev, 'http://127.0.0.1.example.com/', '127.0.0.1.example.com'), false);
  assert.equal(isLocalDev({ DEV: 'true' }, LOCAL.url, LOCAL.host), false);
  assert.equal(isLocalDev({ DEV: '0' }, LOCAL.url, LOCAL.host), false);
  assert.equal(isLocalDev(dev, 'not a url', 'localhost'), false);
});

test('DEV_INSECURE_COOKIES stays Secure on any non-localhost host, whatever the flag says', () => {
  const flags = ['1', 'true', 'yes', 'on', '0', ''];
  const requests = [
    { url: 'https://shop.example.com/admin', host: 'shop.example.com' },
    { url: 'https://shop.example.com/admin', host: 'localhost' },
    { url: 'http://localhost:8787/admin', host: 'shop.example.com' },
    { url: 'http://127.0.0.1:8787/admin', host: 'shop.example.com' },
  ];
  for (const flag of flags) {
    for (const dev of ['1', undefined] as const) {
      for (const req of requests) {
        for (const publicUrl of ['http://localhost:8787', 'https://shop.example.com']) {
          const insecure = useInsecureCookies(
            { DEV: dev, DEV_INSECURE_COOKIES: flag, PUBLIC_URL: publicUrl } as { DEV?: string; DEV_INSECURE_COOKIES?: string },
            req.url,
            req.host,
          );
          assert.equal(insecure, false);
        }
      }
    }
  }
  assert.equal(useInsecureCookies({ DEV: '1', DEV_INSECURE_COOKIES: '1' }, 'http://127.0.0.1:8787/admin', '127.0.0.1:8787'), true);
  assert.equal(useInsecureCookies({ DEV: '1', DEV_INSECURE_COOKIES: '1' }, 'http://localhost:8787/admin', 'localhost:8787'), true);
  assert.equal(useInsecureCookies({ DEV: '1', DEV_INSECURE_COOKIES: '1' }, 'http://[::1]:8787/admin', '[::1]:8787'), true);
  assert.equal(useInsecureCookies({ DEV: undefined, DEV_INSECURE_COOKIES: '1' }, 'http://localhost:8787/admin', 'localhost'), false);
  assert.equal(useInsecureCookies({ DEV: '1', DEV_INSECURE_COOKIES: 'true' }, 'http://localhost:8787/admin', 'localhost'), false);
  assert.equal(useInsecureCookies({ DEV: '1', DEV_INSECURE_COOKIES: '1', PUBLIC_URL: 'http://localhost:8787' } as { DEV?: string; DEV_INSECURE_COOKIES?: string }, PUBLIC.url, PUBLIC.host), false);
});

test('published placeholders stay in sync with .dev.vars.example', async () => {
  const found = exampleAssignments();
  assert.equal(found.get('DEV'), '1');
  found.delete('DEV');
  assert.deepEqual([...found.keys()].sort(), Object.keys(PUBLISHED_PLACEHOLDER_SHA256).sort());
  for (const [name, value] of found) {
    assert.equal(PUBLISHED_PLACEHOLDER_SHA256[name], await sha256Hex(value), name);
  }
});

test('the example file publishes the customer-data private key, pepper, order-link secret and setup token', () => {
  const found = exampleAssignments();
  for (const name of ['PII_SEAL_PRIVATE_KEY', 'PII_INDEX_KEY', 'PASSWORD_PEPPER', 'ORDER_LINK_SECRET', 'ADMIN_SETUP_TOKEN']) {
    assert.equal(typeof found.get(name), 'string', name);
    assert.ok((found.get(name) ?? '').length > 0, name);
  }
});

for (const [name, value] of exampleAssignments()) {
  if (name === 'DEV') continue;
  test(`published ${name} is refused on its own outside local dev, and the value is not echoed`, async () => {
    const env = productionEnv({ [name]: value });
    const message = await runtimeConfigError(env, false);
    assert.ok(message, name);
    assert.match(message, new RegExp(`${name} is set to a published placeholder`));
    assert.equal(message.includes(value), false);
    assert.equal(await runtimeConfigError(env, true), null);
  });
}

test('secret validation: a published placeholder is refused and its value is not in the error', async () => {
  const published = exampleEnv();
  const planted = 'super-secret-value-do-not-echo-9f3a';
  const env = productionEnv({
    BTCPAY_API_KEY: published.BTCPAY_API_KEY,
    ORDER_LINK_SECRET: planted,
  });
  const message = await runtimeConfigError(env, false);
  assert.ok(message);
  assert.match(message, /BTCPAY_API_KEY is set to a published placeholder/);
  assert.equal(message.includes('ORDER_LINK_SECRET'), false);
  assert.deepEqual(leaks(message, [published.BTCPAY_API_KEY, planted, ...Object.values(published)]), []);
});

test('secret validation: a missing required production value is refused and nothing else is echoed', async () => {
  const planted = 'super-secret-value-do-not-echo-9f3a';
  const env = productionEnv({ TURNSTILE_SECRET_KEY: undefined, ORDER_LINK_SECRET: planted });
  const message = await runtimeConfigError(env, false);
  assert.ok(message);
  assert.match(message, /TURNSTILE_SECRET_KEY is not set/);
  assert.equal(message.includes('ORDER_LINK_SECRET'), false);
  assert.deepEqual(leaks(message, [planted, 'undefined', 'null']), []);
});

test('secret validation: a complete production config is accepted, including with DEV=1 on a public host', async () => {
  assert.equal(await runtimeConfigError(productionEnv(), false), null);
  const withFlag = productionEnv({ DEV: '1' });
  assert.equal(await runtimeConfigError(withFlag, false), null);
  assert.equal(isLocalDev(withFlag, PUBLIC.url, PUBLIC.host), false);
  assert.equal(skipTurnstile(withFlag, PUBLIC.url, PUBLIC.host), false);
});

test('secret validation: example values are allowed only in dev mode', async () => {
  const env = exampleEnv();
  assert.equal(await runtimeConfigError(env, true), null);
  const message = await runtimeConfigError(env, false);
  assert.ok(message);
  for (const name of Object.keys(PUBLISHED_PLACEHOLDER_SHA256)) {
    assert.match(message, new RegExp(`${name} is set to a published placeholder`));
  }
  for (const name of REQUIRED_PRODUCTION) {
    if (env[name]) continue;
    assert.match(message, new RegExp(`${name} is not set`));
  }
  assert.deepEqual(leaks(message, Object.values(env)), []);
});

test('secret validation: whitespace still matches a placeholder, and a blank required value counts as missing', async () => {
  const published = exampleEnv();
  const padded = await runtimeConfigError(productionEnv({ NP_API_KEY: `  ${published.NP_API_KEY}\n` }), false);
  assert.ok(padded);
  assert.match(padded, /NP_API_KEY is set to a published placeholder/);
  assert.deepEqual(leaks(padded, [published.NP_API_KEY]), []);

  const blank = await runtimeConfigError(productionEnv({ PASSWORD_PEPPER: '   ' }), false);
  assert.ok(blank);
  assert.match(blank, /PASSWORD_PEPPER is not set/);
});

test('a public host with DEV=1 still refuses example secrets', async () => {
  const env = exampleEnv();
  assert.equal(isLocalDev(env, PUBLIC.url, PUBLIC.host), false);
  assert.equal(skipTurnstile(env, PUBLIC.url, PUBLIC.host), false);
  const message = await runtimeConfigError(env, isLocalDev(env, PUBLIC.url, PUBLIC.host));
  assert.ok(message);
  assert.match(message, /BTCPAY_WEBHOOK_SECRET is set to a published placeholder/);
  assert.deepEqual(leaks(message, Object.values(env)), []);
});

test('background example config opens only after a localhost DEV request, and closes after any other host', async () => {
  resetDevRequestStateForTests();
  const dev = { DEV: '1' };
  assert.equal(backgroundDevMode(dev), false);
  assert.equal(devMailAllowed(dev), false);

  noteDevRequest(dev, PUBLIC.url, PUBLIC.host);
  assert.equal(backgroundDevMode(dev), false);
  assert.equal(devMailAllowed(dev), false);

  resetDevRequestStateForTests();
  noteDevRequest(dev, LOCAL.url, LOCAL.host);
  assert.equal(backgroundDevMode(dev), true);
  assert.equal(devMailAllowed(dev), true);
  assert.equal(await runtimeConfigError(exampleEnv(), backgroundDevMode(dev)), null);

  noteDevRequest(dev, PUBLIC.url, PUBLIC.host);
  assert.equal(devMailAllowed(dev), false);
  assert.equal(backgroundDevMode(dev), false);
  assert.ok(await runtimeConfigError(exampleEnv(), backgroundDevMode(dev)));

  resetDevRequestStateForTests();
  noteDevRequest({ DEV: undefined }, LOCAL.url, LOCAL.host);
  assert.equal(backgroundDevMode({ DEV: '1' }), false);
});

test('BTCPay is connected later in the admin: no mode needs it to start; Access is still required unless managed', async () => {
  const noBtcpay = { BTCPAY_URL: undefined, BTCPAY_STORE_ID: undefined, BTCPAY_API_KEY: undefined, BTCPAY_WEBHOOK_SECRET: undefined };
  const noAccess = { CF_ACCESS_TEAM_DOMAIN: undefined, CF_ACCESS_AUD: undefined };
  // Self-hosted, before BTCPay is connected: the shop and admin start (checkout stays closed, see routes/api.ts).
  assert.equal(await runtimeConfigError(productionEnv(noBtcpay), false), null);
  // Managed: neither BTCPay nor Access.
  assert.equal(await runtimeConfigError({ ...productionEnv({ ...noBtcpay, ...noAccess }), ADMIN_WITHOUT_ACCESS: '1' }, false), null);
  // Self-hosted still needs Access in front of the admin.
  const selfHosted = await runtimeConfigError(productionEnv({ ...noBtcpay, ...noAccess }), false);
  assert.match(selfHosted ?? '', /CF_ACCESS_AUD is not set/);
  assert.doesNotMatch(selfHosted ?? '', /BTCPAY_/);
  // The relaxation is only for those names: everything else is still required.
  const missingKey = await runtimeConfigError({ ...productionEnv({ ...noBtcpay, ...noAccess, PASSWORD_PEPPER: undefined }), ADMIN_WITHOUT_ACCESS: '1' }, false);
  assert.match(missingKey ?? '', /PASSWORD_PEPPER is not set/);
  // A published example value is refused even though BTCPay is optional.
  const ex = exampleEnv();
  const placeholder = await runtimeConfigError({ ...productionEnv(noBtcpay), BTCPAY_API_KEY: ex.BTCPAY_API_KEY }, false);
  assert.match(placeholder ?? '', /BTCPAY_API_KEY is set to a published placeholder/);
});
