// F14-01: the hour-long rehearsal scripts really drive the simulator into their own alert; thresholds are
// compressed for speed here, while the scripts themselves run long enough for the default thresholds.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createFusion, type AnomalyEvent, type FusionThresholds } from '@hearth/fusion';
import { createSimulation } from '@hearth/sim';
import { drillById } from '@hearth/spec';
import { demoScene, handPlan } from './drills.ts';

const scene = demoScene();

interface Case {
  id: string;
  alert: AnomalyEvent['type'];
  severity: AnomalyEvent['severity'];
  thresholds: Partial<FusionThresholds>;
  maxS: number;
}

const cases: Case[] = [
  { id: 'in-bed-too-long', alert: 'in-bed-too-long', severity: 'info', thresholds: { inBedS: 8 }, maxS: 45 },
  { id: 'toilet-timeout-bathroom', alert: 'toilet-timeout', severity: 'warning', thresholds: { toiletS: 8 }, maxS: 60 },
  { id: 'night-out-of-bed', alert: 'night-out-of-bed', severity: 'warning', thresholds: { outOfBedS: 8 }, maxS: 60 },
  { id: 'immobility-living-room', alert: 'immobility', severity: 'info', thresholds: { immobilityS: 8 }, maxS: 45 },
];

test('F14-01 each new rehearsal script drives one person into its own alert and nothing else', () => {
  for (const c of cases) {
    const drill = drillById(c.id);
    assert.ok(drill, `drill ${c.id} exists`);
    const plan = handPlan(scene);
    const sim = createSimulation(scene, plan, drill.scenario, 1, { loop: false });
    const fusion = createFusion(scene, plan, { mode: drill.scenario.mode, thresholds: c.thresholds });
    const raised: AnomalyEvent[] = [];
    let t = 0;
    while (!sim.finished && t < c.maxS) {
      const f = sim.step();
      t = f.t;
      raised.push(...fusion.step(f.detections, f.t).anomalies.filter((e) => e.phase === 'raised'));
      if (raised.some((e) => e.type === c.alert)) break;
    }
    assert.deepEqual(raised.map((e) => e.type), [c.alert], `${c.id} raised only ${c.alert} (at ${t} s)`);
    assert.equal(raised[0]?.severity, c.severity, c.id);
    assert.ok(t < c.maxS, `${c.id} reached its alert within ${c.maxS} s of simulated time`);
  }
});
