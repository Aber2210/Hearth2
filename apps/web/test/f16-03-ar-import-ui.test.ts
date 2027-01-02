// F16-03 AR import UI helpers (WU-156): local consent gate, parse errors, synthetic ARCore import summary
// and warnings shown by the planner panel. Real-device AR capture remains unimplemented.
import assert from 'node:assert/strict';
import test from 'node:test';
import { importArScanJson } from '../src/capture/arImport.ts';
import { arImportErrorMessage, describeArImportResult } from '../src/capture/arImportView.ts';

const arcore = (objects: number) => ({
  format: 'arcore',
  schemaVersion: 1,
  unit: 'm',
  rooms: [{ id: 'living', name: '客厅', kind: 'living', polygon: [[0, 0], [4, 0], [4, 3], [0, 3]] }],
  walls: [
    { id: 'w-south', from: [0, 0], to: [4, 0], heightM: 2.7, thicknessM: 0.1 },
    { id: 'w-east', from: [4, 0], to: [4, 3], heightM: 2.7, thicknessM: 0.1 },
    { id: 'w-north', from: [4, 3], to: [0, 3], heightM: 2.7, thicknessM: 0.1 },
    { id: 'w-west', from: [0, 3], to: [0, 0], heightM: 2.7, thicknessM: 0.1 },
  ],
  objects: Array.from({ length: objects }, () => ({ category: 'sofa' })),
});

test('F16-03 AR import UI summary names the source, counts and local-only handling (WU-156)', () => {
  const result = importArScanJson(JSON.stringify(arcore(2)), {
    consent: true, profile: 'security', id: 'ar-ui-demo', name: 'AR 样板间',
  });
  assert.equal(result.source, 'arcore');
  assert.equal(result.roomCount, 1);
  assert.equal(result.wallCount, 4);
  assert.equal(result.openingCount, 0);
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0] ?? '', /忽略 2 个 AR 物体/);
  assert.equal(
    describeArImportResult(result),
    '已导入 ARCore 导出：1 个房间 · 4 堵墙 · 0 个门窗洞口（来源标注 ar-measure，需在 2D 中人工校正）；警告 1 条。原始文件仅在浏览器本地解析，未上传、未保留。',
  );
  assert.equal(
    describeArImportResult({ ...result, source: 'roomplan', roomCount: 2, wallCount: 11, openingCount: 2, warnings: [] }),
    '已导入 RoomPlan 导出：2 个房间 · 11 堵墙 · 2 个门窗洞口（来源标注 ar-measure，需在 2D 中人工校正）；无额外警告。原始文件仅在浏览器本地解析，未上传、未保留。',
  );
  assert.equal(arImportErrorMessage(new Error('AR 扫描文件不是合法 JSON')), 'AR 扫描文件不是合法 JSON');
  assert.equal(arImportErrorMessage('非错误对象'), 'AR 扫描导入失败');
});

test('F16-03 AR import consent gate, bad JSON and imported scene metadata (WU-156)', () => {
  assert.throws(
    () => importArScanJson(JSON.stringify(arcore(0)), { consent: false }),
    /确认本地处理 AR 扫描数据/,
  );
  assert.throws(() => importArScanJson('{', { consent: true }), /不是合法 JSON/);

  const result = importArScanJson(JSON.stringify(arcore(0)), { consent: true, profile: 'elderly' });
  assert.equal(result.source, 'arcore');
  assert.equal(result.warnings.length, 0);
  assert.equal(result.scene.id, 'ar-arcore');
  assert.equal(result.scene.name, 'AR 导入（ARCore）');
  assert.ok(result.scene.requirements.length > 0);
  assert.equal(result.scene.provenance?.['scene.rooms']?.source, 'ar-measure');
  assert.equal(result.scene.provenance?.['room.living.polygon']?.confidence, 0.7);
  assert.match(describeArImportResult(result), /无额外警告/);
});
