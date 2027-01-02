// F3-07 runtime adaptation threshold overrides (WU-134): env/CLI parsing keeps only non-negative decimals,
// CLI wins over env, malformed values fall back to planner defaults, and the hub passes them to the driver.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createDriver } from '../src/driver.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import {
  describeRuntimeThresholds, parseRuntimeThresholdValue, readRuntimeThresholds, RUNTIME_THRESHOLD_ENTRIES,
} from '../src/runtimeConfig.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';

const scene = demoScene();
const planResult = demoPlan(scene);

test('F3-07 runtime threshold config parses env and CLI, lets CLI win and ignores malformed values (WU-134)', () => {
  assert.equal(RUNTIME_THRESHOLD_ENTRIES.length, 7);
  assert.equal(new Set(RUNTIME_THRESHOLD_ENTRIES.map((entry) => entry.flag)).size, 7);
  assert.equal(new Set(RUNTIME_THRESHOLD_ENTRIES.map((entry) => entry.env)).size, 7);
  assert.equal(readRuntimeThresholds({}, []), undefined);
  assert.deepEqual(
    readRuntimeThresholds({
      HEARTH_RUNTIME_WINDOW_S: ' 600 ',
      HEARTH_RUNTIME_DEGRADE_RATIO: '0.25',
      HEARTH_RUNTIME_MIN_GAIN: '0.1',
    }, []),
    { windowS: 600, degradeRatio: 0.25, minGain: 0.1 },
  );
  const overrides = readRuntimeThresholds({
    HEARTH_RUNTIME_WINDOW_S: '600',
    HEARTH_RUNTIME_MIN_REPORTS: '7',
    HEARTH_RUNTIME_CLEAR_AFTER_S: '120',
  }, [
    '--runtime-window-s', '30',
    '--runtime-confirm-windows', '3',
    '--runtime-baseline-windows', '4',
    '--runtime-degrade-ratio', '0.5',
    '--runtime-min-gain', '0.02',
    '--runtime-clear-after-s', '60',
  ]);
  assert.deepEqual(overrides, {
    windowS: 30, baselineWindows: 4, degradeRatio: 0.5, minReports: 7,
    confirmWindows: 3, clearAfterS: 60, minGain: 0.02,
  });
  assert.equal(readRuntimeThresholds({
    HEARTH_RUNTIME_WINDOW_S: '-5', HEARTH_RUNTIME_BASELINE_WINDOWS: 'abc', HEARTH_RUNTIME_MIN_REPORTS: '1e3',
  }, ['--runtime-confirm-windows', 'NaN', '--runtime-clear-after-s', '9.5.1', '--runtime-min-gain']), undefined);
  for (const valid of ['0', '12', '12.5', ' 7 ']) assert.equal(parseRuntimeThresholdValue(valid), Number(valid.trim()));
  for (const invalid of [undefined, '', ' ', '-1', '+1', '1e3', 'NaN', 'Infinity', '1.2.3', '1.']) {
    assert.equal(parseRuntimeThresholdValue(invalid), undefined, `rejects ${String(invalid)}`);
  }
  assert.equal(parseRuntimeThresholdValue('9'.repeat(400)), undefined, 'overflowing numbers are ignored');
  assert.equal(describeRuntimeThresholds(undefined), undefined);
  assert.equal(describeRuntimeThresholds({}), undefined);
  assert.equal(
    describeRuntimeThresholds({ windowS: 600, confirmWindows: 3 }),
    '运行期自适配阈值：评估窗口（秒） 600、连续确认窗口数 3（未设项用默认值）',
  );
});

test('F3-07 configured runtime thresholds shorten baseline learning in the driver and hub (WU-134)', async () => {
  const fast = { windowS: 1, baselineWindows: 1, minReports: 1 };
  const fastDriver = createDriver(scene, planResult, { loop: false, runtimeThresholds: fast });
  const plainDriver = createDriver(scene, planResult, { loop: false });
  assert.equal(fastDriver.start('fall-living-room', 1), true);
  assert.equal(plainDriver.start('fall-living-room', 1), true);
  for (let i = 0; i < 25; i += 1) {
    fastDriver.step();
    plainDriver.step();
  }
  const fastViews = fastDriver.runtimeViews();
  assert.ok(fastViews.some((zone) => zone.baseline !== undefined), 'short window and single baseline window learn within 2.5 s');
  assert.equal(fastViews.find((zone) => zone.baseline !== undefined)?.baselineProgress, 1);
  assert.ok(plainDriver.runtimeViews().every((zone) => zone.status === 'learning' && zone.baseline === undefined && zone.baselineProgress === 0));

  const dataDir = mkdtempSync(join(tmpdir(), 'hearth-f3-07-config-'));
  const hub = await createHub({ scene, plan: planResult, dataDir, port: 0, clock: false, runtimeThresholds: fast });
  try {
    hub.startDrill('fall-living-room', 1);
    hub.tick(25);
    const views = hub.driver.runtimeViews();
    assert.ok(views.some((zone) => zone.baseline !== undefined), 'hub passes runtimeThresholds to the driver');
    assert.equal(views.length, scene.rooms.length);
  } finally {
    await hub.close();
  }
});
