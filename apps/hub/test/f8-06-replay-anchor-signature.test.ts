// F8-06 / NFR-S replay anchor HMAC signing (WU-116): signed rewrite anchors, strict verification with a key,
// tamper/mixed/legacy handling, the verify API summary and gateway env wiring.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ReplayVerifyResponseSchema, type AlertRecord } from '@hearth/protocol';
import { createReplay, type ReplayLog } from '../src/replay.ts';
import {
  REPLAY_ANCHORS_FILE, anchorDigest, anchorSignature, parseReplayAnchor, readReplayAnchors, type ReplayAnchorRecord,
} from '../src/replayChain.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const scene = demoScene();
const plan = demoPlan(scene);
const NOW = '2026-12-17T00:00:00.000Z';
const ANCHOR_NOW = '2026-12-17T03:00:00.000Z';
const KEY = 'anchor-secret-1';
const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f8-sign-'));
const anchorFile = (dir: string): string => join(dir, REPLAY_ANCHORS_FILE);
const alert = (id: string): AlertRecord => ({
  id, type: 'fall', severity: 'severe', status: 'open', recurrences: 0, raisedAt: 1,
  message: '锚点签名测试告警', evidence: ['规则'], modalities: ['rf'], suppressed: false,
});
const recordFrame = (log: ReplayLog, t: number, at = NOW): void => {
  log.record({
    at, seq: t, t, mode: 'care', drill: { id: 'fall-living-room', seed: 1, elapsedS: t }, doors: [], tracks: [],
    ...(t % 2 === 0 ? { alerts: [alert(`fall:${t}`)] } : {}),
  });
};
const seedAnchored = (dir: string, anchorKey?: string): void => {
  const log = createReplay(dir, {
    maxBytes: 1800, now: () => ANCHOR_NOW, ...(anchorKey === undefined ? {} : { anchorKey }),
  });
  log.begin('fall-living-room', 1, NOW);
  for (let t = 0; t < 10; t++) recordFrame(log, t);
  log.end();
};
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

test('F8-06 HMAC anchor signatures sign every rewrite anchor and verify strictly with the key', () => {
  assert.equal(anchorSignature('a'.repeat(64), KEY), anchorSignature('a'.repeat(64), KEY));
  assert.match(anchorSignature('a'.repeat(64), KEY), /^[0-9a-f]{64}$/);
  assert.notEqual(anchorSignature('a'.repeat(64), KEY), anchorSignature('a'.repeat(64), 'other-key'));
  assert.notEqual(anchorSignature('a'.repeat(64), KEY), anchorSignature('b'.repeat(64), KEY));

  const dir = freshDir();
  seedAnchored(dir, KEY);
  const signedState = readReplayAnchors(anchorFile(dir), KEY);
  assert.equal(signedState.valid, true);
  assert.ok(signedState.anchors.length >= 1);
  assert.equal(signedState.signed, signedState.anchors.length);
  for (const anchor of signedState.anchors) {
    assert.match(anchor.signature ?? '', /^[0-9a-f]{64}$/);
    assert.equal(anchor.signature, anchorSignature(anchor.hash, KEY));
    const { hash, signature, ...base } = anchor;
    assert.equal(anchorDigest(base), hash);
    assert.equal(signature, anchorSignature(hash, KEY));
  }
  const verified = createReplay(dir, { maxBytes: 100_000, anchorKey: KEY }).verify();
  assert.equal(verified.ok, true);
  assert.equal(verified.anchors.valid, true);
  assert.equal(verified.anchors.hmac, true);
  assert.equal(verified.anchors.signed, verified.anchors.count);
  assert.equal(verified.anchors.head, signedState.anchors.at(-1)?.hash);

  // Without a key the hash chain still validates and signatures are counted, but not authenticated.
  const noKey = readReplayAnchors(anchorFile(dir));
  assert.equal(noKey.valid, true);
  assert.equal(noKey.signed, signedState.anchors.length);
  const noKeyVerify = createReplay(dir, { maxBytes: 100_000 }).verify();
  assert.equal(noKeyVerify.ok, true);
  assert.equal(noKeyVerify.anchors.hmac, undefined);
  assert.equal(noKeyVerify.anchors.signed, signedState.anchors.length);

  // Wrong key fails closed; the unchanged data can still be verified with the right key.
  const wrong = createReplay(dir, { maxBytes: 100_000, anchorKey: 'wrong-key' }).verify();
  assert.equal(wrong.ok, false);
  assert.equal(wrong.anchors.valid, false);
  assert.equal(wrong.anchors.hmac, true);
  assert.deepEqual(wrong.runs, []);
  assert.equal(createReplay(dir, { maxBytes: 100_000, anchorKey: KEY }).verify().ok, true);
});

test('F8-06 signed anchors reject forged signatures, stripped signatures and legacy unsigned anchors', () => {
  const dir = freshDir();
  seedAnchored(dir, KEY);
  const anchors = readReplayAnchors(anchorFile(dir), KEY).anchors;
  const writeAnchors = (list: readonly ReplayAnchorRecord[]): void => {
    writeFileSync(anchorFile(dir), `${list.map((anchor) => JSON.stringify(anchor)).join('\n')}\n`);
  };

  const forged = anchors.map((anchor, index) => (index === 0
    ? { ...anchor, signature: `${anchor.signature?.slice(0, 63)}${anchor.signature?.endsWith('0') ? '1' : '0'}` }
    : anchor));
  writeAnchors(forged);
  assert.equal(parseReplayAnchor(JSON.stringify(forged[0]))?.signature, forged[0]?.signature);
  assert.equal(readReplayAnchors(anchorFile(dir), KEY).valid, false);
  assert.equal(readReplayAnchors(anchorFile(dir)).valid, true, 'hash chain alone cannot see a forged signature');
  assert.equal(createReplay(dir, { maxBytes: 100_000, anchorKey: KEY }).verify().anchors.valid, false);
  assert.equal(parseReplayAnchor(JSON.stringify({ ...anchors[0], signature: 'not-hex' })), undefined);

  const stripped = anchors.map((anchor, index) => {
    if (index !== 0) return anchor;
    const { signature: _signature, ...unsigned } = anchor;
    return unsigned;
  });
  writeAnchors(stripped);
  assert.equal(readReplayAnchors(anchorFile(dir), KEY).valid, false, 'key requires every anchor to be signed');
  assert.equal(readReplayAnchors(anchorFile(dir)).valid, true);
  assert.equal(readReplayAnchors(anchorFile(dir)).signed, anchors.length - 1);

  const tamperedContent = anchors.map((anchor, index) => (index === 0 ? { ...anchor, keptFrames: anchor.keptFrames + 1 } : anchor));
  writeAnchors(tamperedContent);
  assert.equal(readReplayAnchors(anchorFile(dir)).valid, false, 'content edits break the anchor digest even without a key');
  assert.equal(readReplayAnchors(anchorFile(dir), KEY).valid, false);

  // Existing legacy data with unsigned anchors fails closed when a key is configured (trim skipped, purge refuses).
  const legacyDir = freshDir();
  seedAnchored(legacyDir);
  assert.equal(readReplayAnchors(anchorFile(legacyDir)).valid, true);
  assert.equal(readReplayAnchors(anchorFile(legacyDir)).signed, 0);
  const legacyWithKey = createReplay(legacyDir, { maxBytes: 400, anchorKey: KEY, now: () => ANCHOR_NOW });
  assert.equal(legacyWithKey.verify().anchors.valid, false);
  assert.equal(legacyWithKey.verify().anchors.hmac, true);
  assert.throws(() => legacyWithKey.purgeBefore('2030-01-01T00:00:00.000Z'), /回放锚点文件已损坏/);
  const anchorsText = readFileSync(anchorFile(legacyDir), 'utf8');
  assert.equal(anchorsText.includes('"signature"'), false, 'failed rewrite leaves unsigned anchors untouched');
});

test('F8-06 verify API reports signed anchors and gateway env enables anchor signing without leaking the key', async () => {
  const dataDir = freshDir();
  seedAnchored(dataDir, KEY);
  const signedAnchors = readReplayAnchors(anchorFile(dataDir), KEY).anchors;
  const hub = await createHub({ scene, plan, dataDir, port: 0, clock: false, token: 'anchor-token', replayAnchorKey: KEY });
  try {
    const response = await fetch(`${hub.url}/api/replay/verify`, { headers: { authorization: 'Bearer anchor-token' } });
    assert.equal(response.status, 200);
    const parsed = ReplayVerifyResponseSchema.parse(await response.json());
    assert.equal(parsed.ok, true);
    assert.equal(parsed.anchors.valid, true);
    assert.equal(parsed.anchors.hmac, true);
    assert.equal(parsed.anchors.signed, signedAnchors.length);
    assert.equal(parsed.anchors.count, signedAnchors.length);
    assert.equal(parsed.anchors.head, signedAnchors.at(-1)?.hash);
    assert.equal(parsed.runs.length, 1);
    assert.equal(parsed.runs[0]?.ok, true);
  } finally {
    await hub.close();
  }
  const wrongHub = await createHub({ scene, plan, dataDir, port: 0, clock: false, token: 'anchor-token', replayAnchorKey: 'wrong-key' });
  try {
    const response = await fetch(`${wrongHub.url}/api/replay/verify`, { headers: { authorization: 'Bearer anchor-token' } });
    const parsed = ReplayVerifyResponseSchema.parse(await response.json());
    assert.equal(parsed.ok, false);
    assert.equal(parsed.anchors.valid, false);
    assert.equal(parsed.anchors.hmac, true);
  } finally {
    await wrongHub.close();
  }
  const legacyDir = freshDir();
  seedAnchored(legacyDir);
  const keyOnLegacy = await createHub({ scene, plan, dataDir: legacyDir, port: 0, clock: false, token: 'anchor-token', replayAnchorKey: KEY });
  try {
    const response = await fetch(`${keyOnLegacy.url}/api/replay/verify`, { headers: { authorization: 'Bearer anchor-token' } });
    const parsed = ReplayVerifyResponseSchema.parse(await response.json());
    assert.equal(parsed.ok, false);
    assert.equal(parsed.anchors.valid, false);
    assert.equal(parsed.anchors.signed, undefined);
  } finally {
    await keyOnLegacy.close();
  }

  // Gateway startup reads HEARTH_REPLAY_ANCHOR_KEY, logs that signing is enabled and never prints the key.
  const envKey = 'env-anchor-key-1';
  const child: ChildProcess = spawn(process.execPath, [
    'apps/hub/src/main.ts', '--port', '0', '--token', 'spawn-token', '--data', freshDir(), '--drill', 'none', '--no-data-lock',
  ], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, HEARTH_REPLAY_ANCHOR_KEY: envKey },
  });
  let out = '';
  let err = '';
  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => { out += chunk; });
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => { err += chunk; });
  try {
    let port: number | undefined;
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline && (port === undefined || !out.includes('回放锚点签名：已启用 HMAC-SHA256 校验（不打印密钥）'))) {
      const match = /Hearth 网关已启动：http:\/\/127\.0\.0\.1:(\d+)/.exec(out);
      if (match) port = Number(match[1]);
      await wait(50);
    }
    assert.ok(port !== undefined, `网关未启动：${err || out}`);
    assert.ok(out.includes('回放锚点签名：已启用 HMAC-SHA256 校验（不打印密钥）'));
    assert.equal(out.includes(envKey) || err.includes(envKey), false, '启动日志不应泄露锚点密钥');
    const response = await fetch(`http://127.0.0.1:${port}/api/replay/verify`, { headers: { authorization: 'Bearer spawn-token' } });
    const parsed = ReplayVerifyResponseSchema.parse(await response.json());
    assert.equal(parsed.ok, true);
    assert.equal(parsed.anchors.hmac, true);
    assert.equal(parsed.anchors.count, 0);
  } finally {
    child.kill('SIGKILL');
    await wait(150);
  }
});
