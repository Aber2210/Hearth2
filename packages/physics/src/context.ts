// Everything the link models need about one home, prepared once and reused by planner, simulator and renderer.
import type { Furniture, Interference, Point, Scene, Wall } from '@hearth/spec';
import { pointInPolygon } from './geom.ts';
import { buildGrid, type NavGrid } from './grid.ts';

export interface PrivacyMask {
  polygon: readonly Point[];
  maxIntrusion: number;
}

export interface PhysicsContext {
  scene: Scene;
  grid: NavGrid;
  walls: readonly Wall[];
  furniture: readonly Furniture[];
  interference: readonly Interference[];
  privacy: readonly PrivacyMask[];
}

export function buildContext(scene: Scene, cellM = 0.25): PhysicsContext {
  return {
    scene,
    grid: buildGrid(scene, cellM),
    walls: scene.walls,
    furniture: scene.furniture,
    interference: scene.interference,
    privacy: scene.privacyZones.map((z) => ({ polygon: z.polygon, maxIntrusion: z.maxIntrusion })),
  };
}

/** Highest sensor intrusion level allowed to observe this point; 5 where there is no privacy zone. */
export function privacyMaxAt(ctx: PhysicsContext, x: number, y: number): number {
  let max = 5;
  for (const z of ctx.privacy) {
    if (z.maxIntrusion < max && pointInPolygon(x, y, z.polygon)) max = z.maxIntrusion;
  }
  return max;
}
