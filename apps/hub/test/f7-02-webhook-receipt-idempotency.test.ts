// F7-02 / NFR-S Webhook 重试队列策略快照、幂等键与回执响应体：deliveryId 稳定、响应体截断、队列快照恢复交集与旧条目兼容。
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { NotifyDeliverySchema, NotifyPolicySchema, type AlertRecord } from '@hearth/protocol';
import type { AccountConfig } from '../src/auth.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import { createJournal } from '../src/journal.ts';
import { createNotifyService } from '../src/notify.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';

const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f7-receipt-'));
const policyChannels = (target: string) => [
  { id: 'in-app', kind: 'in_app' as const, enabled: true, minSeverity: 'severe' as const },
  { id: 'hook', kind: 'webhook' as const, enabled: true, minSeverity: 'warning' as const, target },
];
const warning = (id: string): AlertRecord => ({
  id, type: 'fall', severity: 'warning', status: 'open', recurrences: 0, raisedAt: 1,
  message: '疑似跌倒', evidence: ['规则'], modalities: ['rf'], suppressed: false,
});
const observation = (): Record<string, unknown> => ({
  id: 'fall:receipt-1', type: 'fall', severity: 'severe', phase: 'raised', t: 10, trackId: 1,
  pos: [2, 2], roomId: 'living', message: '真实观察到的跌倒', evidence: ['外部传感器观察'], modalities: ['rf'],
});
const publicLookup = async (): Promise<string[]> => ['93.184.216.34'];

test('F7-02 webhook body carries a stable deliveryId and records a bounded response body receipt', async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const fakeFetch: typeof fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    bodies.push(body);
    return bodies.length === 1
      ? new Response('temporarily-unavailable', { status: 503 })
      : new Response('ok-received', { status: 200 });
  };
  const journal = createJournal(freshDir());
  const service = createNotifyService({
    journal, fetch: fakeFetch, lookup: publicLookup, webhookRetries: 1, webhookRetryDelayMs: 0,
    sleep: async () => undefined,
  });
  service.updatePolicy({ channels: policyChannels('https://example.com/hook') });
  service.observe(warning('idem-1'), { drill: false, at: '2026-12-17T09:00:00.000Z' });
  await service.flush();
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0]?.deliveryId, '2026-12-17T09:00:00.000Z|idem-1|hook|0');
  assert.equal(bodies[1]?.deliveryId, bodies[0]?.deliveryId, 'every attempt and restart reuses the same idempotency key');
  const deliveries = service.deliveries().filter((item) => item.alertId === 'idem-1');
  assert.deepEqual(
    deliveries.map((item) => [item.attempt, item.outcome, item.responseStatus, item.responseBody]),
    [
      [1, 'failed', 503, 'temporarily-unavailable'],
      [2, 'delivered', 200, 'ok-received'],
    ],
  );

  service.observe(warning('idem-2'), { drill: false, at: '2026-12-17T09:01:00.000Z' });
  await service.flush();
  assert.equal(bodies[2]?.deliveryId, '2026-12-17T09:01:00.000Z|idem-2|hook|0');
  assert.notEqual(bodies[2]?.deliveryId, bodies[0]?.deliveryId);

  const longFetch: typeof fetch = async () => new Response('y'.repeat(500), { status: 200 });
  const truncating = createNotifyService({
    journal: createJournal(freshDir()), fetch: longFetch, lookup: publicLookup, sleep: async () => undefined,
  });
  truncating.updatePolicy({ channels: policyChannels('https://example.com/hook') });
  truncating.observe(warning('idem-long'), { drill: false, at: '2026-12-17T09:02:00.000Z' });
  await truncating.flush();
  const long = truncating.deliveries().find((item) => item.alertId === 'idem-long');
  assert.equal(long?.responseBody?.length, 200);
  assert.equal(long?.responseBody, 'y'.repeat(200));

  const valid = NotifyDeliverySchema.parse({
    at: '2026-12-17T09:00:00.000Z', alertId: 'idem-1', type: 'fall', severity: 'warning', channelId: 'hook',
    kind: 'webhook', escalation: 0, attempt: 1, outcome: 'delivered', responseStatus: 200, responseBody: 'ok',
  });
  assert.equal(valid.responseBody, 'ok');
  assert.equal(NotifyDeliverySchema.safeParse({ ...valid, responseBody: 'x'.repeat(201) }).success, false);
  assert.equal(journal.verify('audit'), true);
});

test('F7-02 queued webhook retries persist the policy allowlist snapshot and re-check it alongside the current policy', async () => {
  const dir = freshDir();
  const journal = createJournal(dir);
  const queueFile = join(dir, 'notify-retry-queue.json');
  const target = 'https://allowed.example.com/hook';
  journal.audit('notify.policy_updated', {
    policy: NotifyPolicySchema.parse({ channels: policyChannels(target), webhookAllowedHosts: ['allowed.example.com'] }),
  });
  const failingFetch: typeof fetch = async () => new Response(null, { status: 503 });
  const first = createNotifyService({
    journal, fetch: failingFetch, lookup: publicLookup, webhookRetries: 1, webhookRetryDelayMs: 100,
    retryQueueFile: queueFile, sleep: async () => { throw new Error('simulated restart'); },
  });
  first.observe(warning('snap-1'), { drill: false, at: '2026-12-17T09:00:00.000Z' });
  await first.flush();
  const saved = JSON.parse(readFileSync(queueFile, 'utf8')) as Array<Record<string, unknown>>;
  assert.equal(saved.length, 1);
  assert.deepEqual(saved[0]?.policyHosts, ['allowed.example.com'], 'policy allowlist snapshot is stored with the entry');

  journal.audit('notify.policy_updated', {
    policy: NotifyPolicySchema.parse({ channels: policyChannels(target), webhookAllowedHosts: [] }),
  });
  let resumedCalls = 0;
  const resumedFetch: typeof fetch = async () => {
    resumedCalls += 1;
    return new Response('done', { status: 200 });
  };
  const resumed = createNotifyService({
    journal, fetch: resumedFetch, lookup: publicLookup, webhookRetries: 1, webhookRetryDelayMs: 100,
    retryQueueFile: queueFile, sleep: async () => undefined,
  });
  await resumed.flush();
  assert.equal(resumedCalls, 1);
  assert.deepEqual(JSON.parse(readFileSync(queueFile, 'utf8')), []);
  const resumedDelivery = resumed.deliveries().filter((item) => item.alertId === 'snap-1').at(-1);
  assert.equal(resumedDelivery?.outcome, 'delivered');
  assert.equal(resumedDelivery?.responseBody, 'done');

  const strictDir = freshDir();
  const strictJournal = createJournal(strictDir);
  const strictQueue = join(strictDir, 'notify-retry-queue.json');
  strictJournal.audit('notify.policy_updated', {
    policy: NotifyPolicySchema.parse({ channels: policyChannels(target), webhookAllowedHosts: ['allowed.example.com'] }),
  });
  const strictFirst = createNotifyService({
    journal: strictJournal, fetch: failingFetch, lookup: publicLookup, webhookRetries: 1, webhookRetryDelayMs: 100,
    retryQueueFile: strictQueue, sleep: async () => { throw new Error('simulated restart'); },
  });
  strictFirst.observe(warning('snap-strict'), { drill: false, at: '2026-12-17T09:03:00.000Z' });
  await strictFirst.flush();
  strictJournal.audit('notify.policy_updated', {
    policy: NotifyPolicySchema.parse({ channels: policyChannels(target), webhookAllowedHosts: [] }),
  });
  const tampered = JSON.parse(readFileSync(strictQueue, 'utf8')) as Array<Record<string, unknown>>;
  if (tampered[0] === undefined) throw new Error('missing queued entry');
  tampered[0].policyHosts = ['blocked.example.com'];
  writeFileSync(strictQueue, JSON.stringify(tampered), 'utf8');
  let strictCalls = 0;
  const strictSecond = createNotifyService({
    journal: strictJournal,
    fetch: async () => {
      strictCalls += 1;
      return new Response(null, { status: 200 });
    },
    lookup: publicLookup, webhookRetries: 1, webhookRetryDelayMs: 100,
    retryQueueFile: strictQueue, sleep: async () => undefined,
  });
  await strictSecond.flush();
  assert.equal(strictCalls, 0, 'a snapshot that disallows the target blocks recovery even when the current policy allows it');
  const strictLast = strictSecond.deliveries().filter((item) => item.alertId === 'snap-strict').at(-1);
  assert.equal(strictLast?.detail, 'webhook 目标不在策略允许的域名列表中');
  assert.deepEqual(JSON.parse(readFileSync(strictQueue, 'utf8')), []);

  const legacyDir = freshDir();
  const legacyJournal = createJournal(legacyDir);
  const legacyQueue = join(legacyDir, 'notify-retry-queue.json');
  legacyJournal.audit('notify.policy_updated', {
    policy: NotifyPolicySchema.parse({ channels: policyChannels(target), webhookAllowedHosts: ['allowed.example.com'] }),
  });
  const legacyFirst = createNotifyService({
    journal: legacyJournal, fetch: failingFetch, lookup: publicLookup, webhookRetries: 1, webhookRetryDelayMs: 100,
    retryQueueFile: legacyQueue, sleep: async () => { throw new Error('simulated restart'); },
  });
  legacyFirst.observe(warning('snap-legacy'), { drill: false, at: '2026-12-17T09:04:00.000Z' });
  await legacyFirst.flush();
  const legacyEntries = JSON.parse(readFileSync(legacyQueue, 'utf8')) as Array<Record<string, unknown>>;
  if (legacyEntries[0] === undefined) throw new Error('missing legacy entry');
  delete legacyEntries[0].policyHosts;
  writeFileSync(legacyQueue, JSON.stringify(legacyEntries), 'utf8');
  let legacyCalls = 0;
  const legacySecond = createNotifyService({
    journal: legacyJournal,
    fetch: async () => {
      legacyCalls += 1;
      return new Response(null, { status: 200 });
    },
    lookup: publicLookup, webhookRetries: 1, webhookRetryDelayMs: 100,
    retryQueueFile: legacyQueue, sleep: async () => undefined,
  });
  await legacySecond.flush();
  assert.equal(legacyCalls, 1, 'older queue entries without policyHosts still resume under the current policy');
  assert.equal(legacySecond.deliveries().filter((item) => item.alertId === 'snap-legacy').at(-1)?.outcome, 'delivered');
});

test('F7-02 hub delivery includes a stable deliveryId in the signed body and stores response receipts', async () => {
  const scene = demoScene();
  const plan = demoPlan(scene);
  const accounts: AccountConfig[] = [{ id: 'owner', role: 'owner', token: 'owner-token' }];
  const bodies: Array<Record<string, unknown>> = [];
  let calls = 0;
  const fakeFetch: typeof fetch = async (_input, init) => {
    calls += 1;
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return calls === 1
      ? new Response('busy', { status: 503 })
      : new Response('accepted', { status: 200 });
  };
  const hub = await createHub({
    scene, plan, dataDir: freshDir(), port: 0, clock: false, accounts,
    notifications: {
      tickMs: 0, allowPrivateTargets: true, fetch: fakeFetch, webhookRetries: 1, webhookRetryDelayMs: 0,
      webhookSecret: 'hub-secret',
    },
  });
  try {
    const policy = await fetch(`${hub.url}/api/notifications/policy`, {
      method: 'POST',
      headers: { authorization: 'Bearer owner-token', 'content-type': 'application/json' },
      body: JSON.stringify({
        channels: policyChannels('http://127.0.0.1:9/hook'), webhookAllowedHosts: ['127.0.0.1'],
      }),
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
    assert.equal(bodies[0]?.deliveryId, bodies[1]?.deliveryId);
    assert.match(String(bodies[0]?.deliveryId), /\|fall:receipt-1\|hook\|0$/);
    assert.deepEqual(
      hub.notify.deliveries().filter((item) => item.alertId === 'fall:receipt-1' && item.channelId === 'hook')
        .map((item) => [item.attempt, item.outcome, item.responseStatus, item.responseBody]),
      [[1, 'failed', 503, 'busy'], [2, 'delivered', 200, 'accepted']],
    );
  } finally {
    await hub.close();
  }
});
