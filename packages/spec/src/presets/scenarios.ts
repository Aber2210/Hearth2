// Rehearsal scripts (F14-01) laid out on the one-bedroom sample home.
import { Scenario, type Segment } from '../scenario.ts';
import { ONE_BEDROOM, ONE_BEDROOM_SPOTS as S } from './one-bedroom.ts';

const seg = (durationS: number, extra: Partial<Segment> = {}): Segment => ({ durationS, fall: false, ...extra });

/** The sample home the rehearsal scripts were written for; on any other layout their paths mean nothing. */
export const DRILL_HOME = ONE_BEDROOM;

export const DRILL_EXPECT_ALERTS = [
  'fall', 'apnea', 'intrusion', 'none', 'in-bed-too-long', 'toilet-timeout', 'night-out-of-bed', 'immobility',
] as const;
export type DrillExpectAlert = (typeof DRILL_EXPECT_ALERTS)[number];

export interface Drill {
  scenario: Scenario;
  /** What a correctly configured home should raise. */
  expectAlert: DrillExpectAlert;
}

/** Falls on the way to the hallway and stays down: the core use case (UC-03). */
const fallInLivingRoom = (): Scenario =>
  Scenario.parse({
    schemaVersion: 1,
    id: 'fall-living-room',
    name: '客厅跌倒',
    description: '老人从餐桌走向走廊时跌倒，倒地 90 秒未起身。',
    mode: 'care',
    durationS: 130,
    actors: [
      {
        id: 'p1',
        name: '李奶奶',
        color: '#4fc3f7',
        heightM: 1.58,
        residentId: 'r1',
        start: [1.5, 5.9],
        startPosture: 'standing',
        segments: [
          seg(10, { to: S.sofa }),
          seg(8, { posture: 'sitting', rrBpm: 15 }),
          seg(10, { posture: 'standing', to: [2.95, 4.35] }),
          seg(1, { fall: true, posture: 'lying', rrBpm: 19, hrBpm: 96 }),
          seg(101, { posture: 'lying', rrBpm: 17, hrBpm: 84 }),
        ],
      },
    ],
  });

/** Breathing stops for 22 s while asleep (UC-04). */
const apneaInBed = (): Scenario =>
  Scenario.parse({
    schemaVersion: 1,
    id: 'apnea-in-bed',
    name: '睡眠呼吸暂停',
    description: '老人在床上熟睡，呼吸暂停 22 秒后恢复。',
    mode: 'night',
    durationS: 120,
    actors: [
      {
        id: 'p1',
        name: '李奶奶',
        color: '#4fc3f7',
        heightM: 1.58,
        residentId: 'r1',
        start: S.bed,
        startPosture: 'lying',
        segments: [seg(40, { rrBpm: 14, hrBpm: 62 }), seg(22, { rrBpm: 0, hrBpm: 58 }), seg(58, { rrBpm: 14, hrBpm: 66 })],
      },
    ],
  });

/** A stranger enters through the front door while the home is armed (UC-05). */
const intrusionWhileAway = (): Scenario =>
  Scenario.parse({
    schemaVersion: 1,
    id: 'intrusion-while-away',
    name: '离家入侵',
    description: '布防状态下，陌生人从入户门进入，穿过走廊进入卧室后离开。',
    mode: 'away',
    durationS: 100,
    actors: [
      {
        id: 's1',
        name: '陌生人',
        color: '#ef5350',
        heightM: 1.75,
        start: [1.2, 6.75],
        startPosture: 'standing',
        segments: [
          seg(10, { to: S.livingCenter }),
          seg(8, { to: S.hallway }),
          seg(8, { to: [5.6, 2.6] }),
          seg(40, { posture: 'standing', rrBpm: 14 }),
          seg(22, { to: [1.2, 6.75] }),
        ],
      },
    ],
  });

/** Two people cross paths in the hallway: stresses data association (F5-03). */
const twoPeopleCrossing = (): Scenario =>
  Scenario.parse({
    schemaVersion: 1,
    id: 'two-people-crossing',
    name: '两人交错',
    description: '住户与访客在走廊交错而过，分别前往厨房与卧室。',
    mode: 'care',
    durationS: 60,
    actors: [
      {
        id: 'p1',
        name: '李奶奶',
        color: '#4fc3f7',
        heightM: 1.58,
        residentId: 'r1',
        start: [5.0, 3.0],
        startPosture: 'standing',
        segments: [seg(12, { to: [5.1, 4.0] }), seg(12, { to: S.kitchen }), seg(36, { posture: 'standing' })],
      },
      {
        id: 'v1',
        name: '访客',
        color: '#ffb74d',
        heightM: 1.72,
        start: [2.2, 4.0],
        startPosture: 'standing',
        segments: [seg(12, { to: [5.4, 4.5] }), seg(12, { to: [4.6, 3.0] }), seg(36, { posture: 'sitting' })],
      },
    ],
  });

/** Lying in bed for three hours by day (F6-08): the script runs the full default threshold. */
const inBedTooLong = (): Scenario =>
  Scenario.parse({
    schemaVersion: 1,
    id: 'in-bed-too-long',
    name: '久卧不起',
    description: '老人白天卧床超过 3 小时仍未起身。',
    mode: 'care',
    durationS: 10920,
    actors: [
      {
        id: 'p1',
        name: '李奶奶',
        color: '#4fc3f7',
        heightM: 1.58,
        residentId: 'r1',
        start: S.bed,
        startPosture: 'lying',
        segments: [seg(10920, { rrBpm: 14, hrBpm: 66 })],
      },
    ],
  });

/** Twenty minutes on the toilet (F6-09): the door is opened at the start of the script. */
const toiletTimeout = (): Scenario =>
  Scenario.parse({
    schemaVersion: 1,
    id: 'toilet-timeout-bathroom',
    name: '如厕超时',
    description: '老人走进卫生间如厕，停留超过 20 分钟未出来。',
    mode: 'care',
    durationS: 1260,
    actors: [
      {
        id: 'p1',
        name: '李奶奶',
        color: '#4fc3f7',
        heightM: 1.58,
        residentId: 'r1',
        start: S.hallway,
        startPosture: 'standing',
        segments: [seg(8, { to: S.toilet }), seg(1248, { posture: 'sitting', rrBpm: 16, hrBpm: 72 })],
      },
    ],
    events: [{ atS: 0, kind: 'opening', openingId: 'door-bathroom', state: 'open' }],
  });

/** Out of bed at night and not back for fifteen minutes (F6-10). */
const nightOutOfBed = (): Scenario =>
  Scenario.parse({
    schemaVersion: 1,
    id: 'night-out-of-bed',
    name: '夜间离床未归',
    description: '老人夜间离床后站在床边，15 分钟仍未回床。',
    mode: 'night',
    durationS: 960,
    actors: [
      {
        id: 'p1',
        name: '李奶奶',
        color: '#4fc3f7',
        heightM: 1.58,
        residentId: 'r1',
        start: S.bed,
        startPosture: 'lying',
        segments: [
          seg(12, { rrBpm: 14, hrBpm: 62 }),
          seg(3, { to: [5.6, 2.9], posture: 'standing' }),
          seg(945, { posture: 'standing', rrBpm: 15, hrBpm: 68 }),
        ],
      },
    ],
  });

/** Sitting still on the sofa for four hours (F6-08). */
const immobilityLivingRoom = (): Scenario =>
  Scenario.parse({
    schemaVersion: 1,
    id: 'immobility-living-room',
    name: '长时间不动',
    description: '老人坐在客厅沙发上超过 4 小时没有移动。',
    mode: 'care',
    durationS: 14520,
    actors: [
      {
        id: 'p1',
        name: '李奶奶',
        color: '#4fc3f7',
        heightM: 1.58,
        residentId: 'r1',
        start: S.sofa,
        startPosture: 'sitting',
        segments: [seg(14520, { rrBpm: 16, hrBpm: 72 })],
      },
    ],
  });

export const DRILLS: Drill[] = [
  { scenario: fallInLivingRoom(), expectAlert: 'fall' },
  { scenario: apneaInBed(), expectAlert: 'apnea' },
  { scenario: intrusionWhileAway(), expectAlert: 'intrusion' },
  { scenario: twoPeopleCrossing(), expectAlert: 'none' },
  { scenario: inBedTooLong(), expectAlert: 'in-bed-too-long' },
  { scenario: toiletTimeout(), expectAlert: 'toilet-timeout' },
  { scenario: nightOutOfBed(), expectAlert: 'night-out-of-bed' },
  { scenario: immobilityLivingRoom(), expectAlert: 'immobility' },
];

export const DEFAULT_DRILL_ID = 'fall-living-room';

export function drillById(id: string): Drill | undefined {
  return DRILLS.find((d) => d.scenario.id === id);
}

/** All drills assume the one-bedroom layout. */
export const DRILL_SCENE_ID = ONE_BEDROOM;
