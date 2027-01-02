// Tests for @hearth/catalog.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MATERIALS,
  TECHS,
  availableTechs,
  economyOf,
  getTech,
  interferenceDb,
  passesMaterial,
  radarOf,
  sensitivitiesOf,
  wallAttenuationDb,
  type TechType,
} from '@hearth/catalog';
import type { Interference, InterferenceKind } from '@hearth/spec';

/** The 26 technologies of the legacy v8 workbench, by the names used in its report. */
const LEGACY_V8: Record<string, string> = {
  'WiFi CSI 感知': 'wifi-csi',
  'RSSI 定位': 'rssi',
  'BLE 5.1 AoA': 'ble-aoa',
  'RFID 反向散射': 'rfid-backscatter',
  'UWB 穿墙雷达': 'uwb-radar',
  '毫米波 FMCW': 'mmwave-fmcw',
  '5G/6G ISAC': 'isac-5g6g',
  '微波振动测量': 'microwave-doppler',
  'GPR 探墙雷达': 'gpr',
  '太赫兹安检': 'thz',
  '声学声呐': 'acoustic-sonar',
  '超声定位': 'ultrasonic',
  'DAS 光纤声感知': 'das-fiber',
  '激光多普勒 LDV': 'ldv',
  '激光散斑感知': 'laser-speckle',
  'LiFi 可见光': 'lifi',
  'LiDAR 激光雷达': 'lidar',
  'ToF 深度相机': 'tof-depth',
  '热红外成像': 'thermal-ir',
  '事件相机': 'event-camera',
  '电容感应': 'capacitive',
  'EIT 阻抗层析': 'eit',
  '涡流墙内成像': 'eddy-wall',
  '压感地板': 'pressure-floor',
  '地震脚步传感': 'seismic',
  'NILM 电流感知': 'nilm',
};

const ADDITIONS = ['rgb-camera', 'pir', 'wearable-imu', 'bed-sensor', 'door-contact'];

function must(id: string): TechType {
  const t = getTech(id);
  assert.ok(t, `catalog has no "${id}"`);
  return t;
}

function source(kind: InterferenceKind, radiusM: number, strength: number): Interference {
  return { id: `src-${kind}`, kind, pos: [0, 0], radiusM, strength };
}

test('F2-01 the catalog holds all 26 legacy technologies plus 5 additions, with unique ids', () => {
  assert.equal(TECHS.length, 31);
  assert.equal(new Set(TECHS.map((t) => t.id)).size, 31);
  assert.equal(Object.keys(LEGACY_V8).length, 26);
  for (const [name, id] of Object.entries(LEGACY_V8)) {
    assert.ok(getTech(id), `legacy "${name}" → ${id} missing`);
  }
  for (const id of ADDITIONS) assert.ok(getTech(id), `addition ${id} missing`);
});

test('F2-01 every entry is internally consistent', () => {
  for (const tech of TECHS) {
    const caps = Object.values(tech.caps);
    assert.ok(caps.length > 0, `${tech.id} has no capabilities`);
    for (const c of caps) {
      assert.ok(Number.isInteger(c) && c >= 1 && c <= 5, `${tech.id}: capability level ${c} out of range`);
    }
    assert.ok(tech.cost.unitCny[0] <= tech.cost.unitCny[1], `${tech.id}: cost range inverted`);
    for (const d of Object.values(tech.detects)) assert.ok(d >= 0 && d <= 1, `${tech.id}: detects factor ${d}`);
    if ((tech.caps.localization ?? 0) >= 2) assert.ok(tech.sigmaM !== undefined, `${tech.id} localises but has no sigmaM`);
    for (const v of Object.values(radarOf(tech))) assert.ok(v >= 1 && v <= 5, `${tech.id}: radar dimension ${v}`);
  }
});

test('F2-02 research-grade technology is excluded unless explicitly included', () => {
  const def = availableTechs().map((t) => t.id);
  const optInOnly = ['isac-5g6g', 'gpr', 'thz', 'das-fiber', 'eit', 'uwb-radar', 'event-camera', 'lifi', 'ldv', 'laser-speckle', 'eddy-wall'];
  for (const id of optInOnly) assert.ok(!def.includes(id), `${id} should be opt-in only`);
  for (const id of ['mmwave-fmcw', 'wifi-csi', 'thermal-ir', 'pressure-floor', 'pir', 'door-contact', 'bed-sensor']) {
    assert.ok(def.includes(id), `${id} should be available by default`);
  }
  assert.equal(def.length, 31 - optInOnly.length);
  assert.equal(availableTechs({ includeResearch: true }).length, 31);
});

test('F1-02 wall attenuation rises with frequency and thickness; glass lets light through but not heat', () => {
  for (const material of Object.keys(MATERIALS) as (keyof typeof MATERIALS)[]) {
    let prev = -1;
    for (const f of [0.9, 2.4, 5, 6, 24, 60]) {
      const db = wallAttenuationDb(material, f);
      assert.ok(db >= prev, `${material}: attenuation drops between bands (${db} < ${prev})`);
      prev = db;
    }
    assert.ok(wallAttenuationDb(material, 5, MATERIALS[material].thicknessM * 2) > wallAttenuationDb(material, 5));
  }
  assert.ok(passesMaterial('light', 'glass'));
  assert.ok(!passesMaterial('heat', 'glass'));
  assert.ok(!passesMaterial('light', 'drywall'));
  // Order-of-magnitude sanity at 5 GHz: drywall a few dB, brick around ten, concrete in the tens.
  assert.ok(wallAttenuationDb('drywall', 5) < 5);
  assert.ok(wallAttenuationDb('brick', 5) > 7 && wallAttenuationDb('brick', 5) < 12);
  assert.ok(wallAttenuationDb('concrete', 5) > 15);
  // Between table columns the value is interpolated, not snapped.
  const mid = wallAttenuationDb('brick', 3.5);
  assert.ok(mid > wallAttenuationDb('brick', 2.4) && mid < wallAttenuationDb('brick', 5));
});

test('F1-04 interference only hits sensors it physically can, and fades with distance', () => {
  const rssi = must('rssi'); // 2.4 GHz
  const csi = must('wifi-csi'); // 5 GHz
  const mmwave = must('mmwave-fmcw'); // 60 GHz
  const thermal = must('thermal-ir');
  const oven = source('microwave', 4, 0.9);
  const heater = source('heater', 2.5, 0.5);

  // A 2.45 GHz oven wrecks a 2.4 GHz link, barely touches a 5 GHz one, and never reaches 60 GHz.
  const hit24 = interferenceDb(oven, rssi, 0.5);
  const hit5 = interferenceDb(oven, csi, 0.5);
  const hit60 = interferenceDb(oven, mmwave, 0.5);
  assert.ok(hit24 > 5, `2.4 GHz hit ${hit24}`);
  assert.ok(hit5 < hit24 / 10, `5 GHz hit ${hit5}`);
  assert.ok(hit60 < hit5, `60 GHz hit ${hit60}`);
  assert.equal(interferenceDb(oven, thermal, 0.1), 0);
  // A heater bothers thermal cameras, not radars.
  assert.ok(interferenceDb(heater, thermal, 0.5) > 1);
  assert.equal(interferenceDb(heater, mmwave, 0.5), 0);
  // Beyond the radius there is no effect; farther away is weaker.
  assert.equal(interferenceDb(oven, rssi, 4.5), 0);
  assert.ok(interferenceDb(oven, rssi, 2) < interferenceDb(oven, rssi, 0.5));
  assert.ok(sensitivitiesOf(thermal).includes('heater'));
  assert.ok(!sensitivitiesOf(mmwave).includes('heater'));
  assert.ok(sensitivitiesOf(mmwave).includes('fan'));
});

test('F2-06 economy follows price', () => {
  const ladder = ['door-contact', 'wifi-csi', 'pressure-floor', 'mmwave-fmcw', 'thz'].map((id) => economyOf(must(id)));
  assert.deepEqual(ladder, [5, 4, 3, 2, 1]);
});
