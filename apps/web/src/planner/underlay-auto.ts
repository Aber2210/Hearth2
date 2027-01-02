// Browser bridge for the floor-plan raster auto-draft (F16-01 / WU-142): draws the locally loaded
// image onto a bounded scratch canvas, reads pixels in memory and maps pure auto-draft results back to
// original image pixels. The image is never uploaded or persisted.

import { detectFloorplanDraft, type FloorplanSide } from './floorplan-auto.ts';

export interface AutoUnderlayDraft {
  rooms: Array<{ name: string; kind: 'living'; px: { x: number; y: number; w: number; h: number } }>;
  openings: Array<{ kind: 'door'; room: number; side: FloorplanSide; widthM: number; atFraction: number }>;
  message: string;
  warnings: string[];
}

export function autoDraftFromImage(img: HTMLImageElement, mpp: number): AutoUnderlayDraft {
  if (!(mpp > 0)) throw new Error('请先标定比例，再自动识别');
  const scale = Math.min(1, 1200 / Math.max(img.naturalWidth, img.naturalHeight));
  const width = Math.max(1, Math.round(img.naturalWidth * scale));
  const height = Math.max(1, Math.round(img.naturalHeight * scale));
  if (width < 16 || height < 16) throw new Error('户型图尺寸过小（至少 16×16 像素），无法自动识别');
  const scratch = document.createElement('canvas');
  scratch.width = width;
  scratch.height = height;
  const ctx = scratch.getContext('2d');
  if (!ctx) throw new Error('当前浏览器无法读取图像像素，请手动描线');
  ctx.drawImage(img, 0, 0, width, height);
  const pixels = ctx.getImageData(0, 0, width, height).data;
  // Bridge wall gaps up to ~1.2 m (doors/archways) without exceeding 20% of the analysis image.
  const maxGapPx = Math.max(4, Math.min(Math.round((1.2 * scale) / mpp), Math.round(0.2 * Math.max(width, height))));
  const draft = detectFloorplanDraft({ width, height, data: pixels }, { maxGapPx });
  const toOrig = (value: number): number => Math.round((value / scale) * 1000) / 1000;
  const rooms = draft.rooms.map((room, index) => ({
    name: `房间 ${index + 1}`,
    kind: 'living' as const,
    px: { x: toOrig(room.x), y: toOrig(room.y), w: toOrig(room.w), h: toOrig(room.h) },
  }));
  const openings = draft.openings.map((opening) => ({
    kind: opening.kind,
    room: opening.roomIndex,
    side: opening.side,
    widthM: Math.round(opening.widthPx * (mpp / scale) * 1000) / 1000,
    atFraction: opening.atFraction,
  }));
  const warn = draft.warnings.length > 0 ? ` 提示：${draft.warnings.join(' ')}` : '';
  const message = draft.rooms.length === 0
    ? `自动识别未得到房间初稿（本地像素启发式，未上传）。${warn}`
    : `已识别 ${rooms.length} 个房间、${openings.length} 个洞口候选（本地像素启发式，低置信度；请改名并人工校正尺寸/门窗类型后再生成）。${warn}`;
  return { rooms, openings, message, warnings: draft.warnings };
}
