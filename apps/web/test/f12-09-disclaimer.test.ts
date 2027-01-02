// F12-09: the product tells users it is not a medical device and does not give a medical diagnosis.
import assert from 'node:assert/strict';
import test from 'node:test';
import { MEDICAL_DISCLAIMER } from '../src/lib/text.ts';

test('F12-09 the visible disclaimer states non-medical-device and no-medical-diagnosis in Chinese', () => {
  assert.ok(MEDICAL_DISCLAIMER.includes('非医疗器械'));
  assert.ok(MEDICAL_DISCLAIMER.includes('不构成医疗诊断'));
  assert.ok(MEDICAL_DISCLAIMER.includes('120'), 'points emergencies to medical help');
  assert.ok(MEDICAL_DISCLAIMER.length <= 120, 'short enough for the always-visible footer');
});
