// Deployment card (F16-07): corner-relative coordinates, install method, tolerances, routing, BOM range,
// power, an acceptance walking route, and acceptance deviations that write back calibration provenance.
import { getTech, type TechType } from '@hearth/catalog';
import { pointInPolygon } from '@hearth/physics';
import {
  Scene, type Mount, type Placement, type Plan, type Point, type Room, type Scene as SceneType,
} from '@hearth/spec';
import type { FamilyId } from './families.ts';

export interface CornerOffset {
  id: 'nw' | 'ne' | 'sw' | 'se';
  label: string;
  dxM: number;
  dyM: number;
}

export interface DeploymentStep {
  placementId: string;
  techId: string;
  techName: string;
  roomId?: string;
  roomName: string;
  mount: Mount;
  pos: Point;
  heightM: number;
  yawDeg: number;
  tiltDeg: number;
  corner?: CornerOffset;
  toleranceM: number;
  toleranceDeg: number;
  installMethod: string;
  routing: string;
  power: { kind: string; watts: number };
}

export interface DeploymentBomLine {
  techId: string;
  techName: string;
  qty: number;
  areaM2?: number;
  unitCostRangeCny: [number, number];
  /** Hardware total range for the quantity (per-m² hardware when areaM2 is set). */
  hardwareRangeCny: [number, number];
  installCny: number;
  installMinutes: number;
  powerWattsTotal: number;
  powerKind: string;
}

export interface AcceptanceWaypoint {
  id: string;
  kind: 'entry' | 'room';
  roomId?: string;
  roomName: string;
  pos: Point;
  check: string;
}

export interface DeploymentCard {
  sceneId: string;
  family?: FamilyId;
  planSeed: number;
  items: DeploymentStep[];
  bom: DeploymentBomLine[];
  totalCostRangeCny: [number, number];
  installMinutes: number;
  powerWattsTotal: number;
  route: AcceptanceWaypoint[];
  warnings: string[];
}

export interface AcceptanceReading {
  placementId: string;
  measuredPos?: Point;
  measuredHeightM?: number;
}

export interface Deviation {
  placementId: string;
  techId: string;
  kind: 'missing' | 'position' | 'height';
  deltaM: number;
  toleranceM: number;
  exceedsTolerance: boolean;
  message: string;
}

export interface AcceptanceOutcome {
  accepted: boolean;
  deviations: Deviation[];
  triggersReplan: boolean;
  reason?: string;
  /** Scene after calibration provenance write-back; pass it to `topPlansForFamily` / `plan` to replan. */
  scene: SceneType;
}

const round = (v: number): number => Math.round(v * 1000) / 1000;

const MOUNT_TOLERANCE_M: Record<Mount, number> = {
  wall: 0.1, ceiling: 0.1, floor: 0.05, table: 0.05, furniture: 0.02,
  'link-tx': 0.1, 'link-rx': 0.1, anchor: 0.05, wearable: 0, 'whole-house': 0.1, portal: 0.05,
};

const MOUNT_TOLERANCE_DEG: Record<Mount, number> = {
  wall: 5, ceiling: 5, floor: 180, table: 10, furniture: 180,
  'link-tx': 180, 'link-rx': 180, anchor: 5, wearable: 180, 'whole-house': 180, portal: 10,
};

const MOUNT_MINUTES: Record<Mount, number> = {
  wall: 25, ceiling: 40, floor: 15, table: 5, furniture: 5,
  'link-tx': 0, 'link-rx': 5, anchor: 30, wearable: 0, 'whole-house': 30, portal: 10,
};

const MOUNT_METHOD: Record<Mount, string> = {
  wall: '墙面安装（当前规划按需打孔固定；免打孔支架待技术库补元数据）',
  ceiling: '天花安装（需打孔固定）',
  floor: '地面/床边铺设（压垫类）',
  table: '桌面放置',
  furniture: '床垫下或家具内放置',
  portal: '门窗框粘贴/螺丝固定',
  'link-rx': '电源点位放置并与发射端配对',
  'link-tx': '与接收端配对安装',
  anchor: '墙面/天花固定（需成对基站）',
  wearable: '由指定住户佩戴',
  'whole-house': '配电箱/电表处接入',
};

function roomContaining(scene: Scene, pos: Point): Room | undefined {
  return scene.rooms.find((room) => pointInPolygon(pos[0], pos[1], room.polygon));
}

function cornerOffset(room: Room, pos: Point): CornerOffset {
  const xs = room.polygon.map((p) => p[0]);
  const ys = room.polygon.map((p) => p[1]);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const corners: Array<{ id: CornerOffset['id']; label: string; x: number; y: number }> = [
    { id: 'nw', label: '左上角', x: minX, y: minY },
    { id: 'ne', label: '右上角', x: maxX, y: minY },
    { id: 'sw', label: '左下角', x: minX, y: maxY },
    { id: 'se', label: '右下角', x: maxX, y: maxY },
  ];
  let best = corners[0]!;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const corner of corners) {
    const distance = Math.hypot(pos[0] - corner.x, pos[1] - corner.y);
    if (distance < bestDistance - 1e-9) {
      bestDistance = distance;
      best = corner;
    }
  }
  return { id: best.id, label: best.label, dxM: round(Math.abs(pos[0] - best.x)), dyM: round(Math.abs(pos[1] - best.y)) };
}

function routingFor(scene: Scene, tech: TechType, placement: Placement): string {
  if (tech.power.kind === 'battery') return '电池供电，无需走线；验收时记录电池更换周期。';
  if (tech.power.kind === 'passive') return '无源器件，无需供电与走线。';
  if (scene.powerPoints.length === 0) return '有线供电：场景未登记电源点位，请现场确认走线。';
  let nearest = Number.POSITIVE_INFINITY;
  for (const [x, y] of scene.powerPoints) nearest = Math.min(nearest, Math.hypot(x - placement.pos[0], y - placement.pos[1]));
  return `有线供电：距最近电源点位约 ${nearest.toFixed(1)} m，沿墙脚线或天花走线（估算，现场确认）。`;
}

function centroid(polygon: readonly Point[]): Point {
  let x = 0;
  let y = 0;
  for (const p of polygon) {
    x += p[0];
    y += p[1];
  }
  return [round(x / polygon.length), round(y / polygon.length)];
}

/** Build the installable deployment card for a plan. Coordinates are relative to the room's nearest corner. */
export function deploymentCard(
  scene: Scene,
  plan: Pick<Plan, 'placements' | 'bom' | 'seed'>,
  options: { family?: FamilyId } = {},
): DeploymentCard {
  const warnings: string[] = [];
  const items: DeploymentStep[] = [];
  for (const placement of plan.placements) {
    const tech = getTech(placement.techId);
    if (!tech) {
      warnings.push(`未知技术 ${placement.techId}（${placement.id}），未写入部署卡。`);
      continue;
    }
    const room = placement.roomId !== undefined
      ? scene.rooms.find((r) => r.id === placement.roomId) ?? roomContaining(scene, placement.pos)
      : roomContaining(scene, placement.pos);
    const corner = room ? cornerOffset(room, placement.pos) : undefined;
    items.push({
      placementId: placement.id,
      techId: tech.id,
      techName: tech.name,
      roomId: room?.id,
      roomName: room?.name ?? '全屋',
      mount: placement.mount,
      pos: [placement.pos[0], placement.pos[1]],
      heightM: placement.heightM,
      yawDeg: placement.yawDeg,
      tiltDeg: placement.tiltDeg,
      corner,
      toleranceM: MOUNT_TOLERANCE_M[placement.mount],
      toleranceDeg: MOUNT_TOLERANCE_DEG[placement.mount],
      installMethod: MOUNT_METHOD[placement.mount],
      routing: routingFor(scene, tech, placement),
      power: { kind: tech.power.kind, watts: tech.power.watts },
    });
  }

  const bom: DeploymentBomLine[] = plan.bom.map((line) => {
    const tech = getTech(line.techId);
    const placements = plan.placements.filter((p) => p.techId === line.techId);
    const quantity = line.areaM2 ?? line.qty;
    const [low, high] = tech?.cost.unitCny ?? [line.unitCostCny, line.unitCostCny];
    const installMinutes = placements.reduce((sum, p) => sum + MOUNT_MINUTES[p.mount], 0);
    const powerWattsTotal = placements.reduce((sum, p) => sum + (getTech(p.techId)?.power.watts ?? 0), 0);
    return {
      techId: line.techId,
      techName: tech?.name ?? line.techId,
      qty: line.qty,
      ...(line.areaM2 === undefined ? {} : { areaM2: line.areaM2 }),
      unitCostRangeCny: [low, high],
      hardwareRangeCny: [round(low * quantity), round(high * quantity)],
      installCny: line.installCny,
      installMinutes,
      powerWattsTotal: round(powerWattsTotal),
      powerKind: tech?.power.kind ?? 'wired',
    };
  });
  let lowTotal = 0;
  let highTotal = 0;
  let installMinutes = 0;
  let powerWattsTotal = 0;
  for (const line of bom) {
    lowTotal += line.hardwareRangeCny[0] + line.installCny;
    highTotal += line.hardwareRangeCny[1] + line.installCny;
    installMinutes += line.installMinutes;
    powerWattsTotal += line.powerWattsTotal;
  }

  const route: AcceptanceWaypoint[] = [];
  scene.entries.forEach((entry, index) => {
    route.push({
      id: `entry-${index + 1}`, kind: 'entry', roomName: `入口 ${index + 1}`, pos: [round(entry[0]), round(entry[1])],
      check: '从入口进入，确认设备通电/联网与状态上报正常。',
    });
  });
  for (const room of scene.rooms) {
    const needs = scene.requirements.filter((req) => req.zoneId === room.id).length;
    route.push({
      id: `room-${room.id}`, kind: 'room', roomId: room.id, roomName: room.name, pos: centroid(room.polygon),
      check: `在${room.name}中心与床边走动，逐项核对 ${needs} 条需求的覆盖与告警去重。`,
    });
  }
  if (route.length === 0) {
    route.push({ id: 'home', kind: 'room', roomName: '全屋', pos: centroid(scene.rooms[0]?.polygon ?? [[0, 0]]), check: '沿全屋走一圈确认设备状态。' });
  }

  return {
    sceneId: scene.id,
    ...(options.family === undefined ? {} : { family: options.family }),
    planSeed: plan.seed,
    items,
    bom,
    totalCostRangeCny: [round(lowTotal), round(highTotal)],
    installMinutes,
    powerWattsTotal: round(powerWattsTotal),
    route,
    warnings,
  };
}

/**
 * Compare measured acceptance positions with the card. Position/height deviations above the mount tolerance
 * trigger one replan; the returned scene carries the write-back provenance for the next planning run.
 */
export function evaluateAcceptance(scene: Scene, card: DeploymentCard, readings: readonly AcceptanceReading[]): AcceptanceOutcome {
  const byId = new Map(readings.map((reading) => [reading.placementId, reading] as const));
  const deviations: Deviation[] = [];
  for (const item of card.items) {
    const reading = byId.get(item.placementId);
    if (!reading) {
      deviations.push({
        placementId: item.placementId, techId: item.techId, kind: 'missing', deltaM: 0, toleranceM: item.toleranceM,
        exceedsTolerance: false, message: '尚未记录验收结果。',
      });
      continue;
    }
    if (reading.measuredPos) {
      const delta = Math.hypot(reading.measuredPos[0] - item.pos[0], reading.measuredPos[1] - item.pos[1]);
      const exceeds = delta > item.toleranceM + 1e-9;
      deviations.push({
        placementId: item.placementId, techId: item.techId, kind: 'position', deltaM: round(delta), toleranceM: item.toleranceM,
        exceedsTolerance: exceeds,
        message: exceeds
          ? `位置偏差 ${round(delta)} m 超过容差 ${item.toleranceM} m，需回写标定并重规划。`
          : `位置偏差 ${round(delta)} m 在容差内。`,
      });
    }
    if (reading.measuredHeightM !== undefined) {
      const delta = Math.abs(reading.measuredHeightM - item.heightM);
      const exceeds = delta > item.toleranceM + 1e-9;
      deviations.push({
        placementId: item.placementId, techId: item.techId, kind: 'height', deltaM: round(delta), toleranceM: item.toleranceM,
        exceedsTolerance: exceeds,
        message: exceeds
          ? `高度偏差 ${round(delta)} m 超过容差 ${item.toleranceM} m，需回写标定并重规划。`
          : `高度偏差 ${round(delta)} m 在容差内。`,
      });
    }
  }
  const triggersReplan = deviations.some((d) => d.exceedsTolerance);
  const accepted = !deviations.some((d) => d.kind === 'missing' || d.exceedsTolerance);
  const provenance = { ...scene.provenance };
  for (const item of card.items) {
    const worst = deviations
      .filter((d) => d.placementId === item.placementId)
      .sort((a, b) => Number(b.exceedsTolerance) - Number(a.exceedsTolerance) || b.deltaM - a.deltaM)[0];
    if (!worst) {
      provenance[`calibration.placement.${item.placementId}`] = {
        source: 'calibration', confidence: 0.9, note: 'acceptance verified within tolerance',
      };
    } else if (worst.kind === 'missing') {
      provenance[`calibration.placement.${item.placementId}`] = {
        source: 'calibration', confidence: 0.5, note: 'acceptance reading missing; not yet verified',
      };
    } else if (!worst.exceedsTolerance) {
      provenance[`calibration.placement.${item.placementId}`] = {
        source: 'calibration', confidence: 0.9,
        note: `acceptance ${worst.kind} deviation ${worst.deltaM}m within tolerance ${worst.toleranceM}m`,
      };
    } else {
      provenance[`calibration.placement.${item.placementId}`] = {
        source: 'calibration', confidence: 0.3,
        note: `acceptance ${worst.kind} deviation ${worst.deltaM}m exceeds tolerance ${worst.toleranceM}m; replan triggered`,
      };
    }
  }
  const exceeded = deviations.filter((d) => d.exceedsTolerance).map((d) => d.placementId);
  if (triggersReplan) {
    provenance['replan.triggered'] = {
      source: 'calibration', confidence: 0.5, note: `acceptance deviation exceeded tolerance: ${exceeded.join(', ')}`,
    };
  }
  return {
    accepted,
    deviations,
    triggersReplan,
    ...(exceeded.length > 0 ? { reason: `验收偏差超过容差：${exceeded.join('、')}` } : {}),
    scene: Scene.parse({ ...scene, provenance }),
  };
}
