// F3-09 adaptive report previous/next step buttons (WU-217): move the canvas selection through the
// greedy steps with clamping at both ends and predictable starts from no/non-step selection.
import assert from 'node:assert/strict';
import test from 'node:test';
import { stepAdaptiveStepSelection } from '../src/planner/adaptive.ts';

const IDS = ['p1', 'p2', 'p3'] as const;

test('F3-09 adaptive step navigation moves to neighbouring placements and clamps at both ends (WU-217)', () => {
  assert.equal(stepAdaptiveStepSelection('p2', IDS, -1), 'p1');
  assert.equal(stepAdaptiveStepSelection('p2', IDS, 1), 'p3');
  assert.equal(stepAdaptiveStepSelection('p1', IDS, -1), 'p1', 'previous clamps at the first step');
  assert.equal(stepAdaptiveStepSelection('p3', IDS, 1), 'p3', 'next clamps at the last step');
  assert.equal(stepAdaptiveStepSelection('p1', IDS, 1), 'p2');
  assert.equal(stepAdaptiveStepSelection('p2', ['p2'], -1), 'p2');
  assert.equal(stepAdaptiveStepSelection('p2', ['p2'], 1), 'p2');
  assert.equal(stepAdaptiveStepSelection('p2', IDS, 1), 'p3', 'deterministic');
});

test('F3-09 adaptive step navigation starts from the ends when nothing or a non-step is selected (WU-217)', () => {
  assert.equal(stepAdaptiveStepSelection(null, IDS, 1), 'p1');
  assert.equal(stepAdaptiveStepSelection(null, IDS, -1), 'p3');
  assert.equal(stepAdaptiveStepSelection('heat', IDS, 1), 'p1', 'non-step selection jumps to first on next');
  assert.equal(stepAdaptiveStepSelection('heat', IDS, -1), 'p3', 'non-step selection jumps to last on previous');
  assert.equal(stepAdaptiveStepSelection('other', [], 1), null);
  assert.equal(stepAdaptiveStepSelection(null, [], -1), null);
  assert.equal(stepAdaptiveStepSelection('', ['', 'p2'], 1), 'p2');
  assert.equal(stepAdaptiveStepSelection(null, IDS, 1), 'p1', 'deterministic');
});
