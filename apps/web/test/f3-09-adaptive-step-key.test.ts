// F3-09 adaptive report keyboard step navigation (WU-221): only plain left/right arrows map to a step
// direction; other keys and Alt/Ctrl/Meta chords are ignored, then composed with the step helper.
import assert from 'node:assert/strict';
import test from 'node:test';
import { adaptiveStepKeyDirection, stepAdaptiveStepSelection } from '../src/planner/adaptive.ts';

const IDS = ['p1', 'p2', 'p3'] as const;
const move = (selected: string | null, key: string, modifiers: { altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean } = {}): string | null => {
  const direction = adaptiveStepKeyDirection(key, modifiers);
  return direction === null ? selected : stepAdaptiveStepSelection(selected, IDS, direction);
};

test('F3-09 adaptive step key mapping handles plain arrows only and ignores modifier chords (WU-221)', () => {
  assert.equal(adaptiveStepKeyDirection('ArrowLeft'), -1);
  assert.equal(adaptiveStepKeyDirection('ArrowRight'), 1);
  assert.equal(adaptiveStepKeyDirection('ArrowLeft', {}), -1);
  assert.equal(adaptiveStepKeyDirection('ArrowUp'), null);
  assert.equal(adaptiveStepKeyDirection('ArrowDown'), null);
  assert.equal(adaptiveStepKeyDirection('Enter'), null);
  assert.equal(adaptiveStepKeyDirection('a'), null);
  assert.equal(adaptiveStepKeyDirection(''), null);
  assert.equal(adaptiveStepKeyDirection('ArrowLeft', { altKey: true }), null);
  assert.equal(adaptiveStepKeyDirection('ArrowLeft', { ctrlKey: true }), null);
  assert.equal(adaptiveStepKeyDirection('ArrowRight', { metaKey: true }), null);
  assert.equal(adaptiveStepKeyDirection('ArrowRight'), 1, 'deterministic');
});

test('F3-09 adaptive step keys compose with step selection and clamping (WU-221)', () => {
  assert.equal(move('p2', 'ArrowRight'), 'p3');
  assert.equal(move('p2', 'ArrowLeft'), 'p1');
  assert.equal(move('p1', 'ArrowLeft'), 'p1', 'left arrow clamps at the first step');
  assert.equal(move('p3', 'ArrowRight'), 'p3', 'right arrow clamps at the last step');
  assert.equal(move(null, 'ArrowRight'), 'p1');
  assert.equal(move(null, 'ArrowLeft'), 'p3');
  assert.equal(move('p2', 'Enter'), 'p2', 'non-arrow keys leave selection unchanged');
  assert.equal(move('p2', 'ArrowRight', { ctrlKey: true }), 'p2', 'modifier chords leave selection unchanged');
});
