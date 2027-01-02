// Adversary evaluation (F3-08 / F14-03): an intruder picks the least-exposed walkable path from an entry to a
// key room under four heuristics (hug wall / crawl / still / detour); reports numbers, path cells and advice.
// Exposure uses the same planning-estimate link fields as the planner; it is a heuristic, not red-team evidence.

import { getTech } from '@hearth/catalog';
import { buildContext, pointInPolygon } from '@hearth/physics';
import { makePlacement, type Plan, type Point, type Scene } from '@hearth/spec';
import {
  buildSensors, exposureMap, nearestWalk, shortestPath, suggestionsFor, wallProximity,
  type AdversarySuggestion, type PathResult, type ProfileDefinition, type SensorEntry, type SuggestionGain,
} from './adversaryPath.ts';
import { inNoInstallZone } from './candidates.ts';

export type { AdversarySuggestion, SuggestionGain } from './adversaryPath.ts';

export const ADVERSARY_PROFILE_IDS = ['hug-wall', 'crawl', 'still', 'detour'] as const;
export type AdversaryProfileId = (typeof ADVERSARY_PROFILE_IDS)[number];

const round = (value: number, digits = 3): number => Math.round(value * 10 ** digits) / 10 ** digits;

const positive = (value: number | undefined, fallback: number, min: number): number =>
  value !== undefined && Number.isFinite(value) ? Math.max(min, value) : fallback;

const profileIdsOf = (requested: readonly AdversaryProfileId[] | undefined): AdversaryProfileId[] => {
  if (requested === undefined || requested.length === 0) return [...ADVERSARY_PROFILE_IDS];
  const valid = new Set<string>(ADVERSARY_PROFILE_IDS);
  return requested.filter((id, index, arr) => valid.has(id) && arr.indexOf(id) === index);
};

export const ADVERSARY_PROFILES: Readonly<Record<AdversaryProfileId, ProfileDefinition>> = {
  'hug-wall': { id: 'hug-wall', label: '贴墙', field: 'upright', motion: 'moving', wallCover: true, timeWeight: 0.02 },
  crawl: { id: 'crawl', label: '匍匐', field: 'down', motion: 'lying', wallCover: false, timeWeight: 0.02 },
  still: { id: 'still', label: '静止', field: 'upright', motion: 'still', wallCover: false, timeWeight: 0.02 },
  detour: { id: 'detour', label: '绕行', field: 'upright', motion: 'moving', wallCover: false, timeWeight: 0 },
};

const DEFAULT_CELL_M = 0.5;
const DEFAULT_WALL_BAND_M = 0.6;
const DEFAULT_WALL_FACTOR = 0.65;
const DEFAULT_BLIND_THRESHOLD = 0.2;
const DEFAULT_MAX_SUGGESTIONS = 3;
const DEFAULT_TARGET_RADIUS_M = 0.8;
const DEFAULT_SUGGESTION_TECH_ID = 'mmwave-fmcw';
const DEFAULT_MAX_JOINT_POINTS = 2;
const MAX_JOINT_POINTS = 5;
const SAME_POINT_M = 0.05;
const NOTE = '基于规划估算参数的启发式规避路径评估（Dijkstra 最小暴露路径；暴露 = 融合能力等级 / 5，按姿态/动作探测系数与贴墙因子调整）；不等同实测，建议现场复核。';

export interface AdversaryOptions {
  /** Grid size in metres; default 0.5 (same order as the planner's modal reports). */
  cellM?: number;
  /** Rooms treated as key zones; defaults to rooms referenced by requirements. */
  targetRoomIds?: readonly string[];
  /** Radius around a key point (bed or room centroid) that counts as reaching the key zone; default 0.8 m. */
  targetRadiusM?: number;
  /** Subset/order of evasion profiles; defaults to all four. */
  profileIds?: readonly AdversaryProfileId[];
  /** Distance from a wall segment that counts as hugging the wall; default 0.6 m. */
  wallBandM?: number;
  /** Exposure multiplier for near-wall cells in the hug-wall profile; default 0.65 (0–1). */
  wallCoverFactor?: number;
  /** Exposure below this counts as a blind segment; default 0.2. */
  blindThreshold?: number;
  /** Maximum advice points per route; default 3. */
  maxSuggestions?: number;
  /** Estimate the same-profile exposure gain after adding a simulated sensor at each suggestion; default true. */
  includeGains?: boolean;
  /** Ceiling-mounted technology used for the simulated add-on sensor; default 'mmwave-fmcw'. */
  suggestionTechId?: string;
  /** Greedy multi-point joint advice on the report's worst route (WU-129); default true, requires includeGains. */
  includeJoint?: boolean;
  /** Maximum points chosen by the greedy joint advice; default 2, clamped to 1–5. */
  maxJointPoints?: number;
}

export interface AdversaryProfileResult {
  profile: AdversaryProfileId;
  label: string;
  reachable: boolean;
  exposureScore: number;
  meanExposure: number;
  maxExposure: number;
  pathLengthM: number;
  blindRunM: number;
}

export interface AdversaryRoute {
  entryIndex: number;
  entryPos: Point;
  targetRoomId: string;
  targetRoomName: string;
  reachable: boolean;
  worstProfile?: AdversaryProfileId;
  worstProfileLabel?: string;
  exposureScore: number;
  meanExposure: number;
  maxExposure: number;
  pathLengthM: number;
  blindRunM: number;
  profiles: AdversaryProfileResult[];
  /** Centre points of the stealthiest (worst for the defender) path. */
  path: Point[];
  suggestions: AdversarySuggestion[];
}

export interface AdversaryJointStep extends SuggestionGain {
  /** 1-based greedy step. */
  step: number;
  roomId?: string;
  roomName: string;
  pos: Point;
}

export interface AdversaryJointPlan {
  /** Worst profile of the report's worst route whose minimum-exposure path was re-evaluated. */
  profile: AdversaryProfileId;
  profileLabel: string;
  techId: string;
  techName: string;
  /** Greedy steps (up to maxJointPoints); stops when no further positive gain exists. */
  steps: AdversaryJointStep[];
  objectiveCostBefore: number;
  objectiveCostAfter: number;
  /** Total increase in the evader's minimized objective across all joint steps (never negative). */
  objectiveCostGain: number;
  exposureScoreBefore: number;
  exposureScoreAfter: number;
  meanExposureBefore: number;
  meanExposureAfter: number;
  blindRunBeforeM: number;
  blindRunAfterM: number;
  pathLengthBeforeM: number;
  pathLengthAfterM: number;
  /** Total joint gain minus the best single-point gain among worst-path suggestions (0 when none or rounding). */
  synergyGain: number;
}

export interface AdversaryReport {
  cellM: number;
  profiles: AdversaryProfileId[];
  routes: AdversaryRoute[];
  /** Stealthiest route overall: lowest exposure first, then shorter path, entry and target order. */
  worst?: AdversaryRoute;
  /** Greedy multi-point joint advice on the worst route (WU-129); absent when disabled or no positive step. */
  joint?: AdversaryJointPlan;
  summary: string;
  note: string;
}

const targetRoomsOf = (scene: Scene, requested: readonly string[] | undefined): Scene['rooms'] => {
  const roomIds = new Set(scene.rooms.map((room) => room.id));
  let ids = requested === undefined || requested.length === 0
    ? [...new Set(scene.requirements.map((req) => req.zoneId))]
    : [...new Set(requested)];
  ids = ids.filter((id) => roomIds.has(id));
  if (ids.length === 0) ids = scene.rooms.map((room) => room.id);
  const wanted = new Set(ids);
  return scene.rooms.filter((room) => wanted.has(room.id));
};

/**
 * Evaluate how covertly an intruder can reach each key zone from each entry, for the plan's sensors.
 * Pure and deterministic: same scene, plan and options yield the same report.
 */
export function adversaryReport(
  scene: Scene,
  plan: Pick<Plan, 'placements'>,
  options: AdversaryOptions = {},
): AdversaryReport {
  const cellM = positive(options.cellM, DEFAULT_CELL_M, 0.1);
  const wallBandM = positive(options.wallBandM, DEFAULT_WALL_BAND_M, 0);
  const wallCoverFactor = positive(options.wallCoverFactor, DEFAULT_WALL_FACTOR, 0);
  const blindThreshold = positive(options.blindThreshold, DEFAULT_BLIND_THRESHOLD, 0.01);
  const maxSuggestions = Math.max(1, Math.floor(positive(options.maxSuggestions, DEFAULT_MAX_SUGGESTIONS, 1)));
  const includeGains = options.includeGains !== false;
  const suggestionTech = includeGains
    ? getTech(options.suggestionTechId === undefined || options.suggestionTechId === '' ? DEFAULT_SUGGESTION_TECH_ID : options.suggestionTechId)
    : undefined;
  const gainTech = suggestionTech !== undefined && !suggestionTech.tagged ? suggestionTech : undefined;
  const profiles = profileIdsOf(options.profileIds);
  const ctx = buildContext(scene, cellM);
  const g = ctx.grid;
  const sensors = buildSensors(ctx, plan.placements);
  const needsWall = profiles.some((id) => ADVERSARY_PROFILES[id].wallCover);
  const nearWall = needsWall ? wallProximity(ctx, wallBandM) : undefined;
  const maps = new Map<AdversaryProfileId, Float32Array>();
  for (const id of profiles) maps.set(id, exposureMap(ctx, sensors, ADVERSARY_PROFILES[id], nearWall, Math.min(1, wallCoverFactor)));

  const targetRadiusM = positive(options.targetRadiusM, DEFAULT_TARGET_RADIUS_M, 0);
  const targets = targetRoomsOf(scene, options.targetRoomIds);
  const targetCells = targets.map((room) => {
    const roomIndex = scene.rooms.indexOf(room);
    const bed = scene.furniture.find((item) => item.lieOn
      && pointInPolygon(item.rect[0] + item.rect[2] / 2, item.rect[1] + item.rect[3] / 2, room.polygon));
    const key: Point = bed !== undefined
      ? [bed.rect[0] + bed.rect[2] / 2, bed.rect[1] + bed.rect[3] / 2]
      : [
        room.polygon.reduce((sum, p) => sum + p[0], 0) / Math.max(1, room.polygon.length),
        room.polygon.reduce((sum, p) => sum + p[1], 0) / Math.max(1, room.polygon.length),
      ];
    const inRoom: number[] = [];
    for (const i of g.walk) if (g.room[i] === roomIndex) inRoom.push(i);
    const near = inRoom.filter((i) => Math.hypot(g.centerX(i) - key[0], g.centerY(i) - key[1]) <= targetRadiusM);
    if (near.length > 0) return near;
    if (inRoom.length > 0) {
      let best = inRoom[0] ?? 0;
      let bestDistance = Number.POSITIVE_INFINITY;
      for (const i of inRoom) {
        const distance = Math.hypot(g.centerX(i) - key[0], g.centerY(i) - key[1]);
        if (distance < bestDistance) {
          bestDistance = distance;
          best = i;
        }
      }
      return [best];
    }
    const fallback = nearestWalk(ctx, key);
    return fallback >= 0 ? [fallback] : [];
  });

  const cellsByRoom = new Map<string, number[]>();
  targets.forEach((room, index) => {
    const cells = targetCells[index];
    if (cells !== undefined) cellsByRoom.set(room.id, cells);
  });
  const startByEntry = new Map<number, number>();

  const routes: AdversaryRoute[] = [];
  for (let entryIndex = 0; entryIndex < scene.entries.length; entryIndex++) {
    const entry = scene.entries[entryIndex] ?? [0, 0] as Point;
    const start = nearestWalk(ctx, entry);
    startByEntry.set(entryIndex, start);
    for (let t = 0; t < targets.length; t++) {
      const room = targets[t];
      const cells = targetCells[t];
      if (room === undefined || cells === undefined) continue;
      const results: AdversaryProfileResult[] = [];
      const paths = new Map<AdversaryProfileId, PathResult>();
      for (const id of profiles) {
        const def = ADVERSARY_PROFILES[id];
        const map = maps.get(id);
        const path = start >= 0 && map !== undefined
          ? shortestPath(ctx, map, start, cells, def.timeWeight, blindThreshold)
          : undefined;
        if (path !== undefined) paths.set(id, path);
        results.push({
          profile: id, label: def.label, reachable: path !== undefined,
          exposureScore: path === undefined ? 0 : round(path.exposureScore),
          meanExposure: path === undefined ? 0 : round(path.meanExposure),
          maxExposure: path === undefined ? 0 : round(path.maxExposure),
          pathLengthM: path === undefined ? 0 : round(path.pathLengthM),
          blindRunM: path === undefined ? 0 : round(path.blindRunM),
        });
      }
      let worstId: AdversaryProfileId | undefined;
      let worstPath: PathResult | undefined;
      for (const id of profiles) {
        const path = paths.get(id);
        if (path === undefined) continue;
        if (worstPath === undefined
          || path.exposureScore < worstPath.exposureScore - 1e-12
          || (Math.abs(path.exposureScore - worstPath.exposureScore) <= 1e-12 && path.pathLengthM < worstPath.pathLengthM - 1e-12)) {
          worstPath = path;
          worstId = id;
        }
      }
      const base = {
        entryIndex, entryPos: [round(entry[0], 2), round(entry[1], 2)] as Point,
        targetRoomId: room.id, targetRoomName: room.name,
      };
      if (worstId === undefined || worstPath === undefined) {
        routes.push({
          ...base, reachable: false, exposureScore: 0, meanExposure: 0, maxExposure: 0, pathLengthM: 0, blindRunM: 0,
          profiles: results, path: [], suggestions: [],
        });
        continue;
      }
      const map = maps.get(worstId);
      const suggestions = (map === undefined ? [] : suggestionsFor(ctx, worstPath.cells, map, blindThreshold, maxSuggestions))
        .filter((suggestion) => !inNoInstallZone(scene, suggestion.pos));
      const worstDef = ADVERSARY_PROFILES[worstId];
      const withGains: AdversarySuggestion[] = suggestions.map((suggestion, suggestionIndex) => {
        if (gainTech === undefined) return suggestion;
        const room = suggestion.roomId === undefined ? undefined : scene.rooms.find((item) => item.id === suggestion.roomId);
        const ceilingM = room?.ceilingM ?? 2.6;
        const added = buildSensors(ctx, [makePlacement({
          id: `adversary-suggestion-${entryIndex}-${room?.id ?? 'all'}-${suggestionIndex}`,
          techId: gainTech.id,
          mount: 'ceiling',
          pos: suggestion.pos,
          heightM: Math.max(0.5, ceilingM - 0.05),
          tiltDeg: 90,
        })]);
        if (added.length === 0) return suggestion;
        const candidateMap = exposureMap(ctx, [...sensors, ...added], worstDef, nearWall, Math.min(1, wallCoverFactor));
        const candidatePath = shortestPath(ctx, candidateMap, start, cells, worstDef.timeWeight, blindThreshold);
        if (candidatePath === undefined) return suggestion;
        const objectiveBefore = worstPath.exposureScore + worstDef.timeWeight * worstPath.pathLengthM;
        const objectiveAfter = candidatePath.exposureScore + worstDef.timeWeight * candidatePath.pathLengthM;
        const gain: SuggestionGain = {
          techId: gainTech.id,
          techName: gainTech.name,
          profile: worstId,
          objectiveCostBefore: round(objectiveBefore),
          objectiveCostAfter: round(objectiveAfter),
          objectiveCostGain: Math.max(0, round(objectiveAfter - objectiveBefore)),
          exposureScoreBefore: round(worstPath.exposureScore),
          exposureScoreAfter: round(candidatePath.exposureScore),
          meanExposureBefore: round(worstPath.meanExposure),
          meanExposureAfter: round(candidatePath.meanExposure),
          blindRunBeforeM: round(worstPath.blindRunM),
          blindRunAfterM: round(candidatePath.blindRunM),
          pathLengthBeforeM: round(worstPath.pathLengthM),
          pathLengthAfterM: round(candidatePath.pathLengthM),
        };
        return { ...suggestion, gain };
      });
      routes.push({
        ...base,
        reachable: true,
        worstProfile: worstId,
        worstProfileLabel: ADVERSARY_PROFILES[worstId].label,
        exposureScore: round(worstPath.exposureScore),
        meanExposure: round(worstPath.meanExposure),
        maxExposure: round(worstPath.maxExposure),
        pathLengthM: round(worstPath.pathLengthM),
        blindRunM: round(worstPath.blindRunM),
        profiles: results,
        path: worstPath.cells.map((cell) => [round(g.centerX(cell), 2), round(g.centerY(cell), 2)] as Point),
        suggestions: withGains,
      });
    }
  }

  const order = new Map(profiles.map((id, index) => [id, index] as const));
  const worst = routes
    .filter((route) => route.reachable)
    .sort((a, b) => a.exposureScore - b.exposureScore
      || a.pathLengthM - b.pathLengthM
      || a.entryIndex - b.entryIndex
      || a.targetRoomId.localeCompare(b.targetRoomId)
      || (order.get(a.worstProfile ?? 'detour') ?? 0) - (order.get(b.worstProfile ?? 'detour') ?? 0))[0];
  const summary = worst === undefined
    ? '没有可评估的入口→关键区规避路径（场景缺少入口或可通行格）。'
    : `最差路径暴露度：${worst.worstProfileLabel ?? '未知'} 从入口 ${worst.entryIndex + 1} 到${worst.targetRoomName}，平均暴露 ${worst.meanExposure.toFixed(2)}、累计暴露 ${worst.exposureScore.toFixed(2)}、最长盲段 ${worst.blindRunM.toFixed(1)} m、路径长 ${worst.pathLengthM.toFixed(1)} m；补点建议 ${worst.suggestions.length} 处。`;
  let joint: AdversaryJointPlan | undefined;
  if (includeGains && options.includeJoint !== false && gainTech !== undefined && worst !== undefined && worst.worstProfile !== undefined) {
    const jointTech = gainTech;
    const profileId = worst.worstProfile;
    const profileDef = ADVERSARY_PROFILES[profileId];
    const start = startByEntry.get(worst.entryIndex);
    const cells = cellsByRoom.get(worst.targetRoomId);
    const worstMap = maps.get(profileId);
    const initialPath = start !== undefined && cells !== undefined && worstMap !== undefined
      ? shortestPath(ctx, worstMap, start, cells, profileDef.timeWeight, blindThreshold)
      : undefined;
    if (start !== undefined && cells !== undefined && worstMap !== undefined && initialPath !== undefined) {
      const maxJoint = Math.min(MAX_JOINT_POINTS, Math.floor(positive(options.maxJointPoints, DEFAULT_MAX_JOINT_POINTS, 1)));
      const objectiveOf = (path: PathResult): number => path.exposureScore + profileDef.timeWeight * path.pathLengthM;
      const baseObjective = objectiveOf(initialPath);
      const steps: AdversaryJointStep[] = [];
      let currentSensors = sensors;
      let currentMap = worstMap;
      let currentPath = initialPath;
      let currentObjective = baseObjective;
      for (let stepIndex = 0; stepIndex < maxJoint; stepIndex += 1) {
        const candidates = suggestionsFor(ctx, currentPath.cells, currentMap, blindThreshold, maxSuggestions)
          .filter((suggestion) => !inNoInstallZone(scene, suggestion.pos))
          .filter((suggestion) => !steps.some((prev) => Math.hypot(prev.pos[0] - suggestion.pos[0], prev.pos[1] - suggestion.pos[1]) < SAME_POINT_M));
        let best: { suggestion: AdversarySuggestion; sensors: SensorEntry[]; map: Float32Array; path: PathResult; objective: number } | undefined;
        for (let candidateIndex = 0; candidateIndex < candidates.length; candidateIndex += 1) {
          const suggestion = candidates[candidateIndex];
          if (suggestion === undefined) continue;
          const room = suggestion.roomId === undefined ? undefined : scene.rooms.find((item) => item.id === suggestion.roomId);
          const ceilingM = room?.ceilingM ?? 2.6;
          const added = buildSensors(ctx, [makePlacement({
            id: `adversary-joint-${stepIndex}-${room?.id ?? 'all'}-${candidateIndex}`,
            techId: jointTech.id, mount: 'ceiling', pos: suggestion.pos,
            heightM: Math.max(0.5, ceilingM - 0.05), tiltDeg: 90,
          })]);
          if (added.length === 0) continue;
          const sensorsAfter = [...currentSensors, ...added];
          const map = exposureMap(ctx, sensorsAfter, profileDef, nearWall, Math.min(1, wallCoverFactor));
          const path = shortestPath(ctx, map, start, cells, profileDef.timeWeight, blindThreshold);
          if (path === undefined) continue;
          const objective = objectiveOf(path);
          if (objective <= currentObjective + 1e-9) continue;
          if (best === undefined || objective > best.objective + 1e-12) {
            best = { suggestion, sensors: sensorsAfter, map, path, objective };
          }
        }
        if (best === undefined) break;
        steps.push({
          step: stepIndex + 1,
          ...(best.suggestion.roomId === undefined ? {} : { roomId: best.suggestion.roomId }),
          roomName: best.suggestion.roomName,
          pos: [best.suggestion.pos[0], best.suggestion.pos[1]],
          techId: jointTech.id, techName: jointTech.name, profile: profileId,
          objectiveCostBefore: round(currentObjective),
          objectiveCostAfter: round(best.objective),
          objectiveCostGain: Math.max(0, round(best.objective - currentObjective)),
          exposureScoreBefore: round(currentPath.exposureScore), exposureScoreAfter: round(best.path.exposureScore),
          meanExposureBefore: round(currentPath.meanExposure), meanExposureAfter: round(best.path.meanExposure),
          blindRunBeforeM: round(currentPath.blindRunM), blindRunAfterM: round(best.path.blindRunM),
          pathLengthBeforeM: round(currentPath.pathLengthM), pathLengthAfterM: round(best.path.pathLengthM),
        });
        currentSensors = best.sensors;
        currentMap = best.map;
        currentPath = best.path;
        currentObjective = best.objective;
      }
      if (steps.length > 0) {
        let bestSingle = 0;
        for (const suggestion of worst.suggestions) bestSingle = Math.max(bestSingle, suggestion.gain?.objectiveCostGain ?? 0);
        const totalGain = Math.max(0, round(currentObjective - baseObjective));
        joint = {
          profile: profileId, profileLabel: worst.worstProfileLabel ?? profileId,
          techId: jointTech.id, techName: jointTech.name, steps,
          objectiveCostBefore: round(baseObjective), objectiveCostAfter: round(currentObjective), objectiveCostGain: totalGain,
          exposureScoreBefore: round(initialPath.exposureScore), exposureScoreAfter: round(currentPath.exposureScore),
          meanExposureBefore: round(initialPath.meanExposure), meanExposureAfter: round(currentPath.meanExposure),
          blindRunBeforeM: round(initialPath.blindRunM), blindRunAfterM: round(currentPath.blindRunM),
          pathLengthBeforeM: round(initialPath.pathLengthM), pathLengthAfterM: round(currentPath.pathLengthM),
          synergyGain: Math.max(0, round(totalGain - bestSingle)),
        };
      }
    }
  }
  return {
    cellM,
    profiles,
    routes,
    ...(worst === undefined ? {} : { worst }),
    ...(joint === undefined ? {} : { joint }),
    summary,
    note: NOTE,
  };
}
