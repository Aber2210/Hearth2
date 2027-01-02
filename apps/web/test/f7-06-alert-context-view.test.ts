// F7-06 alert snapshot summary and vital trend sparkline view-models (WU-285, R1-C-03).
import assert from 'node:assert/strict';
import test from 'node:test';
import { snapshotSummary, vitalTrendView } from '../src/lib/alertContextView.ts';

test('F7-06 snapshotSummary formats position/posture summaries and empty/missing states in Chinese', () => {
  assert.equal(snapshotSummary(undefined), '场景快照：无记录');
  assert.ok(snapshotSummary({ takenAt: '2027-01-02T00:00:00.000Z', t: 3, tracks: [] }).includes('当时无在场目标记录'));
  const text = snapshotSummary({
    takenAt: '2027-01-02T00:00:00.000Z',
    t: 12.34,
    tracks: [
      { trackId: 1, roomId: '主卧', x: 1.2, y: 3.4, posture: 'lying', inBed: true },
      { trackId: 2, x: 5.01, y: 0, posture: 'standing' },
    ],
  });
  assert.ok(text.includes('2 个目标'), text);
  assert.ok(text.includes('主卧·躺卧(1.2,3.4)'), text);
  assert.ok(text.includes('位置未分区·站立(5.0,0.0)'), text);
});

test('F7-06 vitalTrendView builds bounded SVG polyline coordinates, labels and units', () => {
  assert.deepEqual(vitalTrendView(undefined), []);
  assert.deepEqual(vitalTrendView([{ metric: 'rrBpm', points: [] }]), []);

  const items = vitalTrendView([
    { metric: 'rrBpm', points: [{ t: 0, value: 10 }, { t: 1, value: 20 }, { t: 2, value: 30 }] },
    { metric: 'hrBpm', points: [{ t: 0, value: 70 }] },
  ]);
  assert.equal(items.length, 2);
  const rr = items[0];
  assert.equal(rr?.label, '呼吸趋势');
  assert.equal(rr?.latestText, '30 次/分');
  assert.ok(rr?.rangeText.includes('范围 10–30'), rr?.rangeText);
  const pairs = rr?.polyline.split(' ') ?? [];
  assert.equal(pairs.length, 3);
  assert.deepEqual(pairs, ['4.0,32.0', '80.0,18.0', '156.0,4.0']);

  const hr = items[1];
  assert.equal(hr?.label, '心率趋势');
  assert.equal(hr?.latestText, '70 bpm');
  assert.equal(hr?.polyline, '80.0,18.0', '单点序列放在中线 80,18 不除零');

  const flat = vitalTrendView([{ metric: 'hrBpm', points: [{ t: 0, value: 60 }, { t: 1, value: 60 }] }])[0];
  assert.equal(flat?.polyline, '4.0,18.0 156.0,18.0', '等值序列 y 固定不除零');
});
