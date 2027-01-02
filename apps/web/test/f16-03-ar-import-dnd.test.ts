// F16-03 AR import panel drag/drop and sample helpers (WU-167): the built-in synthetic ARCore sample
// imports cleanly and file checks reject non-JSON, empty and oversized files before reading.
import assert from 'node:assert/strict';
import test from 'node:test';
import { importArScanJson } from '../src/capture/arImport.ts';
import {
  AR_IMPORT_DRAG_HINT, AR_IMPORT_MAX_BYTES, AR_IMPORT_SAMPLE_DESC, AR_IMPORT_SAMPLE_JSON, AR_IMPORT_SAMPLE_NAME,
  checkArImportFile, describeArImportResult,
} from '../src/capture/arImportView.ts';

test('F16-03 built-in ARCore sample imports as a valid one-room scene with two openings (WU-167)', () => {
  assert.equal(AR_IMPORT_SAMPLE_NAME, 'arcore-sample.json');
  assert.match(AR_IMPORT_DRAG_HINT, /拖到本区域/);
  assert.match(AR_IMPORT_SAMPLE_DESC, /合成 ARCore 样例/);
  const raw = JSON.parse(AR_IMPORT_SAMPLE_JSON) as { format: string; schemaVersion: number; rooms: unknown[]; walls: unknown[] };
  assert.equal(raw.format, 'arcore');
  assert.equal(raw.schemaVersion, 1);
  assert.equal(raw.rooms.length, 1);
  assert.equal(raw.walls.length, 4);
  const result = importArScanJson(AR_IMPORT_SAMPLE_JSON, { consent: true, profile: 'elderly' });
  assert.equal(result.source, 'arcore');
  assert.equal(result.roomCount, 1);
  assert.equal(result.openingCount, 2);
  assert.ok(result.wallCount >= 4);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.scene.id, 'ar-arcore');
  const summary = describeArImportResult(result);
  assert.match(summary, /^已导入 ARCore 导出：1 个房间 · \d+ 堵墙 · 2 个门窗洞口/);
  assert.match(summary, /无额外警告/);
  assert.match(summary, /未上传、未保留/);
  assert.ok(AR_IMPORT_SAMPLE_JSON.length < AR_IMPORT_MAX_BYTES);
});

test('F16-03 AR file checks reject non-JSON, empty and oversized files before reading (WU-167)', () => {
  assert.equal(AR_IMPORT_MAX_BYTES, 2 * 1024 * 1024);
  assert.deepEqual(checkArImportFile({ name: AR_IMPORT_SAMPLE_NAME, size: AR_IMPORT_SAMPLE_JSON.length }), { ok: true });
  assert.deepEqual(checkArImportFile({ name: 'scan.JSON', size: 1 }), { ok: true });
  assert.deepEqual(checkArImportFile({ name: 'scan.json', size: AR_IMPORT_MAX_BYTES }), { ok: true });
  assert.deepEqual(checkArImportFile({ name: 'scan.txt', size: 10 }), { ok: false, error: '请选择 .json 格式的 AR 扫描导出文件' });
  assert.deepEqual(checkArImportFile({ name: 'scan', size: 10 }), { ok: false, error: '请选择 .json 格式的 AR 扫描导出文件' });
  assert.deepEqual(checkArImportFile({ name: 'scan.json', size: 0 }), { ok: false, error: 'AR 扫描文件为空' });
  assert.deepEqual(checkArImportFile({ name: 'scan.json' }), { ok: false, error: 'AR 扫描文件为空' });
  assert.deepEqual(checkArImportFile({ name: 'scan.json', size: Number.NaN }), { ok: false, error: 'AR 扫描文件为空' });
  assert.deepEqual(checkArImportFile({ name: 'scan.json', size: AR_IMPORT_MAX_BYTES + 1 }), {
    ok: false, error: 'AR 扫描文件过大（最多 2 MiB）',
  });
});
