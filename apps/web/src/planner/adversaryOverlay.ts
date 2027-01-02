// Adversary worst-route overlay for the planner floor plan (WU-138): turns the recommended plan's
// adversary report into canvas-ready path/suggestion points and a one-line Chinese summary.

import type { Point } from '@hearth/spec';
import type { AdversaryReport, ArgumentReport } from '@hearth/planner';

export interface AdversaryOverlay {
  /** Centre points of the stealthiest path, in scene metres (entry → key target). */
  path: Point[];
  /** Suggested reinforcement points along that path. */
  suggestions: Point[];
  /** Chinese summary shown under the floor plan while the overlay is visible. */
  label: string;
}

/** Overlay for the overall worst route; undefined when disabled, missing or without a drawable path. */
export const buildAdversaryOverlay = (
  report: ArgumentReport | null | undefined,
  enabled: boolean,
): AdversaryOverlay | undefined => {
  if (!enabled) return undefined;
  const adversary: AdversaryReport | undefined = report?.adversary;
  const worst = adversary?.worst;
  if (worst === undefined || worst.path.length === 0) return undefined;
  const dest = worst.targetRoomName.length > 0 ? worst.targetRoomName : worst.targetRoomId;
  const profile = worst.worstProfileLabel === undefined || worst.worstProfileLabel.length === 0
    ? ''
    : ` · ${worst.worstProfileLabel}`;
  return {
    path: worst.path.map(([x, y]) => [x, y] as Point),
    suggestions: worst.suggestions.map((suggestion) => [suggestion.pos[0], suggestion.pos[1]] as Point),
    label: `对抗最差路径：${dest}${profile}（累计暴露 ${worst.exposureScore.toFixed(2)}，平均 ${worst.meanExposure.toFixed(2)}，最长盲段 ${worst.blindRunM.toFixed(1)} m，路径长 ${worst.pathLengthM.toFixed(1)} m，补点建议 ${worst.suggestions.length} 处）`,
  };
};

/** Fixed download file name for the recommended plan's worst-route coordinate CSV (WU-210). */
export const ADVERSARY_PATH_CSV_FILE = 'adversary-worst-path.csv';

/** Columns of the worst-route coordinate table: path rows first, then reinforcement suggestion rows (WU-210). */
export const ADVERSARY_PATH_CSV_HEADER = [
  'kind', 'index', 'x_m', 'y_m', 'target_room_id', 'target_room_name', 'profile_label',
  'exposure_score', 'mean_exposure', 'blind_run_m', 'path_length_m',
] as const;

const csvCell = (value: string | number): string => {
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/**
 * CSV of the recommended plan's worst adversary route waypoints and reinforcement points (WU-210):
 * path rows in order then suggestion rows, route metadata repeated per row, CRLF rows with a trailing
 * CRLF and RFC 4180 quoting. Returns null when there is no drawable worst route.
 */
export function serializeAdversaryWorstPathCsv(report: ArgumentReport | null | undefined): string | null {
  const worst = report?.adversary?.worst;
  if (worst === undefined || worst.path.length === 0) return null;
  const meta: Array<string | number> = [
    worst.targetRoomId, worst.targetRoomName, worst.worstProfileLabel ?? '',
    worst.exposureScore, worst.meanExposure, worst.blindRunM, worst.pathLengthM,
  ];
  const rows: string[] = [ADVERSARY_PATH_CSV_HEADER.join(',')];
  worst.path.forEach(([x, y], index) => {
    rows.push(['path', index + 1, x, y, ...meta].map((value) => csvCell(value)).join(','));
  });
  worst.suggestions.forEach((suggestion, index) => {
    rows.push(['suggestion', index + 1, suggestion.pos[0], suggestion.pos[1], ...meta].map((value) => csvCell(value)).join(','));
  });
  return `${rows.join('\r\n')}\r\n`;
}
