// F1-06 / R1-B-04 (WU-285, ADR-035): narrow non-grid-aligned privacy strips must not remain exposed after the
// bounded loop re-search, and re-search planning must stay within NFR-P5 budgets (1BR <=10 s, 3BR <=30 s).
// Scenario family proven on Actions to fail on pre-fix planner 8d522fb with violations=['mmwave-fmcw-26→窄条隐私带'].
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import { getTech, unitCostMid } from '@hearth/catalog';
import { buildContext, privacyExposure, type PhysicsContext } from '@hearth/physics';
import {
  benchmarkHome, oneBedroomScene, requirementTemplate, twoBedroomScene, type Plan, type Scene,
} from '@hearth/spec';
import { eligibleTechnologies, plan, type PlanOptions } from '../src/index.ts';
import { generateCandidates } from '../src/candidates.ts';
import { buildWorks, prepare, search, type Prepared } from '../src/search.ts';

const WALL_TECHS = ['mmwave-fmcw', 'thermal-ir', 'tof-depth', 'pir'];

const stripPolygon = (x: number, y: number, w: number, h: number): Array<[number, number]> => [
  [x, y], [x + w, y], [x + w, y + h], [x, y + h],
];

/** Exact selection + single re-search that pre-fix planners performed; used only to locate genuine fixtures. */
const oneRoundPlanIds = (scene: Scene, options: PlanOptions): { afterFirst: string[]; afterSecond: string[] } => {
  const c = scene.constraints;
  const budget = c.budgetCny;
  let techs = eligibleTechnologies(scene);
  techs = techs.filter((t) => (c.allowCameras || t.privacy.intrusion < 4) && (budget === undefined || unitCostMid(t) + t.cost.installCny <= budget));
  const coarse = buildContext(scene, options.coarseCellM ?? 0.5);
  const works = buildWorks(coarse);
  const { candidates } = generateCandidates(scene, coarse, techs);
  const { prepared } = prepare(coarse, candidates, works);
  const limits = { budgetCny: budget, maxSensors: c.maxSensors };
  const fine = buildContext(scene, options.fineCellM ?? 0.25);
  const exposedIds = (chosen: readonly Prepared[]): string[] =>
    chosen.filter((p) => privacyExposure(fine, p.placement, p.tech, p.partner).length > 0).map((p) => p.placement.id);

  const chosen0 = search(prepared, works, limits);
  const exp0 = exposedIds(chosen0);
  const ban1 = new Set(exp0);
  const chosen1 = exp0.length === 0 ? chosen0 : search(prepared.filter((p) => !ban1.has(p.placement.id)), works, limits);
  return { afterFirst: exposedIds(chosen0), afterSecond: exposedIds(chosen1) };
};

const fineExposedPlacements = (fine: PhysicsContext, placements: readonly Plan['placements'][number][]): string[] =>
  placements.flatMap((p) => {
    const tech = getTech(p.techId);
    return tech !== undefined && privacyExposure(fine, p, tech).length > 0 ? [p.id] : [];
  });

const buildCounterexampleCandidates = (): Scene[] => {
  const candidateScenes: Scene[] = [];
  for (const preset of [oneBedroomScene, twoBedroomScene]) {
    const base = preset();
    for (const room of base.rooms) {
      const xs = room.polygon.map((pt) => pt[0]);
      const ys = room.polygon.map((pt) => pt[1]);
      const minX = Math.min(...xs);
      const maxX = Math.max(...xs);
      const minY = Math.min(...ys);
      const maxY = Math.max(...ys);
      // Strip widths sit between two 0.5 m coarse centers while covering a 0.25 m fine center.
      for (const phaseOffset of [0.27, 0.02, 0.32]) {
        for (const yFrac of [0.2, 0.45, 0.65]) {
          const w = 0.11;
          const h = Math.min(1.8, (maxY - minY) * 0.35);
          const startGridX = Math.floor(minX / 0.5) * 0.5 + phaseOffset;
          for (let sx = startGridX; sx + w <= maxX - 0.1; sx += 0.5) {
            if (sx < minX + 0.05) continue;
            const sy = minY + (maxY - minY) * yFrac;
            if (sy + h > maxY - 0.05) continue;
            candidateScenes.push({
              ...base,
              requirements: requirementTemplate(base, 'both'),
              privacyZones: [...base.privacyZones, { id: 'narrow-strip', name: '窄条隐私带', polygon: stripPolygon(sx, sy, w, h), maxIntrusion: 1 }],
              constraints: { ...base.constraints, allowedTechs: WALL_TECHS, allowCameras: true, maxSensors: 12 },
            });
          }
        }
      }
    }
  }
  return candidateScenes;
};

let heavyOneBedroom: Scene | undefined;

test('F1-06 narrow privacy strips surviving a single re-search leave zero violations after loop re-search (R1-B-04)', () => {
  const options: PlanOptions = { coarseCellM: 0.5, fineCellM: 0.25 };
  const candidateScenes = buildCounterexampleCandidates();
  const stride = Math.max(1, Math.floor(candidateScenes.length / 64));
  const sampled = candidateScenes.filter((_, i) => i % stride === 0).slice(0, 64);
  const found: Scene[] = [];
  for (const scene of sampled) {
    const sim = oneRoundPlanIds(scene, options);
    if (sim.afterFirst.length > 0 && sim.afterSecond.length > 0) found.push(scene);
    if (found.length >= 3) break;
  }

  assert.ok(found.length >= 1, 'expected at least one genuine coarse/fine mismatch surviving a single re-search');
  heavyOneBedroom = found[0];
  for (const [index, scene] of found.entries()) {
    const { plan: result } = plan(scene, options);
    const fine = buildContext(scene, options.fineCellM ?? 0.25);
    const stillExposed = fineExposedPlacements(fine, result.placements);
    assert.deepEqual(result.privacy.violations, [], `case ${index}: reported violations ${result.privacy.violations.join(';')}`);
    assert.deepEqual(stillExposed, [], `case ${index}: placements still see a narrow privacy strip`);
    assert.ok(!result.warnings.some((w) => w.includes('探测范围进入')), result.warnings.join(' | '));
  }
});

test('F1-06 re-search planning stays within NFR-P5 time budgets: 1BR <=10 s under re-search stress, 3BR <=30 s', (t) => {
  assert.ok(heavyOneBedroom !== undefined, 'previous test produced a heavy re-search one-bedroom scene');
  const oneBedroom = heavyOneBedroom;
  const oneOptions: PlanOptions = { coarseCellM: 0.5, fineCellM: 0.25 };
  const t0 = performance.now();
  const onePlan = plan(oneBedroom, oneOptions).plan;
  const oneWallMs = performance.now() - t0;
  t.diagnostic(`NFR-P5 1BR narrow-strip re-search: wall=${oneWallMs.toFixed(0)}ms plan.elapsedMs=${onePlan.elapsedMs}ms placements=${onePlan.placements.length}`);
  assert.ok(oneWallMs < 10_000, `NFR-P5 单居规划耗时须 ≤ 10 s，实测墙钟 ${oneWallMs.toFixed(0)} ms`);
  assert.ok(onePlan.elapsedMs < 10_000, `NFR-P5 单居规划耗时须 ≤ 10 s，实测 plan.elapsedMs ${onePlan.elapsedMs} ms`);
  assert.deepEqual(onePlan.privacy.violations, []);

  const h5 = benchmarkHome('H5');
  const scene: Scene = { ...h5, requirements: requirementTemplate(h5, 'both') };
  const t1 = performance.now();
  const threePlan = plan(scene, { seed: 1 }).plan;
  const threeWallMs = performance.now() - t1;
  t.diagnostic(`NFR-P5 3BR benchmark H5 (剪力墙三居): wall=${threeWallMs.toFixed(0)}ms plan.elapsedMs=${threePlan.elapsedMs}ms placements=${threePlan.placements.length}`);
  assert.ok(threeWallMs < 30_000, `NFR-P5 三居规划耗时须 ≤ 30 s，实测墙钟 ${threeWallMs.toFixed(0)} ms`);
  assert.ok(threePlan.elapsedMs < 30_000, `NFR-P5 三居规划耗时须 ≤ 30 s，实测 plan.elapsedMs ${threePlan.elapsedMs} ms`);
});
