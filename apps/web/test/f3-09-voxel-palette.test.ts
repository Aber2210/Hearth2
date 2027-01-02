// F3-09 Web 3D coverage colour-vision-safe palette (WU-164): palette table, clamped heat colours, legend
// and export metadata stay in sync with the default palette.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  Plan, buildScene, makePlacement, type Furniture, type OpeningSpec, type Requirement, type RoomSpec, type Scene,
} from '@hearth/spec';
import {
  HEAT_COLORS, HEAT_COLORS_COLORBLIND, VOXEL_PALETTE_LABEL, buildVoxelOverlay, heatColor, heatPaletteColors,
  type VoxelPalette,
} from '../src/recon/voxel.ts';
import {
  VOXEL_LEGEND, buildVoxelExport, serializeVoxelOverlay, voxelExportFileName, voxelLegendFor,
} from '../src/recon/voxelExport.ts';

const ROOMS: RoomSpec[] = [
  { id: 'living', name: '客厅', kind: 'living', rect: [0, 0, 4.2, 3.6] },
  { id: 'bedroom', name: '卧室', kind: 'bedroom', rect: [4.2, 0, 3.2, 3.6] },
];
const OPENINGS: OpeningSpec[] = [{ id: 'door-bed', kind: 'door', rooms: ['living', 'bedroom'], at: 1.8, widthM: 0.9, state: 'open' }];
const BED: Furniture = {
  id: 'bed', name: '床', kind: 'bed', rect: [4.8, 0.6, 1.7, 2.0], heightM: 0.5, lieOn: true, rfDensity: 'low', color: '#e8dcc8',
};
const REQUIREMENTS: Requirement[] = [
  { id: 'living:fall', zoneId: 'living', capability: 'fall', minLevel: 2, weight: 1 },
  { id: 'bedroom:breathing', zoneId: 'bedroom', capability: 'breathing', minLevel: 2, weight: 1 },
];
const hex = (value: number): string => `#${value.toString(16).padStart(6, '0')}`;

function sceneOf(): Scene {
  return buildScene({ id: 'voxel-palette', name: '色阶测试', rooms: ROOMS, openings: OPENINGS, furniture: [BED], requirements: REQUIREMENTS });
}
function planOf(scene: Scene): Plan {
  return Plan.parse({
    schemaVersion: 1, sceneId: scene.id, seed: 0, placements: [
      makePlacement({ id: 'mat-living', techId: 'pressure-floor', mount: 'floor', pos: [2.1, 1.8], heightM: 0, region: [0, 0, 4.2, 3.6] }),
      makePlacement({ id: 'cap-bed', techId: 'capacitive', mount: 'furniture', pos: [5.65, 1.6], heightM: 0.5, furnitureId: 'bed' }),
    ], bom: [], totalCostCny: 0, requirements: [], overallScore: 0, privacy: { meanIntrusion: 0, violations: [] },
    modalityDiversity: 0, warnings: [], coverage: [], elapsedMs: 0,
  });
}

test('F3-09 default and colour-vision-safe palettes map 0–5 levels consistently (WU-164)', () => {
  assert.deepEqual(VOXEL_PALETTE_LABEL, { default: '默认色阶', colorblind: '色盲友好' });
  assert.deepEqual([...HEAT_COLORS_COLORBLIND], [0x999999, 0xd55e00, 0xe69f00, 0xf0e442, 0x56b4e9, 0x009e73]);
  assert.equal(new Set(HEAT_COLORS_COLORBLIND).size, 6);
  assert.equal(new Set(HEAT_COLORS).size, 6);
  assert.deepEqual(heatPaletteColors(), HEAT_COLORS);
  assert.deepEqual(heatPaletteColors('default'), HEAT_COLORS);
  assert.deepEqual(heatPaletteColors('colorblind'), HEAT_COLORS_COLORBLIND);
  assert.deepEqual(heatPaletteColors('unknown' as VoxelPalette), HEAT_COLORS);
  for (let level = 0; level <= 5; level++) {
    assert.equal(heatColor(level), HEAT_COLORS[level]);
    assert.equal(heatColor(level, 'colorblind'), HEAT_COLORS_COLORBLIND[level]);
  }
  assert.equal(heatColor(-1, 'colorblind'), HEAT_COLORS_COLORBLIND[0]);
  assert.equal(heatColor(9.4, 'colorblind'), HEAT_COLORS_COLORBLIND[5]);
  assert.equal(heatColor(2.6, 'colorblind'), HEAT_COLORS_COLORBLIND[3]);
  assert.equal(heatColor(Number.NaN, 'colorblind'), HEAT_COLORS_COLORBLIND[0]);
  assert.equal(heatColor(Number.POSITIVE_INFINITY), HEAT_COLORS[0]);

  const defaultLegend = voxelLegendFor();
  assert.deepEqual(defaultLegend, VOXEL_LEGEND);
  assert.notEqual(defaultLegend, VOXEL_LEGEND, 'returns fresh legend objects');
  assert.deepEqual(voxelLegendFor('default'), VOXEL_LEGEND);
  const safe = voxelLegendFor('colorblind');
  assert.deepEqual(safe.map((item) => item.level), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(safe.map((item) => item.label), VOXEL_LEGEND.map((item) => item.label));
  assert.deepEqual(safe.map((item) => item.color), HEAT_COLORS_COLORBLIND.map(hex));
  assert.notDeepEqual(safe.map((item) => item.color), VOXEL_LEGEND.map((item) => item.color));
  assert.equal(new Set(safe.map((item) => item.color)).size, 6);
  assert.notEqual(safe[0], VOXEL_LEGEND[0]);
});

test('F3-09 overlay export records the selected palette without changing targets or file names (WU-164)', () => {
  const scene = sceneOf();
  const overlay = buildVoxelOverlay(scene, planOf(scene));
  const def = buildVoxelExport(scene, overlay);
  const safe = buildVoxelExport(scene, overlay, 'colorblind');
  assert.equal(def.palette, 'default');
  assert.equal(safe.palette, 'colorblind');
  assert.deepEqual(def.legend, VOXEL_LEGEND);
  assert.deepEqual(safe.legend, voxelLegendFor('colorblind'));
  assert.deepEqual(safe.stats, def.stats);
  assert.deepEqual(safe.requirements, def.requirements);
  assert.deepEqual(safe.targets, def.targets);
  assert.equal(safe.filterRequirementId, null);

  const defJson = serializeVoxelOverlay(scene, overlay);
  const safeJson = serializeVoxelOverlay(scene, overlay, 'colorblind');
  assert.equal(defJson, serializeVoxelOverlay(scene, overlay, 'default'));
  assert.equal(safeJson, serializeVoxelOverlay(scene, overlay, 'colorblind'));
  assert.notEqual(defJson, safeJson);
  assert.equal((JSON.parse(defJson) as { palette: string }).palette, 'default');
  const parsed = JSON.parse(safeJson) as { palette: string; legend: unknown; targets: unknown[] };
  assert.equal(parsed.palette, 'colorblind');
  assert.deepEqual(parsed.legend, voxelLegendFor('colorblind'));
  assert.deepEqual(parsed.targets, def.targets);
  assert.equal(voxelExportFileName(scene, overlay), 'voxel-palette-voxel-overlay.json');
});
