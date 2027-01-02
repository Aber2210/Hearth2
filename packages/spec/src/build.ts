// buildScene(): describe a home as rectangles (rooms) plus openings and get a validated Scene with explicit walls.
// Shared edges are emitted once; each wall piece is either solid or exactly one opening.
import {
  Scene,
  type Constraints,
  type Furniture,
  type Interference,
  type Point,
  type Provenance,
  type PrivacyZone,
  type Rect,
  type Requirement,
  type Resident,
  type RoomKind,
  type Scene as SceneType,
  type Wall,
  type WallMaterial,
} from './scene.ts';

export type Side = 'n' | 's' | 'e' | 'w';

export interface RoomSpec {
  id: string;
  name: string;
  kind: RoomKind;
  rect: Rect;
  floorColor?: string;
  ceilingM?: number;
  /** Override the interior wall material around this room (e.g. brick for wet rooms). */
  wallMaterial?: WallMaterial;
}

export interface OpeningSpec {
  id: string;
  kind: 'door' | 'window' | 'archway';
  /** `[a, b]` = the edge shared by two rooms; `[a]` + `side` = an exterior edge of room `a`. */
  rooms: [string] | [string, string];
  side?: Side;
  /** Coordinate of the opening's center along its edge (x for horizontal edges, y for vertical ones). */
  at: number;
  widthM: number;
  sillM?: number;
  headM?: number;
  state?: 'open' | 'closed';
  leafMaterial?: WallMaterial;
}

export interface SceneSpec {
  id: string;
  name: string;
  rooms: RoomSpec[];
  openings: OpeningSpec[];
  exterior?: { material: WallMaterial; thicknessM: number };
  interior?: { material: WallMaterial; thicknessM: number };
  wallHeightM?: number;
  floor?: number;
  furniture?: Furniture[];
  powerPoints?: Point[];
  entries?: Point[];
  interference?: Interference[];
  privacyZones?: PrivacyZone[];
  residents?: Resident[];
  requirements?: Requirement[];
  constraints?: Constraints;
  provenance?: Record<string, Provenance>;
}

const EPS = 1e-6;
const near = (a: number, b: number) => Math.abs(a - b) < EPS;

/** Snap to a 1e-6 grid so values that should coincide do, and stay exact decimals (3.6, not 3.5999999999999996). */
const snap = (v: number) => Math.round(v * 1e6) / 1e6;
const extentEnd = (start: number, extent: number) => snap(start + extent);

const NOMINAL_THICKNESS_M: Record<WallMaterial, number> = {
  drywall: 0.1, timber: 0.04, lightblock: 0.1, brick: 0.12, 'brick-thick': 0.24, 'tile-brick': 0.12,
  concrete: 0.2, shearwall: 0.25, metal: 0.05, wood: 0.04, glass: 0.008,
};

/** A shared wall takes the material of the "stronger" side (a bathroom's brick beats a bedroom's drywall). */
const STRENGTH: Record<WallMaterial, number> = {
  glass: 0, timber: 1, wood: 1, drywall: 2, lightblock: 3, brick: 4, 'tile-brick': 4.5,
  'brick-thick': 5, concrete: 6, shearwall: 7, metal: 8,
};

const OPENING_DEFAULTS = {
  door: { sillM: 0, headM: 2.1, state: 'closed', leafMaterial: 'wood' },
  window: { sillM: 0.9, headM: 2.3, state: 'closed', leafMaterial: 'glass' },
  archway: { sillM: 0, headM: 2.1, state: 'open', leafMaterial: 'wood' },
} as const;

const DEFAULT_FLOOR_COLOR: Record<RoomKind, string> = {
  living: '#c9a97c', bedroom: '#b98f63', kitchen: '#d9d4cc', bathroom: '#bcd3d8', hallway: '#c4b595',
  balcony: '#b9c2bd', study: '#bda27f', dining: '#c9a97c', entry: '#c4b595', storage: '#b8b2a6', other: '#bdb7ad',
};

export function rectPolygon(rect: Rect): Point[] {
  const [x, y, w, h] = rect;
  const x1 = extentEnd(x, w);
  const y1 = extentEnd(y, h);
  return [
    [x, y],
    [x1, y],
    [x1, y1],
    [x, y1],
  ];
}

export function rectCenter(rect: Rect): Point {
  const [x, y, w, h] = rect;
  return [snap(x + w / 2), snap(y + h / 2)];
}

function inRect(rect: Rect, x: number, y: number, tol: number): boolean {
  const [rx, ry, rw, rh] = rect;
  return x >= rx - tol && x <= extentEnd(rx, rw) + tol && y >= ry - tol && y <= extentEnd(ry, rh) + tol;
}

const stronger = (a: WallMaterial, b: WallMaterial): WallMaterial => (STRENGTH[a] >= STRENGTH[b] ? a : b);

interface Resolved {
  spec: OpeningSpec;
  horizontal: boolean;
  coord: number;
  used: boolean;
}

function resolveOpening(spec: OpeningSpec, byId: (id: string) => RoomSpec | undefined): Resolved {
  const [a, b] = spec.rooms;
  const ra = byId(a);
  if (!ra) throw new Error(`opening ${spec.id}: unknown room "${a}"`);
  const [ax, ay, aw, ah] = ra.rect;
  if (b === undefined) {
    const side = spec.side ?? 's';
    if (side === 'n') return { spec, horizontal: true, coord: ay, used: false };
    if (side === 's') return { spec, horizontal: true, coord: extentEnd(ay, ah), used: false };
    if (side === 'w') return { spec, horizontal: false, coord: ax, used: false };
    return { spec, horizontal: false, coord: extentEnd(ax, aw), used: false };
  }
  const rb = byId(b);
  if (!rb) throw new Error(`opening ${spec.id}: unknown room "${b}"`);
  const [bx, by, bw, bh] = rb.rect;
  const ax1 = extentEnd(ax, aw);
  const ay1 = extentEnd(ay, ah);
  const bx1 = extentEnd(bx, bw);
  const by1 = extentEnd(by, bh);
  if (near(ax1, bx) || near(bx1, ax)) {
    if (ay1 <= by + EPS || by1 <= ay + EPS) {
      throw new Error(`opening ${spec.id}: rooms "${a}", "${b}" touch but do not overlap`);
    }
    return { spec, horizontal: false, coord: near(ax1, bx) ? ax1 : bx1, used: false };
  }
  if (near(ay1, by) || near(by1, ay)) {
    if (ax1 <= bx + EPS || bx1 <= ax + EPS) {
      throw new Error(`opening ${spec.id}: rooms "${a}", "${b}" touch but do not overlap`);
    }
    return { spec, horizontal: true, coord: near(ay1, by) ? ay1 : by1, used: false };
  }
  throw new Error(`opening ${spec.id}: rooms "${a}", "${b}" do not share an edge`);
}

function toWallOpening(spec: OpeningSpec): Wall['opening'] {
  const d = OPENING_DEFAULTS[spec.kind];
  return {
    id: spec.id,
    kind: spec.kind,
    from: 0,
    to: 1,
    sillM: spec.sillM ?? d.sillM,
    headM: spec.headM ?? d.headM,
    state: spec.state ?? d.state,
    leafMaterial: spec.leafMaterial ?? d.leafMaterial,
  };
}

export function buildScene(input: SceneSpec): SceneType {
  const { rooms } = input;
  if (rooms.length === 0) throw new Error('scene needs at least one room');
  for (const r of rooms) {
    const [, , w, h] = r.rect;
    if (w <= 0 || h <= 0) throw new Error(`room ${r.id} has an empty rectangle`);
  }
  const byId = (id: string) => rooms.find((r) => r.id === id);
  const interior = input.interior ?? { material: 'drywall' as WallMaterial, thicknessM: 0.1 };
  const exterior = input.exterior ?? { material: 'concrete' as WallMaterial, thicknessM: 0.2 };
  const heightM = input.wallHeightM ?? 2.7;
  const openings = input.openings.map((o) => resolveOpening(o, byId));

  interface Edge {
    room: RoomSpec;
    horizontal: boolean;
    coord: number;
    lo: number;
    hi: number;
    out: Point;
  }
  const edges: Edge[] = [];
  for (const room of rooms) {
    const [x, y, w, h] = room.rect;
    const x1 = extentEnd(x, w);
    const y1 = extentEnd(y, h);
    edges.push(
      { room, horizontal: true, coord: y, lo: x, hi: x1, out: [0, -1] },
      { room, horizontal: true, coord: y1, lo: x, hi: x1, out: [0, 1] },
      { room, horizontal: false, coord: x, lo: y, hi: y1, out: [-1, 0] },
      { room, horizontal: false, coord: x1, lo: y, hi: y1, out: [1, 0] },
    );
  }

  const seen = new Set<string>();
  const walls: Wall[] = [];
  for (const e of edges) {
    const cuts = [e.lo, e.hi];
    const addCut = (v: number) => {
      if (v > e.lo + EPS && v < e.hi - EPS) cuts.push(snap(v));
    };
    for (const r of rooms) {
      const [x, y, w, h] = r.rect;
      const along0 = e.horizontal ? x : y;
      const along1 = e.horizontal ? extentEnd(x, w) : extentEnd(y, h);
      const across0 = e.horizontal ? y : x;
      const across1 = e.horizontal ? extentEnd(y, h) : extentEnd(x, w);
      // Only rooms lying against this edge line mark where the neighbour (and so the wall) changes.
      if (near(across0, e.coord) || near(across1, e.coord)) {
        addCut(along0);
        addCut(along1);
      }
    }
    const here = openings.filter(
      (o) =>
        o.horizontal === e.horizontal &&
        near(o.coord, e.coord) &&
        o.spec.at - o.spec.widthM / 2 >= e.lo - EPS &&
        o.spec.at + o.spec.widthM / 2 <= e.hi + EPS,
    );
    for (const o of here) {
      addCut(o.spec.at - o.spec.widthM / 2);
      addCut(o.spec.at + o.spec.widthM / 2);
    }
    const sorted = [...new Set(cuts.map(snap))].sort((p, q) => p - q);
    for (let i = 0; i + 1 < sorted.length; i++) {
      const s0 = sorted[i] ?? 0;
      const s1 = sorted[i + 1] ?? 0;
      const key = `${e.horizontal ? 'h' : 'v'}|${e.coord.toFixed(4)}|${s0.toFixed(4)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const mid = (s0 + s1) / 2;
      const probe: Point = e.horizontal ? [mid, e.coord + e.out[1] * 2 * EPS] : [e.coord + e.out[0] * 2 * EPS, mid];
      const neighbour = rooms.find((r) => inRect(r.rect, probe[0], probe[1], EPS));
      const hit = here.find(
        (o) => o.spec.at - o.spec.widthM / 2 - EPS <= s0 && s1 <= o.spec.at + o.spec.widthM / 2 + EPS,
      );
      if (hit) hit.used = true;
      let material: WallMaterial;
      let thicknessM: number;
      if (neighbour) {
        material = stronger(e.room.wallMaterial ?? interior.material, neighbour.wallMaterial ?? interior.material);
        thicknessM = material === interior.material ? interior.thicknessM : NOMINAL_THICKNESS_M[material];
      } else {
        material = exterior.material;
        thicknessM = exterior.thicknessM;
      }
      walls.push({
        id: `w${walls.length}`,
        a: e.horizontal ? [s0, e.coord] : [e.coord, s0],
        b: e.horizontal ? [s1, e.coord] : [e.coord, s1],
        thicknessM,
        material,
        heightM: e.room.ceilingM ?? heightM,
        opening: hit ? toWallOpening(hit.spec) : null,
      });
    }
  }
  const unused = openings.find((o) => !o.used);
  if (unused) throw new Error(`opening ${unused.spec.id}: at=${unused.spec.at} does not lie on its edge`);

  const maxX = Math.max(...rooms.map((r) => extentEnd(r.rect[0], r.rect[2])));
  const maxY = Math.max(...rooms.map((r) => extentEnd(r.rect[1], r.rect[3])));
  return Scene.parse({
    schemaVersion: 1,
    id: input.id,
    name: input.name,
    size: [maxX, maxY],
    floor: input.floor ?? 1,
    rooms: rooms.map((r) => ({
      id: r.id,
      name: r.name,
      kind: r.kind,
      polygon: rectPolygon(r.rect),
      floorColor: r.floorColor ?? DEFAULT_FLOOR_COLOR[r.kind],
      ceilingM: r.ceilingM ?? heightM,
    })),
    walls,
    furniture: input.furniture ?? [],
    powerPoints: input.powerPoints ?? [],
    entries: input.entries ?? [],
    interference: input.interference ?? [],
    privacyZones: input.privacyZones ?? [],
    residents: input.residents ?? [],
    requirements: input.requirements ?? [],
    constraints: input.constraints ?? {},
    provenance: input.provenance ?? {},
  });
}

/** Convenience: a privacy zone covering a whole room. */
export function zoneOfRoom(room: Pick<RoomSpec, 'id' | 'rect'> | PolygonRoomSpec, name: string, maxIntrusion: number): PrivacyZone {
  return { id: `pz-${room.id}`, name, polygon: 'polygon' in room ? room.polygon.map((p) => [p[0], p[1]] as Point) : rectPolygon(room.rect), maxIntrusion };
}

/** A free-form polygon room (L/T shape, slanted wall) for layouts the rectangle builder cannot express. */
export interface PolygonRoomSpec {
  id: string;
  name: string;
  kind: RoomKind;
  polygon: Point[];
  floorColor?: string;
  ceilingM?: number;
}

/** Explicit wall segment for a polygon scene; `opening` uses fractions from/to along a→b. */
export interface PolygonOpeningSpec {
  id: string;
  kind: 'door' | 'window' | 'archway';
  from: number;
  to: number;
  sillM?: number;
  headM?: number;
  state?: 'open' | 'closed';
  leafMaterial?: WallMaterial;
}

export interface PolygonWallSpec {
  id?: string;
  a: Point;
  b: Point;
  material: WallMaterial;
  thicknessM?: number;
  heightM?: number;
  opening?: PolygonOpeningSpec | null;
}

export interface PolygonSceneSpec {
  id: string;
  name: string;
  size?: Point;
  floor?: number;
  rooms: PolygonRoomSpec[];
  walls: PolygonWallSpec[];
  furniture?: Furniture[];
  powerPoints?: Point[];
  entries?: Point[];
  interference?: Interference[];
  privacyZones?: PrivacyZone[];
  residents?: Resident[];
  requirements?: Requirement[];
  constraints?: Constraints;
  provenance?: Record<string, Provenance>;
}

const polygonArea = (poly: readonly Point[]): number => {
  let twice = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    twice += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(twice) / 2;
};

/**
 * Build a Scene from polygon rooms and an explicit wall chain. Use for L/T-shaped or slanted layouts;
 * rectangular presets keep using `buildScene` unchanged.
 */
export function buildPolygonScene(input: PolygonSceneSpec): SceneType {
  if (input.rooms.length === 0) throw new Error('scene needs at least one room');
  if (input.walls.length === 0) throw new Error('scene needs at least one wall');
  for (const r of input.rooms) {
    if (r.polygon.length < 3) throw new Error(`room ${r.id} needs at least 3 corners`);
    if (polygonArea(r.polygon) <= 0) throw new Error(`room ${r.id} has no area`);
  }
  const xs = input.rooms.flatMap((r) => r.polygon.map((p) => p[0]));
  const ys = input.rooms.flatMap((r) => r.polygon.map((p) => p[1]));
  const x0 = Math.min(...xs);
  const y0 = Math.min(...ys);
  const maxX = Math.max(0, ...xs.map((x) => x - x0));
  const maxY = Math.max(0, ...ys.map((y) => y - y0));
  const defaultHeight = 2.7;
  const walls: Wall[] = input.walls.map((w, i) => {
    const dx = w.b[0] - w.a[0];
    const dy = w.b[1] - w.a[1];
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || Math.hypot(dx, dy) < 1e-6) {
      throw new Error(`wall ${w.id ?? i} has zero length`);
    }
    const o = w.opening;
    if (o && !(o.from >= 0 && o.from < o.to && o.to <= 1)) throw new Error(`wall ${w.id ?? i}: opening must satisfy 0 <= from < to <= 1`);
    const d = o ? OPENING_DEFAULTS[o.kind] : undefined;
    return {
      id: w.id ?? `w${i}`,
      a: w.a,
      b: w.b,
      thicknessM: w.thicknessM ?? NOMINAL_THICKNESS_M[w.material],
      material: w.material,
      heightM: w.heightM ?? defaultHeight,
      opening: o && d
        ? {
            id: o.id,
            kind: o.kind,
            from: o.from,
            to: o.to,
            sillM: o.sillM ?? d.sillM,
            headM: o.headM ?? d.headM,
            state: o.state ?? d.state,
            leafMaterial: o.leafMaterial ?? d.leafMaterial,
          }
        : null,
    };
  });
  return Scene.parse({
    schemaVersion: 1,
    id: input.id,
    name: input.name,
    size: input.size ?? [maxX, maxY],
    floor: input.floor ?? 0,
    rooms: input.rooms.map((r) => ({
      id: r.id,
      name: r.name,
      kind: r.kind,
      polygon: r.polygon.map((p) => [p[0], p[1]] as Point),
      floorColor: r.floorColor ?? DEFAULT_FLOOR_COLOR[r.kind],
      ceilingM: r.ceilingM ?? defaultHeight,
    })),
    walls,
    furniture: input.furniture ?? [],
    powerPoints: input.powerPoints ?? [],
    entries: input.entries ?? [],
    interference: input.interference ?? [],
    privacyZones: input.privacyZones ?? [],
    residents: input.residents ?? [],
    requirements: input.requirements ?? [],
    constraints: input.constraints ?? {},
    provenance: input.provenance ?? {},
  });
}
