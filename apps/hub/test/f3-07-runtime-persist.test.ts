// F3-07 runtime adaptation persistence (WU-135): learned baselines are written atomically to the data
// directory, restored on the next gateway start, cleared when a drill starts or stops, and corrupt files are
// ignored without blocking startup. Persistence is opt-in.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { RuntimeAdaptationSnapshot } from '@hearth/planner';
import { demoPlan, demoScene } from '../src/demo.ts';
import {
  RUNTIME_SNAPSHOT_FILE, readRuntimeSnapshotFile, removeRuntimeSnapshotFile, runtimeSnapshotFile, writeRuntimeSnapshotFile,
} from '../src/runtimePersist.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';

test('F3-07 runtime snapshot files write atomically, read back and clean up (WU-135)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hearth-f3-07-file-'));
  const file = runtimeSnapshotFile(dir);
  assert.equal(file, join(dir, RUNTIME_SNAPSHOT_FILE));
  assert.equal(readRuntimeSnapshotFile(file), undefined, 'missing file reads as undefined');
  const snapshot: RuntimeAdaptationSnapshot = { version: 1, windowS: 1, currentWin: -1, zones: [] };
  assert.equal(writeRuntimeSnapshotFile(file, snapshot), true);
  assert.deepEqual(readRuntimeSnapshotFile(file), snapshot);
  assert.deepEqual(readdirSync(dir), [RUNTIME_SNAPSHOT_FILE], 'no temporary file is left behind');
  const updated: RuntimeAdaptationSnapshot = { ...snapshot, currentWin: 4 };
  assert.equal(writeRuntimeSnapshotFile(file, updated), true);
  assert.deepEqual(readRuntimeSnapshotFile(file), updated, 'a second write replaces the file atomically');
  writeFileSync(file, '{broken', 'utf8');
  assert.equal(readRuntimeSnapshotFile(file), undefined, 'corrupt JSON reads as undefined');
  removeRuntimeSnapshotFile(file);
  assert.equal(existsSync(file), false);
  removeRuntimeSnapshotFile(file);
  assert.equal(writeRuntimeSnapshotFile(join(dir, 'missing', RUNTIME_SNAPSHOT_FILE), snapshot), false, 'unwritable paths report failure');
});

test('F3-07 runtime baselines persist across hub restarts, clear on drill transitions and ignore corrupt files (WU-135)', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'hearth-f3-07-persist-'));
  const scene = demoScene();
  const plan = demoPlan(scene);
  const fast = { windowS: 1, baselineWindows: 1, minReports: 1 };
  const file = runtimeSnapshotFile(dataDir);
  const first = await createHub({
    scene, plan, dataDir, port: 0, clock: false, runtimeThresholds: fast, persistRuntimeAdaptation: true,
  });
  let learned: ReturnType<typeof first.driver.runtimeViews>;
  try {
    assert.equal(existsSync(file), false, 'nothing learned yet leaves no snapshot file');
    first.startDrill('fall-living-room', 1);
    first.tick(25);
    assert.equal(existsSync(file), true, 'a closed learning window writes the snapshot');
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { version: number; zones: { baseline?: number }[] };
    assert.equal(raw.version, 1);
    assert.ok(raw.zones.some((zone) => zone.baseline !== undefined));
    learned = first.driver.runtimeViews();
    assert.ok(learned.some((zone) => zone.baseline !== undefined));
  } finally {
    await first.close();
  }
  assert.equal(existsSync(file), true, 'closing the gateway keeps the learned snapshot');

  const second = await createHub({
    scene, plan, dataDir, port: 0, clock: false, runtimeThresholds: fast, persistRuntimeAdaptation: true,
  });
  try {
    assert.deepEqual(second.driver.runtimeViews(), learned, 'restored views match the pre-restart hub before any drill');
    assert.ok(second.driver.runtimeViews().some((zone) => zone.baseline !== undefined && zone.status !== 'learning'));
    second.startDrill('fall-living-room', 1);
    assert.equal(existsSync(file), false, 'starting a drill clears the stale snapshot');
    second.tick(25);
    assert.equal(existsSync(file), true);
    second.stopDrill();
    assert.equal(existsSync(file), false, 'stopping a drill clears the snapshot');
  } finally {
    await second.close();
  }

  writeFileSync(file, '{not json', 'utf8');
  const third = await createHub({
    scene, plan, dataDir, port: 0, clock: false, runtimeThresholds: fast, persistRuntimeAdaptation: true,
  });
  try {
    assert.ok(third.driver.runtimeViews().every((zone) => zone.baseline === undefined && zone.status === 'learning'));
    assert.equal(existsSync(file), false, 'a corrupt snapshot is removed and the hub starts fresh');
  } finally {
    await third.close();
  }

  const offDir = mkdtempSync(join(tmpdir(), 'hearth-f3-07-persist-off-'));
  const off = await createHub({ scene, plan, dataDir: offDir, port: 0, clock: false, runtimeThresholds: fast });
  try {
    off.startDrill('fall-living-room', 1);
    off.tick(25);
    assert.ok(off.driver.runtimeViews().some((zone) => zone.baseline !== undefined));
    assert.equal(existsSync(runtimeSnapshotFile(offDir)), false, 'persistence stays off unless enabled');
  } finally {
    await off.close();
  }
});
