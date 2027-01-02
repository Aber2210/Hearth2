// Three.js meshes for the Web voxel and coverage heat overlay: instanced translucent boxes for occupied
// voxels and one instanced sphere bucket per fused 0–5 target level.
import * as THREE from 'three';
import { heatColor, type VoxelOverlay, type VoxelPalette } from './voxel.ts';

export interface VoxelLayer {
  group: THREE.Group;
  voxel: THREE.Group;
  heat: THREE.Group;
}

export function buildVoxelLayer(overlay: VoxelOverlay, palette: VoxelPalette = 'default'): VoxelLayer {
  const group = new THREE.Group();
  const voxel = new THREE.Group();
  const heat = new THREE.Group();
  voxel.visible = false;
  heat.visible = false;
  const { cellM } = overlay.stats;
  const box = new THREE.BoxGeometry(cellM * 0.9, cellM * 0.9, cellM * 0.9);
  const dummy = new THREE.Object3D();

  for (const kind of ['wall', 'furniture'] as const) {
    const cells = overlay.cells.filter((cell) => cell.kind === kind);
    if (cells.length === 0) continue;
    const material = new THREE.MeshBasicMaterial({
      color: kind === 'wall' ? 0x64b5f6 : 0xffb74d,
      transparent: true,
      opacity: 0.15,
      depthWrite: false,
    });
    const mesh = new THREE.InstancedMesh(box, material, cells.length);
    cells.forEach((cell, index) => {
      dummy.position.set((cell.ix + 0.5) * cellM, (cell.iz + 0.5) * cellM, (cell.iy + 0.5) * cellM);
      dummy.updateMatrix();
      mesh.setMatrixAt(index, dummy.matrix);
    });
    mesh.instanceMatrix.needsUpdate = true;
    mesh.frustumCulled = false;
    voxel.add(mesh);
  }

  const sphere = new THREE.SphereGeometry(Math.max(0.05, cellM * 0.16), 12, 8);
  const bins: Array<VoxelOverlay['targets']> = [[], [], [], [], [], []];
  for (const target of overlay.targets) {
    if (!Number.isFinite(target.level)) continue;
    const bin = Math.max(0, Math.min(5, Math.round(target.level)));
    bins[bin]?.push(target);
  }
  bins.forEach((targets, bin) => {
    if (targets.length === 0) return;
    const material = new THREE.MeshBasicMaterial({
      color: heatColor(bin, palette),
      transparent: true,
      opacity: bin === 0 ? 0.24 : 0.74,
      depthWrite: false,
    });
    const mesh = new THREE.InstancedMesh(sphere, material, targets.length);
    targets.forEach((target, index) => {
      dummy.position.set(target.x, target.h, target.y);
      dummy.scale.setScalar(target.required ? 1 : 0.62);
      dummy.updateMatrix();
      mesh.setMatrixAt(index, dummy.matrix);
    });
    dummy.scale.setScalar(1);
    mesh.instanceMatrix.needsUpdate = true;
    mesh.frustumCulled = false;
    heat.add(mesh);
  });

  group.add(voxel, heat);
  return { group, voxel, heat };
}
