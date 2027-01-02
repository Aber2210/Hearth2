// AR scan import UI helpers (F16-03 / WU-156): local-only summary and error text for the planner panel.

import type { ArImportResult } from './arImport.ts';

export const describeArImportResult = (result: ArImportResult): string => {
  const label = result.source === 'roomplan' ? 'RoomPlan' : 'ARCore';
  const warning = result.warnings.length === 0 ? '无额外警告' : `警告 ${result.warnings.length} 条`;
  return `已导入 ${label} 导出：${result.roomCount} 个房间 · ${result.wallCount} 堵墙 · ${result.openingCount} 个门窗洞口（来源标注 ar-measure，需在 2D 中人工校正）；${warning}。原始文件仅在浏览器本地解析，未上传、未保留。`;
};

export const arImportErrorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : 'AR 扫描导入失败';

/** Synthetic ARCore export used only to try the local import flow; never a real scan (WU-167). */
export const AR_IMPORT_SAMPLE_NAME = 'arcore-sample.json';
export const AR_IMPORT_SAMPLE_JSON = JSON.stringify({
  format: 'arcore',
  schemaVersion: 1,
  unit: 'm',
  rooms: [{ id: 'living', name: '客厅', kind: 'living', polygon: [[0, 0], [4.2, 0], [4.2, 3.6], [0, 3.6]] }],
  walls: [
    { id: 'w-south', from: [0, 0], to: [4.2, 0], heightM: 2.7, thicknessM: 0.1 },
    { id: 'w-east', from: [4.2, 0], to: [4.2, 3.6], heightM: 2.7, thicknessM: 0.1 },
    { id: 'w-north', from: [4.2, 3.6], to: [0, 3.6], heightM: 2.7, thicknessM: 0.1 },
    { id: 'w-west', from: [0, 3.6], to: [0, 0], heightM: 2.7, thicknessM: 0.1 },
  ],
  doors: [{ id: 'door-entry', pos: [2.1, 0], widthM: 0.9 }],
  windows: [{ id: 'win-east', pos: [4.2, 1.8], widthM: 1.2 }],
}, null, 2);
export const AR_IMPORT_SAMPLE_DESC = '内置合成 ARCore 样例：1 个客厅 · 4 堵墙 · 1 扇门 · 1 扇窗（非真实户型，仅用于体验导入流程；覆盖当前场景）';
export const AR_IMPORT_DRAG_HINT = '也可以把导出的 .json 文件拖到本区域（仍仅在浏览器本地解析，不上传、不保留）。';
export const AR_IMPORT_MAX_BYTES = 2 * 1024 * 1024;

export type ArImportFileCheck = { ok: true } | { ok: false; error: string };

/** Validate a chosen or dropped file before reading it: only .json and ≤ 2 MiB, non-empty (WU-167). */
export function checkArImportFile(file: { name?: string; size?: number }): ArImportFileCheck {
  const name = typeof file.name === 'string' ? file.name.trim() : '';
  if (!name.toLowerCase().endsWith('.json')) {
    return { ok: false, error: '请选择 .json 格式的 AR 扫描导出文件' };
  }
  const size = file.size;
  if (typeof size !== 'number' || !Number.isFinite(size) || size <= 0) {
    return { ok: false, error: 'AR 扫描文件为空' };
  }
  if (size > AR_IMPORT_MAX_BYTES) {
    return { ok: false, error: 'AR 扫描文件过大（最多 2 MiB）' };
  }
  return { ok: true };
}
