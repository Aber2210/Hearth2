// F14-01: the rehearsal library ships at least eight valid one-click scripts on the sample home.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_DRILL_ID,
  DRILLS,
  DRILL_EXPECT_ALERTS,
  DRILL_HOME,
  DRILL_SCENE_ID,
  Scenario,
  drillById,
  oneBedroomScene,
} from '@hearth/spec';

test('F14-01 the library holds eight unique, valid drills covering the required situations', () => {
  assert.ok(DRILLS.length >= 8);
  assert.equal(DRILLS.length, 8);
  assert.equal(new Set(DRILLS.map((d) => d.scenario.id)).size, DRILLS.length, 'drill ids are unique');
  assert.equal(DRILL_SCENE_ID, DRILL_HOME);
  assert.equal(DRILL_HOME, oneBedroomScene().id);
  assert.equal(drillById(DEFAULT_DRILL_ID)?.scenario.id, 'fall-living-room');
  assert.equal(drillById('no-such-drill'), undefined);
  for (const { scenario, expectAlert } of DRILLS) {
    const roundTrip = Scenario.parse(JSON.parse(JSON.stringify(scenario)) as unknown);
    assert.deepEqual(roundTrip, scenario, `${scenario.id} survives a JSON round-trip`);
    assert.ok((DRILL_EXPECT_ALERTS as readonly string[]).includes(expectAlert), `${scenario.id}: ${expectAlert}`);
    assert.ok(scenario.actors.length >= 1, `${scenario.id} has someone to play`);
    for (const actor of scenario.actors) {
      const total = actor.segments.reduce((sum, x) => sum + x.durationS, 0);
      assert.ok(total <= scenario.durationS, `${scenario.id}/${actor.id}: ${total} > ${scenario.durationS}`);
    }
  }
  for (const alert of ['fall', 'apnea', 'intrusion', 'in-bed-too-long', 'toilet-timeout', 'night-out-of-bed', 'immobility']) {
    assert.ok(DRILLS.some((d) => d.expectAlert === alert), `missing drill for ${alert}`);
  }
});

test('F14-01 the hour-long drills last past the default thresholds and keep the intended mode and posture', () => {
  const check = (id: string, alert: string, mode: string, minDurationS: number) => {
    const drill = drillById(id);
    assert.ok(drill, id);
    assert.equal(drill.expectAlert, alert);
    assert.equal(drill.scenario.mode, mode);
    assert.ok(drill.scenario.durationS > minDurationS, `${id} lasts ${drill.scenario.durationS} s`);
    return drill.scenario;
  };
  const inBed = check('in-bed-too-long', 'in-bed-too-long', 'care', 3 * 3600);
  assert.equal(inBed.actors[0]?.startPosture, 'lying');
  assert.ok(inBed.actors[0]?.segments.every((s) => s.posture === undefined && s.to === undefined && !s.fall));

  const toilet = check('toilet-timeout-bathroom', 'toilet-timeout', 'care', 20 * 60);
  assert.equal(toilet.actors[0]?.startPosture, 'standing');
  assert.ok(toilet.actors[0]?.segments[0]?.to !== undefined, 'walks to the toilet first');
  assert.equal(toilet.actors[0]?.segments.at(-1)?.posture, 'sitting');
  assert.deepEqual(toilet.events.map((e) => (e.kind === 'opening' ? `${e.openingId}:${e.state}@${e.atS}` : e.kind)), ['door-bathroom:open@0']);

  const night = check('night-out-of-bed', 'night-out-of-bed', 'night', 900);
  assert.equal(night.actors[0]?.startPosture, 'lying');
  assert.ok(night.actors[0]?.segments.some((s) => s.to !== undefined), 'gets out of bed');
  assert.equal(night.actors[0]?.segments.at(-1)?.posture, 'standing');

  const still = check('immobility-living-room', 'immobility', 'care', 4 * 3600);
  assert.equal(still.actors[0]?.startPosture, 'sitting');
  assert.ok(still.actors[0]?.segments.every((s) => s.posture === undefined && s.to === undefined && !s.fall));
});
