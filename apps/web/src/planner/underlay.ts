// Floor-plan underlay geometry for local 2D correction (F16-01 / F16-09). Pure functions, no DOM, no upload.

export interface PixelPoint {
  x: number;
  y: number;
}

export interface UnderlayTransform {
  /** Pixels per scene metre. */
  pixelsPerMetre: number;
  /** Scene origin in image pixels. */
  originX: number;
  originY: number;
}

/** Metres per pixel from two clicked points on the floor-plan image and their known distance. */
export function metresPerPixel(a: PixelPoint, b: PixelPoint, knownMetres: number): number {
  const px = Math.hypot(b.x - a.x, b.y - a.y);
  if (!(px > 1e-6)) throw new Error('标尺两点不能重合');
  if (!(knownMetres > 0)) throw new Error('已知长度必须大于 0');
  return knownMetres / px;
}

/** Image pixel -> scene metres (y down, same convention as Scene). */
export function pixelToScene(p: PixelPoint, mpp: number, origin: PixelPoint = { x: 0, y: 0 }): [number, number] {
  if (!(mpp > 0)) throw new Error('比例必须大于 0');
  return [round((p.x - origin.x) * mpp), round((p.y - origin.y) * mpp)];
}

export function sceneToPixel(p: readonly [number, number], mpp: number, origin: PixelPoint = { x: 0, y: 0 }): PixelPoint {
  if (!(mpp > 0)) throw new Error('比例必须大于 0');
  return { x: origin.x + p[0] / mpp, y: origin.y + p[1] / mpp };
}

/** Map two opposite pixel corners to a normalized positive-area scene rectangle in metres. */
export function rectFromCornersPx(a: PixelPoint, b: PixelPoint, mpp: number, origin: PixelPoint = { x: 0, y: 0 }): [number, number, number, number] {
  const [ax, ay] = pixelToScene(a, mpp, origin);
  const [bx, by] = pixelToScene(b, mpp, origin);
  const x = Math.min(ax, bx);
  const y = Math.min(ay, by);
  const w = round(Math.abs(bx - ax));
  const h = round(Math.abs(by - ay));
  if (!(w > 0) || !(h > 0)) throw new Error('房间矩形面积必须大于 0');
  return [x, y, w, h];
}

/** Scene rectangle (metres) -> pixel rectangle for drawing on the underlay canvas. */
export function rectToPixel(rect: readonly [number, number, number, number], mpp: number, origin: PixelPoint = { x: 0, y: 0 }): { x: number; y: number; w: number; h: number } {
  const tl = sceneToPixel([rect[0], rect[1]], mpp, origin);
  return { x: tl.x, y: tl.y, w: rect[2] / mpp, h: rect[3] / mpp };
}

/** Underlay transform that fits the image and maps scene metres relative to its pixel origin. */
export function transformFor(mpp: number, origin: PixelPoint = { x: 0, y: 0 }): UnderlayTransform {
  if (!(mpp > 0)) throw new Error('比例必须大于 0');
  return { pixelsPerMetre: 1 / mpp, originX: origin.x, originY: origin.y };
}

/** Scene metres -> canvas pixel with a transform (same as image pixels when the underlay starts at origin). */
export function worldToCanvas(p: readonly [number, number], t: UnderlayTransform): PixelPoint {
  return { x: t.originX + p[0] * t.pixelsPerMetre, y: t.originY + p[1] * t.pixelsPerMetre };
}

const round = (v: number): number => Math.round(v * 1000) / 1000;
