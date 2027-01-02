// F12-08 signed firmware bundles and F13-03 staged install with failure rollback.
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  FIRMWARE_DIR,
  FIRMWARE_STATE_FILE,
  applyFirmwareUpdate,
  canonicalFirmwareManifest,
  compareFirmwareVersions,
  readFirmwareState,
  rollbackFirmwareUpdate,
  signFirmwareManifest,
  verifyFirmwareManifest,
  type UnsignedFirmwareManifest,
} from '../src/firmwareUpdate.ts';

const keys = (): { privateKey: string; publicKey: string } => {
  const pair = generateKeyPairSync('ed25519');
  return {
    privateKey: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicKey: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
};
const sha = (data: Uint8Array): string => createHash('sha256').update(data).digest('hex');
const entry = (path: string, text: string): { file: { path: string; sha256: string; size: number }; bytes: Buffer } => {
  const bytes = Buffer.from(text, 'utf8');
  return { file: { path, sha256: sha(bytes), size: bytes.byteLength }, bytes };
};
const manifestFor = (version: string, entries: Array<{ file: { path: string; sha256: string; size: number } }>): UnsignedFirmwareManifest => ({
  schemaVersion: 1,
  version,
  createdAt: '2026-12-21T00:00:00.000Z',
  files: entries.map((item) => item.file),
  notes: '测试固件',
});

test('F12-08 firmware manifests require a valid Ed25519 signature and reject unsigned or tampered bundles', () => {
  const a = keys();
  const b = keys();
  const main = entry('bin/hearth.js', 'console.log(1);');
  const web = entry('web/index.html', '<html>');
  const unsigned = manifestFor('1.2.0', [web, main]);
  assert.throws(() => verifyFirmwareManifest(unsigned, a.publicKey), /未签名固件更新包被拒绝/);
  const signed = signFirmwareManifest(unsigned, a.privateKey);
  assert.ok(signed.signature);
  assert.equal(signed.signature.alg, 'ed25519');
  assert.match(signed.signature.value, /^[0-9a-f]{128}$/);
  const signatureValue = signed.signature.value;
  assert.deepEqual(signed.files.map((file) => file.path), ['bin/hearth.js', 'web/index.html'], 'files are canonical-sorted');
  const verified = verifyFirmwareManifest(signed, a.publicKey);
  assert.equal(verified.version, '1.2.0');
  assert.equal(canonicalFirmwareManifest(signed).includes('signature'), false);
  assert.throws(() => verifyFirmwareManifest(signed, b.publicKey), /固件签名校验失败/);
  assert.throws(() => verifyFirmwareManifest({ ...signed, version: '1.2.1' }, a.publicKey), /固件签名校验失败/);
  assert.throws(() => verifyFirmwareManifest(
    { ...signed, files: signed.files.map((file, index) => (index === 0 ? { ...file, sha256: '0'.repeat(64) } : file)) },
    a.publicKey,
  ), /固件签名校验失败/);
  assert.throws(() => verifyFirmwareManifest({ ...signed, signature: { alg: 'ed25519', value: '00' } }, a.publicKey), /固件签名格式无效/);
  assert.throws(() => verifyFirmwareManifest({ ...signed, signature: { alg: 'rsa', value: signatureValue } }, a.publicKey), /固件签名格式无效/);
  assert.throws(() => verifyFirmwareManifest(signed, 'not a pem'), /固件公钥无效/);
  assert.throws(() => signFirmwareManifest(unsigned, 'not a pem'), /固件签名私钥无效/);
  assert.throws(() => verifyFirmwareManifest({ ...unsigned, version: '1.2' }, a.publicKey), /固件版本号无效/);
  assert.throws(() => verifyFirmwareManifest({ ...unsigned, files: [{ ...main.file, path: '../escape' }] }, a.publicKey), /固件文件路径无效/);
  assert.throws(() => verifyFirmwareManifest({ ...unsigned, files: [{ ...main.file, path: '/abs' }] }, a.publicKey), /固件文件路径无效/);
  assert.throws(() => verifyFirmwareManifest({ ...unsigned, files: [main.file, main.file] }, a.publicKey), /固件文件路径重复/);
  assert.throws(() => verifyFirmwareManifest({ ...unsigned, files: [{ ...main.file, sha256: 'xyz' }] }, a.publicKey), /固件文件摘要无效/);
  assert.throws(() => verifyFirmwareManifest({ ...unsigned, files: [{ ...main.file, size: -1 }] }, a.publicKey), /固件文件大小无效/);
  assert.throws(() => signFirmwareManifest({ ...unsigned, files: [] }, a.privateKey), /固件更新包没有文件/);
  assert.ok(compareFirmwareVersions('1.10.0', '1.9.9') > 0);
  assert.equal(compareFirmwareVersions('1.2.3', '1.2.3'), 0);
  assert.ok(compareFirmwareVersions('1.2.2', '1.2.3') < 0);
});

test('F13-03 a valid bundle is staged atomically, upgrades state and rolls back; failures keep the old version', () => {
  const kp = keys();
  const dataDir = mkdtempSync(join(tmpdir(), 'hearth-fw-'));
  const v1main = entry('bin/hearth.js', 'v1');
  const v1web = entry('web/index.html', 'home v1');
  const v1 = signFirmwareManifest(manifestFor('1.0.0', [v1main, v1web]), kp.privateKey);
  assert.equal(readFirmwareState(dataDir), undefined);
  const first = applyFirmwareUpdate({
    dataDir, manifest: v1,
    payloads: { [v1main.file.path]: v1main.bytes, [v1web.file.path]: v1web.bytes },
    publicKeyPem: kp.publicKey, now: () => '2026-12-21T01:00:00.000Z',
  });
  assert.equal(first.version, '1.0.0');
  assert.equal(first.previous, undefined);
  assert.deepEqual(first.files, ['bin/hearth.js', 'web/index.html']);
  assert.deepEqual(readFirmwareState(dataDir), { current: '1.0.0', updatedAt: '2026-12-21T01:00:00.000Z' });
  assert.equal(readFileSync(join(dataDir, FIRMWARE_DIR, '1.0.0', 'bin', 'hearth.js'), 'utf8'), 'v1');
  assert.equal(existsSync(join(dataDir, FIRMWARE_DIR, FIRMWARE_STATE_FILE)), true);

  const v2 = entry('bin/hearth.js', 'v2');
  const payload2 = { [v2.file.path]: v2.bytes };
  const v2man = signFirmwareManifest(manifestFor('1.1.0', [v2]), kp.privateKey);
  assert.throws(() => applyFirmwareUpdate({
    dataDir, manifest: v2man, payloads: { 'bin/hearth.js': Buffer.from('bad') }, publicKeyPem: kp.publicKey,
  }), /固件文件大小不匹配|固件文件摘要不匹配/);
  assert.throws(() => applyFirmwareUpdate({ dataDir, manifest: v2man, payloads: {}, publicKeyPem: kp.publicKey }), /缺少固件文件载荷/);
  assert.throws(() => applyFirmwareUpdate({
    dataDir, manifest: { ...v2man, version: '1.2.0' }, payloads: payload2, publicKeyPem: kp.publicKey,
  }), /固件签名校验失败/);
  assert.deepEqual(readFirmwareState(dataDir), { current: '1.0.0', updatedAt: '2026-12-21T01:00:00.000Z' });
  assert.throws(() => applyFirmwareUpdate({
    dataDir, manifest: v1, payloads: { [v1main.file.path]: v1main.bytes, [v1web.file.path]: v1web.bytes }, publicKeyPem: kp.publicKey,
  }), /固件版本不高于当前版本/);
  const same = signFirmwareManifest(manifestFor('1.0.0', [v2]), kp.privateKey);
  assert.throws(() => applyFirmwareUpdate({
    dataDir, manifest: same, payloads: payload2, publicKeyPem: kp.publicKey,
  }), /固件版本不高于当前版本/);

  assert.throws(() => applyFirmwareUpdate({
    dataDir, manifest: v2man, payloads: payload2, publicKeyPem: kp.publicKey,
    hooks: { beforeCommit: () => { throw new Error('模拟写入中断'); } },
  }), /模拟写入中断/);
  assert.deepEqual(readFirmwareState(dataDir), { current: '1.0.0', updatedAt: '2026-12-21T01:00:00.000Z' });
  assert.equal(existsSync(join(dataDir, FIRMWARE_DIR, '.staging-1.1.0')), false);
  assert.equal(existsSync(join(dataDir, FIRMWARE_DIR, '1.1.0')), false);

  const second = applyFirmwareUpdate({
    dataDir, manifest: v2man, payloads: payload2, publicKeyPem: kp.publicKey, now: () => '2026-12-21T02:00:00.000Z',
  });
  assert.equal(second.previous, '1.0.0');
  assert.deepEqual(readFirmwareState(dataDir), { current: '1.1.0', previous: '1.0.0', updatedAt: '2026-12-21T02:00:00.000Z' });
  assert.equal(readFileSync(join(dataDir, FIRMWARE_DIR, '1.1.0', 'bin', 'hearth.js'), 'utf8'), 'v2');
  assert.equal(readFileSync(join(dataDir, FIRMWARE_DIR, '1.0.0', 'bin', 'hearth.js'), 'utf8'), 'v1');
  const rolled = rollbackFirmwareUpdate({ dataDir, now: () => '2026-12-21T03:00:00.000Z' });
  assert.deepEqual(rolled, { current: '1.0.0', updatedAt: '2026-12-21T03:00:00.000Z' });
  assert.deepEqual(readFirmwareState(dataDir), rolled);
  assert.throws(() => rollbackFirmwareUpdate({ dataDir }), /没有上一版本可回滚/);

  const dir2 = mkdtempSync(join(tmpdir(), 'hearth-fw2-'));
  applyFirmwareUpdate({
    dataDir: dir2, manifest: v1, payloads: { [v1main.file.path]: v1main.bytes, [v1web.file.path]: v1web.bytes }, publicKeyPem: kp.publicKey,
  });
  applyFirmwareUpdate({ dataDir: dir2, manifest: v2man, payloads: payload2, publicKeyPem: kp.publicKey });
  rmSync(join(dir2, FIRMWARE_DIR, '1.0.0'), { recursive: true, force: true });
  assert.throws(() => rollbackFirmwareUpdate({ dataDir: dir2 }), /上一版本固件文件缺失/);
  writeFileSync(join(dir2, FIRMWARE_DIR, FIRMWARE_STATE_FILE), '{bad json');
  assert.throws(() => readFirmwareState(dir2), /固件状态文件损坏/);
});
