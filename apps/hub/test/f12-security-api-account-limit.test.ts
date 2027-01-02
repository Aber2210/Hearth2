// F12 / NFR-S API 按账号与登录路由差异化限流（WU-097）：默认常量、POST /api/session 每来源 IP、认证后按
// accountId、legacy 静态令牌跳过、来源桶优先、账号间独立、关闭开关与钳制。
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { AccountConfig } from '../src/auth.ts';
import {
  DEFAULT_API_ACCOUNT_RATE_LIMIT_MAX_REQUESTS, DEFAULT_API_LOGIN_RATE_LIMIT_MAX_REQUESTS,
  DEFAULT_API_WRITE_RATE_LIMIT_MAX_REQUESTS,
} from '../src/apiRateLimit.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';

const scene = demoScene();
const plan = demoPlan(scene);
const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f12-api-limit-'));
const ACCOUNTS: AccountConfig[] = [
  { id: 'owner', name: '房主', role: 'owner', token: 'owner-token' },
  { id: 'caregiver', name: '照护者', role: 'caregiver', token: 'care-token' },
];

const session = (url: string, token: string): Promise<Response> =>
  fetch(`${url}/api/session`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }),
  });

const health = (url: string, token: string): Promise<Response> =>
  fetch(`${url}/api/health`, { headers: { authorization: `Bearer ${token}` } });

interface LimitedBody { error: string; scope: string; message: string; retryAfterMs: number }

test('F12 API login limiter uses defaults and limits POST /api/session per source without touching normal GETs', async () => {
  assert.equal(DEFAULT_API_LOGIN_RATE_LIMIT_MAX_REQUESTS, 30);
  assert.equal(DEFAULT_API_ACCOUNT_RATE_LIMIT_MAX_REQUESTS, 300);
  const hub = await createHub({
    scene, plan, dataDir: freshDir(), port: 0, clock: false, accounts: ACCOUNTS,
    rateLimit: false, accountRateLimit: false, loginRateLimit: { maxRequests: 2, windowMs: 60_000 },
  });
  try {
    for (let index = 0; index < 2; index += 1) {
      const ok = await session(hub.url, 'owner-token');
      assert.equal(ok.status, 200, `login ${index + 1}`);
      await ok.arrayBuffer();
    }
    const limited = await session(hub.url, 'owner-token');
    assert.equal(limited.status, 429);
    const retryAfter = Number(limited.headers.get('retry-after'));
    assert.ok(Number.isInteger(retryAfter) && retryAfter >= 1 && retryAfter <= 60, `retry-after=${retryAfter}`);
    const body = await limited.json() as LimitedBody;
    assert.equal(body.error, 'rate_limited');
    assert.equal(body.scope, 'login');
    assert.equal(body.message, '登录尝试过于频繁，请稍后重试');
    assert.ok(body.retryAfterMs > 0 && body.retryAfterMs <= 60_000);
    const ordinary = await health(hub.url, 'owner-token');
    assert.equal(ordinary.status, 200, 'normal GET is not consumed by the login bucket');
    await ordinary.arrayBuffer();
  } finally {
    await hub.close();
  }
});

test('F12 API account limiter is per authenticated account id and skips legacy static tokens', async () => {
  const hub = await createHub({
    scene, plan, dataDir: freshDir(), port: 0, clock: false, accounts: ACCOUNTS,
    rateLimit: false, loginRateLimit: false, accountRateLimit: { maxRequests: 2, windowMs: 60_000 },
  });
  try {
    for (let index = 0; index < 2; index += 1) {
      const ok = await health(hub.url, 'owner-token');
      assert.equal(ok.status, 200, `owner request ${index + 1}`);
      await ok.arrayBuffer();
    }
    const blocked = await health(hub.url, 'owner-token');
    assert.equal(blocked.status, 429);
    const body = await blocked.json() as LimitedBody;
    assert.equal(body.error, 'rate_limited');
    assert.equal(body.scope, 'account');
    assert.equal(body.message, '该账号请求过于频繁，请稍后重试');
    assert.ok(body.retryAfterMs > 0 && body.retryAfterMs <= 60_000);
    assert.ok(Number(blocked.headers.get('retry-after')) >= 1);
    for (let index = 0; index < 2; index += 1) {
      const other = await health(hub.url, 'care-token');
      assert.equal(other.status, 200, `caregiver request ${index + 1} uses its own account bucket`);
      await other.arrayBuffer();
    }
    const otherBlocked = await health(hub.url, 'care-token');
    assert.equal(otherBlocked.status, 429);
    const otherBody = await otherBlocked.json() as LimitedBody;
    assert.equal(otherBody.scope, 'account');
  } finally {
    await hub.close();
  }
  const legacy = await createHub({
    scene, plan, dataDir: freshDir(), port: 0, clock: false, token: 'shared-token',
    rateLimit: false, loginRateLimit: false, accountRateLimit: { maxRequests: 1, windowMs: 60_000 },
  });
  try {
    for (let index = 0; index < 3; index += 1) {
      const ok = await health(legacy.url, 'shared-token');
      assert.equal(ok.status, 200, `legacy static token request ${index + 1} has no account bucket`);
      await ok.arrayBuffer();
    }
  } finally {
    await legacy.close();
  }
});

test('F12 API source bucket is checked before the login bucket', async () => {
  const hub = await createHub({
    scene, plan, dataDir: freshDir(), port: 0, clock: false, accounts: ACCOUNTS,
    rateLimit: { maxRequests: 1, windowMs: 60_000 }, loginRateLimit: { maxRequests: 1, windowMs: 60_000 },
    accountRateLimit: false,
  });
  try {
    const first = await session(hub.url, 'owner-token');
    assert.equal(first.status, 200);
    await first.arrayBuffer();
    const second = await session(hub.url, 'owner-token');
    assert.equal(second.status, 429);
    const body = await second.json() as LimitedBody;
    assert.equal(body.scope, 'source');
    assert.equal(body.message, '请求过于频繁，请稍后重试');
  } finally {
    await hub.close();
  }
});

test('F12 API login/account limiters clamp options and can be disabled', async () => {
  const clamped = await createHub({
    scene, plan, dataDir: freshDir(), port: 0, clock: false, accounts: ACCOUNTS,
    rateLimit: false, accountRateLimit: false, loginRateLimit: { maxRequests: 0, windowMs: 5 },
  });
  try {
    const first = await session(clamped.url, 'owner-token');
    assert.equal(first.status, 200);
    await first.arrayBuffer();
    const second = await session(clamped.url, 'owner-token');
    assert.equal(second.status, 429);
    const body = await second.json() as LimitedBody;
    assert.equal(body.scope, 'login');
    assert.ok(body.retryAfterMs > 0 && body.retryAfterMs <= 1000, `maxRequests 0 clamps to 1 and windowMs 5 clamps to 1000 (got ${body.retryAfterMs})`);
    assert.equal(Number(second.headers.get('retry-after')), 1);
  } finally {
    await clamped.close();
  }
  const open = await createHub({
    scene, plan, dataDir: freshDir(), port: 0, clock: false, accounts: ACCOUNTS,
    rateLimit: false, loginRateLimit: false, accountRateLimit: false,
  });
  try {
    for (let index = 0; index < 4; index += 1) {
      const login = await session(open.url, 'owner-token');
      assert.equal(login.status, 200, `disabled login ${index + 1}`);
      await login.arrayBuffer();
      const check = await health(open.url, 'owner-token');
      assert.equal(check.status, 200, `disabled account ${index + 1}`);
      await check.arrayBuffer();
    }
  } finally {
    await open.close();
  }
});

const postMode = (url: string, token: string, mode: string): Promise<Response> =>
  fetch(`${url}/api/mode`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ mode }),
  });

test('F12 API write limiter limits authenticated writes per account while reads stay available', async () => {
  assert.equal(DEFAULT_API_WRITE_RATE_LIMIT_MAX_REQUESTS, 120);
  const accounts: AccountConfig[] = [
    ...ACCOUNTS,
    { id: 'owner2', name: '二号房主', role: 'owner', token: 'owner2-token' },
  ];
  const hub = await createHub({
    scene, plan, dataDir: freshDir(), port: 0, clock: false, accounts,
    rateLimit: false, loginRateLimit: false, accountRateLimit: false,
    writeRateLimit: { maxRequests: 2, windowMs: 60_000 },
  });
  try {
    for (const mode of ['away', 'care']) {
      const ok = await postMode(hub.url, 'owner-token', mode);
      assert.equal(ok.status, 200, `owner write ${mode}`);
      await ok.arrayBuffer();
    }
    const blocked = await postMode(hub.url, 'owner-token', 'night');
    assert.equal(blocked.status, 429);
    const body = await blocked.json() as LimitedBody;
    assert.equal(body.error, 'rate_limited');
    assert.equal(body.scope, 'write');
    assert.equal(body.message, '该账号写入操作过于频繁，请稍后重试');
    assert.ok(body.retryAfterMs > 0 && body.retryAfterMs <= 60_000);
    assert.ok(Number(blocked.headers.get('retry-after')) >= 1);
    const read = await health(hub.url, 'owner-token');
    assert.equal(read.status, 200, 'reads are not blocked or consumed by the write bucket');
    await read.arrayBuffer();
    const otherOwner = await postMode(hub.url, 'owner2-token', 'away');
    assert.equal(otherOwner.status, 200, 'another owner account has an independent write bucket');
    await otherOwner.arrayBuffer();
  } finally {
    await hub.close();
  }
});

test('F12 API write limiter clamps invalid options and can be disabled', async () => {
  const clamped = await createHub({
    scene, plan, dataDir: freshDir(), port: 0, clock: false, accounts: ACCOUNTS,
    rateLimit: false, loginRateLimit: false, accountRateLimit: false,
    writeRateLimit: { maxRequests: 0, windowMs: 5 },
  });
  try {
    const first = await postMode(clamped.url, 'owner-token', 'away');
    assert.equal(first.status, 200);
    await first.arrayBuffer();
    const second = await postMode(clamped.url, 'owner-token', 'care');
    assert.equal(second.status, 429);
    const body = await second.json() as LimitedBody;
    assert.equal(body.scope, 'write');
    assert.ok(body.retryAfterMs > 0 && body.retryAfterMs <= 1000);
    assert.equal(Number(second.headers.get('retry-after')), 1);
  } finally {
    await clamped.close();
  }
  const open = await createHub({
    scene, plan, dataDir: freshDir(), port: 0, clock: false, accounts: ACCOUNTS,
    rateLimit: false, loginRateLimit: false, accountRateLimit: false, writeRateLimit: false,
  });
  try {
    for (const mode of ['away', 'care', 'night', 'care']) {
      const ok = await postMode(open.url, 'owner-token', mode);
      assert.equal(ok.status, 200, `disabled write limit ${mode}`);
      await ok.arrayBuffer();
    }
  } finally {
    await open.close();
  }
});
