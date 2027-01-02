// Ray tracing between a sensor and a point on the body: which walls and furniture the path crosses, at what cost.
import { furnitureRfDb, obliquityFactor, passesMaterial, wallAttenuationDb } from '@hearth/catalog';
import type { Wave } from '@hearth/catalog';
import { pointInRect, segRectHit, segSegHit } from './geom.ts';
import type { PhysicsContext } from './context.ts';

export interface RayTrace {
  /** Fraction of the path that is optically clear: 1 unobstructed, 0 behind an opaque wall. */
  clear: number;
  /** Radio loss through walls and door/window leaves, in dB. */
  wallsDb: number;
  /** Radio loss through furniture, in dB. */
  furnitureDb: number;
  blocked: boolean;
}

const radioLike = (wave: Wave) => wave === 'radio' || wave === 'field';

/**
 * Trace from (ax, ay, ah) to (bx, by, bh).
 * Radio adds up decibels and keeps going; light, heat and sound stop at the first thing they cannot pass.
 * Furniture the target itself rests on is skipped.
 */
export function traceRay(
  ctx: PhysicsContext,
  ax: number, ay: number, ah: number,
  bx: number, by: number, bh: number,
  wave: Wave,
  freqGHz: number | undefined,
): RayTrace {
  const dx = bx - ax;
  const dy = by - ay;
  if (Math.hypot(dx, dy) < 1e-6) return { clear: 1, wallsDb: 0, furnitureDb: 0, blocked: false };
  const ux = dx / Math.hypot(dx, dy);
  const uy = dy / Math.hypot(dx, dy);
  let clear = 1;
  let wallsDb = 0;
  let furnitureDb = 0;

  for (const wall of ctx.walls) {
    const hit = segSegHit(ax, ay, bx, by, wall.a[0], wall.a[1], wall.b[0], wall.b[1]);
    if (!hit) continue;
    const { s, t } = hit;
    const h = ah + s * (bh - ah);
    const op = wall.opening;
    const inOpening = op !== null && t >= op.from && t <= op.to && h >= op.sillM && h <= op.headM;
    if (inOpening && op.state === 'open') continue;
    const material = inOpening ? op.leafMaterial : wall.material;
    if (radioLike(wave)) {
      if (freqGHz === undefined) continue;
      const wdx = wall.b[0] - wall.a[0];
      const wdy = wall.b[1] - wall.a[1];
      const cosIncidence = Math.abs(ux * wdy - uy * wdx) / Math.max(1e-9, Math.hypot(wdx, wdy));
      wallsDb += wallAttenuationDb(material, freqGHz, inOpening ? undefined : wall.thicknessM) * obliquityFactor(cosIncidence);
      continue;
    }
    // Contact and whole-house sensing never ray-trace in practice; if they do, walls are irrelevant to them.
    if (wave === 'contact' || wave === 'none') continue;
    if (inOpening && passesMaterial(wave, material)) {
      clear *= 0.85;
      continue;
    }
    if (!inOpening && passesMaterial(wave, material)) {
      clear *= 0.95;
      continue;
    }
    return { clear: 0, wallsDb, furnitureDb, blocked: true };
  }

  for (const f of ctx.furniture) {
    // The piece the target rests on is where the body is, not something in the way.
    if (pointInRect(bx, by, f.rect)) continue;
    const span = segRectHit(ax, ay, bx, by, f.rect);
    if (!span) continue;
    const [s0, s1] = span;
    const h0 = ah + s0 * (bh - ah);
    const h1 = ah + s1 * (bh - ah);
    const lo = Math.min(h0, h1);
    const hi = Math.max(h0, h1);
    const top = f.heightM;
    if (top <= lo) continue;
    const fraction = top >= hi ? 1 : (top - lo) / (hi - lo);
    if (radioLike(wave)) {
      if (freqGHz === undefined) continue;
      furnitureDb += furnitureRfDb(f.rfDensity, freqGHz) * fraction;
    } else {
      clear *= 1 - 0.85 * fraction;
    }
  }
  return { clear, wallsDb, furnitureDb, blocked: clear <= 0 };
}
