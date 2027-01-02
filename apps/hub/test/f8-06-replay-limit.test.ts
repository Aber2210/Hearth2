// F8-06 / NFR-S 回放日志体积上限：按字节保留最新后缀、原子重写、重启加载即裁剪、超大单帧/0 关闭与 purge 后计数同步。
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { AlertRecord } from '@hearth/protocol';
import { DEFAULT_REPLAY_MAX_BYTES, createReplay, type ReplayLog } from '../src/replay.ts';

const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f8-limit-'));
const NOW = '2026-12-17T00:00:00.000Z';
const alert = (id: string, message: string): AlertRecord => ({
  id, type: 'fall', severity: 'severe', status: 'open', recurrences: 0, raisedAt: 1,
  message, evidence: ['规则'], modalities: ['rf'], suppressed: false,
});
const recordFrame = (log: ReplayLog, t: number, message?: string, at = NOW): void => {
  log.record({
    at, seq: t, t, mode: 'care', drill: { id: 'fall-living-room', seed: 1, elapsedS: t }, doors: [], tracks: [],
    ...(message === undefined ? {} : { alerts: [alert(`fall:${t}`, message)] }),
  });
};
const frameTimes = (dir: string): number[] => readFileSync(join(dir, 'replay.jsonl'), 'utf8')
  .split('\n').filter((line) => line.trim() !== '')
  .map((line) => (JSON.parse(line) as { t: number }).t);

test('F8-06 replay cap keeps the newest suffix, rewrites atomically and survives reload with continuing run ids', () => {
  const dir = freshDir();
  const maxBytes = 1200;
  const log = createReplay(dir, { maxBytes });
  log.begin('fall-living-room', 1, NOW);
  for (let t = 0; t < 8; t++) recordFrame(log, t, 'x'.repeat(300));
  const path = join(dir, 'replay.jsonl');
  const kept = frameTimes(dir);
  assert.ok(kept.length >= 1 && kept.length < 8, `expected a trimmed suffix, got ${kept.length} frames`);
  assert.equal(kept.at(-1), 7);
  assert.deepEqual(kept, Array.from({ length: kept.length }, (_, index) => 8 - kept.length + index), 'kept frames are the newest suffix');
  assert.ok(log.bytes() <= maxBytes, `tracked bytes ${log.bytes()} exceed cap ${maxBytes}`);
  assert.equal(statSync(path).size, log.bytes());
  assert.equal(existsSync(`${path}.trim.tmp`), false);
  const runs = log.runs();
  assert.equal(runs.reduce((sum, run) => sum + run.frames, 0), kept.length);
  assert.equal(log.at('run-1', 7)?.t, 7);
  log.end();
  assert.equal(log.begin('apnea-in-bed', 2, NOW), 'run-2');
  log.end();
  const reloaded = createReplay(dir, { maxBytes });
  assert.deepEqual(reloaded.runs().map((run) => run.runId), ['run-1']);
  assert.deepEqual(reloaded.runs(), runs);
  assert.equal(reloaded.bytes(), log.bytes());
  const nextRunId = reloaded.begin('fall-living-room', 3, NOW);
  assert.equal(nextRunId, 'run-2', 'run counter continues from the loaded runs');
  reloaded.end();
});

test('F8-06 replay cap allows an oversized newest frame, can be disabled with 0, and purge keeps bytes in sync', () => {
  const dir = freshDir();
  const log = createReplay(dir, { maxBytes: 400 });
  log.begin('fall-living-room', 1, NOW);
  recordFrame(log, 0, 'y'.repeat(500));
  assert.equal(log.runs()[0]?.frames, 1, 'a single oversized frame is still kept');
  assert.ok(log.bytes() > 400);
  recordFrame(log, 1);
  assert.equal(log.runs()[0]?.frames, 1, 'the older oversized frame is dropped once a newer frame fits');
  assert.equal(log.at('run-1', 1)?.t, 1);
  assert.ok(log.bytes() <= 400);
  log.end();

  const unlimitedDir = freshDir();
  const unlimited = createReplay(unlimitedDir, { maxBytes: 0 });
  unlimited.begin('fall-living-room', 1, NOW);
  for (let t = 0; t < 5; t++) recordFrame(unlimited, t);
  assert.equal(unlimited.runs()[0]?.frames, 5, 'maxBytes 0 disables trimming');
  assert.ok(unlimited.bytes() > 0);
  assert.equal(createReplay(freshDir()).bytes(), 0);
  assert.equal(DEFAULT_REPLAY_MAX_BYTES, 64 * 1024 * 1024);

  const purgeDir = freshDir();
  const purgeLog = createReplay(purgeDir, { maxBytes: 100_000 });
  purgeLog.begin('fall-living-room', 1, NOW);
  recordFrame(purgeLog, 0, undefined, NOW);
  recordFrame(purgeLog, 1, undefined, '2026-12-17T01:00:00.000Z');
  const before = purgeLog.bytes();
  const result = purgeLog.purgeBefore('2026-12-17T00:30:00.000Z');
  assert.equal(result.removedFrames, 1);
  assert.equal(purgeLog.bytes(), statSync(join(purgeDir, 'replay.jsonl')).size);
  assert.ok(purgeLog.bytes() < before);
  assert.equal(purgeLog.at('run-1', 0)?.t, 1);
});

test('F8-06 loading an oversized replay file applies the cap immediately and ignores invalid maxBytes values', () => {
  const dir = freshDir();
  const writer = createReplay(dir);
  writer.begin('fall-living-room', 1, NOW);
  for (let t = 0; t < 6; t++) recordFrame(writer, t, 'z'.repeat(300));
  const before = statSync(join(dir, 'replay.jsonl')).size;
  const bounded = createReplay(dir, { maxBytes: 900 });
  const times = frameTimes(dir);
  assert.ok(times.length >= 1 && times.length < 6);
  assert.equal(times.at(-1), 5);
  assert.ok(bounded.bytes() <= 900, `reloaded bytes ${bounded.bytes()} exceed cap`);
  assert.ok(statSync(join(dir, 'replay.jsonl')).size < before);
  assert.equal(bounded.runs().reduce((sum, run) => sum + run.frames, 0), times.length);

  const fallbackDir = freshDir();
  const fallback = createReplay(fallbackDir, { maxBytes: Number.NaN });
  fallback.begin('fall-living-room', 1, NOW);
  for (let t = 0; t < 3; t++) recordFrame(fallback, t, 'w'.repeat(200));
  assert.equal(fallback.runs()[0]?.frames, 3, 'invalid maxBytes falls back to the default cap without trimming small logs');
});
