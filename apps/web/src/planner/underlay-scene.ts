// Traced floor-plan underlay -> validated Scene draft (F16-01 / F16-04 / F16-09).
// Pure functions: no DOM, no upload, no hidden inference. Every field carries its source.
import {
  buildScene, requirementTemplate, Scene,
  type OpeningSpec, type Provenance, type RequirementProfile, type RoomKind, type RoomSpec,
  type Scene as SceneType, type WallMaterial,
} from '@hearth/spec';
import { rectFromCornersPx, type PixelPoint } from './underlay.ts';

export type Side = 'n' | 's' | 'e' | 'w';
export const SIDES: readonly Side[] = ['n', 's', 'w', 'e'];
export const SIDE_LABEL: Record<Side, string> = { n: '上', s: '下', w: '左', e: '右' };
export const OPENING_LABEL: Record<'door' | 'window' | 'archway', string> = { door: '门', window: '窗', archway: '拱门/过道口' };

/** Nominal wall thickness by material, used when the user confirms a material (metres). */
export const WALL_THICKNESS_M: Record<WallMaterial, number> = {
  drywall: 0.1, timber: 0.04, lightblock: 0.1, brick: 0.12, 'brick-thick': 0.24, 'tile-brick': 0.12,
  concrete: 0.2, shearwall: 0.25, metal: 0.05, wood: 0.04, glass: 0.008,
};

export interface TracedRoomInput {
  name?: string;
  kind: RoomKind;
  /** Opposite corners clicked on the underlay image, in image pixels. */
  a: PixelPoint;
  b: PixelPoint;
  /** Rectangle provenance: manual user trace (default) or heuristic image auto-detect (WU-142). */
  source?: 'user' | 'image-inference';
}

export interface TracedOpeningInput {
  kind: 'door' | 'window' | 'archway';
  /** Index into `rooms`. */
  room: number;
  side: Side;
  widthM?: number;
  /** Centre along the side, 0..1 (default 0.5 = middle). */
  atFraction?: number;
  /** User placed (default) or auto-detected gap candidate (WU-142); auto openings need confirmation. */
  source?: 'user' | 'image-inference';
}

export interface TraceDraftInput {
  name?: string;
  /** Metres per image pixel from the two-point calibration. */
  mpp: number;
  origin?: PixelPoint;
  rooms: readonly TracedRoomInput[];
  openings?: readonly TracedOpeningInput[];
  exteriorMaterial?: WallMaterial;
  interiorMaterial?: WallMaterial;
  profile?: RequirementProfile;
  /** The user agreed to local-only use of the underlay image (F16-09). */
  consent: boolean;
}

interface Span {
  horizontal: boolean;
  coord: number;
  lo: number;
  hi: number;
  neighborId?: string;
}

const EPS = 1e-6;
const round3 = (v: number): number => Math.round(v * 1000) / 1000;
const near = (a: number, b: number): boolean => Math.abs(a - b) < EPS;

/** The free edge of `room` on `side`, narrowed to the overlap with the largest touching neighbour. */
function sideSpan(room: RoomSpec, side: Side, all: readonly RoomSpec[]): Span {
  const [x, y, w, h] = room.rect;
  const x1 = round3(x + w);
  const y1 = round3(y + h);
  const span: Span =
    side === 'n' ? { horizontal: true, coord: y, lo: x, hi: x1 }
    : side === 's' ? { horizontal: true, coord: y1, lo: x, hi: x1 }
    : side === 'w' ? { horizontal: false, coord: x, lo: y, hi: y1 }
    : { horizontal: false, coord: x1, lo: y, hi: y1 };

  let bestOverlap = 0;
  for (const other of all) {
    if (other.id === room.id) continue;
    const [ox, oy, ow, oh] = other.rect;
    const ox1 = round3(ox + ow);
    const oy1 = round3(oy + oh);
    const coords = span.horizontal ? [oy, oy1] : [ox, ox1];
    if (!coords.some((coord) => near(coord, span.coord))) continue;
    const lo = Math.max(span.lo, span.horizontal ? ox : oy);
    const hi = Math.min(span.hi, span.horizontal ? ox1 : oy1);
    const overlap = hi - lo;
    if (overlap > bestOverlap + EPS) {
      bestOverlap = overlap;
      span.lo = lo;
      span.hi = hi;
      span.neighborId = other.id;
    }
  }
  return span;
}

/** Build a validated Scene from manually traced room rectangles; never invents unconfirmed fields. */
export function draftSceneFromTrace(input: TraceDraftInput): SceneType {
  if (!input.consent) throw new Error('未同意仅在本地使用户型图，不能生成初稿');
  if (input.rooms.length === 0) throw new Error('至少需要描出一个房间');
  const origin = input.origin ?? { x: 0, y: 0 };
  const rooms: RoomSpec[] = input.rooms.map((room, index) => ({
    id: `room-${index + 1}`,
    name: room.name?.trim() || `房间 ${index + 1}`,
    kind: room.kind,
    rect: rectFromCornersPx(room.a, room.b, input.mpp, origin),
  }));

  const openings: OpeningSpec[] = (input.openings ?? []).map((opening, index) => {
    const room = rooms[opening.room];
    if (!room) throw new Error(`洞口 ${index + 1} 指向不存在的房间`);
    const span = sideSpan(room, opening.side, rooms);
    const available = span.hi - span.lo;
    if (!(available > 0.14)) throw new Error(`洞口 ${index + 1} 所在墙段太短，无法开洞`);
    const requested = opening.widthM ?? (opening.kind === 'archway' ? 1.2 : 0.9);
    if (!(requested > 0)) throw new Error(`洞口 ${index + 1} 宽度必须大于 0`);
    const widthM = round3(Math.min(requested, available - 0.04));
    if (!(widthM >= 0.05)) throw new Error(`洞口 ${index + 1} 宽度过小`);
    const fraction = Math.min(0.95, Math.max(0.05, opening.atFraction ?? 0.5));
    const rawAt = round3(span.lo + available * fraction);
    const at = Math.min(span.hi - widthM / 2, Math.max(span.lo + widthM / 2, rawAt));
    const id = `opening-${index + 1}`;
    return span.neighborId
      ? { id, kind: opening.kind, rooms: [room.id, span.neighborId], at, widthM }
      : { id, kind: opening.kind, rooms: [room.id], side: opening.side, at, widthM };
  });

  const exteriorMaterial = input.exteriorMaterial ?? 'concrete';
  const interiorMaterial = input.interiorMaterial ?? 'drywall';
  const provenance: Record<string, Provenance> = {
    'consent.local-image': { source: 'user', confidence: 1, note: 'underlay image processed locally in browser; not uploaded' },
    'scale.metresPerPixel': { source: 'calibration', confidence: 0.8, note: `two-point known length; ${round3(input.mpp)} m/px` },
    'wall.exterior.material': { source: 'user', confidence: 0.7, note: `user-confirmed ${exteriorMaterial}` },
    'wall.interior.material': { source: 'user', confidence: 0.7, note: `user-confirmed ${interiorMaterial}` },
  };
  rooms.forEach((room, index) => {
    const auto = input.rooms[index]?.source === 'image-inference';
    provenance[`room.${room.id}.polygon`] = auto
      ? { source: 'image-inference', confidence: 0.35, note: 'auto-detected from local floor-plan pixels; low confidence, requires manual 2D correction' }
      : { source: 'user', confidence: 0.8, note: 'manual trace over local floor-plan image; not a measurement' };
  });
  openings.forEach((opening, index) => {
    const auto = input.openings?.[index]?.source === 'image-inference';
    provenance[`opening.${opening.id}`] = auto
      ? { source: 'image-inference', confidence: 0.35, note: 'auto-detected wall-gap candidate; confirm door/window type and width' }
      : { source: 'user', confidence: 0.8, note: 'placed by user on traced edge' };
  });

  const base = buildScene({
    id: 'traced-home',
    name: input.name?.trim() || '描线户型',
    rooms,
    openings,
    exterior: { material: exteriorMaterial, thicknessM: WALL_THICKNESS_M[exteriorMaterial] },
    interior: { material: interiorMaterial, thicknessM: WALL_THICKNESS_M[interiorMaterial] },
    provenance,
  });
  return Scene.parse({ ...base, requirements: requirementTemplate(base, input.profile ?? 'both') });
}
