// F14-02 drill report history single-entry delete (WU-190): the tracker removes a newest-first finished report
// and persists the rest; the hub exposes owner-only POST /api/drills/reports/delete with audit and error codes.
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  DrillReportDeleteResponseSchema, DrillReportListResponseSchema, type DrillReportListResponse,
} from '@hearth/protocol';
import type { AccountConfig } from '../src/auth.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import { createDrillReportTracker } from '../src/drillReports.ts';
import { drillReportHistoryFile, loadDrillReportHistory } from '../src/drillReportStore.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';

const scene = demoScene();
const plan = demoPlan(scene);
const ACCOUNTS: AccountConfig[] = [
  { id: 'owner', role: 'owner', token: 'owner-token' },
  { id: 'caregiver', role: 'caregiver', token: 'care-token' },
  { id: 'guest', role: 'guest', token: 'guest-token' },
];
const AUTH = (token: string): Record<string, string> => ({ authorization: `Bearer ${token}` });

test('F14-02 tracker removes one finished report by newest-first index and keeps active rounds (WU-190)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hearth-f14-02-remove-'));
  const file = drillReportHistoryFile(dir);
  const audits: { kind: string; data: Record<string, unknown> }[] = [];
  let tick = 0;
  const tracker = createDrillReportTracker(
    (kind, data) => { audits.push({ kind, data }); },
    () => `2026-12-22T10:00:${String(tick++).padStart(2, '0')}.000Z`,
    file,
  );
  tracker.start('fall-living-room');
  tracker.finish('first');
  tracker.start('apnea-in-bed');
  tracker.finish('second');
  tracker.start('fall-living-room');
  tracker.finish('third');
  assert.deepEqual(tracker.history().map((report) => report.reason), ['third', 'second', 'first']);
  assert.equal(tracker.remove(-1), null);
  assert.equal(tracker.remove(3), null);
  assert.equal(tracker.remove(1.5), null);
  assert.equal(tracker.history().length, 3, 'invalid indices do not change the history');

  tracker.start('fall-living-room');
  const second = tracker.remove(1);
  assert.equal(second?.reason, 'second');
  assert.equal(second?.endedAt, '2026-12-22T10:00:03.000Z');
  assert.deepEqual(tracker.history().map((report) => report.reason), ['third', 'first']);
  assert.equal(tracker.latest()?.reason, 'third');
  const afterOne = loadDrillReportHistory(file);
  assert.equal(afterOne.status, 'ok');
  assert.deepEqual(afterOne.status === 'ok' ? afterOne.reports.map((report) => report.reason) : null, ['third', 'first']);
  const third = tracker.remove(0);
  assert.equal(third?.reason, 'third');
  assert.deepEqual(tracker.history().map((report) => report.reason), ['first']);
  assert.equal(tracker.remove(5), null);
  assert.equal(audits.filter((entry) => entry.kind !== 'drill.report').length, 0, 'removals write no extra audit here');
  assert.equal(audits.filter((entry) => entry.kind === 'drill.report').length, 3);

  const revived = tracker.finish('after-remove');
  assert.equal(revived?.reason, 'after-remove', 'the in-progress round survives removals');
  assert.deepEqual(tracker.history().map((report) => report.reason), ['after-remove', 'first']);
  const afterFinish = loadDrillReportHistory(file);
  assert.equal(afterFinish.status, 'ok');
  assert.equal(afterFinish.status === 'ok' ? afterFinish.reports.length : -1, 2);

  const blocker = join(dir, 'blocker');
  writeFileSync(blocker, 'x');
  const failed: { kind: string; data: Record<string, unknown> }[] = [];
  const broken = createDrillReportTracker(
    (kind, data) => { failed.push({ kind, data }); },
    () => '2026-12-22T10:10:00.000Z',
    join(blocker, 'history.json'),
  );
  broken.start('fall-living-room');
  broken.finish('r');
  broken.start('apnea-in-bed');
  assert.equal(broken.remove(0)?.reason, 'r', 'a failed write still removes the in-memory report');
  assert.deepEqual(broken.history(), []);
  assert.deepEqual(failed.map((entry) => entry.kind), ['drill.report', 'drill.report_history_write_failed', 'drill.report_history_write_failed']);
  assert.deepEqual(failed[2]?.data, { reports: 0, op: 'remove' });
  assert.equal(broken.finish('after-failed-remove')?.reason, 'after-failed-remove');
});

test('F14-02 hub deletes one drill report history entry for owner only with audit and persistence (WU-190)', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'hearth-f14-02-remove-api-'));
  const hub = await createHub({
    scene, plan, dataDir, port: 0, clock: false, accounts: ACCOUNTS, purgeEveryMs: 0, notifications: { tickMs: 0 },
  });
  const remove = (token: string | undefined, body: unknown = { index: 0 }): Promise<Response> => fetch(
    `${hub.url}/api/drills/reports/delete`,
    {
      method: 'POST',
      headers: { ...(token === undefined ? {} : AUTH(token)), 'content-type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    },
  );
  const history = async (token = 'owner-token'): Promise<DrillReportListResponse> => {
    const response = await fetch(`${hub.url}/api/drills/reports`, { headers: AUTH(token) });
    assert.equal(response.status, 200);
    return DrillReportListResponseSchema.parse(await response.json());
  };
  try {
    assert.equal(hub.startDrill('fall-living-room', 1), true);
    hub.tick(400);
    hub.stopDrill();
    assert.equal(hub.startDrill('apnea-in-bed', 2), true);
    hub.stopDrill();
    assert.equal((await history()).reports.length, 2);

    assert.equal((await remove(undefined)).status, 401);
    for (const token of ['care-token', 'guest-token']) {
      const refused = await remove(token);
      assert.equal(refused.status, 403);
      assert.equal(((await refused.json()) as { error: string }).error, 'forbidden');
    }
    const denied = hub.journal.read('audit').filter((line) => line.kind === 'authz.denied' && line.data.path === '/api/drills/reports/delete');
    assert.equal(denied.length, 2);
    assert.equal((await history()).reports.length, 2, 'refused deletes leave the history untouched');

    for (const bad of [{ index: -1 }, { index: 1.5 }, { index: '0' }, {}, '[0]', '{bad']) {
      const response = await remove('owner-token', bad);
      assert.equal(response.status, 400, `非法请求体应返回 400：${JSON.stringify(bad)}`);
      assert.equal(((await response.json()) as { error: string }).error, 'bad_request');
    }
    const missing = await remove('owner-token', { index: 5 });
    assert.equal(missing.status, 404);
    assert.equal(((await missing.json()) as { error: string }).error, 'no_such_report');

    const first = await remove('owner-token', { index: 0 });
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('content-type'), 'application/json; charset=utf-8');
    const body = DrillReportDeleteResponseSchema.parse(await first.json());
    assert.equal(body.ok, true);
    assert.equal(body.removed.drillId, 'apnea-in-bed');
    assert.equal(body.remaining, 1);
    assert.ok(body.at.length > 0);
    const removedAudit = hub.journal.read('audit').filter((line) => line.kind === 'drill.report_removed');
    assert.equal(removedAudit.length, 1);
    assert.deepEqual(removedAudit[0]?.data, {
      index: 0, drillId: 'apnea-in-bed', endedAt: body.removed.endedAt, remaining: 1, by: 'owner', role: 'owner',
    });
    const afterOne = await history('guest-token');
    assert.deepEqual(afterOne.reports.map((report) => report.drillId), ['fall-living-room']);
    const latest = (await (await fetch(`${hub.url}/api/drills/report`, { headers: AUTH('owner-token') })).json()) as { report: { drillId: string } | null };
    assert.equal(latest.report?.drillId, 'fall-living-room');
    const stored = loadDrillReportHistory(drillReportHistoryFile(dataDir));
    assert.equal(stored.status, 'ok');
    assert.deepEqual(stored.status === 'ok' ? stored.reports.map((report) => report.drillId) : null, ['fall-living-room']);

    const second = DrillReportDeleteResponseSchema.parse(await (await remove('owner-token', { index: 0 })).json());
    assert.equal(second.removed.drillId, 'fall-living-room');
    assert.equal(second.remaining, 0);
    assert.deepEqual((await history()).reports, []);
    const emptyStore = loadDrillReportHistory(drillReportHistoryFile(dataDir));
    assert.equal(emptyStore.status, 'ok');
    assert.deepEqual(emptyStore.status === 'ok' ? emptyStore.reports : null, []);
    const again = await remove('owner-token', { index: 0 });
    assert.equal(again.status, 404);
    assert.equal(hub.journal.read('audit').filter((line) => line.kind === 'drill.report_removed').length, 2);
  } finally {
    await hub.close();
  }
});
