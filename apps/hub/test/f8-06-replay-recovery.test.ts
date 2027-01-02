// F8-06 / F12-07 启动恢复的留尾（WU-282，K9）：锚点文件末行写一半时截掉并上报；回放日志的恢复结果交给网关记审计；
// 审计日志清除的锚点领先而数据未换时，重启后前滚（临时文件还在）或撤回锚点，并记 `journal.recovered`。
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { AlertRecord } from '@hearth/protocol';
import { createJournal } from '../src/journal.ts';
import { createReplay } from '../src/replay.ts';
import { repairTornAnchorLine } from '../src/replayCommit.ts';

const NOW = Date.parse('2026-12-17T00:00:00.000Z');
const atOf = (t: number): string => new Date(NOW + t * 1000).toISOString();
const freshDir = (name: string): string => mkdtempSync(join(tmpdir(), `hearth-f8-recovery-${name}-`));
const REPLAY_ANCHORS = 'replay-anchors.jsonl';
const JOURNAL_ANCHORS = 'anchors.jsonl';

const alert = (id: string, message: string): AlertRecord => ({
  id, type: 'fall', severity: 'severe', status: 'open', recurrences: 0, raisedAt: 1,
  message, evidence: ['规则'], modalities: ['rf'], suppressed: false,
});

/** Twelve frames of one run, a second apart: more than a 2000-byte cap, so a restart with that cap trims. */
const seeded = (dir: string): void => {
  const log = createReplay(dir);
  log.begin('fall-living-room', 1, atOf(0));
  for (let t = 0; t < 12; t++) {
    log.record({
      at: atOf(t), seq: t, t, mode: 'care', drill: { id: 'fall-living-room', seed: 1, elapsedS: t }, doors: [], tracks: [],
      alerts: [alert(`fall:${t}`, 'x'.repeat(200))],
    });
  }
};

const recoveredOf = (dir: string, clock: () => string): unknown[] =>
  createJournal(dir, clock).read('audit').filter((line) => line.kind === 'journal.recovered').map((line) => line.data);

test('F8-06 a half-written last anchor line is cut off, and a whole file is left alone (WU-282, K9)', () => {
  const path = join(freshDir('torn'), REPLAY_ANCHORS);
  assert.equal(repairTornAnchorLine(path), false, '文件不存在：无事可做');
  writeFileSync(path, 'a\nb\n');
  assert.equal(repairTornAnchorLine(path), false, '完整的文件保持原样');
  assert.equal(readFileSync(path, 'utf8'), 'a\nb\n');
  appendFileSync(path, '{"at":"2026'); // the crash lands in the middle of the append
  assert.equal(repairTornAnchorLine(path), true);
  assert.equal(readFileSync(path, 'utf8'), 'a\nb\n', '只截掉没写完的末行');
  writeFileSync(path, '{"half"'); // the very first line torn
  assert.equal(repairTornAnchorLine(path), true);
  assert.equal(readFileSync(path, 'utf8'), '');
});

test('F8-06 the replay store reports a torn anchor line and a finished rewrite when it starts (WU-282, K9)', () => {
  const source = freshDir('source');
  seeded(source);
  const dataBefore = readFileSync(join(source, 'replay.jsonl'), 'utf8');
  createReplay(source, { maxBytes: 2000 }); // the startup trim does the real rewrite
  const trimmed = readFileSync(join(source, 'replay.jsonl'), 'utf8');
  const anchors = readFileSync(join(source, REPLAY_ANCHORS), 'utf8').trimEnd().split('\n');
  assert.equal(anchors.length, 1);

  // On disk: old data, the leading trim anchor with a torn line after it, the finished temporary file.
  const crashed = freshDir('crash');
  writeFileSync(join(crashed, 'replay.jsonl'), dataBefore);
  writeFileSync(join(crashed, REPLAY_ANCHORS), `${anchors[0]}\n{"at":"2026`);
  writeFileSync(join(crashed, 'replay.jsonl.trim.tmp'), trimmed);
  const reports: unknown[] = [];
  const log = createReplay(crashed, { onRecovery: (outcome, torn, anchorHash) => { reports.push({ outcome, torn, anchorHash }); } });
  assert.equal(readFileSync(join(crashed, REPLAY_ANCHORS), 'utf8'), `${anchors[0]}\n`, '写一半的末行被截掉');
  assert.equal(log.verify().ok, true, '恢复后链完整');
  const leading = JSON.parse(anchors[0] ?? '{}') as { hash?: string };
  assert.deepEqual(reports, [{ outcome: 'rolled-forward', torn: true, anchorHash: leading.hash }]);

  const quiet: unknown[] = [];
  const clean = createReplay(crashed, { onRecovery: (outcome, torn, anchorHash) => { quiet.push({ outcome, torn, anchorHash }); } });
  assert.equal(clean.verify().ok, true);
  assert.deepEqual(quiet, [], '干净的启动不报');
});

test('F12-07 a purge whose anchor leads its data is finished or withdrawn when the journal restarts (WU-282, K9)', () => {
  const clockOf = (): (() => string) => { let tick = 0; return () => atOf(tick++); };
  /** Four audit lines, then a real purge that removes the two oldest; returns what the disk held before and after. */
  const purgedJournal = (dir: string): { before: string; after: string; anchorHash: string } => {
    const journal = createJournal(dir, clockOf());
    for (let i = 0; i < 4; i++) journal.audit('tick', { i });
    const before = readFileSync(join(dir, 'audit.jsonl'), 'utf8');
    const result = journal.purge('audit', atOf(2));
    assert.equal(result.removed, 2, '夹具：清掉最旧的两行');
    return { before, after: readFileSync(join(dir, 'audit.jsonl'), 'utf8'), anchorHash: result.anchorHash ?? '' };
  };

  // The temporary file survived the crash: the swap is completed.
  const roll = freshDir('roll');
  const first = purgedJournal(roll);
  writeFileSync(join(roll, 'audit.jsonl'), first.before);
  writeFileSync(join(roll, 'audit.jsonl.purge.tmp'), first.after);
  const rolled = createJournal(roll, () => atOf(10));
  const rolledText = readFileSync(join(roll, 'audit.jsonl'), 'utf8');
  assert.ok(rolledText.startsWith(first.after), `临时文件被换上去：${rolledText.slice(0, 120)}`);
  assert.ok(rolledText.slice(first.after.length).includes('"journal.recovered"'), '恢复记录接在新数据之后');
  assert.equal(existsSync(join(roll, 'audit.jsonl.purge.tmp')), false);
  assert.equal(rolled.verify('audit'), true, '前滚后链完整');
  assert.equal(rolled.anchors('audit').length, 1, '锚点保留');
  assert.deepEqual(recoveredOf(roll, () => atOf(11)), [{ outcome: 'rolled-forward', torn: false, anchorHash: first.anchorHash }]);

  // No temporary file: the leading anchor is withdrawn and the old lines stay until the next retention run.
  const withdraw = freshDir('withdraw');
  const second = purgedJournal(withdraw);
  writeFileSync(join(withdraw, 'audit.jsonl'), second.before);
  const restarted = createJournal(withdraw, () => atOf(10));
  const keptText = readFileSync(join(withdraw, 'audit.jsonl'), 'utf8');
  assert.ok(keptText.startsWith(second.before), '数据保持原样，恢复记录接在后面');
  assert.equal(restarted.anchors('audit').length, 0, '领先的锚点被撤回');
  assert.equal(restarted.verify('audit'), true, '撤回后链完整');
  assert.deepEqual(recoveredOf(withdraw, () => atOf(11)), [{ outcome: 'withdrawn', torn: false, anchorHash: second.anchorHash }]);

  // A half-written anchor line is cut off and reported; a clean start records nothing.
  const torn = freshDir('torn-journal');
  createJournal(torn, () => atOf(0)).audit('tick', {});
  appendFileSync(join(torn, JOURNAL_ANCHORS), '{"at":"2026');
  assert.equal(readFileSync(join(torn, JOURNAL_ANCHORS), 'utf8'), '{"at":"2026', '夹具：锚点文件以写一半的末行结尾');
  assert.deepEqual(recoveredOf(torn, () => atOf(1)), [{ outcome: 'clean', torn: true }]);
  assert.equal(readFileSync(join(torn, JOURNAL_ANCHORS), 'utf8'), '', '重启时被截掉');
  assert.deepEqual(recoveredOf(freshDir('clean'), () => atOf(0)), []);
});
