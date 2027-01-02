// F14-02 drill report history (WU-166): the tracker keeps a bounded newest-first history and the hub
// serves it read-only to any authenticated role without writing audit entries.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DrillReportListResponseSchema, type DrillReportListResponse } from '@hearth/protocol';
import type { AccountConfig } from '../src/auth.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import { DRILL_REPORT_HISTORY_LIMIT, createDrillReportTracker } from '../src/drillReports.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';

const scene = demoScene();
const plan = demoPlan(scene);
const ACCOUNTS: AccountConfig[] = [
  { id: 'owner', role: 'owner', token: 'owner-token' },
  { id: 'caregiver', role: 'caregiver', token: 'care-token' },
  { id: 'guest', role: 'guest', token: 'guest-token' },
];
const AUTH = (token: string): Record<string, string> => ({ authorization: `Bearer ${token}` });

test('F14-02 the drill report tracker keeps only the newest 20 rounds and returns copies (WU-166)', () => {
  const audits: { kind: string; data: Record<string, unknown> }[] = [];
  let tick = 0;
  const tracker = createDrillReportTracker(
    (kind, data) => { audits.push({ kind, data }); },
    () => `2026-12-22T06:00:${String(tick++).padStart(2, '0')}.000Z`,
  );
  assert.equal(DRILL_REPORT_HISTORY_LIMIT, 20);
  assert.equal(tracker.latest(), null);
  assert.deepEqual(tracker.history(), []);
  for (let index = 0; index < 22; index++) {
    tracker.start('fall-living-room');
    const report = tracker.finish(`round-${index}`);
    assert.equal(report?.reason, `round-${index}`);
  }
  assert.equal(audits.length, 22);
  assert.ok(audits.every((entry) => entry.kind === 'drill.report'));
  const history = tracker.history();
  assert.equal(history.length, 20);
  assert.equal(tracker.latest()?.reason, 'round-21');
  assert.deepEqual(history.map((entry) => entry.reason), Array.from({ length: 20 }, (_, i) => `round-${21 - i}`));
  assert.equal(history[0]?.endedAt, '2026-12-22T06:00:43.000Z');
  assert.equal(history[19]?.startedAt, '2026-12-22T06:00:04.000Z');

  history[0]!.reason = 'mutated';
  history[0]!.falsePositiveTypes.push('fall');
  history.pop();
  const fresh = tracker.history();
  assert.equal(fresh.length, 20);
  assert.equal(fresh[0]?.reason, 'round-21');
  assert.deepEqual(fresh[0]?.falsePositiveTypes, []);
  assert.equal(tracker.latest()?.reason, 'round-21');

  tracker.start('missing-drill');
  assert.equal(tracker.finish('ignored'), null);
  assert.equal(tracker.history().length, 20, 'unknown drill ids do not create reports');
});

test('F14-02 hub serves newest-first drill report history to authenticated roles without audit (WU-166)', async () => {
  const hub = await createHub({
    scene, plan, dataDir: mkdtempSync(join(tmpdir(), 'hearth-f14-02-history-')), port: 0, clock: false,
    accounts: ACCOUNTS, purgeEveryMs: 0, notifications: { tickMs: 0 },
  });
  const getHistory = async (token = 'guest-token'): Promise<DrillReportListResponse> => {
    const response = await fetch(`${hub.url}/api/drills/reports`, { headers: AUTH(token) });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8');
    return DrillReportListResponseSchema.parse(await response.json());
  };
  try {
    assert.equal((await fetch(`${hub.url}/api/drills/reports`)).status, 401);
    const auditBefore = hub.journal.read('audit').length;
    const empty = await getHistory();
    assert.equal(empty.reports.length, 0);
    assert.ok(empty.at.length > 0);
    assert.equal(hub.journal.read('audit').length, auditBefore, 'reading history writes no audit');

    assert.equal(hub.startDrill('fall-living-room', 1), true);
    hub.tick(400);
    hub.stopDrill();
    assert.equal(hub.startDrill('apnea-in-bed', 2), true);
    hub.stopDrill();

    const history = await getHistory('care-token');
    assert.equal(history.reports.length, 2);
    assert.deepEqual(history.reports.map((report) => report.drillId), ['apnea-in-bed', 'fall-living-room']);
    assert.equal(history.reports[0]?.reason, '演练结束');
    assert.equal(history.reports[1]?.pass, true);
    assert.equal(history.reports[1]?.recall, 1);
    const latestResponse = await fetch(`${hub.url}/api/drills/report`, { headers: AUTH('guest-token') });
    const latest = (await latestResponse.json()) as { report: unknown };
    assert.deepEqual(latest.report, history.reports[0], 'latest endpoint equals the first history entry');
    const auditAfter = hub.journal.read('audit').length;
    await getHistory('owner-token');
    assert.equal(hub.journal.read('audit').length, auditAfter, 'repeated history reads write no audit');
    assert.equal(hub.journal.read('audit').filter((line) => line.kind === 'drill.report').length, 2);
  } finally {
    await hub.close();
  }
});
