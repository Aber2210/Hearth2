// F2-02/F3-09 plan placements CSV export (WU-227): header columns, placement order, optional room cell,
// position/aim/cost values, RFC 4180 quoting and CRLF endings.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Plan } from '@hearth/spec';
import {
  PLAN_PLACEMENTS_CSV_FILE, PLAN_PLACEMENTS_CSV_HEADER, serializePlanPlacementsCsv,
} from '../src/planner/planPlacementsCsv.ts';

const PLAN: Pick<Plan, 'placements'> = {
  placements: [
    {
      id: 'a1', techId: 'mmw', mount: 'ceiling', pos: [1.25, 2.5], heightM: 2.8, yawDeg: 0, tiltDeg: 45,
      params: {}, costCny: 800,
    },
    {
      id: 'a2', techId: 'pir', roomId: 'hall', mount: 'wall', pos: [3, 0.75], heightM: 1.2, yawDeg: 90,
      tiltDeg: -20, params: {}, costCny: 120,
    },
  ],
};
const techName = (id: string): string => (id === 'mmw' ? '毫米波雷达' : id === 'pir' ? '人体红外, "侧装"' : id);
const roomName = (id: string | undefined): string => (id === 'hall' ? '走廊' : '全屋');

test('F2 placements CSV exports every placement with room, position, aim and cost (WU-227)', () => {
  assert.equal(PLAN_PLACEMENTS_CSV_FILE, 'plan-placements.csv');
  assert.equal(
    PLAN_PLACEMENTS_CSV_HEADER.join(','),
    'placement_id,tech_id,tech_name,room_id,room_name,mount,pos_x_m,pos_y_m,height_m,yaw_deg,tilt_deg,cost_cny',
  );
  const csv = serializePlanPlacementsCsv(PLAN, techName, roomName);
  const lines = csv.split('\r\n');
  assert.equal(lines.length, 4, 'header + two placements + trailing empty segment');
  assert.equal(lines[0], PLAN_PLACEMENTS_CSV_HEADER.join(','));
  assert.equal(lines[1], ['a1', 'mmw', '毫米波雷达', '', '全屋', 'ceiling', '1.25', '2.5', '2.8', '0', '45', '800'].join(','));
  assert.equal(lines[2], [
    'a2', 'pir', '"人体红外, ""侧装"""', 'hall', '走廊', 'wall', '3', '0.75', '1.2', '90', '-20', '120',
  ].join(','));
  assert.equal(lines[3], '');
  assert.equal(csv.endsWith('\r\n'), true);
  assert.equal(csv.endsWith('\r\n\r\n'), false);
  assert.equal(csv, serializePlanPlacementsCsv(PLAN, techName, roomName), 'deterministic');
});

test('F2 placements CSV handles empty plans, defaults and leaves input untouched (WU-227)', () => {
  assert.equal(serializePlanPlacementsCsv({ placements: [] }), `${PLAN_PLACEMENTS_CSV_HEADER.join(',')}\r\n`);
  assert.equal(serializePlanPlacementsCsv({ placements: [] }), `${PLAN_PLACEMENTS_CSV_HEADER.join(',')}\r\n`, 'deterministic empty');
  const before = JSON.stringify(PLAN);
  const csv = serializePlanPlacementsCsv(PLAN);
  assert.equal(JSON.stringify(PLAN), before, 'input placements are not mutated');
  assert.equal(csv.includes('undefined'), false);
  assert.equal(csv.split('\r\n')[1]?.startsWith('a1,mmw,mmw,,全屋,ceiling,'), true, 'defaults fall back to techId and 全屋');
  assert.equal(csv.split('\r\n')[2]?.startsWith('a2,pir,pir,hall,hall,wall,'), true, 'default room name uses the room id');
  assert.equal(csv.split('\r\n')[1]?.split(',').length, 12, 'first row has 12 columns when no cell needs quoting');
});
