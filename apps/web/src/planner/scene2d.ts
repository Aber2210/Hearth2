// The floor plan on the planner page (F2-01, F3-01, F3-09): the home, where the plan puts its sensors, and how
// well one chosen need is met everywhere in it.

import { getTech } from '@hearth/catalog';
import type { Capability, Plan, Point, Scene } from '@hearth/spec';
import type { AdversaryOverlay } from './adversaryOverlay.ts';
import type { AdaptiveHeatLayer } from './adaptiveHeat.ts';

export interface PlanPicture {
  /** The need shown as a heat layer; null for none. */
  capability: Capability | null;
  /** Id of the placement picked on the plan, if any. */
  selected: string | null;
  coverage: boolean;
  /** Adversary worst-route overlay from the family comparison; null or absent draws nothing (WU-138). */
  adversary?: AdversaryOverlay | null;
  /** 3D adaptive deployment placements shown over the plan; null or absent draws nothing (WU-155). */
  adaptive?: Plan | null;
  /** 2D projection of the 3D adaptive coverage heat; null or absent draws nothing (WU-204). */
  adaptiveHeat?: AdaptiveHeatLayer | null;
  /** Selected adaptive placement id from a canvas click; null/absent draws no highlight (WU-205). */
  adaptiveSelected?: string | null;
}

interface Frame {
  scale: number;
  ox: number;
  oy: number;
}

const PAD = 20;
const MODALITY_COLOR: Record<string, string> = {
  rf: '#7c4dff', optical: '#ffb300', acoustic: '#26c6da', mechanical: '#8d6e63', electrical: '#66bb6a', structural: '#90a4ae',
};

/** Positive fit scale even when canvas client size is transiently smaller than 2*PAD (avoids negative ctx.arc radius). */
export function planFitScale(width: number, height: number, sceneSize: Point): number {
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  const raw = Math.min((w - PAD * 2) / sceneSize[0], (h - PAD * 2) / sceneSize[1]);
  return Number.isFinite(raw) && raw > 0.001 ? raw : 0.001;
}

function frameOf(canvas: HTMLCanvasElement, scene: Scene): Frame {
  const width = Math.max(1, canvas.clientWidth);
  const height = Math.max(1, canvas.clientHeight);
  const scale = planFitScale(width, height, scene.size);
  return { scale, ox: (width - scene.size[0] * scale) / 2, oy: (height - scene.size[1] * scale) / 2 };
}

/** `#rrggbb` with some transparency; anything else is drawn grey. */
function tint(color: string, alpha: number): string {
  const value = /^#[0-9a-f]{6}$/i.test(color) ? Number.parseInt(color.slice(1), 16) : 0x9e9e9e;
  return `rgba(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255}, ${alpha})`;
}

/** How well a need is met at a place, 0 (not at all) to 5: blue for poor, green for good. */
function heat(level: number): string | null {
  if (level < 0.05) return null;
  const hue = 230 - (Math.min(5, level) / 5) * 135;
  return `hsla(${hue}, 85%, 48%, ${0.12 + (Math.min(5, level) / 5) * 0.5})`;
}

const inside = (polygon: readonly Point[], x: number, y: number): boolean => {
  let hit = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i] ?? [0, 0];
    const [xj, yj] = polygon[j] ?? [0, 0];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
};

/** Nearest placement id within 16 px of a canvas-local point (pure geometry; WU-205). */
export function pickPlacementAt(width: number, height: number, scene: Scene, plan: Plan | null, x: number, y: number): string | null {
  if (!plan) return null;
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  const scale = planFitScale(w, h, scene.size);
  const ox = (w - scene.size[0] * scale) / 2;
  const oy = (h - scene.size[1] * scale) / 2;
  let best: string | null = null;
  let bestDistance = 16;
  plan.placements.forEach((placement) => {
    const distance = Math.hypot(ox + placement.pos[0] * scale - x, oy + placement.pos[1] * scale - y);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = placement.id;
    }
  });
  return best;
}

/** The id of the sensor drawn nearest to a canvas point, within a finger's width. */
export function pickPlacement(canvas: HTMLCanvasElement, scene: Scene, plan: Plan | null, clientX: number, clientY: number): string | null {
  const box = canvas.getBoundingClientRect();
  return pickPlacementAt(canvas.clientWidth, canvas.clientHeight, scene, plan, clientX - box.left, clientY - box.top);
}

export function drawPlan(canvas: HTMLCanvasElement, scene: Scene, plan: Plan | null, picture: PlanPicture): void {
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  const width = Math.max(1, canvas.clientWidth);
  const height = Math.max(1, canvas.clientHeight);
  if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = '#11171e';
  ctx.fillRect(0, 0, width, height);
  const { scale, ox, oy } = frameOf(canvas, scene);
  const at = (x: number, y: number): [number, number] => [ox + x * scale, oy + y * scale];

  for (const room of scene.rooms) {
    ctx.beginPath();
    room.polygon.forEach(([x, y], index) => {
      const [px, py] = at(x, y);
      if (index === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.closePath();
    ctx.fillStyle = tint(room.floorColor, 0.5);
    ctx.fill();
  }

  const layer = picture.coverage && picture.capability ? plan?.coverage.find((c) => c.capability === picture.capability) : undefined;
  if (layer) {
    const { cellM, cols, rows, values } = layer;
    const side = cellM * scale + 0.5;
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const level = values[row * cols + col] ?? 0;
        const colour = heat(level);
        if (!colour) continue;
        const cx = (col + 0.5) * cellM;
        const cy = (row + 0.5) * cellM;
        if (!scene.rooms.some((room) => inside(room.polygon, cx, cy))) continue;
        const [px, py] = at(col * cellM, row * cellM);
        ctx.fillStyle = colour;
        ctx.fillRect(px, py, side, side);
      }
    }
  }

  const adaptiveHeat = picture.adaptiveHeat;
  if (adaptiveHeat) {
    const { cellM: heatCellM, tiles } = adaptiveHeat;
    const side = heatCellM * scale + 0.5;
    for (const tile of tiles) {
      const colour = heat(tile.level);
      if (!colour) continue;
      const [px, py] = at(tile.col * heatCellM, tile.row * heatCellM);
      ctx.fillStyle = colour;
      ctx.fillRect(px, py, side, side);
    }
  }

  for (const item of scene.furniture) {
    const [x, y, w, d] = item.rect;
    const [px, py] = at(x, y);
    ctx.fillStyle = tint(item.color, 0.9);
    ctx.fillRect(px, py, w * scale, d * scale);
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.35)';
    ctx.lineWidth = 1;
    ctx.strokeRect(px + 0.5, py + 0.5, w * scale - 1, d * scale - 1);
  }

  for (const zone of scene.privacyZones) {
    ctx.beginPath();
    zone.polygon.forEach(([x, y], index) => {
      const [px, py] = at(x, y);
      if (index === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.closePath();
    ctx.fillStyle = 'rgba(239, 83, 80, 0.1)';
    ctx.fill();
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = 'rgba(239, 83, 80, 0.75)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.setLineDash([]);
  }

  const line = (from: Point, to: Point, colour: string, thick: number): void => {
    ctx.beginPath();
    ctx.moveTo(...at(from[0], from[1]));
    ctx.lineTo(...at(to[0], to[1]));
    ctx.strokeStyle = colour;
    ctx.lineWidth = thick;
    ctx.lineCap = 'round';
    ctx.stroke();
  };
  for (const wall of scene.walls) {
    const [ax, ay] = wall.a;
    const [bx, by] = wall.b;
    const length = Math.hypot(bx - ax, by - ay);
    if (length < 0.01) continue;
    const along = (fraction: number): Point => [ax + (bx - ax) * fraction, ay + (by - ay) * fraction];
    const solid = Math.max(2, wall.thicknessM * scale);
    const opening = wall.opening;
    const from = opening ? opening.from : 1;
    const to = opening ? opening.to : 1;
    line(wall.a, along(from), '#d9d3c7', solid);
    line(along(to), wall.b, '#d9d3c7', solid);
    if (opening && opening.kind !== 'archway') {
      line(along(from), along(to), opening.kind === 'window' ? 'rgba(130, 205, 240, 0.9)' : 'rgba(255, 180, 60, 0.9)', Math.max(1.5, solid * 0.4));
    }
  }

  for (const source of scene.interference) {
    const [px, py] = at(source.pos[0], source.pos[1]);
    ctx.beginPath();
    ctx.arc(px, py, Math.max(3, source.radiusM * scale), 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255, 112, 67, 0.6)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
  for (const entry of scene.entries) {
    const [px, py] = at(entry[0], entry[1]);
    ctx.beginPath();
    ctx.arc(px, py, 4, 0, Math.PI * 2);
    ctx.fillStyle = '#66bb6a';
    ctx.fill();
  }
  for (const room of scene.rooms) {
    let cx = 0;
    let cy = 0;
    for (const [x, y] of room.polygon) {
      cx += x / room.polygon.length;
      cy += y / room.polygon.length;
    }
    const [px, py] = at(cx, cy);
    ctx.font = '600 12px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
    ctx.shadowColor = 'rgba(0, 0, 0, 0.8)';
    ctx.shadowBlur = 4;
    ctx.fillText(room.name, px, py);
    ctx.shadowBlur = 0;
  }

  const byId = new Map((plan?.placements ?? []).map((p) => [p.id, p] as const));
  (plan?.placements ?? []).forEach((placement, index) => {
    const [px, py] = at(placement.pos[0], placement.pos[1]);
    const tech = getTech(placement.techId);
    const colour = tech ? (MODALITY_COLOR[tech.modality] ?? '#ffffff') : '#ffffff';
    const yaw = (placement.yawDeg * Math.PI) / 180;
    const cover = tech?.coverage;
    if (cover?.type === 'cone' || cover?.type === 'ceiling') {
      const reach = Math.min(cover.nominalRangeM, 7) * scale;
      const spread = (cover.fovDeg * Math.PI) / 360;
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.arc(px, py, reach, cover.type === 'ceiling' ? 0 : yaw - spread, cover.type === 'ceiling' ? Math.PI * 2 : yaw + spread);
      ctx.closePath();
      ctx.fillStyle = tint(colour, 0.13);
      ctx.fill();
    } else if ((cover?.type === 'radial' || cover?.type === 'anchor') && cover) {
      ctx.beginPath();
      ctx.arc(px, py, Math.min(cover.nominalRangeM * 1.5, 4) * scale, 0, Math.PI * 2);
      ctx.fillStyle = tint(colour, 0.1);
      ctx.fill();
    } else if (cover?.type === 'link' && placement.linkTo) {
      const partner = byId.get(placement.linkTo);
      if (partner) line(placement.pos, partner.pos, tint(colour, 0.7), 2);
    } else if (cover?.type === 'zone' && placement.region) {
      const [x, y, w, d] = placement.region;
      const [rx, ry] = at(x, y);
      ctx.fillStyle = tint(colour, 0.28);
      ctx.fillRect(rx, ry, w * scale, d * scale);
    }
    if (placement.region) {
      const [x, y, w, d] = placement.region;
      const [rx, ry] = at(x, y);
      ctx.strokeStyle = tint(colour, 0.9);
      ctx.lineWidth = 1.5;
      ctx.strokeRect(rx, ry, w * scale, d * scale);
    }
    const picked = picture.selected === placement.id;
    ctx.beginPath();
    ctx.arc(px, py, picked ? 10 : 7, 0, Math.PI * 2);
    ctx.fillStyle = colour;
    ctx.fill();
    ctx.lineWidth = picked ? 3 : 2;
    ctx.strokeStyle = picked ? '#ffffff' : 'rgba(255, 255, 255, 0.75)';
    ctx.stroke();
    ctx.font = '700 10px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#0b0f13';
    ctx.fillText(String(index + 1), px, py + 0.5);
    if (tech) {
      ctx.font = '600 11px "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'left';
      ctx.fillStyle = picked ? '#ffffff' : 'rgba(255, 255, 255, 0.85)';
      ctx.shadowColor = 'rgba(0, 0, 0, 0.9)';
      ctx.shadowBlur = 4;
      ctx.fillText(tech.name, px + 11, py - 9);
      ctx.shadowBlur = 0;
    }
  });

  // 3D adaptive placements (WU-155): amber-outlined diamonds with a 3D#n label, drawn over the 2D plan.
  const adaptivePlan = picture.adaptive;
  if (adaptivePlan) {
    adaptivePlan.placements.forEach((placement, index) => {
      const [px, py] = at(placement.pos[0], placement.pos[1]);
      const tech = getTech(placement.techId);
      const colour = tech ? (MODALITY_COLOR[tech.modality] ?? '#ffffff') : '#ffffff';
      const picked = picture.adaptiveSelected === placement.id;
      const size = picked ? 12 : 9;
      ctx.beginPath();
      ctx.moveTo(px, py - size);
      ctx.lineTo(px + size, py);
      ctx.lineTo(px, py + size);
      ctx.lineTo(px - size, py);
      ctx.closePath();
      ctx.fillStyle = tint(colour, picked ? 1 : 0.92);
      ctx.fill();
      ctx.lineWidth = picked ? 3 : 2;
      ctx.strokeStyle = picked ? '#ffffff' : '#ffb74d';
      ctx.stroke();
      ctx.font = '700 10px system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#ffd54f';
      ctx.shadowColor = 'rgba(0, 0, 0, 0.9)';
      ctx.shadowBlur = 4;
      ctx.fillText(`3D#${index + 1} ${tech?.name ?? placement.techId}`, px + 12, py + 12);
      ctx.shadowBlur = 0;
    });
  }

  // Adversary worst-path overlay (WU-138): pink dashed path with waypoints, green start, red target ring,
  // and yellow "+" suggestion markers. Drawn last so it stays readable over rooms, furniture and sensors.
  const overlay = picture.adversary;
  if (overlay) {
    ctx.save();
    if (overlay.path.length > 0) {
      const trace = (): void => {
        ctx.beginPath();
        overlay.path.forEach(([x, y], index) => {
          const [px, py] = at(x, y);
          if (index === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        });
      };
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      trace();
      ctx.strokeStyle = 'rgba(8, 10, 14, 0.75)';
      ctx.lineWidth = 6;
      ctx.stroke();
      trace();
      ctx.strokeStyle = '#ff5cd6';
      ctx.lineWidth = 2.5;
      ctx.setLineDash([7, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
      for (const [x, y] of overlay.path) {
        const [px, py] = at(x, y);
        ctx.beginPath();
        ctx.arc(px, py, 1.8, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255, 92, 214, 0.9)';
        ctx.fill();
      }
      const first = overlay.path[0];
      const last = overlay.path.at(-1);
      if (first) {
        const [px, py] = at(first[0], first[1]);
        ctx.beginPath();
        ctx.arc(px, py, 4, 0, Math.PI * 2);
        ctx.fillStyle = '#69f0ae';
        ctx.fill();
        ctx.strokeStyle = 'rgba(8, 10, 14, 0.85)';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
      if (last) {
        const [px, py] = at(last[0], last[1]);
        ctx.beginPath();
        ctx.arc(px, py, 6.5, 0, Math.PI * 2);
        ctx.strokeStyle = '#ff5252';
        ctx.lineWidth = 2.5;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(px, py, 2, 0, Math.PI * 2);
        ctx.fillStyle = '#ff5252';
        ctx.fill();
      }
    }
    for (const [x, y] of overlay.suggestions) {
      const [px, py] = at(x, y);
      ctx.beginPath();
      ctx.arc(px, py, 5.5, 0, Math.PI * 2);
      ctx.fillStyle = '#ffd166';
      ctx.fill();
      ctx.strokeStyle = 'rgba(8, 10, 14, 0.9)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.font = '700 10px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#11171e';
      ctx.fillText('+', px, py + 0.5);
    }
    ctx.restore();
  }
}
