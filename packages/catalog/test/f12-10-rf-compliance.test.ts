// F12-10: every radio transmitter in the sensing catalog is flagged as needing a model-approved finished module.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  RADIO_TRANSMITTER_IDS,
  RF_MODULE_POLICY,
  TECHS,
  getTech,
  isRadioTransmitter,
  needsCertifiedRadioModule,
  radioTransmitters,
} from '@hearth/catalog';

const EXPECTED_RADIO = [
  'ble-aoa', 'gpr', 'isac-5g6g', 'microwave-doppler', 'mmwave-fmcw',
  'rfid-backscatter', 'rssi', 'uwb-radar', 'wifi-csi',
];

test('F12-10 every radio-emitting catalog technology is listed and requires a certified finished module', () => {
  assert.deepEqual([...RADIO_TRANSMITTER_IDS].sort(), EXPECTED_RADIO);
  assert.deepEqual(radioTransmitters(TECHS), EXPECTED_RADIO);
  for (const tech of TECHS) {
    const radio = tech.wave === 'radio';
    assert.equal(isRadioTransmitter(tech), radio, tech.id);
    assert.equal(needsCertifiedRadioModule(tech), radio, tech.id);
    if (radio) {
      assert.ok((RADIO_TRANSMITTER_IDS as readonly string[]).includes(tech.id), `${tech.id} registered`);
      assert.ok(tech.freqGHz !== undefined && tech.freqGHz > 0, `${tech.id} has a catalog band`);
    }
  }
  for (const id of ['pressure-floor', 'pir', 'lidar', 'acoustic-sonar', 'eddy-wall']) {
    const tech = getTech(id);
    assert.ok(tech, id);
    assert.equal(isRadioTransmitter(tech), false, `${id} is not a radio emitter`);
    assert.equal(needsCertifiedRadioModule(tech), false, `${id} needs no radio module approval`);
  }
  assert.ok(RF_MODULE_POLICY.includes('型号核准'));
  assert.ok(RF_MODULE_POLICY.includes('成品模块'));
  assert.throws(() => needsCertifiedRadioModule({ id: 'unregistered-radio', wave: 'radio' }), /未登记型号核准要求/);
});
