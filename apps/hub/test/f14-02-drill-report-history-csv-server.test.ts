// F14-02 drill report history server-side CSV export (WU-193): same 16 columns as the Web export with RFC 4180
// quoting and CRLF rows, served read-only to every authenticated role at GET /api/drills/reports.csv.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DrillReportSchema, type DrillReport } from '@hearth/protocol';
import type { AccountConfig } from '../src/auth.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import { DRILL_REPORT_CSV_HEADER, serializeDrillReportsCsv } from '../src/drillReportCsv.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';

const scene = demoScene();
const plan = demoPlan(scene);
const ACCOUNTS: AccountConfig[] = [
  { id: 'owner', role: 'owner', token: 'owner-token' },
  { id: 'caregiver', role: 'caregiver', token: 'care-token' },
  { id: 'guest', role: 'guest', token: 'guest-token' },
];

const base: DrillReport = DrillReportSchema.parse({
  drillId: 'fall-living-room', name: '客厅跌倒', mode: 'care', expectAlert: 'fall',
  startedAt: '2026-12-22T10:00:00.000Z', endedAt: '2026-12-22T10:00:30.000Z', reason: 'manual',
  durationS: 60, elapsedS: 12.5, expectedRaises: 1, falsePositives: 0, falsePositiveTypes: [],
  recall: 1, latencyS: 3.5, pass: true, alerts: [{ type: 'fall', count: 1, firstAtS: 3.5, severity: 'severe' }],
});
const emptyNegative: DrillReport = DrillReportSchema.parse({
  drillId: 'intrusion-night', name: '夜间入侵', mode: 'night', expectAlert: 'none',
  startedAt: '2026-12-22T09:00:00.000Z', endedAt: '2026-12-22T09:01:00.000Z', reason: 'manual',
  durationS: 60, elapsedS: 60, expectedRaises: 0, falsePositives: 0, falsePositiveTypes: [],
  recall: null, latencyS: null, pass: true, alerts: [],
});

test('F14-02 server CSV serializes reports with RFC 4180 quoting and CRLF rows (WU-193)', () => {
  assert.equal(DRILL_REPORT_CSV_HEADER.length, 16);
  assert.equal(DRILL_REPORT_CSV_HEADER[0], 'drillId');
  assert.equal(DRILL_REPORT_CSV_HEADER[15], 'alerts');
  assert.equal(serializeDrillReportsCsv([]), `${DRILL_REPORT_CSV_HEADER.join(',')}\r\n`);

  const tricky = DrillReportSchema.parse({
    ...base,
    name: '跌倒, "夜间"\n复测',
    reason: '原因, 含"引号"',
    falsePositiveTypes: ['intrusion', 'bradypnea'],
    falsePositives: 2,
    alerts: [
      { type: 'fall', count: 1, firstAtS: 3.5, severity: 'severe' },
      { type: 'intrusion', count: 2, firstAtS: 5, severity: 'warning' },
    ],
  });
  const csv = serializeDrillReportsCsv([tricky, emptyNegative]);
  assert.ok(csv.endsWith('\r\n'));
  const lines = csv.split('\r\n');
  assert.equal(lines[0], DRILL_REPORT_CSV_HEADER.join(','));
  assert.equal(lines.length, 4);
  const row = lines[1] ?? '';
  assert.ok(row.startsWith('fall-living-room,"跌倒, ""夜间""\n复测",care,fall,2026-12-22T10:00:00.000Z,2026-12-22T10:00:30.000Z,'));
  assert.ok(row.includes(',1,2,intrusion;bradypnea,1,3.5,true,fall:1@3.5;intrusion:2@5'));
  assert.equal(lines[2], 'intrusion-night,夜间入侵,night,none,2026-12-22T09:00:00.000Z,2026-12-22T09:01:00.000Z,manual,60,60,0,0,,,,true,');
  assert.equal(lines[3], '');
  assert.equal(serializeDrillReportsCsv([tricky, emptyNegative]), csv, 'deterministic output');
});

test('F14-02 hub serves drill report CSV to authenticated roles without audit (WU-193)', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'hearth-f14-02-csv-'));
  const hub = await createHub({
    scene, plan, dataDir, port: 0, clock: false, accounts: ACCOUNTS, purgeEveryMs: 0, notifications: { tickMs: 0 },
  });
  try {
    assert.equal((await fetch(`${hub.url}/api/drills/reports.csv`)).status, 401);
    const auditBefore = hub.journal.read('audit').length;
    const empty = await fetch(`${hub.url}/api/drills/reports.csv`, { headers: { authorization: 'Bearer guest-token' } });
    assert.equal(empty.status, 200);
    assert.equal(empty.headers.get('content-type'), 'text/csv; charset=utf-8');
    assert.equal(empty.headers.get('cache-control'), 'no-store');
    assert.equal(empty.headers.get('content-disposition'), 'attachment; filename="drill-report-history.csv"');
    assert.equal(await empty.text(), `${DRILL_REPORT_CSV_HEADER.join(',')}\r\n`);

    assert.equal(hub.startDrill('fall-living-room', 1), true);
    hub.tick(400);
    hub.stopDrill();
    assert.equal(hub.startDrill('apnea-in-bed', 2), true);
    hub.tick(200);
    hub.stopDrill();
    const auditAfterDrills = hub.journal.read('audit').length;
    const responses = await Promise.all(['owner-token', 'care-token', 'guest-token'].map(async (token) => ({
      token,
      response: await fetch(`${hub.url}/api/drills/reports.csv`, { headers: { authorization: `Bearer ${token}` } }),
    })));
    for (const { response } of responses) {
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-type'), 'text/csv; charset=utf-8');
    }
    const csv = await responses[0]!.response.text();
    assert.equal(await responses[1]!.response.text(), csv);
    assert.equal(await responses[2]!.response.text(), csv);
    const lines = csv.split('\r\n');
    assert.equal(lines[0], DRILL_REPORT_CSV_HEADER.join(','));
    assert.equal(lines.length, 4);
    assert.equal(lines[3], '');
    const first = lines[1]!.split(',');
    const second = lines[2]!.split(',');
    assert.equal(first.length, 16);
    assert.equal(second.length, 16);
    assert.equal(first[0], 'apnea-in-bed');
    assert.equal(second[0], 'fall-living-room');
    assert.equal(hub.journal.read('audit').length, auditAfterDrills, 'reading the CSV export writes no audit');
    assert.equal(auditAfterDrills >= auditBefore, true);

    const wrongMethod = await fetch(`${hub.url}/api/drills/reports.csv`, {
      method: 'POST', headers: { authorization: 'Bearer owner-token', 'content-type': 'application/json' }, body: '{}',
    });
    assert.equal(wrongMethod.status, 404);
    assert.equal(((await wrongMethod.json()) as { error: string }).error, 'not_found');
  } finally {
    await hub.close();
  }
});
