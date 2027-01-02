// F7-02 / NFR-S 死信删除（WU-075）：服务删除并审计、持久化清空、未知 id/无存储返回 false；网关 owner-only 接口、guest 403 与 404。
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  NotifyDeadLetterRemoveResponseSchema, NotifyDeadLettersResponseSchema, type AlertRecord,
} from '@hearth/protocol';
import type { AccountConfig } from '../src/auth.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import { createJournal } from '../src/journal.ts';
import { createNotifyService } from '../src/notify.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';

const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f7-deadrm-'));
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

test('F7-02 removing a dead letter drops it permanently, audits metadata and rejects unknown ids', async () => {
  const dir = freshDir();
  const journal = createJournal(dir);
  const deadLettersFile = join(dir, 'notify-dead-letters.json');
  const service = createNotifyService({
    journal, fetch: async () => new Response('busy', { status: 503 }), lookup: publicLookup, webhookRetries: 0,
    deadLettersFile, now: () => 1_767_000_000_000,
  });
  service.updatePolicy({ channels: hookChannels('https://hooks.example.com/hook'), webhookAllowedHosts: ['hooks.example.com'] });
  service.observe(warning('rm-1'), { drill: false, at: '2026-12-17T09:00:00.000Z' });
  await service.flush();
  const entry = service.deadLetters()[0];
  assert.ok(entry !== undefined);
  assert.equal(service.removeDeadLetter('missing-id'), false);
  assert.equal(service.deadLetters().length, 1);
  assert.equal(service.removeDeadLetter(entry.id), true);
  assert.deepEqual(service.deadLetters(), []);
  assert.deepEqual(JSON.parse(readFileSync(deadLettersFile, 'utf8')), []);
  assert.equal(service.removeDeadLetter(entry.id), false, 'removing twice reports not found');
  const audit = journal.read('audit').filter((line) => line.kind === 'notify.dead_letter_removed');
  assert.equal(audit.length, 1);
  assert.equal(audit[0]?.data.id, entry.id);
  assert.equal(audit[0]?.data.alertId, 'rm-1');
  assert.equal(audit[0]?.data.channelId, 'hook');
  assert.equal(audit[0]?.data.escalation, 0);
  assert.equal(audit[0]?.data.replayCount, 0);
  assert.equal(journal.verify('audit'), true);
  const reloaded = createNotifyService({ journal: createJournal(dir), deadLettersFile, now: () => 1_767_000_000_000 });
  assert.deepEqual(reloaded.deadLetters(), []);
  const noStore = createNotifyService({ journal: createJournal(freshDir()) });
  assert.equal(noStore.removeDeadLetter(entry.id), false);
});

test('F7-02 hub allows only the owner to remove dead letters and reports unknown ids as 404', async () => {
  const scene = demoScene();
  const plan = demoPlan(scene);
  const dir = freshDir();
  const accounts: AccountConfig[] = [
    { id: 'owner', role: 'owner', token: 'owner-token' },
    { id: 'guest', role: 'guest', token: 'guest-token' },
  ];
  const hub = await createHub({
    scene, plan, dataDir: dir, port: 0, clock: false, accounts,
    notifications: {
      tickMs: 0, allowPrivateTargets: true, fetch: async () => new Response('busy', { status: 503 }), webhookRetries: 0,
    },
  });
  const owner = { authorization: 'Bearer owner-token', 'content-type': 'application/json' };
  const guest = { authorization: 'Bearer guest-token' };
  try {
    const policy = await fetch(`${hub.url}/api/notifications/policy`, {
      method: 'POST', headers: owner,
      body: JSON.stringify({ channels: hookChannels('http://127.0.0.1:9/hook'), webhookAllowedHosts: ['127.0.0.1'] }),
    });
    assert.equal(policy.status, 200);
    const ingested = await fetch(`${hub.url}/api/alerts/ingest`, {
      method: 'POST', headers: owner, body: JSON.stringify({ events: [observation('fall:rm-api')] }),
    });
    assert.equal(ingested.status, 200);
    await hub.notify.flush();
    const listed = await fetch(`${hub.url}/api/notifications/dead-letters`, { headers: guest });
    const entry = NotifyDeadLettersResponseSchema.parse(await listed.json()).deadLetters[0];
    assert.ok(entry !== undefined);
    const removeUrl = `${hub.url}/api/notifications/dead-letters/${encodeURIComponent(entry.id)}/remove`;
    const guestRemove = await fetch(removeUrl, { method: 'POST', headers: guest, body: '{}' });
    assert.equal(guestRemove.status, 403);
    await guestRemove.arrayBuffer();
    assert.equal(hub.notify.deadLetters().length, 1, 'guest removal is denied');
    const unknown = await fetch(`${hub.url}/api/notifications/dead-letters/${encodeURIComponent('missing')}/remove`, {
      method: 'POST', headers: owner, body: '{}',
    });
    assert.equal(unknown.status, 404);
    assert.equal((await unknown.json() as { error: string }).error, 'unknown_dead_letter');
    const removed = await fetch(removeUrl, { method: 'POST', headers: owner, body: '{}' });
    assert.equal(removed.status, 200);
    assert.equal(NotifyDeadLetterRemoveResponseSchema.parse(await removed.json()).ok, true);
    const after = await fetch(`${hub.url}/api/notifications/dead-letters`, { headers: guest });
    assert.equal(NotifyDeadLettersResponseSchema.parse(await after.json()).deadLetters.length, 0);
    const again = await fetch(removeUrl, { method: 'POST', headers: owner, body: '{}' });
    assert.equal(again.status, 404);
    await again.arrayBuffer();
    const audit = hub.journal.read('audit').filter((line) => line.kind === 'notify.dead_letter_removed');
    assert.equal(audit.length, 1);
    assert.equal(audit[0]?.data.alertId, 'fall:rm-api');
  } finally {
    await hub.close();
  }
});
