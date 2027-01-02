// F14-02 persisted drill report history (WU-171): bounded newest-first reports survive restart through
// dataDir/drill-report-history.json; corrupt files and write failures never break drill runs.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { DrillReport } from '@hearth/protocol';
import { drillById } from '@hearth/spec';
import { buildDrillReport } from '../src/drillReport.ts';
import { createDrillReportTracker } from '../src/drillReports.ts';
import {
  DRILL_REPORT_HISTORY_FILE, DRILL_REPORT_HISTORY_MAX, drillReportHistoryFile, loadDrillReportHistory,
  writeDrillReportHistory,
} from '../src/drillReportStore.ts';

const CLOCK = '2026-12-22T07:00:00.000Z';

function reportOf(reason: string): DrillReport {
  const drill = drillById('fall-living-room');
  assert.ok(drill);
  return buildDrillReport({
    drill, startedAt: CLOCK, endedAt: CLOCK, reason, elapsedS: 10, raised: [],
  });
}

test('F14-02 drill report tracker persists history, reloads it and keeps writing new rounds (WU-171)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hearth-drill-history-persist-'));
  assert.equal(drillReportHistoryFile(dir), join(dir, 'drill-report-history.json'));
  const file = drillReportHistoryFile(dir);
  let tick = 0;
  const now = (): string => `2026-12-22T07:00:${String(tick++).padStart(2, '0')}.000Z`;
  const audits1: { kind: string; data: Record<string, unknown> }[] = [];
  const first = createDrillReportTracker((kind, data) => { audits1.push({ kind, data }); }, now, file);
  assert.equal(first.finish('no-round'), null);
  assert.equal(existsSync(file), false);
  first.start('fall-living-room');
  first.finish('round-1');
  first.start('fall-living-room');
  first.finish('round-2');
  assert.equal(audits1.filter((entry) => entry.kind === 'drill.report').length, 2);
  const saved = JSON.parse(readFileSync(file, 'utf8')) as { version: number; savedAt: string; reports: DrillReport[] };
  assert.equal(saved.version, 1);
  assert.deepEqual(saved.reports.map((entry) => entry.reason), ['round-2', 'round-1']);
  assert.equal(saved.savedAt, saved.reports[0]?.endedAt);

  const audits2: { kind: string; data: Record<string, unknown> }[] = [];
  const second = createDrillReportTracker((kind, data) => { audits2.push({ kind, data }); }, now, file);
  assert.deepEqual(second.history().map((entry) => entry.reason), ['round-2', 'round-1']);
  assert.equal(second.latest()?.reason, 'round-2');
  const loaded = audits2.filter((entry) => entry.kind === 'drill.report_history_loaded');
  assert.deepEqual(loaded[0]?.data, { reports: 2 });
  second.start('fall-living-room');
  second.finish('round-3');
  assert.deepEqual(second.history().map((entry) => entry.reason), ['round-3', 'round-2', 'round-1']);
  const resaved = JSON.parse(readFileSync(file, 'utf8')) as { reports: DrillReport[] };
  assert.deepEqual(resaved.reports.map((entry) => entry.reason), ['round-3', 'round-2', 'round-1']);
  assert.equal(audits2.filter((entry) => entry.kind === 'drill.report_history_write_failed').length, 0);
});

test('F14-02 drill report history store rejects corrupt files, caps reports and survives write failures (WU-171)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hearth-drill-history-store-'));
  const file = drillReportHistoryFile(dir);
  assert.equal(DRILL_REPORT_HISTORY_FILE, 'drill-report-history.json');
  assert.equal(DRILL_REPORT_HISTORY_MAX, 20);
  assert.deepEqual(loadDrillReportHistory(file), { status: 'missing' });
  const reasonOf = (content: string): string => {
    writeFileSync(file, content);
    const loaded = loadDrillReportHistory(file);
    assert.equal(loaded.status, 'corrupt');
    return loaded.status === 'corrupt' ? loaded.reason : '';
  };
  assert.match(reasonOf('{'), /JSON/);
  assert.match(reasonOf('[]'), /结构/);
  assert.match(reasonOf(JSON.stringify({ version: 2, savedAt: CLOCK, reports: [] })), /版本/);
  assert.match(reasonOf(JSON.stringify({ version: 1, savedAt: 1, reports: [] })), /savedAt/);
  assert.match(reasonOf(JSON.stringify({ version: 1, savedAt: CLOCK, reports: {} })), /列表/);
  assert.match(reasonOf(JSON.stringify({ version: 1, savedAt: CLOCK, reports: Array.from({ length: 21 }, () => reportOf('x')) })), /上限/);
  assert.match(reasonOf(JSON.stringify({ version: 1, savedAt: CLOCK, reports: [{ bad: true }] })), /条目/);

  const many = Array.from({ length: 25 }, (_, index) => reportOf(`r-${index}`));
  assert.equal(writeDrillReportHistory(file, many, CLOCK), true);
  const loaded = loadDrillReportHistory(file);
  assert.equal(loaded.status, 'ok');
  if (loaded.status === 'ok') {
    assert.equal(loaded.reports.length, 20);
    assert.deepEqual(loaded.reports.map((entry) => entry.reason), Array.from({ length: 20 }, (_, i) => `r-${i}`));
  }

  const blocked = join(dir, 'blocked');
  mkdirSync(blocked);
  assert.equal(writeDrillReportHistory(blocked, [reportOf('x')], CLOCK), false);
  assert.equal(existsSync(`${blocked}.${process.pid}.tmp`), false);
  const failedAudits: { kind: string; data: Record<string, unknown> }[] = [];
  const tracker = createDrillReportTracker((kind, data) => { failedAudits.push({ kind, data }); }, () => CLOCK, blocked);
  tracker.start('fall-living-room');
  const report = tracker.finish('kept-in-memory');
  assert.equal(report?.reason, 'kept-in-memory');
  assert.equal(tracker.history().length, 1, 'write failures keep in-memory history');
  assert.deepEqual(failedAudits.filter((entry) => entry.kind === 'drill.report_history_write_failed')[0]?.data, { reports: 1 });

  writeFileSync(file, '{');
  const corruptAudits: { kind: string; data: Record<string, unknown> }[] = [];
  const recovered = createDrillReportTracker((kind, data) => { corruptAudits.push({ kind, data }); }, () => CLOCK, file);
  assert.equal(recovered.history().length, 0);
  assert.equal(corruptAudits.filter((entry) => entry.kind === 'drill.report_history_corrupt').length, 1);
  recovered.start('fall-living-room');
  recovered.finish('after-corrupt');
  const reloaded = loadDrillReportHistory(file);
  assert.equal(reloaded.status, 'ok');
  if (reloaded.status === 'ok') assert.deepEqual(reloaded.reports.map((entry) => entry.reason), ['after-corrupt']);
});
