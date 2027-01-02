// F3-09 3D voxel construction and 3D coverage: occupancy from the parametric scene, body targets in free air,
// and levels that reduce to the existing 2D coverage physics on every column that has targets.
import assert from 'node:assert/strict';
import test from 'node:test';
import { getTech, type TechType } from '@hearth/catalog';
import {
  buildScene, interiorAreaM2, makePlacement, oneBedroomScene,
  type Furniture, type Requirement, type RoomSpec, type Scene as SceneType,
} from '@hearth/spec';
import {
  VOL_EMPTY, VOL_FURNITURE, VOL_OUTSIDE, VOL_WALL,
  buildContext, buildVolumeModel, buildVolumeTargets, isVolumeAir, levelMap, occupancyAt,
  sensorField, targetIndicesForRequirement, volumeLevelMap, volumeLinkQualities,
  volumeSensorLevels, volumeSummary, volumeVoxelAt,
} from '@hearth/physics';

function must(id: string): TechType {
  const t = getTech(id);
  assert.ok(t, `catalog has no "${id}"`);
  return t;
}

test('F3-09 the voxel model captures walls, open doorways, furniture and room volumes', () => {
  const scene = oneBedroomScene();
  const model = buildVolumeModel(scene, 0.25);
  assert.equal(model.cellM, 0.25);
  assert.equal(model.cols, Math.ceil(scene.size[0] / 0.25));
  assert.equal(model.rows, Math.ceil(scene.size[1] / 0.25));
  assert.ok(model.layers >= Math.ceil(2.7 / 0.25));
  assert.equal(model.totalVoxels, model.cols * model.rows * model.layers);
  assert.ok(model.wallVoxels > 0 && model.furnitureVoxels > 0 && model.airVoxels > 0);
  assert.ok(model.wallVoxels + model.furnitureVoxels + model.airVoxels <= model.totalVoxels);

  assert.equal(model.rooms.length, scene.rooms.length);
  const area = model.rooms.reduce((s, r) => s + r.areaM2, 0);
  assert.ok(Math.abs(area - interiorAreaM2(scene)) < 1e-6);
  assert.ok(area > 45 && area < 46);
  for (const r of model.rooms) {
    assert.ok(r.cells > 0 && r.airVoxels > 0 && r.volumeM3 > 0);
    assert.ok(Math.abs(r.volumeM3 - r.areaM2 * r.ceilingM) < 1e-9);
  }
  const summary = volumeSummary(model);
  assert.equal(summary.totalVoxels, model.totalVoxels);
  assert.equal(summary.wallVoxels, model.wallVoxels);
  assert.ok(summary.solidFraction > 0 && summary.solidFraction < 1);

  // A drywall partition between living room and bedroom is solid; the open bedroom doorway is air.
  assert.equal(occupancyAt(model, 3.6, 1.0, 1.5), VOL_WALL);
  assert.equal(occupancyAt(model, 5.125, 3.625, 1.125), VOL_EMPTY);
  // The closed bathroom door still fills its voxel.
  assert.equal(occupancyAt(model, 4.125, 4.875, 1.125), VOL_WALL);
  // The bed is furniture below its top and air above it.
  assert.equal(occupancyAt(model, 5.2, 1.5, 0.3), VOL_FURNITURE);
  assert.equal(occupancyAt(model, 5.2, 1.5, 1.0), VOL_EMPTY);
  assert.equal(isVolumeAir(model, 5.2, 1.5, 1.0), true);
  assert.equal(isVolumeAir(model, 5.2, 1.5, 0.3), false);
  // Outside the footprint or height range is not free air; voxel queries follow the same rule.
  assert.equal(occupancyAt(model, -1, -1, 1), VOL_OUTSIDE);
  assert.equal(occupancyAt(model, scene.size[0] + 0.5, 1.0, 1.0), VOL_OUTSIDE);
  assert.equal(occupancyAt(model, 5.2, 1.5, model.heightM + 0.1), VOL_OUTSIDE);
  assert.equal(volumeVoxelAt(model, -1, 0, 0), VOL_OUTSIDE);
  assert.equal(volumeVoxelAt(model, 0, 0, model.layers), VOL_OUTSIDE);

  // Deterministic: the same scene and cell size rebuild the very same occupancy grid.
  const again = buildVolumeModel(scene, 0.25);
  assert.deepEqual(again.kind, model.kind);
  assert.deepEqual(again.room, model.room);
  assert.throws(() => buildVolumeModel(scene, 0), /cellM/);

  // The voxel model works on synthetic rooms too, not only on the preset home.
  const rooms: RoomSpec[] = [{ id: 'r', name: '房间', kind: 'living', rect: [0, 0, 4, 3] }];
  const small: Furniture = {
    id: 'desk', name: '书桌', kind: 'desk', rect: [1, 1, 1, 1], heightM: 0.8, lieOn: false, rfDensity: 'medium', color: '#888888',
  };
  const synthetic: SceneType = buildScene({ id: 'tiny', name: 'tiny', rooms, openings: [], furniture: [small] });
  const tinyModel = buildVolumeModel(synthetic, 0.5);
  assert.ok(tinyModel.wallVoxels > 0 && tinyModel.furnitureVoxels > 0 && tinyModel.airVoxels > 0);
  assert.equal(occupancyAt(tinyModel, 1.25, 1.25, 0.25), VOL_FURNITURE);
  assert.equal(occupancyAt(tinyModel, 1.25, 1.25, 1.25), VOL_EMPTY);
});

test('F3-09 3D body targets live in free air and reproduce the 2D grid levels from the same link physics', () => {
  const scene = oneBedroomScene();
  const ctx = buildContext(scene, 0.25);
  const model = buildVolumeModel(scene, 0.25);
  const targets = buildVolumeTargets(ctx, model);
  const habitable = ctx.grid.habitable.length;
  assert.ok(targets.length > habitable, `targets ${targets.length} vs habitable ${habitable}`);
  assert.ok(targets.length <= habitable * 2);
  const standing = targets.filter((t) => t.state === 'standing').length;
  const lyingFloor = targets.filter((t) => t.state === 'lying-floor').length;
  const sitting = targets.filter((t) => t.state === 'sitting').length;
  const lyingRest = targets.filter((t) => t.state === 'lying-rest').length;
  // A lying-floor target can be swallowed by a furniture voxel in a walkable column, so standing >= lying-floor.
  assert.ok(lyingFloor > 100 && lyingFloor <= standing, `standing ${standing}, lying-floor ${lyingFloor}`);
  assert.ok(sitting > 10 && lyingRest === sitting, `sitting ${sitting}, lying-rest ${lyingRest}`);
  assert.ok(standing > 100 && sitting > 10);
  for (const t of targets) {
    assert.equal(occupancyAt(model, t.x, t.y, t.h), VOL_EMPTY, `target ${t.index} must be in free air`);
    assert.equal(ctx.grid.centerX(t.column), t.x);
    assert.equal(ctx.grid.centerY(t.column), t.y);
  }
  assert.throws(() => buildVolumeTargets(buildContext(scene, 0.5), model), /体素模型与网格尺寸不一致/);

  const radar = makePlacement({ id: 's', techId: 'mmwave-fmcw', mount: 'wall', pos: [0.12, 1.2], heightM: 2.3, yawDeg: 0, tiltDeg: 40 });
  const tech = must('mmwave-fmcw');
  const field = sensorField(ctx, radar, tech);
  const quality = volumeLinkQualities(ctx, model, radar, tech, targets);
  for (const t of targets) {
    const q = quality[t.index] ?? 0;
    if (t.field === 'upright') {
      assert.ok(Math.abs(q - (field.upright[t.column] ?? 0)) < 1e-6, `upright column ${t.column}`);
    } else {
      assert.ok(Math.abs(q - (field.down[t.column] ?? 0)) < 1e-6, `down column ${t.column}`);
    }
  }
  const sensor = volumeSensorLevels(ctx, model, radar, tech, targets);
  assert.equal(sensor.levels.size, Object.keys(tech.caps).length);

  for (const cap of ['presence', 'fall', 'localization', 'breathing'] as const) {
    const l2 = levelMap(field, tech, cap);
    const l3 = volumeLevelMap(quality, tech, cap, targets);
    if (cap === 'presence') {
      for (const t of targets) {
        if (t.field === 'upright') assert.ok(Math.abs((l3[t.index] ?? 0) - (l2[t.column] ?? 0)) < 1e-5);
        else assert.equal(l3[t.index], 0);
      }
    } else if (cap === 'fall') {
      for (const t of targets) {
        if (t.field === 'down') assert.ok(Math.abs((l3[t.index] ?? 0) - (l2[t.column] ?? 0)) < 1e-5);
        else assert.equal(l3[t.index], 0);
      }
    } else {
      // Dual-field capabilities: the better of the two 3D targets on a column equals the 2D cell level.
      const byCol = new Map<number, { up?: number; down?: number }>();
      for (const t of targets) {
        const entry = byCol.get(t.column) ?? {};
        if (t.field === 'upright') entry.up = l3[t.index] ?? 0;
        else entry.down = l3[t.index] ?? 0;
        byCol.set(t.column, entry);
      }
      let compared = 0;
      for (const [col, entry] of byCol) {
        if (entry.up === undefined || entry.down === undefined) continue;
        assert.ok(Math.abs(Math.max(entry.up, entry.down) - (l2[col] ?? 0)) < 1e-5, `${cap} column ${col}`);
        compared++;
      }
      assert.ok(compared > 100, `compared ${compared} columns for ${cap}`);
    }
  }

  // Worn personal devices and whole-home meters report 1 everywhere; tagged devices never report an intruder.
  const wearable = must('wearable-imu');
  assert.equal(wearable.coverage.type, 'personal');
  const worn = makePlacement({ id: 'w', techId: 'wearable-imu', mount: 'wearable', pos: [0, 0], heightM: 1, residentId: 'r1' });
  const wornQuality = volumeLinkQualities(ctx, model, worn, wearable, targets);
  assert.ok(wornQuality.every((q) => q === 1));
  const wornLevels = volumeSensorLevels(ctx, model, worn, wearable, targets);
  const presence2d = levelMap(sensorField(ctx, worn, wearable), wearable, 'presence');
  const presence3d = wornLevels.levels.get('presence');
  assert.ok(presence3d);
  for (const t of targets) {
    if (t.field === 'upright') assert.ok(Math.abs((presence3d[t.index] ?? 0) - (presence2d[t.column] ?? 0)) < 1e-5);
  }
  const intrusion = wornLevels.levels.get('intrusion');
  assert.ok(intrusion);
  assert.equal(intrusion.reduce((m, v) => Math.max(m, v), 0), 0);

  const nilm = must('nilm');
  assert.equal(nilm.coverage.type, 'house');
  const meter = makePlacement({ id: 'n', techId: 'nilm', mount: 'whole-house', pos: [1, 1], heightM: 1.4 });
  const meterQuality = volumeLinkQualities(ctx, model, meter, nilm, targets);
  assert.ok(meterQuality.every((q) => q === 1));

  // Requirement targets: falls are judged on the floor, vitals prefer the bed / sofa rest poses.
  const req = (id: string, zoneId: string, capability: Requirement['capability'], minLevel = 2): Requirement =>
    ({ id, zoneId, capability, minLevel, weight: 1 });
  const fallLiving = targetIndicesForRequirement(ctx, req('a', 'living', 'fall'), targets);
  assert.ok(fallLiving.length > 50);
  const livingIndex = scene.rooms.findIndex((r) => r.id === 'living');
  for (const i of fallLiving) {
    const t = targets[i];
    assert.ok(t);
    assert.equal(t.state, 'lying-floor');
    assert.equal(ctx.grid.room[t.column], livingIndex);
  }
  const breathBedroom = targetIndicesForRequirement(ctx, req('b', 'bedroom', 'breathing'), targets);
  assert.ok(breathBedroom.length > 10);
  for (const i of breathBedroom) {
    const t = targets[i];
    assert.ok(t);
    assert.ok(t.state === 'sitting' || t.state === 'lying-rest');
  }
  // A single-field capability is judged only on targets of its own field (never on zero-down targets).
  const presenceAny = targetIndicesForRequirement(ctx, req('c', 'any', 'presence'), targets);
  const uprightAll = targets.filter((t) => t.field === 'upright');
  assert.ok(uprightAll.length > 0 && uprightAll.length < targets.length);
  assert.deepEqual(presenceAny, uprightAll.map((t) => t.index));
  const localizationAny = targetIndicesForRequirement(ctx, req('d', 'any', 'localization'), targets);
  assert.deepEqual(localizationAny, uprightAll.map((t) => t.index));
  // Without any rest surface, vitals fall back to both fields of the walkable targets.
  const breathKitchen = targetIndicesForRequirement(ctx, req('e', 'kitchen', 'breathing'), targets);
  assert.ok(breathKitchen.length > 0);
  assert.ok(breathKitchen.some((i) => targets[i]?.field === 'upright'));
  assert.ok(breathKitchen.some((i) => targets[i]?.field === 'down'));
  assert.ok(breathKitchen.every((i) => targets[i]?.state === 'standing' || targets[i]?.state === 'lying-floor'));
});
