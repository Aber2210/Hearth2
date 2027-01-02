// F13-05 ops backup file checks (WU-243): local .json/size guard before loading a backup into the restore box.
import assert from 'node:assert/strict';
import test from 'node:test';
import { OPS_BACKUP_FILE_MAX_BYTES, checkOpsBackupFile, parseBackupJson } from '../src/lib/opsForm.ts';

test('F13-05 ops backup file checks accept .json up to 512 KiB and reject other names or sizes (WU-243)', () => {
  assert.equal(OPS_BACKUP_FILE_MAX_BYTES, 512 * 1024);
  assert.deepEqual(checkOpsBackupFile({ name: 'hearth-backup.json', size: 10 }), { ok: true });
  assert.deepEqual(checkOpsBackupFile({ name: '  BACKUP.JSON ', size: OPS_BACKUP_FILE_MAX_BYTES }), { ok: true });
  assert.deepEqual(checkOpsBackupFile({ name: 'backup.txt', size: 10 }), { ok: false, error: '请选择 .json 格式的备份文件' });
  assert.deepEqual(checkOpsBackupFile({ name: 'backup', size: 10 }), { ok: false, error: '请选择 .json 格式的备份文件' });
  assert.deepEqual(checkOpsBackupFile({ name: 'backup.json', size: 0 }), { ok: false, error: '备份文件为空' });
  assert.deepEqual(checkOpsBackupFile({ name: 'backup.json' }), { ok: false, error: '备份文件为空' });
  assert.deepEqual(checkOpsBackupFile({ name: 'backup.json', size: Number.NaN }), { ok: false, error: '备份文件为空' });
  assert.deepEqual(checkOpsBackupFile({ name: 'backup.json', size: OPS_BACKUP_FILE_MAX_BYTES + 1 }), {
    ok: false, error: '备份文件过大（最多 512 KiB）',
  });
});

test('F13-05 loaded backup text still parses as a JSON object before restore (WU-243)', () => {
  const backup = { format: 1, checksum: 'a'.repeat(64), retention: { eventDays: 30 }, consents: [] };
  const text = `${JSON.stringify(backup, null, 2)}\n`;
  assert.deepEqual(checkOpsBackupFile({ name: 'hearth-backup-2026.json', size: text.length }), { ok: true });
  assert.deepEqual(parseBackupJson(text), { ok: true, backup });
  assert.deepEqual(parseBackupJson('{bad'), { ok: false, error: '备份 JSON 格式不正确' });
  assert.deepEqual(parseBackupJson('[1,2]'), { ok: false, error: '备份 JSON 必须是对象' });
});
