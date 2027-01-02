// F7-02 / NFR-S Webhook 持久重试队列与响应回执：跨重启恢复待重试投递、HTTP 状态回执、耗尽/损坏队列容错与网关透传。
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { AlertRecord } from '@hearth/protocol';
import type { AccountConfig } from '../src/auth.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import { createJournal } from '../src/journal.ts';
import { createNotifyService } from '../src/notify.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';

const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f7-queue-'));
const policyChannels = (target: string) => [
  { id: 'in-app', kind: 'in_app' as const, enabled: true, minSeverity: 'severe' as const },
  { id: 'hook', kind: 'webhook' as const, enabled: true, minSeverity: 'warning' as const, target },
];
const warning = (id: string, severity: AlertRecord['severity'] = 'warning'): AlertRecord => ({
  id, type: 'fall', severity, status: 'open', recurrences: 0, raisedAt: 1,
  message: '疑似跌倒', evidence: ['规则'], modalities: ['rf'], suppressed: false,
});
const observation = (): Record<string, unknown> => ({
  id: 'fall:queue-1', type: 'fall', severity: 'severe', phase: 'raised', t: 10, trackId: 1,
  pos: [2, 2], roomId: 'living', message: '真实观察到的跌倒', evidence: ['外部传感器观察'], modalities: ['rf'],
});
const publicLookup = async (): Promise<string[]> => ['93.184.216.34'];

test('F7-02 webhook retry queue persists pending retry and resumes after restart', async () => {
  const dir = freshDir();
  const journal = createJournal(dir);
  const queueFile = join(dir, 'notify-retry-queue.json');
  const failingFetch: typeof fetch = async () => new Response(null, { status: 503 });
  const first = createNotifyService({
    journal, fetch: failingFetch, lookup: publicLookup,
    webhookRetries: 1, webhookRetryDelayMs: 5000, retryQueueFile: queueFile,
    sleep: async () => { throw new Error('simulated restart'); },
  });
  first.updatePolicy({ channels: policyChannels('https://example.com/hook') });
  first.observe(warning('persist'), { drill: false, at: '2026-12-17T09:00:00.000Z' });
  await first.flush();
  const saved = JSON.parse(readFileSync(queueFile, 'utf8')) as Array<Record<string, unknown>>;
  assert.equal(saved.length, 1, 'pending retry is written before sleeping');
  assert.equal(saved[0]?.id, '2026-12-17T09:00:00.000Z|persist|hook|0');
  assert.equal(saved[0]?.nextAttempt, 2);
  assert.equal(saved[0]?.maxAttempts, 2);

  let calls = 0;
  const okFetch: typeof fetch = async () => {
    calls += 1;
    return new Response(null, { status: 204 });
  };
  const waits: number[] = [];
  const second = createNotifyService({
    journal, fetch: okFetch, lookup: publicLookup,
    webhookRetries: 1, webhookRetryDelayMs: 5000, retryQueueFile: queueFile,
    sleep: async (ms) => { waits.push(ms); },
  });
  await second.flush();
  assert.equal(calls, 1, 'recovered entry performs exactly the remaining attempt');
  assert.equal(waits.length, 1);
  assert.ok((waits[0] ?? -1) >= 0 && (waits[0] ?? 5001) <= 5000, 'recovery waits until nextAttemptAt');
  assert.deepEqual(
    second.deliveries().filter((item) => item.alertId === 'persist')
      .map((item) => [item.attempt, item.outcome, item.responseStatus]),
    [[1, 'failed', 503], [2, 'delivered', 204]],
  );
  assert.deepEqual(JSON.parse(readFileSync(queueFile, 'utf8')), [], 'queue entry is removed after success');
  assert.equal(journal.verify('audit'), true);
});

test('F7-02 webhook receipts record HTTP status, exhausted retries clear the queue and corrupt files are tolerated', async () => {
  const dir = freshDir();
  const journal = createJournal(dir);
  const queueFile = join(dir, 'notify-retry-queue.json');
  let calls = 0;
  const fetchSeq: typeof fetch = async () => {
    calls += 1;
    return new Response(null, { status: calls === 1 ? 503 : 204 });
  };
  const service = createNotifyService({
    journal, fetch: fetchSeq, lookup: publicLookup,
    webhookRetries: 1, webhookRetryDelayMs: 0, retryQueueFile: queueFile, sleep: async () => undefined,
  });
  service.updatePolicy({ channels: policyChannels('https://example.com/hook') });
  service.observe(warning('receipt'), { drill: false, at: '2026-12-17T09:00:00.000Z' });
  await service.flush();
  const hook = service.deliveries().filter((item) => item.alertId === 'receipt');
  assert.deepEqual(hook.map((item) => [item.attempt, item.outcome, item.responseStatus]), [
    [1, 'failed', 503], [2, 'delivered', 204],
  ]);
  assert.deepEqual(JSON.parse(readFileSync(queueFile, 'utf8')), []);

  service.observe(warning('receipt-severe', 'severe'), { drill: false, at: '2026-12-17T09:01:00.000Z' });
  await service.flush();
  const inApp = service.deliveries().find((item) => item.alertId === 'receipt-severe' && item.channelId === 'in-app');
  assert.equal(inApp?.outcome, 'delivered');
  assert.equal(inApp?.attempt, undefined);
  assert.equal('responseStatus' in (inApp ?? {}), false, 'non-webhook deliveries have no HTTP receipt');

  const alwaysFail: typeof fetch = async () => new Response(null, { status: 500 });
  const exhausted = createNotifyService({
    journal, fetch: alwaysFail, lookup: publicLookup,
    webhookRetries: 1, webhookRetryDelayMs: 0, retryQueueFile: queueFile, sleep: async () => undefined,
  });
  exhausted.observe(warning('exhausted'), { drill: false, at: '2026-12-17T09:02:00.000Z' });
  await exhausted.flush();
  assert.deepEqual(
    exhausted.deliveries().filter((item) => item.alertId === 'exhausted')
      .map((item) => [item.attempt, item.outcome, item.responseStatus]),
    [[1, 'failed', 500], [2, 'failed', 500]],
  );
  assert.deepEqual(JSON.parse(readFileSync(queueFile, 'utf8')), [], 'exhausted entry is removed');

  writeFileSync(queueFile, '{not valid json', 'utf8');
  const tolerant = createNotifyService({ journal, retryQueueFile: queueFile });
  await tolerant.flush();
  assert.equal(journal.verify('audit'), true);
});

test('F7-02 hub persists webhook retries under dataDir and records response status', async () => {
  const dir = freshDir();
  const scene = demoScene();
  const plan = demoPlan(scene);
  const accounts: AccountConfig[] = [{ id: 'owner', role: 'owner', token: 'owner-token' }];
  let calls = 0;
  const fakeFetch: typeof fetch = async () => {
    calls += 1;
    return new Response(null, { status: calls === 1 ? 503 : 204 });
  };
  const hub = await createHub({
    scene, plan, dataDir: dir, port: 0, clock: false, accounts,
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
      hub.notify.deliveries().filter((item) => item.alertId === 'fall:queue-1')
        .map((item) => [item.channelId, item.attempt ?? 0, item.outcome, item.responseStatus ?? 0]),
      [['in-app', 0, 'delivered', 0], ['hook', 1, 'failed', 503], ['hook', 2, 'delivered', 204]],
    );
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'notify-retry-queue.json'), 'utf8')), []);
  } finally {
    await hub.close();
  }
});
