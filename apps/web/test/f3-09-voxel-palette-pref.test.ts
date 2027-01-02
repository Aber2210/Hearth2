// F3-09 3D coverage palette preference persistence (WU-170): storage round-trip, fallbacks and
// malformed/throwing storage never break the view.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  VOXEL_PALETTE_STORAGE_KEY, loadVoxelPalette, parseVoxelPalette, saveVoxelPalette, type PaletteStorage,
} from '../src/recon/voxelPalettePref.ts';

test('F3-09 palette preference parsing and loading tolerate missing or throwing storage (WU-170)', () => {
  assert.equal(VOXEL_PALETTE_STORAGE_KEY, 'hearth.voxelPalette');
  assert.equal(parseVoxelPalette('colorblind'), 'colorblind');
  assert.equal(parseVoxelPalette('default'), 'default');
  assert.equal(parseVoxelPalette('unknown'), 'default');
  assert.equal(parseVoxelPalette(null), 'default');
  assert.equal(parseVoxelPalette(undefined), 'default');
  assert.equal(parseVoxelPalette(1), 'default');

  const memory = new Map<string, string>([[VOXEL_PALETTE_STORAGE_KEY, 'colorblind']]);
  const storage: PaletteStorage = {
    getItem: (key) => memory.get(key) ?? null,
    setItem: (key, value) => { memory.set(key, value); },
  };
  assert.equal(loadVoxelPalette(storage), 'colorblind');
  assert.equal(loadVoxelPalette(null), 'default');
  assert.equal(loadVoxelPalette(undefined), 'default');
  assert.equal(loadVoxelPalette({ getItem: () => null, setItem: () => undefined }), 'default');
  assert.equal(loadVoxelPalette({ getItem: () => 'garbage', setItem: () => undefined }), 'default');
  const throwing: PaletteStorage = {
    getItem: () => { throw new Error('blocked'); },
    setItem: () => { throw new Error('blocked'); },
  };
  assert.equal(loadVoxelPalette(throwing), 'default');
  assert.equal(saveVoxelPalette('colorblind', throwing), false);
  assert.equal(saveVoxelPalette('colorblind', null), false);
});

test('F3-09 palette preference saves and reloads both palettes in one key (WU-170)', () => {
  const data = new Map<string, string>();
  const writes: [string, string][] = [];
  const storage: PaletteStorage = {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => { writes.push([key, value]); data.set(key, value); },
  };
  assert.equal(saveVoxelPalette('colorblind', storage), true);
  assert.equal(loadVoxelPalette(storage), 'colorblind');
  assert.deepEqual(writes, [[VOXEL_PALETTE_STORAGE_KEY, 'colorblind']]);
  assert.equal(saveVoxelPalette('default', storage), true);
  assert.equal(loadVoxelPalette(storage), 'default');
  assert.deepEqual(writes, [[VOXEL_PALETTE_STORAGE_KEY, 'colorblind'], [VOXEL_PALETTE_STORAGE_KEY, 'default']]);
  assert.equal(saveVoxelPalette('bogus' as never, storage), true);
  assert.equal(loadVoxelPalette(storage), 'default');
  assert.equal(data.size, 1);
});
