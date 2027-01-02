// Benchmark target counts T0/T1/T2/T3/T4/T6/T8 and a minimal deterministic scenario per count.
import { Scenario, type Actor } from '../scenario.ts';
import { polygonAreaM2, type Point, type Scene } from '../scene.ts';
import type { Posture } from '../detection.ts';

export type TargetCount = 0 | 1 | 2 | 3 | 4 | 6 | 8;
export const TARGET_COUNTS: readonly TargetCount[] = [0, 1, 2, 3, 4, 6, 8];
export const MAX_TARGETS = 8;

export interface TargetCase {
  id: string;
  people: TargetCount;
  pets: number;
  note: string;
}

export const TARGET_CASES: readonly TargetCase[] = TARGET_COUNTS.map((people) => ({
  id: `T${people}`,
  people,
  pets: 0,
  note: people === 0 ? '空置' : `${people} 人在室（基线计数/目标档）`,
}));

export const TARGET_PENDING = ['T5', 'T7'] as const;

/** Pet-target benchmark presence cases (P1: one resident + one pet; P2: two people + two pets). */
export const PET_TARGET_CASES = [
  { id: 'P1', people: 1, pets: 1 },
  { id: 'P2', people: 2, pets: 2 },
] as const;

export const MAX_PETS = 2;

function centroid(poly: readonly Point[]): Point {
  let x = 0;
  let y = 0;
  for (const p of poly) {
    x += p[0];
    y += p[1];
  }
  return [x / poly.length, y / poly.length];
}

/** Largest rooms first so a crowd of 8 still fits without stacking everyone in one corner. */
function roomCenters(scene: Scene): Point[] {
  return [...scene.rooms]
    .sort((a, b) => polygonAreaM2(b.polygon) - polygonAreaM2(a.polygon))
    .map((room) => centroid(room.polygon));
}

/**
 * Build a deterministic baseline scenario with `people` simultaneous human actors and `pets` (0–2) pets.
 * First human actors are residents (tagged residentId); extras are visitors/strangers.
 * Pets move between room centres with short low-height segments (F5-08).
 */
export function targetScenario(scene: Scene, people: number, seed = 1, pets = 0): Scenario {
  if (!Number.isInteger(people) || people < 0 || people > MAX_TARGETS) {
    throw new Error(`people must be an integer between 0 and ${MAX_TARGETS}`);
  }
  if (!Number.isInteger(pets) || pets < 0 || pets > MAX_PETS) {
    throw new Error(`pets must be an integer between 0 and ${MAX_PETS}`);
  }
  const centers = roomCenters(scene);
  const actors: Actor[] = [];
  const posture: Posture = 'standing';
  const residents = scene.residents;
  for (let i = 0; i < people; i++) {
    const center = centers[i % centers.length] ?? [scene.size[0] / 2, scene.size[1] / 2];
    const jitter = (i % 5) * 0.08 - 0.16;
    const start: Point = [Math.round((center[0] + jitter) * 100) / 100, Math.round((center[1] + ((i % 3) - 1) * 0.08) * 100) / 100];
    const resident = residents[i];
    actors.push({
      id: `p${i + 1}`,
      name: resident?.name ?? `访客${i - residents.length + 1}`,
      color: resident?.color ?? '#ffb74d',
      kind: 'human',
      heightM: i % 2 === 0 ? 1.68 : 1.6,
      residentId: resident?.id,
      start,
      startPosture: posture,
      segments: [],
    });
  }
  for (let i = 0; i < pets; i++) {
    const pool = centers.length > 0 ? centers : [[scene.size[0] / 2, scene.size[1] / 2] as Point];
    const at = (offset: number): Point => {
      const center = pool[(people + i + seed + offset) % pool.length] ?? pool[0]!;
      return [Math.round((center[0] + 0.32 + offset * 0.12) * 100) / 100, Math.round((center[1] + 0.26 + i * 0.1) * 100) / 100];
    };
    actors.push({
      id: `pet${i + 1}`,
      name: `宠物${i + 1}`,
      color: '#a1887f',
      kind: 'pet',
      heightM: 0.35,
      start: at(0),
      startPosture: posture,
      segments: [
        { durationS: 10, to: at(1), posture: 'standing', fall: false },
        { durationS: 10, to: at(2), posture: 'standing', fall: false },
        { durationS: 10, to: at(0), posture: 'standing', fall: false },
      ],
    });
  }
  const id = pets > 0 ? `target-T${people}-P${pets}-${scene.id}` : `target-T${people}-${scene.id}`;
  return Scenario.parse({
    schemaVersion: 1,
    id,
    name: `目标档 T${people}${pets > 0 ? ` · 宠物 ${pets}` : ''} · ${scene.name}`,
    description: `${people} 人${pets > 0 ? `与 ${pets} 只宠物` : ''}同时在室的基础目标档（种子 ${seed}）`,
    mode: 'care',
    durationS: 30,
    actors,
    events: [],
  });
}
