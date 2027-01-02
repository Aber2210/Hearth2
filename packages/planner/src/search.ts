// Select sensors for one home: several greedy openings, each followed by an add/swap improvement pass and pruning.
import {
  CELL_REST, CELL_WALK, FUSION_BONUS, levelMap, privacyExposure, sensorField, zoneCells, type PhysicsContext,
} from '@hearth/physics';
import type { Requirement, Scene } from '@hearth/spec';
import type { Candidate } from './candidates.ts';

/** Gains below this are not worth another sensor. */
const MIN_GAIN = 0.004;
/** Cheaper is better, but only ever as a tie-breaker. */
const COST_TIEBREAK = 0.02;
/** How many promising additions the swap pass considers per round (keeps it fast). */
const SWAP_SHORTLIST = 40;
const MAX_ROUNDS = 16;
/** How many of the best first picks are each forbidden in turn to force a different opening. */
const OPENINGS = 6;

interface SearchOptions {
  budgetCny?: number;
  maxSensors: number;
}

export interface Work {
  req: Requirement;
  cells: Int32Array;
  /** Best and second-best capability level per cell among the chosen sensors. */
  top: Float32Array;
  second: Float32Array;
}

export interface Prepared extends Candidate {
  /** Requirement index → this sensor's capability level per grid cell. */
  levels: Map<number, Float32Array>;
}

/** Level when two sensors observe the same cell: the better one in full plus a bonus for the second. */
const fused = (a: number, b: number) => Math.min(5, a + FUSION_BONUS * b);

/** Where a requirement is judged: falls happen on the floor, breathing matters where people rest. */
export function cellsFor(ctx: PhysicsContext, scene: Scene, req: Requirement): Int32Array {
  const all = zoneCells(ctx.grid, scene, req.zoneId);
  if (req.capability === 'fall') return all.filter((i) => ctx.grid.kind[i] === CELL_WALK);
  if (req.capability === 'breathing' || req.capability === 'heartRate') {
    const rest = all.filter((i) => ctx.grid.kind[i] === CELL_REST);
    if (rest.length > 0) return rest;
  }
  return all;
}

/** Credit for reaching a level: nothing below half the requirement, full at the requirement. */
export const credit = (level: number, need: number) => Math.min(Math.max((level / need - 0.5) / 0.5, 0), 1);

/** One work item per requirement, over the grid cells of its zone. */
export function buildWorks(ctx: PhysicsContext): Work[] {
  const works: Work[] = [];
  for (const req of ctx.scene.requirements) {
    const cells = cellsFor(ctx, ctx.scene, req);
    if (cells.length === 0) continue;
    const n = ctx.grid.cols * ctx.grid.rows;
    works.push({ req, cells, top: new Float32Array(n), second: new Float32Array(n) });
  }
  return works;
}

/** How close each cell of the zone gets to the required level, averaged over the zone. */
function satisfaction(work: Work): number {
  const need = work.req.minLevel;
  let sum = 0;
  for (const i of work.cells) sum += credit(fused(work.top[i] ?? 0, work.second[i] ?? 0), need);
  return work.cells.length === 0 ? 0 : sum / work.cells.length;
}

/** Weighted mean of requirement satisfactions, in [0, 1]. */
export function objective(works: Work[]): number {
  let num = 0;
  let den = 0;
  for (const w of works) {
    num += w.req.weight * satisfaction(w);
    den += w.req.weight;
  }
  return den === 0 ? 0 : num / den;
}

function gain(work: Work, level: Float32Array): number {
  const need = work.req.minLevel;
  let g = 0;
  for (const i of work.cells) {
    const l = level[i] ?? 0;
    if (l <= 0) continue;
    const a = work.top[i] ?? 0;
    const b = work.second[i] ?? 0;
    const before = credit(fused(a, b), need);
    const after = l >= a ? credit(fused(l, a), need) : credit(fused(a, Math.max(b, l)), need);
    g += after - before;
  }
  return g / work.cells.length;
}

function apply(work: Work, level: Float32Array): void {
  for (const i of work.cells) {
    const l = level[i] ?? 0;
    const a = work.top[i] ?? 0;
    if (l >= a) {
      work.top[i] = l;
      work.second[i] = a;
    } else if (l > (work.second[i] ?? 0)) {
      work.second[i] = l;
    }
  }
}

/** Reset the per-cell levels to exactly what `chosen` provides. */
function rebuild(works: Work[], chosen: Prepared[]): void {
  for (const w of works) {
    w.top.fill(0);
    w.second.fill(0);
  }
  for (const c of chosen) {
    for (const [i, level] of c.levels) {
      const w = works[i];
      if (w) apply(w, level);
    }
  }
}

/** What `c` would add to the objective on top of the current levels. */
function gainOf(c: Prepared, works: Work[]): number {
  let total = 0;
  let den = 0;
  for (const [i, level] of c.levels) {
    const w = works[i];
    if (!w) continue;
    total += w.req.weight * gain(w, level);
    den += w.req.weight;
  }
  return den === 0 ? 0 : total / den;
}

const spentOn = (chosen: Prepared[]) => chosen.reduce((s, c) => s + c.costCny, 0);

/**
 * Two devices that read the same physical quantity at the same spot are one device, not two
 * (RSSI and CSI come from the same receiver on the same link), so they must not both count.
 */
const sameDevice = (a: Candidate, b: Candidate): boolean =>
  a.tech.wave === b.tech.wave && a.placement.mount === b.placement.mount &&
  a.placement.pos[0] === b.placement.pos[0] && a.placement.pos[1] === b.placement.pos[1];

function hasDuplicateDevice(list: Prepared[]): boolean {
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (!a) continue;
    for (let j = i + 1; j < list.length; j++) {
      const b = list[j];
      if (b && sameDevice(a, b)) return true;
    }
  }
  return false;
}

export interface PreparedPool {
  prepared: Prepared[];
  /** Useful candidates dropped because they would observe a privacy zone beyond its ceiling. */
  exposed: number;
}

/**
 * Evaluate every candidate once: its capability levels for each requirement it could serve. Candidates that
 * serve nothing are dropped, and so are those that could see into a privacy zone stricter than they are.
 */
export function prepare(ctx: PhysicsContext, candidates: Candidate[], works: Work[]): PreparedPool {
  const out: Prepared[] = [];
  let exposed = 0;
  for (const c of candidates) {
    const levels = new Map<number, Float32Array>();
    let useful = false;
    let field: ReturnType<typeof sensorField> | undefined;
    for (let i = 0; i < works.length; i++) {
      const w = works[i];
      if (!w || (c.tech.caps[w.req.capability] ?? 0) === 0) continue;
      field ??= sensorField(ctx, c.placement, c.tech, c.partner);
      const map = levelMap(field, c.tech, w.req.capability);
      let best = 0;
      for (const cell of w.cells) best = Math.max(best, map[cell] ?? 0);
      if (best >= w.req.minLevel * 0.5) {
        levels.set(i, map);
        useful = true;
      }
    }
    if (!useful) continue;
    if (field && privacyExposure(ctx, c.placement, c.tech, c.partner).length > 0) {
      exposed++;
      continue;
    }
    out.push({ ...c, levels });
  }
  return { prepared: out, exposed };
}

type GreedyMode = 'gain' | 'ratio';

/**
 * Forward greedy selection. In 'gain' mode it takes the sensor that helps the most right now;
 * in 'ratio' mode the one that helps the most per unit of cost — a different opening for the search.
 */
function greedy(prepared: Prepared[], works: Work[], options: SearchOptions, mode: GreedyMode): Prepared[] {
  const { budgetCny, maxSensors } = options;
  const chosen: Prepared[] = [];
  const taken = new Set<string>();
  let spent = 0;
  const totalWeight = works.reduce((s, w) => s + w.req.weight, 0);
  if (totalWeight === 0 || prepared.length === 0) return chosen;
  const costliest = Math.max(...prepared.map((p) => p.costCny));
  const budgetRef = budgetCny ?? costliest * 2;

  while (chosen.length < maxSensors) {
    let best: Prepared | undefined;
    let bestMerit = 0;
    for (const c of prepared) {
      if (taken.has(c.id)) continue;
      if (budgetCny !== undefined && spent + c.costCny > budgetCny) continue;
      if (chosen.some((k) => sameDevice(k, c))) continue;
      const delta = gainOf(c, works);
      if (delta < MIN_GAIN) continue;
      const merit =
        mode === 'ratio' ? delta / Math.sqrt(Math.max(c.costCny, 1)) : delta - COST_TIEBREAK * (c.costCny / budgetRef);
      if (!best || merit > bestMerit + 1e-12) {
        best = c;
        bestMerit = merit;
      }
    }
    if (!best) break;
    taken.add(best.id);
    chosen.push(best);
    spent += best.costCny;
    for (const [i, level] of best.levels) {
      const w = works[i];
      if (w) apply(w, level);
    }
  }
  return chosen;
}

/**
 * Greedy cannot see that several cheap sensors might be worth less than one good one.
 * Repeatedly take the best move available: add what the budget allows, or drop one sensor to afford another.
 */
function improve(chosen: Prepared[], prepared: Prepared[], works: Work[], options: SearchOptions): Prepared[] {
  const { budgetCny, maxSensors } = options;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    rebuild(works, chosen);
    const before = objective(works);
    const inChosen = new Set(chosen.map((c) => c.id));
    const shortlist = prepared
      .filter((c) => !inChosen.has(c.id))
      .map((c) => ({ c, g: gainOf(c, works) }))
      .filter((x) => x.g >= MIN_GAIN)
      .sort((a, b) => b.g - a.g)
      .slice(0, SWAP_SHORTLIST);

    let best: Prepared[] | undefined;
    let bestValue = before + MIN_GAIN;
    for (const { c } of shortlist) {
      const fits = (list: Prepared[]) => budgetCny === undefined || spentOn(list) <= budgetCny;
      const tryNext = (next: Prepared[]) => {
        if (next.length > maxSensors || !fits(next) || hasDuplicateDevice(next)) return;
        rebuild(works, next);
        const value = objective(works);
        if (value > bestValue + 1e-12) {
          best = next;
          bestValue = value;
        }
      };
      tryNext([...chosen, c]);
      for (let k = 0; k < chosen.length; k++) {
        if (!chosen[k]) continue;
        tryNext([...chosen.filter((_, j) => j !== k), c]);
      }
    }
    if (!best) break;
    chosen = best;
  }
  rebuild(works, chosen);
  return chosen;
}

/** One full run from one opening move: greedy, improve, prune. Leaves `works` describing the result. */
function runOnce(prepared: Prepared[], works: Work[], options: SearchOptions, mode: GreedyMode): Prepared[] {
  let chosen = greedy(prepared, works, options, mode);
  if (chosen.length > 0) {
    chosen = improve(chosen, prepared, works, options);
    // Pruning: a sensor picked early may have become redundant once later ones arrived.
    let before = objective(works);
    for (let k = chosen.length - 1; k >= 0; k--) {
      const rest = chosen.filter((_, j) => j !== k);
      rebuild(works, rest);
      const without = objective(works);
      if (before - without < MIN_GAIN) {
        chosen = rest;
        before = without;
      } else {
        rebuild(works, chosen);
      }
    }
  }
  rebuild(works, chosen);
  return chosen;
}

/**
 * The greedy opening can lock the budget into one expensive sensor when several cheaper ones would serve
 * better, and a single swap cannot undo that. So try several openings and keep the best result: the plain
 * run, a cost-aware run, and runs that each forbid one of the best first picks.
 */
export function search(prepared: Prepared[], works: Work[], options: SearchOptions): Prepared[] {
  if (prepared.length === 0) return [];
  rebuild(works, []);
  const openings = [...prepared]
    .map((c) => ({ id: c.id, g: gainOf(c, works) }))
    .filter((x) => x.g >= MIN_GAIN)
    .sort((a, b) => b.g - a.g)
    .slice(0, OPENINGS);

  let best: Prepared[] = [];
  let bestValue = -1;
  let bestCost = Number.POSITIVE_INFINITY;
  const consider = (candidate: Prepared[]) => {
    const value = objective(works);
    const cost = spentOn(candidate);
    if (value > bestValue + 1e-9 || (Math.abs(value - bestValue) <= 1e-9 && cost < bestCost)) {
      best = candidate;
      bestValue = value;
      bestCost = cost;
    }
  };
  consider(runOnce(prepared, works, options, 'gain'));
  consider(runOnce(prepared, works, options, 'ratio'));
  for (const opening of openings) {
    const pool = prepared.filter((c) => c.id !== opening.id);
    if (pool.length > 0) consider(runOnce(pool, works, options, 'gain'));
  }
  rebuild(works, best);
  return best;
}
