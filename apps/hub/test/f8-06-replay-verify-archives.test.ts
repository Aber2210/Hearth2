// F8-06 replay verify API optional on-disk archive audit (WU-261): `?archives=1` adds the offline receipt.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ReplayVerifyResponseSchema } from '@hearth/protocol';
import type { AccountConfig } from '../src/auth.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import { createReplay, type ReplayLog } from '../src/replay.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';

const scene = demoScene();
const plan = demoPlan(scene);
const NOW = '2026-12-17T00:00:00.000Z';
const T = (seconds: number): string => new Date(Date.parse(NOW) + seconds * 1000).toISOString();
const ACCOUNTS: AccountConfig[] = [
  { id: 'owner', role: 'owner', token: 'owner-token' },
  { id: 'caregiver', role: 'caregiver', token: 'care-token' },
];
const AUTH = (token: string): Record<string, string> => ({ authorization: `Bearer ${token}` });

function recordFrame(log: ReplayLog, t: number, at = NOW): void {
  log.record({
    at, seq: t, t, mode: 'care', drill: { id: 'fall-living-room', seed: 1, elapsedS: t },
    doors: [], tracks: [],
  });
}

test('F8-06 ReplayLog.auditArchives audits active and archived files and reports corruption (WU-261)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hearth-replay-verify-archives-'));
  const log = createReplay(dir, { archiveMaxAgeMs: 1000, now: () => NOW });
  assert.equal(log.begin('fall-living-room', 1, T(0)), 'run-1');
  recordFrame(log, 0, T(0));
  recordFrame(log, 1, T(0.5));
  log.end();
  assert.equal(log.begin('apnea-in-bed', 2, T(1)), 'run-2');
  recordFrame(log, 0, T(1));
  log.end();
  assert.equal(log.archives().length, 1);
  assert.equal(log.archives()[0]?.file, 'replay-archive-0001.jsonl');

  const audit = log.auditArchives();
  assert.equal(audit.format, 1);
  assert.equal(audit.generatedAt, NOW);
  assert.equal(audit.ok, true);
  assert.equal(audit.anchors.valid, true);
  assert.equal(audit.anchors.count, 1);
  assert.equal(audit.archives.length, 1);
  assert.equal(audit.archives[0]?.file, 'replay-archive-0001.jsonl');
  assert.equal(audit.archives[0]?.ok, true);
  assert.ok((audit.archives[0]?.frames ?? 0) >= 2);
  assert.deepEqual(audit.runs.map((run) => run.runId), ['run-1', 'run-2']);
  assert.equal(audit.frames, audit.runs.reduce((sum, run) => sum + run.frames, 0));
  const parsed = ReplayVerifyResponseSchema.parse({ at: NOW, ...log.verify(), archives: audit });
  assert.equal(parsed.archives?.ok, true);

  const archiveFile = join(dir, audit.archives[0]?.file ?? '');
  const text = readFileSync(archiveFile, 'utf8');
  const tampered = text.replace(/"hash":"[0-9a-f]{64}"/, `"hash":"${'0'.repeat(64)}"`);
  assert.notEqual(tampered, text, 'archive frame hash was modified');
  writeFileSync(archiveFile, tampered);
  const corrupted = log.auditArchives();
  assert.equal(corrupted.ok, false);
  assert.equal(corrupted.archives[0]?.ok, true, 'archive file still parses; frame failures are reported per run');
  const brokenRun = corrupted.runs.find((run) => run.runId === 'run-1');
  assert.ok(brokenRun);
  assert.equal(brokenRun.ok, false);
  assert.equal(brokenRun.reason, 'bad_hash');
  assert.equal(corrupted.anchors.valid, true);
  assert.equal(ReplayVerifyResponseSchema.safeParse({ at: NOW, ...log.verify(), archives: corrupted }).success, true);
});

test('F8-06 replay verify API includes archive audit only for archives=1 and validates the query (WU-261)', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'hearth-replay-verify-api-'));
  let clock = T(0);
  const hub = await createHub({
    scene, plan, dataDir, port: 0, clock: false, stateEverySteps: 1, accounts: ACCOUNTS,
    now: () => clock, replayArchiveMaxAgeMs: 1000,
  });
  try {
    hub.startDrill('fall-living-room', 1);
    hub.tick(2);
    hub.stopDrill();
    clock = T(3);
    hub.startDrill('apnea-in-bed', 2);
    hub.tick(1);
    hub.stopDrill();
    assert.equal((await fetch(`${hub.url}/api/replay/verify?archives=1`)).status, 401);
    const auditBefore = hub.journal.read('audit').length;

    const plainResponse = await fetch(`${hub.url}/api/replay/verify`, { headers: AUTH('care-token') });
    assert.equal(plainResponse.status, 200);
    const plain = ReplayVerifyResponseSchema.parse(await plainResponse.json());
    assert.equal(plain.ok, true);
    assert.equal(plain.archives, undefined);
    assert.deepEqual(plain.runs.map((run) => run.runId), ['run-2']);

    const zeroResponse = await fetch(`${hub.url}/api/replay/verify?archives=0`, { headers: AUTH('care-token') });
    const zero = ReplayVerifyResponseSchema.parse(await zeroResponse.json());
    assert.equal(zero.archives, undefined);

    const fullResponse = await fetch(`${hub.url}/api/replay/verify?archives=1`, { headers: AUTH('care-token') });
    assert.equal(fullResponse.status, 200);
    const full = ReplayVerifyResponseSchema.parse(await fullResponse.json());
    assert.equal(full.ok, true);
    assert.ok(full.archives);
    assert.equal(full.archives.format, 1);
    assert.equal(full.archives.ok, true);
    assert.equal(full.archives.anchors.valid, true);
    assert.equal(full.archives.archives.length, 1);
    assert.equal(full.archives.archives[0]?.ok, true);
    assert.deepEqual(full.archives.runs.map((run) => run.runId), ['run-1', 'run-2']);
    assert.deepEqual(full.runs.map((run) => run.runId), ['run-2'], 'verify runs stay active-segment only');
    assert.equal(hub.journal.read('audit').length, auditBefore, 'reading verify/archives writes no audit');

    const badResponse = await fetch(`${hub.url}/api/replay/verify?archives=yes`, { headers: AUTH('care-token') });
    assert.equal(badResponse.status, 400);
    assert.equal(((await badResponse.json()) as { error: string }).error, 'bad_replay_query');
    assert.equal(hub.journal.read('audit').length, auditBefore);
  } finally {
    await hub.close();
  }
});
