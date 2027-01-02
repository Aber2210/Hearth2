// @hearth/planner — choose sensing technologies and their positions for one home (F2, F3).
// Public entry: other packages import from '@hearth/planner' only.
import {
  applyCalibration, availableTechs, unitCostMid,
  type CalibrationRecord, type CoverageModel, type Modality, type TechType,
} from '@hearth/catalog';
import {
  buildContext, fuseLevels, levelMap, privacyExposure, sensorField, type PhysicsContext,
} from '@hearth/physics';
import {
  Plan, CAPABILITIES,
  type BomLine, type Capability, type Requirement, type RequirementScore, type Scene,
} from '@hearth/spec';
import { generateCandidates } from './candidates.ts';
import { buildWorks, cellsFor, credit, prepare, search, type Prepared } from './search.ts';

export type { Candidate, CandidatePlacement } from './candidates.ts';
export { inNoInstallZone, pointInClosedPolygon } from './candidates.ts';

export interface PlanOptions {
  /** Grid used while searching; coarser is faster. */
  coarseCellM?: number;
  /** Grid used for the reported coverage and scores. */
  fineCellM?: number;
  /** Reserved for a randomised search; the greedy search is deterministic anyway. */
  seed?: number;
  /** Scale all sensing ranges for sensitivity analysis (F16-05); 1 = catalog values. */
  rangeScale?: number;
  /** Field calibration record (F2-07) applied to technology parameters before planning. */
  calibration?: CalibrationRecord;
}

function scaleCoverage(coverage: CoverageModel, scale: number): CoverageModel {
  switch (coverage.type) {
    case 'cone':
    case 'ceiling':
    case 'radial':
    case 'anchor':
    case 'structural':
      return { ...coverage, nominalRangeM: coverage.nominalRangeM * scale, maxRangeM: coverage.maxRangeM * scale };
    case 'link':
      return { ...coverage, maxLinkM: coverage.maxLinkM * scale };
    default:
      return coverage;
  }
}

export interface PlanResult {
  plan: Plan;
  /** Candidates that were generated. */
  generated: number;
  /** Candidates that could serve at least one requirement. */
  considered: number;
}

const CAPABILITY_LABEL: Record<Capability, string> = {
  presence: '存在', intrusion: '入侵', localization: '定位', tracking: '跟踪', counting: '计数',
  identification: '身份', posture: '姿态', breathing: '呼吸', heartRate: '心率', fall: '跌倒', gait: '步态',
};

const MODALITY_LABEL: Record<Modality, string> = {
  rf: '射频', optical: '光学', acoustic: '声学', mechanical: '力学', electrical: '电场', structural: '结构',
};

const pct = (v: number) => `${Math.round(v * 100)}%`;

export interface Settled {
  coverage: Map<Capability, Float32Array>;
  scores: Array<{ score: RequirementScore; satisfaction: number; modalities: Modality[] }>;
  /** Chosen sensors that can still see into a privacy zone on the reporting grid, with the zones they reach. */
  exposure: Array<{ placementId: string; zoneIds: string[] }>;
}

/** Compute the chosen sensors on the reporting grid: fused coverage per capability and a score per requirement. */
export function settle(ctx: PhysicsContext, scene: Scene, chosen: Prepared[]): Settled {
  const n = ctx.grid.cols * ctx.grid.rows;
  const fields = chosen.map((c) => ({ c, field: sensorField(ctx, c.placement, c.tech, c.partner) }));
  const coverage = new Map<Capability, Float32Array>();
  for (const cap of CAPABILITIES) {
    const out = new Float32Array(n);
    let any = false;
    for (const f of fields) {
      if ((f.c.tech.caps[cap] ?? 0) === 0) continue;
      fuseLevels(out, levelMap(f.field, f.c.tech, cap));
      any = true;
    }
    if (any) coverage.set(cap, out);
  }
  const scores = scene.requirements.map((req) => {
    const cells = cellsFor(ctx, scene, req);
    const fusedMap = coverage.get(req.capability);
    let met = 0;
    let satisfaction = 0;
    for (const i of cells) {
      const l = fusedMap?.[i] ?? 0;
      if (l >= req.minLevel) met++;
      satisfaction += credit(l, req.minLevel);
    }
    const sensors: string[] = [];
    const modalities = new Set<Modality>();
    for (const f of fields) {
      if ((f.c.tech.caps[req.capability] ?? 0) === 0) continue;
      const map = levelMap(f.field, f.c.tech, req.capability);
      let best = 0;
      for (const i of cells) best = Math.max(best, map[i] ?? 0);
      if (best >= req.minLevel * 0.5) {
        sensors.push(f.c.placement.id);
        modalities.add(f.c.tech.modality);
      }
    }
    const count = cells.length;
    return {
      score: {
        requirementId: req.id,
        ratio: count === 0 ? 0 : met / count,
        meanLevel: count === 0 ? 0 : (satisfaction / count) * req.minLevel,
        sensors,
      },
      satisfaction: count === 0 ? 0 : satisfaction / count,
      modalities: [...modalities],
    };
  });
  const exposure = chosen.flatMap((c) => {
    const zoneIds = privacyExposure(ctx, c.placement, c.tech, c.partner);
    return zoneIds.length === 0 ? [] : [{ placementId: c.placement.id, zoneIds }];
  });
  return { coverage, scores: scores.flatMap((s) => (s ? [s] : [])), exposure };
}

function describeRequirement(scene: Scene, req: Requirement): string {
  const zone = scene.rooms.find((r) => r.id === req.zoneId)?.name ?? scene.privacyZones.find((z) => z.id === req.zoneId)?.name ?? '全屋';
  return `${zone}·${CAPABILITY_LABEL[req.capability]}`;
}

const zoneName = (scene: Scene, id: string) => scene.privacyZones.find((z) => z.id === id)?.name ?? id;

/** Plan a home: which technologies, where, at what cost, and how well each monitoring need is met. */
export function plan(scene: Scene, options: PlanOptions = {}): PlanResult {
  const started = performance.now();
  const warnings: string[] = [];
  const rangeScale = options.rangeScale ?? 1;
  if (!Number.isFinite(rangeScale) || rangeScale <= 0) throw new Error('rangeScale 必须是大于 0 的有限数');
  const c = scene.constraints;
  const budget = c.budgetCny;

  let techs: TechType[] = availableTechs({ includeResearch: c.includeResearch }).filter(
    (t) => !c.forbiddenTechs.includes(t.id) && (c.allowedTechs === undefined || c.allowedTechs.includes(t.id)),
  );
  // Cameras and other highly intrusive sensors (level 4–5, the v8 consent threshold) stay out until the household opts in.
  const needsConsent = (t: TechType) => t.privacy.intrusion >= 4;
  if (!c.allowCameras && techs.some(needsConsent)) {
    techs = techs.filter((t) => !needsConsent(t));
    warnings.push('已排除摄像头等高侵入技术（侵入等级 ≥ 4）；如在公共区域启用，请在约束中打开「允许摄像头」。');
  }
  // A technology that costs more than the whole budget can never be chosen.
  techs = techs.filter((t) => budget === undefined || unitCostMid(t) + t.cost.installCny <= budget);
  if (options.calibration !== undefined) techs = applyCalibration(techs, options.calibration);
  if (rangeScale !== 1) techs = techs.map((t) => ({ ...t, coverage: scaleCoverage(t.coverage, rangeScale) }));

  const coarse = buildContext(scene, options.coarseCellM ?? 0.5);
  const works = buildWorks(coarse);
  if (works.length < scene.requirements.length) warnings.push('部分监护需求指向的区域没有可评估的格子，已忽略。');

  const { candidates, warnings: generated } = generateCandidates(scene, coarse, techs);
  warnings.push(...new Set(generated));
  const { prepared, exposed } = prepare(coarse, candidates, works);
  if (exposed > 0) {
    warnings.push(`${exposed} 个候选位能探测到隐私区内（超出该区域的侵入上限），已不参与选型；即使安装，系统也会丢弃这些区域的数据。`);
  }
  const limits = { budgetCny: budget, maxSensors: c.maxSensors };
  let chosen = search(prepared, works, limits);
  const fine = buildContext(scene, options.fineCellM ?? 0.25);
  let settled = settle(fine, scene, chosen);
  // A sensor can pass on the coarse grid and reach one cell too far on the fine one: drop it and search again.
  // Every round removes at least one candidate, so three more rounds bound the work. Whatever still reaches a
  // private zone after that leaves the plan: the privacy ceiling is a hard constraint, not a warning.
  const reaching = new Set<string>();
  for (let round = 0; settled.exposure.length > 0 && round < 3; round++) {
    for (const x of settled.exposure) reaching.add(x.placementId);
    chosen = search(prepared.filter((c) => !reaching.has(c.placement.id)), works, limits);
    settled = settle(fine, scene, chosen);
  }
  if (settled.exposure.length > 0) {
    const residual = settled.exposure.length;
    for (const x of settled.exposure) reaching.add(x.placementId);
    chosen = chosen.filter((c) => !reaching.has(c.placement.id));
    settled = settle(fine, scene, chosen);
    warnings.push(`${residual} 个点位在精细网格上仍能探测到隐私区，已从方案中剔除（隐私上限是硬约束）；可调整隐私上限或更换技术后重新规划。`);
  }
  if (chosen.length === 0) {
    warnings.push('在当前预算、隐私与约束下，没有任何传感器组合能改善监护需求。可提高预算、放宽隐私上限或减少禁用的技术。');
  }

  const { coverage, scores, exposure } = settled;
  for (const x of exposure) {
    const names = x.zoneIds.map((id) => zoneName(scene, id)).join('、');
    warnings.push(`${x.placementId} 的探测范围进入${names}，超出该区域的隐私上限；系统会丢弃该区域的数据，安装时建议调整朝向或移位。`);
  }
  scene.requirements.forEach((req, i) => {
    const s = scores[i];
    if (!s) return;
    if (s.score.ratio < 0.6) {
      warnings.push(`「${describeRequirement(scene, req)}」只有 ${pct(s.score.ratio)} 的区域达到 ${req.minLevel} 级。`);
    } else if ((req.capability === 'fall' || req.capability === 'intrusion') && s.modalities.length === 1) {
      // Lesson from the v8 workbench: one physical modality always leaves a blind spot.
      const extra = req.capability === 'fall' ? '床边压垫等力学模态' : '门窗磁或压垫';
      warnings.push(`「${describeRequirement(scene, req)}」只由${MODALITY_LABEL[s.modalities[0] ?? 'rf']}一种物理模态覆盖，存在波束盲区；建议补充${extra}。`);
    }
  });

  // Mats are priced by area: their line quotes the price per square metre and carries the total area.
  const bom = new Map<string, BomLine>();
  const hardware = new Map<string, number>();
  for (const k of chosen) {
    const line = bom.get(k.tech.id) ?? { techId: k.tech.id, qty: 0, unitCostCny: 0, installCny: 0 };
    const region = k.placement.region;
    line.qty += 1;
    line.installCny += k.tech.cost.installCny;
    hardware.set(k.tech.id, (hardware.get(k.tech.id) ?? 0) + k.costCny - k.tech.cost.installCny);
    if (k.tech.cost.perM2 && region) line.areaM2 = (line.areaM2 ?? 0) + region[2] * region[3];
    bom.set(k.tech.id, line);
  }
  for (const [id, line] of bom) {
    line.unitCostCny = (hardware.get(id) ?? 0) / (line.areaM2 ?? line.qty);
  }
  const totalCostCny = chosen.reduce((s, k) => s + k.costCny, 0);
  const totalWeight = scene.requirements.reduce((s, r) => s + r.weight, 0);
  const overallScore = totalWeight === 0 ? 0 : scores.reduce((s, x, i) => s + (scene.requirements[i]?.weight ?? 0) * (x?.satisfaction ?? 0), 0) / totalWeight;
  const unmet = scores.some((s) => s !== undefined && s.score.ratio < 0.6);
  if (unmet && budget !== undefined && totalCostCny > budget * 0.9) {
    warnings.push('预算已用去九成以上，仍有需求未达标；提高预算档位或调低部分需求的等级。');
  }

  const result = Plan.parse({
    schemaVersion: 1,
    sceneId: scene.id,
    seed: options.seed ?? 0,
    placements: chosen.map((k) => k.placement),
    bom: [...bom.values()],
    totalCostCny,
    requirements: scores.flatMap((s) => (s ? [s.score] : [])),
    overallScore,
    privacy: {
      meanIntrusion: chosen.length === 0 ? 0 : chosen.reduce((s, k) => s + k.tech.privacy.intrusion, 0) / chosen.length,
      violations: exposure.map((x) => `${x.placementId}→${x.zoneIds.map((id) => zoneName(scene, id)).join('、')}`),
    },
    modalityDiversity: new Set(chosen.map((k) => k.tech.modality)).size,
    warnings,
    coverage: [...coverage].map(([capability, values]) => ({
      capability,
      cellM: fine.grid.cellM,
      cols: fine.grid.cols,
      rows: fine.grid.rows,
      values: Array.from(values),
    })),
    ...(options.calibration === undefined ? {} : { calibrationVersion: options.calibration.version }),
    elapsedMs: Math.round(performance.now() - started),
  });
  return { plan: result, generated: candidates.length, considered: prepared.length };
}

/** Technologies a plan for this home may draw on, after its own constraints. */
export function eligibleTechnologies(scene: Scene): TechType[] {
  const c = scene.constraints;
  return availableTechs({ includeResearch: c.includeResearch }).filter(
    (t) => !c.forbiddenTechs.includes(t.id) && (c.allowedTechs === undefined || c.allowedTechs.includes(t.id)),
  );
}

export { CAPABILITY_LABEL, MODALITY_LABEL };

export * from './taxonomy.ts';
export * from './families.ts';
export * from './camera-model.ts';
export * from './through-wall.ts';
export * from './fusion-model.ts';
export * from './argument.ts';
export * from './deployment.ts';
export * from './adversary.ts';
export * from './runtime.ts';
export * from './runtimeSnapshot.ts';
export * from './adaptive3d.ts';
