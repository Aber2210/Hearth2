// F3-09 adaptive report step linkage (WU-211): toggling the selected placement from report steps and
// computing the picked row class share the same id rules as canvas picking.
import assert from 'node:assert/strict';
import test from 'node:test';
import { adaptiveStepRowClass, nextAdaptiveStepSelection } from '../src/planner/adaptive.ts';

test('F3-09 report steps toggle the selected adaptive placement like canvas clicks (WU-211)', () => {
  assert.equal(nextAdaptiveStepSelection(null, 'mmw-1'), 'mmw-1');
  assert.equal(nextAdaptiveStepSelection('mmw-1', 'mmw-1'), null, 'clicking the active step clears the selection');
  assert.equal(nextAdaptiveStepSelection('mmw-1', 'pir-2'), 'pir-2', 'clicking another step switches selection');
  assert.equal(nextAdaptiveStepSelection('mmw-1', ''), '', 'empty ids are passed through unchanged');
  assert.equal(nextAdaptiveStepSelection(null, 'mmw-1'), 'mmw-1', 'pure and deterministic');
  assert.notEqual(nextAdaptiveStepSelection('mmw-1', 'pir-2'), null);
});

test('F3-09 adaptive step rows are only marked picked when their placement matches the selection (WU-211)', () => {
  assert.equal(adaptiveStepRowClass('mmw-1', 'mmw-1'), 'picked');
  assert.equal(adaptiveStepRowClass('mmw-1', 'pir-2'), undefined);
  assert.equal(adaptiveStepRowClass(null, 'mmw-1'), undefined);
  assert.equal(adaptiveStepRowClass('', 'mmw-1'), undefined);
  assert.notEqual(adaptiveStepRowClass('mmw-1', 'mmw-1'), adaptiveStepRowClass(null, 'mmw-1'));
});
