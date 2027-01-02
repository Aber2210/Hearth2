// F3-09 adaptive parameter staleness (WU-206): normalised option equality and restoring the planner form
// fields from a previous run's or imported result's options.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_ADAPTIVE_ASK, adaptiveAskFromOptions, adaptiveOptionsEqual, parseAdaptiveAsk,
} from '../src/planner/adaptive.ts';

test('F3-09 adaptive option equality normalises defaults and optional overrides (WU-206)', () => {
  assert.equal(adaptiveOptionsEqual(undefined, {}), true);
  assert.equal(adaptiveOptionsEqual(null, undefined), true);
  assert.equal(adaptiveOptionsEqual({}, { cellM: 0.25, minGain: 0.004 }), true);
  assert.equal(adaptiveOptionsEqual({ cellM: 0.5, minGain: 0.01 }, { cellM: 0.5, minGain: 0.01 }), true);
  assert.equal(adaptiveOptionsEqual({ cellM: 0.5 }, { cellM: 0.25 }), false);
  assert.equal(adaptiveOptionsEqual({ minGain: 0.01 }, {}), false);
  assert.equal(adaptiveOptionsEqual({ budgetCny: 0 }, {}), false, 'explicit zero budget differs from the scene budget');
  assert.equal(adaptiveOptionsEqual({ budgetCny: 0 }, { budgetCny: 0 }), true);
  assert.equal(adaptiveOptionsEqual({ maxSensors: 4 }, {}), false);
  assert.equal(adaptiveOptionsEqual({ maxSensors: 4 }, { maxSensors: 5 }), false);
  assert.equal(
    adaptiveOptionsEqual(
      { budgetCny: 800, maxSensors: 4, cellM: 0.5, minGain: 0.02 },
      { cellM: 0.5, minGain: 0.02, budgetCny: 800, maxSensors: 4 },
    ),
    true,
  );
  assert.equal(adaptiveOptionsEqual({ budgetCny: 800 }, { budgetCny: 801 }), false);
  const ask = parseAdaptiveAsk({ ...DEFAULT_ADAPTIVE_ASK, budgetCny: '800', maxSensors: '4', cellM: 0.5, minGain: 0.01 });
  assert.equal(ask.ok, true);
  if (ask.ok) {
    assert.equal(adaptiveOptionsEqual(ask.options, { budgetCny: 800, maxSensors: 4, cellM: 0.5, minGain: 0.01 }), true);
    assert.equal(adaptiveOptionsEqual(ask.options, { budgetCny: 800, maxSensors: 4, cellM: 0.5, minGain: 0.02 }), false);
  }
});

test('F3-09 adaptive ask fields restore from options and round-trip through parsing (WU-206)', () => {
  assert.deepEqual(adaptiveAskFromOptions({}), DEFAULT_ADAPTIVE_ASK);
  const options = { cellM: 0.5, budgetCny: 800, maxSensors: 4, minGain: 0.01 };
  const ask = adaptiveAskFromOptions(options);
  assert.deepEqual(ask, { cellM: 0.5, budgetCny: '800', maxSensors: '4', minGain: 0.01 });
  const parsed = parseAdaptiveAsk(ask);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.deepEqual(parsed.options, options);
    assert.equal(adaptiveOptionsEqual(parsed.options, options), true);
  }
  assert.deepEqual(adaptiveAskFromOptions({ budgetCny: 0 }), { cellM: 0.25, budgetCny: '0', maxSensors: '', minGain: 0.004 });
  const edited = adaptiveAskFromOptions({ cellM: 0.5, minGain: 0.01 });
  assert.deepEqual(edited, { cellM: 0.5, budgetCny: '', maxSensors: '', minGain: 0.01 });
  const editedParsed = parseAdaptiveAsk(edited);
  assert.equal(editedParsed.ok, true);
  if (editedParsed.ok) {
    assert.deepEqual(editedParsed.options, { cellM: 0.5, minGain: 0.01 });
    assert.equal(adaptiveOptionsEqual(editedParsed.options, options), false);
  }
});
