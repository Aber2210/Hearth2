// F3-09 Web 3D overlay per-target CSV export contract (WU-257): header, row order, escaping, CRLF and filenames.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  Plan, buildScene, makePlacement, type Furniture, type OpeningSpec, type Requirement, type RoomSpec, type Scene,
} from '@hearth/spec';
import { buildVoxelOverlay, type VoxelOverlay, type VoxelOverlayStats, type VoxelOverlayTarget } from '../src/recon/voxel.ts';
import {
  VOXEL_TARGET_CSV_HEADER, serializeVoxelTargetsCsv, voxelTargetsCsvFileName,
} from '../src/recon/voxelExport.ts';

const ROOMS: RoomSpec[] = [
  { id: 'living', name: '客厅', kind: 'living', rect: [0, 0, 4.2, 3.6] },
  { id: 'bedroom', name: '卧室', kind: 'bedroom', rect: [4.2, 0, 3.2, 3.6] },
];
const OPENINGS: OpeningSpec[] = [
  { id: 'door-bed', kind: 'door', rooms: ['living', 'bedroom'], at: 1.8, widthM: 0.9, state: 'open' },
];
const BED: Furniture = {
  id: 'bed', name: '床', kind: 'bed', rect: [4.8, 0.6, 1.7, 2.0], heightM: 0.5, lieOn: true, rfDensity: 'low', color: '#e8dcc8',
};
const REQUIREMENTS: Requirement[] = [
  { id: 'living:fall', zoneId: 'living', capability: 'fall', minLevel: 2, weight: 1 },
  { id: 'bedroom:breathing', zoneId: 'bedroom', capability: 'breathing', minLevel: 2, weight: 1 },
];

function sceneOf(): Scene {
  return buildScene({ id: 'voxel-export', name: '三维导出测试', rooms: ROOMS, openings: OPENINGS, furniture: [BED], requirements: REQUIREMENTS });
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

const statsBase = (overlay: Pick<VoxelOverlay, 'targets'>): VoxelOverlayStats => ({
  cellM: 0.5, cols: 1, rows: 1, layers: 1, heightM: 1, totalVoxels: 0,
  wallVoxels: 0, furnitureVoxels: 0, airVoxels: 0,
  targetCount: overlay.targets.length,
  requiredTargets: overlay.targets.filter((target) => target.required).length,
  metTargets: overlay.targets.filter((target) => target.required && target.met).length,
  filterRequirementId: null, filterRequirementIds: [], requirements: [],
});

test('F3-09 voxel targets CSV keeps header, overlay order, labels and CRLF determinism (WU-257)', () => {
  const scene = sceneOf();
  const overlay = buildVoxelOverlay(scene, planOf(scene));
  assert.ok(overlay.targets.length > 10);
  assert.deepEqual([...VOXEL_TARGET_CSV_HEADER], [
    'index', 'x', 'y', 'h', 'state', 'stateLabel', 'field', 'level', 'need', 'required', 'met',
  ]);
  const text = serializeVoxelTargetsCsv(overlay);
  assert.equal(text, serializeVoxelTargetsCsv(overlay), 'deterministic bytes');
  assert.equal(text.endsWith('\r\n'), true);
  const lines = text.split('\r\n');
  assert.equal(lines.at(-1), '');
  assert.equal(lines[0], VOXEL_TARGET_CSV_HEADER.join(','));
  assert.equal(lines.length, overlay.targets.length + 2);
  assert.equal(text.includes('\r\n') && text.replace(/\r\n/g, '').includes('\n'), false, 'no bare LF line ends');
  const labels: Record<string, string> = {
    standing: '站立', sitting: '坐姿', 'lying-floor': '地面躺卧', 'lying-rest': '家具上躺卧',
  };
  for (const [index, target] of overlay.targets.entries()) {
    const expected = [
      target.index, target.x, target.y, target.h, target.state, labels[target.state] ?? target.state,
      target.field, target.level, target.need, target.required, target.met,
    ].join(',');
    assert.equal(lines[index + 1], expected);
    assert.equal(lines[index + 1]?.split(',').length, VOXEL_TARGET_CSV_HEADER.length);
  }
  const before = JSON.stringify(overlay);
  serializeVoxelTargetsCsv(overlay);
  assert.equal(JSON.stringify(overlay), before, 'source overlay unchanged');
  assert.equal(voxelTargetsCsvFileName(scene, overlay), 'voxel-export-voxel-overlay.csv');
});

test('F3-09 voxel targets CSV escapes quotes/commas/newlines, blanks non-finite levels and suffixes filters (WU-257)', () => {
  const scene = sceneOf();
  const empty: VoxelOverlay = { cells: [], targets: [], stats: statsBase({ targets: [] }) };
  assert.equal(serializeVoxelTargetsCsv(empty), `${VOXEL_TARGET_CSV_HEADER.join(',')}\r\n`);
  const oddState = 'custom, "quoted"\nstate';
  const targets: VoxelOverlayTarget[] = [
    {
      index: 0, x: 1.25, y: 2, h: 0.5, state: oddState as VoxelOverlayTarget['state'], field: 'upright',
      level: Number.NaN, need: 0, required: false, met: false,
    },
    {
      index: 1, x: 3, y: 4.5, h: 1, state: 'standing', field: 'upright',
      level: 3, need: 4, required: true, met: false,
    },
  ];
  const overlay: VoxelOverlay = { cells: [], targets, stats: statsBase({ targets }) };
  const text = serializeVoxelTargetsCsv(overlay);
  const escaped = `"custom, ""quoted""\nstate"`;
  assert.equal(text.startsWith(`${VOXEL_TARGET_CSV_HEADER.join(',')}\r\n0,1.25,2,0.5,${escaped},${escaped},upright,,0,false,false\r\n`), true);
  assert.equal(text.endsWith('\r\n1,3,4.5,1,standing,站立,upright,3,4,true,false\r\n'), true);

  const filtered = buildVoxelOverlay(scene, planOf(scene), 0.5, 'living:fall');
  assert.equal(voxelTargetsCsvFileName(scene, filtered), 'voxel-export-voxel-overlay-living_fall.csv');
  const multi = buildVoxelOverlay(scene, planOf(scene), 0.5, ['living:fall', 'bedroom:breathing']);
  assert.equal(voxelTargetsCsvFileName(scene, multi), 'voxel-export-voxel-overlay-living_fall_bedroom_breathing.csv');
  assert.equal(voxelTargetsCsvFileName({ ...scene, id: '测试 / 一居' }, overlay), 'scene-voxel-overlay.csv');
});
