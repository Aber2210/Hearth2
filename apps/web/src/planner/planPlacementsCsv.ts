// Plan placements CSV export (F2-02 / F3-09 / WU-227): each device position, aim and cost line.
import type { Plan } from '@hearth/spec';

/** Fixed download name for the plan placements CSV (WU-227). */
export const PLAN_PLACEMENTS_CSV_FILE = 'plan-placements.csv';

/** Columns of the plan placements CSV (WU-227). */
export const PLAN_PLACEMENTS_CSV_HEADER = [
  'placement_id', 'tech_id', 'tech_name', 'room_id', 'room_name', 'mount', 'pos_x_m', 'pos_y_m',
  'height_m', 'yaw_deg', 'tilt_deg', 'cost_cny',
] as const;

const csvCell = (value: string | number): string => {
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/**
 * CSV of every placement in plan order (WU-227): missing roomId becomes an empty room_id and the
 * default room name "全屋"; RFC 4180 quoting, CRLF rows plus a trailing CRLF; input is not mutated.
 */
export function serializePlanPlacementsCsv(
  plan: Pick<Plan, 'placements'>,
  techName: (techId: string) => string = (techId) => techId,
  roomName: (roomId: string | undefined) => string = (roomId) => roomId ?? '全屋',
): string {
  const rows: string[] = [PLAN_PLACEMENTS_CSV_HEADER.join(',')];
  for (const placement of plan.placements) {
    rows.push([
      placement.id, placement.techId, techName(placement.techId), placement.roomId ?? '',
      roomName(placement.roomId), placement.mount, placement.pos[0], placement.pos[1],
      placement.heightM, placement.yawDeg, placement.tiltDeg, placement.costCny,
    ].map((value) => csvCell(value)).join(','));
  }
  return `${rows.join('\r\n')}\r\n`;
}
