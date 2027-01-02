// Candidate placements: for every eligible technology, the sensible places it could go in this home.
import { unitCostMid, type TechType } from '@hearth/catalog';
import { CELL_WALK, distPointSeg, pointInPolygon, privacyMaxAt, type PhysicsContext } from '@hearth/physics';
import { makePlacement, type Point, type Rect, type Room, type Scene } from '@hearth/spec';

export type CandidatePlacement = ReturnType<typeof makePlacement>;

export interface Candidate {
  id: string;
  tech: TechType;
  placement: CandidatePlacement;
  /** The other end of a link-type device (the transmitter). */
  partner?: Point;
  costCny: number;
}

/** Distance from the wall surface to a wall-mounted sensor. */
const WALL_INSET_M = 0.15;
const WALL_STEP_M = 1;
const CEILING_STEP_M = 1.5;
/** Width of a bedside pressure mat. */
const MAT_WIDTH_M = 0.6;
/** Side of a square pressure mat placed in the middle of a floor area. */
const MAT_SQUARE_M = 1.2;

/** Mounting height and downward tilt that suit each wall-mounted technology. */
const WALL_PROFILE: Record<string, { heightM: number; tiltDeg: number }> = {
  'mmwave-fmcw': { heightM: 2.3, tiltDeg: 40 },
  'thermal-ir': { heightM: 2.2, tiltDeg: 35 },
  'rgb-camera': { heightM: 2.2, tiltDeg: 25 },
  'tof-depth': { heightM: 2.1, tiltDeg: 30 },
  pir: { heightM: 2.2, tiltDeg: 25 },
};

const snap = (v: number) => Math.round(v * 1000) / 1000;
const degrees = (dy: number, dx: number) => (Math.atan2(dy, dx) * 180) / Math.PI;

function centroid(poly: readonly Point[]): Point {
  let x = 0;
  let y = 0;
  for (const p of poly) {
    x += p[0];
    y += p[1];
  }
  return [x / poly.length, y / poly.length];
}

function bounds(poly: readonly Point[]): Rect {
  const xs = poly.map((p) => p[0]);
  const ys = poly.map((p) => p[1]);
  const x0 = Math.min(...xs);
  const y0 = Math.min(...ys);
  return [x0, y0, Math.max(...xs) - x0, Math.max(...ys) - y0];
}

function insideRect(x: number, y: number, rect: Rect): boolean {
  return x >= rect[0] - 0.01 && y >= rect[1] - 0.01 && x <= rect[0] + rect[2] + 0.01 && y <= rect[1] + rect[3] + 0.01;
}

function roomAt(scene: Scene, x: number, y: number): Room | undefined {
  return scene.rooms.find((r) => pointInPolygon(x, y, r.polygon));
}

function isWalkable(ctx: PhysicsContext, x: number, y: number): boolean {
  const g = ctx.grid;
  const col = Math.floor(x / g.cellM);
  const row = Math.floor(y / g.cellM);
  if (col < 0 || row < 0 || col >= g.cols || row >= g.rows) return false;
  return g.kind[row * g.cols + col] === CELL_WALK;
}

/** A sensor may not be mounted inside a privacy zone stricter than its own intrusion level. */
function mountable(ctx: PhysicsContext, x: number, y: number, tech: TechType): boolean {
  return isWalkable(ctx, x, y) && privacyMaxAt(ctx, x, y) >= tech.privacy.intrusion;
}

const BOUNDARY_EPS_M = 1e-6;

/** Point inside or exactly on the boundary of a closed polygon. */
export function pointInClosedPolygon(x: number, y: number, poly: readonly Point[]): boolean {
  if (pointInPolygon(x, y, poly)) return true;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a && b && distPointSeg(x, y, a[0], a[1], b[0], b[1]).d <= BOUNDARY_EPS_M) return true;
  }
  return false;
}

/** Whether a fixed mounting position falls inside any no-install zone (boundary included). */
export function inNoInstallZone(scene: Pick<Scene, 'constraints'>, pos: Point): boolean {
  const zones = scene.constraints.noInstallZones;
  if (!zones || zones.length === 0) return false;
  return zones.some((z) => pointInClosedPolygon(pos[0], pos[1], z.polygon));
}

/** Spots along a room's walls, each facing into the room. */
function wallSpots(room: Room): Array<{ x: number; y: number; yawDeg: number }> {
  const poly = room.polygon;
  const c = centroid(poly);
  const out: Array<{ x: number; y: number; yawDeg: number }> = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    if (!a || !b) continue;
    const ex = b[0] - a[0];
    const ey = b[1] - a[1];
    const len = Math.hypot(ex, ey);
    if (len < 0.6) continue;
    let nx = -ey / len;
    let ny = ex / len;
    if ((c[0] - a[0]) * nx + (c[1] - a[1]) * ny < 0) {
      nx = -nx;
      ny = -ny;
    }
    const count = Math.max(1, Math.round(len / WALL_STEP_M));
    for (let k = 0; k < count; k++) {
      const t = (k + 0.5) / count;
      out.push({ x: a[0] + ex * t + nx * WALL_INSET_M, y: a[1] + ey * t + ny * WALL_INSET_M, yawDeg: degrees(ny, nx) });
    }
  }
  return out;
}

/** Strips of floor beside each bed that lie inside the home: where feet land when someone gets up at night. */
function bedsideStrips(scene: Scene): Array<{ rect: Rect; areaM2: number }> {
  const out: Array<{ rect: Rect; areaM2: number }> = [];
  for (const f of scene.furniture) {
    if (f.kind !== 'bed') continue;
    const [x, y, w, h] = f.rect;
    const strips: Rect[] = [
      [x, y - MAT_WIDTH_M, w, MAT_WIDTH_M],
      [x, y + h, w, MAT_WIDTH_M],
      [x - MAT_WIDTH_M, y, MAT_WIDTH_M, h],
      [x + w, y, MAT_WIDTH_M, h],
    ];
    const room = roomAt(scene, x + w / 2, y + h / 2);
    if (!room) continue;
    const home = bounds(room.polygon);
    for (const rect of strips) {
      if (insideRect(rect[0], rect[1], home) && insideRect(rect[0] + rect[2], rect[1] + rect[3], home)) {
        out.push({ rect, areaM2: rect[2] * rect[3] });
      }
    }
  }
  return out;
}

/** A power point sits on a wall face; step just inside the room where the device would actually stand. */
function indoorSpot(ctx: PhysicsContext, point: Point): Point | undefined {
  const steps: Array<[number, number]> = [
    [0, 0], [-0.25, 0], [0.25, 0], [0, -0.25], [0, 0.25],
    [-0.25, -0.25], [0.25, 0.25], [-0.25, 0.25], [0.25, -0.25],
  ];
  for (const [dx, dy] of steps) {
    const x = point[0] + dx;
    const y = point[1] + dy;
    if (isWalkable(ctx, x, y)) return [x, y];
  }
  return undefined;
}

export function generateCandidates(scene: Scene, ctx: PhysicsContext, techs: TechType[]): { candidates: Candidate[]; warnings: string[] } {
  const candidates: Candidate[] = [];
  const warnings: string[] = [];
  const perTech = new Map<string, number>();
  const router = scene.interference.find((s) => s.kind === 'wifi-ap')?.pos;
  const firstRoom = scene.rooms[0];
  // Wall and ceiling mounts are treated as drilling mounts until the catalog carries a no-drill mounting flag.
  const canDrill = scene.constraints.allowDrilling;
  let skippedNoInstall = 0;
  if (!canDrill && techs.some((t) => t.mounts.includes('wall') || t.mounts.includes('ceiling'))) {
    warnings.push('不允许打孔：已跳过墙面 / 天花安装候选（当前规则将 wall / ceiling 视为需打孔安装方式）。');
  }

  const add = (
    tech: TechType,
    placement: Partial<CandidatePlacement> & Pick<CandidatePlacement, 'techId' | 'mount' | 'pos'>,
    extra: { partner?: Point; areaM2?: number } = {},
  ) => {
    const excluded = placement.mount !== 'wearable'
      && (inNoInstallZone(scene, placement.pos)
        || (extra.partner !== undefined && inNoInstallZone(scene, extra.partner)));
    if (excluded) {
      skippedNoInstall += 1;
      return;
    }
    const n = (perTech.get(tech.id) ?? 0) + 1;
    perTech.set(tech.id, n);
    const hardware = tech.cost.perM2 ? (extra.areaM2 ?? 0) * unitCostMid(tech) : unitCostMid(tech);
    const costCny = Math.round(hardware + tech.cost.installCny);
    candidates.push({
      id: `c${candidates.length}`,
      tech,
      placement: makePlacement({ ...placement, id: `${tech.id}-${n}`, costCny }),
      partner: extra.partner,
      costCny,
    });
  };

  for (const tech of techs) {
    const mounts = tech.mounts;
    const profile = WALL_PROFILE[tech.id] ?? { heightM: 2.3, tiltDeg: 35 };
    const base = { techId: tech.id, yawDeg: 0, tiltDeg: 0 };
    if (tech.coverage.type === 'anchor') {
      // One anchor gives a direction, not a position. Pairing anchors is not modelled yet, so keep them out of automatic plans.
      warnings.push(`${tech.name}需要至少两个基站协同定位，本版规划器尚未建模成对布点，暂不参与自动选型。`);
      continue;
    }

    // A geophone couples to the floor or a wall base, so structure-borne sensors never get camera-style wall spots.
    if (canDrill && mounts.includes('wall') && tech.coverage.type !== 'structural') {
      for (const room of scene.rooms) {
        for (const spot of wallSpots(room)) {
          if (!mountable(ctx, spot.x, spot.y, tech)) continue;
          add(tech, {
            ...base, mount: 'wall', pos: [snap(spot.x), snap(spot.y)], heightM: profile.heightM,
            yawDeg: Math.round(spot.yawDeg), tiltDeg: profile.tiltDeg, roomId: room.id,
          });
        }
      }
    }

    if (canDrill && mounts.includes('ceiling')) {
      for (const room of scene.rooms) {
        const [x, y, w, h] = bounds(room.polygon);
        const cols = Math.max(1, Math.round(w / CEILING_STEP_M));
        const rows = Math.max(1, Math.round(h / CEILING_STEP_M));
        for (let i = 0; i < cols; i++) {
          for (let j = 0; j < rows; j++) {
            const px = x + ((i + 0.5) * w) / cols;
            const py = y + ((j + 0.5) * h) / rows;
            if (!mountable(ctx, px, py, tech)) continue;
            add(tech, { ...base, mount: 'ceiling', pos: [snap(px), snap(py)], heightM: snap(room.ceilingM - 0.05), tiltDeg: 90, roomId: room.id });
          }
        }
      }
    }

    if (mounts.includes('link-rx')) {
      // WiFi sensing reuses the home's router as the transmitter; without one there is nothing to evaluate.
      if (router === undefined || tech.coverage.type !== 'link') {
        warnings.push('场景中没有路由器（wifi-ap 干扰源），无法评估 WiFi 感知链路。');
        continue;
      }
      for (const point of scene.powerPoints) {
        const spot = indoorSpot(ctx, point);
        if (!spot) continue;
        const [px, py] = spot;
        const linkLength = Math.hypot(px - router[0], py - router[1]);
        if (linkLength < 1.5 || linkLength > tech.coverage.maxLinkM || !mountable(ctx, px, py, tech)) continue;
        add(tech, { ...base, mount: 'link-rx', pos: [snap(px), snap(py)], heightM: 1 }, { partner: router });
      }
    } else if (mounts.includes('table')) {
      for (const point of scene.powerPoints) {
        const spot = indoorSpot(ctx, point);
        if (!spot) continue;
        const [px, py] = spot;
        const room = roomAt(scene, px, py);
        if (!room || !mountable(ctx, px, py, tech)) continue;
        const c = centroid(room.polygon);
        add(tech, {
          ...base, mount: 'table', pos: [snap(px), snap(py)], heightM: 1,
          yawDeg: Math.round(degrees(c[1] - py, c[0] - px)), tiltDeg: 10, roomId: room.id,
        });
      }
    }

    if (mounts.includes('furniture')) {
      for (const f of scene.furniture) {
        if (!f.lieOn || f.kind !== 'bed') continue;
        add(tech, {
          ...base, mount: 'furniture', pos: [snap(f.rect[0] + f.rect[2] / 2), snap(f.rect[1] + f.rect[3] / 2)],
          heightM: f.heightM, region: f.rect, furnitureId: f.id,
        });
      }
    }

    if (mounts.includes('floor') && tech.coverage.type === 'zone') {
      const regions = bedsideStrips(scene);
      for (const room of scene.rooms) {
        const b = bounds(room.polygon);
        regions.push({ rect: b, areaM2: b[2] * b[3] });
        // A square mat in a few positions: enough choice to cover where people actually stand or fall.
        const mw = Math.min(MAT_SQUARE_M, b[2]);
        const mh = Math.min(MAT_SQUARE_M, b[3]);
        const spots: Array<[number, number]> = [[0.5, 0.5], [0.25, 0.5], [0.75, 0.5], [0.5, 0.25], [0.5, 0.75]];
        for (const [fx, fy] of spots) {
          // The mat's centre follows the fraction, but the mat itself never leaves the room.
          const x0 = Math.min(Math.max(b[0] + b[2] * fx - mw / 2, b[0]), b[0] + b[2] - mw);
          const y0 = Math.min(Math.max(b[1] + b[3] * fy - mh / 2, b[1]), b[1] + b[3] - mh);
          regions.push({ rect: [snap(x0), snap(y0), mw, mh], areaM2: mw * mh });
        }
      }
      for (const r of regions) {
        add(tech, {
          ...base, mount: 'floor', pos: [snap(r.rect[0] + r.rect[2] / 2), snap(r.rect[1] + r.rect[3] / 2)], heightM: 0, region: r.rect,
        }, { areaM2: r.areaM2 });
      }
    }

    if (tech.coverage.type === 'structural') {
      // One vibration sensor per corner is enough to choose from; structure-borne sensing ignores walls.
      for (const room of scene.rooms) {
        const b = bounds(room.polygon);
        const corners: Array<[number, number]> = [[0.3, 0.3], [b[2] - 0.3, 0.3], [0.3, b[3] - 0.3], [b[2] - 0.3, b[3] - 0.3]];
        for (const [dx, dy] of corners) {
          const px = b[0] + dx;
          const py = b[1] + dy;
          if (!mountable(ctx, px, py, tech)) continue;
          add(tech, { ...base, mount: 'floor', pos: [snap(px), snap(py)], heightM: 0.1, roomId: room.id });
        }
      }
    }

    if (mounts.includes('portal')) {
      for (const wall of scene.walls) {
        const op = wall.opening;
        if (!op) continue;
        const mid: Point = [(wall.a[0] + wall.b[0]) / 2, (wall.a[1] + wall.b[1]) / 2];
        // Interior doors tell which room someone enters; windows only matter where an intruder could climb in.
        if (op.kind === 'window' && !scene.entries.some((e) => Math.hypot(e[0] - mid[0], e[1] - mid[1]) < 0.8)) continue;
        add(tech, {
          ...base, mount: 'portal', pos: [snap(mid[0]), snap(mid[1])], heightM: op.kind === 'window' ? snap((op.sillM + op.headM) / 2) : 1.2,
        });
      }
    }

    if (mounts.includes('wearable') && scene.residents[0] !== undefined) {
      // One wearable for the main person being cared for; it is a complement, not a substitute for home sensors.
      add(tech, { ...base, mount: 'wearable', pos: [0, 0], heightM: 1, residentId: scene.residents[0].id });
    }

    if (mounts.includes('whole-house')) {
      const at: Point = scene.powerPoints[0] ?? (firstRoom ? centroid(firstRoom.polygon) : [0, 0]);
      add(tech, { ...base, mount: 'whole-house', pos: [snap(at[0]), snap(at[1])], heightM: 1.4 });
    }
  }
  if (skippedNoInstall > 0) {
    warnings.push(`已剔除 ${skippedNoInstall} 个落在禁装区（noInstallZones）内的候选位（含链路对端位于禁装区者；禁装区为硬约束，可穿戴设备非固定安装位不受限）。`);
  }
  return { candidates, warnings };
}
