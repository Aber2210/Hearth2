// F16-07 deployment acceptance route CSV export (WU-225): 1-based waypoint order, optional room_id,
// RFC 4180 quoting of commas/quotes/newlines and CRLF endings.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { DeploymentCard } from '@hearth/planner';
import {
  DEPLOYMENT_ROUTE_CSV_FILE, DEPLOYMENT_ROUTE_CSV_HEADER, serializeDeploymentRouteCsv,
} from '../src/planner/deploymentCardCsv.ts';

const CARD: Pick<DeploymentCard, 'route'> = {
  route: [
    { id: 'entry-1', kind: 'entry', roomName: '入户', pos: [0.5, 2], check: '从门口进入' },
    {
      id: 'room-living', kind: 'room', roomId: 'living', roomName: '客厅', pos: [2, 2.5],
      check: '确认"客厅"覆盖, 无盲区\n并检查告警',
    },
  ],
};

test('F16-07 deployment route CSV exports waypoints in order with 1-based indexes and checks (WU-225)', () => {
  assert.equal(DEPLOYMENT_ROUTE_CSV_FILE, 'deployment-route.csv');
  assert.equal(DEPLOYMENT_ROUTE_CSV_HEADER.join(','), 'order,id,kind,room_id,room_name,pos_x_m,pos_y_m,check');
  const csv = serializeDeploymentRouteCsv(CARD);
  const lines = csv.split('\r\n');
  assert.equal(lines.length, 4, 'header + two waypoints + trailing empty segment');
  assert.equal(lines[0], DEPLOYMENT_ROUTE_CSV_HEADER.join(','));
  assert.equal(lines[1], ['1', 'entry-1', 'entry', '', '入户', '0.5', '2', '从门口进入'].join(','));
  assert.equal(lines[2], [
    '2', 'room-living', 'room', 'living', '客厅', '2', '2.5', '"确认""客厅""覆盖, 无盲区\n并检查告警"',
  ].join(','));
  assert.equal(lines[3], '');
  assert.equal(csv.endsWith('\r\n'), true);
  assert.equal(csv.endsWith('\r\n\r\n'), false);
  assert.equal(csv, serializeDeploymentRouteCsv(CARD), 'deterministic');
});

test('F16-07 deployment route CSV handles an empty route and leaves input untouched (WU-225)', () => {
  assert.equal(serializeDeploymentRouteCsv({ route: [] }), `${DEPLOYMENT_ROUTE_CSV_HEADER.join(',')}\r\n`);
  assert.equal(serializeDeploymentRouteCsv({ route: [] }), `${DEPLOYMENT_ROUTE_CSV_HEADER.join(',')}\r\n`, 'deterministic empty');
  const before = JSON.stringify(CARD);
  const csv = serializeDeploymentRouteCsv(CARD);
  assert.equal(JSON.stringify(CARD), before, 'input route is not mutated');
  assert.equal(csv.includes('undefined'), false);
  assert.equal(csv.split('\r\n')[1]?.split(',').length, 8, 'first row has 8 columns when no cell needs quoting');
});
