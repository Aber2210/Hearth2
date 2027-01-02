// Ground truth of the digital twin: where each actor is, how their body is oriented, and what their vitals do.
import { CELL_REST, CELL_VOID, CELL_WALK, type NavGrid } from '@hearth/physics';
import type { Actor, ActorKind, Point, Posture, Scenario, Segment } from '@hearth/spec';
import type { Rng } from './rng.ts';

/** Time constant of dropping to the ground after a fall. */
const FALL_TAU_S = 0.15;
/** Time constant of sitting down or lying down on purpose. */
const SETTLE_TAU_S = 0.4;
/** Time constant with which breathing and heart rate follow the script's targets. */
const VITAL_TAU_S = 1.5;
/** Walking speed is capped here, whatever the script's timing implies. */
const MAX_SPEED_MPS = 1.6;
/** Lateral sway while walking: standard deviation in metres, and how fast it decorrelates. */
const SWAY_M = 0.06;
const SWAY_TAU_S = 1.5;
/** Time constant of the smoothed speed. */
const SPEED_TAU_S = 0.2;
/** Vital-sign samples kept per person: 64 steps = 6.4 s at the default step. */
const HISTORY = 64;
/** Body-centre height above the floor for each posture (humans). */
const HEIGHT_M: Record<Posture, number> = { standing: 1, sitting: 0.6, lying: 0.2, fallen: 0.2 };
/** A pet stays low to the floor; body-centre height for standing / lying (F5-08). */
const PET_HEIGHT_M: Record<Posture, number> = { standing: 0.3, sitting: 0.3, lying: 0.15, fallen: 0.15 };

export interface PersonView {
  id: string;
  /** Human or pet (F5-08). */
  kind: ActorKind;
  residentId?: string;
  /** Position of the body centre in floor-plan coordinates. */
  pos: Point;
  /** Body-centre height above the floor, metres. */
  heightM: number;
  vel: Point;
  /** Horizontal speed in m/s, lightly smoothed. */
  speed: number;
  posture: Posture;
  /** True once the script has had this person fall: lying on the floor is then never intentional. */
  fallen: boolean;
  rrBpm: number;
  hrBpm: number;
  /** True while this actor carries the tag or wearable that tagged technology needs. */
  wearing: boolean;
}

export interface PersonState extends PersonView {
  // Book-keeping for the simulator.
  anchor: Point;
  /** Index of the script segment being played; −1 before the first one or after the last. */
  lastSegment: number;
  path: Point[];
  walkSpeed: number;
  /** Last walking direction: the sway is applied sideways to it. */
  dirX: number;
  dirY: number;
  sway: number;
  rrTarget: number;
  hrTarget: number;
  histHead: number;
  rrHistory: Float32Array;
  hrHistory: Float32Array;
}

function cellAt(grid: NavGrid, x: number, y: number): number {
  const col = Math.floor(x / grid.cellM);
  const row = Math.floor(y / grid.cellM);
  if (col < 0 || row < 0 || col >= grid.cols || row >= grid.rows) return -1;
  return row * grid.cols + col;
}

const passable = (kind: number | undefined): boolean => kind === CELL_WALK || kind === CELL_REST;

/** Body-centre height for a posture at a point: on top of the furniture when resting on a bed or sofa. */
function bodyHeight(grid: NavGrid, kind: ActorKind, posture: Posture, x: number, y: number): number {
  if (kind === 'pet') return PET_HEIGHT_M[posture];
  const cell = cellAt(grid, x, y);
  const top = cell >= 0 && grid.kind[cell] === CELL_REST ? (grid.restHeight[cell] ?? 0) : 0;
  if (top > 0 && posture !== 'standing') return top + (posture === 'sitting' ? 0.45 : 0.15);
  return HEIGHT_M[posture];
}

/** Nearest cell a person can occupy. Beds and sofas only qualify when the target itself lies on one. */
function nearestCell(grid: NavGrid, x: number, y: number, allowRest: boolean): number {
  let best = -1;
  let bestD = Number.POSITIVE_INFINITY;
  for (const i of grid.habitable) {
    if (!allowRest && grid.kind[i] !== CELL_WALK) continue;
    const d = (grid.centerX(i) - x) ** 2 + (grid.centerY(i) - y) ** 2;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

/** Whether the straight line from `a` to `b` stays out of furniture and walls: every cell it passes through is enterable. */
function lineClear(grid: NavGrid, a: Point, b: Point, allowRest: boolean): boolean {
  const cell = grid.cellM;
  let col = Math.floor(a[0] / cell);
  let row = Math.floor(a[1] / cell);
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const stepCol = dx > 0 ? 1 : -1;
  const stepRow = dy > 0 ? 1 : -1;
  const enterable = (c: number, r: number): boolean => {
    if (c < 0 || r < 0 || c >= grid.cols || r >= grid.rows) return false;
    const kind = grid.kind[r * grid.cols + c];
    return passable(kind) && (allowRest || kind !== CELL_REST);
  };
  // Where the line meets the next vertical and horizontal grid line, as a fraction of the way from a to b.
  let tCol = dx !== 0 ? ((col + (dx > 0 ? 1 : 0)) * cell - a[0]) / dx : Number.POSITIVE_INFINITY;
  let tRow = dy !== 0 ? ((row + (dy > 0 ? 1 : 0)) * cell - a[1]) / dy : Number.POSITIVE_INFINITY;
  const dCol = dx !== 0 ? cell / Math.abs(dx) : Number.POSITIVE_INFINITY;
  const dRow = dy !== 0 ? cell / Math.abs(dy) : Number.POSITIVE_INFINITY;
  for (let guard = 0; guard < 4 * (grid.cols + grid.rows); guard++) {
    if (Math.min(tCol, tRow) >= 1) return true;
    if (Math.abs(tCol - tRow) < 1e-9) {
      // Exactly through a corner: treat all three cells beyond it as touched.
      if (!enterable(col + stepCol, row) || !enterable(col, row + stepRow) || !enterable(col + stepCol, row + stepRow)) return false;
      col += stepCol;
      row += stepRow;
      tCol += dCol;
      tRow += dRow;
      continue;
    }
    if (tCol < tRow) {
      col += stepCol;
      tCol += dCol;
    } else {
      row += stepRow;
      tRow += dRow;
    }
    if (!enterable(col, row)) return false;
  }
  return false;
}

/**
 * A route from `from` to `to` around furniture (A* on the grid), reduced to a few straight legs.
 * A destination just outside the home, within a metre of an entry, is reached through that doorway.
 * Empty when unreachable.
 */
export function findPath(grid: NavGrid, from: Point, to: Point, entries: readonly Point[] = []): Point[] {
  const goalKind = cellAt(grid, to[0], to[1]) >= 0 ? grid.kind[cellAt(grid, to[0], to[1])] : undefined;
  const allowRest = goalKind === CELL_REST;
  const start = nearestCell(grid, from[0], from[1], false);
  const goal = nearestCell(grid, to[0], to[1], allowRest);
  if (start < 0 || goal < 0) return [];

  const n = grid.cols * grid.rows;
  const g = new Float32Array(n).fill(Number.POSITIVE_INFINITY);
  const came = new Int32Array(n).fill(-1);
  const closed = new Uint8Array(n);
  const open: number[] = [start];
  g[start] = 0;
  const heuristic = (i: number): number => {
    const dx = Math.abs(grid.centerX(i) - grid.centerX(goal));
    const dy = Math.abs(grid.centerY(i) - grid.centerY(goal));
    return Math.max(dx, dy) + (Math.SQRT2 - 1) * Math.min(dx, dy);
  };
  const cost = (i: number): number => (grid.kind[i] === CELL_REST ? 6 : 1);
  const mayEnter = (i: number): boolean => passable(grid.kind[i]) && (allowRest || grid.kind[i] !== CELL_REST);

  while (open.length > 0) {
    let pick = 0;
    let bestF = Number.POSITIVE_INFINITY;
    for (let k = 0; k < open.length; k++) {
      const i = open[k];
      if (i === undefined) continue;
      const f = (g[i] ?? 0) + heuristic(i);
      if (f < bestF) {
        bestF = f;
        pick = k;
      }
    }
    const current = open[pick];
    if (current === undefined) break;
    open.splice(pick, 1);
    if (current === goal) break;
    closed[current] = 1;
    const col = current % grid.cols;
    const row = Math.floor(current / grid.cols);
    for (let dc = -1; dc <= 1; dc++) {
      for (let dr = -1; dr <= 1; dr++) {
        if (dc === 0 && dr === 0) continue;
        const c2 = col + dc;
        const r2 = row + dr;
        if (c2 < 0 || r2 < 0 || c2 >= grid.cols || r2 >= grid.rows) continue;
        const next = r2 * grid.cols + c2;
        if (closed[next] || !mayEnter(next)) continue;
        // No cutting corners: a diagonal step needs both orthogonal neighbours to be enterable too.
        if (dc !== 0 && dr !== 0) {
          const sideA = row * grid.cols + c2;
          const sideB = r2 * grid.cols + col;
          if (!mayEnter(sideA) || !mayEnter(sideB)) continue;
        }
        const tentative = (g[current] ?? 0) + (dc !== 0 && dr !== 0 ? Math.SQRT2 : 1) * cost(next);
        if (tentative >= (g[next] ?? Number.POSITIVE_INFINITY)) continue;
        came[next] = current;
        g[next] = tentative;
        if (!open.includes(next)) open.push(next);
      }
    }
  }
  if (goal !== start && came[goal] === -1) return [];

  const cells: number[] = [];
  for (let i = goal; i >= 0 && i !== start; i = came[i] ?? -1) cells.push(i);
  cells.reverse();
  const points = cells.map((i): Point => [grid.centerX(i), grid.centerY(i)]);
  const last = points.length - 1;
  const exact = cellAt(grid, to[0], to[1]);
  if (last >= 0 && exact >= 0 && mayEnter(exact)) {
    points[last] = [to[0], to[1]];
  } else if (last >= 0 && (exact < 0 || grid.kind[exact] === CELL_VOID) && entries.some((e) => Math.hypot(e[0] - to[0], e[1] - to[1]) <= 1)) {
    // Leaving the home: walk straight out through the doorway the destination lies beyond.
    points.push([to[0], to[1]]);
  }

  // String-pulling: drop every waypoint that a straight line can skip.
  const out: Point[] = [];
  let at: Point = [from[0], from[1]];
  let k = 0;
  while (k < points.length) {
    let far = k;
    for (let j = points.length - 1; j > k; j--) {
      const p = points[j];
      if (p && lineClear(grid, at, p, allowRest)) {
        far = j;
        break;
      }
    }
    const p = points[far];
    if (!p) break;
    out.push(p);
    at = p;
    k = far + 1;
  }
  return out;
}

function segmentAt(actor: Actor, t: number): { seg: Segment; index: number } | undefined {
  let start = 0;
  for (let i = 0; i < actor.segments.length; i++) {
    const seg = actor.segments[i];
    if (!seg) continue;
    if (t < start + seg.durationS) return { seg, index: i };
    start += seg.durationS;
  }
  return undefined;
}

function enterSegment(person: PersonState, seg: Segment, grid: NavGrid, entries: readonly Point[]): void {
  if (seg.fall) {
    // A fall interrupts whatever the person was doing; from here on, lying down is not by choice.
    person.posture = 'fallen';
    person.fallen = true;
    person.path = [];
    person.anchor = [person.pos[0], person.pos[1]];
    person.vel = [0, 0];
    person.speed = 0;
    person.sway = 0;
  } else if (seg.posture !== undefined && !(person.fallen && (seg.posture === 'lying' || seg.posture === 'fallen'))) {
    // A script cannot turn a fall into a deliberate lie-down: only getting up (or sitting up) ends it.
    person.posture = seg.posture;
    person.fallen = seg.posture === 'fallen';
  }
  if (seg.rrBpm !== undefined) person.rrTarget = seg.rrBpm;
  if (seg.hrBpm !== undefined) person.hrTarget = seg.hrBpm;
  if (seg.to !== undefined && !seg.fall) {
    person.anchor = [person.pos[0], person.pos[1]];
    person.path = findPath(grid, person.anchor, seg.to, entries);
    let length = 0;
    let prev = person.anchor;
    for (const p of person.path) {
      length += Math.hypot(p[0] - prev[0], p[1] - prev[1]);
      prev = p;
    }
    person.walkSpeed = Math.min(MAX_SPEED_MPS, seg.durationS > 0 ? length / seg.durationS : MAX_SPEED_MPS);
  } else if (!seg.fall) {
    // No destination: stay put.
    person.path = [];
    person.anchor = [person.pos[0], person.pos[1]];
  }
}

/** Everyone in the script at their starting state. `tagAdherence` is the chance that a worn tag is actually worn this run. */
export function createPeople(scenario: Scenario, tagAdherence: number, rng: Rng): PersonState[] {
  return scenario.actors.map((actor) => {
    const kind = actor.kind;
    const rr = actor.segments[0]?.rrBpm ?? (kind === 'pet' ? 30 : 15);
    const hr = actor.segments[0]?.hrBpm ?? (kind === 'pet' ? 110 : 70);
    return {
      id: actor.id,
      kind,
      residentId: actor.residentId,
      pos: [actor.start[0], actor.start[1]],
      anchor: [actor.start[0], actor.start[1]],
      heightM: kind === 'pet' ? PET_HEIGHT_M[actor.startPosture] : HEIGHT_M[actor.startPosture],
      vel: [0, 0],
      speed: 0,
      posture: actor.startPosture,
      fallen: actor.startPosture === 'fallen',
      rrBpm: rr,
      hrBpm: hr,
      wearing: actor.residentId !== undefined && rng.chance(tagAdherence),
      lastSegment: -1,
      path: [],
      walkSpeed: 0,
      dirX: 1,
      dirY: 0,
      sway: 0,
      rrTarget: rr,
      hrTarget: hr,
      histHead: 0,
      rrHistory: new Float32Array(HISTORY).fill(rr),
      hrHistory: new Float32Array(HISTORY).fill(hr),
    };
  });
}

/** Advance everyone by `dt` seconds; `t` is the time at the start of the step. */
export function stepPeople(people: PersonState[], scenario: Scenario, grid: NavGrid, entries: readonly Point[], t: number, dt: number, rng: Rng): void {
  scenario.actors.forEach((actor, k) => {
    const person = people[k];
    if (!person) return;
    const active = segmentAt(actor, t);
    const index = active === undefined ? -1 : active.index;
    if (index !== person.lastSegment) {
      person.lastSegment = index;
      if (active) enterSegment(person, active.seg, grid, entries);
    }

    const prevX = person.pos[0];
    const prevY = person.pos[1];
    if (person.path.length > 0) {
      let remaining = person.walkSpeed * dt;
      let ax = person.anchor[0];
      let ay = person.anchor[1];
      while (remaining > 0 && person.path.length > 0) {
        const target = person.path[0];
        if (!target) break;
        const dx = target[0] - ax;
        const dy = target[1] - ay;
        const d = Math.hypot(dx, dy);
        if (d <= remaining) {
          ax = target[0];
          ay = target[1];
          person.path.shift();
          remaining -= d;
        } else {
          ax += (dx / d) * remaining;
          ay += (dy / d) * remaining;
          remaining = 0;
        }
      }
      person.anchor = [ax, ay];
      person.sway += (-person.sway / SWAY_TAU_S) * dt + rng.normal() * SWAY_M * Math.sqrt((2 * dt) / SWAY_TAU_S);
      if (person.path.length > 0) {
        const lead = person.path[0];
        if (lead) {
          const d = Math.hypot(lead[0] - ax, lead[1] - ay);
          if (d > 1e-6) {
            person.dirX = (lead[0] - ax) / d;
            person.dirY = (lead[1] - ay) / d;
          }
        }
      }
    } else {
      // Stopped: drift back onto the path.
      person.sway *= Math.exp(-dt / 0.3);
    }
    // Step sideways off the path, but never into furniture or a wall: the offset shrinks until it fits.
    let ox = -person.dirY * person.sway;
    let oy = person.dirX * person.sway;
    const base = cellAt(grid, person.anchor[0], person.anchor[1]);
    const onFurniture = base >= 0 && grid.kind[base] === CELL_REST;
    const fits = (px: number, py: number): boolean => {
      const cell = cellAt(grid, px, py);
      if (cell < 0) return false;
      return grid.kind[cell] === CELL_WALK || (onFurniture && grid.kind[cell] === CELL_REST);
    };
    while (Math.hypot(ox, oy) > 1e-4 && !fits(person.anchor[0] + ox, person.anchor[1] + oy)) {
      ox *= 0.5;
      oy *= 0.5;
    }
    if (Math.hypot(ox, oy) <= 1e-4) {
      ox = 0;
      oy = 0;
    }
    const x = person.anchor[0] + ox;
    const y = person.anchor[1] + oy;
    person.pos = [x, y];
    const instant = Math.hypot((x - prevX) / dt, (y - prevY) / dt);
    person.vel = [(x - prevX) / dt, (y - prevY) / dt];
    person.speed += (instant - person.speed) * (1 - Math.exp(-dt / SPEED_TAU_S));

    const target = bodyHeight(grid, person.kind, person.posture, x, y);
    person.heightM += (target - person.heightM) * (1 - Math.exp(-dt / (person.fallen ? FALL_TAU_S : SETTLE_TAU_S)));
    const follow = 1 - Math.exp(-dt / VITAL_TAU_S);
    person.rrBpm += (person.rrTarget - person.rrBpm) * follow;
    person.hrBpm += (person.hrTarget - person.hrBpm) * follow;
    person.histHead = (person.histHead + 1) % HISTORY;
    person.rrHistory[person.histHead] = person.rrBpm;
    person.hrHistory[person.histHead] = person.hrBpm;
  });
}

/** A copy of what happened to a person at one instant, for frames that are kept. */
export function viewOf(p: PersonState): PersonView {
  return {
    id: p.id, kind: p.kind, residentId: p.residentId, pos: [p.pos[0], p.pos[1]], heightM: p.heightM, vel: [p.vel[0], p.vel[1]], speed: p.speed,
    posture: p.posture, fallen: p.fallen, rrBpm: p.rrBpm, hrBpm: p.hrBpm, wearing: p.wearing,
  };
}

/** Mean breathing and heart rate over the last `windowS` seconds: what a vital-sign monitor averages over. */
export function meanVitals(person: PersonState, windowS: number, dt: number): { rrBpm: number; hrBpm: number } {
  const count = Math.min(HISTORY, Math.max(1, Math.round(windowS / dt)));
  let rr = 0;
  let hr = 0;
  for (let k = 1; k <= count; k++) {
    const i = ((person.histHead - k) % HISTORY + HISTORY) % HISTORY;
    rr += person.rrHistory[i] ?? 0;
    hr += person.hrHistory[i] ?? 0;
  }
  return { rrBpm: rr / count, hrBpm: hr / count };
}
