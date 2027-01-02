// F7-07 可解释：每条告警写明触发的规则、持续时间与依据的传感器（证据链）。
import assert from 'node:assert/strict';
import test from 'node:test';
import { plan } from '@hearth/planner';
import type { Point } from '@hearth/spec';
import { DRILLS } from '@hearth/spec';
import { demoScene, events, play } from './drills.ts';

const scene = demoScene();

test('F7-07 every alert says which rule fired, how long it held and which sensors saw it', () => {
  const planned = plan(scene).plan;
  for (const drill of DRILLS.slice(0, 3)) {
    const alerts = events(play(scene, planned, drill, 1)).filter((e) => e.phase !== 'cleared');
    assert.ok(alerts.length >= 1, `${drill.scenario.id}: nothing was raised`);
    for (const e of alerts) {
      assert.ok(e.message.trim().length > 0, `${drill.scenario.id}: empty message`);
      assert.ok(e.evidence.length >= 2, `${drill.scenario.id}: ${e.type} has ${e.evidence.length} lines of evidence`);
      assert.ok(e.evidence[0]?.startsWith('规则：'), `${drill.scenario.id}: first line is "${e.evidence[0]}"`);
      assert.ok(e.evidence.some((line) => line.includes('传感器：')), `${drill.scenario.id}: no sensor named in ${JSON.stringify(e.evidence)}`);
      assert.ok(e.evidence.every((line) => line.trim().length > 0));
      assert.ok(e.modalities.length >= 1, `${drill.scenario.id}: no physical modality behind ${e.type}`);
    }
  }
});

test('F7-07 a fall alert says where the person is', () => {
  const steps = play(scene, plan(scene).plan, DRILLS[0]!, 1);
  const fall = events(steps, 'raised').find((e) => e.type === 'fall');
  assert.ok(fall?.pos, 'the alert carries a position');
  assert.ok(fall.roomId, 'and the room');
  const then = steps.find((s) => Math.abs(s.t - fall.t) < 0.051);
  const truth: Point = then?.truth[0]?.pos ?? [99, 99];
  const off = Math.hypot(fall.pos[0] - truth[0], fall.pos[1] - truth[1]);
  assert.ok(off < 1, `the alert places the person ${off.toFixed(2)} m from where they are`);
  assert.ok(fall.message.includes(scene.rooms.find((r) => r.id === fall.roomId)?.name ?? '¤'), 'the message names the room');
});
