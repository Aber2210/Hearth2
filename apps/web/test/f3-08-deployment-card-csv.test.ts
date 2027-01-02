// F16-07 deployment card installation CSV export (WU-224): header columns, item order, optional corner
// cells, RFC 4180 quoting of commas/quotes/newlines and CRLF endings.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { DeploymentCard, DeploymentStep } from '@hearth/planner';
import {
  DEPLOYMENT_CARD_CSV_FILE, DEPLOYMENT_CARD_CSV_HEADER, serializeDeploymentCardCsv,
} from '../src/planner/deploymentCardCsv.ts';

const step = (patch: Partial<DeploymentStep> = {}): DeploymentStep => ({
  placementId: 'p1',
  techId: 'mmw',
  techName: '毫米波雷达',
  roomId: 'living',
  roomName: '客厅',
  mount: 'ceiling',
  pos: [1.5, 2.25],
  heightM: 2.8,
  yawDeg: 0,
  tiltDeg: 0,
  toleranceM: 0.1,
  toleranceDeg: 15,
  installMethod: '吸顶安装',
  routing: '沿天花线槽',
  power: { kind: 'poe', watts: 3.5 },
  ...patch,
});

const CARD: Pick<DeploymentCard, 'items'> = {
  items: [
    step(),
    step({
      placementId: 'p2',
      techId: 'pir',
      techName: '人体红外, "侧装"',
      roomId: 'hall',
      roomName: '走廊',
      mount: 'wall',
      pos: [3, 0.5],
      heightM: 1.1,
      yawDeg: 90,
      tiltDeg: -15,
      corner: { id: 'se', label: '东南', dxM: 0.3, dyM: 0.2 },
      toleranceM: 0.05,
      toleranceDeg: 10,
      installMethod: '贴墙\n免打孔',
      routing: '沿踢脚线',
      power: { kind: 'battery', watts: 0.2 },
    }),
  ],
};

test('F16-07 deployment card CSV exports every item row with position, aim, tolerance and power (WU-224)', () => {
  assert.equal(DEPLOYMENT_CARD_CSV_FILE, 'deployment-card.csv');
  assert.equal(
    DEPLOYMENT_CARD_CSV_HEADER.join(','),
    'placement_id,tech_id,tech_name,room_name,mount,pos_x_m,pos_y_m,height_m,yaw_deg,tilt_deg,corner_label,corner_dx_m,corner_dy_m,tolerance_m,tolerance_deg,power_kind,power_watts,install_method,routing',
  );
  const csv = serializeDeploymentCardCsv(CARD);
  const lines = csv.split('\r\n');
  assert.equal(lines.length, 4, 'header + two item rows + trailing empty segment');
  assert.equal(lines[0], DEPLOYMENT_CARD_CSV_HEADER.join(','));
  assert.equal(lines[1], [
    'p1', 'mmw', '毫米波雷达', '客厅', 'ceiling', '1.5', '2.25', '2.8', '0', '0',
    '', '', '', '0.1', '15', 'poe', '3.5', '吸顶安装', '沿天花线槽',
  ].join(','));
  assert.equal(lines[2], [
    'p2', 'pir', '"人体红外, ""侧装"""', '走廊', 'wall', '3', '0.5', '1.1', '90', '-15',
    '东南', '0.3', '0.2', '0.05', '10', 'battery', '0.2', '"贴墙\n免打孔"', '沿踢脚线',
  ].join(','));
  assert.equal(lines[3], '');
  assert.equal(csv.endsWith('\r\n'), true);
  assert.equal(csv.endsWith('\r\n\r\n'), false);
  assert.equal(csv, serializeDeploymentCardCsv(CARD), 'deterministic');
});

test('F16-07 deployment card CSV handles empty cards and leaves input untouched (WU-224)', () => {
  assert.equal(serializeDeploymentCardCsv({ items: [] }), `${DEPLOYMENT_CARD_CSV_HEADER.join(',')}\r\n`);
  assert.equal(serializeDeploymentCardCsv({ items: [] }), `${DEPLOYMENT_CARD_CSV_HEADER.join(',')}\r\n`, 'deterministic empty');
  const before = JSON.stringify(CARD);
  const csv = serializeDeploymentCardCsv(CARD);
  assert.equal(JSON.stringify(CARD), before, 'input card items are not mutated');
  assert.equal(csv.includes('undefined'), false, 'missing corner cells stay empty instead of undefined');
  assert.equal(csv.includes('owner-token'), false);
  assert.equal(csv.split('\r\n')[1]?.split(',').length, 19, 'first row has 19 columns when no cell needs quoting');
});
