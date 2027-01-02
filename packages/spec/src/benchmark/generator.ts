// Seeded benchmark generator (WU-019): composes fixed homes/overlays into reproducible cases.
import { Scene } from '../scene.ts';
import { Scenario as ScenarioSchema, type Scenario } from '../scenario.ts';
import { ENVIRONMENT_PROFILES, MATERIAL_OVERLAYS, applyEnvironmentProfile, applyMaterialOverlay } from './overlays.ts';
import type { EnvironmentId, MaterialOverlayId } from './overlays.ts';
import { HOME_IDS, HOME_SPECS, benchmarkHome } from './homes.ts';
import type { HomeId } from './homes.ts';
import { MAX_PETS, MAX_TARGETS, targetScenario } from './targets.ts';

export const AREA_BANDS = ['25-40', '40-60', '60-95', '95-140', '140-200'] as const;
export type AreaBand = (typeof AREA_BANDS)[number];

const BAND_LIMITS: Record<AreaBand, [number, number]> = {
  '25-40': [25, 40],
  '40-60': [40, 60],
  '60-95': [60, 95],
  '95-140': [95, 140],
  '140-200': [140, 200],
};

export interface GeneratorRequest {
  seed: number;
  /** Explicit home, or filter by area band / room count / bedroom count. */
  home?: HomeId;
  areaBand?: AreaBand;
  minRooms?: number;
  maxRooms?: number;
  minBedrooms?: number;
  maxBedrooms?: number;
  material?: MaterialOverlayId;
  environment?: EnvironmentId;
  /** 0-8 people; omitted picks deterministically from 0-8. */
  people?: number;
  /** 0-2 pets (F5-08); integrated into the target scenario as pet actors. */
  pets?: number;
}

export interface GeneratedCase {
  seed: number;
  homeId: HomeId;
  material: MaterialOverlayId;
  environment: EnvironmentId;
  scene: Scene;
  scenario: Scenario;
}

/** Small deterministic 32-bit PRNG (mulberry32); same seed always yields the same case. */
function rngFrom(seed: number): () => number {
  let a = (seed ^ 0x9e3779b9) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rng: () => number, items: readonly T[], label: string): T {
  if (items.length === 0) throw new Error(`no ${label} available`);
  const i = Math.min(items.length - 1, Math.floor(rng() * items.length));
  return items[i]!;
}

function candidateHomes(req: GeneratorRequest): HomeId[] {
  let ids: HomeId[] = req.home ? [req.home] : [...HOME_IDS];
  if (!req.home) {
    ids = ids.filter((id) => {
      const spec = HOME_SPECS.find((s) => s.id === id)!;
      if (req.areaBand) {
        const [lo, hi] = BAND_LIMITS[req.areaBand];
        if (spec.areaMaxM2 <= lo || spec.areaMinM2 >= hi) return false;
      }
      if (req.minRooms !== undefined && spec.rooms < req.minRooms) return false;
      if (req.maxRooms !== undefined && spec.rooms > req.maxRooms) return false;
      if (req.minBedrooms !== undefined && spec.bedrooms < req.minBedrooms) return false;
      if (req.maxBedrooms !== undefined && spec.bedrooms > req.maxBedrooms) return false;
      return true;
    });
  }
  return ids;
}

function openingEvent(scene: Scene, seed: number): { id: string; openAt: number; closeAt: number } | undefined {
  const door = scene.walls.find((w) => w.opening?.kind === 'door');
  if (!door?.opening) return undefined;
  return { id: door.opening.id, openAt: 3 + (seed % 5), closeAt: 3 + (seed % 5) + 6 };
}

/**
 * Generate one deterministic benchmark case. The same request (seed + constraints) always yields the
 * same scene and scenario; changing the seed varies home, material, environment and target count.
 */
export function generateCase(req: GeneratorRequest): GeneratedCase {
  if (!Number.isInteger(req.seed)) throw new Error('seed must be an integer');
  if (req.pets !== undefined && (!Number.isInteger(req.pets) || req.pets < 0 || req.pets > MAX_PETS)) {
    throw new Error(`pets must be an integer between 0 and ${MAX_PETS}`);
  }
  const pets = req.pets ?? 0;
  if (req.people !== undefined && (!Number.isInteger(req.people) || req.people < 0 || req.people > MAX_TARGETS)) {
    throw new Error(`people must be an integer between 0 and ${MAX_TARGETS}`);
  }
  const rng = rngFrom(req.seed);
  const homes = candidateHomes(req);
  if (homes.length === 0) throw new Error('no home matches the requested constraints');
  const homeId = req.home ?? pick(rng, homes, 'home');
  const material = req.material ?? pick(rng, Object.keys(MATERIAL_OVERLAYS) as MaterialOverlayId[], 'material overlay');
  const environment = req.environment ?? pick(rng, Object.keys(ENVIRONMENT_PROFILES) as EnvironmentId[], 'environment profile');
  if (!(material in MATERIAL_OVERLAYS)) throw new Error(`unknown material overlay ${material}`);
  if (!(environment in ENVIRONMENT_PROFILES)) throw new Error(`unknown environment profile ${environment}`);
  if (req.home) {
    const spec = HOME_SPECS.find((s) => s.id === homeId);
    if (!spec) throw new Error(`unknown home ${homeId}`);
  }
  const people = req.people ?? Math.floor(rng() * (MAX_TARGETS + 1));

  let scene = benchmarkHome(homeId);
  scene = applyMaterialOverlay(scene, material);
  scene = applyEnvironmentProfile(scene, environment);
  scene = Scene.parse({ ...scene, provenance: { ...scene.provenance, 'benchmark.generated': { source: 'default', confidence: 1, note: `seed ${req.seed}` } } });

  const base = targetScenario(scene, people, req.seed, pets);
  const timing = openingEvent(scene, req.seed);
  const events = [...base.events];
  if (timing) {
    events.push({ atS: timing.openAt, kind: 'opening', openingId: timing.id, state: 'open' });
    events.push({ atS: timing.closeAt, kind: 'opening', openingId: timing.id, state: 'closed' });
  }
  const microwave = scene.interference.find((s) => s.kind === 'microwave');
  if (microwave) {
    events.push({ atS: 2, kind: 'interference', interferenceId: microwave.id, strength: 0.9 });
    events.push({ atS: 12, kind: 'interference', interferenceId: microwave.id, strength: 0.1 });
  }
  const scenario = ScenarioSchema.parse({ ...base, events });
  return { seed: req.seed, homeId, material, environment, scene, scenario };
}
