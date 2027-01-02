// F7-02 通知策略修改历史：从 notify.policy_updated 审计行按序返回合法策略、limit 钳制、忽略非法行与网关 API。
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { NotifyPolicyHistoryResponseSchema, NotifyPolicySchema } from '@hearth/protocol';
import type { AccountConfig } from '../src/auth.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import { createJournal } from '../src/journal.ts';
import { createNotifyService } from '../src/notify.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';

const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f7-history-'));

test('F7-02 notify service returns valid policy update history in order with bounded limits', () => {
  let tick = 0;
  const clock = (): string => new Date(Date.UTC(2026, 11, 17, 9, 0, tick++)).toISOString();
  const journal = createJournal(freshDir(), clock);
  const service = createNotifyService({ journal });
  assert.deepEqual(service.policyHistory(), []);
  const first = service.updatePolicy({ quietHours: { enabled: true, start: '23:00', end: '06:00' } });
  const second = service.updatePolicy({
    quietHours: { enabled: false }, webhookAllowedHosts: ['hooks.example.com'],
  });
  const third = service.updatePolicy({ channels: [
    { id: 'in-app', kind: 'in_app', enabled: true, minSeverity: 'info' },
    { id: 'system-push', kind: 'system_push', enabled: true, minSeverity: 'severe' },
    { id: 'hook', kind: 'webhook', enabled: false, minSeverity: 'warning', target: 'https://hooks.example.com/hook' },
  ] });
  journal.audit('notify.policy_updated', { policy: { channels: 'not-a-policy' } });
  journal.audit('notify.delivery', { at: clock(), alertId: 'x' });
  const history = service.policyHistory();
  assert.equal(history.length, 3);
  assert.deepEqual(history.map((entry) => entry.policy), [first, second, third]);
  assert.equal(history[0]?.at, '2026-12-17T09:00:00.000Z');
  assert.equal(history[2]?.at, '2026-12-17T09:00:02.000Z');
  assert.deepEqual(service.policyHistory(1), [history[2]]);
  assert.deepEqual(service.policyHistory(0), [history[2]], 'limit is clamped to at least 1');
  assert.equal(service.policyHistory(999).length, 3);
  assert.equal(service.policyHistory(Number.NaN).length, 3, 'non-finite limit falls back to the default');

  const reloaded = createNotifyService({ journal });
  assert.deepEqual(reloaded.policyHistory(), history, 'history survives service reload');
  assert.deepEqual(reloaded.policy(), third);
});

test('F7-02 hub exposes notification policy history to authenticated viewers', async () => {
  const scene = demoScene();
  const plan = demoPlan(scene);
  const accounts: AccountConfig[] = [
    { id: 'owner', role: 'owner', token: 'owner-token' },
    { id: 'guest', role: 'guest', token: 'guest-token' },
  ];
  const hub = await createHub({ scene, plan, dataDir: freshDir(), port: 0, clock: false, accounts });
  try {
    const update = (quietStart: string): Promise<Response> => fetch(`${hub.url}/api/notifications/policy`, {
      method: 'POST',
      headers: { authorization: 'Bearer owner-token', 'content-type': 'application/json' },
      body: JSON.stringify({ quietHours: { enabled: true, start: quietStart, end: '06:30' } }),
    });
    assert.equal((await update('22:30')).status, 200);
    assert.equal((await update('23:30')).status, 200);
    const response = await fetch(`${hub.url}/api/notifications/policy/history`, {
      headers: { authorization: 'Bearer guest-token' },
    });
    assert.equal(response.status, 200);
    const body = NotifyPolicyHistoryResponseSchema.parse(await response.json());
    assert.ok(body.history.length >= 2);
    const last = body.history.at(-1);
    assert.ok(last !== undefined);
    assert.equal(NotifyPolicySchema.parse(last.policy).quietHours.start, '23:30');
    assert.equal(last.policy.quietHours.end, '06:30');
    assert.ok(Date.parse(last.at) <= Date.now());
  } finally {
    await hub.close();
  }
});
