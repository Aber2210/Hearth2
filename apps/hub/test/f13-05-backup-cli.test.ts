// F13-05 backup integrity and ops CLI: canonical SHA-256 checksum, tamper rejection and export/restore via CLI.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  backupChecksumMatches, computeBackupChecksum, stableJson, type BackupDigestInput,
} from '../src/backupChecksum.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import { createHub } from '../src/server.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const CLI = join(ROOT, 'tools', 'ops', 'backup-cli.mjs');
const scene = demoScene();
const plan = demoPlan(scene);
const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f13-05-cli-'));
const AUTH = (token: string): Record<string, string> => ({
  authorization: `Bearer ${token}`,
  'content-type': 'application/json',
});
const BASE = { scene, plan, port: 0, clock: false, watchdog: false as const, purgeEveryMs: 0, notifications: { tickMs: 0 } };

const runCli = (args: string[]): Promise<{ code: number | null; stdout: string; stderr: string }> =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => { stdout += chunk; });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => { stderr += chunk; });
    child.once('error', (error) => resolve({ code: -1, stdout, stderr: stderr + error.message }));
    child.once('close', (code) => resolve({ code, stdout, stderr }));
  });

test('F13-05 backup checksum is canonical over non-checksum fields and detects any edit', () => {
  assert.equal(
    stableJson({ b: 1, a: { d: 2, c: 3 }, e: undefined, f: [3, { y: 1, x: 2 }, undefined] }),
    '{"a":{"c":3,"d":2},"b":1,"f":[3,{"x":2,"y":1},null]}',
  );
  assert.equal(stableJson(null), 'null');
  assert.equal(stableJson('x'), '"x"');

  const payload: BackupDigestInput = {
    format: 1,
    exportedAt: '2026-12-19T00:00:00.000Z',
    retention: { eventDays: 30, auditDays: 90, tempPhotoMinutes: 5 },
    notifyPolicy: { channels: ['in-app', 'webhook'], quietHours: { enabled: false, start: '22:00', end: '06:00', utcOffsetMinutes: 0 } },
    consents: [{ id: 'consent-1', techIds: ['rssi'], grantedBy: '住户' }],
  };
  const checksum = computeBackupChecksum(payload);
  assert.match(checksum, /^[0-9a-f]{64}$/);
  assert.equal(backupChecksumMatches(payload, checksum), true);
  const reordered: BackupDigestInput = {
    consents: [{ grantedBy: '住户', techIds: ['rssi'], id: 'consent-1' }],
    notifyPolicy: {
      quietHours: { utcOffsetMinutes: 0, end: '06:00', start: '22:00', enabled: false },
      channels: ['in-app', 'webhook'],
    },
    retention: { tempPhotoMinutes: 5, auditDays: 90, eventDays: 30 },
    exportedAt: '2026-12-19T00:00:00.000Z',
    format: 1,
  };
  assert.equal(computeBackupChecksum(reordered), checksum);
  assert.equal(backupChecksumMatches({ ...payload, exportedAt: '2026-12-19T00:00:01.000Z' }, checksum), false);
  assert.equal(backupChecksumMatches({ ...payload, retention: { eventDays: 31, auditDays: 90, tempPhotoMinutes: 5 } }, checksum), false);
  assert.equal(backupChecksumMatches({ ...payload, consents: [] }, checksum), false);
  assert.equal(backupChecksumMatches(payload, checksum.replace(/.$/, (char) => (char === '0' ? '1' : '0'))), false);
});

test('F13-05 backup CLI exports a checksummed backup, restores it and rejects tampered files', async () => {
  const dir = freshDir();
  const hubA = await createHub({ ...BASE, dataDir: freshDir(), token: 'cli-token-a' });
  try {
    hubA.consents.grant({ techIds: ['rssi'], grantedBy: '住户', note: 'CLI 备份' });
    hubA.retention.update({ eventDays: 45, auditDays: 120, tempPhotoMinutes: 10 });

    const outFile = join(dir, 'backup.json');
    const exported = await runCli(['export', '--url', hubA.url, '--token', 'cli-token-a', '--out', outFile]);
    assert.equal(exported.code, 0, exported.stderr);
    assert.match(exported.stdout, /已导出配置备份：/);
    assert.match(exported.stdout, /format 1，校验和 [0-9a-f]{12}…/);
    const raw = readFileSync(outFile, 'utf8');
    assert.equal(raw.includes('cli-token-a'), false);
    const backup = JSON.parse(raw) as {
      format: number;
      exportedAt: string;
      checksum: string;
      consents: Array<{ id: string }>;
      retention: { eventDays: number; auditDays: number; tempPhotoMinutes: number };
    };
    assert.equal(backup.format, 1);
    assert.match(backup.checksum, /^[0-9a-f]{64}$/);
    assert.equal(backup.retention.eventDays, 45);
    assert.equal(backup.consents.length, 1);

    const piped = await runCli(['export', '--url', hubA.url, '--token', 'cli-token-a']);
    assert.equal(piped.code, 0, piped.stderr);
    const pipedBackup = JSON.parse(piped.stdout) as { checksum: string };
    assert.match(pipedBackup.checksum, /^[0-9a-f]{64}$/);
    const exportedAudit = hubA.journal.read('audit').find((line) => line.kind === 'ops.backup_exported');
    assert.ok(exportedAudit);
    assert.match(String(exportedAudit.data.checksum), /^[0-9a-f]{12}$/);
    assert.equal(JSON.stringify(exportedAudit).includes(backup.checksum), false);

    const unauth = await runCli(['export', '--url', hubA.url, '--token', 'wrong-token']);
    assert.equal(unauth.code, 1);
    assert.match(unauth.stderr, /导出失败：HTTP 401/);
    const missingToken = await runCli(['export', '--url', hubA.url]);
    assert.equal(missingToken.code, 2);
    assert.match(missingToken.stderr, /缺少 --token/);
    const help = await runCli(['--help']);
    assert.equal(help.code, 0);
    assert.match(help.stdout, /用法：/);
  } finally {
    await hubA.close();
  }

  const hubB = await createHub({ ...BASE, dataDir: freshDir(), token: 'cli-token-b' });
  try {
    assert.equal(hubB.retention.policy().eventDays, 90);
    assert.equal(hubB.consents.list().length, 0);
    const restored = await runCli(['restore', '--url', hubB.url, '--token', 'cli-token-b', '--in', join(dir, 'backup.json')]);
    assert.equal(restored.code, 0, restored.stderr);
    assert.match(restored.stdout, /配置备份已恢复：新增知情同意 1 条（备份含 1 条）/);
    assert.match(restored.stdout, /留存事件 45 天/);
    assert.equal(hubB.retention.policy().eventDays, 45);
    assert.equal(hubB.retention.policy().auditDays, 120);
    assert.equal(hubB.consents.list().length, 1);

    const again = await runCli(['restore', '--url', hubB.url, '--token', 'cli-token-b', '--in', join(dir, 'backup.json')]);
    assert.equal(again.code, 0, again.stderr);
    assert.match(again.stdout, /新增知情同意 0 条（备份含 1 条）/);
    assert.equal(hubB.consents.list().length, 1);

    const backup = JSON.parse(readFileSync(join(dir, 'backup.json'), 'utf8')) as {
      checksum: string;
      retention: { eventDays: number; auditDays: number; tempPhotoMinutes: number };
    };
    const tamperedFile = join(dir, 'tampered.json');
    writeFileSync(tamperedFile, JSON.stringify({ ...backup, retention: { ...backup.retention, eventDays: 30 } }));
    const tampered = await runCli(['restore', '--url', hubB.url, '--token', 'cli-token-b', '--in', tamperedFile]);
    assert.equal(tampered.code, 1);
    assert.match(tampered.stderr, /恢复失败：HTTP 400：备份校验和不匹配/);
    assert.equal(hubB.retention.policy().eventDays, 45);

    const badChecksum = await fetch(`${hubB.url}/api/ops/backup/restore`, {
      method: 'POST', headers: AUTH('cli-token-b'), body: JSON.stringify({ ...backup, checksum: 'abc' }),
    });
    assert.equal(badChecksum.status, 400);
    assert.match(((await badChecksum.json()) as { message: string }).message, /64 位小写十六进制/);
    const failedAudits = hubB.journal.read('audit').filter((line) => line.kind === 'ops.backup_restore_failed');
    assert.equal(failedAudits.length, 2);
    assert.equal(hubB.journal.read('audit').some((line) => line.kind === 'ops.backup_restored'), true);

    // Legacy format-1 backups without a checksum stay restorable.
    const legacyFile = join(dir, 'legacy.json');
    const legacy = { ...backup } as { checksum?: string; retention: { eventDays: number } };
    delete legacy.checksum;
    legacy.retention = { ...legacy.retention, eventDays: 60 };
    writeFileSync(legacyFile, JSON.stringify(legacy));
    const legacyRestore = await runCli(['restore', '--url', hubB.url, '--token', 'cli-token-b', '--in', legacyFile]);
    assert.equal(legacyRestore.code, 0, legacyRestore.stderr);
    assert.equal(hubB.retention.policy().eventDays, 60);
    assert.equal(hubB.consents.list().length, 1);

    const missingFile = await runCli(['restore', '--url', hubB.url, '--token', 'cli-token-b', '--in', join(dir, 'nope.json')]);
    assert.equal(missingFile.code, 1);
    assert.match(missingFile.stderr, /无法读取备份文件/);
    const missingOut = await runCli(['restore', '--url', hubB.url, '--token', 'cli-token-b']);
    assert.equal(missingOut.code, 2);
    assert.match(missingOut.stderr, /restore 需要 --in/);
  } finally {
    await hubB.close();
  }
});
