// Native AR scan import bridge (F16-03): RoomPlan / ARCore export JSON becomes a canonical Scene with
// ar-measure provenance. Pure local processing; synthetic exports are tested, real-device capture is not.
import { ROOM_KINDS, Scene as SceneSchema, buildPolygonScene, requirementTemplate, zoneOfRoom } from '@hearth/spec';
import type {
  Point, PolygonOpeningSpec, PolygonWallSpec, Provenance, RequirementProfile, RoomKind, Scene as SceneType, WallMaterial,
} from '@hearth/spec';

export type ArScanSource = 'roomplan' | 'arcore';

export interface ArImportOptions {
  /** Explicit local-processing consent (no upload, no source file retained). */
  consent: boolean;
  name?: string;
  id?: string;
  profile?: RequirementProfile;
}

export interface ArImportResult {
  scene: SceneType;
  source: ArScanSource;
  roomCount: number;
  wallCount: number;
  openingCount: number;
  warnings: string[];
}

const UNIT_SCALE: Record<string, number> = { m: 1, cm: 0.01, mm: 0.001 };
const ROOM_KIND_SET: ReadonlySet<string> = new Set(ROOM_KINDS);
const ROOM_KIND_HINTS: ReadonlyArray<readonly [RegExp, RoomKind]> = [
  [/bed|卧室|主卧|次卧/, 'bedroom'],
  [/bath|toilet|卫|厕|浴/, 'bathroom'],
  [/kitchen|厨/, 'kitchen'],
  [/hall|corridor|走廊|过道/, 'hallway'],
  [/study|书房/, 'study'],
  [/balcony|阳台/, 'balcony'],
  [/dining|餐厅/, 'dining'],
  [/entry|玄关|入口/, 'entry'],
  [/storage|储|衣帽/, 'storage'],
  [/living|客厅|起居|厅/, 'living'],
];
const DEFAULT_HEIGHT_M = 2.7;
const DEFAULT_THICKNESS_M = 0.1;
const DEFAULT_DOOR_WIDTH_M = 0.9;
const DEFAULT_WINDOW_WIDTH_M = 1.2;
const SNAP_TOLERANCE_M = 0.5;

interface Origin {
  x: number;
  y: number;
}

interface ParsedRoom {
  id: string;
  name: string;
  kind: RoomKind;
  polygon: Point[];
}

interface ParsedWall {
  id: string;
  a: Point;
  b: Point;
  heightM: number;
  thicknessM: number;
}

interface ParsedOpening {
  id: string;
  kind: 'door' | 'window';
  pos: Point;
  widthM: number;
}

interface AssignedOpening {
  opening: ParsedOpening;
  f0: number;
  f1: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const finite = (value: unknown, label: string): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${label}不是有效数字`);
  return value;
};

const scaledPoint = (raw: unknown, label: string, scale: number, origin: Origin = { x: 0, y: 0 }): Point => {
  if (!Array.isArray(raw) || raw.length < 2) throw new Error(`${label}需要 [x, y] 坐标`);
  const x = finite(raw[0], `${label} 的 x`) * scale - origin.x;
  const y = finite(raw[1], `${label} 的 y`) * scale - origin.y;
  return [x, y];
};

const samePoint = (a: Point, b: Point): boolean => Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6;

const cleanPolygon = (points: readonly Point[]): Point[] => {
  const out: Point[] = [];
  for (const point of points) {
    const last = out[out.length - 1];
    if (!last || !samePoint(last, point)) out.push(point);
  }
  const first = out[0];
  const last = out[out.length - 1];
  if (first && last && out.length > 1 && samePoint(first, last)) out.pop();
  return out;
};

const polygonArea = (polygon: readonly Point[]): number => {
  let twice = 0;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    if (a && b) twice += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(twice) / 2;
};

const roomKindOf = (rawKind: unknown, name: string, id: string, warnings: string[]): RoomKind => {
  const text = typeof rawKind === 'string' ? rawKind.trim() : '';
  if (ROOM_KIND_SET.has(text)) return text as RoomKind;
  const hint = `${text} ${name} ${id}`.toLowerCase();
  const matched = ROOM_KIND_HINTS.find(([pattern]) => pattern.test(hint));
  if (matched) return matched[1];
  warnings.push(`房间 ${id} 类型未识别，按 other 导入`);
  return 'other';
};

const parseRooms = (raw: unknown, scale: number, warnings: string[]): ParsedRoom[] => {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error('AR 扫描没有房间数据');
  if (raw.length > 32) throw new Error('AR 扫描房间数量过多（最多 32 个）');
  const out: ParsedRoom[] = [];
  const usedIds = new Set<string>();
  raw.forEach((item, index) => {
    if (!isRecord(item)) throw new Error(`房间 ${index + 1} 格式无效`);
    const polygonRaw = item.polygon;
    if (!Array.isArray(polygonRaw) || polygonRaw.length < 3 || polygonRaw.length > 64) {
      throw new Error(`房间 ${index + 1} 需要 3–64 个顶点`);
    }
    const points: Point[] = [];
    polygonRaw.forEach((point, vertex) => {
      if (!Array.isArray(point) || point.length < 2) throw new Error(`房间 ${index + 1} 顶点 ${vertex + 1} 格式无效`);
      points.push([
        finite(point[0], `房间 ${index + 1} 顶点 ${vertex + 1} 的 x`) * scale,
        finite(point[1], `房间 ${index + 1} 顶点 ${vertex + 1} 的 y`) * scale,
      ]);
    });
    const polygon = cleanPolygon(points);
    if (polygon.length < 3) throw new Error(`房间 ${index + 1} 去重后不足 3 个顶点`);
    if (!(polygonArea(polygon) > 0.05)) throw new Error(`房间 ${index + 1} 面积无效`);
    const baseId = typeof item.id === 'string' && item.id.trim() !== '' ? item.id.trim() : `room-${index + 1}`;
    let id = baseId;
    for (let suffix = 2; usedIds.has(id); suffix += 1) id = `${baseId}-${suffix}`;
    usedIds.add(id);
    const name = typeof item.name === 'string' && item.name.trim() !== '' ? item.name.trim() : `房间 ${index + 1}`;
    out.push({ id, name, kind: roomKindOf(item.kind, name, id, warnings), polygon });
  });
  return out;
};

const wallTransformToSegment = (raw: unknown, index: number, scale: number, origin: Origin): ParsedWall => {
  if (!isRecord(raw)) throw new Error(`墙体 ${index + 1} 格式无效`);
  if (!Array.isArray(raw.transform) || raw.transform.length !== 16) throw new Error(`墙体 ${index + 1} 的 transform 需要 16 个数字`);
  if (!Array.isArray(raw.dimensions) || raw.dimensions.length < 3) throw new Error(`墙体 ${index + 1} 的 dimensions 需要 [宽, 高, 厚]`);
  const m = raw.transform.map((value, i) => finite(value, `墙体 ${index + 1} transform[${i}]`));
  const width = finite(raw.dimensions[0], `墙体 ${index + 1} 宽度`) * scale;
  const height = finite(raw.dimensions[1], `墙体 ${index + 1} 高度`) * scale;
  const thickness = finite(raw.dimensions[2], `墙体 ${index + 1} 厚度`) * scale;
  if (!(width > 0.05 && height > 0.1 && thickness > 0)) throw new Error(`墙体 ${index + 1} 尺寸无效`);
  const ax = finite(m[0], `墙体 ${index + 1} transform[0]`);
  const az = finite(m[2], `墙体 ${index + 1} transform[2]`);
  const norm = Math.hypot(ax, az);
  if (norm < 1e-6) throw new Error(`墙体 ${index + 1} 朝向无效`);
  const ux = ax / norm;
  const uz = az / norm;
  const cx = finite(m[12], `墙体 ${index + 1} transform[12]`) * scale - origin.x;
  const cy = finite(m[14], `墙体 ${index + 1} transform[14]`) * scale - origin.y;
  const half = width / 2;
  const id = typeof raw.id === 'string' && raw.id.trim() !== '' ? raw.id.trim() : `wall-${index + 1}`;
  return { id, a: [cx - ux * half, cy - uz * half], b: [cx + ux * half, cy + uz * half], heightM: height, thicknessM: thickness };
};

const wallSegment = (raw: unknown, index: number, scale: number, origin: Origin): ParsedWall => {
  if (!isRecord(raw)) throw new Error(`墙体 ${index + 1} 格式无效`);
  const a = scaledPoint(raw.from, `墙体 ${index + 1} 起点`, scale, origin);
  const b = scaledPoint(raw.to, `墙体 ${index + 1} 终点`, scale, origin);
  if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 0.05) throw new Error(`墙体 ${index + 1} 长度无效`);
  const height = raw.heightM === undefined ? DEFAULT_HEIGHT_M : finite(raw.heightM, `墙体 ${index + 1} 高度`) * scale;
  const thickness = raw.thicknessM === undefined ? DEFAULT_THICKNESS_M : finite(raw.thicknessM, `墙体 ${index + 1} 厚度`) * scale;
  if (!(height > 0.5 && height <= 10)) throw new Error(`墙体 ${index + 1} 高度无效`);
  if (!(thickness > 0 && thickness <= 1)) throw new Error(`墙体 ${index + 1} 厚度无效`);
  const id = typeof raw.id === 'string' && raw.id.trim() !== '' ? raw.id.trim() : `wall-${index + 1}`;
  return { id, a, b, heightM: height, thicknessM: thickness };
};

const deriveWalls = (rooms: readonly ParsedRoom[]): ParsedWall[] => {
  const out: ParsedWall[] = [];
  const seen = new Set<string>();
  let count = 0;
  for (const room of rooms) {
    for (let i = 0; i < room.polygon.length; i++) {
      const a = room.polygon[i];
      const b = room.polygon[(i + 1) % room.polygon.length];
      if (!a || !b || Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-4) continue;
      const ka = `${a[0].toFixed(3)},${a[1].toFixed(3)}`;
      const kb = `${b[0].toFixed(3)},${b[1].toFixed(3)}`;
      const key = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      if (seen.has(key)) continue;
      seen.add(key);
      count += 1;
      out.push({ id: `edge-${count}`, a, b, heightM: DEFAULT_HEIGHT_M, thicknessM: DEFAULT_THICKNESS_M });
    }
  }
  return out;
};

const openingFromSurface = (raw: unknown, index: number, kind: 'door' | 'window', scale: number, origin: Origin): ParsedOpening => {
  if (!isRecord(raw)) throw new Error(`${kind === 'door' ? '门' : '窗'} ${index + 1} 格式无效`);
  if (!Array.isArray(raw.transform) || raw.transform.length !== 16) throw new Error(`${kind === 'door' ? '门' : '窗'} ${index + 1} 的 transform 需要 16 个数字`);
  if (!Array.isArray(raw.dimensions) || raw.dimensions.length < 3) throw new Error(`${kind === 'door' ? '门' : '窗'} ${index + 1} 的 dimensions 需要 [宽, 高, 厚]`);
  const tx = finite(raw.transform[12], `${kind === 'door' ? '门' : '窗'} ${index + 1} transform[12]`) * scale - origin.x;
  const ty = finite(raw.transform[14], `${kind === 'door' ? '门' : '窗'} ${index + 1} transform[14]`) * scale - origin.y;
  const width = finite(raw.dimensions[0], `${kind === 'door' ? '门' : '窗'} ${index + 1} 宽度`) * scale;
  if (!(width > 0.1 && width <= 5)) throw new Error(`${kind === 'door' ? '门' : '窗'} ${index + 1} 宽度无效`);
  const rawId = raw.id ?? raw.identifier;
  const id = typeof rawId === 'string' && rawId.trim() !== '' ? rawId.trim() : `${kind}-${index + 1}`;
  return { id, kind, pos: [tx, ty], widthM: width };
};

const openingFromPoint = (
  raw: unknown, index: number, kind: 'door' | 'window', scale: number, origin: Origin, defaultWidthM: number,
): ParsedOpening => {
  if (!isRecord(raw)) throw new Error(`${kind === 'door' ? '门' : '窗'} ${index + 1} 格式无效`);
  const pos = scaledPoint(raw.pos, `${kind === 'door' ? '门' : '窗'} ${index + 1} 位置`, scale, origin);
  const width = raw.widthM === undefined ? defaultWidthM : finite(raw.widthM, `${kind === 'door' ? '门' : '窗'} ${index + 1} 宽度`) * scale;
  if (!(width > 0.2 && width <= 5)) throw new Error(`${kind === 'door' ? '门' : '窗'} ${index + 1} 宽度无效`);
  const id = typeof raw.id === 'string' && raw.id.trim() !== '' ? raw.id.trim() : `${kind}-${index + 1}`;
  return { id, kind, pos, widthM: width };
};

const parseOpeningList = <T>(
  raw: unknown, label: string, parse: (item: unknown, index: number) => T,
): T[] => {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new Error(`${label}列表格式无效`);
  if (raw.length > 64) throw new Error(`${label}数量过多（最多 64 个）`);
  return raw.map((item, index) => parse(item, index));
};

const uniqueOpenings = (openings: ParsedOpening[]): ParsedOpening[] => {
  const seen = new Set<string>();
  return openings.map((opening) => {
    const base = opening.id;
    let id = base;
    for (let suffix = 2; seen.has(id); suffix += 1) id = `${base}-${suffix}`;
    seen.add(id);
    return { ...opening, id };
  });
};

const snapAndBuildWalls = (
  walls: readonly ParsedWall[], openings: readonly ParsedOpening[], warnings: string[],
): { walls: PolygonWallSpec[]; openingCount: number } => {
  const assigned: AssignedOpening[][] = walls.map(() => []);
  for (const opening of openings) {
    const label = opening.kind === 'door' ? '门' : '窗';
    let best: { wall: number; t: number; dist: number } | undefined;
    for (let wi = 0; wi < walls.length; wi += 1) {
      const wall = walls[wi];
      if (!wall) continue;
      const dx = wall.b[0] - wall.a[0];
      const dy = wall.b[1] - wall.a[1];
      const len2 = dx * dx + dy * dy;
      if (len2 < 1e-8) continue;
      const t = ((opening.pos[0] - wall.a[0]) * dx + (opening.pos[1] - wall.a[1]) * dy) / len2;
      if (t < -0.05 || t > 1.05) continue;
      const clamped = Math.max(0, Math.min(1, t));
      const px = wall.a[0] + dx * clamped;
      const py = wall.a[1] + dy * clamped;
      const dist = Math.hypot(opening.pos[0] - px, opening.pos[1] - py);
      if (dist > SNAP_TOLERANCE_M) continue;
      if (!best || dist < best.dist) best = { wall: wi, t: clamped, dist };
    }
    if (!best) {
      warnings.push(`${label} ${opening.id} 未匹配到墙体，已忽略`);
      continue;
    }
    const wall = walls[best.wall];
    if (!wall) continue;
    const length = Math.hypot(wall.b[0] - wall.a[0], wall.b[1] - wall.a[1]);
    let width = opening.widthM;
    if (width > length * 0.9) {
      width = length * 0.9;
      warnings.push(`${label} ${opening.id} 宽于墙长，已截断到墙长的 90%`);
    }
    const half = width / 2 / length;
    const f0 = Math.max(0.01, best.t - half);
    const f1 = Math.min(0.99, best.t + half);
    if (f1 - f0 < 0.01) {
      warnings.push(`${label} ${opening.id} 太靠近墙角，已忽略`);
      continue;
    }
    assigned[best.wall]?.push({ opening, f0, f1 });
  }
  const material: WallMaterial = 'drywall';
  const out: PolygonWallSpec[] = [];
  let openingCount = 0;
  for (let wi = 0; wi < walls.length; wi += 1) {
    const wall = walls[wi];
    if (!wall) continue;
    const sorted = (assigned[wi] ?? []).sort((a, b) => a.f0 - b.f0);
    const kept: AssignedOpening[] = [];
    for (const item of sorted) {
      const previous = kept[kept.length - 1];
      if (previous && item.f0 < previous.f1 - 1e-6) {
        warnings.push(`${item.opening.kind === 'door' ? '门' : '窗'} ${item.opening.id} 与同墙洞口重叠，已忽略`);
        continue;
      }
      kept.push(item);
    }
    const dx = wall.b[0] - wall.a[0];
    const dy = wall.b[1] - wall.a[1];
    const pointAt = (fraction: number): Point => [wall.a[0] + dx * fraction, wall.a[1] + dy * fraction];
    const base = { material, thicknessM: wall.thicknessM, heightM: wall.heightM };
    if (kept.length === 0) {
      out.push({ id: `${wall.id}-p0`, a: wall.a, b: wall.b, ...base });
      continue;
    }
    let cursor = 0;
    let piece = 0;
    for (const item of kept) {
      if (item.f0 > cursor + 1e-4) {
        out.push({ id: `${wall.id}-p${piece}`, a: pointAt(cursor), b: pointAt(item.f0), ...base });
        piece += 1;
      }
      const opening: PolygonOpeningSpec = { id: item.opening.id, kind: item.opening.kind, from: 0, to: 1 };
      out.push({ id: `${wall.id}-p${piece}`, a: pointAt(item.f0), b: pointAt(item.f1), ...base, opening });
      piece += 1;
      openingCount += 1;
      cursor = item.f1;
    }
    if (cursor < 1 - 1e-4) out.push({ id: `${wall.id}-p${piece}`, a: pointAt(cursor), b: wall.b, ...base });
  }
  return { walls: out, openingCount };
};

/** Convert a local AR scan export (RoomPlan or ARCore dialect) into a validated Scene. */
export function importArScan(input: unknown, options: ArImportOptions): ArImportResult {
  if (options.consent !== true) throw new Error('需要先确认本地处理 AR 扫描数据（不上传、不保存原文件）');
  if (!isRecord(input)) throw new Error('AR 扫描文件格式无效');
  const format = input.format;
  if (format !== 'roomplan' && format !== 'arcore') throw new Error('AR 扫描格式不受支持（需要 roomplan 或 arcore）');
  if (input.schemaVersion !== 1) throw new Error('AR 扫描数据版本不受支持');
  const unit = input.unit === undefined ? 'm' : input.unit;
  if (typeof unit !== 'string' || !(unit in UNIT_SCALE)) throw new Error('AR 扫描单位不受支持（m/cm/mm）');
  const scale = UNIT_SCALE[unit] ?? 1;
  const warnings: string[] = [];
  const rooms = parseRooms(input.rooms, scale, warnings);
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  for (const room of rooms) {
    for (const [x, y] of room.polygon) {
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
    }
  }
  const origin: Origin = { x: Number.isFinite(minX) ? minX : 0, y: Number.isFinite(minY) ? minY : 0 };
  const shiftedRooms = rooms.map((room) => ({
    ...room,
    polygon: room.polygon.map(([x, y]) => [x - origin.x, y - origin.y] as Point),
  }));

  let walls: ParsedWall[];
  let openings: ParsedOpening[];
  if (format === 'roomplan') {
    const rawWalls = input.walls;
    if (rawWalls !== undefined && !Array.isArray(rawWalls)) throw new Error('RoomPlan 墙体列表格式无效');
    walls = rawWalls !== undefined && rawWalls.length > 0
      ? rawWalls.map((raw, index) => wallTransformToSegment(raw, index, scale, origin))
      : deriveWalls(shiftedRooms);
    openings = [
      ...parseOpeningList(input.doors, '门', (raw, index) => openingFromSurface(raw, index, 'door', scale, origin)),
      ...parseOpeningList(input.windows, '窗', (raw, index) => openingFromSurface(raw, index, 'window', scale, origin)),
    ];
  } else {
    const rawWalls = input.walls;
    if (rawWalls !== undefined && !Array.isArray(rawWalls)) throw new Error('ARCore 墙体列表格式无效');
    walls = rawWalls !== undefined && rawWalls.length > 0
      ? rawWalls.map((raw, index) => wallSegment(raw, index, scale, origin))
      : deriveWalls(shiftedRooms);
    openings = [
      ...parseOpeningList(input.doors, '门', (raw, index) => openingFromPoint(raw, index, 'door', scale, origin, DEFAULT_DOOR_WIDTH_M)),
      ...parseOpeningList(input.windows, '窗', (raw, index) => openingFromPoint(raw, index, 'window', scale, origin, DEFAULT_WINDOW_WIDTH_M)),
    ];
  }
  if (walls.length === 0) throw new Error('AR 扫描没有可用墙体');
  const usedWallIds = new Set<string>();
  walls = walls.map((wall) => {
    let id = wall.id;
    for (let suffix = 2; usedWallIds.has(id); suffix += 1) id = `${wall.id}-${suffix}`;
    usedWallIds.add(id);
    return id === wall.id ? wall : { ...wall, id };
  });
  const built = snapAndBuildWalls(walls, uniqueOpenings(openings), warnings);
  const entries: Point[] = [];
  if (input.entries !== undefined) {
    if (!Array.isArray(input.entries) || input.entries.length > 32) throw new Error('AR 扫描入口列表格式无效');
    input.entries.forEach((raw, index) => entries.push(scaledPoint(raw, `入口 ${index + 1}`, scale, origin)));
  }
  const objectCount = Array.isArray(input.objects) ? input.objects.length : 0;
  if (objectCount > 0) warnings.push(`忽略 ${objectCount} 个 AR 物体（家具与用途需人工确认后补录）`);

  const note = `来自 ${format === 'roomplan' ? 'RoomPlan' : 'ARCore'} 导出的 AR 扫描几何；非测绘级，需现场 2D 校正`;
  const provenance: Record<string, Provenance> = {
    'scene.rooms': { source: 'ar-measure', confidence: 0.7, note },
    'scene.walls': { source: 'ar-measure', confidence: 0.7, note },
    'scene.openings': { source: 'ar-measure', confidence: 0.7, note },
  };
  for (const room of shiftedRooms) provenance[`room.${room.id}.polygon`] = { source: 'ar-measure', confidence: 0.7, note };
  const privacyZones = shiftedRooms.flatMap((room) => {
    if (room.kind === 'bedroom') return [zoneOfRoom(room, `${room.name}隐私`, 3)];
    if (room.kind === 'bathroom') return [zoneOfRoom(room, `${room.name}隐私`, 2)];
    return [];
  });
  const base = buildPolygonScene({
    id: options.id?.trim() || `ar-${format}`,
    name: options.name?.trim() || `AR 导入（${format === 'roomplan' ? 'RoomPlan' : 'ARCore'}）`,
    rooms: shiftedRooms.map((room) => ({ id: room.id, name: room.name, kind: room.kind, polygon: room.polygon })),
    walls: built.walls,
    privacyZones,
    entries,
    provenance,
  });
  const scene = SceneSchema.parse({
    ...base,
    requirements: requirementTemplate(base, options.profile ?? 'both'),
  });
  return {
    scene,
    source: format,
    roomCount: shiftedRooms.length,
    wallCount: built.walls.length,
    openingCount: built.openingCount,
    warnings,
  };
}

/** Parse an AR export JSON string and convert it to a Scene. */
export function importArScanJson(text: string, options: ArImportOptions): ArImportResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text) as unknown;
  } catch {
    throw new Error('AR 扫描文件不是合法 JSON');
  }
  return importArScan(raw, options);
}
