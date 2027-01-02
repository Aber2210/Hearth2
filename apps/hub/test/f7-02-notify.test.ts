// F7-02/03/05/08 告警通知：按级别路由、至少两条渠道、去重、免打扰紧急豁免、默认 5/15 分钟升级、
// 确认取消升级、演练零外发；真实 Webhook 投递与失败记录；网关 API 权限/持久化/留存保留策略。
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { AlertRecord } from '@hearth/protocol';
import type { AccountConfig } from '../src/auth.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import { createJournal } from '../src/journal.ts';
import { createNotifyService, type NotifyTransport } from '../src/notify.ts';
import { type Hub } from '../src/server.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';

const scene = demoScene();
const plan = demoPlan(scene);
const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f7-notify-'));
const AUTH = (token: string): Record<string, string> => ({
  authorization: `Bearer ${token}`,
  'content-type': 'application/json',
});

const alert = (overrides: Partial<AlertRecord> = {}): AlertRecord => ({
  id: 'fall:1', type: 'fall', severity: 'severe', status: 'open', recurrences: 0, raisedAt: 1,
  message: '李奶奶疑似跌倒', evidence: ['规则：倒地'], modalities: ['rf'], suppressed: false, ...overrides,
});

test('F7-02/03/05 notification service routes by severity, dedupes, escalates at 5/15 min, exempts critical in quiet hours, and keeps drills local', async () => {
  const sent: Array<{ kind: string; alertId: string; escalation: number; contactId?: string; channelId: string; target?: string }> = [];
  const transport = (kind: string): NotifyTransport => (message) => {
    sent.push({
      kind, alertId: message.alert.id, escalation: message.escalation, channelId: message.channel.id,
      ...(message.contact === undefined ? {} : { contactId: message.contact.id }),
      ...(message.target === undefined ? {} : { target: message.target }),
    });
    return true;
  };
  const journal = createJournal(freshDir());
  const service = createNotifyService({
    journal,
    transports: { in_app: transport('in_app'), system_push: transport('system_push'), sms: transport('sms'), voice_call: transport('voice_call'), webhook: transport('webhook') },
  });

  // Severe routes to both default channels; a repeated observe without a state change does not notify again.
  service.observe(alert({ id: 'a1', severity: 'severe' }), { drill: false, at: '2026-12-17T09:00:00.000Z' });
  await service.flush();
  assert.deepEqual(sent.map((item) => [item.alertId, item.kind, item.escalation, item.contactId]), [
    ['a1', 'in_app', 0, 'primary'], ['a1', 'system_push', 0, 'primary'],
  ]);
  service.observe(alert({ id: 'a1', severity: 'severe' }), { drill: false, at: '2026-12-17T09:00:01.000Z' });
  await service.flush();
  assert.equal(sent.length, 2, 'the same open state is not pushed twice');
  service.observe(alert({ id: 'a2', severity: 'info' }), { drill: false, at: '2026-12-17T09:00:02.000Z' });
  service.observe(alert({ id: 'a3', severity: 'warning' }), { drill: false, at: '2026-12-17T09:00:03.000Z' });
  service.observe(alert({ id: 'a4', suppressed: true }), { drill: false, at: '2026-12-17T09:00:04.000Z' });
  await service.flush();
  assert.deepEqual(sent.filter((item) => item.alertId === 'a2').map((item) => item.kind), ['in_app']);
  assert.deepEqual(sent.filter((item) => item.alertId === 'a3').map((item) => item.kind), ['in_app']);
  assert.equal(sent.some((item) => item.alertId === 'a4'), false, 'suppressed duplicate alerts are never pushed');

  // Escalation: 5 min -> backup, 15 min -> emergency; repeated checks do not repeat a step.
  const openA1 = [alert({ id: 'a1', severity: 'severe' })];
  assert.equal(await service.escalate(openA1, '2026-12-17T09:04:59.000Z', false), 0);
  assert.equal(await service.escalate(openA1, '2026-12-17T09:05:00.000Z', false), 1);
  assert.deepEqual(sent.filter((item) => item.alertId === 'a1' && item.escalation === 1).map((item) => [item.kind, item.contactId]), [
    ['in_app', 'backup'], ['system_push', 'backup'],
  ]);
  assert.equal(await service.escalate(openA1, '2026-12-17T09:05:00.000Z', false), 0);
  assert.equal(await service.escalate(openA1, '2026-12-17T09:15:00.000Z', false), 1);
  assert.deepEqual(sent.filter((item) => item.alertId === 'a1' && item.escalation === 2).map((item) => item.contactId), ['emergency', 'emergency']);
  assert.equal(await service.escalate(openA1, '2026-12-17T09:30:00.000Z', false), 0, 'no steps after the last contact');

  // Acknowledging cancels further escalation.
  service.observe(alert({ id: 'b1', severity: 'warning' }), { drill: false, at: '2026-12-17T10:00:00.000Z' });
  await service.flush();
  service.observe(alert({ id: 'b1', severity: 'warning', status: 'acknowledged', acknowledgedAt: 12, acknowledgedBy: '照护者' }), { drill: false, at: '2026-12-17T10:01:00.000Z' });
  await service.flush();
  const beforeB1 = sent.filter((item) => item.alertId === 'b1').length;
  assert.equal(await service.escalate([alert({ id: 'b1', severity: 'warning' })], '2026-12-17T10:20:00.000Z', false), 0);
  assert.equal(sent.filter((item) => item.alertId === 'b1').length, beforeB1);

  // Severity raised by fusion (warning -> critical) notifies again (both channels).
  service.observe(alert({ id: 'c1', severity: 'warning' }), { drill: false, at: '2026-12-17T09:20:00.000Z' });
  await service.flush();
  service.observe(alert({ id: 'c1', severity: 'critical' }), { drill: false, at: '2026-12-17T09:20:05.000Z' });
  await service.flush();
  assert.equal(sent.filter((item) => item.alertId === 'c1').length, 3);
  assert.deepEqual(sent.filter((item) => item.alertId === 'c1').map((item) => item.kind), ['in_app', 'in_app', 'system_push']);

  // Quiet hours hold back only info-level alerts; warning, severe and critical still go out
  // (SRS night row "免打扰仅抑制提示级" together with F7-05 "紧急级不受免打扰限制"; changed on purpose in
  // WU-275 — a severe fall at 23:00 must not wait for the morning).
  service.updatePolicy({
    channels: [
      { id: 'in-app', kind: 'in_app', enabled: true, minSeverity: 'info' },
      { id: 'system-push', kind: 'system_push', enabled: true, minSeverity: 'info' },
    ],
    quietHours: { enabled: true, start: '22:00', end: '07:00', utcOffsetMinutes: 0 },
  });
  service.observe(alert({ id: 'd1', severity: 'severe' }), { drill: false, at: '2026-12-17T23:00:00.000Z' });
  service.observe(alert({ id: 'd2', severity: 'critical' }), { drill: false, at: '2026-12-17T23:00:01.000Z' });
  service.observe(alert({ id: 'd3', severity: 'info' }), { drill: false, at: '2026-12-17T23:00:02.000Z' });
  await service.flush();
  assert.deepEqual(sent.filter((item) => item.alertId === 'd1').map((item) => item.kind), ['in_app', 'system_push'], 'a severe alert is not held back by quiet hours');
  assert.deepEqual(sent.filter((item) => item.alertId === 'd2').map((item) => item.kind), ['in_app', 'system_push']);
  assert.equal(sent.some((item) => item.alertId === 'd3'), false, 'an info alert is held back by quiet hours');
  const quietDeliveries = service.deliveries().filter((item) => item.alertId === 'd3');
  assert.ok(quietDeliveries.length > 0);
  assert.ok(quietDeliveries.every((item) => item.outcome === 'suppressed' && item.reason === 'quiet_hours'));

  // F7-08 drills: recorded as suppressed, zero transport calls and no escalation.
  service.observe(alert({ id: 'e1', severity: 'critical' }), { drill: true, at: '2026-12-17T23:10:00.000Z' });
  await service.flush();
  assert.equal(sent.some((item) => item.alertId === 'e1'), false, 'drill alerts never leave the hub');
  assert.deepEqual(
    service.deliveries().filter((item) => item.alertId === 'e1').map((item) => [item.outcome, item.reason, item.escalation]),
    [['suppressed', 'drill', 0], ['suppressed', 'drill', 0]],
  );
  assert.equal(await service.escalate([alert({ id: 'e1', severity: 'critical' })], '2026-12-17T23:40:00.000Z', false), 0);

  // SMS/voice take the escalated contact's phone when present.
  service.updatePolicy({
    quietHours: { enabled: false, start: '22:00', end: '07:00', utcOffsetMinutes: 0 },
    contacts: [
      { id: 'primary', name: '主要联系人', phone: '+8613800000001' },
      { id: 'backup', name: '备用联系人', phone: '+8613800000002' },
      { id: 'emergency', name: '紧急联系人', phone: '+8613800000003' },
    ],
    channels: [
      { id: 'in-app', kind: 'in_app', enabled: true, minSeverity: 'info' },
      { id: 'sms-backup', kind: 'sms', enabled: true, minSeverity: 'severe', target: '+8613800000099' },
    ],
  });
  service.observe(alert({ id: 'f1', severity: 'severe' }), { drill: false, at: '2026-12-17T08:00:00.000Z' });
  await service.flush();
  assert.equal(sent.find((item) => item.alertId === 'f1' && item.kind === 'sms')?.target, '+8613800000001');
  assert.equal(await service.escalate([alert({ id: 'f1', severity: 'severe' })], '2026-12-17T08:05:00.000Z', false), 1);
  assert.equal(sent.filter((item) => item.alertId === 'f1' && item.kind === 'sms').at(-1)?.target, '+8613800000002');
  assert.equal(journal.verify('audit'), true);
});

test('F7-02 webhook channel posts JSON to the configured URL and records failures without stopping other channels', async () => {
  const received: Array<Record<string, unknown>> = [];
  const server = createServer((req, res) => {
    let text = '';
    req.on('data', (chunk: Buffer) => { text += chunk.toString('utf8'); });
    req.on('end', () => {
      received.push(JSON.parse(text) as Record<string, unknown>);
      res.writeHead(204);
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  const journal = createJournal(freshDir());
  const service = createNotifyService({ journal, allowPrivateTargets: true });
  service.updatePolicy({
    channels: [
      { id: 'in-app', kind: 'in_app', enabled: true, minSeverity: 'info' },
      { id: 'hook', kind: 'webhook', enabled: true, minSeverity: 'warning', target: `http://127.0.0.1:${port}/hook` },
    ],
  });
  service.observe(alert({ id: 'hook-ok', severity: 'warning' }), { drill: false, at: '2026-12-17T09:00:00.000Z' });
  await service.flush();
  assert.equal(received.length, 1);
  assert.equal((received[0]?.alert as { id?: string }).id, 'hook-ok');
  assert.equal(received[0]?.channel, 'hook');
  assert.equal(received[0]?.escalation, 0);
  assert.deepEqual(service.deliveries().filter((item) => item.alertId === 'hook-ok').map((item) => [item.channelId, item.outcome]), [
    ['in-app', 'delivered'], ['hook', 'delivered'],
  ]);

  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  service.observe(alert({ id: 'hook-fail', severity: 'warning' }), { drill: false, at: '2026-12-17T09:01:00.000Z' });
  await service.flush();
  assert.deepEqual(service.deliveries().filter((item) => item.alertId === 'hook-fail').map((item) => [item.channelId, item.outcome]), [
    ['in-app', 'delivered'], ['hook', 'failed'],
  ]);
  assert.equal(journal.verify('audit'), true);
});

test('F7-08 hub API enforces owner-only policy, suppresses every drill notification, audits deliveries, and keeps policy across purge and restart', async () => {
  const dataDir = freshDir();
  let nowIso = '2026-12-17T09:00:00.000Z';
  const calls: string[] = [];
  const transports: { in_app: NotifyTransport; system_push: NotifyTransport } = {
    in_app: () => { calls.push('in_app'); return true; },
    system_push: () => { calls.push('system_push'); return true; },
  };
  const accounts: AccountConfig[] = [
    { id: 'owner', role: 'owner', token: 'owner-token' },
    { id: 'caregiver', role: 'caregiver', token: 'care-token' },
    { id: 'guest', role: 'guest', token: 'guest-token' },
  ];
  const makeOptions = () => ({
    scene, plan, dataDir, port: 0, clock: false, now: () => nowIso, accounts, purgeEveryMs: 0,
    notifications: { transports, tickMs: 0 },
  });
  let hub: Hub = await createHub(makeOptions());
  try {
    const initial = await fetch(`${hub.url}/api/notifications`, { headers: AUTH('owner-token') }).then((r) => r.json()) as {
      policy: { channels: Array<{ id: string }>; escalation: Array<{ afterMinutes: number; contactId: string }>; quietHours: { utcOffsetMinutes: number } };
      deliveries: unknown[];
    };
    assert.deepEqual(initial.policy.channels.map((channel) => channel.id), ['in-app', 'system-push']);
    assert.deepEqual(initial.policy.escalation, [
      { afterMinutes: 5, contactId: 'backup' }, { afterMinutes: 15, contactId: 'emergency' },
    ]);
    assert.deepEqual(initial.deliveries, []);

    const policyBody = JSON.stringify({ quietHours: { enabled: false, start: '22:00', end: '07:00', utcOffsetMinutes: 480 } });
    assert.equal((await fetch(`${hub.url}/api/notifications/policy`, { method: 'POST', headers: AUTH('guest-token'), body: policyBody })).status, 403);
    assert.equal((await fetch(`${hub.url}/api/notifications/policy`, { method: 'POST', headers: AUTH('care-token'), body: policyBody })).status, 403);
    assert.equal((await fetch(`${hub.url}/api/notifications/check`, { method: 'POST', headers: AUTH('guest-token'), body: '{}' })).status, 403);
    const invalid = await fetch(`${hub.url}/api/notifications/policy`, {
      method: 'POST', headers: AUTH('owner-token'), body: JSON.stringify({ channels: [{ id: 'only', kind: 'in_app', enabled: true, minSeverity: 'info' }] }),
    });
    assert.equal(invalid.status, 400);
    assert.equal(((await invalid.json()) as { error: string }).error, 'bad_notify_policy');
    const updated = await fetch(`${hub.url}/api/notifications/policy`, {
      method: 'POST', headers: AUTH('owner-token'), body: policyBody,
    });
    assert.equal(updated.status, 200);
    assert.equal(((await updated.json()) as { policy: { quietHours: { utcOffsetMinutes: number } } }).policy.quietHours.utcOffsetMinutes, 480);

    // A drill raises alerts, keeps them in the local ledger/stream, and never calls a notification transport.
    hub.startDrill('fall-living-room', 1);
    hub.tick(330);
    assert.ok(hub.alerts.list().some((record) => record.type === 'fall'));
    await hub.notify.flush();
    assert.deepEqual(calls, [], 'drill alerts produce zero outbound notification attempts');
    const drillDeliveries = hub.notify.deliveries();
    assert.ok(drillDeliveries.length > 0);
    assert.ok(drillDeliveries.every((item) => item.outcome === 'suppressed' && item.reason === 'drill'));
    const check = await fetch(`${hub.url}/api/notifications/check`, { method: 'POST', headers: AUTH('owner-token'), body: '{}' });
    assert.equal(check.status, 200);
    assert.equal(((await check.json()) as { fired: number }).fired, 0);
    assert.deepEqual(calls, []);
    hub.stopDrill();
    await hub.notify.flush();
    assert.deepEqual(calls, []);

    const afterDrill = await fetch(`${hub.url}/api/notifications`, { headers: AUTH('owner-token') }).then((r) => r.json()) as {
      deliveries: Array<{ outcome: string; reason?: string }>;
    };
    assert.ok(afterDrill.deliveries.length > 0);
    assert.ok(afterDrill.deliveries.every((item) => item.outcome === 'suppressed' && item.reason === 'drill'));
    const audit = hub.journal.read('audit');
    assert.ok(audit.some((line) => line.kind === 'notify.policy_updated'));
    assert.ok(audit.some((line) => line.kind === 'notify.delivery'));
    assert.equal(hub.journal.verify('audit'), true);

    // Retention purges old delivery lines but keeps the durable notification policy entry.
    nowIso = '2028-06-01T00:00:00.000Z';
    const purged = await fetch(`${hub.url}/api/retention/purge`, { method: 'POST', headers: AUTH('owner-token'), body: '{}' });
    assert.equal(purged.status, 200);
    const afterPurge = await fetch(`${hub.url}/api/notifications`, { headers: AUTH('owner-token') }).then((r) => r.json()) as {
      policy: { quietHours: { utcOffsetMinutes: number } }; deliveries: unknown[];
    };
    assert.equal(afterPurge.policy.quietHours.utcOffsetMinutes, 480);
    assert.deepEqual(afterPurge.deliveries, [], 'old delivery audit lines are purged');
    assert.equal(hub.journal.verify('audit'), true);

    await hub.close();
    hub = await createHub(makeOptions());
    const restored = await fetch(`${hub.url}/api/notifications`, { headers: AUTH('owner-token') }).then((r) => r.json()) as {
      policy: { quietHours: { utcOffsetMinutes: number } };
    };
    assert.equal(restored.policy.quietHours.utcOffsetMinutes, 480, 'notification policy survives restart');
    assert.equal(hub.journal.verify('audit'), true);
  } finally {
    await hub.close();
  }
});

test('F7-02 the notification state names the channel kinds that really have a transport (WU-275)', async () => {
  const hub = await createHub({ scene, plan, dataDir: freshDir(), port: 0, clock: false, token: 'notify-token' });
  try {
    const state = await fetch(`${hub.url}/api/notifications`, { headers: AUTH('notify-token') }).then((r) => r.json()) as { availableChannels?: string[] };
    assert.deepEqual(state.availableChannels, ['in_app', 'webhook'], 'system push, SMS and voice have no transport and must not look usable');
  } finally {
    await hub.close();
  }
});
