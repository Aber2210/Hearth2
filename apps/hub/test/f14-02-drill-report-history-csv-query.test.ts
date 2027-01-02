// F14-02 drill report history CSV query filters (WU-195): result/drill/time/search filters mirror the Web
// panel semantics over GET /api/drills/reports.csv, with invalid query values rejected as bad_report_query.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { DrillReport } from '@hearth/protocol';
import type { AccountConfig } from '../src/auth.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import {
  DRILL_REPORT_CSV_HEADER, parseDrillReportCsvQuery, selectDrillReportsForCsv,
} from '../src/drillReportCsv.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';

const scene = demoScene();
const plan = demoPlan(scene);
const ACCOUNTS: AccountConfig[] = [
  { id: 'owner', role: 'owner', token: 'owner-token' },
  { id: 'caregiver', role: 'caregiver', token: 'care-token' },
  { id: 'guest', role: 'guest', token: 'guest-token' },
];
const REF = '2026-12-22T12:00:00.000Z';

function mockReport(patch: Partial<DrillReport> & Pick<DrillReport, 'drillId' | 'name' | 'endedAt' | 'pass'>): DrillReport {
  return {
    mode: 'care', expectAlert: 'fall', startedAt: '2026-12-22T09:00:00.000Z', reason: 'manual',
    durationS: 60, elapsedS: 30, expectedRaises: 1, falsePositives: 0, falsePositiveTypes: [],
    recall: 1, latencyS: 4, alerts: [{ type: 'fall', count: 1, firstAtS: 4, severity: 'severe' }],
    ...patch,
  };
}

const RECENT_PASS = mockReport({
  drillId: 'fall-living-room', name: '客厅跌倒', expectAlert: 'fall', endedAt: '2026-12-22T10:00:00.000Z', pass: true,
});
const RECENT_FAIL = mockReport({
  drillId: 'apnea-in-bed', name: '卧室呼吸暂停', expectAlert: 'apnea', endedAt: '2026-12-22T09:00:00.000Z',
  pass: false, recall: 0, latencyS: null, falsePositiveTypes: ['intrusion'],
  alerts: [{ type: 'intrusion', count: 2, firstAtS: 6, severity: 'warning' }],
});
const OLDER = mockReport({
  drillId: 'fall-living-room', name: '客厅跌倒复测', expectAlert: 'fall', endedAt: '2026-12-15T00:00:00.000Z', pass: true,
});
const REPORTS = [RECENT_PASS, RECENT_FAIL, OLDER];

test('F14-02 CSV query parser validates filters and defaults (WU-195)', () => {
  const defaults = parseDrillReportCsvQuery(new URLSearchParams(''));
  assert.deepEqual(defaults, { ok: true, filter: { result: 'all', drill: null, window: 'all', q: '' } });
  assert.deepEqual(parseDrillReportCsvQuery(new URLSearchParams('result=&drill=&window=&q=')).ok, true);
  assert.deepEqual(parseDrillReportCsvQuery(new URLSearchParams('result=&drill=&window=&q=')), defaults);

  const parsed = parseDrillReportCsvQuery(new URLSearchParams(
    'result=pass&drill=fall-living-room&window=24h&q=%20%E8%B7%8C%E5%80%92%20',
  ));
  assert.deepEqual(parsed, {
    ok: true,
    filter: { result: 'pass', drill: 'fall-living-room', window: '24h', q: '跌倒' },
  });
  for (const [query, fragment] of [
    ['result=maybe', 'result'],
    ['window=30d', 'window'],
    ['drill=unknown-drill', '未知演练'],
  ] as const) {
    const bad = parseDrillReportCsvQuery(new URLSearchParams(query));
    assert.equal(bad.ok, false, query);
    if (!bad.ok) assert.ok(bad.error.includes(fragment), `${query} error ${bad.error}`);
  }
});

test('F14-02 CSV selection filters by result, drill, time window and keywords (WU-195)', () => {
  const filters = (query: string) => {
    const parsed = parseDrillReportCsvQuery(new URLSearchParams(query));
    assert.ok(parsed.ok, query);
    return selectDrillReportsForCsv(REPORTS, parsed.filter, REF);
  };
  assert.deepEqual(filters('').map((report) => report.name), ['客厅跌倒', '卧室呼吸暂停', '客厅跌倒复测']);
  assert.deepEqual(filters('result=pass').map((report) => report.name), ['客厅跌倒', '客厅跌倒复测']);
  assert.deepEqual(filters('result=fail').map((report) => report.name), ['卧室呼吸暂停']);
  assert.deepEqual(filters('drill=fall-living-room').map((report) => report.name), ['客厅跌倒', '客厅跌倒复测']);
  assert.deepEqual(filters('window=24h').map((report) => report.name), ['客厅跌倒', '卧室呼吸暂停']);
  assert.deepEqual(filters('window=7d').map((report) => report.name), ['客厅跌倒', '卧室呼吸暂停']);
  assert.deepEqual(filters('q=intrusion').map((report) => report.name), ['卧室呼吸暂停']);
  assert.deepEqual(filters('q=APNEA').map((report) => report.name), ['卧室呼吸暂停']);
  assert.deepEqual(filters('q=%E5%8D%A7%E5%AE%A4').map((report) => report.name), ['卧室呼吸暂停']);
  assert.deepEqual(filters('q=missing-word'), []);
  assert.deepEqual(filters('result=pass&drill=fall-living-room&window=24h').map((report) => report.name), ['客厅跌倒']);
  assert.deepEqual(filters('result=fail&window=7d&q=intrusion').map((report) => report.name), ['卧室呼吸暂停']);
  assert.deepEqual(filters('result=pass&window=7d&q=intrusion'), []);
  assert.equal(REPORTS.length, 3, 'source history stays intact');
});

test('F14-02 hub serves filtered CSV and rejects invalid query values (WU-195)', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'hearth-f14-02-csv-query-'));
  const hub = await createHub({
    scene, plan, dataDir, port: 0, clock: false, accounts: ACCOUNTS, purgeEveryMs: 0, notifications: { tickMs: 0 },
  });
  const get = (query: string, token?: string): Promise<Response> => fetch(`${hub.url}/api/drills/reports.csv${query}`, {
    headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
  });
  const csv = async (query: string): Promise<string[]> => {
    const response = await get(query, 'care-token');
    assert.equal(response.status, 200, query);
    assert.equal(response.headers.get('content-type'), 'text/csv; charset=utf-8');
    return (await response.text()).split('\r\n');
  };
  try {
    assert.equal(hub.startDrill('fall-living-room', 1), true);
    hub.tick(400);
    hub.stopDrill();
    assert.equal(hub.startDrill('apnea-in-bed', 2), true);
    hub.tick(200);
    hub.stopDrill();

    assert.equal((await get('?result=pass')).status, 401);
    const auditBefore = hub.journal.read('audit').length;
    const all = await csv('');
    assert.equal(all[0], DRILL_REPORT_CSV_HEADER.join(','));
    assert.equal(all.length, 4);
    assert.deepEqual(all.slice(1, 3).map((line) => line.split(',')[0]), ['apnea-in-bed', 'fall-living-room']);
    assert.equal((await csv('?result=&drill=&window=&q=')).join('\r\n'), all.join('\r\n'));

    const apnea = await csv('?drill=apnea-in-bed');
    assert.equal(apnea.length, 3);
    assert.equal(apnea[1]?.split(',')[0], 'apnea-in-bed');
    const fall = await csv('?drill=fall-living-room');
    assert.equal(fall.length, 3);
    assert.equal(fall[1]?.split(',')[0], 'fall-living-room');
    const searched = await csv('?q=%E5%91%BC%E5%90%B8'); // 呼吸
    assert.equal(searched.length, 3);
    assert.equal(searched[1]?.split(',')[0], 'apnea-in-bed');
    assert.deepEqual(await csv('?q=none-such-term'), [DRILL_REPORT_CSV_HEADER.join(','), ''], 'no match returns only the header row');
    assert.equal((await csv('?window=24h')).length, 4);
    assert.equal((await csv('?window=7d&drill=fall-living-room')).length, 3);

    const passLines = await csv('?result=pass');
    for (const line of passLines.slice(1, -1)) assert.equal(line.split(',')[14], 'true');
    const failLines = await csv('?result=fail');
    for (const line of failLines.slice(1, -1)) assert.equal(line.split(',')[14], 'false');
    assert.equal(passLines.length + failLines.length, 6, 'pass and fail rows partition the two reports');

    for (const bad of ['?result=maybe', '?window=30d', '?drill=unknown-drill']) {
      const response = await get(bad, 'owner-token');
      assert.equal(response.status, 400, bad);
      assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8');
      const body = (await response.json()) as { error: string; message: string };
      assert.equal(body.error, 'bad_report_query');
      assert.ok(body.message.length > 0);
    }
    assert.equal(hub.journal.read('audit').length, auditBefore, 'filtered CSV reads write no audit');
  } finally {
    await hub.close();
  }
});
