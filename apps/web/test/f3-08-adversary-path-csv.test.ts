// F3-08 worst adversary route coordinate CSV export (WU-210): path rows then suggestion rows with repeated
// route metadata, CRLF rows plus a trailing CRLF and RFC 4180 quoting; null when there is no drawable route.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { ArgumentReport } from '@hearth/planner';
import {
  ADVERSARY_PATH_CSV_FILE, ADVERSARY_PATH_CSV_HEADER, buildAdversaryOverlay, serializeAdversaryWorstPathCsv,
} from '../src/planner/adversaryOverlay.ts';

const reportWith = (worst: unknown): ArgumentReport => ({ adversary: { worst } }) as unknown as ArgumentReport;

const worst = {
  targetRoomId: 'bedroom',
  targetRoomName: '主卧',
  worstProfileLabel: '静止',
  exposureScore: 1.25,
  meanExposure: 0.42,
  blindRunM: 0.8,
  pathLengthM: 3,
  path: [[1, 2], [1.5, 2.6], [2, 2]],
  suggestions: [{ pos: [1.2, 2] }, { pos: [1.7, 2] }],
};

test('F3-08 adversary worst path CSV exports path then suggestions with route metadata (WU-210)', () => {
  assert.equal(ADVERSARY_PATH_CSV_FILE, 'adversary-worst-path.csv');
  assert.equal(
    ADVERSARY_PATH_CSV_HEADER.join(','),
    'kind,index,x_m,y_m,target_room_id,target_room_name,profile_label,exposure_score,mean_exposure,blind_run_m,path_length_m',
  );
  const csv = serializeAdversaryWorstPathCsv(reportWith(worst));
  const expected = [
    ADVERSARY_PATH_CSV_HEADER.join(','),
    'path,1,1,2,bedroom,主卧,静止,1.25,0.42,0.8,3',
    'path,2,1.5,2.6,bedroom,主卧,静止,1.25,0.42,0.8,3',
    'path,3,2,2,bedroom,主卧,静止,1.25,0.42,0.8,3',
    'suggestion,1,1.2,2,bedroom,主卧,静止,1.25,0.42,0.8,3',
    'suggestion,2,1.7,2,bedroom,主卧,静止,1.25,0.42,0.8,3',
  ].join('\r\n') + '\r\n';
  assert.equal(csv, expected);
  assert.equal(csv, serializeAdversaryWorstPathCsv(reportWith(worst)), 'deterministic');
  assert.equal(csv!.endsWith('\r\n'), true);
  assert.equal(csv!.split('\r\n').length, 7, 'header + five rows + trailing empty segment');
  assert.equal(csv, serializeAdversaryWorstPathCsv(reportWith(worst)), 'report input is not mutated');
  assert.notEqual(csv, buildAdversaryOverlay(reportWith(worst), true)?.label);
});

test('F3-08 adversary worst path CSV quotes unsafe cells and returns null without a route (WU-210)', () => {
  const csv = serializeAdversaryWorstPathCsv(reportWith({
    ...worst,
    targetRoomId: 'living',
    targetRoomName: '客厅, "A"',
    worstProfileLabel: '贴墙\n+跑',
    path: [[0.5, 1.25]],
    suggestions: [],
  }));
  assert.equal(
    csv,
    `${ADVERSARY_PATH_CSV_HEADER.join(',')}\r\npath,1,0.5,1.25,living,"客厅, ""A""","贴墙\n+跑",1.25,0.42,0.8,3\r\n`,
  );
  const noLabel = serializeAdversaryWorstPathCsv(reportWith({
    ...worst, worstProfileLabel: undefined, suggestions: [], path: [[1, 2]],
  }));
  assert.equal(
    noLabel,
    `${ADVERSARY_PATH_CSV_HEADER.join(',')}\r\npath,1,1,2,bedroom,主卧,,1.25,0.42,0.8,3\r\n`,
    'missing profile label becomes an empty cell',
  );
  assert.equal(serializeAdversaryWorstPathCsv(null), null);
  assert.equal(serializeAdversaryWorstPathCsv(undefined), null);
  assert.equal(serializeAdversaryWorstPathCsv({} as ArgumentReport), null);
  assert.equal(serializeAdversaryWorstPathCsv({ adversary: {} } as unknown as ArgumentReport), null);
  assert.equal(serializeAdversaryWorstPathCsv(reportWith({ ...worst, path: [] })), null);
});
