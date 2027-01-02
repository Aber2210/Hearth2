// A raster over the floor plan: which cells a person can occupy, which room and privacy zone they belong to.
import { pointInPolygon, pointInRect } from './geom.ts';
import type { Scene } from '@hearth/spec';

export const CELL_VOID = 0;
/** Floor a person can stand or lie on. */
export const CELL_WALK = 1;
/** Inside a piece of furniture nobody lies on (wardrobe, table, toilet). */
export const CELL_BLOCKED = 2;
/** On top of a bed or sofa. */
export const CELL_REST = 3;

/** Height above the floor of the body centre for an upright (standing or sitting on a chair) person. */
export const UPRIGHT_HEIGHT_M = 1.0;
/** Height of the body centre of a person lying on the floor. */
export const DOWN_HEIGHT_M = 0.2;

export interface NavGrid {
  cellM: number;
  cols: number;
  rows: number;
  kind: Uint8Array;
  /** Room index per cell, −1 outside every room. */
  room: Int16Array;
  /** Strictest privacy ceiling among the zones covering the cell; 5 when none. */
  privacyMax: Uint8Array;
  /** Top of the furniture under a CELL_REST cell. */
  restHeight: Float32Array;
  /** Indices of walkable cells. */
  walk: Int32Array;
  /** Indices of walkable plus rest cells. */
  habitable: Int32Array;
  centerX(i: number): number;
  centerY(i: number): number;
}

export function buildGrid(scene: Scene, cellM = 0.25): NavGrid {
  const cols = Math.max(1, Math.ceil(scene.size[0] / cellM));
  const rows = Math.max(1, Math.ceil(scene.size[1] / cellM));
  const n = cols * rows;
  const kind = new Uint8Array(n);
  const room = new Int16Array(n).fill(-1);
  const privacyMax = new Uint8Array(n).fill(5);
  const restHeight = new Float32Array(n);
  const centerX = (i: number) => (i % cols) * cellM + cellM / 2;
  const centerY = (i: number) => (Math.floor(i / cols)) * cellM + cellM / 2;

  for (let i = 0; i < n; i++) {
    const x = centerX(i);
    const y = centerY(i);
    const r = scene.rooms.findIndex((rm) => pointInPolygon(x, y, rm.polygon));
    if (r < 0) continue;
    room[i] = r;
    kind[i] = CELL_WALK;
    const f = scene.furniture.find((fr) => pointInRect(x, y, fr.rect));
    if (f) {
      kind[i] = f.lieOn ? CELL_REST : CELL_BLOCKED;
      restHeight[i] = f.heightM;
    }
    for (const z of scene.privacyZones) {
      if (pointInPolygon(x, y, z.polygon) && z.maxIntrusion < (privacyMax[i] ?? 5)) privacyMax[i] = z.maxIntrusion;
    }
  }

  let walkCount = 0;
  let habitableCount = 0;
  for (let i = 0; i < n; i++) {
    if (kind[i] === CELL_WALK) walkCount++;
    if (kind[i] === CELL_WALK || kind[i] === CELL_REST) habitableCount++;
  }
  const walk = new Int32Array(walkCount);
  const habitable = new Int32Array(habitableCount);
  let w = 0;
  let h = 0;
  for (let i = 0; i < n; i++) {
    if (kind[i] === CELL_WALK) walk[w++] = i;
    if (kind[i] === CELL_WALK || kind[i] === CELL_REST) habitable[h++] = i;
  }

  return { cellM, cols, rows, kind, room, privacyMax, restHeight, walk, habitable, centerX, centerY };
}

/** Indices of the habitable cells of one room (or of the whole home for `any`). */
export function zoneCells(grid: NavGrid, scene: Scene, zoneId: string): Int32Array {
  const roomIndex = scene.rooms.findIndex((r) => r.id === zoneId);
  const hit = roomIndex < 0 ? (_i: number) => true : (i: number) => grid.room[i] === roomIndex;
  const out: number[] = [];
  for (const i of grid.habitable) if (hit(i)) out.push(i);
  return Int32Array.from(out);
}
