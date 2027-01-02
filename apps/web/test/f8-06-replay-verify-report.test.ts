// F8-06 replay verification report export (WU-208): deterministic JSON wrapper around the hub's raw
// ReplayVerifyResponse so auditors can archive passing/failing verification results from the Web panel.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { ReplayVerifyResponse } from '@hearth/protocol';
import {
  REPLAY_VERIFY_REPORT_FILE, serializeReplayVerifyReport, type ReplayVerifyReport,
} from '../src/lib/replay.ts';

const okVerify: ReplayVerifyResponse = {
  at: '2026-12-23T10:00:00.000Z',
  ok: true,
  anchors: { count: 2, valid: true, head: 'a'.repeat(64), signed: 2, hmac: true },
  runs: [{ runId: 'run-1', ok: true, frames: 5, hashed: 5, legacy: 0 }],
  ignoredLines: 1,
};

const badVerify: ReplayVerifyResponse = {
  at: '2026-12-23T11:00:00.000Z',
  ok: false,
  anchors: { count: 0, valid: false },
  runs: [
    { runId: 'run-badhash', ok: false, frames: 1, hashed: 1, legacy: 0, brokenAt: 0, reason: 'bad_hash' },
    { runId: 'run-legacy', ok: true, frames: 3, hashed: 2, legacy: 1 },
  ],
};

test('F8-06 replay verify report wraps the raw response deterministically (WU-208)', () => {
  assert.equal(REPLAY_VERIFY_REPORT_FILE, 'replay-verify-report.json');
  const text = serializeReplayVerifyReport(okVerify);
  assert.equal(text, serializeReplayVerifyReport(okVerify), 'export is deterministic');
  assert.equal(text.includes('\n  "format": "hearth-replay-verify"'), true);
  const parsed = JSON.parse(text) as ReplayVerifyReport;
  assert.deepEqual(parsed, { format: 'hearth-replay-verify', version: 1, verify: okVerify });
  assert.deepEqual(parsed.verify.runs, okVerify.runs);
  assert.equal(parsed.verify.ignoredLines, 1);
  assert.equal(serializeReplayVerifyReport(badVerify) === text, false);
});

test('F8-06 replay verify report preserves failing runs, anchors and optional fields (WU-208)', () => {
  const parsed = JSON.parse(serializeReplayVerifyReport(badVerify)) as ReplayVerifyReport;
  assert.equal(parsed.format, 'hearth-replay-verify');
  assert.equal(parsed.version, 1);
  assert.deepEqual(parsed.verify, badVerify);
  assert.equal(parsed.verify.ok, false);
  assert.equal(parsed.verify.anchors.valid, false);
  assert.deepEqual(parsed.verify.runs.map((run) => [run.runId, run.reason ?? null, run.brokenAt ?? null]), [
    ['run-badhash', 'bad_hash', 0],
    ['run-legacy', null, null],
  ]);
  const legacy: ReplayVerifyResponse = { at: okVerify.at, ok: true, anchors: okVerify.anchors, runs: okVerify.runs };
  const parsedLegacy = JSON.parse(serializeReplayVerifyReport(legacy)) as ReplayVerifyReport;
  assert.equal('ignoredLines' in parsedLegacy.verify, false, 'omitted optional fields stay absent');
  assert.deepEqual(parsedLegacy.verify, legacy);
});
