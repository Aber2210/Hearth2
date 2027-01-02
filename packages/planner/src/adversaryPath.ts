// Pathfinding and exposure helpers for adversary evaluation (F3-08 / F14-03); split from adversary.ts to keep
// every source file within the line budget.

import { getTech, type TechType } from '@hearth/catalog';
import {
  CELL_WALK, QUALITY_FLOOR, distPointSeg, fuseLevels, sensorField,
  type PhysicsContext, type SensorField,
} from '@hearth/physics';
import type { Plan, Point } from '@hearth/spec';
import type { AdversaryProfileId } from './adversary.ts';

export interface ProfileDefinition {
  id: AdversaryProfileId;
  label: string;
  field: 'upright' | 'down';
  motion: 'moving' | 'still' | 'lying';
  /** Near-wall cells get the wall-cover factor (pressed against wall / doorway shadow heuristic). */
  wallCover: boolean;
  /** Extra cost per metre of path length (0 = the evader cares only about exposure, so may detour freely). */
  timeWeight: number;
}

export interface SuggestionGain {
  /** Simulated add-on sensor technology placed at the suggestion point. */
  techId: string;
  techName: string;
  /** Profile whose minimum-exposure path was re-evaluated with the add-on sensor. */
  profile: AdversaryProfileId;
  /** Evader's minimized path objective (exposure integral + time weight × length): higher after = harder path. */
  objectiveCostBefore: number;
  objectiveCostAfter: number;
  /** Increase in the evader's minimized objective (after - before); defender benefit, never negative. */
  objectiveCostGain: number;
  /** Exposure integral before/after; may fall while the objective rises if the evader takes a longer route. */
  exposureScoreBefore: number;
  exposureScoreAfter: number;
  meanExposureBefore: number;
  meanExposureAfter: number;
  blindRunBeforeM: number;
  blindRunAfterM: number;
  pathLengthBeforeM: number;
  pathLengthAfterM: number;
}

export interface AdversarySuggestion {
  roomId?: string;
  roomName: string;
  pos: Point;
  /** Distance along the worst path to this point. */
  alongPathM: number;
  segmentExposure: number;
  note: string;
  /** Single-point what-if: same-profile worst path after adding the simulated sensor here (WU-118). */
  gain?: SuggestionGain;
}

const round = (value: number, digits = 3): number => Math.round(value * 10 ** digits) / 10 ** digits;
const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));
const NEIGHBORS: ReadonlyArray<readonly [number, number]> = [
  [1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1],
];

export interface SensorEntry {
  tech: TechType;
  /** Intrinsic detection-relevant capability level (presence / intrusion / tracking / localization). */
  cap: number;
  field: SensorField;
}

export interface PathResult {
  cells: number[];
  exposureScore: number;
  meanExposure: number;
  maxExposure: number;
  pathLengthM: number;
  blindRunM: number;
}


export function buildSensors(ctx: PhysicsContext, placements: Plan['placements']): SensorEntry[] {
  const router = ctx.scene.interference.find((item) => item.kind === 'wifi-ap')?.pos;
  const out: SensorEntry[] = [];
  for (const placement of placements) {
    const tech = getTech(placement.techId);
    if (!tech || tech.tagged) continue; // an intruder carries no tag
    const cap = Math.max(
      tech.caps.presence ?? 0, tech.caps.intrusion ?? 0, tech.caps.tracking ?? 0, tech.caps.localization ?? 0,
    );
    if (cap === 0) continue;
    const partner = tech.coverage.type === 'link' && placement.mount === 'link-rx' ? router : undefined;
    out.push({ tech, cap, field: sensorField(ctx, placement, tech, partner) });
  }
  return out;
}

/** Per-cell exposure 0–1 for one profile: fused sensor levels / 5, with the near-wall factor for hug-wall. */
export function exposureMap(
  ctx: PhysicsContext,
  sensors: readonly SensorEntry[],
  profile: ProfileDefinition,
  nearWall: Uint8Array | undefined,
  wallCoverFactor: number,
): Float32Array {
  const g = ctx.grid;
  const n = g.cols * g.rows;
  const fused = new Float32Array(n);
  const layer = new Float32Array(n);
  for (const sensor of sensors) {
    layer.fill(0);
    const source = profile.field === 'down' ? sensor.field.down : sensor.field.upright;
    const detect = sensor.tech.detects[profile.motion];
    for (const i of g.habitable) {
      const q = source[i] ?? 0;
      if (q < QUALITY_FLOOR) continue;
      layer[i] = sensor.cap * q * detect;
    }
    fuseLevels(fused, layer);
  }
  const out = new Float32Array(n);
  for (const i of g.habitable) {
    let exposure = clamp01((fused[i] ?? 0) / 5);
    if (profile.wallCover && nearWall !== undefined && nearWall[i] === 1) exposure *= wallCoverFactor;
    out[i] = exposure;
  }
  return out;
}

export function wallProximity(ctx: PhysicsContext, bandM: number): Uint8Array {
  const g = ctx.grid;
  const near = new Uint8Array(g.cols * g.rows);
  if (bandM <= 0 || ctx.walls.length === 0) return near;
  for (const i of g.habitable) {
    const x = g.centerX(i);
    const y = g.centerY(i);
    for (const wall of ctx.walls) {
      if (distPointSeg(x, y, wall.a[0], wall.a[1], wall.b[0], wall.b[1]).d <= bandM) {
        near[i] = 1;
        break;
      }
    }
  }
  return near;
}

export function nearestWalk(ctx: PhysicsContext, pos: Point): number {
  const g = ctx.grid;
  let best = -1;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const i of g.walk) {
    const distance = Math.hypot(g.centerX(i) - pos[0], g.centerY(i) - pos[1]);
    if (distance < bestDistance - 1e-12) {
      bestDistance = distance;
      best = i;
    }
  }
  return best;
}

/** Plain O(n²) Dijkstra over walkable cells; exposure is integrated per edge (trapezoid) plus timeWeight. */
export function shortestPath(
  ctx: PhysicsContext,
  exposure: Float32Array,
  start: number,
  targets: readonly number[],
  timeWeight: number,
  blindThreshold: number,
): PathResult | undefined {
  const g = ctx.grid;
  const { cols, rows, cellM } = g;
  const n = cols * rows;
  const dist = new Float64Array(n);
  dist.fill(Number.POSITIVE_INFINITY);
  const prev = new Int32Array(n);
  prev.fill(-1);
  const visited = new Uint8Array(n);
  dist[start] = 0;
  for (let iter = 0; iter < n; iter++) {
    let u = -1;
    let best = Number.POSITIVE_INFINITY;
    for (let i = 0; i < n; i++) {
      if (visited[i] === 1) continue;
      const d = dist[i] ?? Number.POSITIVE_INFINITY;
      if (d < best || (d === best && (u < 0 || i < u))) {
        best = d;
        u = i;
      }
    }
    if (u < 0 || best === Number.POSITIVE_INFINITY) break;
    visited[u] = 1;
    const ux = u % cols;
    const uy = Math.floor(u / cols);
    const eU = exposure[u] ?? 0;
    for (const [dx, dy] of NEIGHBORS) {
      const nx = ux + dx;
      const ny = uy + dy;
      if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
      const v = ny * cols + nx;
      if (g.kind[v] !== CELL_WALK || visited[v] === 1) continue;
      if (dx !== 0 && dy !== 0) {
        if (g.kind[uy * cols + nx] !== CELL_WALK || g.kind[ny * cols + ux] !== CELL_WALK) continue;
      }
      const stepM = cellM * (dx !== 0 && dy !== 0 ? Math.SQRT2 : 1);
      const edge = ((eU + (exposure[v] ?? 0)) / 2 + timeWeight) * stepM;
      const next = best + edge;
      if (next < (dist[v] ?? Number.POSITIVE_INFINITY) - 1e-12) {
        dist[v] = next;
        prev[v] = u;
      }
    }
  }

  let target = -1;
  let targetCost = Number.POSITIVE_INFINITY;
  for (const cell of targets) {
    const d = dist[cell] ?? Number.POSITIVE_INFINITY;
    if (d < targetCost) {
      targetCost = d;
      target = cell;
    }
  }
  if (target < 0 || !Number.isFinite(targetCost)) return undefined;
  const cells: number[] = [];
  let cursor = target;
  while (cursor >= 0 && cells.length <= n) {
    cells.push(cursor);
    cursor = prev[cursor] ?? -1;
  }
  cells.reverse();

  let exposureScore = 0;
  let pathLengthM = 0;
  let maxExposure = 0;
  let blindRunM = 0;
  let blindRun = 0;
  for (let k = 0; k < cells.length; k++) {
    const cell = cells[k] ?? 0;
    const e = exposure[cell] ?? 0;
    maxExposure = Math.max(maxExposure, e);
    if (k === 0) {
      if (e < blindThreshold) blindRun = cellM;
      blindRunM = Math.max(blindRunM, blindRun);
      continue;
    }
    const p = cells[k - 1] ?? cell;
    const px = p % cols;
    const py = Math.floor(p / cols);
    const cx = cell % cols;
    const cy = Math.floor(cell / cols);
    const stepM = cellM * (px !== cx && py !== cy ? Math.SQRT2 : 1);
    pathLengthM += stepM;
    exposureScore += (((exposure[p] ?? 0) + e) / 2) * stepM;
    if (e < blindThreshold) {
      blindRun += stepM;
      blindRunM = Math.max(blindRunM, blindRun);
    } else {
      blindRun = 0;
    }
  }
  if (cells.length === 1) {
    pathLengthM = cellM;
    exposureScore = (exposure[cells[0] ?? 0] ?? 0) * cellM;
  }
  const meanExposure = pathLengthM > 1e-9 ? exposureScore / pathLengthM : 0;
  return { cells, exposureScore, meanExposure, maxExposure, pathLengthM, blindRunM };
}

export function suggestionsFor(
  ctx: PhysicsContext,
  cells: readonly number[],
  exposure: Float32Array,
  blindThreshold: number,
  maxSuggestions: number,
): AdversarySuggestion[] {
  const g = ctx.grid;
  const { cols, cellM } = g;
  if (cells.length === 0) return [];
  const cumulative: number[] = [0];
  for (let k = 1; k < cells.length; k++) {
    const p = cells[k - 1] ?? 0;
    const c = cells[k] ?? 0;
    const px = p % cols;
    const py = Math.floor(p / cols);
    const cx = c % cols;
    const cy = Math.floor(c / cols);
    cumulative.push((cumulative[k - 1] ?? 0) + cellM * (px !== cx && py !== cy ? Math.SQRT2 : 1));
  }
  const make = (midIndex: number, prefix: string, mean: number): AdversarySuggestion => {
    const cell = cells[midIndex] ?? 0;
    const x = round(g.centerX(cell), 2);
    const y = round(g.centerY(cell), 2);
    const roomIndex = g.room[cell] ?? -1;
    const room = roomIndex >= 0 ? ctx.scene.rooms[roomIndex] : undefined;
    return {
      ...(room === undefined ? {} : { roomId: room.id }),
      roomName: room?.name ?? '全屋',
      pos: [x, y],
      alongPathM: round(cumulative[midIndex] ?? 0),
      segmentExposure: round(mean),
      note: `${prefix}：建议在${room?.name ?? '全屋'} (${x.toFixed(1)}, ${y.toFixed(1)}) 附近补装存在/入侵感知（先补该段盲区，再复核布点）。`,
    };
  };

  const blindRuns: Array<{ start: number; end: number; length: number; mean: number }> = [];
  let runStart = -1;
  for (let k = 0; k <= cells.length; k++) {
    const blind = k < cells.length && (exposure[cells[k] ?? 0] ?? 0) < blindThreshold;
    if (blind) {
      if (runStart < 0) runStart = k;
      continue;
    }
    if (runStart >= 0) {
      const end = k - 1;
      const length = Math.max(cellM, (cumulative[end] ?? 0) - (cumulative[runStart] ?? 0));
      let sum = 0;
      for (let j = runStart; j <= end; j++) sum += exposure[cells[j] ?? 0] ?? 0;
      const mean = sum / Math.max(1, end - runStart + 1);
      blindRuns.push({ start: runStart, end, length, mean });
      runStart = -1;
    }
  }
  if (blindRuns.length > 0) {
    return [...blindRuns]
      .sort((a, b) => b.length - a.length || a.start - b.start)
      .slice(0, maxSuggestions)
      .map((run) => {
        const prefix = `盲段 ${run.length.toFixed(1)} m，平均暴露 ${run.mean.toFixed(2)}`;
        return make(Math.floor((run.start + run.end) / 2), prefix, run.mean);
      });
  }
  let weakest = 0;
  for (let k = 1; k < cells.length; k++) {
    if ((exposure[cells[k] ?? 0] ?? 0) < (exposure[cells[weakest] ?? 0] ?? 0)) weakest = k;
  }
  const value = exposure[cells[weakest] ?? 0] ?? 0;
  return [make(weakest, `最薄弱点暴露 ${value.toFixed(2)}（无连续盲段）`, value)];
}
