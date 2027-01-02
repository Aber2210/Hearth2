// F7-02 / NFR-S Webhook 死信自动重投递（WU-083）：间隔归一化、每轮最多 10 条、
// 受 maxReplays 上限约束、审计 auto 标记、异常/未知跳过、hub 定时器恢复接收端后自动送达并在关闭时停止。
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { AlertRecord, NotifyDeadLetterView } from '@hearth/protocol';
import type { AccountConfig } from '../src/auth.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import { createJournal } from '../src/journal.ts';
import { createNotifyService } from '../src/notify.ts';
import {
  AUTO_REPLAY_BATCH_LIMIT, MIN_AUTO_REPLAY_INTERVAL_MS, normalizeAutoReplayIntervalMs, runDeadLetterAutoReplayRound,
  type AutoReplayService,
} from '../src/notifyAutoReplay.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';

const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f7-autoreplay-'));
const hookChannels = (target: string) => [
  { id: 'in-app', kind: 'in_app' as const, enabled: true, minSeverity: 'severe' as const },
  { id: 'hook', kind: 'webhook' as const, enabled: true, minSeverity: 'warning' as const, target },
];
const warning = (id: string): AlertRecord => ({
  id, type: 'fall', severity: 'warning', status: 'open', recurrences: 0, raisedAt: 1,
  message: '疑似跌倒', evidence: ['规则'], modalities: ['rf'], suppressed: false,
});
const publicLookup = async (): Promise<string[]> => ['93.184.216.34'];
const deadView = (index: number, overrides: Partial<NotifyDeadLetterView> = {}): NotifyDeadLetterView => ({
  id: `dead-${index}`, deadLetteredAt: '2026-12-17T00:00:00.000Z', at: '2026-12-17T00:00:00.000Z',
  alertId: `fall:${index}`, type: 'fall', severity: 'severe', channelId: 'hook', kind: 'webhook', escalation: 0,
  attempts: 1, lastAttempt: 1, replayCount: 0, maxReplays: 3, policyHosts: [], outcome: 'failed',
  ...overrides,
});
const waitUntil = async (condition: () => boolean, timeoutMs: number): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('等待超时');
};

test('F7-02 auto-replay interval normalization, batch limit, auto flag and skipped entries', async () => {
  assert.equal(MIN_AUTO_REPLAY_INTERVAL_MS, 50);
  assert.equal(AUTO_REPLAY_BATCH_LIMIT, 10);
  assert.equal(normalizeAutoReplayIntervalMs(undefined), 0);
  assert.equal(normalizeAutoReplayIntervalMs(Number.NaN), 0);
  assert.equal(normalizeAutoReplayIntervalMs(0), 0);
  assert.equal(normalizeAutoReplayIntervalMs(-5), 0);
  assert.equal(normalizeAutoReplayIntervalMs(1), 50, 'positive values below the minimum are clamped');
  assert.equal(normalizeAutoReplayIntervalMs(60), 60);
  assert.equal(normalizeAutoReplayIntervalMs(123.9), 123);

  const views: NotifyDeadLetterView[] = [
    ...Array.from({ length: 12 }, (_, index) => deadView(index)),
    deadView(90, { replayCount: 3, maxReplays: 3 }),
    deadView(91, { replayCount: 0, maxReplays: 0 }),
  ];
  const calls: Array<{ id: string; auto: boolean | undefined }> = [];
  const service: AutoReplayService = {
    deadLetters: () => views,
    replayDeadLetter: async (id, options) => {
      calls.push({ id, auto: options?.auto });
      if (id === 'dead-3') return undefined;
      if (id === 'dead-4') throw new Error('boom');
      return id !== 'dead-1';
    },
  };
  const result = await runDeadLetterAutoReplayRound(service);
  assert.equal(calls.length, AUTO_REPLAY_BATCH_LIMIT, 'only the batch limit is attempted per round');
  assert.deepEqual(calls.map((call) => call.id), Array.from({ length: 10 }, (_, index) => `dead-${index}`));
  assert.ok(calls.every((call) => call.auto === true), 'auto replays pass auto: true for the audit');
  assert.deepEqual(result, { attempted: 8, delivered: 7, failed: 1, skipped: 2 });

  const throwing: AutoReplayService = {
    deadLetters: () => { throw new Error('dead letter store unreadable'); },
    replayDeadLetter: async () => true,
  };
  assert.deepEqual(await runDeadLetterAutoReplayRound(throwing), { attempted: 0, delivered: 0, failed: 0, skipped: 0 });
});

test('F7-02 auto replay rounds consume the replay cap, audit auto:true and stop calling fetch at the cap', async () => {
  const dir = freshDir();
  const journal = createJournal(dir);
  let calls = 0;
  const failingFetch: typeof fetch = async () => {
    calls += 1;
    return new Response('busy', { status: 503 });
  };
  const service = createNotifyService({
    journal, fetch: failingFetch, lookup: publicLookup, webhookRetries: 0,
    deadLettersFile: join(dir, 'notify-dead-letters.json'), maxDeadLetterReplays: 2, now: () => 1_767_000_000_000,
  });
  service.updatePolicy({ channels: hookChannels('https://hooks.example.com/hook'), webhookAllowedHosts: ['hooks.example.com'] });
  service.observe(warning('auto-1'), { drill: false, at: '2026-12-17T09:00:00.000Z' });
  await service.flush();
  const id = service.deadLetters()[0]?.id;
  assert.ok(id !== undefined);
  const callsAtDeadLetter = calls;

  const first = await runDeadLetterAutoReplayRound(service);
  assert.deepEqual(first, { attempted: 1, delivered: 0, failed: 1, skipped: 0 });
  assert.equal(calls, callsAtDeadLetter + 1);
  assert.equal(service.deadLetters()[0]?.replayCount, 1);
  const firstAudit = journal.read('audit').filter((line) => line.kind === 'notify.dead_letter_replay').at(-1);
  assert.equal(firstAudit?.data.auto, true);
  assert.equal(firstAudit?.data.delivered, false);
  assert.equal(firstAudit?.data.replayCount, 1);

  const second = await runDeadLetterAutoReplayRound(service);
  assert.deepEqual(second, { attempted: 1, delivered: 0, failed: 1, skipped: 0 });
  assert.equal(service.deadLetters()[0]?.replayCount, 2);
  const secondAudit = journal.read('audit').filter((line) => line.kind === 'notify.dead_letter_replay').at(-1);
  assert.equal(secondAudit?.data.auto, true);
  assert.equal(secondAudit?.data.replayCount, 2);

  const callsAtCap = calls;
  const third = await runDeadLetterAutoReplayRound(service);
  assert.deepEqual(third, { attempted: 0, delivered: 0, failed: 0, skipped: 0 }, 'capped dead letters are not due');
  assert.equal(calls, callsAtCap, 'capped entries never call fetch');
  assert.equal(service.deadLetters()[0]?.replayCount, 2);
  assert.equal(journal.read('audit').filter((line) => line.kind === 'notify.dead_letter_replay').length, 2);
  assert.equal(journal.verify('audit'), true);
});

test('F7-02 auto replay delivers and removes dead letters once the webhook endpoint recovers', async () => {
  const dir = freshDir();
  const journal = createJournal(dir);
  let calls = 0;
  const recoveringFetch: typeof fetch = async () => {
    calls += 1;
    return calls === 1 ? new Response('busy', { status: 503 }) : new Response('ok', { status: 200 });
  };
  const service = createNotifyService({
    journal, fetch: recoveringFetch, lookup: publicLookup, webhookRetries: 0,
    deadLettersFile: join(dir, 'notify-dead-letters.json'), maxDeadLetterReplays: 3, now: () => 1_767_000_000_000,
  });
  service.updatePolicy({ channels: hookChannels('https://hooks.example.com/hook'), webhookAllowedHosts: ['hooks.example.com'] });
  service.observe(warning('auto-ok'), { drill: false, at: '2026-12-17T09:00:00.000Z' });
  await service.flush();
  assert.equal(service.deadLetters().length, 1);
  const result = await runDeadLetterAutoReplayRound(service);
  assert.deepEqual(result, { attempted: 1, delivered: 1, failed: 0, skipped: 0 });
  assert.equal(service.deadLetters().length, 0, 'a delivered auto replay removes the dead letter');
  const replayAudit = journal.read('audit').filter((line) => line.kind === 'notify.dead_letter_replay').at(-1);
  assert.equal(replayAudit?.data.auto, true);
  assert.equal(replayAudit?.data.delivered, true);
  const delivered = service.deliveries().filter((item) => item.alertId === 'auto-ok' && item.channelId === 'hook' && item.outcome === 'delivered');
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0]?.responseStatus, 200);
  assert.equal(delivered[0]?.responseBody, 'ok');
  assert.equal(await runDeadLetterAutoReplayRound(service).then((round) => round.attempted), 0, 'no due dead letters remain');
});

test('F7-02 hub auto-replay timer delivers dead letters after recovery and stops when the hub closes', async () => {
  const scene = demoScene();
  const plan = demoPlan(scene);
  const dir = freshDir();
  const accounts: AccountConfig[] = [{ id: 'owner', role: 'owner', token: 'owner-token' }];
  let calls = 0;
  let recovering = false;
  const fakeFetch: typeof fetch = async () => {
    calls += 1;
    return recovering ? new Response('ok', { status: 200 }) : new Response('busy', { status: 503 });
  };
  const hub = await createHub({
    scene, plan, dataDir: dir, port: 0, clock: false, accounts,
    notifications: {
      tickMs: 0, allowPrivateTargets: true, fetch: fakeFetch, webhookRetries: 0,
      maxDeadLetterReplays: 3, autoReplayIntervalMs: 60,
    },
  });
  try {
    hub.notify.updatePolicy({ channels: hookChannels('http://127.0.0.1:9/hook'), webhookAllowedHosts: ['127.0.0.1'] });
    hub.notify.observe(warning('auto-hub'), { drill: false, at: '2026-12-17T09:00:00.000Z' });
    await hub.notify.flush();
    assert.equal(hub.notify.deadLetters().length, 1, 'the initial failure dead-letters the webhook');
    recovering = true;
    await waitUntil(() => hub.notify.deadLetters().length === 0, 5000);
    const audits = hub.journal.read('audit').filter((line) => line.kind === 'notify.dead_letter_replay');
    assert.ok(audits.some((line) => line.data.auto === true && line.data.delivered === true), 'the timer audit is marked auto');
    assert.ok(calls >= 2);
  } finally {
    await hub.close();
  }
  const auditCountAtClose = hub.journal.read('audit').filter((line) => line.kind === 'notify.dead_letter_replay').length;
  const callsAtClose = calls;
  await new Promise((resolve) => setTimeout(resolve, 220));
  assert.equal(hub.journal.read('audit').filter((line) => line.kind === 'notify.dead_letter_replay').length, auditCountAtClose);
  assert.equal(calls, callsAtClose, 'closing the hub stops the auto-replay timer');
});

test('F7-02 auto-replay leaves every dead letter alone while a drill is running (WU-275)', async () => {
  const calls: string[] = [];
  const service = {
    deadLetters: () => [deadView(1), deadView(2)],
    replayDeadLetter: async (id: string): Promise<boolean> => {
      calls.push(id);
      return true;
    },
  };
  const drilled = await runDeadLetterAutoReplayRound(service, true);
  assert.deepEqual([drilled.attempted, drilled.delivered, calls], [0, 0, []], 'nothing is replayed during a drill');
  const normal = await runDeadLetterAutoReplayRound(service, false);
  assert.deepEqual([normal.attempted, normal.delivered, calls.length], [2, 2, 2], 'outside a drill both entries are replayed');
});
