// F14-02 drill report history clear (WU-175): owner-only POST /api/drills/reports/clear drops finished
// reports from memory and the persisted file, keeps an in-progress round and writes drill.reports_cleared.
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  DrillReportClearResponseSchema, DrillReportListResponseSchema, type DrillReportListResponse,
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

test('F14-02 tracker clears finished reports, keeps the active round and persists an empty history (WU-175)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hearth-f14-02-clear-'));
  const file = drillReportHistoryFile(dir);
  const audits: { kind: string; data: Record<string, unknown> }[] = [];
  let tick = 0;
  const tracker = createDrillReportTracker(
    (kind, data) => { audits.push({ kind, data }); },
    () => `2026-12-22T07:00:${String(tick++).padStart(2, '0')}.000Z`,
    file,
  );
  tracker.start('fall-living-room');
  tracker.finish('first');
  tracker.start('apnea-in-bed');
  tracker.finish('second');
  tracker.start('fall-living-room');
  assert.equal(tracker.history().length, 2);

  assert.equal(tracker.clear(), 2);
  assert.deepEqual(tracker.history(), []);
  assert.equal(tracker.latest(), null);
  assert.equal(tracker.clear(), 0, 'clearing an empty history is idempotent');
  const empty = loadDrillReportHistory(file);
  assert.equal(empty.status, 'ok');
  assert.deepEqual(empty.status === 'ok' ? empty.reports : null, []);
  assert.ok(audits.every((entry) => entry.kind === 'drill.report'), 'clearing in memory writes no report audit');

  const revived = tracker.finish('after-clear');
  assert.equal(revived?.reason, 'after-clear', 'the in-progress round survives a clear');
  assert.equal(tracker.history().length, 1);
  const saved = loadDrillReportHistory(file);
  assert.equal(saved.status, 'ok');
  assert.equal(saved.status === 'ok' ? saved.reports[0]?.reason : undefined, 'after-clear');

  const loadedKinds: string[] = [];
  const reloaded = createDrillReportTracker((kind) => { loadedKinds.push(kind); }, () => '2026-12-22T07:10:00.000Z', file);
  assert.equal(reloaded.history().length, 1);
  assert.deepEqual(loadedKinds, ['drill.report_history_loaded']);

  const blocker = join(dir, 'blocker');
  writeFileSync(blocker, 'x');
  const failed: { kind: string; data: Record<string, unknown> }[] = [];
  const broken = createDrillReportTracker(
    (kind, data) => { failed.push({ kind, data }); },
    () => '2026-12-22T07:20:00.000Z',
    join(blocker, 'history.json'),
  );
  broken.start('fall-living-room');
  broken.finish('r');
  assert.equal(broken.clear(), 1, 'a failed write still clears the in-memory history');
  assert.deepEqual(broken.history(), []);
  assert.deepEqual(failed.map((entry) => entry.kind), ['drill.report', 'drill.report_history_write_failed', 'drill.report_history_write_failed']);
  assert.deepEqual(failed[2]?.data, { reports: 0, op: 'clear' });
});

test('F14-02 hub clears drill report history for owner only with audit and a persisted empty file (WU-175)', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'hearth-f14-02-clear-api-'));
  const hub = await createHub({
    scene, plan, dataDir, port: 0, clock: false, accounts: ACCOUNTS, purgeEveryMs: 0, notifications: { tickMs: 0 },
  });
  const clear = (token?: string): Promise<Response> => fetch(`${hub.url}/api/drills/reports/clear`, {
    method: 'POST',
    headers: { ...(token === undefined ? {} : AUTH(token)), 'content-type': 'application/json' },
    body: '{}',
  });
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

    assert.equal((await clear()).status, 401);
    for (const token of ['care-token', 'guest-token']) {
      const refused = await clear(token);
      assert.equal(refused.status, 403);
      assert.equal(((await refused.json()) as { error: string }).error, 'forbidden');
    }
    const denied = hub.journal.read('audit').filter((line) => line.kind === 'authz.denied' && line.data.path === '/api/drills/reports/clear');
    assert.equal(denied.length, 2);
    assert.equal((await history()).reports.length, 2, 'refused clears leave the history untouched');

    const response = await clear('owner-token');
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8');
    const body = DrillReportClearResponseSchema.parse(await response.json());
    assert.equal(body.ok, true);
    assert.equal(body.cleared, 2);
    assert.ok(body.at.length > 0);
    const clearedAudit = hub.journal.read('audit').filter((line) => line.kind === 'drill.reports_cleared');
    assert.equal(clearedAudit.length, 1);
    assert.deepEqual(clearedAudit[0]?.data, { cleared: 2, by: 'owner', role: 'owner' });

    assert.deepEqual((await history('care-token')).reports, []);
    const latest = (await (await fetch(`${hub.url}/api/drills/report`, { headers: AUTH('guest-token') })).json()) as { report: unknown };
    assert.equal(latest.report, null);
    const stored = loadDrillReportHistory(drillReportHistoryFile(dataDir));
    assert.equal(stored.status, 'ok');
    assert.deepEqual(stored.status === 'ok' ? stored.reports : null, []);

    const again = DrillReportClearResponseSchema.parse(await (await clear('owner-token')).json());
    assert.equal(again.cleared, 0);
    assert.equal(hub.journal.read('audit').filter((line) => line.kind === 'drill.reports_cleared').length, 2);
  } finally {
    await hub.close();
  }
});
