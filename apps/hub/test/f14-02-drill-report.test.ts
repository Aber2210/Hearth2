// F14-02 drill evaluation report: recall, false positives and simulated-time latency per drill round.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DrillReportResponseSchema, type DrillReportResponse } from '@hearth/protocol';
import { drillById } from '@hearth/spec';
import type { AccountConfig } from '../src/auth.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import { buildDrillReport } from '../src/drillReport.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';

const scene = demoScene();
const plan = demoPlan(scene);
const ACCOUNTS: AccountConfig[] = [
  { id: 'owner', role: 'owner', token: 'owner-token' },
  { id: 'caregiver', role: 'caregiver', token: 'care-token' },
  { id: 'guest', role: 'guest', token: 'guest-token' },
];
const AUTH = (token: string): Record<string, string> => ({
  authorization: `Bearer ${token}`,
  'content-type': 'application/json',
});

test('F14-02 the report builder computes recall, false positives, latency and negative controls', () => {
  const fall = drillById('fall-living-room');
  const crossing = drillById('two-people-crossing');
  assert.ok(fall && crossing);
  const base = {
    drill: fall,
    startedAt: '2026-12-21T00:00:00.000Z',
    endedAt: '2026-12-21T00:02:00.000Z',
    reason: '演练结束',
    elapsedS: 60,
  };
  const mixed = buildDrillReport({
    ...base,
    raised: [
      { type: 'fall', t: 12.5, severity: 'severe' },
      { type: 'stranger', t: 8, severity: 'warning' },
      { type: 'fall', t: 30, severity: 'severe' },
      { type: 'stranger', t: 9, severity: 'warning' },
    ],
  });
  assert.equal(mixed.recall, 1);
  assert.equal(mixed.latencyS, 12.5);
  assert.equal(mixed.expectedRaises, 2);
  assert.equal(mixed.falsePositives, 2);
  assert.deepEqual(mixed.falsePositiveTypes, ['stranger']);
  assert.equal(mixed.pass, false, 'any false positive fails the round');
  assert.deepEqual(mixed.alerts.map((a) => [a.type, a.count, a.firstAtS, a.severity]), [
    ['stranger', 2, 8, 'warning'],
    ['fall', 2, 12.5, 'severe'],
  ]);

  const missed = buildDrillReport({ ...base, raised: [] });
  assert.equal(missed.recall, 0);
  assert.equal(missed.latencyS, null);
  assert.equal(missed.expectedRaises, 0);
  assert.equal(missed.falsePositives, 0);
  assert.equal(missed.pass, false);
  assert.deepEqual(missed.alerts, []);

  const negative = buildDrillReport({ ...base, drill: crossing, raised: [] });
  assert.equal(negative.recall, null);
  assert.equal(negative.latencyS, null);
  assert.equal(negative.falsePositives, 0);
  assert.equal(negative.pass, true);

  const falsePositive = buildDrillReport({
    ...base, drill: crossing, raised: [{ type: 'fall', t: 5, severity: 'severe' }],
  });
  assert.equal(falsePositive.recall, null);
  assert.equal(falsePositive.latencyS, null);
  assert.equal(falsePositive.falsePositives, 1);
  assert.deepEqual(falsePositive.falsePositiveTypes, ['fall']);
  assert.equal(falsePositive.pass, false, 'a negative control must stay silent');
});

test('F14-02 finished drill rounds write an audited report served by the API', async () => {
  const hub = await createHub({
    scene, plan, dataDir: mkdtempSync(join(tmpdir(), 'hearth-f14-02-')), port: 0, clock: false,
    accounts: ACCOUNTS, purgeEveryMs: 0, notifications: { tickMs: 0 },
  });
  const getReport = async (token = 'care-token'): Promise<DrillReportResponse> => {
    const response = await fetch(`${hub.url}/api/drills/report`, { headers: AUTH(token) });
    assert.equal(response.status, 200);
    return DrillReportResponseSchema.parse(await response.json());
  };
  try {
    assert.equal((await fetch(`${hub.url}/api/drills/report`)).status, 401);
    const before = await getReport('guest-token');
    assert.equal(before.report, null);
    assert.ok(before.at.length > 0);

    assert.equal(hub.startDrill('fall-living-room', 1), true);
    hub.tick(400);
    assert.equal((await getReport()).report, null, 'a running round has no report until it finishes');
    hub.stopDrill();
    const report = (await getReport()).report;
    assert.ok(report);
    if (!report) return;
    assert.equal(report.drillId, 'fall-living-room');
    assert.equal(report.name, '客厅跌倒');
    assert.equal(report.mode, 'care');
    assert.equal(report.expectAlert, 'fall');
    assert.equal(report.reason, '演练结束');
    assert.equal(report.durationS, 130);
    assert.ok(report.elapsedS >= 40 && report.elapsedS <= 40.1, `elapsed ${report.elapsedS}`);
    assert.equal(report.recall, 1);
    assert.equal(report.pass, true);
    assert.equal(report.falsePositives, 0);
    assert.deepEqual(report.falsePositiveTypes, []);
    assert.ok(report.latencyS !== null && report.latencyS > 25 && report.latencyS < 45, `latency ${report.latencyS}`);
    assert.deepEqual(report.alerts.map((a) => a.type), ['fall']);
    assert.equal(report.alerts[0]?.severity, 'severe');
    assert.ok((report.alerts[0]?.count ?? 0) >= 1);
    assert.equal(report.expectedRaises, report.alerts[0]?.count);
    const audit = hub.journal.read('audit').filter((line) => line.kind === 'drill.report');
    assert.equal(audit.length, 1);
    assert.deepEqual(audit[0]?.data, report as unknown as Record<string, unknown>);

    assert.equal(hub.startDrill('fall-living-room', 2), true);
    hub.stopDrill();
    const missed = (await getReport()).report;
    assert.ok(missed);
    if (!missed) return;
    assert.equal(missed.recall, 0);
    assert.equal(missed.latencyS, null);
    assert.equal(missed.expectedRaises, 0);
    assert.equal(missed.falsePositives, 0);
    assert.equal(missed.pass, false);
    assert.deepEqual(missed.alerts, []);

    assert.equal(hub.startDrill('two-people-crossing', 5), true);
    hub.tick(610);
    const wrapped = (await getReport()).report;
    assert.ok(wrapped);
    if (!wrapped) return;
    assert.equal(wrapped.drillId, 'two-people-crossing');
    assert.equal(wrapped.expectAlert, 'none');
    assert.equal(wrapped.reason, '演练重新开始');
    assert.ok(wrapped.elapsedS >= 59.9 && wrapped.elapsedS <= 60.1, `wrapped elapsed ${wrapped.elapsedS}`);
    assert.equal(wrapped.recall, null);
    assert.equal(wrapped.latencyS, null);
    assert.equal(wrapped.falsePositives, 0);
    assert.equal(wrapped.pass, true);
    assert.deepEqual(wrapped.alerts, []);
    assert.equal(hub.journal.read('audit').filter((line) => line.kind === 'drill.report').length, 3);

    assert.equal(hub.startDrill('apnea-in-bed', 1), true);
    const switched = (await getReport()).report;
    assert.ok(switched);
    if (!switched) return;
    assert.equal(switched.drillId, 'two-people-crossing');
    assert.equal(switched.reason, '演练切换');
    assert.equal(hub.journal.read('audit').filter((line) => line.kind === 'drill.report').length, 4);
    hub.stopDrill();
    const ended = (await getReport()).report;
    assert.equal(ended?.drillId, 'apnea-in-bed');
    assert.equal(ended?.reason, '演练结束');
  } finally {
    await hub.close();
  }
});
