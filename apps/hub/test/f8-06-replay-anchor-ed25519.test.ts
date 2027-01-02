// F8-06 / NFR-S replay anchor Ed25519 signing (WU-140): asymmetric signatures over rewrite anchors, strict
// public-key verification, offline audit/receipt binding, archive index, key-file config and startup wiring.
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ReplayVerifyResponseSchema, type AlertRecord } from '@hearth/protocol';
import { createReplay, type ReplayLog } from '../src/replay.ts';
import { REPLAY_ANCHORS_FILE, anchorDigest, parseReplayAnchor, readReplayAnchors } from '../src/replayChain.ts';
import {
  anchorPublicPemOf, parseAnchorPrivateKey, parseAnchorPublicKey, signAnchorHash, verifyAnchorHash,
} from '../src/replaySigning.ts';
import { auditReplayDir, compareReplayAudit, parseReplayAuditReceipt } from '../src/replayAudit.ts';
import { writeReplayArchiveIndex } from '../src/replayArchiveIndex.ts';
import { describeReplayCli, readReplayCliOptions, replayHubOptions, replayOptionsFromHub } from '../src/replayConfig.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const CLI = join(ROOT, 'tools', 'replay', 'audit-replay.ts');
const NOW = '2026-12-17T00:00:00.000Z';
const ANCHOR_NOW = '2026-12-17T03:00:00.000Z';
const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f8-ed25519-'));
const anchorFile = (dir: string): string => join(dir, REPLAY_ANCHORS_FILE);
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const keys = (): { privateKey: string; publicKey: string } => {
  const pair = generateKeyPairSync('ed25519');
  return {
    privateKey: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicKey: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
};
const alert = (id: string): AlertRecord => ({
  id, type: 'fall', severity: 'severe', status: 'open', recurrences: 0, raisedAt: 1,
  message: 'Ed25519 测试告警', evidence: ['规则'], modalities: ['rf'], suppressed: false,
});
const recordFrame = (log: ReplayLog, t: number, at = NOW): void => {
  log.record({
    at, seq: t, t, mode: 'care', drill: { id: 'fall-living-room', seed: 1, elapsedS: t }, doors: [], tracks: [],
    ...(t % 2 === 0 ? { alerts: [alert(`fall:${t}`)] } : {}),
  });
};
const seedEd = (dir: string, privateKey: string): void => {
  const log = createReplay(dir, { maxBytes: 1800, now: () => ANCHOR_NOW, anchorPrivateKey: privateKey });
  log.begin('fall-living-room', 1, NOW);
  for (let t = 0; t < 10; t++) recordFrame(log, t);
  log.end();
};
const cli = (args: string[], env: Record<string, string> = {}) => spawnSync(process.execPath, [CLI, ...args], {
  cwd: ROOT, encoding: 'utf8',
  env: { ...process.env, HEARTH_REPLAY_ANCHOR_KEY: '', HEARTH_REPLAY_ANCHOR_PUBLIC_KEY_FILE: '', ...env },
});

test('F8-06 Ed25519 anchor signatures sign every rewrite anchor and verify with the public key only (WU-140)', () => {
  const kp = keys();
  const privateKey = parseAnchorPrivateKey(kp.privateKey);
  const publicKey = parseAnchorPublicKey(kp.publicKey);
  assert.ok(privateKey && publicKey);
  assert.equal(anchorPublicPemOf(privateKey), kp.publicKey);
  const sample = 'a'.repeat(64);
  const signature = signAnchorHash(sample, privateKey);
  assert.match(signature, /^[0-9a-f]{128}$/);
  assert.equal(verifyAnchorHash(sample, signature, publicKey), true);
  assert.equal(verifyAnchorHash('b'.repeat(64), signature, publicKey), false);
  assert.equal(verifyAnchorHash(sample, signature.slice(0, 127), publicKey), false);

  const dir = freshDir();
  seedEd(dir, kp.privateKey);
  const signed = readReplayAnchors(anchorFile(dir), undefined, kp.publicKey);
  assert.equal(signed.valid, true);
  assert.ok(signed.anchors.length >= 1);
  assert.equal(signed.signed, signed.anchors.length);
  for (const anchor of signed.anchors) {
    assert.equal(anchor.signatureAlg, 'ed25519');
    assert.match(anchor.signature ?? '', /^[0-9a-f]{128}$/);
    const { hash, signature: sig, ...base } = anchor;
    assert.equal(anchorDigest(base), hash);
    assert.equal(sig, signAnchorHash(hash, privateKey));
    assert.equal(verifyAnchorHash(hash, sig ?? '', publicKey), true);
  }
  const verified = createReplay(dir, { maxBytes: 100_000, anchorPrivateKey: kp.privateKey }).verify();
  assert.equal(verified.ok, true);
  assert.equal(verified.anchors.valid, true);
  assert.equal(verified.anchors.ed25519, true);
  assert.equal(verified.anchors.hmac, undefined);
  assert.equal(verified.anchors.signed, verified.anchors.count);
  assert.equal(verified.anchors.head, signed.anchors.at(-1)?.hash);
  const parsed = ReplayVerifyResponseSchema.parse({
    at: NOW, ok: true, anchors: verified.anchors, runs: verified.runs, ignoredLines: 0,
  });
  assert.equal(parsed.anchors.ed25519, true);

  assert.equal(readReplayAnchors(anchorFile(dir)).valid, true, 'without keys only the hash chain is checked');
  assert.equal(readReplayAnchors(anchorFile(dir)).signed, signed.anchors.length);
  assert.equal(readReplayAnchors(anchorFile(dir), undefined, keys().publicKey).valid, false, 'wrong public key fails closed');
  assert.equal(readReplayAnchors(anchorFile(dir), 'hmac-secret').valid, false, 'HMAC key cannot verify Ed25519 anchors');
  assert.equal(readReplayAnchors(anchorFile(dir), undefined, 'not a pem').valid, false);
  assert.equal(createReplay(dir, { maxBytes: 100_000, anchorPrivateKey: keys().privateKey }).verify().anchors.valid, false);
  assert.equal(createReplay(dir, { maxBytes: 100_000, anchorPrivateKey: kp.privateKey }).verify().ok, true);

  assert.throws(() => createReplay(freshDir(), { anchorKey: 'hmac', anchorPrivateKey: kp.privateKey }), /不能同时配置/);
  assert.throws(() => createReplay(freshDir(), { anchorPrivateKey: 'not a pem' }), /Ed25519 私钥无效/);
  const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const ecPem = ec.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  assert.throws(() => createReplay(freshDir(), { anchorPrivateKey: ecPem }), /Ed25519 私钥无效/);

  const base = {
    at: ANCHOR_NOW, reason: 'trim' as const, oldHead: '0'.repeat(64), removedFrames: 1, keptFrames: 0,
    removedRuns: 0, prev: '0'.repeat(64), hash: '1'.repeat(64),
  };
  assert.equal(parseReplayAnchor(JSON.stringify({ ...base, signatureAlg: 'ed25519', signature: 'a'.repeat(128) }))?.signatureAlg, 'ed25519');
  assert.equal(parseReplayAnchor(JSON.stringify({ ...base, signatureAlg: 'ed25519', signature: 'a'.repeat(64) })), undefined);
  assert.equal(parseReplayAnchor(JSON.stringify({ ...base, signatureAlg: 'ed25519' })), undefined);
  assert.equal(parseReplayAnchor(JSON.stringify({ ...base, signatureAlg: 'rsa', signature: 'a'.repeat(64) })), undefined);
  assert.notEqual(
    anchorDigest({ ...base, signatureAlg: 'ed25519' }),
    anchorDigest(base),
    'signature algorithm is committed by the anchor digest',
  );
});

test('F8-06 offline audit, receipts and archive index verify Ed25519 anchors with the public key file (WU-140)', () => {
  const kp = keys();
  const dir = freshDir();
  seedEd(dir, kp.privateKey);
  const pubFile = join(freshDir(), 'anchor-pub.pem');
  writeFileSync(pubFile, kp.publicKey, 'utf8');

  const report = auditReplayDir({ dir, anchorPublicKey: kp.publicKey, now: () => ANCHOR_NOW });
  assert.equal(report.ok, true);
  assert.equal(report.anchors.valid, true);
  assert.equal(report.anchors.ed25519, true);
  assert.equal(report.anchors.hmac, false);
  assert.deepEqual(report.anchors.signatures, ['ed25519']);
  assert.equal(report.anchors.signed, report.anchors.count);
  const noKey = auditReplayDir({ dir, now: () => ANCHOR_NOW });
  assert.equal(noKey.ok, false);
  assert.equal(noKey.anchors.valid, false);
  assert.equal(noKey.anchors.signed, report.anchors.signed);
  assert.equal(auditReplayDir({ dir, anchorPublicKey: keys().publicKey, now: () => ANCHOR_NOW }).ok, false);

  const receipt = parseReplayAuditReceipt(JSON.parse(JSON.stringify(report)) as unknown);
  assert.equal(receipt.anchors.ed25519, true);
  assert.deepEqual(receipt.anchors.signatures, ['ed25519']);
  assert.equal(compareReplayAudit(report, receipt).ok, true);
  const noKeyCompare = compareReplayAudit(noKey, receipt);
  assert.equal(noKeyCompare.ok, false);
  assert.ok(noKeyCompare.differences.some((line) => line.includes('--anchor-public-key-file')));

  const index = writeReplayArchiveIndex(dir, { anchorPublicKey: kp.publicKey, now: () => ANCHOR_NOW });
  assert.equal(index.anchorsValid, true);
  const indexNoKey = writeReplayArchiveIndex(dir, { now: () => ANCHOR_NOW });
  assert.equal(indexNoKey.anchorsValid, false);

  const inspected = cli(['inspect', '--dir', dir, '--anchor-public-key-file', pubFile]);
  assert.equal(inspected.status, 0, inspected.stderr);
  assert.match(inspected.stdout, /回放离线审计通过：.*Ed25519 签名 \d+ 条/);
  const noKeyCli = cli(['inspect', '--dir', dir]);
  assert.equal(noKeyCli.status, 1);
  assert.match(noKeyCli.stderr, /锚点带 Ed25519 签名，需要 --anchor-public-key-file 校验/);
  const receiptPath = join(freshDir(), 'receipt.json');
  const exported = cli(['inspect', '--dir', dir, '--anchor-public-key-file', pubFile, '--out', receiptPath]);
  assert.equal(exported.status, 0, exported.stderr);
  const exportedReceipt = parseReplayAuditReceipt(JSON.parse(readFileSync(receiptPath, 'utf8')) as unknown);
  assert.equal(exportedReceipt.anchors.ed25519, true);
  assert.equal(cli(['check', '--dir', dir, '--receipt', receiptPath, '--anchor-public-key-file', pubFile]).status, 0);
  const checkNoKey = cli(['check', '--dir', dir, '--receipt', receiptPath]);
  assert.equal(checkNoKey.status, 1);
  assert.match(checkNoKey.stderr, /离机凭证要求使用 --anchor-public-key-file 校验 Ed25519 锚点签名/);
  const indexCli = cli(['index', '--dir', dir, '--anchor-public-key-file', pubFile]);
  assert.equal(indexCli.status, 0, indexCli.stderr);
  const envInspect = cli(['inspect', '--dir', dir], { HEARTH_REPLAY_ANCHOR_PUBLIC_KEY_FILE: pubFile });
  assert.equal(envInspect.status, 0, envInspect.stderr);
});

test('F8-06 Ed25519 key file maps through replayConfig, HubOptions and startup log (WU-140)', async () => {
  const kp = keys();
  const keyFile = join(freshDir(), 'anchor-key.pem');
  writeFileSync(keyFile, kp.privateKey, 'utf8');
  const fromEnv = readReplayCliOptions({ HEARTH_REPLAY_ANCHOR_PRIVATE_KEY_FILE: keyFile }, []);
  assert.equal(fromEnv.anchorPrivateKey, kp.privateKey);
  assert.equal(fromEnv.anchorKey, undefined);
  assert.equal(readReplayCliOptions({}, ['--replay-anchor-private-key-file', keyFile]).anchorPrivateKey, kp.privateKey);
  const hubOptions = replayHubOptions(fromEnv);
  assert.equal(hubOptions.replayAnchorPrivateKey, kp.privateKey);
  assert.equal(replayOptionsFromHub(hubOptions).anchorPrivateKey, kp.privateKey);
  assert.deepEqual(describeReplayCli(fromEnv), ['回放锚点签名：已启用 Ed25519 非对称签名（不打印私钥）']);
  assert.throws(
    () => readReplayCliOptions({}, ['--replay-anchor-private-key-file', join(freshDir(), 'missing.pem')]),
    /无法读取回放锚点 Ed25519 私钥文件/,
  );

  const dataDir = freshDir();
  const scene = demoScene();
  const plan = demoPlan(scene);
  const hub = await createHub({
    scene, plan, dataDir, port: 0, clock: false, replayMaxBytes: 1, replayAnchorPrivateKey: kp.privateKey,
  });
  try {
    hub.startDrill('fall-living-room', 1);
    hub.tick(2);
    hub.stopDrill();
  } finally {
    await hub.close();
  }
  const hubAnchors = readReplayAnchors(anchorFile(dataDir), undefined, kp.publicKey);
  assert.equal(hubAnchors.valid, true);
  assert.ok(hubAnchors.anchors.length >= 1);
  assert.ok(hubAnchors.anchors.every((anchor) => anchor.signatureAlg === 'ed25519'
    && /^[0-9a-f]{128}$/.test(anchor.signature ?? '')));

  const child: ChildProcess = spawn(process.execPath, [
    'apps/hub/src/main.ts', '--port', '0', '--token', 'spawn-token', '--data', freshDir(), '--drill', 'none',
    '--no-data-lock', '--replay-anchor-private-key-file', keyFile,
  ], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, HEARTH_REPLAY_ANCHOR_PRIVATE_KEY_FILE: '', HEARTH_REPLAY_ANCHOR_KEY: '' },
  });
  let out = '';
  let err = '';
  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => { out += chunk; });
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => { err += chunk; });
  const logLine = '回放锚点签名：已启用 Ed25519 非对称签名（不打印私钥）';
  try {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline && !(out.includes('Hearth 网关已启动') && out.includes(logLine))) await wait(50);
    assert.ok(out.includes('Hearth 网关已启动'), `网关未启动：${err || out}`);
    assert.ok(out.includes(logLine), `启动日志缺少 Ed25519 签名配置：${out}`);
    assert.equal(out.includes('BEGIN PRIVATE KEY'), false, 'the private key is never printed');
  } finally {
    child.kill('SIGKILL');
    await wait(150);
  }
});
