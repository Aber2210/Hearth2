// The home as coloured solids (F10-01, F10-05): floors, walls cut by their openings, furniture, sensors and what
// else the plan says, built from the `Scene` and `Plan` the hub sent. Floor-plan (x, y) becomes world (x, height, y).

import { getTech } from '@hearth/catalog';
import type { Furniture, Plan, Scene, Wall } from '@hearth/spec';
import * as THREE from 'three';

const WALL_COLOR: Record<string, number> = {
  drywall: 0xeee8dd, timber: 0xc09568, lightblock: 0xe6dfcd, brick: 0xb5654a, 'brick-thick': 0xa4553d, 'tile-brick': 0xc47c5e,
  concrete: 0xa3a8ad, shearwall: 0x93999f, metal: 0xb9c2c9, wood: 0xa9744f, glass: 0xbfe3f0,
};

const MODALITY_COLOR: Record<string, number> = {
  rf: 0x7c4dff, optical: 0xffb300, acoustic: 0x26c6da, mechanical: 0x8d6e63, electrical: 0x66bb6a, structural: 0x90a4ae,
};

/** Walls above this are left out in the cut-away view, so that rooms can be looked into from the side. */
export const CUT_M = 1.05;

export interface HomeModel {
  group: THREE.Group;
  /** Walls above `CUT_M`: shown whole, or left out. */
  upper: THREE.Group;
  /** What each sensor can reach, drawn as faint volumes. */
  volumes: THREE.Group;
  centre: THREE.Vector3;
  /** Width and depth of the home, in metres. */
  size: THREE.Vector2;
}

const floorsKnown = new Map<string, THREE.Texture>();
const floorsShared = new Set<THREE.Texture>();

/** One square metre of floor: tiles where there is water, planks elsewhere. */
function floorTexture(color: string, kind: string): THREE.Texture {
  const key = `${kind}:${color}`;
  const known = floorsKnown.get(key);
  if (known) return known;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 256, 256);
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.14)';
    ctx.lineWidth = 2;
    const wet = kind === 'bathroom' || kind === 'kitchen' || kind === 'balcony';
    if (wet) {
      for (let i = 0; i <= 256; i += 128) {
        ctx.beginPath();
        ctx.moveTo(i, 0);
        ctx.lineTo(i, 256);
        ctx.moveTo(0, i);
        ctx.lineTo(256, i);
        ctx.stroke();
      }
    } else {
      // Planks 16 cm wide; every other row's seam is half a metre along.
      for (let row = 0; row <= 16; row++) {
        const y = row * 16;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(256, y);
        ctx.stroke();
        if (row < 16) {
          const x = row % 2 === 0 ? 128 : 0;
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x, y + 16);
          ctx.stroke();
        }
      }
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  floorsKnown.set(key, texture);
  floorsShared.add(texture);
  return texture;
}

function labelSprite(text: string): THREE.Sprite {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.font = '600 30px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
    ctx.shadowColor = 'rgba(0, 0, 0, 0.9)';
    ctx.shadowBlur = 6;
    ctx.fillText(text, 128, 34, 248);
  }
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map, transparent: true, depthWrite: false }));
  sprite.scale.set(1.7, 0.42, 1);
  return sprite;
}

function addFloors(model: HomeModel, scene: Scene): void {
  for (const room of scene.rooms) {
    const shape = new THREE.Shape(room.polygon.map(([x, y]) => new THREE.Vector2(x, y)));
    const geometry = new THREE.ExtrudeGeometry(shape, { depth: 0.1, bevelEnabled: false });
    // The slab lies just under floor level; its shape coordinates are metres, which is what the texture repeats in.
    geometry.rotateX(Math.PI / 2);
    const floor = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({
      color: 0xffffff, map: floorTexture(room.floorColor, room.kind), roughness: 0.82,
    }));
    floor.receiveShadow = true;
    model.group.add(floor);
    let cx = 0;
    let cy = 0;
    for (const [x, y] of room.polygon) {
      cx += x / room.polygon.length;
      cy += y / room.polygon.length;
    }
    const label = labelSprite(room.name);
    label.position.set(cx, 0.06, cy);
    model.group.add(label);
  }
}

function addWalls(model: HomeModel, wall: Wall): void {
  const [ax, ay] = wall.a;
  const [bx, by] = wall.b;
  const length = Math.hypot(bx - ax, by - ay);
  if (length < 0.01) return;
  const ux = (bx - ax) / length;
  const uy = (by - ay) / length;
  const glass = wall.material === 'glass';
  const material = new THREE.MeshStandardMaterial({
    color: WALL_COLOR[wall.material] ?? 0xd9d3c7, roughness: glass ? 0.15 : 0.92, metalness: wall.material === 'metal' ? 0.5 : 0,
    ...(glass ? { transparent: true, opacity: 0.32 } : {}),
  });
  const solid = (from: number, to: number, bottom: number, top: number, into: THREE.Group, paint: THREE.Material, thick: number): void => {
    if (to - from < 0.005 || top - bottom < 0.005) return;
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(to - from, top - bottom, thick), paint);
    const mid = (from + to) / 2;
    mesh.position.set(ax + ux * mid, (bottom + top) / 2, ay + uy * mid);
    mesh.rotation.y = -Math.atan2(uy, ux);
    mesh.castShadow = !glass;
    mesh.receiveShadow = true;
    into.add(mesh);
  };
  /** A stretch of wall, shared out between what stays in the cut-away view and what does not. */
  const piece = (from: number, to: number, bottom: number, top: number, paint: THREE.Material = material, thick = wall.thicknessM): void => {
    if (bottom < CUT_M) solid(from, to, bottom, Math.min(top, CUT_M), model.group, paint, thick);
    if (top > CUT_M) solid(from, to, Math.max(bottom, CUT_M), top, model.upper, paint, thick);
  };

  const opening = wall.opening;
  if (!opening) {
    piece(0, length, 0, wall.heightM);
    return;
  }
  const from = opening.from * length;
  const to = opening.to * length;
  piece(0, from, 0, wall.heightM);
  piece(to, length, 0, wall.heightM);
  piece(from, to, 0, opening.sillM);
  piece(from, to, opening.headM, wall.heightM);
  // The pane or the leaf, drawn see-through so that the opening reads as one.
  const leaf = opening.kind === 'window'
    ? new THREE.MeshStandardMaterial({ color: 0xbfe9ff, transparent: true, opacity: 0.3, roughness: 0.1 })
    : new THREE.MeshStandardMaterial({ color: WALL_COLOR[opening.leafMaterial] ?? 0x9a6b45, transparent: true, opacity: 0.42, roughness: 0.7 });
  piece(from, to, opening.sillM, opening.headM, leaf, Math.min(0.05, wall.thicknessM));
}

function addFurniture(model: HomeModel, item: Furniture): void {
  const [x, y, w, d] = item.rect;
  const h = item.heightM;
  const paint = new THREE.MeshStandardMaterial({ color: item.color, roughness: 0.72 });
  const dark = new THREE.MeshStandardMaterial({ color: new THREE.Color(item.color).multiplyScalar(0.6), roughness: 0.8 });
  const white = new THREE.MeshStandardMaterial({ color: 0xf3eee4, roughness: 0.9 });
  const leg = new THREE.MeshStandardMaterial({ color: 0x4a4038, roughness: 0.8 });
  const box = (cx: number, cy: number, bw: number, bd: number, bottom: number, top: number, mat: THREE.Material): void => {
    if (bw <= 0.01 || bd <= 0.01 || top - bottom <= 0.01) return;
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(bw, top - bottom, bd), mat);
    mesh.position.set(cx, (bottom + top) / 2, cy);
    mesh.castShadow = mesh.receiveShadow = true;
    model.group.add(mesh);
  };
  const slab = (inset: number, bottom: number, top: number, mat: THREE.Material): void => box(x + w / 2, y + d / 2, w - inset * 2, d - inset * 2, bottom, top, mat);

  switch (item.kind) {
    case 'table':
    case 'desk':
    case 'chair': {
      const top = item.kind === 'chair' ? 0.45 : h;
      slab(0, top - 0.05, top, paint);
      for (const [lx, ly] of [[x + 0.07, y + 0.07], [x + w - 0.07, y + 0.07], [x + 0.07, y + d - 0.07], [x + w - 0.07, y + d - 0.07]]) {
        box(lx ?? 0, ly ?? 0, 0.06, 0.06, 0, top - 0.05, leg);
      }
      if (item.kind === 'chair') box(x + w / 2, y + 0.05, w, 0.07, top, 0.9, paint);
      break;
    }
    case 'bed':
      slab(0, 0, 0.3, dark);
      slab(0.05, 0.3, Math.max(0.5, h * 0.85), white);
      box(x + 0.42, y + d / 2, 0.6, Math.min(d - 0.3, 1.2), Math.max(0.5, h * 0.85), Math.max(0.62, h * 0.85 + 0.1), white);
      break;
    case 'sofa':
      slab(0, 0, 0.42, paint);
      box(x + w / 2, y + 0.11, w, 0.22, 0.42, h, paint);
      box(x + 0.1, y + d / 2, 0.2, d, 0.42, 0.62, paint);
      box(x + w - 0.1, y + d / 2, 0.2, d, 0.42, 0.62, paint);
      break;
    case 'toilet':
      slab(0.08, 0, 0.4, white);
      box(x + w / 2, y + 0.14, w, 0.28, 0.4, 0.78, white);
      break;
    case 'bathtub':
      slab(0, 0, h, white);
      slab(0.1, h - 0.04, h - 0.01, new THREE.MeshStandardMaterial({ color: 0xbfe3ef, roughness: 0.3 }));
      break;
    default:
      slab(0, 0, h, paint);
  }
}

/** What the plan places in the home, each marked in the colour of the physical quantity it reads. */
function addSensors(model: HomeModel, plan: Plan): void {
  const byId = new Map(plan.placements.map((p) => [p.id, p] as const));
  /** The near side only: seen through from both sides at once, a volume turns into a haze over everything. */
  const faint = (color: number, opacity: number): THREE.MeshBasicMaterial =>
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false });
  plan.placements.forEach((placement, index) => {
    const tech = getTech(placement.techId);
    const color = tech ? (MODALITY_COLOR[tech.modality] ?? 0xffffff) : 0xffffff;
    const [x, y] = placement.pos;
    const height = placement.heightM;
    const yaw = (placement.yawDeg * Math.PI) / 180;
    const tilt = (placement.tiltDeg * Math.PI) / 180;
    const origin = new THREE.Vector3(x, height, y);

    const marker = new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.6, roughness: 0.4 });
    const shape = placement.mount === 'ceiling' ? new THREE.CylinderGeometry(0.1, 0.08, 0.06, 16)
      : placement.mount === 'wall' ? new THREE.BoxGeometry(0.11, 0.17, 0.07)
        : new THREE.SphereGeometry(0.09, 14, 10);
    const body = new THREE.Mesh(shape, marker);
    body.position.copy(origin);
    body.rotation.y = -yaw;
    model.group.add(body);
    const number = labelSprite(String(index + 1));
    number.position.set(x, height + 0.3, y);
    number.scale.set(0.5, 0.125, 1);
    model.group.add(number);

    if (!tech) return;
    const cover = tech.coverage;
    if (cover.type === 'cone' || cover.type === 'ceiling') {
      const down = cover.type === 'ceiling';
      const length = down ? Math.min(cover.nominalRangeM, Math.max(0.6, height - 0.15)) : Math.min(cover.nominalRangeM, 8);
      const direction = down ? new THREE.Vector3(0, -1, 0)
        : new THREE.Vector3(Math.cos(yaw) * Math.cos(tilt), -Math.sin(tilt), Math.sin(yaw) * Math.cos(tilt));
      const cone = new THREE.Mesh(new THREE.ConeGeometry(Math.tan((cover.fovDeg * Math.PI) / 360) * length, length, 28, 1, true), faint(color, 0.06));
      // A cone's tip is at its top; turn it so that it starts at the sensor and opens along the way it faces.
      cone.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), direction);
      cone.position.copy(origin).addScaledVector(direction, length / 2);
      model.volumes.add(cone);
    } else if (cover.type === 'radial' || cover.type === 'anchor') {
      const radius = Math.min(cover.maxRangeM, cover.nominalRangeM, 3);
      // A lattice rather than a filled ball: it says how far the sensor reaches without hiding the room.
      const bubble = new THREE.Mesh(new THREE.SphereGeometry(radius, 18, 10), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.05, wireframe: true, depthWrite: false }));
      bubble.position.copy(origin);
      model.volumes.add(bubble);
    } else if (cover.type === 'link') {
      const partner = placement.linkTo ? byId.get(placement.linkTo) : undefined;
      if (partner) {
        const end = new THREE.Vector3(partner.pos[0], partner.heightM, partner.pos[1]);
        const span = end.clone().sub(origin);
        const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, span.length(), 6), faint(color, 0.75));
        beam.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), span.normalize());
        beam.position.copy(origin).add(end).multiplyScalar(0.5);
        model.volumes.add(beam);
      }
    } else if (cover.type === 'zone' && placement.region) {
      const [rx, ry, rw, rd] = placement.region;
      const patch = new THREE.Mesh(new THREE.BoxGeometry(rw, 0.015, rd), faint(color, 0.3));
      patch.position.set(rx + rw / 2, height, ry + rd / 2);
      model.volumes.add(patch);
    }
  });
}

/** Privacy zones in red, sources of interference in orange (F1-05, F3-06): what the plan had to keep clear of. */
function addZones(model: HomeModel, scene: Scene): void {
  for (const zone of scene.privacyZones) {
    const shape = new THREE.Shape(zone.polygon.map(([x, y]) => new THREE.Vector2(x, y)));
    const fill = new THREE.Mesh(new THREE.ShapeGeometry(shape).rotateX(Math.PI / 2), new THREE.MeshBasicMaterial({
      color: 0xef5350, transparent: true, opacity: 0.08, depthWrite: false, side: THREE.DoubleSide,
    }));
    fill.position.y = 0.012;
    model.group.add(fill);
    const first = zone.polygon[0];
    if (!first) continue;
    const points = [...zone.polygon, first].map(([x, y]) => new THREE.Vector3(x, 0.014, y));
    model.group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(points), new THREE.LineBasicMaterial({ color: 0xef5350, transparent: true, opacity: 0.6 })));
  }
  for (const source of scene.interference) {
    const edge = Array.from({ length: 64 }, (_, k) => {
      const angle = (k / 64) * Math.PI * 2;
      return new THREE.Vector3(Math.cos(angle) * source.radiusM, 0.016, Math.sin(angle) * source.radiusM);
    });
    const ring = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(edge), new THREE.LineBasicMaterial({ color: 0xff8a65, transparent: true, opacity: 0.45 }));
    ring.position.set(source.pos[0], 0.016, source.pos[1]);
    const mark = new THREE.Mesh(new THREE.CircleGeometry(0.07, 16).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xff7043 }));
    mark.position.set(source.pos[0], 0.017, source.pos[1]);
    model.group.add(ring, mark);
  }
}

export function buildHome(scene: Scene, plan: Plan | null): HomeModel {
  const model: HomeModel = {
    group: new THREE.Group(), upper: new THREE.Group(), volumes: new THREE.Group(),
    centre: new THREE.Vector3(scene.size[0] / 2, 0, scene.size[1] / 2), size: new THREE.Vector2(scene.size[0], scene.size[1]),
  };
  model.group.add(model.upper, model.volumes);
  addFloors(model, scene);
  for (const wall of scene.walls) addWalls(model, wall);
  for (const item of scene.furniture) addFurniture(model, item);
  addZones(model, scene);
  if (plan) addSensors(model, plan);
  return model;
}

/** Let go of everything a group holds, so that a rebuilt home does not keep the old one on the graphics card. */
export function disposeGroup(group: THREE.Object3D): void {
  group.traverse((object) => {
    const materials: THREE.Material[] = [];
    if (object instanceof THREE.Mesh || object instanceof THREE.Line || object instanceof THREE.Points) {
      if (object instanceof THREE.InstancedMesh) object.dispose();
      object.geometry.dispose();
      materials.push(...(Array.isArray(object.material) ? object.material : [object.material]));
    } else if (object instanceof THREE.Sprite) materials.push(object.material);
    for (const material of materials) {
      const map = (material as { map?: THREE.Texture | null }).map;
      // The floor textures are kept from one home to the next; everything else is let go.
      if (map && !floorsShared.has(map)) map.dispose();
      material.dispose();
    }
  });
}
