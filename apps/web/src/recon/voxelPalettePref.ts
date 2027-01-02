// Local persistence for the 3D coverage heat palette (WU-170): safe against missing, throwing or
// malformed storage so the view always falls back to the default palette.
import type { VoxelPalette } from './voxel.ts';

export const VOXEL_PALETTE_STORAGE_KEY = 'hearth.voxelPalette';

export interface PaletteStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Only the two known palette ids are accepted; everything else falls back to default. */
export function parseVoxelPalette(value: unknown): VoxelPalette {
  return value === 'colorblind' ? 'colorblind' : 'default';
}

/** Read the saved palette; missing/broken storage returns default without throwing. */
export function loadVoxelPalette(storage: PaletteStorage | null | undefined): VoxelPalette {
  if (!storage) return 'default';
  try {
    return parseVoxelPalette(storage.getItem(VOXEL_PALETTE_STORAGE_KEY));
  } catch {
    return 'default';
  }
}

/** Persist the selected palette; returns false instead of throwing when storage is unavailable. */
export function saveVoxelPalette(palette: VoxelPalette, storage: PaletteStorage | null | undefined): boolean {
  if (!storage) return false;
  try {
    storage.setItem(VOXEL_PALETTE_STORAGE_KEY, parseVoxelPalette(palette));
    return true;
  } catch {
    return false;
  }
}
