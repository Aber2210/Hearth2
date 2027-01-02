// F7-02 / NFR-S Webhook 死信队列与人工重放：耗尽保存、持久化重载、人工重放成功/失败、策略拒绝保留与网关 API 权限。
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { NotifyDeadLettersResponseSchema, NotifyDeadLetterViewSchema, type AlertRecord } from '@hearth/protocol';
import type { AccountConfig } from '../src/auth.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import { createJournal } from '../src/journal.ts';
import { createNotifyService } from '../src/notify.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';

const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f7-dead-'));
const hookChannels = (target: string) => [
  { id: 'in-app', kind: 'in_app' as const, enabled: true, minSeverity: 'severe' as const },
  { id: 'hook', kind: 'webhook' as const, enabled: true, minSeverity: 'warning' as const, target },
];
const nonHookChannels = [
  { id: 'in-app', kind: 'in_app' as const, enabled: true, minSeverity: 'severe' as const },
  { id: 'system-push', kind: 'system_push' as const, enabled: true, minSeverity: 'severe' as const },
];
const warning = (id: string): AlertRecord => ({
  id, type: 'fall', severity: 'warning', status: 'open', recurrences: 0, raisedAt: 1,
  message: '疑似跌倒', evidence: ['规则'], modalities: ['rf'], suppressed: false,
});
const observation = (): Record<string, unknown> => ({
  id: 'fall:dead-1', type: 'fall', severity: 'severe', phase: 'raised', t: 10, trackId: 1,
  pos: [2, 2], roomId: 'living', message: '真实观察到的跌倒', evidence: ['外部传感器观察'], modalities: ['rf'],
});
const publicLookup = async (): Promise<string[]> => ['93.184.216.34'];

test('F7-02 exhausted webhook deliveries become persistent dead letters and manual replay can deliver them', async () => {
  const dir = freshDir();
  const journal = createJournal(dir);
  const deadLettersFile = join(dir, 'notify-dead-letters.json');
  let succeeding = false;
  const fetchSpy: typeof fetch = async () => {
    if (succeeding) return new Response('recovered', { status: 200 });
    return new Response('down', { status: 503 });
  };
  const service = createNotifyService({
    journal, fetch: fetchSpy, lookup: publicLookup, webhookRetries: 1, webhookRetryDelayMs: 0,
    sleep: async () => undefined, deadLettersFile, now: () => 1_767_000_000_000,
  });
  service.updatePolicy({ channels: hookChannels('https://example.com/hook'), webhookAllowedHosts: ['example.com'] });
  service.observe(warning('dead-1'), { drill: false, at: '2026-12-17T09:00:00.000Z' });
  await service.flush();
  const dead = service.deadLetters();
  assert.equal(dead.length, 1);
  const entry = dead[0];
  assert.ok(entry !== undefined);
  assert.equal(NotifyDeadLetterViewSchema.safeParse(entry).success, true);
  assert.equal(entry.id, '2026-12-17T09:00:00.000Z|dead-1|hook|0');
  assert.equal(entry.alertId, 'dead-1');
  assert.equal(entry.attempts, 2);
  assert.equal(entry.lastAttempt, 2);
  assert.deepEqual(entry.policyHosts, ['example.com']);
  assert.equal(entry.outcome, 'failed');
  assert.equal(entry.responseStatus, 503);
  assert.equal(entry.responseBody, 'down');
  assert.equal(entry.deadLetteredAt, new Date(1_767_000_000_000).toISOString());
  assert.equal(entry.replayCount, 0);
  assert.equal(entry.maxReplays, 3);
  assert.equal((JSON.parse(readFileSync(deadLettersFile, 'utf8')) as unknown[]).length, 1);

  const reloaded = createNotifyService({ journal, fetch: fetchSpy, lookup: publicLookup, deadLettersFile });
  assert.deepEqual(reloaded.deadLetters(), dead, 'dead letters reload from disk');
  succeeding = true;
  assert.equal(await reloaded.replayDeadLetter(entry.id), true);
  assert.deepEqual(reloaded.deadLetters(), []);
  assert.deepEqual(JSON.parse(readFileSync(deadLettersFile, 'utf8')), []);
  const replayDelivery = reloaded.deliveries().filter((item) => item.alertId === 'dead-1').at(-1);
  assert.equal(replayDelivery?.outcome, 'delivered');
  assert.equal(replayDelivery?.attempt, 1, 'manual replay starts a fresh attempt chain');
  assert.equal(await reloaded.replayDeadLetter(entry.id), undefined, 'unknown dead letters return undefined');
  const successAudit = journal.read('audit').filter((line) => line.kind === 'notify.dead_letter_replay').at(-1);
  assert.equal(successAudit?.data.delivered, true);
  assert.equal(successAudit?.data.replayCount, 1);
  assert.equal(successAudit?.data.alertId, 'dead-1');
  assert.equal(journal.verify('audit'), true);
});

test('F7-02 failed manual replay stays in the dead-letter queue and policy guards block replay without calling fetch', async () => {
  const dir = freshDir();
  const journal = createJournal(dir);
  const deadLettersFile = join(dir, 'notify-dead-letters.json');
  let calls = 0;
  const failingFetch: typeof fetch = async () => {
    calls += 1;
    return new Response('still-busy', { status: 500 });
  };
  const service = createNotifyService({
    journal, fetch: failingFetch, lookup: publicLookup, webhookRetries: 1, webhookRetryDelayMs: 0,
    sleep: async () => undefined, deadLettersFile,
  });
  service.updatePolicy({ channels: hookChannels('https://hooks.example.com/hook'), webhookAllowedHosts: ['hooks.example.com'] });
  service.observe(warning('dead-2'), { drill: false, at: '2026-12-17T09:00:00.000Z' });
  await service.flush();
  const id = service.deadLetters()[0]?.id;
  assert.ok(id !== undefined);
  const beforeReplay = calls;
  assert.equal(await service.replayDeadLetter(id), false);
  assert.equal(calls, beforeReplay + 2, 'replay runs the configured retry chain again');
  const failedAgain = service.deadLetters();
  assert.equal(failedAgain.length, 1, 'a failed replay is dead-lettered again');
  assert.equal(failedAgain[0]?.responseBody, 'still-busy');
  assert.equal(failedAgain[0]?.responseStatus, 500);
  assert.equal(failedAgain[0]?.replayCount, 1);
  const failedAudit = journal.read('audit').filter((line) => line.kind === 'notify.dead_letter_replay').at(-1);
  assert.equal(failedAudit?.data.delivered, false);
  assert.equal(failedAudit?.data.replayCount, 1);

  service.updatePolicy({ channels: nonHookChannels, webhookAllowedHosts: ['other.example.com'] });
  const callsBeforeGuard = calls;
  assert.equal(await service.replayDeadLetter(id), false);
  assert.equal(calls, callsBeforeGuard, 'policy guard rejects replay before calling fetch');
  const guarded = service.deadLetters()[0];
  assert.equal(guarded?.detail, 'webhook 目标不在策略允许的域名列表中');
  assert.equal(guarded?.replayCount, 2);
  const blockedAudit = journal.read('audit').filter((line) => line.kind === 'notify.dead_letter_replay').at(-1);
  assert.equal(blockedAudit?.data.blocked, true);
  assert.equal(blockedAudit?.data.detail, 'webhook 目标不在策略允许的域名列表中');
  assert.equal(blockedAudit?.data.replayCount, 2);
  assert.equal(service.deliveries().at(-1)?.detail, 'webhook 目标不在策略允许的域名列表中');
  assert.equal(service.deadLetters().length, 1);
  assert.equal(journal.verify('audit'), true);
});

test('F7-02 hub exposes dead letters over the API and restricts manual replay to the owner role', async () => {
  const scene = demoScene();
  const plan = demoPlan(scene);
  const dir = freshDir();
  const accounts: AccountConfig[] = [
    { id: 'owner', role: 'owner', token: 'owner-token' },
    { id: 'guest', role: 'guest', token: 'guest-token' },
  ];
  let succeed = false;
  const fakeFetch: typeof fetch = async () => {
    return succeed ? new Response('ok', { status: 200 }) : new Response('busy', { status: 503 });
  };
  const hub = await createHub({
    scene, plan, dataDir: dir, port: 0, clock: false, accounts,
    notifications: { tickMs: 0, allowPrivateTargets: true, fetch: fakeFetch, webhookRetries: 1, webhookRetryDelayMs: 0 },
  });
  try {
    const policy = await fetch(`${hub.url}/api/notifications/policy`, {
      method: 'POST',
      headers: { authorization: 'Bearer owner-token', 'content-type': 'application/json' },
      body: JSON.stringify({ channels: hookChannels('http://127.0.0.1:9/hook'), webhookAllowedHosts: ['127.0.0.1'] }),
    });
    assert.equal(policy.status, 200);
    const ingested = await fetch(`${hub.url}/api/alerts/ingest`, {
      method: 'POST',
      headers: { authorization: 'Bearer owner-token', 'content-type': 'application/json' },
      body: JSON.stringify({ events: [observation()] }),
    });
    assert.equal(ingested.status, 200);
    await hub.notify.flush();
    const listed = await fetch(`${hub.url}/api/notifications/dead-letters`, {
      headers: { authorization: 'Bearer owner-token' },
    });
    assert.equal(listed.status, 200);
    const parsed = NotifyDeadLettersResponseSchema.parse(await listed.json());
    assert.equal(parsed.deadLetters.length, 1);
    const entry = parsed.deadLetters[0];
    assert.ok(entry !== undefined);
    assert.equal(entry.alertId, 'fall:dead-1');
    assert.equal(entry.channelId, 'hook');
    assert.equal(entry.responseStatus, 503);
    const guestReplay = await fetch(`${hub.url}/api/notifications/dead-letters/${encodeURIComponent(entry.id)}/replay`, {
      method: 'POST', headers: { authorization: 'Bearer guest-token' },
    });
    assert.equal(guestReplay.status, 403);
    assert.equal(hub.notify.deadLetters().length, 1, 'guest replay is denied');
    succeed = true;
    const replayed = await fetch(`${hub.url}/api/notifications/dead-letters/${encodeURIComponent(entry.id)}/replay`, {
      method: 'POST', headers: { authorization: 'Bearer owner-token' },
    });
    assert.equal(replayed.status, 200);
    const replayedBody = await replayed.json() as { ok: boolean; at: string; delivered: boolean };
    assert.equal(replayedBody.ok, true);
    assert.equal(replayedBody.delivered, true);
    assert.equal(typeof replayedBody.at, 'string');
    const after = await fetch(`${hub.url}/api/notifications/dead-letters`, {
      headers: { authorization: 'Bearer owner-token' },
    });
    assert.deepEqual(((await after.json()) as { deadLetters: unknown[] }).deadLetters, []);
    const missing = await fetch(`${hub.url}/api/notifications/dead-letters/${encodeURIComponent(entry.id)}/replay`, {
      method: 'POST', headers: { authorization: 'Bearer owner-token' },
    });
    assert.equal(missing.status, 404);
    assert.equal((await missing.json() as { error: string }).error, 'unknown_dead_letter');
  } finally {
    await hub.close();
  }
});

test('F7-02 replay is refused while a drill runs, and a replay that throws keeps the dead letter (WU-275)', async () => {
  const dir = freshDir();
  const journal = createJournal(dir);
  let up = false;
  let dnsDown = false;
  const service = createNotifyService({
    journal,
    fetch: async () => new Response(up ? 'ok' : 'busy', { status: up ? 200 : 503 }),
    lookup: async () => {
      if (dnsDown) throw new Error('dns down');
      return ['93.184.216.34'];
    },
    webhookRetries: 1, webhookRetryDelayMs: 0, sleep: async () => undefined,
    deadLettersFile: join(dir, 'notify-dead-letters.json'),
  });
  service.updatePolicy({ channels: hookChannels('https://example.com/hook'), webhookAllowedHosts: ['example.com'] });
  service.observe(warning('dead-3'), { drill: false, at: '2026-12-17T09:00:00.000Z' });
  await service.flush();
  const id = service.deadLetters()[0]?.id;
  assert.ok(id !== undefined, 'the exhausted delivery is a dead letter');
  up = true;
  assert.equal(await service.replayDeadLetter(id, { drill: true }), false, 'a drill never replays');
  assert.equal(service.deadLetters().length, 1, 'the dead letter waits for the drill to end');
  dnsDown = true;
  assert.equal(await service.replayDeadLetter(id), false, 'a replay that throws reports failure');
  assert.equal(service.deadLetters().length, 1, 'and keeps the dead letter');
});
