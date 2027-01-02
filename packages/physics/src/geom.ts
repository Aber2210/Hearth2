// 2-D geometry on the floor plan: segments, rectangles, polygons. Pure functions, no allocation in hot paths.
import type { Point, Rect } from '@hearth/spec';

export interface SegmentHit {
  /** Fraction along the ray A→B. */
  s: number;
  /** Fraction along the segment C→D. */
  t: number;
}

/** Where the segment A→B crosses the segment C→D, or null. End-point touches do not count. */
export function segSegHit(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number): SegmentHit | null {
  const rx = bx - ax;
  const ry = by - ay;
  const sx = dx - cx;
  const sy = dy - cy;
  const denom = rx * sy - ry * sx;
  if (Math.abs(denom) < 1e-12) return null;
  const qx = cx - ax;
  const qy = cy - ay;
  const s = (qx * sy - qy * sx) / denom;
  const t = (qx * ry - qy * rx) / denom;
  if (s <= 1e-6 || s >= 1 - 1e-6 || t < -1e-6 || t > 1 + 1e-6) return null;
  return { s, t };
}

/** The part of the segment A→B that lies inside `rect` as [enter, exit] fractions, or null if it only touches. */
export function segRectHit(ax: number, ay: number, bx: number, by: number, rect: Rect): [number, number] | null {
  const [rx, ry, rw, rh] = rect;
  const dx = bx - ax;
  const dy = by - ay;
  let t0 = 0;
  let t1 = 1;
  const clip = (p: number, q: number): boolean => {
    if (p === 0) return q >= 0;
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };
  if (!clip(-dx, ax - rx)) return null;
  if (!clip(dx, rx + rw - ax)) return null;
  if (!clip(-dy, ay - ry)) return null;
  if (!clip(dy, ry + rh - ay)) return null;
  if (t0 >= t1 - 1e-9) return null;
  return [t0, t1];
}

export function pointInRect(x: number, y: number, rect: Rect): boolean {
  const [rx, ry, rw, rh] = rect;
  return x >= rx - 1e-9 && x <= rx + rw + 1e-9 && y >= ry - 1e-9 && y <= ry + rh + 1e-9;
}

/** Even-odd rule; boundaries are not guaranteed either way. */
export function pointInPolygon(x: number, y: number, poly: readonly Point[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const pi = poly[i];
    const pj = poly[j];
    if (!pi || !pj) continue;
    const [xi, yi] = pi;
    const [xj, yj] = pj;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Shortest distance from a point to the segment A→B, and where the foot lands (`t` clamped to [0, 1]). */
export function distPointSeg(px: number, py: number, ax: number, ay: number, bx: number, by: number): { d: number; t: number } {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 < 1e-12 ? 0 : Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / len2));
  return { d: Math.hypot(px - (ax + t * dx), py - (ay + t * dy)), t };
}

/** Signed smallest difference between two angles in degrees, in (−180, 180]. */
export function angleDiffDeg(a: number, b: number): number {
  return ((a - b + 540) % 360) - 180;
}
