// Guided local photo capture logic (F16-02). Pure functions: no DOM, no network, no image retention.
import {
  buildScene, requirementTemplate, Scene,
  type Provenance, type Rect, type RequirementProfile, type RoomKind, type Scene as SceneType,
} from '@hearth/spec';

export interface RoomHint {
  doors?: number;
  windows?: number;
  furniture?: boolean;
}

export type ShotKind = 'overview' | 'corner' | 'wall' | 'opening' | 'furniture';

export interface ShotSlot {
  id: string;
  label: string;
  hint: string;
  kind: ShotKind;
}

/** 8–12 key views per room: overview, four corners, four walls, plus door/window and furniture slots. */
export function shotListForRoom(hint: RoomHint = {}): ShotSlot[] {
  const slots: ShotSlot[] = [
    { id: 'overview', label: '房间概览', hint: '站在门口横屏拍全整个房间，作为后续视角的定位参照。', kind: 'overview' },
    ...['左上', '右上', '右下', '左下'].map((name, index): ShotSlot => ({
      id: `corner-${index + 1}`, label: `${name}角`, hint: '对准墙角，让两面墙与天花或地面的交线都入镜。', kind: 'corner',
    })),
    ...['上墙', '右墙', '下墙', '左墙'].map((name, index): ShotSlot => ({
      id: `wall-${index + 1}`, label: name, hint: '正对该面墙拍全整面墙，尽量拍到踢脚线与相邻墙角。', kind: 'wall',
    })),
  ];
  const openingSlots: ShotSlot[] = [];
  const doors = Math.min(2, Math.max(0, Math.floor(hint.doors ?? 0)));
  const windows = Math.min(1, Math.max(0, Math.floor(hint.windows ?? 0)));
  if (doors >= 1) {
    openingSlots.push({ id: 'door-1', label: '门洞口 1', hint: '拍到门框、门洞全貌与相邻墙面，便于标注洞口位置。', kind: 'opening' });
  }
  if (windows >= 1) {
    openingSlots.push({ id: 'window-1', label: '窗洞口 1', hint: '正对窗户拍到窗框、窗台与两侧墙体。', kind: 'opening' });
  }
  if (doors >= 2) {
    openingSlots.push({ id: 'door-2', label: '门洞口 2', hint: '拍到第二个门框、门洞全貌与相邻墙面。', kind: 'opening' });
  }
  // Keep the total within 12 views: furniture reserves one slot, leaving room for up to two openings (door + window).
  const openingCap = hint.furniture ? 2 : 3;
  slots.push(...openingSlots.slice(0, openingCap));
  if (hint.furniture) {
    slots.push({ id: 'furniture-1', label: '主要家具', hint: '拍到主要家具全貌及其与墙面的相对位置。', kind: 'furniture' });
  }
  return slots.slice(0, 12);
}

export interface QualityThresholds {
  /** Mean luma below this is too dark (0–255). */
  darkBelow: number;
  /** Mean luma above this is too bright (0–255). */
  brightAbove: number;
  /** Mean absolute neighbour gradient below this is blurry (0–1). */
  blurBelow: number;
}

export const DEFAULT_QUALITY_THRESHOLDS: QualityThresholds = { darkBelow: 55, brightAbove: 215, blurBelow: 0.035 };

export interface FrameQuality {
  width: number;
  height: number;
  meanLuma: number;
  /** Mean absolute neighbour gradient divided by 255, in 0–1. */
  sharpness: number;
  warnings: string[];
  ok: boolean;
}

/** Local frame quality check on a luma plane (0–255): darkness, overexposure and blur. */
export function assessFrame(
  luma: ArrayLike<number>,
  width: number,
  height: number,
  thresholds: Partial<QualityThresholds> = {},
): FrameQuality {
  if (!(width >= 2) || !(height >= 2)) throw new Error('画面尺寸至少为 2×2 像素');
  if (luma.length < width * height) throw new Error('亮度数据长度不足');
  const limits = { ...DEFAULT_QUALITY_THRESHOLDS, ...thresholds };
  let sum = 0;
  for (let i = 0; i < width * height; i++) sum += luma[i] ?? 0;
  const meanLuma = sum / (width * height);
  let gradient = 0;
  let samples = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = y * width + x;
      const value = luma[index] ?? 0;
      if (x + 1 < width) {
        gradient += Math.abs((luma[index + 1] ?? 0) - value);
        samples++;
      }
      if (y + 1 < height) {
        gradient += Math.abs((luma[index + width] ?? 0) - value);
        samples++;
      }
    }
  }
  const sharpness = samples === 0 ? 0 : gradient / samples / 255;
  const warnings: string[] = [];
  if (meanLuma < limits.darkBelow) warnings.push('画面过暗：请开灯或靠近窗户后重拍。');
  else if (meanLuma > limits.brightAbove) warnings.push('画面过亮：请避免正对强光或窗户过曝。');
  if (sharpness < limits.blurBelow) warnings.push('画面模糊：请拿稳、点击对焦并保持镜头清洁后重拍。');
  return {
    width, height,
    meanLuma: Math.round(meanLuma * 10) / 10,
    sharpness: Math.round(sharpness * 1000) / 1000,
    warnings,
    ok: warnings.length === 0,
  };
}

export interface FrameSignature {
  grid: number;
  /** Normalized average luma per cell, row-major, 0–255. */
  values: number[];
}

/** Downsample a luma plane into a grid fingerprint for local overlap comparison (never leaves the device). */
export function frameSignature(luma: ArrayLike<number>, width: number, height: number, grid = 8): FrameSignature {
  if (!(width >= 1) || !(height >= 1)) throw new Error('画面尺寸必须大于 0');
  if (!(grid >= 2) || !Number.isInteger(grid)) throw new Error('指纹网格必须是不小于 2 的整数');
  if (luma.length < width * height) throw new Error('亮度数据长度不足');
  const values: number[] = [];
  for (let gy = 0; gy < grid; gy++) {
    for (let gx = 0; gx < grid; gx++) {
      const x0 = Math.floor((gx * width) / grid);
      const x1 = Math.max(x0 + 1, Math.floor(((gx + 1) * width) / grid));
      const y0 = Math.floor((gy * height) / grid);
      const y1 = Math.max(y0 + 1, Math.floor(((gy + 1) * height) / grid));
      let sum = 0;
      let count = 0;
      for (let y = y0; y < y1 && y < height; y++) {
        for (let x = x0; x < x1 && x < width; x++) {
          sum += luma[y * width + x] ?? 0;
          count++;
        }
      }
      values.push(count === 0 ? 0 : sum / count);
    }
  }
  return { grid, values };
}

/** Structural correlation of two frame fingerprints in 0–1 (1 = same look, 0 = unrelated or flat vs detailed). */
export function overlapRatio(a: FrameSignature, b: FrameSignature): number {
  if (a.grid !== b.grid || a.values.length !== b.values.length || a.values.length === 0) {
    throw new Error('画面指纹网格不一致');
  }
  const n = a.values.length;
  let meanA = 0;
  let meanB = 0;
  for (let i = 0; i < n; i++) {
    meanA += a.values[i] ?? 0;
    meanB += b.values[i] ?? 0;
  }
  meanA /= n;
  meanB /= n;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < n; i++) {
    const da = (a.values[i] ?? 0) - meanA;
    const db = (b.values[i] ?? 0) - meanB;
    dot += da * db;
    normA += da * da;
    normB += db * db;
  }
  if (normA < 1e-9 && normB < 1e-9) return 1;
  if (normA < 1e-9 || normB < 1e-9) return 0;
  const correlation = dot / Math.sqrt(normA * normB);
  return Math.round(Math.max(0, Math.min(1, correlation)) * 1000) / 1000;
}

export interface CapturedShot {
  slotId: string;
  quality: FrameQuality;
  /** Highest overlap with an already accepted shot of the same room (0 when first). */
  overlap: number;
}

export interface CaptureRoom {
  name: string;
  kind: RoomKind;
  hint?: RoomHint;
  /** User-measured dimensions in metres; omitted = not yet measured. */
  widthM?: number;
  depthM?: number;
  shots: CapturedShot[];
}

export interface CaptureProject {
  name?: string;
  consent: boolean;
  rooms: CaptureRoom[];
}

export interface CaptureMissing {
  roomIndex: number;
  roomName: string;
  slotId: string;
  label: string;
}

export interface CaptureStatus {
  rooms: number;
  totalSlots: number;
  capturedSlots: number;
  overlapWarnings: string[];
  missing: CaptureMissing[];
  complete: boolean;
  warnings: string[];
}

/** Missing-slot and capture-quality status; does not touch pixels. */
export function captureStatus(project: CaptureProject): CaptureStatus {
  const missing: CaptureMissing[] = [];
  const overlapWarnings: string[] = [];
  const warnings: string[] = [];
  if (!project.consent) warnings.push('未同意本地采集：不会启用摄像头或读取照片。');
  if (project.rooms.length === 0) warnings.push('尚未添加房间。');
  let totalSlots = 0;
  let capturedSlots = 0;
  project.rooms.forEach((room, roomIndex) => {
    const slots = shotListForRoom(room.hint);
    totalSlots += slots.length;
    const captured = new Set(room.shots.map((shot) => shot.slotId));
    capturedSlots += slots.filter((slot) => captured.has(slot.id)).length;
    for (const slot of slots) {
      if (!captured.has(slot.id)) missing.push({ roomIndex, roomName: room.name, slotId: slot.id, label: slot.label });
    }
    if (!(typeof room.widthM === 'number' && room.widthM > 0) || !(typeof room.depthM === 'number' && room.depthM > 0)) {
      warnings.push(`房间「${room.name}」缺少已知尺寸；初稿会按默认 3×3 m 估算并标注低置信度。`);
    }
    for (const shot of room.shots) {
      if (shot.overlap >= 0.9) overlapWarnings.push(`房间「${room.name}」的 ${shot.slotId} 与已拍视角重叠 ${(shot.overlap * 100).toFixed(0)}%，建议换角度补拍。`);
    }
  });
  return {
    rooms: project.rooms.length,
    totalSlots,
    capturedSlots,
    overlapWarnings,
    missing,
    complete: project.rooms.length > 0 && missing.length === 0,
    warnings,
  };
}

const DEFAULT_ROOM_SIDE_M = 3;
const round3 = (v: number): number => Math.round(v * 1000) / 1000;

/**
 * Build a corrected-later draft Scene from captured room metadata. Geometry comes only from user-entered
 * dimensions or a clearly-labelled default; photos are used for local quality checks, never for upload.
 */
export function draftSceneFromCapture(project: CaptureProject, options: { profile?: RequirementProfile } = {}): SceneType {
  if (!project.consent) throw new Error('未同意本地拍照处理，不能生成初稿');
  if (project.rooms.length === 0) throw new Error('至少需要添加一个房间');
  const provenance: Record<string, Provenance> = {
    'consent.local-capture': { source: 'user', confidence: 1, note: 'local capture only; images are analysed in memory and never uploaded or retained' },
  };
  let shotCount = 0;
  let cursorX = 0;
  const rooms = project.rooms.map((room, index) => {
    const id = `room-${index + 1}`;
    const name = room.name.trim() || `房间 ${index + 1}`;
    for (const [label, value] of [['widthM', room.widthM], ['depthM', room.depthM]] as const) {
      if (value !== undefined && (!Number.isFinite(value) || value <= 0)) {
        throw new Error(`房间「${name}」的 ${label} 必须大于 0`);
      }
    }
    const measured = typeof room.widthM === 'number' && typeof room.depthM === 'number';
    const width = measured ? room.widthM ?? DEFAULT_ROOM_SIDE_M : DEFAULT_ROOM_SIDE_M;
    const depth = measured ? room.depthM ?? DEFAULT_ROOM_SIDE_M : DEFAULT_ROOM_SIDE_M;
    const rect: Rect = [round3(cursorX), 0, round3(width), round3(depth)];
    cursorX += width;
    shotCount += room.shots.length;
    provenance[`room.${id}.polygon`] = measured
      ? { source: 'calibration', confidence: 0.7, note: 'user-entered measured width and depth' }
      : { source: 'default', confidence: 0.25, note: 'assumed 3×3 m until corrected in the 2D editor' };
    provenance[`room.${id}.kind`] = { source: 'user', confidence: 0.9, note: 'selected by user' };
    if (room.shots.length > 0) {
      provenance[`room.${id}.shots`] = {
        source: 'image-inference', confidence: 0.4,
        note: `${room.shots.length} local key-view captures; frame quality/overlap only, geometry not inferred from photos`,
      };
    }
    return { id, name, kind: room.kind, rect };
  });
  provenance['capture.photos'] = {
    source: 'image-inference', confidence: 0.4,
    note: `${shotCount} key views processed on-device for sharpness/brightness/overlap; no image stored or uploaded`,
  };

  const base = buildScene({
    id: 'capture-home',
    name: project.name?.trim() || '拍照采集初稿',
    rooms,
    openings: [],
    provenance,
  });
  return Scene.parse({ ...base, requirements: requirementTemplate(base, options.profile ?? 'both') });
}
