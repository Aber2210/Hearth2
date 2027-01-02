// F1-04: timed opening and interference events drive the simulation deterministically.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSimulation } from '@hearth/sim';
import {
  Plan, Scenario, Scene, applyScenarioEvent, oneBedroomScene, validateScenarioEvents,
  type Plan as PlanType, type ScenarioEvent,
} from '@hearth/spec';

const scene = oneBedroomScene();
const plan: PlanType = Plan.parse({
  schemaVersion: 1, sceneId: scene.id, seed: 0, totalCostCny: 0, overallScore: 0,
  privacy: { meanIntrusion: 2, violations: [] }, modalityDiversity: 0, elapsedMs: 0,
  placements: [], bom: [], requirements: [], warnings: [], coverage: [],
});

const scenario = (events: ScenarioEvent[]): Scenario => Scenario.parse({
  schemaVersion: 1,
  id: 'events-test',
  name: '事件测试',
  description: '空场景，仅验证事件调度',
  mode: 'care',
  durationS: 2,
  actors: [{ id: 'p1', name: '甲', color: '#fff', start: [2, 2], startPosture: 'standing', segments: [] }],
  events,
});

test('F1-04 applyScenarioEvent updates a door state and an interference strength; unknown ids throw', () => {
  const copy = Scene.parse(JSON.parse(JSON.stringify(oneBedroomScene())) as unknown);
  applyScenarioEvent(copy, { atS: 0, kind: 'opening', openingId: 'door-bathroom', state: 'open' });
  assert.equal(copy.walls.find((w) => w.opening?.id === 'door-bathroom')?.opening?.state, 'open');
  applyScenarioEvent(copy, { atS: 0, kind: 'interference', interferenceId: 'it-tv', strength: 0 });
  assert.equal(copy.interference.find((x) => x.id === 'it-tv')?.strength, 0);
  assert.throws(() => applyScenarioEvent(copy, { atS: 0, kind: 'opening', openingId: 'nope', state: 'open' }), /unknown opening/);
  assert.throws(() => applyScenarioEvent(copy, { atS: 0, kind: 'interference', interferenceId: 'nope', strength: 0.5 }), /unknown interference/);
});

test('F1-04 the simulation applies events at their time, keeps base scene intact, and replays identically', () => {
  const scn = scenario([
    { atS: 0.5, kind: 'opening', openingId: 'door-bathroom', state: 'open' },
    { atS: 1.0, kind: 'interference', interferenceId: 'it-tv', strength: 0.1 },
  ]);
  assert.doesNotThrow(() => validateScenarioEvents(scene, scn.events));
  assert.throws(() => validateScenarioEvents(scene, [{ atS: 0, kind: 'opening', openingId: 'missing', state: 'open' }]), /unknown opening/);

  const run = () => {
    const sim = createSimulation(scene, plan, scn, 9, { loop: false });
    const frames = [];
    while (!sim.finished) frames.push(sim.step());
    return { frames, sim };
  };
  const a = run();
  const b = run();
  assert.deepEqual(a.frames.map((f) => f.t), b.frames.map((f) => f.t));
  const { sim } = a;
  assert.equal(sim.scene.walls.find((w) => w.opening?.id === 'door-bathroom')?.opening?.state, 'open');
  assert.equal(sim.context.walls.find((w) => w.opening?.id === 'door-bathroom')?.opening?.state, 'open');
  assert.equal(sim.context.interference.find((x) => x.id === 'it-tv')?.strength, 0.1);
  assert.equal(scene.walls.find((w) => w.opening?.id === 'door-bathroom')?.opening?.state, 'closed', 'base scene is untouched');
  assert.equal(scene.interference.find((x) => x.id === 'it-tv')?.strength, 0.5, 'base scene is untouched');
  // Before the first event (t=0.1) the bathroom door is still closed.
  const early = createSimulation(scene, plan, scn, 9, { loop: false });
  early.step();
  assert.equal(early.scene.walls.find((w) => w.opening?.id === 'door-bathroom')?.opening?.state, 'closed');
});