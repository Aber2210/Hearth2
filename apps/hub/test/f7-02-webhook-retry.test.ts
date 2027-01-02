// F7-02 / NFR-S Webhook 失败重试与尝试记录：有限次数、指数退避、可注入 sleep、attempt 审计与网关透传。
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { AlertRecord } from '@hearth/protocol';
import type { AccountConfig } from '../src/auth.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import { createJournal } from '../src/journal.ts';
import { createNotifyService } from '../src/notify.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';

const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f7-retry-'));
const policyChannels = (target: string) => [
  { id: 'in-app', kind: 'in_app' as const, enabled: true, minSeverity: 'severe' as const },
  { id: 'hook', kind: 'webhook' as const, enabled: true, minSeverity: 'warning' as const, target },
];
const warning = (id: string): AlertRecord => ({
  id, type: 'fall', severity: 'warning', status: 'open', recurrences: 0, raisedAt: 1,
  message: '疑似跌倒', evidence: ['规则'], modalities: ['rf'], suppressed: false,
});
const observation = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'fall:retry-1', type: 'fall', severity: 'severe', phase: 'raised', t: 10, trackId: 1,
  pos: [2, 2], roomId: 'living', message: '真实观察到的跌倒', evidence: ['外部传感器观察'], modalities: ['rf'],
  ...overrides,
});

test('F7-02 webhook retries failed deliveries with exponential backoff and records each attempt', async () => {
  let calls = 0;
  const fakeFetch: typeof fetch = async () => {
    calls += 1;
    return new Response(null, { status: calls < 3 ? 503 : 204 });
  };
  const slept: number[] = [];
  const journal = createJournal(freshDir());
  const service = createNotifyService({
    journal, fetch: fakeFetch, lookup: async () => ['93.184.216.34'],
    webhookRetries: 2, webhookRetryDelayMs: 100, sleep: async (ms) => { slept.push(ms); },
  });
  service.updatePolicy({ channels: policyChannels('https://example.com/hook') });
  service.observe(warning('retry-ok'), { drill: false, at: '2026-12-17T09:00:00.000Z' });
  await service.flush();
  assert.equal(calls, 3, 'first two failures are retried');
  assert.deepEqual(slept, [100, 200], 'backoff doubles after each failed attempt');
  const deliveries = service.deliveries().filter((item) => item.alertId === 'retry-ok');
  assert.deepEqual(deliveries.map((item) => [item.channelId, item.attempt, item.outcome]), [
    ['hook', 1, 'failed'], ['hook', 2, 'failed'], ['hook', 3, 'delivered'],
  ]);
  assert.equal(journal.verify('audit'), true);
});

test('F7-02 webhook retries default to off, stop after exhausted attempts and clamp to five retries', async () => {
  let fetchCount = 0;
  const failingFetch: typeof fetch = async () => {
    fetchCount += 1;
    return new Response(null, { status: 500 });
  };
  const lookup = async () => ['93.184.216.34'];

  const slept: number[] = [];
  const plain = createNotifyService({
    journal: createJournal(freshDir()), fetch: failingFetch, lookup, sleep: async (ms) => { slept.push(ms); },
  });
  plain.updatePolicy({ channels: policyChannels('https://example.com/hook') });
  plain.observe(warning('retry-none'), { drill: false, at: '2026-12-17T09:00:00.000Z' });
  await plain.flush();
  assert.equal(fetchCount, 1, 'no retries by default');
  assert.deepEqual(slept, []);
  assert.deepEqual(plain.deliveries().filter((item) => item.alertId === 'retry-none').map((item) => [item.attempt, item.outcome]), [
    [1, 'failed'],
  ], 'webhook attempts still record attempt 1 without retries');

  fetchCount = 0;
  const sleptOnce: number[] = [];
  const once = createNotifyService({
    journal: createJournal(freshDir()), fetch: failingFetch, lookup,
    webhookRetries: 1, webhookRetryDelayMs: 50, sleep: async (ms) => { sleptOnce.push(ms); },
  });
  once.updatePolicy({ channels: policyChannels('https://example.com/hook') });
  once.observe(warning('retry-fail'), { drill: false, at: '2026-12-17T09:00:00.000Z' });
  await once.flush();
  assert.equal(fetchCount, 2);
  assert.deepEqual(sleptOnce, [50]);
  assert.deepEqual(once.deliveries().filter((item) => item.alertId === 'retry-fail').map((item) => [item.attempt, item.outcome]), [
    [1, 'failed'], [2, 'failed'],
  ]);

  fetchCount = 0;
  const sleptClamped: number[] = [];
  const clamped = createNotifyService({
    journal: createJournal(freshDir()), fetch: failingFetch, lookup,
    webhookRetries: 99, webhookRetryDelayMs: 0, sleep: async (ms) => { sleptClamped.push(ms); },
  });
  clamped.updatePolicy({ channels: policyChannels('https://example.com/hook') });
  clamped.observe(warning('retry-max'), { drill: false, at: '2026-12-17T09:00:00.000Z' });
  await clamped.flush();
  assert.equal(fetchCount, 6, 'retries are clamped to 5 extra attempts');
  assert.deepEqual(sleptClamped, [0, 0, 0, 0, 0]);
  assert.deepEqual(clamped.deliveries().filter((item) => item.alertId === 'retry-max').map((item) => item.attempt), [1, 2, 3, 4, 5, 6]);
});

test('F7-02 hub passes webhook retry options through to notification delivery', async () => {
  const scene = demoScene();
  const plan = demoPlan(scene);
  const accounts: AccountConfig[] = [{ id: 'owner', role: 'owner', token: 'owner-token' }];
  let calls = 0;
  const fakeFetch: typeof fetch = async () => {
    calls += 1;
    return new Response(null, { status: calls === 1 ? 503 : 204 });
  };
  const hub = await createHub({
    scene, plan, dataDir: freshDir(), port: 0, clock: false, accounts,
    notifications: { tickMs: 0, allowPrivateTargets: true, fetch: fakeFetch, webhookRetries: 1, webhookRetryDelayMs: 0 },
  });
  try {
    const policy = await fetch(`${hub.url}/api/notifications/policy`, {
      method: 'POST',
      headers: { authorization: 'Bearer owner-token', 'content-type': 'application/json' },
      body: JSON.stringify({ channels: policyChannels('http://127.0.0.1:9/hook') }),
    });
    assert.equal(policy.status, 200);
    const ingested = await fetch(`${hub.url}/api/alerts/ingest`, {
      method: 'POST',
      headers: { authorization: 'Bearer owner-token', 'content-type': 'application/json' },
      body: JSON.stringify({ events: [observation()] }),
    });
    assert.equal(ingested.status, 200);
    await hub.notify.flush();
    assert.equal(calls, 2);
    assert.deepEqual(
      hub.notify.deliveries().filter((item) => item.alertId === 'fall:retry-1')
        .map((item) => [item.channelId, item.attempt, item.outcome]),
      [['in-app', undefined, 'delivered'], ['hook', 1, 'failed'], ['hook', 2, 'delivered']],
    );
  } finally {
    await hub.close();
  }
});
