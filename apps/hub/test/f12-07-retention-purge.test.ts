// F12-07 留存链锚点物理清除：audit/alerts 过期行物理删除并重新以锚点哈希起链、verify 可校验；
// replay 旧帧/空 run 物理清理；持久状态（留存策略/同意/吊销令牌）与活动告警不被清除；API 仅 owner 可触发；重启后恢复且可验证。
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { AccountConfig } from '../src/auth.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import { createJournal } from '../src/journal.ts';
import { createHub, type Hub } from '../src/server.ts';

const scene = demoScene();
const plan = demoPlan(scene);
const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f12-purge-'));
const AUTH = (token: string): Record<string, string> => ({
  authorization: `Bearer ${token}`,
  'content-type': 'application/json',
});
const ACCOUNTS: AccountConfig[] = [
  { id: 'owner', role: 'owner', token: 'owner-token' },
  { id: 'caregiver', role: 'caregiver', token: 'care-token' },
  { id: 'guest', role: 'guest', token: 'guest-token' },
  { id: 'retired', role: 'guest', token: 'retired-token' },
];

test('F12-07 journal purge physically removes expired lines, anchors the re-chained kept lines, and detects tampering', () => {
  const dir = freshDir();
  let now = '2026-01-01T00:00:00.000Z';
  const journal = createJournal(dir, () => now);
  journal.audit('a.one', { n: 1 });
  now = '2026-01-02T00:00:00.000Z';
  journal.audit('a.two', { n: 2 });
  journal.audit('a.three', { n: 3 });
  now = '2026-01-03T00:00:00.000Z';
  journal.audit('a.four', { n: 4 });
  const before = journal.read('audit');
  assert.equal(before.length, 4);
  assert.equal(journal.verify('audit'), true);

  const first = journal.purge('audit', '2026-01-03T00:00:00.000Z', { at: '2026-01-04T00:00:00.000Z' });
  assert.equal(first.removed, 3);
  assert.equal(first.kept, 1);
  assert.ok(first.anchorHash && first.anchorHash.length === 64);
  const after = journal.read('audit');
  assert.deepEqual(after.map((line) => line.kind), ['a.four']);
  assert.equal(after[0]?.prev, first.anchorHash, 'kept lines are re-chained from the anchor hash');
  const rawAudit = readFileSync(join(dir, 'audit.jsonl'), 'utf8');
  assert.equal(rawAudit.includes('a.one'), false, 'expired lines are physically gone');
  assert.equal(rawAudit.includes('a.two'), false);
  assert.equal(rawAudit.includes('a.three'), false);
  assert.equal(rawAudit.includes('a.four'), true);

  const anchors = journal.anchors('audit');
  assert.equal(anchors.length, 1);
  assert.deepEqual(
    { name: anchors[0]?.name, cutoffAt: anchors[0]?.cutoffAt, removed: anchors[0]?.removed, kept: anchors[0]?.kept, oldHead: anchors[0]?.oldHead, prev: anchors[0]?.prev, at: anchors[0]?.at },
    { name: 'audit', cutoffAt: '2026-01-03T00:00:00.000Z', removed: 3, kept: 1, oldHead: before[3]?.hash, prev: '0'.repeat(64), at: '2026-01-04T00:00:00.000Z' },
  );
  assert.equal(journal.anchors('alerts').length, 0);
  assert.equal(journal.verify('audit'), true);

  now = '2026-01-05T00:00:00.000Z';
  const reloaded = createJournal(dir, () => now);
  assert.equal(reloaded.verify('audit'), true, 'anchors restore verification after a restart');
  reloaded.audit('a.five', { n: 5 });
  assert.equal(reloaded.verify('audit'), true, 'new lines chain after the anchor-backed tail');
  const second = reloaded.purge('audit', '2026-01-05T00:00:00.000Z', { at: '2026-01-06T00:00:00.000Z' });
  assert.equal(second.removed, 1);
  assert.equal(second.kept, 1);
  assert.deepEqual(reloaded.read('audit').map((line) => line.kind), ['a.five']);
  assert.equal(reloaded.anchors('audit').length, 2, 'each purge appends its own anchor');
  assert.notEqual(second.anchorHash, first.anchorHash);
  assert.equal(reloaded.anchors('audit')[1]?.prev, reloaded.anchors('audit')[0]?.hash, 'anchors form their own chain');
  assert.equal(reloaded.verify('audit'), true);

  // Tampering with a kept line breaks its digest.
  const auditPath = join(dir, 'audit.jsonl');
  const lines = readFileSync(auditPath, 'utf8').trim().split('\n');
  const parsed = JSON.parse(lines[0] ?? '{}') as { data?: { n?: number } };
  if (parsed.data) parsed.data.n = 999;
  lines[0] = JSON.stringify(parsed);
  writeFileSync(auditPath, `${lines.join('\n')}\n`);
  assert.equal(reloaded.verify('audit'), false, 'changing a kept line breaks its digest');

  // Tampering with the anchor file breaks the anchor chain for every log.
  const dir2 = freshDir();
  const j2 = createJournal(dir2, () => now);
  j2.audit('b.one', { n: 1 });
  j2.audit('b.two', { n: 2 });
  assert.equal(j2.purge('audit', '2026-01-06T00:00:00.000Z', { at: now }).removed, 2);
  assert.equal(j2.verify('audit'), true);
  assert.equal(readFileSync(join(dir2, 'audit.jsonl'), 'utf8'), '', 'purging every line leaves an empty log behind the anchor');
  const anchorPath = join(dir2, 'anchors.jsonl');
  const anchorLine = JSON.parse(readFileSync(anchorPath, 'utf8').trim()) as { removed: number };
  anchorLine.removed = 0;
  writeFileSync(anchorPath, `${JSON.stringify(anchorLine)}\n`);
  assert.equal(j2.verify('audit'), false, 'a changed anchor fails its digest');
  assert.equal(j2.verify('alerts'), false, 'anchor chain integrity guards every log');
});

test('F12-07 hub purge enforces retention physically, keeps durable state and active alerts, is owner-only, and survives restart', async () => {
  const dataDir = freshDir();
  let now = '2026-01-01T00:00:00.000Z';
  const makeOptions = () => ({
    scene, plan, dataDir, port: 0, clock: false, now: () => now, accounts: ACCOUNTS, purgeEveryMs: 0, stateEverySteps: 10,
  });
  let hub: Hub = await createHub(makeOptions());
  try {
    // Durable state: consent grant, retention update, revoked account token.
    // D7 (WU-285): grant every required technology so the consent gate opens for the drill below.
    const consent = await fetch(`${hub.url}/api/consents`, {
      method: 'POST', headers: AUTH('owner-token'), body: JSON.stringify({ techIds: ['microwave-doppler', 'rssi'], grantedBy: '住户甲' }),
    });
    assert.equal(consent.status, 200);
    const policy = await fetch(`${hub.url}/api/retention`, {
      method: 'POST', headers: AUTH('owner-token'), body: JSON.stringify({ eventDays: 30, auditDays: 180 }),
    });
    assert.equal(policy.status, 200);
    const revoked = await fetch(`${hub.url}/api/accounts/retired/revoke`, {
      method: 'POST', headers: AUTH('owner-token'), body: JSON.stringify({ by: 'owner' }),
    });
    assert.equal(revoked.status, 200);

    // A closed alert and a recorded replay run.
    hub.startDrill('fall-living-room', 1);
    hub.tick(330);
    assert.ok(hub.alerts.list().some((alert) => alert.type === 'fall'));
    hub.stopDrill();
    assert.ok(hub.alerts.list().every((alert) => alert.status === 'closed'));
    const closedAlertIds = hub.alerts.list().map((alert) => alert.id);
    assert.ok(closedAlertIds.length > 0);
    assert.equal(hub.replay.runs().length, 1);
    assert.ok((hub.replay.runs()[0]?.frames ?? 0) > 0);

    // Guests and caregivers cannot trigger a purge.
    assert.equal((await fetch(`${hub.url}/api/retention/purge`, { method: 'POST', headers: AUTH('guest-token'), body: '{}' })).status, 403);
    assert.equal((await fetch(`${hub.url}/api/retention/purge`, { method: 'POST', headers: AUTH('care-token'), body: '{}' })).status, 403);

    now = '2027-06-01T00:00:00.000Z';
    const purgedResponse = await fetch(`${hub.url}/api/retention/purge`, { method: 'POST', headers: AUTH('owner-token'), body: '{}' });
    assert.equal(purgedResponse.status, 200);
    const summary = await purgedResponse.json() as {
      ok: boolean; at: string; cutoffs: { audit: string; events: string };
      audit: { removed: number; kept: number; anchorHash?: string };
      alerts: { removed: number; kept: number; anchorHash?: string };
      replay: { removedFrames: number; keptFrames: number; removedRuns: number };
    };
    assert.equal(summary.ok, true);
    assert.equal(summary.at, now);
    assert.equal(summary.cutoffs.events, '2027-05-02T00:00:00.000Z', '30 days before now');
    assert.equal(summary.cutoffs.audit, '2026-12-03T00:00:00.000Z', '180 days before now');
    assert.ok(summary.audit.removed > 0, 'old audit trail lines are purged');
    assert.ok(summary.audit.anchorHash);
    assert.equal(summary.alerts.removed > 0, true, 'closed alerts are purged');
    assert.equal(summary.alerts.kept, 0);
    assert.ok(summary.alerts.anchorHash);
    assert.ok(summary.replay.removedFrames > 0);
    assert.equal(summary.replay.keptFrames, 0);
    assert.equal(summary.replay.removedRuns, 1);

    // Physical deletion on disk; durable audit state is kept.
    const rawAudit = readFileSync(join(dataDir, 'audit.jsonl'), 'utf8');
    assert.equal(rawAudit.includes('drill.started'), false, 'expired audit trail is physically gone');
    assert.equal(rawAudit.includes('consent.granted'), true, 'consent ledger is durable state');
    assert.equal(rawAudit.includes('retention.updated'), true, 'retention policy is durable state');
    assert.equal(rawAudit.includes('token.revoked'), true, 'revoked tokens are durable state');
    assert.equal(rawAudit.includes('retention.purged'), true);
    const rawAlerts = readFileSync(join(dataDir, 'alerts.jsonl'), 'utf8');
    for (const id of closedAlertIds) assert.equal(rawAlerts.includes(id), false, 'expired closed alert is physically gone');
    assert.equal(readFileSync(join(dataDir, 'replay.jsonl'), 'utf8'), '', 'expired replay frames are physically gone');

    const anchorsResponse = await fetch(`${hub.url}/api/retention`, { headers: AUTH('owner-token') });
    const anchorsBody = await anchorsResponse.json() as { anchors: Array<{ name: string; removed: number; kept: number }> };
    assert.deepEqual(anchorsBody.anchors.map((anchor) => [anchor.name, anchor.removed, anchor.kept]), [
      ['audit', summary.audit.removed, summary.audit.kept],
      ['alerts', summary.alerts.removed, summary.alerts.kept],
    ]);
    const verified = await fetch(`${hub.url}/api/audit/verify`, { headers: AUTH('owner-token') }).then((r) => r.json()) as { ok: boolean; audit: boolean; alerts: boolean };
    assert.deepEqual({ ok: verified.ok, audit: verified.audit, alerts: verified.alerts }, { ok: true, audit: true, alerts: true });

    // Restart: anchors verify, durable state exists, purged trail does not come back.
    await hub.close();
    hub = await createHub(makeOptions());
    assert.equal(hub.journal.verify('audit'), true);
    assert.equal(hub.journal.verify('alerts'), true);
    assert.equal(hub.journal.read('audit').some((line) => line.kind === 'drill.started'), false);
    assert.equal(hub.journal.anchors().length, 2);
    const restoredPolicy = await fetch(`${hub.url}/api/retention`, { headers: AUTH('owner-token') }).then((r) => r.json()) as { policy: { eventDays: number; auditDays: number } };
    assert.deepEqual({ eventDays: restoredPolicy.policy.eventDays, auditDays: restoredPolicy.policy.auditDays }, { eventDays: 30, auditDays: 180 });
    const restoredConsents = await fetch(`${hub.url}/api/consents`, { headers: AUTH('owner-token') }).then((r) => r.json()) as { records: Array<{ techIds: string[] }> };
    assert.deepEqual(restoredConsents.records.map((record) => record.techIds), [['microwave-doppler', 'rssi']]);
    const restoredAccounts = await fetch(`${hub.url}/api/accounts`, { headers: AUTH('owner-token') }).then((r) => r.json()) as { accounts: Array<{ id: string; revoked: boolean }> };
    assert.equal(restoredAccounts.accounts.find((account) => account.id === 'retired')?.revoked, true, 'revocation survives purge and restart');
    assert.equal((await fetch(`${hub.url}/api/health`, { headers: AUTH('retired-token') })).status, 401);

    // An active alert is kept even when its lines are older than the event window.
    hub.startDrill('fall-living-room', 2);
    hub.tick(330);
    const active = hub.alerts.list().filter((alert) => alert.status !== 'closed');
    assert.ok(active.length > 0, 'a fresh alert is open');
    assert.ok(hub.replay.runs().length >= 1);
    now = '2028-06-01T00:00:00.000Z';
    const secondResponse = await fetch(`${hub.url}/api/retention/purge`, { method: 'POST', headers: AUTH('owner-token'), body: '{}' });
    assert.equal(secondResponse.status, 200);
    const second = await secondResponse.json() as {
      alerts: { removed: number; kept: number }; replay: { removedFrames: number; keptFrames: number };
    };
    assert.equal(second.alerts.removed, 0);
    assert.ok(second.alerts.kept > 0, 'lines of an open alert are kept');
    assert.ok(second.replay.removedFrames > 0);
    assert.equal(second.replay.keptFrames, 0);
    assert.equal(hub.journal.verify('audit'), true);
    assert.equal(hub.journal.verify('alerts'), true);
    assert.deepEqual(hub.journal.alerts().filter((alert) => alert.status !== 'closed').map((alert) => alert.id).sort(), active.map((alert) => alert.id).sort());
    assert.equal(readFileSync(join(dataDir, 'replay.jsonl'), 'utf8'), '');
  } finally {
    await hub.close();
  }
});
