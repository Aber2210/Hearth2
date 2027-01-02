// F2-07: technology parameter calibration — measured-data regression, provenance/confidence and version traceability.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CALIBRATION_PARAMETERS,
  CalibrationRecordSchema,
  TECHS,
  Tech,
  applyCalibration,
  calibrate,
  getTech,
  supportsCalibrationParameter,
  type CalibrationObservation,
  type CalibrationRecord,
} from '@hearth/catalog';

const close = (actual: number, expected: number, message?: string): void => {
  assert.ok(Math.abs(actual - expected) < 1e-6, message ?? `expected ${expected}, got ${actual}`);
};

test('F2-07 weighted regression fits a scale, records confidence and applies it without mutating TECHS', () => {
  const observations: CalibrationObservation[] = [
    { techId: 'mmwave-fmcw', parameter: 'range', predicted: 5, measured: 4.5 },
    { techId: 'mmwave-fmcw', parameter: 'range', predicted: 9, measured: 8.1, weight: 2 },
    { techId: 'wifi-csi', parameter: 'linkRange', predicted: 12, measured: 9 },
    { techId: 'wifi-csi', parameter: 'linkRange', predicted: 15, measured: 11 },
  ];
  const record = calibrate(observations, { at: '2026-12-19T10:00:00Z' });
  assert.equal(CalibrationRecordSchema.safeParse(record).success, true);
  assert.equal(record.source, 'calibration');
  assert.equal(record.version, 1);
  assert.equal(record.parentVersion, undefined);
  assert.equal(record.at, '2026-12-19T10:00:00Z');
  assert.equal(record.observations, 4);
  assert.equal(record.rejected.length, 0);

  const rangeFit = record.fits.find((fit) => fit.techId === 'mmwave-fmcw' && fit.parameter === 'range');
  assert.ok(rangeFit);
  assert.equal(rangeFit.samples, 2);
  close(rangeFit.scale, 0.9);
  assert.ok(rangeFit.rmseBefore > 0.78 && rangeFit.rmseBefore < 0.79);
  assert.ok(rangeFit.rmseAfter < rangeFit.rmseBefore);
  assert.equal(rangeFit.medianAbsErrorBefore, 0.7);
  assert.equal(rangeFit.medianAbsErrorAfter, 0);

  const linkFit = record.fits.find((fit) => fit.techId === 'wifi-csi' && fit.parameter === 'linkRange');
  assert.ok(linkFit);
  close(linkFit.scale, 273 / 369, (273 / 369).toString());
  assert.ok(linkFit.rmseAfter < linkFit.rmseBefore);
  assert.ok(linkFit.medianAbsErrorAfter < linkFit.medianAbsErrorBefore);

  const rangeEntry = record.entries.find((entry) => entry.techId === 'mmwave-fmcw' && entry.parameter === 'range');
  assert.ok(rangeEntry);
  close(rangeEntry.scale, 0.9);
  assert.equal(rangeEntry.samples, 2);
  assert.equal(rangeEntry.confidence, 0.6);
  assert.equal(rangeEntry.version, 1);

  const before = getTech('mmwave-fmcw');
  assert.ok(before && before.coverage.type === 'cone');
  const calibrated = applyCalibration(TECHS, record);
  assert.equal(calibrated.length, TECHS.length);
  // The source catalog stays untouched and the input array is not mutated.
  assert.equal(getTech('mmwave-fmcw')?.coverage.type, 'cone');
  if (before.coverage.type === 'cone') {
    assert.equal(before.coverage.nominalRangeM, 5);
    assert.equal(before.coverage.maxRangeM, 9);
  }
  assert.equal(before.calibration, undefined);

  const mmwave = calibrated.find((tech) => tech.id === 'mmwave-fmcw');
  assert.ok(mmwave && mmwave.coverage.type === 'cone');
  close(mmwave.coverage.nominalRangeM, 4.5);
  close(mmwave.coverage.maxRangeM, 8.1);
  assert.equal(mmwave.confidence, 'high');
  assert.equal(mmwave.calibration?.source, 'calibration');
  assert.equal(mmwave.calibration?.version, 1);
  assert.equal(mmwave.calibration?.at, '2026-12-19T10:00:00Z');
  close(mmwave.calibration?.parameters.range?.scale ?? 0, 0.9);
  assert.equal(mmwave.calibration?.parameters.range?.samples, 2);
  assert.equal(mmwave.calibration?.parameters.range?.confidence, 0.6);
  assert.equal(mmwave.calibration?.parameters.range?.version, 1);
  assert.equal(Tech.safeParse(mmwave).success, true);

  const wifi = calibrated.find((tech) => tech.id === 'wifi-csi');
  assert.ok(wifi && wifi.coverage.type === 'link');
  close(wifi.coverage.maxLinkM, 12 * (273 / 369));
  // Two valid samples lift a low-confidence entry to medium.
  assert.equal(wifi.confidence, 'medium');
  assert.equal(wifi.calibration?.parameters.linkRange?.samples, 2);
});

test('F2-07 applies sigma and vitals scales, and leaves unreferenced or unsupported entries unchanged', () => {
  const record = calibrate([
    { techId: 'mmwave-fmcw', parameter: 'sigmaM', predicted: 0.25, measured: 0.5 },
    { techId: 'mmwave-fmcw', parameter: 'rrBpm', predicted: 0.5, measured: 0.7 },
    { techId: 'mmwave-fmcw', parameter: 'hrBpm', predicted: 4, measured: 6 },
  ]);
  const calibrated = applyCalibration([getTech('mmwave-fmcw')!, getTech('pir')!], record);
  const mmwave = calibrated[0];
  const pir = calibrated[1];
  assert.ok(mmwave && pir);
  close(mmwave.sigmaM ?? 0, 0.5);
  assert.ok(mmwave.vitalsErr);
  close(mmwave.vitalsErr.rrBpm, 0.7);
  close(mmwave.vitalsErr.hrBpm ?? 0, 6);
  assert.equal(mmwave.calibration?.parameters.sigmaM?.confidence, 0.55);
  assert.equal(mmwave.calibration?.parameters.rrBpm?.scale, 1.4);
  close(mmwave.calibration?.parameters.hrBpm?.scale ?? 0, 1.5);
  // Unreferenced entries are returned as-is; three samples are not yet enough to raise a high entry.
  assert.equal(pir, getTech('pir'));
  assert.equal(mmwave.confidence, 'high');

  // A hand-written entry for a parameter the entry does not carry is ignored rather than applied.
  const unsupported = CalibrationRecordSchema.parse({
    source: 'calibration', version: 1, observations: 1, rejected: [], fits: [],
    entries: [{ techId: 'mmwave-fmcw', parameter: 'linkRange', scale: 0.5, samples: 1, confidence: 0.55, version: 1 }],
  });
  const unchanged = applyCalibration(TECHS, unsupported);
  assert.equal(unchanged.find((tech) => tech.id === 'mmwave-fmcw'), getTech('mmwave-fmcw'));

  for (const parameter of CALIBRATION_PARAMETERS) {
    assert.equal(typeof supportsCalibrationParameter(getTech('mmwave-fmcw')!, parameter), 'boolean');
  }
  assert.equal(supportsCalibrationParameter(getTech('mmwave-fmcw')!, 'linkRange'), false);
  assert.equal(supportsCalibrationParameter(getTech('wifi-csi')!, 'linkRange'), true);
  assert.equal(supportsCalibrationParameter(getTech('wifi-csi')!, 'hrBpm'), false);
});

test('F2-07 rejects bad observations with reasons and refuses empty or malformed input', () => {
  const record = calibrate([
    { techId: 'mmwave-fmcw', parameter: 'range', predicted: 5, measured: 4.5 },
    { techId: 'no-such-tech', parameter: 'range', predicted: 5, measured: 4.5 },
    { techId: 'mmwave-fmcw', parameter: 'latencyMs', predicted: 60, measured: 70 },
    { techId: 'mmwave-fmcw', parameter: 'sigmaM', predicted: 0, measured: 0.5 },
    { techId: 'mmwave-fmcw', parameter: 'sigmaM', predicted: 0.25, measured: -1 },
    { techId: 'mmwave-fmcw', parameter: 'sigmaM', predicted: 0.25, measured: 0.3, weight: 0 },
    { techId: 'mmwave-fmcw', parameter: 'linkRange', predicted: 12, measured: 10 },
    { techId: 'wifi-csi', parameter: 'hrBpm', predicted: 4, measured: 3 },
  ]);
  assert.equal(record.observations, 1);
  assert.equal(record.entries.length, 1);
  assert.deepEqual(record.rejected.map((item) => [item.index, item.reason]), [
    [1, 'unknown-tech'], [2, 'unsupported-parameter'], [3, 'invalid-value'], [4, 'invalid-value'],
    [5, 'invalid-weight'], [6, 'parameter-unavailable'], [7, 'parameter-unavailable'],
  ]);
  assert.equal(record.rejected[0]?.techId, 'no-such-tech');
  assert.equal(record.rejected[1]?.parameter, 'latencyMs');

  assert.throws(() => calibrate([]), /标定至少需要一条有效观测/);
  assert.throws(() => calibrate([{ techId: 'no-such-tech', parameter: 'range', predicted: 5, measured: 5 }]), /至少需要一条有效观测/);
  assert.throws(
    () => calibrate([{ techId: 'mmwave-fmcw', parameter: 'range', predicted: '5', measured: 5 }] as unknown as CalibrationObservation[]),
    /标定|Invalid|expected/i,
  );
  const valid = calibrate([{ techId: 'mmwave-fmcw', parameter: 'range', predicted: 5, measured: 4.5 }]);
  assert.throws(() => applyCalibration(TECHS, { ...valid, version: 0 }), /标定|Invalid|expected|positive/i);
});

test('F2-07 versions chain through parentVersion and carried entries keep their original version', () => {
  const v1 = calibrate([
    { techId: 'mmwave-fmcw', parameter: 'range', predicted: 5, measured: 4.5 },
    { techId: 'mmwave-fmcw', parameter: 'range', predicted: 9, measured: 8.1 },
  ], { at: '2026-12-19T10:00:00Z' });
  const v2 = calibrate([
    { techId: 'mmwave-fmcw', parameter: 'sigmaM', predicted: 0.25, measured: 0.3 },
    { techId: 'wifi-csi', parameter: 'linkRange', predicted: 12, measured: 9 },
    { techId: 'wifi-csi', parameter: 'linkRange', predicted: 15, measured: 11 },
  ], { previous: v1, at: '2026-12-19T11:00:00Z' });

  assert.equal(v2.version, 2);
  assert.equal(v2.parentVersion, 1);
  assert.equal(v2.observations, 3);
  assert.deepEqual(v2.fits.map((fit) => `${fit.techId}.${fit.parameter}`), ['mmwave-fmcw.sigmaM', 'wifi-csi.linkRange']);
  const carried = v2.entries.find((entry) => entry.techId === 'mmwave-fmcw' && entry.parameter === 'range');
  assert.ok(carried);
  close(carried.scale, 0.9);
  assert.equal(carried.version, 1);
  assert.equal(carried.samples, 2);
  const fresh = v2.entries.find((entry) => entry.techId === 'mmwave-fmcw' && entry.parameter === 'sigmaM');
  assert.ok(fresh);
  close(fresh.scale, 1.2);
  assert.equal(fresh.version, 2);
  assert.equal(fresh.samples, 1);
  assert.equal(fresh.confidence, 0.55);

  const calibrated = applyCalibration(TECHS, v2);
  const mmwave = calibrated.find((tech) => tech.id === 'mmwave-fmcw');
  assert.ok(mmwave && mmwave.coverage.type === 'cone');
  close(mmwave.coverage.nominalRangeM, 4.5);
  close(mmwave.sigmaM ?? 0, 0.3);
  assert.equal(mmwave.calibration?.version, 2);
  assert.equal(mmwave.calibration?.parentVersion, 1);
  assert.equal(mmwave.calibration?.at, '2026-12-19T11:00:00Z');
  assert.equal(mmwave.calibration?.parameters.range?.version, 1);
  assert.equal(mmwave.calibration?.parameters.sigmaM?.version, 2);

  const tampered: CalibrationRecord = {
    ...v1, entries: v1.entries.map((entry) => ({ ...entry, version: 2 })),
  };
  assert.throws(() => calibrate([{ techId: 'wifi-csi', parameter: 'linkRange', predicted: 12, measured: 10 }], { previous: tampered }), /version/);
  // Determinism: the same observations and options yield the same record.
  assert.deepEqual(
    calibrate([{ techId: 'mmwave-fmcw', parameter: 'range', predicted: 5, measured: 4.5 }], { previous: v1 }),
    calibrate([{ techId: 'mmwave-fmcw', parameter: 'range', predicted: 5, measured: 4.5 }], { previous: v1 }),
  );
});
