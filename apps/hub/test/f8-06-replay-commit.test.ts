// F8-06 回放日志的锚点提交与恢复（WU-278，审计 R1-AS-04 / K10、R1-AS-05 / K11、CA4）：
// 裁剪 / 清除 / 归档都是「写临时文件 → 追加锚点 → 换数据文件」，中途崩溃会留下领先的锚点；重启时应前滚
// （临时文件不在则撤回），链保持完整；换数据失败时锚点当场撤回；换密钥后旧锚点在配置上一把密钥时可验；
// 磁盘拒写时内存有界；裁剪留出滞回。
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { AlertRecord } from '@hearth/protocol';
import { createReplay, type ReplayLog, type ReplayOptions } from '../src/replay.ts';

const NOW = Date.parse('2026-12-17T00:00:00.000Z');
const atOf = (t: number): string => new Date(NOW + t * 1000).toISOString();
const freshDir = (name: string): string => mkdtempSync(join(tmpdir(), `hearth-f8-commit-${name}-`));
const ANCHORS = 'replay-anchors.jsonl';

const alert = (id: string, message: string): AlertRecord => ({
  id, type: 'fall', severity: 'severe', status: 'open', recurrences: 0, raisedAt: 1,
  message, evidence: ['规则'], modalities: ['rf'], suppressed: false,
});

const recordFrame = (log: ReplayLog, t: number, padding = 200): void => {
  log.record({
    at: atOf(t), seq: t, t, mode: 'care', drill: { id: 'fall-living-room', seed: 1, elapsedS: t }, doors: [], tracks: [],
    alerts: [alert(`fall:${t}`, 'x'.repeat(padding))],
  });
};

/** Twelve frames of one run, a second apart, and nothing else written. */
const seeded = (dir: string, options: ReplayOptions = {}): void => {
  const log = createReplay(dir, options);
  log.begin('fall-living-room', 1, atOf(0));
  for (let t = 0; t < 12; t += 1) recordFrame(log, t);
  log.end();
};

const linesOf = (file: string): string[] => (existsSync(file) ? readFileSync(file, 'utf8') : '')
  .split('\n')
  .filter((line) => line.trim() !== '');
const anchorsOf = (dir: string): string[] => linesOf(join(dir, ANCHORS));
const frameTimesOf = (file: string): number[] => linesOf(file).map((line) => (JSON.parse(line) as { t: number }).t);
const totalFrames = (log: ReplayLog): number => log.runs().reduce((sum, run) => sum + run.frames, 0);

test('F8-06 a crash after the trim anchor but before the data swap is rolled forward on restart (WU-278, audit R1-AS-04)', () => {
  const source = freshDir('trim-source');
  seeded(source);
  const dataBefore = readFileSync(join(source, 'replay.jsonl'), 'utf8');
  createReplay(source, { maxBytes: 2000 }); // the startup trim does the real rewrite
  const trimmed = readFileSync(join(source, 'replay.jsonl'), 'utf8');
  const anchors = anchorsOf(source);
  assert.equal(anchors.length, 1, '夹具：真实裁剪写出了一个锚点');
  assert.ok(trimmed.length < dataBefore.length);

  // On disk: old data, the trailing trim anchor, the finished temporary file, and no swap.
  const crashed = freshDir('trim-crash');
  writeFileSync(join(crashed, 'replay.jsonl'), dataBefore);
  writeFileSync(join(crashed, ANCHORS), `${anchors.join('\n')}\n`);
  writeFileSync(join(crashed, 'replay.jsonl.trim.tmp'), trimmed);

  // No cap on restart, so nothing re-trims: only recovery can make the data match the anchor.
  const log = createReplay(crashed);
  const verified = log.verify();
  assert.equal(verified.ok, true, `重启后链完整：${JSON.stringify(verified.runs.map((run) => run.reason))}`);
  assert.equal(readFileSync(join(crashed, 'replay.jsonl'), 'utf8'), trimmed, '临时文件被换上去');
  assert.equal(existsSync(join(crashed, 'replay.jsonl.trim.tmp')), false, '临时文件不残留');
  assert.equal(totalFrames(log), frameTimesOf(join(crashed, 'replay.jsonl')).length);
});

test('F8-06 a crash after the purge anchor but before the data swap is rolled forward on restart (WU-278)', () => {
  const source = freshDir('purge-source');
  seeded(source);
  const dataBefore = readFileSync(join(source, 'replay.jsonl'), 'utf8');
  const purged = createReplay(source).purgeBefore(atOf(6));
  assert.equal(purged.removedFrames, 6, '夹具：真实清除去了 6 帧');
  const content = readFileSync(join(source, 'replay.jsonl'), 'utf8');
  const anchors = anchorsOf(source);

  const crashed = freshDir('purge-crash');
  writeFileSync(join(crashed, 'replay.jsonl'), dataBefore);
  writeFileSync(join(crashed, ANCHORS), `${anchors.join('\n')}\n`);
  writeFileSync(join(crashed, 'replay.jsonl.purge.tmp'), content);

  const log = createReplay(crashed);
  assert.equal(log.verify().ok, true);
  assert.deepEqual(frameTimesOf(join(crashed, 'replay.jsonl')), [6, 7, 8, 9, 10, 11], '被清除的帧不再留在盘上');
  assert.equal(existsSync(join(crashed, 'replay.jsonl.purge.tmp')), false);
});

test('F8-06 a crash during an archive is rolled forward on restart: the segment lands and the active file is reset (WU-278)', () => {
  const source = freshDir('archive-source');
  seeded(source);
  const dataBefore = readFileSync(join(source, 'replay.jsonl'), 'utf8');
  const writer = createReplay(source, { archiveMaxAgeMs: 1000 });
  writer.begin('apnea-in-bed', 2, atOf(20)); // 8 s after the last frame: the segment rolls
  writer.end();
  const segment = 'replay-archive-0001.jsonl';
  assert.ok(existsSync(join(source, segment)), '夹具：真实归档落盘');
  const payload = readFileSync(join(source, segment));
  const anchors = `${anchorsOf(source).join('\n')}\n`;

  // Crash between the archive anchor and the segment rename: only the temporary segment exists.
  const early = freshDir('archive-early');
  writeFileSync(join(early, 'replay.jsonl'), dataBefore);
  writeFileSync(join(early, ANCHORS), anchors);
  writeFileSync(join(early, `${segment}.tmp`), payload);
  const earlyLog = createReplay(early, { archiveMaxAgeMs: 1000 });
  assert.equal(earlyLog.verify().ok, true);
  assert.equal(existsSync(join(early, segment)), true, '归档临时文件被换上去');
  assert.equal(statSync(join(early, 'replay.jsonl')).size, 0, '活动文件被清空');
  assert.equal(existsSync(join(early, `${segment}.tmp`)), false);

  // Crash one step later: the segment landed but the active file was not reset yet.
  const late = freshDir('archive-late');
  writeFileSync(join(late, 'replay.jsonl'), dataBefore);
  writeFileSync(join(late, ANCHORS), anchors);
  writeFileSync(join(late, segment), payload);
  const lateLog = createReplay(late, { archiveMaxAgeMs: 1000 });
  assert.equal(statSync(join(late, 'replay.jsonl')).size, 0, '归档过的帧不会在活动文件里重复');
  assert.equal(lateLog.verify().ok, true);
});

test('F8-06 a leading anchor whose temporary file is gone is rolled back, keeping the old data and chain (WU-278)', () => {
  const source = freshDir('orphan-source');
  seeded(source);
  const dataBefore = readFileSync(join(source, 'replay.jsonl'), 'utf8');
  createReplay(source).purgeBefore(atOf(6));
  const anchors = `${anchorsOf(source).join('\n')}\n`;

  const crashed = freshDir('orphan-crash');
  writeFileSync(join(crashed, 'replay.jsonl'), dataBefore);
  writeFileSync(join(crashed, ANCHORS), anchors);
  const log = createReplay(crashed);
  assert.equal(anchorsOf(crashed).length, 0, '领先的锚点被撤回');
  assert.equal(readFileSync(join(crashed, 'replay.jsonl'), 'utf8'), dataBefore, '旧数据原样保留');
  assert.equal(log.verify().ok, true);
  assert.equal(totalFrames(log), 12);
});

test('F8-06 when the data swap fails the anchor is withdrawn at once, so the anchor file never leads the data (WU-278)', () => {
  const dir = freshDir('swap-fails');
  seeded(dir);
  const log = createReplay(dir);
  // Make the swap impossible: a directory now sits where the data file was (rename of a file onto a directory fails).
  rmSync(join(dir, 'replay.jsonl'));
  mkdirSync(join(dir, 'replay.jsonl'));
  try {
    const result = log.purgeBefore(atOf(6));
    assert.equal(result.removedFrames, 0, '清除没有生效');
    assert.equal(anchorsOf(dir).length, 0, '追加过的锚点被撤回');
    assert.equal(existsSync(join(dir, 'replay.jsonl.purge.tmp')), false, '临时文件被清理');
    assert.equal(log.verify().ok, true, '内存里的链没有被动过');
  } finally {
    rmSync(join(dir, 'replay.jsonl'), { recursive: true, force: true });
  }
});

test('F8-06 anchors signed with the previous key stay verifiable after a key rotation (WU-278, audit R1-AS-05)', () => {
  const rotated: ReplayOptions = { anchorKey: 'k2', previousAnchorKey: 'k1' };
  const hmac = freshDir('hmac');
  seeded(hmac, { anchorKey: 'k1' });
  createReplay(hmac, { anchorKey: 'k1', maxBytes: 2000 }); // one trim anchor signed with k1
  assert.equal(createReplay(hmac, { anchorKey: 'k2' }).verify().anchors.valid, false, '没有上一把密钥时仍然拒绝');
  const log = createReplay(hmac, rotated);
  const verified = log.verify();
  assert.equal(verified.anchors.valid, true, `配了上一把密钥后旧锚点可验：${JSON.stringify(verified.anchors)}`);
  assert.equal(verified.ok, true);
  // The trim kept only the newest frames; cut at the second one so the purge really removes a frame and seals an anchor.
  log.purgeBefore(atOf(frameTimesOf(join(hmac, 'replay.jsonl'))[1] ?? 0));
  assert.equal(anchorsOf(hmac).length, 2, '清除用当前密钥签出新锚点');
  assert.equal(createReplay(hmac, rotated).verify().ok, true, '两把密钥签的锚点在同一条链上都能验');

  const pemOf = (): string => generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const previous = pemOf();
  const current = pemOf();
  const rotatedPem: ReplayOptions = { anchorPrivateKey: current, previousAnchorPrivateKey: previous };
  const signed = freshDir('ed25519');
  seeded(signed, { anchorPrivateKey: previous });
  createReplay(signed, { anchorPrivateKey: previous, maxBytes: 2000 });
  assert.equal(createReplay(signed, { anchorPrivateKey: current }).verify().anchors.valid, false);
  const signedLog = createReplay(signed, rotatedPem);
  assert.equal(signedLog.verify().anchors.valid, true);
  assert.equal(signedLog.verify().ok, true);
  signedLog.purgeBefore(atOf(frameTimesOf(join(signed, 'replay.jsonl'))[1] ?? 0));
  assert.equal(anchorsOf(signed).length, 2);
  assert.equal(createReplay(signed, rotatedPem).verify().ok, true);
});

test('F8-06 when the disk refuses every write the in-memory replay stays bounded and its chain intact (WU-278, CA4)', () => {
  const base = freshDir('no-disk');
  const blocker = join(base, 'blocker');
  writeFileSync(blocker, 'not a directory');
  const dir = join(blocker, 'replay');
  const maxBytes = 4096;
  const log = createReplay(dir, { maxBytes });
  log.begin('fall-living-room', 1, atOf(0));
  recordFrame(log, 0);
  recordFrame(log, 1);
  const frame = log.at('run-1', 0);
  assert.ok(frame);
  const frameBytes = Buffer.byteLength(`${JSON.stringify(frame)}\n`, 'utf8');
  for (let t = 2; t < 3000; t += 1) recordFrame(log, t);
  assert.equal(existsSync(join(dir, 'replay.jsonl')), false, '夹具：磁盘确实拒写');
  const kept = totalFrames(log);
  assert.ok(kept * frameBytes <= maxBytes, `内存里的帧按上限有界：${kept} 帧 × ${frameBytes} 字节`);
  assert.equal(log.verify().ok, true, '留下的帧仍是一条完整的链');
});

test('F8-06 trimming cuts to a low-water mark so the next frames do not rewrite the whole file at once (WU-278)', () => {
  const dir = freshDir('hysteresis');
  const maxBytes = 6000;
  const log = createReplay(dir, { maxBytes });
  log.begin('fall-living-room', 1, atOf(0));
  const trims = (): number => anchorsOf(dir).length;
  let t = 0;
  for (; trims() === 0 && t < 40; t += 1) recordFrame(log, t);
  assert.equal(trims(), 1, '超过上限后裁剪了一次');
  assert.ok(log.bytes() <= maxBytes * 0.9, `裁剪后应低于低水位 ${maxBytes * 0.9}，实际 ${log.bytes()}`);
  recordFrame(log, t);
  recordFrame(log, t + 1);
  assert.equal(trims(), 1, '低水位留出的余量容得下后续帧，不必马上再裁');
});
