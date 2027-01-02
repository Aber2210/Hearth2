// 2D projection of the 3D adaptive deployment coverage for the planner canvas (F3-09, WU-204).
// Pure helpers: aggregate monitored 3D targets into flat cells with the highest fused level per cell.
import type { VoxelOverlay } from '../recon/voxel.ts';

export interface AdaptiveHeatTile {
  col: number;
  row: number;
  /** Highest fused level in the cell, clamped to 0–5. */
  level: number;
}

export interface AdaptiveHeatLayer {
  cellM: number;
  /** Sorted row then col; fresh objects, deterministic for a given overlay. */
  tiles: AdaptiveHeatTile[];
}

/**
 * Project a Web 3D overlay onto the planner's 2D floor plan: monitored (`required`) targets with finite
 * coordinates and levels contribute their maximum clamped level per `stats.cellM` cell (WU-204).
 */
export function projectAdaptiveHeat(overlay: VoxelOverlay): AdaptiveHeatLayer {
  const cellM = overlay.stats.cellM;
  if (!Number.isFinite(cellM) || cellM <= 0) throw new Error('cellM 必须是大于 0 的有限数');
  const byCell = new Map<string, AdaptiveHeatTile>();
  for (const target of overlay.targets) {
    if (!target.required) continue;
    if (!Number.isFinite(target.x) || !Number.isFinite(target.y) || !Number.isFinite(target.level)) continue;
    const col = Math.floor(target.x / cellM);
    const row = Math.floor(target.y / cellM);
    const key = `${col}:${row}`;
    const level = Math.max(0, Math.min(5, target.level));
    const existing = byCell.get(key);
    if (!existing) byCell.set(key, { col, row, level });
    else if (level > existing.level) existing.level = level;
  }
  const tiles = [...byCell.values()].sort((a, b) => a.row - b.row || a.col - b.col);
  return { cellM, tiles };
}
