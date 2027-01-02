// F12 / NFR-S API 来源 IP 限流：固定窗口限流器（默认 600/60s、独立键、钳制、过期清理与有界淘汰）与网关 429/Retry-After/关闭开关。
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { demoPlan, demoScene } from '../src/demo.ts';
import { createRateLimiter } from '../src/rateLimit.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';

const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f12-ratelimit-'));

test('F12 rate limiter enforces a fixed window per key with defaults, clamping and resets', () => {
  let clock = 1_000_000;
  const defaults = createRateLimiter({ now: () => clock });
  for (let index = 0; index < 600; index += 1) {
    assert.equal(defaults.check('a').allowed, true, `request ${index + 1}`);
  }
  assert.deepEqual(defaults.check('a'), { allowed: false, remaining: 0, retryAfterMs: 60_000 });
  clock += 59_999;
  assert.equal(defaults.check('a').retryAfterMs, 1);
  clock += 1;
  assert.deepEqual(defaults.check('a'), { allowed: true, remaining: 599, retryAfterMs: 0 });
  assert.equal(defaults.size(), 1);

  clock = 1_000_000;
  const limiter = createRateLimiter({ maxRequests: 2, windowMs: 1000, now: () => clock });
  assert.deepEqual(limiter.check('a'), { allowed: true, remaining: 1, retryAfterMs: 0 });
  assert.deepEqual(limiter.check('a'), { allowed: true, remaining: 0, retryAfterMs: 0 });
  assert.deepEqual(limiter.check('a'), { allowed: false, remaining: 0, retryAfterMs: 1000 });
  assert.deepEqual(limiter.check('b'), { allowed: true, remaining: 1, retryAfterMs: 0 }, 'keys are independent');
  limiter.reset('a');
  assert.deepEqual(limiter.check('a'), { allowed: true, remaining: 1, retryAfterMs: 0 });
  limiter.reset();
  assert.equal(limiter.size(), 0);

  const clamped = createRateLimiter({ maxRequests: 0, windowMs: 10, maxKeys: 0.5, now: () => clock });
  assert.deepEqual(clamped.check('x'), { allowed: true, remaining: 0, retryAfterMs: 0 });
  assert.deepEqual(clamped.check('x'), { allowed: false, remaining: 0, retryAfterMs: 1000 });
  const fallback = createRateLimiter({ maxRequests: Number.NaN, windowMs: Number.NaN, now: () => clock });
  assert.equal(fallback.check('x').remaining, 599);
});

test('F12 rate limiter prunes expired windows and evicts the oldest key when full', () => {
  let clock = 5_000_000;
  const limiter = createRateLimiter({ maxRequests: 10, windowMs: 1000, maxKeys: 2, now: () => clock });
  assert.equal(limiter.check('a').remaining, 9);
  assert.equal(limiter.check('b').remaining, 9);
  assert.equal(limiter.check('c').remaining, 9, 'a new key evicts the oldest tracked key when full');
  assert.equal(limiter.size(), 2);
  assert.equal(limiter.check('a').remaining, 9, 'an evicted key starts a fresh window');
  assert.equal(limiter.size(), 2);
  clock += 1000;
  assert.equal(limiter.check('d').remaining, 9, 'expired buckets are pruned before eviction');
  assert.equal(limiter.size(), 1);
});

test('F12 hub rate-limits API sources with 429 and Retry-After and can be disabled', async () => {
  const scene = demoScene();
  const plan = demoPlan(scene);
  const hub = await createHub({
    scene, plan, dataDir: freshDir(), port: 0, clock: false, token: 'shared-token',
    rateLimit: { maxRequests: 3, windowMs: 60_000 },
  });
  const auth = { authorization: 'Bearer shared-token' };
  try {
    for (let index = 0; index < 3; index += 1) {
      const ok = await fetch(`${hub.url}/api/health`, { headers: auth });
      assert.equal(ok.status, 200, `request ${index + 1}`);
      await ok.arrayBuffer();
    }
    const limited = await fetch(`${hub.url}/api/health`, { headers: auth });
    assert.equal(limited.status, 429);
    const retryAfter = Number(limited.headers.get('retry-after'));
    assert.ok(Number.isInteger(retryAfter) && retryAfter >= 1 && retryAfter <= 60, `retry-after=${retryAfter}`);
    const body = await limited.json() as { error: string; message: string; retryAfterMs: number };
    assert.equal(body.error, 'rate_limited');
    assert.equal(body.message, '请求过于频繁，请稍后重试');
    assert.ok(body.retryAfterMs > 0 && body.retryAfterMs <= 60_000);
    const anonymous = await fetch(`${hub.url}/api/health`);
    assert.equal(anonymous.status, 429, 'unauthenticated requests share the same source bucket');
    await anonymous.arrayBuffer();
  } finally {
    await hub.close();
  }
  const open = await createHub({
    scene, plan, dataDir: freshDir(), port: 0, clock: false, token: 'shared-token', rateLimit: false,
  });
  try {
    for (let index = 0; index < 6; index += 1) {
      const response = await fetch(`${open.url}/api/health`, { headers: auth });
      assert.equal(response.status, 200, `disabled request ${index + 1}`);
      await response.arrayBuffer();
    }
  } finally {
    await open.close();
  }
});
