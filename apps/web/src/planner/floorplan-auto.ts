// Local floor-plan raster auto-draft (F16-01 / F16-09): deterministic on-device heuristic that proposes
// axis-aligned rectangular room candidates and opening (door-gap) candidates from PNG/JPG pixels.
// Pure functions: no DOM, no network, no upload. Results are low-confidence image-inference drafts and
// must be corrected by the user in the 2D editor; this is NOT a vision model or a measurement.

export interface FloorplanAutoOptions {
  /** Luma threshold 0–255 below/equal which a pixel counts as ink (default 110). */
  inkThreshold?: number;
  /** Minimum ink run length (px) treated as a wall segment for gap bridging; default ~1.5% of min dimension. */
  minRunPx?: number;
  /** Maximum gap (px) in a wall line bridged as an opening candidate; default ~8% of max dimension. */
  maxGapPx?: number;
  /** Ignore free-space components smaller than this fraction of the image area (default 0.01). */
  minRoomAreaRatio?: number;
  /** Keep at most this many room candidates, largest first (default 20, clamped 1–64). */
  maxRooms?: number;
}

export type FloorplanSide = 'n' | 's' | 'e' | 'w';

export interface AutoRoom {
  /** Room rectangle in image pixels (snapped to wall centre lines; continuous half-pixel possible). */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Enclosed free-space pixel area inside the wall lines. */
  areaPx: number;
  /** Free-space area divided by its pixel bounding box (1 = rectangle); below 0.85 is ignored. */
  fill: number;
}

export interface AutoOpening {
  /** Index into `rooms` (opening is placed on this room's side). */
  roomIndex: number;
  side: FloorplanSide;
  /** Only obvious wall gaps are detected; default kind is a door candidate for the user to confirm. */
  kind: 'door';
  /** Gap width along the wall in image pixels. */
  widthPx: number;
  /** Gap centre as a fraction along the room side (0.05–0.95). */
  atFraction: number;
  /** Gap centre in image pixels. */
  x: number;
  y: number;
}

export interface FloorplanAutoDraft {
  width: number;
  height: number;
  /** Fraction of image pixels classified as ink. */
  inkRatio: number;
  rooms: AutoRoom[];
  openings: AutoOpening[];
  /** Chinese warnings shown before the user confirms/corrects the draft. */
  warnings: string[];
}

interface RawBridge {
  /** Start pixel along the wall on its scan row/column. */
  along0: number;
  /** End pixel along the wall on its scan row/column. */
  along1: number;
  /** Row (horizontal) or column (vertical) of the bridged gap pixel. */
  cross: number;
}

interface GapCluster {
  horizontal: boolean;
  along0: number;
  along1: number;
  crossMin: number;
  crossMax: number;
}

interface RawRect {
  x: number;
  y: number;
  w: number;
  h: number;
  areaPx: number;
  fill: number;
}

const SIDE_ORDER: readonly FloorplanSide[] = ['n', 'e', 's', 'w'];
const round3 = (value: number): number => Math.round(value * 1000) / 1000;
const clamp = (value: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, value));

const optionInteger = (raw: number | undefined, min: number, max: number, fallback: number): number =>
  raw === undefined || !Number.isFinite(raw) ? fallback : clamp(Math.round(raw), min, max);

/** Find ink runs along each row (horizontal=true) or column and bridge short gaps between long wall runs. */
function bridgeGaps(
  ink: Uint8Array, walls: Uint8Array, width: number, height: number, horizontal: boolean,
  minRunPx: number, maxGapPx: number,
): RawBridge[] {
  const bridges: RawBridge[] = [];
  const outer = horizontal ? height : width;
  const inner = horizontal ? width : height;
  const cell = (a: number, b: number): number => (horizontal ? b * width + a : a * width + b);
  for (let b = 0; b < outer; b++) {
    let prevEnd = -1;
    let a = 0;
    while (a < inner) {
      if (ink[cell(a, b)] !== 1) {
        a += 1;
        continue;
      }
      const start = a;
      while (a < inner && ink[cell(a, b)] === 1) a += 1;
      const end = a - 1;
      if (end - start + 1 < minRunPx) continue;
      if (prevEnd >= 0) {
        const gapStart = prevEnd + 1;
        const gapLength = start - gapStart;
        if (gapLength >= 1 && gapLength <= maxGapPx) {
          for (let g = gapStart; g < start; g++) walls[cell(g, b)] = 1;
          bridges.push({ along0: gapStart, along1: start - 1, cross: b });
        }
      }
      prevEnd = end;
    }
  }
  return bridges;
}

function clusterBridges(raw: readonly RawBridge[], horizontal: boolean, tol: number): GapCluster[] {
  const sorted = [...raw].sort((a, b) => a.along0 - b.along0 || a.along1 - b.along1 || a.cross - b.cross);
  const clusters: GapCluster[] = [];
  for (const bridge of sorted) {
    const found = clusters.find((cluster) => Math.abs(cluster.along0 - bridge.along0) <= tol
      && Math.abs(cluster.along1 - bridge.along1) <= tol
      && bridge.cross >= cluster.crossMin - tol && bridge.cross <= cluster.crossMax + tol);
    if (found) {
      found.crossMin = Math.min(found.crossMin, bridge.cross);
      found.crossMax = Math.max(found.crossMax, bridge.cross);
      found.along0 = Math.min(found.along0, bridge.along0);
      found.along1 = Math.max(found.along1, bridge.along1);
    } else {
      clusters.push({
        horizontal, along0: bridge.along0, along1: bridge.along1,
        crossMin: bridge.cross, crossMax: bridge.cross,
      });
    }
  }
  return clusters;
}

/** Count consecutive wall pixels outward from an edge sample and move the room rectangle to the wall centre. */
function snapToWallCentres(
  rect: RawRect, walls: Uint8Array, width: number, height: number, maxWallPx: number,
): { x: number; y: number; w: number; h: number } {
  const thickness = (startX: number, startY: number, dx: number, dy: number): number => {
    let count = 0;
    let x = startX;
    let y = startY;
    while (count < maxWallPx && x >= 0 && x < width && y >= 0 && y < height && walls[y * width + x] === 1) {
      count += 1;
      x += dx;
      y += dy;
    }
    return count;
  };
  // Sample at 25% / 50% / 75% along the side and take the median so wall junctions (one long ink run)
  // do not inflate the estimated wall thickness.
  const median = (values: number[]): number => {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[1] ?? 0;
  };
  const xs = [0.25, 0.5, 0.75].map((f) => rect.x + Math.min(rect.w - 1, Math.floor(rect.w * f)));
  const ys = [0.25, 0.5, 0.75].map((f) => rect.y + Math.min(rect.h - 1, Math.floor(rect.h * f)));
  const left = rect.x - median(ys.map((y) => thickness(rect.x - 1, y, -1, 0))) / 2;
  const right = rect.x + rect.w + median(ys.map((y) => thickness(rect.x + rect.w, y, 1, 0))) / 2;
  const top = rect.y - median(xs.map((x) => thickness(x, rect.y - 1, 0, -1))) / 2;
  const bottom = rect.y + rect.h + median(xs.map((x) => thickness(x, rect.y + rect.h, 0, 1))) / 2;
  if (!(right > left) || !(bottom > top)) return { x: rect.x, y: rect.y, w: rect.w, h: rect.h };
  return { x: round3(left), y: round3(top), w: round3(right - left), h: round3(bottom - top) };
}

/** Propose rectangular rooms and door-gap candidates from RGBA pixels (row-major). */
export function detectFloorplanDraft(image: { width: number; height: number; data: ArrayLike<number> }, options: FloorplanAutoOptions = {}): FloorplanAutoDraft {
  const { width, height, data } = image;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 16 || height < 16) {
    throw new Error('户型图尺寸至少为 16×16 像素');
  }
  if (data.length < width * height * 4) throw new Error('户型图像素数据长度不足');
  const inkThreshold = optionInteger(options.inkThreshold, 0, 255, 110);
  const minRunPx = optionInteger(options.minRunPx, 1, Math.max(width, height), Math.max(4, Math.round(0.015 * Math.min(width, height))));
  const maxGapPx = optionInteger(options.maxGapPx, 1, Math.max(width, height), Math.max(6, Math.round(0.08 * Math.max(width, height))));
  const minAreaRatio = options.minRoomAreaRatio === undefined || !Number.isFinite(options.minRoomAreaRatio)
    ? 0.01 : clamp(options.minRoomAreaRatio, 0.0005, 0.9);
  const maxRooms = optionInteger(options.maxRooms, 1, 64, 20);
  const warnings: string[] = [];

  const ink = new Uint8Array(width * height);
  let inkCount = 0;
  for (let index = 0, offset = 0; index < width * height; index++, offset += 4) {
    const alpha = data[offset + 3] ?? 255;
    if (alpha < 32) continue;
    const r = data[offset] ?? 255;
    const g = data[offset + 1] ?? 255;
    const b = data[offset + 2] ?? 255;
    if (0.299 * r + 0.587 * g + 0.114 * b <= inkThreshold) {
      ink[index] = 1;
      inkCount += 1;
    }
  }
  const inkRatio = inkCount / (width * height);
  if (inkRatio < 0.002) warnings.push('图片线条过少，可能不是清晰户型图或对比度不足；请手动描线。');
  if (inkRatio > 0.55) warnings.push('图片过暗或墨迹过密，自动识别可能不可靠；请换白底深色墙线户型图或手动描线。');

  const walls = ink.slice();
  const rawHorizontal = bridgeGaps(ink, walls, width, height, true, minRunPx, maxGapPx);
  const rawVertical = bridgeGaps(ink, walls, width, height, false, minRunPx, maxGapPx);
  const geomTol = Math.max(3, Math.round(0.015 * Math.min(width, height)));
  const edgeTol = Math.max(4, Math.round(0.02 * Math.min(width, height)));
  const maxWallPx = Math.max(4, Math.round(0.04 * Math.min(width, height)));

  const visited = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  const minArea = Math.max(1, minAreaRatio * width * height);
  const rawRooms: RawRect[] = [];
  let irregular = 0;
  for (let seed = 0; seed < width * height; seed++) {
    if (walls[seed] !== 0 || visited[seed] !== 0) continue;
    visited[seed] = 1;
    let head = 0;
    let tail = 0;
    queue[tail++] = seed;
    let area = 0;
    let minX = width;
    let maxX = -1;
    let minY = height;
    let maxY = -1;
    let touchesBorder = false;
    while (head < tail) {
      const index = queue[head++];
      if (index === undefined) break;
      const x = index % width;
      const y = (index - x) / width;
      area += 1;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) touchesBorder = true;
      const visit = (next: number): void => {
        if (walls[next] === 0 && visited[next] === 0) {
          visited[next] = 1;
          queue[tail++] = next;
        }
      };
      if (x > 0) visit(index - 1);
      if (x + 1 < width) visit(index + 1);
      if (y > 0) visit(index - width);
      if (y + 1 < height) visit(index + width);
    }
    if (touchesBorder || area < minArea) continue;
    const boxW = maxX - minX + 1;
    const boxH = maxY - minY + 1;
    const fill = area / (boxW * boxH);
    if (fill < 0.85) {
      irregular += 1;
      continue;
    }
    rawRooms.push({ x: minX, y: minY, w: boxW, h: boxH, areaPx: area, fill: round3(fill) });
  }

  rawRooms.sort((a, b) => b.areaPx - a.areaPx || a.y - b.y || a.x - b.x);
  let truncated = 0;
  if (rawRooms.length > maxRooms) {
    truncated = rawRooms.length - maxRooms;
    rawRooms.length = maxRooms;
  }
  const snapped = rawRooms.map((room) => {
    const rect = snapToWallCentres(room, walls, width, height, maxWallPx);
    return { ...room, ...rect };
  });
  snapped.sort((a, b) => a.y - b.y || a.x - b.x);
  const rooms: AutoRoom[] = snapped.map((room) => ({
    x: room.x, y: room.y, w: room.w, h: room.h, areaPx: room.areaPx, fill: room.fill,
  }));
  if (rooms.length === 0) warnings.push('未识别到封闭矩形房间：请检查图片为白底深色墙线户型图，或改用“描房间”手动校正。');
  if (irregular > 0) warnings.push(`检测到 ${irregular} 个非矩形/不规则区域，已忽略（当前仅识别轴对齐矩形房间），请手动描线。`);
  if (truncated > 0) warnings.push(`识别到超过 ${maxRooms} 个房间候选，仅保留面积最大的 ${maxRooms} 个。`);

  interface OpeningCandidate extends AutoOpening { sideLen: number; distance: number }
  const mapped: OpeningCandidate[] = [];
  const clusters = [
    ...clusterBridges(rawHorizontal, true, geomTol),
    ...clusterBridges(rawVertical, false, geomTol),
  ];
  for (const cluster of clusters) {
    const widthPx = cluster.along1 - cluster.along0 + 1;
    const alongCenter = (cluster.along0 + cluster.along1 + 1) / 2;
    const crossCenter = (cluster.crossMin + cluster.crossMax + 1) / 2;
    const candidates: OpeningCandidate[] = [];
    rooms.forEach((room, roomIndex) => {
      const sides: Array<{ side: FloorplanSide; edge: number; lo: number; hi: number; sideLen: number }> = cluster.horizontal
        ? [
          { side: 'n', edge: room.y, lo: room.x, hi: room.x + room.w, sideLen: room.w },
          { side: 's', edge: room.y + room.h, lo: room.x, hi: room.x + room.w, sideLen: room.w },
        ]
        : [
          { side: 'w', edge: room.x, lo: room.y, hi: room.y + room.h, sideLen: room.h },
          { side: 'e', edge: room.x + room.w, lo: room.y, hi: room.y + room.h, sideLen: room.h },
        ];
      for (const option of sides) {
        if (!(option.sideLen > 0)) continue;
        const distance = Math.abs(crossCenter - option.edge);
        if (distance > edgeTol) continue;
        if (alongCenter < option.lo - edgeTol || alongCenter > option.hi + edgeTol) continue;
        if (widthPx > option.sideLen * 0.95) continue;
        const atFraction = round3(clamp((alongCenter - option.lo) / option.sideLen, 0.05, 0.95));
        candidates.push({
          roomIndex, side: option.side, kind: 'door', widthPx, atFraction,
          x: round3(cluster.horizontal ? alongCenter : crossCenter),
          y: round3(cluster.horizontal ? crossCenter : alongCenter),
          sideLen: option.sideLen, distance,
        });
      }
    });
    candidates.sort((a, b) => a.sideLen - b.sideLen || a.distance - b.distance
      || a.roomIndex - b.roomIndex || SIDE_ORDER.indexOf(a.side) - SIDE_ORDER.indexOf(b.side));
    const best = candidates[0];
    if (best === undefined) continue;
    const duplicate = mapped.find((existing) => existing.roomIndex === best.roomIndex && existing.side === best.side
      && Math.abs(existing.atFraction - best.atFraction) * best.sideLen <= edgeTol * 2);
    if (duplicate !== undefined) {
      if (best.widthPx > duplicate.widthPx) Object.assign(duplicate, best);
      continue;
    }
    mapped.push(best);
  }
  mapped.sort((a, b) => a.roomIndex - b.roomIndex || SIDE_ORDER.indexOf(a.side) - SIDE_ORDER.indexOf(b.side) || a.atFraction - b.atFraction);
  const openings: AutoOpening[] = mapped.map(({ roomIndex, side, kind, widthPx, atFraction, x, y }) => ({
    roomIndex, side, kind, widthPx, atFraction, x, y,
  }));
  if (rooms.length > 0 && openings.length === 0) warnings.push('未识别到明显门洞断口，请在生成前手动添加门窗洞口并确认类型。');

  return { width, height, inkRatio: round3(inkRatio), rooms, openings, warnings };
}
