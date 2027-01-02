// A 3D voxel occupancy model of one home: walls with openings and furniture on a regular grid.
import { polygonAreaM2, type Scene } from '@hearth/spec';
import { distPointSeg, pointInPolygon, segRectHit } from './geom.ts';

export const VOL_EMPTY = 0;
export const VOL_WALL = 1;
export const VOL_FURNITURE = 2;
/** Outside the home footprint or above the modelled height. */
export const VOL_OUTSIDE = 3;

export interface RoomVolume {
  roomId: string;
  name: string;
  /** Interior polygon area in square metres. */
  areaM2: number;
  ceilingM: number;
  volumeM3: number;
  /** Floor columns whose centre falls inside this room. */
  cells: number;
  /** Empty voxels below the room's ceiling. */
  airVoxels: number;
}

export interface VolumeModel {
  cellM: number;
  cols: number;
  rows: number;
  layers: number;
  heightM: number;
  /** Per voxel: VOL_EMPTY | VOL_WALL | VOL_FURNITURE, indexed as ((row * cols + col) * layers + layer). */
  kind: Uint8Array;
  /** Room index per floor column, −1 outside every room. */
  room: Int16Array;
  wallVoxels: number;
  furnitureVoxels: number;
  airVoxels: number;
  totalVoxels: number;
  rooms: RoomVolume[];
}

export interface VolumeSummary {
  cellM: number;
  cols: number;
  rows: number;
  layers: number;
  heightM: number;
  totalVoxels: number;
  wallVoxels: number;
  furnitureVoxels: number;
  airVoxels: number;
  solidFraction: number;
  rooms: RoomVolume[];
}

const clampInt = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function buildVolumeModel(scene: Scene, cellM = 0.25): VolumeModel {
  if (!Number.isFinite(cellM) || cellM <= 0) throw new Error('cellM 必须是大于 0 的有限数');
  const cols = Math.max(1, Math.ceil(scene.size[0] / cellM));
  const rows = Math.max(1, Math.ceil(scene.size[1] / cellM));
  let heightM = 0;
  for (const r of scene.rooms) heightM = Math.max(heightM, r.ceilingM);
  for (const w of scene.walls) heightM = Math.max(heightM, w.heightM);
  for (const f of scene.furniture) heightM = Math.max(heightM, f.heightM);
  if (heightM <= 0) heightM = 2.7;
  const layers = Math.max(1, Math.ceil(heightM / cellM));
  const n = cols * rows;
  const kind = new Uint8Array(n * layers);
  const room = new Int16Array(n).fill(-1);

  for (let iy = 0; iy < rows; iy++) {
    const y = iy * cellM + cellM / 2;
    for (let ix = 0; ix < cols; ix++) {
      const x = ix * cellM + cellM / 2;
      const r = scene.rooms.findIndex((rm) => pointInPolygon(x, y, rm.polygon));
      if (r >= 0) room[iy * cols + ix] = r;
    }
  }

  for (const wall of scene.walls) {
    const [ax, ay] = wall.a;
    const [bx, by] = wall.b;
    const half = wall.thicknessM / 2;
    const ix0 = clampInt(Math.floor((Math.min(ax, bx) - half) / cellM), 0, cols - 1);
    const ix1 = clampInt(Math.floor((Math.max(ax, bx) + half) / cellM), 0, cols - 1);
    const iy0 = clampInt(Math.floor((Math.min(ay, by) - half) / cellM), 0, rows - 1);
    const iy1 = clampInt(Math.floor((Math.max(ay, by) + half) / cellM), 0, rows - 1);
    const op = wall.opening;
    for (let iy = iy0; iy <= iy1; iy++) {
      for (let ix = ix0; ix <= ix1; ix++) {
        const x0 = ix * cellM;
        const y0 = iy * cellM;
        const hit = segRectHit(ax, ay, bx, by, [x0 - half, y0 - half, cellM + 2 * half, cellM + 2 * half]);
        if (!hit) continue;
        const proj = distPointSeg(x0 + cellM / 2, y0 + cellM / 2, ax, ay, bx, by);
        const base = (iy * cols + ix) * layers;
        for (let iz = 0; iz < layers; iz++) {
          const z0 = iz * cellM;
          if (z0 >= wall.heightM) break;
          if (op && op.state === 'open') {
            const zc = z0 + cellM / 2;
            if (proj.t >= op.from && proj.t <= op.to && zc >= op.sillM && zc <= op.headM) continue;
          }
          kind[base + iz] = VOL_WALL;
        }
      }
    }
  }

  for (const f of scene.furniture) {
    const [fx, fy, fw, fh] = f.rect;
    const ix0 = clampInt(Math.floor(fx / cellM), 0, cols - 1);
    const ix1 = clampInt(Math.floor((fx + fw - 1e-9) / cellM), 0, cols - 1);
    const iy0 = clampInt(Math.floor(fy / cellM), 0, rows - 1);
    const iy1 = clampInt(Math.floor((fy + fh - 1e-9) / cellM), 0, rows - 1);
    for (let iy = iy0; iy <= iy1; iy++) {
      if (iy * cellM >= fy + fh - 1e-9 || (iy + 1) * cellM <= fy + 1e-9) continue;
      for (let ix = ix0; ix <= ix1; ix++) {
        if (ix * cellM >= fx + fw - 1e-9 || (ix + 1) * cellM <= fx + 1e-9) continue;
        const base = (iy * cols + ix) * layers;
        for (let iz = 0; iz < layers; iz++) {
          if (iz * cellM >= f.heightM) break;
          if (kind[base + iz] === VOL_EMPTY) kind[base + iz] = VOL_FURNITURE;
        }
      }
    }
  }

  let wallVoxels = 0;
  let furnitureVoxels = 0;
  let airVoxels = 0;
  const roomAir = scene.rooms.map(() => 0);
  const roomCells = scene.rooms.map(() => 0);
  for (let col = 0; col < n; col++) {
    const r = room[col] ?? -1;
    if (r >= 0) roomCells[r] = (roomCells[r] ?? 0) + 1;
    const ceiling = r >= 0 ? (scene.rooms[r]?.ceilingM ?? heightM) : 0;
    const base = col * layers;
    for (let iz = 0; iz < layers; iz++) {
      const k = kind[base + iz] ?? VOL_EMPTY;
      if (k === VOL_WALL) wallVoxels++;
      else if (k === VOL_FURNITURE) furnitureVoxels++;
      else if (r >= 0 && iz * cellM < ceiling) {
        airVoxels++;
        roomAir[r] = (roomAir[r] ?? 0) + 1;
      }
    }
  }
  const rooms: RoomVolume[] = scene.rooms.map((r, index) => {
    const areaM2 = polygonAreaM2(r.polygon);
    return {
      roomId: r.id,
      name: r.name,
      areaM2,
      ceilingM: r.ceilingM,
      volumeM3: areaM2 * r.ceilingM,
      cells: roomCells[index] ?? 0,
      airVoxels: roomAir[index] ?? 0,
    };
  });
  return {
    cellM, cols, rows, layers, heightM, kind, room,
    wallVoxels, furnitureVoxels, airVoxels, totalVoxels: n * layers, rooms,
  };
}

/** Occupancy at voxel coordinates; VOL_OUTSIDE beyond the model bounds. */
export function volumeVoxelAt(model: VolumeModel, ix: number, iy: number, iz: number): number {
  if (ix < 0 || iy < 0 || iz < 0 || ix >= model.cols || iy >= model.rows || iz >= model.layers) return VOL_OUTSIDE;
  return model.kind[(iy * model.cols + ix) * model.layers + iz] ?? VOL_OUTSIDE;
}

/** Occupancy at a world point: x, y on the floor plan and h above the floor. */
export function occupancyAt(model: VolumeModel, x: number, y: number, h: number): number {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(h)) return VOL_OUTSIDE;
  if (h < 0 || h >= model.heightM) return VOL_OUTSIDE;
  const ix = Math.floor(x / model.cellM);
  const iy = Math.floor(y / model.cellM);
  const iz = Math.floor(h / model.cellM);
  if (ix < 0 || iy < 0 || iz < 0 || ix >= model.cols || iy >= model.rows || iz >= model.layers) return VOL_OUTSIDE;
  const k = volumeVoxelAt(model, ix, iy, iz);
  if (k !== VOL_EMPTY) return k;
  return (model.room[iy * model.cols + ix] ?? -1) < 0 ? VOL_OUTSIDE : VOL_EMPTY;
}

/** True only for empty air inside a room. */
export function isVolumeAir(model: VolumeModel, x: number, y: number, h: number): boolean {
  return occupancyAt(model, x, y, h) === VOL_EMPTY;
}

/** Compact summary of the voxel model; the arrays stay on the model itself. */
export function volumeSummary(model: VolumeModel): VolumeSummary {
  const solid = model.wallVoxels + model.furnitureVoxels;
  return {
    cellM: model.cellM,
    cols: model.cols,
    rows: model.rows,
    layers: model.layers,
    heightM: model.heightM,
    totalVoxels: model.totalVoxels,
    wallVoxels: model.wallVoxels,
    furnitureVoxels: model.furnitureVoxels,
    airVoxels: model.airVoxels,
    solidFraction: model.totalVoxels === 0 ? 0 : solid / model.totalVoxels,
    rooms: model.rooms,
  };
}
