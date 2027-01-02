// Web-side helpers for the 3D adaptive deployment result (F3-09 / WU-151): a one-line summary of the voxel
// model and a lossless-enough conversion to the ordinary Plan the live simulation can adopt offline.
import { getTech } from '@hearth/catalog';
import type { Adaptive3DOptions, Adaptive3DResult } from '@hearth/planner';
import { Capability, Placement, Plan, type BomLine, type Plan as PlanType, type Rect, type Scene } from '@hearth/spec';
import { cny } from '../lib/text.ts';

/** Summary of the voxel model and candidate funnel behind an adaptive result. */
export const describeAdaptiveVolume = (result: Adaptive3DResult): string => {
  const v = result.volume;
  return `体素 ${v.cols}×${v.rows}×${v.layers}（${v.cellM} 米，共 ${v.totalVoxels} 格：墙 ${v.wallVoxels} / 家具 ${v.furnitureVoxels} / 空气 ${v.airVoxels}，层高 ${v.heightM.toFixed(1)} 米）；生成 ${result.generated} 个候选、评估 ${result.considered} 个、排除隐私越界 ${result.excludedExposure} 个，用时 ${result.elapsedMs} 毫秒`;
};

/**
 * Convert an adaptive 3D deployment result into a regular `Plan` (validated by the schema) so the planner
 * report, adoption and live simulation can consume it. BOM grouping mirrors `plan()`; requirement meanLevel
 * is the 3D satisfaction scaled by the requirement's level, and 2D coverage maps are left empty.
 */
export function adaptiveResultToPlan(scene: Scene, result: Adaptive3DResult): PlanType {
  const lines = new Map<string, { line: BomLine; hardware: number }>();
  for (const placement of result.placements) {
    const tech = getTech(placement.techId);
    if (!tech) continue;
    const entry = lines.get(tech.id) ?? {
      line: { techId: tech.id, qty: 0, unitCostCny: 0, installCny: 0 },
      hardware: 0,
    };
    entry.line.qty += 1;
    entry.line.installCny += tech.cost.installCny;
    entry.hardware += Math.max(0, placement.costCny - tech.cost.installCny);
    if (tech.cost.perM2 && placement.region) {
      entry.line.areaM2 = (entry.line.areaM2 ?? 0) + placement.region[2] * placement.region[3];
    }
    lines.set(tech.id, entry);
  }
  const bom: BomLine[] = [...lines.values()].map(({ line, hardware }) => ({
    ...line,
    unitCostCny: hardware / (line.areaM2 ?? Math.max(1, line.qty)),
  }));

  const needs = new Map(scene.requirements.map((req) => [req.id, req] as const));
  const requirements = result.requirements.map((item) => {
    const need = needs.get(item.requirementId);
    const minLevel = need?.minLevel ?? 1;
    const sensors = result.placements
      .filter((placement) => (getTech(placement.techId)?.caps[item.capability] ?? 0) > 0)
      .map((placement) => placement.id);
    return {
      requirementId: item.requirementId,
      ratio: item.ratio,
      meanLevel: item.satisfaction * minLevel,
      sensors,
    };
  });

  const modalities = new Set<string>();
  let intrusionSum = 0;
  let known = 0;
  for (const placement of result.placements) {
    const tech = getTech(placement.techId);
    if (!tech) continue;
    modalities.add(tech.modality);
    intrusionSum += tech.privacy.intrusion;
    known += 1;
  }

  return Plan.parse({
    schemaVersion: 1,
    sceneId: scene.id,
    seed: 0,
    placements: result.placements.map((placement) => ({
      ...placement,
      pos: [placement.pos[0], placement.pos[1]] as [number, number],
      ...(placement.region === undefined ? {} : { region: [...placement.region] as Rect }),
      params: { ...placement.params },
    })),
    bom,
    totalCostCny: result.totalCostCny,
    requirements,
    overallScore: result.objective,
    privacy: { meanIntrusion: known === 0 ? 0 : intrusionSum / known, violations: [] },
    modalityDiversity: modalities.size,
    warnings: [...result.warnings],
    coverage: [],
    elapsedMs: result.elapsedMs,
  });
}

/** Planner form fields for one 3D adaptive run (WU-155); empty strings keep the scene defaults. */
export interface AdaptiveAsk {
  cellM: number;
  budgetCny: string;
  maxSensors: string;
  minGain: number;
}

export const DEFAULT_ADAPTIVE_ASK: AdaptiveAsk = { cellM: 0.25, budgetCny: '', maxSensors: '', minGain: 0.004 };
export const ADAPTIVE_CELL_OPTIONS = [0.25, 0.5] as const;
export const ADAPTIVE_MIN_GAIN_OPTIONS = [0.004, 0.01, 0.02] as const;

export type AdaptiveAskParse =
  | { ok: true; options: Adaptive3DOptions }
  | { ok: false; error: string };

/** Validate form fields and build the worker options passed to `planAdaptive3D`. */
export function parseAdaptiveAsk(ask: AdaptiveAsk): AdaptiveAskParse {
  if (!Number.isFinite(ask.cellM) || ask.cellM < 0.1 || ask.cellM > 2) {
    return { ok: false, error: '体素网格需在 0.1–2 米之间' };
  }
  if (!Number.isFinite(ask.minGain) || ask.minGain < 0 || ask.minGain > 1) {
    return { ok: false, error: '最小增益需在 0–1 之间' };
  }
  const options: Adaptive3DOptions = { cellM: ask.cellM, minGain: ask.minGain };
  const budgetText = ask.budgetCny.trim();
  if (budgetText !== '') {
    if (!/^\d+$/.test(budgetText) || Number(budgetText) > 10_000_000) {
      return { ok: false, error: '预算需为 0–10000000 的整数（元）' };
    }
    options.budgetCny = Number(budgetText);
  }
  const maxText = ask.maxSensors.trim();
  if (maxText !== '') {
    if (!/^\d+$/.test(maxText) || Number(maxText) < 1 || Number(maxText) > 64) {
      return { ok: false, error: '设备上限需为 1–64 的整数（留空沿用方案）' };
    }
    options.maxSensors = Number(maxText);
  }
  return { ok: true, options };
}

/** One-line Chinese summary of the parameters used for a 3D adaptive run. */
export function describeAdaptiveOptions(options: Adaptive3DOptions): string {
  const budget = options.budgetCny === undefined ? '沿用方案' : cny(options.budgetCny);
  const max = options.maxSensors === undefined ? '沿用方案' : `${options.maxSensors} 台`;
  return `参数：体素 ${(options.cellM ?? 0.25).toFixed(2)} 米 · 预算 ${budget} · 设备上限 ${max} · 最小增益 ${options.minGain ?? 0.004}`;
}

/** Exportable 3D adaptive result: options used, raw engine result and its schema-valid Plan projection. */
export function serializeAdaptiveResult(scene: Scene, result: Adaptive3DResult, options?: Adaptive3DOptions): string {
  const plan = adaptiveResultToPlan(scene, result);
  return JSON.stringify({
    schemaVersion: 1,
    sceneId: scene.id,
    ...(options === undefined ? {} : { options }),
    result,
    plan,
  }, null, 2);
}

/** Character limit for imported adaptive result JSON; exported results are a few kilobytes. (WU-202) */
export const ADAPTIVE_IMPORT_MAX_CHARS = 2_000_000;
const ADAPTIVE_IMPORT_MAX_ITEMS = 256;

export type AdaptiveResultParse =
  | { ok: true; result: Adaptive3DResult; options?: Adaptive3DOptions }
  | { ok: false; error: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const finiteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

function importedOptions(raw: unknown): { ok: true; options: Adaptive3DOptions } | { ok: false; error: string } {
  if (!isRecord(raw)) return { ok: false, error: '结果文件中的参数不合法' };
  const options: Adaptive3DOptions = {};
  const cellM = raw.cellM;
  if (cellM !== undefined) {
    if (!finiteNumber(cellM) || cellM < 0.1 || cellM > 2) {
      return { ok: false, error: '结果文件中的参数不合法（体素网格需在 0.1–2 米之间）' };
    }
    options.cellM = cellM;
  }
  const budgetCny = raw.budgetCny;
  if (budgetCny !== undefined) {
    if (!finiteNumber(budgetCny) || !Number.isInteger(budgetCny) || budgetCny < 0 || budgetCny > 10_000_000) {
      return { ok: false, error: '结果文件中的参数不合法（预算需为 0–10000000 的整数）' };
    }
    options.budgetCny = budgetCny;
  }
  const maxSensors = raw.maxSensors;
  if (maxSensors !== undefined) {
    if (!finiteNumber(maxSensors) || !Number.isInteger(maxSensors) || maxSensors < 1 || maxSensors > 64) {
      return { ok: false, error: '结果文件中的参数不合法（设备上限需为 1–64 的整数）' };
    }
    options.maxSensors = maxSensors;
  }
  const minGain = raw.minGain;
  if (minGain !== undefined) {
    if (!finiteNumber(minGain) || minGain < 0 || minGain > 1) {
      return { ok: false, error: '结果文件中的参数不合法（最小增益需在 0–1 之间）' };
    }
    options.minGain = minGain;
  }
  return { ok: true, options };
}

function importedResult(raw: unknown): { ok: true; result: Adaptive3DResult } | { ok: false; error: string } {
  if (!isRecord(raw)) return { ok: false, error: '结果文件缺少三维自适应结果' };

  const rawPlacements = raw.placements;
  if (!Array.isArray(rawPlacements) || rawPlacements.length > ADAPTIVE_IMPORT_MAX_ITEMS) {
    return { ok: false, error: '结果文件中的布点列表不合法' };
  }
  const placements: Adaptive3DResult['placements'] = [];
  for (const item of rawPlacements) {
    const parsed = Placement.safeParse(item);
    if (!parsed.success) return { ok: false, error: '结果文件中的布点不合法' };
    placements.push(parsed.data);
  }

  const rawSteps = raw.steps;
  if (!Array.isArray(rawSteps) || rawSteps.length > ADAPTIVE_IMPORT_MAX_ITEMS) {
    return { ok: false, error: '结果文件中的步骤列表不合法' };
  }
  const steps: Adaptive3DResult['steps'] = [];
  for (const item of rawSteps) {
    if (!isRecord(item)) return { ok: false, error: '结果文件中的步骤不合法' };
    const pos = item.pos;
    const x = Array.isArray(pos) && pos.length === 2 ? pos[0] : undefined;
    const y = Array.isArray(pos) && pos.length === 2 ? pos[1] : undefined;
    const placementId = item.placementId;
    const techId = item.techId;
    const mount = item.mount;
    const costCny = item.costCny;
    const gain = item.gain;
    const objectiveAfter = item.objectiveAfter;
    const totalCostCny = item.totalCostCny;
    if (typeof placementId !== 'string' || typeof techId !== 'string' || typeof mount !== 'string'
      || !finiteNumber(x) || !finiteNumber(y) || !finiteNumber(costCny) || !finiteNumber(gain)
      || !finiteNumber(objectiveAfter) || !finiteNumber(totalCostCny)) {
      return { ok: false, error: '结果文件中的步骤不合法' };
    }
    steps.push({ placementId, techId, mount, pos: [x, y], costCny, gain, objectiveAfter, totalCostCny });
  }

  const rawRequirements = raw.requirements;
  if (!Array.isArray(rawRequirements) || rawRequirements.length > ADAPTIVE_IMPORT_MAX_ITEMS) {
    return { ok: false, error: '结果文件中的需求列表不合法' };
  }
  const requirements: Adaptive3DResult['requirements'] = [];
  for (const item of rawRequirements) {
    if (!isRecord(item)) return { ok: false, error: '结果文件中的需求不合法' };
    const requirementId = item.requirementId;
    const zoneId = item.zoneId;
    const capability = Capability.safeParse(item.capability);
    const weight = item.weight;
    const targetCount = item.targetCount;
    const ratio = item.ratio;
    const satisfaction = item.satisfaction;
    if (typeof requirementId !== 'string' || typeof zoneId !== 'string' || !capability.success
      || !finiteNumber(weight) || !finiteNumber(targetCount) || !finiteNumber(ratio) || !finiteNumber(satisfaction)) {
      return { ok: false, error: '结果文件中的需求不合法' };
    }
    requirements.push({ requirementId, capability: capability.data, zoneId, weight, targetCount, ratio, satisfaction });
  }

  const rawVolume = raw.volume;
  if (!isRecord(rawVolume)) return { ok: false, error: '结果文件中的体素摘要不合法' };
  const cellM = rawVolume.cellM;
  const cols = rawVolume.cols;
  const rows = rawVolume.rows;
  const layers = rawVolume.layers;
  const heightM = rawVolume.heightM;
  const totalVoxels = rawVolume.totalVoxels;
  const wallVoxels = rawVolume.wallVoxels;
  const furnitureVoxels = rawVolume.furnitureVoxels;
  const airVoxels = rawVolume.airVoxels;
  if (!finiteNumber(cellM) || !finiteNumber(cols) || !finiteNumber(rows) || !finiteNumber(layers) || !finiteNumber(heightM)
    || !finiteNumber(totalVoxels) || !finiteNumber(wallVoxels) || !finiteNumber(furnitureVoxels) || !finiteNumber(airVoxels)) {
    return { ok: false, error: '结果文件中的体素摘要不合法' };
  }
  const volume: Adaptive3DResult['volume'] = {
    cellM, cols, rows, layers, heightM, totalVoxels, wallVoxels, furnitureVoxels, airVoxels,
  };

  const totalCostCny = raw.totalCostCny;
  const objective = raw.objective;
  const targetCount = raw.targetCount;
  const generated = raw.generated;
  const considered = raw.considered;
  const excludedExposure = raw.excludedExposure;
  const elapsedMs = raw.elapsedMs;
  if (!finiteNumber(totalCostCny) || !finiteNumber(objective) || !finiteNumber(targetCount) || !finiteNumber(generated)
    || !finiteNumber(considered) || !finiteNumber(excludedExposure) || !finiteNumber(elapsedMs)) {
    return { ok: false, error: '结果文件中的统计数值不合法' };
  }

  const rawWarnings = raw.warnings;
  if (!Array.isArray(rawWarnings) || rawWarnings.length > 64) {
    return { ok: false, error: '结果文件中的警告列表不合法' };
  }
  const warnings: string[] = [];
  for (const line of rawWarnings) {
    if (typeof line !== 'string') return { ok: false, error: '结果文件中的警告列表不合法' };
    warnings.push(line);
  }

  return {
    ok: true,
    result: {
      placements, steps, totalCostCny, objective, requirements, targetCount, generated, considered, excludedExposure,
      warnings, volume, elapsedMs,
    },
  };
}

/**
 * Parse and validate an adaptive result exported by `serializeAdaptiveResult` for the current scene (WU-202).
 * Unknown extra fields are dropped; the returned result is a fresh object safe for report, overlay and adoption.
 */
export function parseAdaptiveResultImport(text: string, scene: Scene): AdaptiveResultParse {
  if (typeof text !== 'string' || text.trim() === '') return { ok: false, error: '结果文件为空' };
  if (text.length > ADAPTIVE_IMPORT_MAX_CHARS) {
    return { ok: false, error: `结果文件超过 ${ADAPTIVE_IMPORT_MAX_CHARS} 字符上限` };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: '不是合法的 JSON' };
  }
  if (!isRecord(raw)) return { ok: false, error: '结果文件结构不正确' };
  if (raw.schemaVersion !== 1) return { ok: false, error: '不支持的三维自适应结果版本' };
  if (typeof raw.sceneId !== 'string' || raw.sceneId !== scene.id) {
    return { ok: false, error: '三维自适应结果不属于当前场景' };
  }
  const result = importedResult(raw.result);
  if (!result.ok) return result;
  if (raw.options === undefined) return { ok: true, result: result.result };
  const options = importedOptions(raw.options);
  if (!options.ok) return options;
  return { ok: true, result: result.result, options: options.options };
}

/** Normalised adaptive run parameters for comparing two option sets (defaults filled in; WU-206). */
function normalizedAdaptiveOptions(options: Adaptive3DOptions | null | undefined): {
  cellM: number;
  minGain: number;
  budgetCny: number | null;
  maxSensors: number | null;
} {
  return {
    cellM: options?.cellM ?? 0.25,
    minGain: options?.minGain ?? 0.004,
    budgetCny: options?.budgetCny ?? null,
    maxSensors: options?.maxSensors ?? null,
  };
}

/** Whether two adaptive option sets select the same run parameters; null/undefined mean the defaults (WU-206). */
export function adaptiveOptionsEqual(
  left: Adaptive3DOptions | null | undefined,
  right: Adaptive3DOptions | null | undefined,
): boolean {
  const a = normalizedAdaptiveOptions(left);
  const b = normalizedAdaptiveOptions(right);
  return a.cellM === b.cellM && a.minGain === b.minGain && a.budgetCny === b.budgetCny && a.maxSensors === b.maxSensors;
}

/** Fill the planner adaptive form fields from a previous run's options; omitted overrides become empty (WU-206). */
export function adaptiveAskFromOptions(options: Adaptive3DOptions): AdaptiveAsk {
  return {
    cellM: options.cellM ?? 0.25,
    budgetCny: options.budgetCny === undefined ? '' : String(options.budgetCny),
    maxSensors: options.maxSensors === undefined ? '' : String(options.maxSensors),
    minGain: options.minGain ?? 0.004,
  };
}

/** Next canvas selection when a report step is clicked: clicking the active placement clears it (WU-211). */
export function nextAdaptiveStepSelection(selected: string | null, placementId: string): string | null {
  return selected === placementId ? null : placementId;
}

/** Row class for an adaptive report step: highlighted only when it matches the selected placement (WU-211). */
export function adaptiveStepRowClass(selected: string | null, placementId: string): string | undefined {
  return selected !== null && selected === placementId ? 'picked' : undefined;
}

/**
 * Neighbouring canvas selection for the adaptive report previous/next buttons (WU-217): from no or a
 * non-step selection, next picks the first step and previous the last; at either end it clamps.
 */
export function stepAdaptiveStepSelection(
  selected: string | null,
  placementIds: readonly string[],
  direction: -1 | 1,
): string | null {
  if (placementIds.length === 0) return null;
  const current = selected === null ? -1 : placementIds.indexOf(selected);
  if (current < 0) return direction > 0 ? placementIds[0] ?? null : placementIds[placementIds.length - 1] ?? null;
  const target = Math.min(placementIds.length - 1, Math.max(0, current + direction));
  return placementIds[target] ?? null;
}

/** Arrow-key direction for adaptive step navigation inside the report (WU-221); Alt/Ctrl/Meta chords are ignored. */
export function adaptiveStepKeyDirection(
  key: string,
  modifiers: { altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean } = {},
): -1 | 1 | null {
  if (modifiers.altKey === true || modifiers.ctrlKey === true || modifiers.metaKey === true) return null;
  if (key === 'ArrowLeft') return -1;
  if (key === 'ArrowRight') return 1;
  return null;
}
