// F7-02 / NFR-S 死信人工重放次数上限：达到上限后阻断且不消耗计数/不调用 fetch、0 禁止重放、默认与钳制、视图 maxReplays 与网关 API。
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { NotifyDeadLettersResponseSchema, type AlertRecord } from '@hearth/protocol';
import type { AccountConfig } from '../src/auth.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import { createJournal } from '../src/journal.ts';
import { createNotifyService } from '../src/notify.ts';
import {
  DEAD_LETTER_REPLAY_LIMIT_DETAIL, normalizeMaxDeadLetterReplays,
} from '../src/notifyDeadLetters.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';

const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f7-replaycap-'));
const hookChannels = (target: string) => [
  { id: 'in-app', kind: 'in_app' as const, enabled: true, minSeverity: 'severe' as const },
  { id: 'hook', kind: 'webhook' as const, enabled: true, minSeverity: 'warning' as const, target },
];
const warning = (id: string): AlertRecord => ({
  id, type: 'fall', severity: 'warning', status: 'open', recurrences: 0, raisedAt: 1,
  message: '疑似跌倒', evidence: ['规则'], modalities: ['rf'], suppressed: false,
});
const observation = (id: string): Record<string, unknown> => ({
  id, type: 'fall', severity: 'severe', phase: 'raised', t: 10, trackId: 1,
  pos: [2, 2], roomId: 'living', message: '真实观察到的跌倒', evidence: ['外部传感器观察'], modalities: ['rf'],
});
const publicLookup = async (): Promise<string[]> => ['93.184.216.34'];

test('F7-02 manual dead-letter replay stops at the configured cap without consuming attempts or calling fetch', async () => {
  assert.equal(normalizeMaxDeadLetterReplays(undefined), 3);
  assert.equal(normalizeMaxDeadLetterReplays(Number.NaN), 3);
  assert.equal(normalizeMaxDeadLetterReplays(-5), 0);
  assert.equal(normalizeMaxDeadLetterReplays(999), 100);
  assert.equal(normalizeMaxDeadLetterReplays(2.9), 2);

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
  service.observe(warning('cap-1'), { drill: false, at: '2026-12-17T09:00:00.000Z' });
  await service.flush();
  const id = service.deadLetters()[0]?.id;
  assert.ok(id !== undefined);
  const initialCalls = calls;
  assert.equal(service.deadLetters()[0]?.replayCount, 0);
  assert.equal(service.deadLetters()[0]?.maxReplays, 2);
  assert.equal(await service.replayDeadLetter(id), false);
  assert.equal(calls, initialCalls + 1);
  assert.equal(service.deadLetters()[0]?.replayCount, 1);
  assert.equal(await service.replayDeadLetter(id), false);
  assert.equal(calls, initialCalls + 2);
  assert.equal(service.deadLetters()[0]?.replayCount, 2);

  const callsAtCap = calls;
  assert.equal(await service.replayDeadLetter(id), false, 'replays beyond the cap are blocked');
  assert.equal(calls, callsAtCap, 'a capped replay never calls fetch');
  const entry = service.deadLetters()[0];
  assert.equal(entry?.replayCount, 2, 'a blocked attempt does not consume another replay');
  assert.equal(entry?.maxReplays, 2);
  const cappedAudit = journal.read('audit').filter((line) => line.kind === 'notify.dead_letter_replay').at(-1);
  assert.equal(cappedAudit?.data.delivered, false);
  assert.equal(cappedAudit?.data.blocked, true);
  assert.equal(cappedAudit?.data.detail, DEAD_LETTER_REPLAY_LIMIT_DETAIL);
  assert.equal(cappedAudit?.data.replayCount, 2);
  assert.equal(journal.verify('audit'), true);

  const zeroDir = freshDir();
  let zeroCalls = 0;
  const zeroService = createNotifyService({
    journal: createJournal(zeroDir), fetch: async () => { zeroCalls += 1; return new Response('busy', { status: 503 }); },
    lookup: publicLookup, webhookRetries: 0, deadLettersFile: join(zeroDir, 'notify-dead-letters.json'), maxDeadLetterReplays: 0,
  });
  zeroService.updatePolicy({ channels: hookChannels('https://hooks.example.com/hook'), webhookAllowedHosts: ['hooks.example.com'] });
  zeroService.observe(warning('cap-0'), { drill: false, at: '2026-12-17T09:00:00.000Z' });
  await zeroService.flush();
  const zeroEntry = zeroService.deadLetters()[0];
  assert.ok(zeroEntry !== undefined);
  assert.equal(zeroEntry.maxReplays, 0);
  const callsBeforeZeroReplay = zeroCalls;
  assert.equal(await zeroService.replayDeadLetter(zeroEntry.id), false);
  assert.equal(zeroCalls, callsBeforeZeroReplay, 'maxReplays=0 disables manual replay');
  assert.equal(zeroService.deadLetters()[0]?.replayCount, 0);
  assert.equal(zeroService.deadLetters().length, 1);
});

test('F7-02 hub dead-letter API enforces the replay cap and exposes maxReplays in the view', async () => {
  const scene = demoScene();
  const plan = demoPlan(scene);
  const dir = freshDir();
  const accounts: AccountConfig[] = [
    { id: 'owner', role: 'owner', token: 'owner-token' },
    { id: 'guest', role: 'guest', token: 'guest-token' },
  ];
  let calls = 0;
  const fakeFetch: typeof fetch = async () => {
    calls += 1;
    return new Response('busy', { status: 503 });
  };
  const hub = await createHub({
    scene, plan, dataDir: dir, port: 0, clock: false, accounts,
    notifications: {
      tickMs: 0, allowPrivateTargets: true, fetch: fakeFetch, webhookRetries: 0, maxDeadLetterReplays: 1,
    },
  });
  const owner = { authorization: 'Bearer owner-token', 'content-type': 'application/json' };
  try {
    const policy = await fetch(`${hub.url}/api/notifications/policy`, {
      method: 'POST', headers: owner,
      body: JSON.stringify({ channels: hookChannels('http://127.0.0.1:9/hook'), webhookAllowedHosts: ['127.0.0.1'] }),
    });
    assert.equal(policy.status, 200);
    const ingested = await fetch(`${hub.url}/api/alerts/ingest`, {
      method: 'POST', headers: owner, body: JSON.stringify({ events: [observation('fall:cap-api')] }),
    });
    assert.equal(ingested.status, 200);
    await hub.notify.flush();
    const listDead = async () => {
      const response = await fetch(`${hub.url}/api/notifications/dead-letters`, {
        headers: { authorization: 'Bearer guest-token' },
      });
      assert.equal(response.status, 200);
      return NotifyDeadLettersResponseSchema.parse(await response.json()).deadLetters;
    };
    const first = (await listDead())[0];
    assert.ok(first !== undefined);
    assert.equal(first.replayCount, 0);
    assert.equal(first.maxReplays, 1);
    const replayUrl = `${hub.url}/api/notifications/dead-letters/${encodeURIComponent(first.id)}/replay`;
    const callsBefore = calls;
    const replay = await fetch(replayUrl, { method: 'POST', headers: owner });
    assert.equal(replay.status, 200);
    assert.equal((await replay.json() as { delivered: boolean }).delivered, false);
    assert.equal(calls, callsBefore + 1);
    const afterFirst = (await listDead())[0];
    assert.equal(afterFirst?.replayCount, 1);
    assert.equal(afterFirst?.maxReplays, 1);
    const second = await fetch(replayUrl, { method: 'POST', headers: owner });
    assert.equal(second.status, 200);
    assert.equal((await second.json() as { delivered: boolean }).delivered, false);
    assert.equal(calls, callsBefore + 1, 'the capped API replay is blocked before calling fetch');
    const afterSecond = (await listDead())[0];
    assert.equal(afterSecond?.replayCount, 1, 'the capped replay does not increment replayCount');
    const cappedAudit = hub.journal.read('audit').filter((line) => line.kind === 'notify.dead_letter_replay').at(-1);
    assert.equal(cappedAudit?.data.blocked, true);
    assert.equal(cappedAudit?.data.detail, DEAD_LETTER_REPLAY_LIMIT_DETAIL);
    assert.equal(cappedAudit?.data.replayCount, 1);
  } finally {
    await hub.close();
  }
});
