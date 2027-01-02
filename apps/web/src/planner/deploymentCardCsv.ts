// Deployment card installation checklist CSV export (F16-07 / WU-224): one row per installed item with
// position, aim, tolerances, power and routing, RFC 4180 quoted with CRLF rows.
import type { DeploymentCard } from '@hearth/planner';

/** Fixed download name for the deployment card installation checklist CSV (WU-224). */
export const DEPLOYMENT_CARD_CSV_FILE = 'deployment-card.csv';

/** Columns of the installation checklist CSV (WU-224). */
export const DEPLOYMENT_CARD_CSV_HEADER = [
  'placement_id', 'tech_id', 'tech_name', 'room_name', 'mount', 'pos_x_m', 'pos_y_m', 'height_m',
  'yaw_deg', 'tilt_deg', 'corner_label', 'corner_dx_m', 'corner_dy_m', 'tolerance_m', 'tolerance_deg',
  'power_kind', 'power_watts', 'install_method', 'routing',
] as const;

const csvCell = (value: string | number): string => {
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/**
 * CSV of every deployment item in card order (WU-224): missing corner offsets become empty cells;
 * CRLF rows plus a trailing CRLF; the card input is not mutated.
 */
export function serializeDeploymentCardCsv(card: Pick<DeploymentCard, 'items'>): string {
  const rows: string[] = [DEPLOYMENT_CARD_CSV_HEADER.join(',')];
  for (const item of card.items) {
    rows.push([
      item.placementId, item.techId, item.techName, item.roomName, item.mount, item.pos[0], item.pos[1],
      item.heightM, item.yawDeg, item.tiltDeg,
      item.corner?.label ?? '', item.corner?.dxM ?? '', item.corner?.dyM ?? '',
      item.toleranceM, item.toleranceDeg, item.power.kind, item.power.watts, item.installMethod, item.routing,
    ].map((value) => csvCell(value)).join(','));
  }
  return `${rows.join('\r\n')}\r\n`;
}

/** Fixed download name for the deployment acceptance-route CSV (WU-225). */
export const DEPLOYMENT_ROUTE_CSV_FILE = 'deployment-route.csv';

/** Columns of the acceptance route CSV (WU-225). */
export const DEPLOYMENT_ROUTE_CSV_HEADER = [
  'order', 'id', 'kind', 'room_id', 'room_name', 'pos_x_m', 'pos_y_m', 'check',
] as const;

/** CSV of the acceptance walk route in card order (WU-225): 1-based order, empty room_id when absent. */
export function serializeDeploymentRouteCsv(card: Pick<DeploymentCard, 'route'>): string {
  const rows: string[] = [DEPLOYMENT_ROUTE_CSV_HEADER.join(',')];
  card.route.forEach((point, index) => {
    rows.push([
      index + 1, point.id, point.kind, point.roomId ?? '', point.roomName, point.pos[0], point.pos[1], point.check,
    ].map((value) => csvCell(value)).join(','));
  });
  return `${rows.join('\r\n')}\r\n`;
}
