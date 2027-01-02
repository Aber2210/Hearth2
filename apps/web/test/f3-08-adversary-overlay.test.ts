// F3-08 对抗评估 Web 路径叠加（WU-138）：buildAdversaryOverlay 把 worst 路由转成画布路径/补点/中文摘要，
// 并处理关闭、缺失、空路径、目标房间回退与最差档案标签省略。
import assert from 'node:assert/strict';
import test from 'node:test';
import type { ArgumentReport } from '@hearth/planner';
import { buildAdversaryOverlay } from '../src/planner/adversaryOverlay.ts';

const reportWith = (worst: unknown): ArgumentReport => ({ adversary: { worst } }) as unknown as ArgumentReport;

test('F3-08 adversary overlay maps the worst route to canvas points and a Chinese summary (WU-138)', () => {
  const worst = {
    targetRoomId: 'bedroom',
    targetRoomName: '主卧',
    worstProfileLabel: '静止',
    exposureScore: 1.25,
    meanExposure: 0.42,
    blindRunM: 0.8,
    pathLengthM: 3,
    path: [[1, 2], [1.5, 2], [2, 2]],
    suggestions: [{ pos: [1.2, 2] }, { pos: [1.7, 2] }],
  };
  const overlay = buildAdversaryOverlay(reportWith(worst), true);
  assert.deepEqual(overlay, {
    path: [[1, 2], [1.5, 2], [2, 2]],
    suggestions: [[1.2, 2], [1.7, 2]],
    label: '对抗最差路径：主卧 · 静止（累计暴露 1.25，平均 0.42，最长盲段 0.8 m，路径长 3.0 m，补点建议 2 处）',
  });
  assert.notEqual(overlay?.path, worst.path, 'overlay copies points instead of aliasing report data');
  worst.path[0]![0] = 99;
  assert.deepEqual(overlay?.path[0], [1, 2]);
});

test('F3-08 adversary overlay handles disabled, missing, empty path and label fallbacks (WU-138)', () => {
  const worst = {
    targetRoomId: 'living',
    targetRoomName: '',
    exposureScore: 1.25,
    meanExposure: 0.42,
    blindRunM: 0.8,
    pathLengthM: 3,
    path: [[0.5, 0.5]],
    suggestions: [],
  };
  const fallback = buildAdversaryOverlay(reportWith(worst), true);
  assert.equal(fallback?.label, '对抗最差路径：living（累计暴露 1.25，平均 0.42，最长盲段 0.8 m，路径长 3.0 m，补点建议 0 处）');
  assert.deepEqual(fallback?.suggestions, []);
  assert.equal(buildAdversaryOverlay(reportWith(worst), false), undefined);
  assert.equal(buildAdversaryOverlay(null, true), undefined);
  assert.equal(buildAdversaryOverlay(undefined, true), undefined);
  assert.equal(buildAdversaryOverlay({} as unknown as ArgumentReport, true), undefined);
  assert.equal(buildAdversaryOverlay({ adversary: {} } as unknown as ArgumentReport, true), undefined);
  assert.equal(buildAdversaryOverlay(reportWith({ ...worst, path: [] }), true), undefined);
  const labelled = buildAdversaryOverlay(reportWith({ ...worst, worstProfileLabel: '贴墙' }), true);
  assert.ok(labelled?.label.includes('对抗最差路径：living · 贴墙（'));
});
