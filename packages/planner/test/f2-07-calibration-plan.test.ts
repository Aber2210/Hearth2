// F2-07: planner integration — calibration record applied to catalog techs and stamped on the Plan.
import test from 'node:test';
import assert from 'node:assert/strict';
import { calibrate, getTech, type CalibrationRecord } from '@hearth/catalog';
import { plan } from '@hearth/planner';
import { Plan, benchmarkHome } from '@hearth/spec';

const FAST = { coarseCellM: 1, fineCellM: 0.5 } as const;
const stable = (p: Plan): Plan => ({ ...p, elapsedMs: 0 });

test('F2-07 plan applies calibration, stamps calibrationVersion and stays deterministic', () => {
  const scene = benchmarkHome('H1');
  const base = plan(scene, FAST).plan;
  assert.equal(base.calibrationVersion, undefined);

  const record = calibrate([
    { techId: 'mmwave-fmcw', parameter: 'range', predicted: 5, measured: 2.5 },
    { techId: 'mmwave-fmcw', parameter: 'range', predicted: 9, measured: 4.5 },
    { techId: 'wifi-csi', parameter: 'linkRange', predicted: 12, measured: 6 },
    { techId: 'wifi-csi', parameter: 'linkRange', predicted: 15, measured: 7.5 },
  ], { at: '2026-12-19T12:00:00Z' });
  const calibrated = plan(scene, { ...FAST, calibration: record }).plan;
  assert.equal(Plan.safeParse(calibrated).success, true);
  assert.equal(calibrated.calibrationVersion, 1);
  assert.equal(calibrated.sceneId, scene.id);

  // Applying calibration during planning never mutates the catalog.
  const mmwave = getTech('mmwave-fmcw');
  assert.ok(mmwave && mmwave.coverage.type === 'cone');
  if (mmwave.coverage.type === 'cone') assert.equal(mmwave.coverage.nominalRangeM, 5);
  assert.equal(mmwave.calibration, undefined);

  // Shrinking the main ranges changes the prediction (selection and/or coverage levels).
  assert.notDeepEqual(stable(calibrated), stable(base));
  assert.deepEqual(stable(plan(scene, { ...FAST, calibration: record }).plan), stable(calibrated));

  // A single-parameter calibration is also accepted and still yields a valid plan.
  const sigmaRecord = calibrate([{ techId: 'mmwave-fmcw', parameter: 'sigmaM', predicted: 0.25, measured: 0.5 }]);
  const sigmaPlan = plan(scene, { ...FAST, calibration: sigmaRecord }).plan;
  assert.equal(sigmaPlan.calibrationVersion, 1);
  assert.equal(Plan.safeParse(sigmaPlan).success, true);
});

test('F2-07 plan stamps the inherited version chain and rejects a malformed record', () => {
  const scene = benchmarkHome('H1');
  const v1 = calibrate([
    { techId: 'mmwave-fmcw', parameter: 'range', predicted: 5, measured: 4 },
    { techId: 'mmwave-fmcw', parameter: 'range', predicted: 9, measured: 7.2 },
  ], { at: '2026-12-19T12:00:00Z' });
  const v2 = calibrate([
    { techId: 'mmwave-fmcw', parameter: 'sigmaM', predicted: 0.25, measured: 0.3 },
  ], { previous: v1, at: '2026-12-19T13:00:00Z' });
  const run = plan(scene, { ...FAST, calibration: v2 }).plan;
  assert.equal(run.calibrationVersion, 2);
  assert.equal(Plan.safeParse(run).success, true);

  const malformed = { ...v1, version: 0 } as unknown as CalibrationRecord;
  assert.throws(() => plan(scene, { ...FAST, calibration: malformed }));
});
