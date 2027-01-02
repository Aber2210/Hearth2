// F7-02/03/05 非演练告警入口：owner 专用 POST /api/alerts/ingest 经校验进入告警台账/状态流/通知；
// 运行时触发双渠道、5/15 分钟升级与确认取消；guest/caregiver 被拒并写越权审计。
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { AccountConfig } from '../src/auth.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import type { NotifyTransport } from '../src/notify.ts';
import { type Hub } from '../src/server.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';

const scene = demoScene();
const plan = demoPlan(scene);
const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f7-ingest-'));
const AUTH = (token: string): Record<string, string> => ({
  authorization: `Bearer ${token}`,
  'content-type': 'application/json',
});
const ACCOUNTS: AccountConfig[] = [
  { id: 'owner', role: 'owner', token: 'owner-token' },
  { id: 'caregiver', role: 'caregiver', token: 'care-token' },
  { id: 'guest', role: 'guest', token: 'guest-token' },
];

const observation = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'fall:obs-1', type: 'fall', severity: 'severe', phase: 'raised', t: 100, trackId: 1,
  pos: [2, 2], roomId: 'living', message: '真实观察到的跌倒', evidence: ['外部传感器观察'], modalities: ['rf'],
  ...overrides,
});

test('F7-02/03/05 real (non-drill) alerts enter through the owner-only ingest API, notify both channels, escalate at 5/15 min, and stop after acknowledgement', async () => {
  const dataDir = freshDir();
  let nowIso = '2026-12-17T09:00:00.000Z';
  const sent: Array<{ kind: string; alertId: string; escalation: number; contactId?: string }> = [];
  const transport = (kind: string): NotifyTransport => (message) => {
    sent.push({
      kind, alertId: message.alert.id, escalation: message.escalation,
      ...(message.contact === undefined ? {} : { contactId: message.contact.id }),
    });
    return true;
  };
  let hub: Hub = await createHub({
    scene, plan, dataDir, port: 0, clock: false, now: () => nowIso, accounts: ACCOUNTS, purgeEveryMs: 0,
    notifications: { transports: { in_app: transport('in_app'), system_push: transport('system_push') }, tickMs: 0 },
  });
  try {
    // Auth and validation.
    assert.equal((await fetch(`${hub.url}/api/alerts/ingest`, { method: 'POST', headers: AUTH('guest-token'), body: JSON.stringify({ events: [observation()] }) })).status, 403);
    assert.equal((await fetch(`${hub.url}/api/alerts/ingest`, { method: 'POST', headers: AUTH('care-token'), body: JSON.stringify({ events: [observation()] }) })).status, 403);
    const empty = await fetch(`${hub.url}/api/alerts/ingest`, { method: 'POST', headers: AUTH('owner-token'), body: JSON.stringify({ events: [] }) });
    assert.equal(empty.status, 400);
    assert.equal(((await empty.json()) as { error: string }).error, 'bad_anomalies');
    const malformed = await fetch(`${hub.url}/api/alerts/ingest`, { method: 'POST', headers: AUTH('owner-token'), body: JSON.stringify({ events: [{ type: 'fall' }] }) });
    assert.equal(malformed.status, 400);
    assert.match(((await malformed.json()) as { message: string }).message, /events\[0\]/);

    // Owner ingests a real alert: it lands in the ledger, journal and both default notification channels.
    const ingested = await fetch(`${hub.url}/api/alerts/ingest`, {
      method: 'POST', headers: AUTH('owner-token'), body: JSON.stringify({ events: [observation()] }),
    });
    assert.equal(ingested.status, 200);
    const body = await ingested.json() as { ok: boolean; changed: number; alerts: Array<{ id: string; status: string; suppressed: boolean }> };
    assert.equal(body.ok, true);
    assert.equal(body.changed, 1);
    assert.deepEqual(body.alerts.map((record) => [record.id, record.status, record.suppressed]), [['fall:obs-1', 'open', false]]);
    assert.ok(hub.alerts.list().some((record) => record.id === 'fall:obs-1'));
    assert.ok(hub.journal.alerts().some((record) => record.id === 'fall:obs-1'));
    await hub.notify.flush();
    assert.deepEqual(sent.map((item) => [item.alertId, item.kind, item.escalation, item.contactId]), [
      ['fall:obs-1', 'in_app', 0, 'primary'], ['fall:obs-1', 'system_push', 0, 'primary'],
    ]);
    const firstState = await fetch(`${hub.url}/api/notifications`, { headers: AUTH('owner-token') }).then((r) => r.json()) as {
      deliveries: Array<{ alertId: string; channelId: string; outcome: string; escalation: number }>;
    };
    assert.deepEqual(
      firstState.deliveries.filter((item) => item.alertId === 'fall:obs-1').map((item) => [item.channelId, item.outcome, item.escalation]),
      [['in-app', 'delivered', 0], ['system-push', 'delivered', 0]],
    );
    const ingestAudit = hub.journal.read('audit').find((line) => line.kind === 'alerts.ingested');
    assert.ok(ingestAudit);
    assert.equal(ingestAudit.data.by, 'owner');
    assert.equal(ingestAudit.data.role, 'owner');
    assert.deepEqual(ingestAudit.data.ids, ['fall:obs-1']);

    // Runtime escalation through the owner-only check API: 5 min -> backup, 15 min -> emergency.
    nowIso = '2026-12-17T09:05:00.000Z';
    const atFive = await fetch(`${hub.url}/api/notifications/check`, { method: 'POST', headers: AUTH('owner-token'), body: '{}' });
    assert.equal(atFive.status, 200);
    assert.equal(((await atFive.json()) as { fired: number }).fired, 1);
    await hub.notify.flush();
    assert.deepEqual(sent.filter((item) => item.escalation === 1).map((item) => [item.kind, item.contactId]), [
      ['in_app', 'backup'], ['system_push', 'backup'],
    ]);
    nowIso = '2026-12-17T09:15:00.000Z';
    const atFifteen = await fetch(`${hub.url}/api/notifications/check`, { method: 'POST', headers: AUTH('owner-token'), body: '{}' });
    assert.equal(((await atFifteen.json()) as { fired: number }).fired, 1);
    await hub.notify.flush();
    assert.deepEqual(sent.filter((item) => item.escalation === 2).map((item) => item.contactId), ['emergency', 'emergency']);

    // Acknowledge: further checks fire nothing and send nothing.
    const acked = await fetch(`${hub.url}/api/alerts/${encodeURIComponent('fall:obs-1')}/ack`, {
      method: 'POST', headers: AUTH('owner-token'), body: JSON.stringify({ by: '房主', note: '已处理' }),
    });
    assert.equal(acked.status, 200);
    await hub.notify.flush();
    const beforeAckCheck = sent.length;
    nowIso = '2026-12-17T09:40:00.000Z';
    const afterAck = await fetch(`${hub.url}/api/notifications/check`, { method: 'POST', headers: AUTH('owner-token'), body: '{}' });
    assert.equal(((await afterAck.json()) as { fired: number }).fired, 0);
    assert.equal(sent.length, beforeAckCheck);
    assert.equal(hub.journal.verify('audit'), true);
    assert.equal(hub.journal.verify('alerts'), true);

    // Ingested alerts keep working with the normal alert lifecycle and survive a restart in the alert log.
    const clearing = await fetch(`${hub.url}/api/alerts/ingest`, {
      method: 'POST', headers: AUTH('owner-token'), body: JSON.stringify({ events: [observation({ id: 'fall:obs-2', t: 110 })] }),
    });
    assert.equal(clearing.status, 200);
    await hub.notify.flush();
    const closed = await fetch(`${hub.url}/api/alerts/ingest`, {
      method: 'POST', headers: AUTH('owner-token'),
      body: JSON.stringify({ events: [observation({ id: 'fall:obs-2', t: 115, phase: 'cleared', severity: 'severe', message: '已站起' })] }),
    });
    assert.equal(closed.status, 200);
    const closedBody = await closed.json() as { alerts: Array<{ id: string; status: string }> };
    assert.deepEqual(closedBody.alerts.map((record) => [record.id, record.status]), [['fall:obs-2', 'closed']]);

    await hub.close();
    hub = await createHub({
      scene, plan, dataDir, port: 0, clock: false, now: () => nowIso, accounts: ACCOUNTS, purgeEveryMs: 0,
      notifications: { transports: { in_app: transport('in_app'), system_push: transport('system_push') }, tickMs: 0 },
    });
    const restored = await fetch(`${hub.url}/api/alerts`, { headers: AUTH('owner-token') }).then((r) => r.json()) as Array<{ id: string; status: string }>;
    assert.equal(restored.find((record) => record.id === 'fall:obs-2')?.status, 'closed');
    assert.equal(hub.journal.verify('audit'), true);
    assert.equal(hub.journal.verify('alerts'), true);
  } finally {
    await hub.close();
  }
});