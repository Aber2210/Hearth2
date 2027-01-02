// F16-03 AR built-in sample download (WU-174): the downloadable sample is a safe JSON filename, its text
// is canonical re-serializable JSON and imports cleanly as the documented synthetic one-room scene.
import assert from 'node:assert/strict';
import test from 'node:test';
import { importArScanJson } from '../src/capture/arImport.ts';
import {
  AR_IMPORT_SAMPLE_DESC, AR_IMPORT_SAMPLE_JSON, AR_IMPORT_SAMPLE_NAME, checkArImportFile, describeArImportResult,
} from '../src/capture/arImportView.ts';

test('F16-03 downloadable AR sample has a safe name, canonical JSON and accepted size (WU-174)', () => {
  assert.equal(AR_IMPORT_SAMPLE_NAME, 'arcore-sample.json');
  assert.match(AR_IMPORT_SAMPLE_NAME, /^[a-z0-9._-]+\.json$/);
  assert.equal(AR_IMPORT_SAMPLE_NAME.includes('/') || AR_IMPORT_SAMPLE_NAME.includes('\\'), false);
  const parsed = JSON.parse(AR_IMPORT_SAMPLE_JSON) as Record<string, unknown>;
  assert.equal(JSON.stringify(parsed, null, 2), AR_IMPORT_SAMPLE_JSON, 'sample text is canonical pretty JSON');
  assert.equal(parsed.format, 'arcore');
  assert.equal(parsed.schemaVersion, 1);
  assert.equal(parsed.unit, 'm');
  assert.deepEqual(checkArImportFile({ name: AR_IMPORT_SAMPLE_NAME, size: AR_IMPORT_SAMPLE_JSON.length }), { ok: true });
  assert.match(AR_IMPORT_SAMPLE_DESC, /合成 ARCore 样例/);
});

test('F16-03 downloaded AR sample maps to the documented synthetic scene and summary (WU-174)', () => {
  const result = importArScanJson(AR_IMPORT_SAMPLE_JSON, { consent: true, profile: 'both' });
  assert.equal(result.source, 'arcore');
  assert.equal(result.roomCount, 1);
  assert.equal(result.openingCount, 2);
  assert.ok(result.wallCount >= 4);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.scene.id, 'ar-arcore');
  assert.equal(result.scene.name, 'AR 导入（ARCore）');
  assert.equal(result.scene.provenance?.['scene.rooms']?.source, 'ar-measure');
  assert.match(describeArImportResult(result), /^已导入 ARCore 导出：1 个房间/);
  assert.match(describeArImportResult(result), /无额外警告/);
});
