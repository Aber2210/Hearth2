// Link quality: how well one sensor at one placement observes one point on a body.
// q = field of view × range × path (walls, furniture, noise), masked by privacy. One formula per coverage shape.
import { interferenceDb, type TechType } from '@hearth/catalog';
import type { Placement, Point, Rect } from '@hearth/spec';
import { angleDiffDeg, distPointSeg, pointInRect } from './geom.ts';
import { privacyMaxAt, type PhysicsContext } from './context.ts';
import { traceRay } from './trace.ts';

const DEG = 180 / Math.PI;
export const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** A portal sensor reports the door or window it sits on, plus whoever steps through within this radius. */
export const PORTAL_RADIUS_M = 1.5;

/** A point on a body: floor-plan position and height of the body centre above the floor. */
export interface Target {
  x: number;
  y: number;
  h: number;
}

export interface LinkQuality {
  /** Overall quality in [0, 1]; below QUALITY_FLOOR (coverage.ts) a link is treated as absent. */
  q: number;
  fov: number;
  range: number;
  path: number;
  distanceM: number;
  wallsDb: number;
  furnitureDb: number;
  noiseDb: number;
}

const zero = (distanceM: number): LinkQuality => ({
  q: 0, fov: 0, range: 0, path: 0, distanceM, wallsDb: 0, furnitureDb: 0, noiseDb: 0,
});

const full = (distanceM: number): LinkQuality => ({
  q: 1, fov: 1, range: 1, path: 1, distanceM, wallsDb: 0, furnitureDb: 0, noiseDb: 0,
});

const rangeFactor = (d: number, nominal: number, max: number) => (d <= nominal ? 1 : clamp01((max - d) / (max - nominal)));

/** 1 well inside the beam, falling to 0 over a soft rim near the edge. */
function softEdge(halfDeg: number, offsetDeg: number): number {
  if (offsetDeg >= halfDeg) return 0;
  return clamp01((halfDeg - offsetDeg) / Math.min(10, halfDeg * 0.3));
}

/** The dominant interferer: the largest loss any single source adds at the body or at the sensor. */
function noiseAt(ctx: PhysicsContext, tech: TechType, target: Target, sensor: Point): number {
  let worst = 0;
  for (const src of ctx.interference) {
    const dBody = Math.hypot(target.x - src.pos[0], target.y - src.pos[1]);
    const dSensor = Math.hypot(sensor[0] - src.pos[0], sensor[1] - src.pos[1]);
    worst = Math.max(worst, interferenceDb(src, tech, dBody), interferenceDb(src, tech, dSensor));
  }
  return worst;
}

/** How much of the signal survives walls, furniture and noise. Radio spends a decibel budget; the rest is blocked or not. */
function pathFactor(tech: TechType, trace: { clear: number; wallsDb: number; furnitureDb: number }, noiseDb: number, budgetDb: number): number {
  if (tech.wave === 'radio' || tech.wave === 'field') {
    return budgetDb > 0 ? clamp01(1 - (trace.wallsDb + trace.furnitureDb + noiseDb) / budgetDb) : 0;
  }
  return trace.clear * clamp01(1 - noiseDb / 12);
}

function zoneRect(p: Placement, ctx: PhysicsContext): Rect | undefined {
  if (p.region) return p.region;
  return ctx.furniture.find((f) => f.id === p.furnitureId)?.rect;
}

/**
 * Quality of the link from `p` (a sensor of technology `tech`) to `target`.
 * `partner` is the other end of a link-type device (the transmitter for a CSI receiver).
 */
export function evaluateLink(ctx: PhysicsContext, p: Placement, tech: TechType, target: Target, partner?: Point): LinkQuality {
  const sx = p.pos[0];
  const sy = p.pos[1];
  const sh = p.heightM;
  const dxy = Math.hypot(target.x - sx, target.y - sy);
  const d3 = Math.hypot(dxy, target.h - sh);

  // Privacy is a hard mask rather than physics: a sensor may physically see a zone, but the system drops that data.
  if (privacyMaxAt(ctx, target.x, target.y) < tech.privacy.intrusion) return zero(d3);

  const c = tech.coverage;
  if (c.type === 'personal' || c.type === 'house') return full(d3);
  if (c.type === 'portal') return dxy <= PORTAL_RADIUS_M ? full(d3) : zero(d3);
  if (c.type === 'zone') {
    const rect = zoneRect(p, ctx);
    return rect !== undefined && pointInRect(target.x, target.y, rect) ? full(d3) : zero(d3);
  }
  if (c.type === 'structural') {
    // Structure-borne vibration ignores walls; only distance and other vibration sources matter.
    const range = rangeFactor(dxy, c.nominalRangeM, c.maxRangeM);
    const noiseDb = noiseAt(ctx, tech, target, p.pos);
    const path = clamp01(1 - noiseDb / 10);
    return { q: range * path, fov: 1, range, path, distanceM: d3, wallsDb: 0, furnitureDb: 0, noiseDb };
  }

  switch (c.type) {
    case 'cone':
    case 'ceiling': {
      const range = rangeFactor(d3, c.nominalRangeM, c.maxRangeM);
      if (range <= 0) return { ...zero(d3), fov: 1 };
      const elevation = Math.atan2(target.h - sh, Math.max(dxy, 1e-6)) * DEG;
      const fov =
        c.type === 'ceiling'
          ? softEdge(c.fovDeg / 2, Math.abs(angleDiffDeg(elevation, -90)))
          : softEdge(c.fovDeg / 2, Math.abs(angleDiffDeg(Math.atan2(target.y - sy, target.x - sx) * DEG, p.yawDeg))) *
            softEdge(c.vfovDeg / 2, Math.abs(angleDiffDeg(elevation, -p.tiltDeg)));
      if (fov <= 0) return { ...zero(d3), fov: 0, range };
      const trace = traceRay(ctx, sx, sy, sh, target.x, target.y, target.h, tech.wave, tech.freqGHz);
      const noiseDb = noiseAt(ctx, tech, target, p.pos);
      const path = pathFactor(tech, trace, noiseDb, c.lossBudgetDb);
      return {
        q: fov * range * path, fov, range, path, distanceM: d3,
        wallsDb: trace.wallsDb, furnitureDb: trace.furnitureDb, noiseDb,
      };
    }
    case 'radial':
    case 'anchor': {
      const range = rangeFactor(dxy, c.nominalRangeM, c.maxRangeM);
      if (range <= 0) return { ...zero(d3), fov: 1 };
      const trace = traceRay(ctx, sx, sy, sh, target.x, target.y, target.h, tech.wave, tech.freqGHz);
      const noiseDb = noiseAt(ctx, tech, target, p.pos);
      const path = pathFactor(tech, trace, noiseDb, c.lossBudgetDb);
      return {
        q: range * path, fov: 1, range, path, distanceM: d3,
        wallsDb: trace.wallsDb, furnitureDb: trace.furnitureDb, noiseDb,
      };
    }
    case 'link': {
      // A person is sensed by how much they disturb the Fresnel zone around the transmitter–receiver line.
      if (partner === undefined) return zero(d3);
      const dLink = Math.hypot(partner[0] - sx, partner[1] - sy);
      if (dLink > c.maxLinkM || dLink < 1e-6) return zero(d3);
      const { d: off, t: u } = distPointSeg(target.x, target.y, sx, sy, partner[0], partner[1]);
      if (u <= 0.03 || u >= 0.97) return zero(d3);
      const lambda = tech.freqGHz === undefined ? 0.06 : 0.3 / tech.freqGHz;
      const halfWidth = c.sensingWidthM * Math.min(2, Math.max(0.5, Math.sqrt((lambda * dLink) / 0.36)));
      const fov = clamp01(1 - (off / halfWidth) ** 2);
      if (fov <= 0) return { ...zero(d3), fov: 0 };
      const linkHeight = 1;
      const ends = traceRay(ctx, sx, sy, linkHeight, partner[0], partner[1], linkHeight, tech.wave, tech.freqGHz);
      const toTx = traceRay(ctx, target.x, target.y, target.h, partner[0], partner[1], linkHeight, tech.wave, tech.freqGHz);
      const toRx = traceRay(ctx, target.x, target.y, target.h, sx, sy, linkHeight, tech.wave, tech.freqGHz);
      const noiseDb = noiseAt(ctx, tech, target, p.pos);
      const budget = Math.max(c.lossBudgetDb, 1e-6);
      const health = Math.max(0.3, 1 - (ends.wallsDb + ends.furnitureDb) / (2 * budget));
      const coupling = clamp01(1 - Math.max(toTx.wallsDb + toTx.furnitureDb, toRx.wallsDb + toRx.furnitureDb) / budget);
      const path = clamp01(health * coupling * (1 - noiseDb / budget));
      return {
        q: fov * path, fov, range: 1 - dLink / c.maxLinkM, path, distanceM: d3,
        wallsDb: Math.max(toTx.wallsDb, toRx.wallsDb),
        furnitureDb: Math.max(toTx.furnitureDb, toRx.furnitureDb),
        noiseDb,
      };
    }
    default:
      return zero(d3);
  }
}
