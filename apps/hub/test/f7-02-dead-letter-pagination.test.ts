// F7-02 / NFR-S 死信列表分页：GET /api/notifications/dead-letters 的 limit/offset 截取、total 元数据、默认全量、非法参数 400 与权限。
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { NotifyDeadLettersResponseSchema } from '@hearth/protocol';
import type { AccountConfig } from '../src/auth.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';

const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f7-deadpage-'));
const hookChannels = (target: string) => [
  { id: 'in-app', kind: 'in_app' as const, enabled: true, minSeverity: 'severe' as const },
  { id: 'hook', kind: 'webhook' as const, enabled: true, minSeverity: 'warning' as const, target },
];
const observation = (id: string, type: string): Record<string, unknown> => ({
  id, type, severity: 'severe', phase: 'raised', t: 10, trackId: 1,
  pos: [2, 2], roomId: 'living', message: '真实观察到的跌倒', evidence: ['外部传感器观察'], modalities: ['rf'],
});
const TYPES = ['fall', 'apnea', 'bradypnea', 'tachypnea', 'intrusion'] as const;

test('F7-02 dead-letter API paginates oldest first with limit/offset, reports totals and rejects invalid queries', async () => {
  const scene = demoScene();
  const plan = demoPlan(scene);
  const dir = freshDir();
  const accounts: AccountConfig[] = [
    { id: 'owner', role: 'owner', token: 'owner-token' },
    { id: 'guest', role: 'guest', token: 'guest-token' },
  ];
  const fakeFetch: typeof fetch = async () => new Response('busy', { status: 503 });
  const hub = await createHub({
    scene, plan, dataDir: dir, port: 0, clock: false, accounts,
    notifications: { tickMs: 0, allowPrivateTargets: true, fetch: fakeFetch, webhookRetries: 0 },
  });
  const owner = { authorization: 'Bearer owner-token', 'content-type': 'application/json' };
  const guest = { authorization: 'Bearer guest-token' };
  try {
    const policy = await fetch(`${hub.url}/api/notifications/policy`, {
      method: 'POST', headers: owner,
      body: JSON.stringify({ channels: hookChannels('http://127.0.0.1:9/hook'), webhookAllowedHosts: ['127.0.0.1'] }),
    });
    assert.equal(policy.status, 200);
    const ids: string[] = [];
    for (let index = 1; index <= 5; index += 1) {
      const type = TYPES[index - 1] ?? 'fall';
      const id = `${type}:page-${index}`;
      ids.push(id);
      const ingested = await fetch(`${hub.url}/api/alerts/ingest`, {
        method: 'POST', headers: owner, body: JSON.stringify({ events: [observation(id, type)] }),
      });
      assert.equal(ingested.status, 200);
      await hub.notify.flush();
    }
    const list = async (query: string, headers: Record<string, string> = guest) => {
      const response = await fetch(`${hub.url}/api/notifications/dead-letters${query}`, { headers });
      assert.equal(response.status, 200, query);
      return NotifyDeadLettersResponseSchema.parse(await response.json());
    };

    const all = await list('');
    assert.equal(all.total, 5);
    assert.equal(all.offset, 0);
    assert.equal(all.limit, 100);
    assert.deepEqual(all.deadLetters.map((entry) => entry.alertId), ids);
    const middle = await list('?limit=2&offset=1');
    assert.equal(middle.total, 5);
    assert.equal(middle.offset, 1);
    assert.equal(middle.limit, 2);
    assert.deepEqual(middle.deadLetters.map((entry) => entry.alertId), ids.slice(1, 3));
    const firstPage = await list('?limit=2');
    assert.equal(firstPage.offset, 0);
    assert.deepEqual(firstPage.deadLetters.map((entry) => entry.alertId), ids.slice(0, 2));
    const tail = await list('?limit=2&offset=4');
    assert.equal(tail.total, 5);
    assert.deepEqual(tail.deadLetters.map((entry) => entry.alertId), [ids[4]]);
    const beyond = await list('?offset=10');
    assert.equal(beyond.total, 5);
    assert.equal(beyond.offset, 10);
    assert.deepEqual(beyond.deadLetters, []);
    assert.equal((await list('?limit=100&offset=0')).deadLetters.length, 5);

    for (const query of [
      '?limit=0', '?limit=101', '?limit=abc', '?limit=1.5', '?limit=-1', '?limit=',
      '?offset=-1', '?offset=abc', '?offset=1.5', '?offset=',
    ]) {
      const bad = await fetch(`${hub.url}/api/notifications/dead-letters${query}`, { headers: guest });
      assert.equal(bad.status, 400, query);
      assert.equal((await bad.json() as { error: string }).error, 'bad_dead_letter_query', query);
    }
    assert.equal((await fetch(`${hub.url}/api/notifications/dead-letters`)).status, 401);
  } finally {
    await hub.close();
  }
});
