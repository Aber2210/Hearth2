// F8-06 / R1-AS-05 D6 (WU-285, ADR-035): previous anchor keys bind to the pre-cutover slice of the chain
// (index strictly before first current-key anchor AND anchor.at <= cutover anchor.at) plus a non-sliding TTL
// before cutover (default 24 h, configurable). N-02 auto-expiry and N-12 cutover/at boundary are both asserted.
import assert from 'node:assert/strict';
import { createPrivateKey, generateKeyPairSync } from 'node:crypto';
import { appendFileSync, existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { AlertRecord } from '@hearth/protocol';
import { readReplayCliOptions, replayHubOptions, replayOptionsFromHub } from '../src/replayConfig.ts';
import { createReplayAnchorAuth } from '../src/replayAnchorAuth.ts';
import { anchorPublicPemOf } from '../src/replaySigning.ts';
import {
  REPLAY_CHAIN_GENESIS, anchorsChained, anchorDigest, anchorSignature, chainHasCurrentKeyAnchor, readReplayAnchors,
  type ReplayAnchorRecord,
} from '../src/replayChain.ts';
import { createReplay, type ReplayOptions } from '../src/replay.ts';

const T0 = Date.parse('2027-01-01T00:00:00.000Z');
const iso = (ms: number): string => new Date(ms).toISOString();
const freshDir = (tag: string): string => mkdtempSync(join(tmpdir(), `hearth-anchor-cutover-${tag}-`));

const hmacAnchor = (
  base: Omit<ReplayAnchorRecord, 'hash' | 'signature' | 'signatureAlg'>,
  key: string,
): ReplayAnchorRecord => {
  const hash = anchorDigest(base);
  return { ...base, hash, signature: anchorSignature(hash, key) };
};

const hmacBase = (prev: string, atMs: number) => ({
  at: iso(atMs), reason: 'prune' as const, oldHead: 'a'.repeat(64),
  removedFrames: 1, keptFrames: 9, removedRuns: 0, prev,
});

const anchorLines = (dir: string): string[] => {
  const p = join(dir, 'replay-anchors.jsonl');
  return existsSync(p) ? readFileSync(p, 'utf8').split('\n').filter((l) => l.trim() !== '') : [];
};

const alert = (id: string): AlertRecord => ({
  id, type: 'fall', severity: 'severe', status: 'open', recurrences: 0, raisedAt: 1,
  message: '跌倒', evidence: ['规则'], modalities: ['rf'], suppressed: false,
});

/** Writes 12 one-second frames and one real purge anchor signed by opts' current key at clock time `clockMs`. */
const seedWithAnchor = (dir: string, key: string, clockMs: number): number => {
  const log = createReplay(dir, { anchorKey: key, now: () => iso(clockMs) });
  log.begin('fall-living-room', 1, iso(clockMs - 20_000));
  for (let t = 0; t < 12; t += 1) {
    log.record({
      at: iso(clockMs + t * 1000), seq: t, t, mode: 'care',
      drill: { id: 'fall-living-room', seed: 1, elapsedS: t },
      doors: [], tracks: [], alerts: [alert(`fall:${t}`)],
    });
  }
  log.end();
  log.purgeBefore(iso(clockMs + 2500)); // removes t=0,1,2 and seals a real anchor at now() = clockMs
  return anchorLines(dir).length;
};

test('F8-06 cutover binding rejects post-cutover old-key extensions and backdated/at-inflated previous anchors (N-12)', () => {
  const a0 = hmacAnchor(hmacBase(REPLAY_CHAIN_GENESIS, T0), 'old-k1');
  const a1 = hmacAnchor(hmacBase(a0.hash, T0 + 3_600_000), 'new-k2');
  const cutChain = [a0, a1];

  assert.equal(chainHasCurrentKeyAnchor(cutChain, 'new-k2'), true);
  assert.equal(chainHasCurrentKeyAnchor([a0], 'new-k2'), false);
  assert.equal(anchorsChained(cutChain, 'new-k2', undefined, 'old-k1'), true, '切点前旧密钥锚点在切点后仍可验');
  assert.equal(anchorsChained(cutChain, 'new-k2'), false, '不配上一把密钥时旧签名不被接受');

  // Even with anchor.at backdated before cutover, an old-key anchor appended AFTER the cutover index is refused.
  const forgedPost = hmacAnchor(hmacBase(a1.hash, T0 + 60_000), 'old-k1');
  assert.equal(anchorsChained([...cutChain, forgedPost], 'new-k2', undefined, 'old-k1'), false, '切点后追加旧密钥锚点被拒（含回填时间戳）');

  // Index before cutover but anchor.at later than cutover anchor.at is refused by the time boundary.
  const lateBefore = hmacAnchor(hmacBase(REPLAY_CHAIN_GENESIS, T0 + 3_700_000), 'old-k1');
  const earlyCut = hmacAnchor(hmacBase(lateBefore.hash, T0 + 3_600_000), 'new-k2');
  assert.equal(anchorsChained([lateBefore, earlyCut], 'new-k2', undefined, 'old-k1'), false, 'anchor.at 晚于切点时间的旧密钥锚点被拒');

  // Pre-cutover chains (no current-key anchor yet) verify within previousKeyMaxAtMs and reject beyond it.
  const p0 = hmacAnchor(hmacBase(REPLAY_CHAIN_GENESIS, T0), 'old-k1');
  const p1 = hmacAnchor(hmacBase(p0.hash, T0 + 1_800_000), 'old-k1');
  assert.equal(anchorsChained([p0, p1], 'new-k2', undefined, 'old-k1'), true, '未出现切点前旧密钥历史链可验');
  assert.equal(anchorsChained([p0, p1], 'new-k2', undefined, 'old-k1', undefined, { previousKeyMaxAtMs: T0 + 600_000 }), false, 'previousKeyMaxAtMs 上界生效');
  assert.equal(anchorsChained([p0, p1], 'new-k2', undefined, 'old-k1', undefined, { previousKeyMaxAtMs: T0 + 1_900_000 }), true);

  // Ed25519 cutover chain behaves identically under public-key verification.
  const prevPem = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const curPem = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const prevAuth = createReplayAnchorAuth({ anchorPrivateKey: prevPem });
  const curAuth = createReplayAnchorAuth({ anchorPrivateKey: curPem });
  const prevPub = anchorPublicPemOf(createPrivateKey(prevPem));
  const curPub = anchorPublicPemOf(createPrivateKey(curPem));
  const e0 = prevAuth.seal(hmacBase(REPLAY_CHAIN_GENESIS, T0));
  const e1 = curAuth.seal(hmacBase(e0.hash, T0 + 3_600_000));
  assert.equal(anchorsChained([e0, e1], undefined, curPub, undefined, prevPub), true, 'Ed25519 切点前旧公钥链可验');
  const eForged = prevAuth.seal(hmacBase(e1.hash, T0 + 60_000));
  assert.equal(anchorsChained([e0, e1, eForged], undefined, curPub, undefined, prevPub), false, 'Ed25519 切点后旧密钥扩展被拒');
});

test('F8-06 pre-cutover previous-key TTL is non-sliding across restarts and auto-expires (N-02 / R1-AS-05)', () => {
  const dir = freshDir('ttl');
  const seededCount = seedWithAnchor(dir, 'old-k1', T0);
  assert.equal(seededCount, 1, '夹具：种子生成了 1 个旧密钥锚点');

  let nowMs = T0 + 10_000;
  const opts: ReplayOptions = {
    anchorKey: 'new-k2', previousAnchorKey: 'old-k1', previousAnchorKeyTtlMs: 60_000, now: () => iso(nowMs),
  };
  const within = createReplay(dir, opts);
  assert.equal(within.verify().anchors.valid, true, 'TTL 内且无切点时旧密钥历史链可验');

  const stateFile = join(dir, 'replay-key-rotation.json');
  const firstState = JSON.parse(readFileSync(stateFile, 'utf8')) as { startedAtMs: number };
  assert.equal(firstState.startedAtMs, nowMs, '首次启用 previous 密钥时把起点原子持久化');

  // Advance well past the 60 s TTL and reopen a fresh process instance: window start must NOT slide on restart.
  nowMs = T0 + 10_000 + 60_001;
  const afterTtl = createReplay(dir, opts);
  assert.equal(afterTtl.verify().anchors.valid, false, 'TTL 过期且切点未出现时旧密钥锚点不再被接受（跨重启不刷新窗口）');
  assert.equal(afterTtl.verify().ok, false);
  const persistedAfter = JSON.parse(readFileSync(stateFile, 'utf8')) as { startedAtMs: number };
  assert.equal(persistedAfter.startedAtMs, firstState.startedAtMs, '重启不刷新持久化 startedAtMs（非滑动）');

  // Zero TTL expires immediately even on first use.
  const dirZero = freshDir('ttl-zero');
  seedWithAnchor(dirZero, 'old-k1', T0);
  const zeroTtl = createReplay(dirZero, {
    anchorKey: 'new-k2', previousAnchorKey: 'old-k1', previousAnchorKeyTtlMs: 0, now: () => iso(T0),
  });
  assert.equal(zeroTtl.verify().anchors.valid, false, 'previousAnchorKeyTtlMs=0 立即到期');
});

test('F8-06 once a current-key cutover anchor exists, pre-cutover old-key history stays verifiable past TTL', () => {
  const dir = freshDir('cutover-ttl');
  seedWithAnchor(dir, 'old-k1', T0);
  let nowMs = T0 + 10_000;
  const opts: ReplayOptions = {
    anchorKey: 'new-k2', previousAnchorKey: 'old-k1', previousAnchorKeyTtlMs: 60_000, now: () => iso(nowMs),
  };
  const rotated = createReplay(dir, opts);
  rotated.purgeBefore(iso(T0 + 5500)); // seals a new-k2 cutover anchor at anchor.at = nowMs (T0 + 10 s)
  const anchorsOnDisk = anchorLines(dir);
  assert.equal(anchorsOnDisk.length, 2, '夹具：链上已有 1 枚旧密钥锚点与 1 枚当前密钥切点锚点');
  assert.equal(rotated.verify().anchors.valid, true);

  nowMs = T0 + 10_000 + 2 * 86_400_000; // two days later, far beyond the 60 s grace TTL
  const later = createReplay(dir, opts);
  assert.equal(later.verify().anchors.valid, true, '切点落链后历史切点前旧密钥锚点永久可验（不受墙上时钟 TTL 影响）');
  assert.equal(later.verify().ok, true);

  // Forged extension signed by old-k1 appended after cutover is still rejected once cutover exists.
  const parsed = readReplayAnchors(join(dir, 'replay-anchors.jsonl')).anchors;
  const head = parsed.at(-1);
  assert.ok(head !== undefined);
  const forged = hmacAnchor(hmacBase(head.hash, T0 + 15_000), 'old-k1');
  appendFileSync(join(dir, 'replay-anchors.jsonl'), `${JSON.stringify(forged)}\n`, 'utf8');
  const tampered = createReplay(dir, opts);
  assert.equal(tampered.verify().anchors.valid, false, '重启后伪造的切点后旧密钥锚点被拒');
});

test('F8-06 previous-key TTL CLI and env options plumb through hub settings to ReplayOptions', () => {
  const fromEnv = readReplayCliOptions({ HEARTH_REPLAY_ANCHOR_PREVIOUS_TTL_S: '300' }, []);
  assert.equal(fromEnv.previousAnchorKeyTtlMs, 300_000);
  const fromCli = readReplayCliOptions({ HEARTH_REPLAY_ANCHOR_PREVIOUS_TTL_S: '300' }, ['--replay-anchor-previous-key-ttl-s', '120']);
  assert.equal(fromCli.previousAnchorKeyTtlMs, 120_000, 'CLI 旗标优先于环境变量');
  assert.equal(replayOptionsFromHub(replayHubOptions(fromCli)).previousAnchorKeyTtlMs, 120_000);
  assert.equal(readReplayCliOptions({}, ['--replay-anchor-previous-key-ttl-s', '0']).previousAnchorKeyTtlMs, 0);
});
