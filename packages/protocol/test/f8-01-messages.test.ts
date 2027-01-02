// F8-01 状态流：消息往返无误；真实融合结果能上线；残缺或陌生的输入被拒绝而不是抛异常。
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  encode, parseClientMessage, parseHubMessage, PROTOCOL_VERSION, SnapshotSchema, toWireTrack, type HubMessage,
} from '@hearth/protocol';
import { createFusion, type FusionFrame } from '@hearth/fusion';
import { createSimulation } from '@hearth/sim';
import { Plan, type Scene, DRILLS, oneBedroomScene } from '@hearth/spec';

const scene: Scene = oneBedroomScene();
const scenario = DRILLS[0]!.scenario;
/** One radar for the living room: enough to see the fall in the fall drill. */
const plan = Plan.parse({
  schemaVersion: 1, sceneId: scene.id, seed: 0, totalCostCny: 0, overallScore: 0, privacy: { meanIntrusion: 2, violations: [] },
  modalityDiversity: 0, elapsedMs: 0,
  placements: [{ id: 'radar-living', techId: 'mmwave-fmcw', mount: 'wall', pos: [1.35, 6.45], heightM: 2.3, yawDeg: -90, tiltDeg: 40, costCny: 965 }],
  bom: [], requirements: [], warnings: [], coverage: [],
});

/** Play the fall drill through the simulator and the engine; returns what the engine made of each step. */
const frames = () => {
  const sim = createSimulation(scene, plan, scenario, 1, { loop: false });
  const fusion = createFusion(scene, plan);
  const out: FusionFrame[] = [];
  while (!sim.finished) {
    const f = sim.step();
    out.push(fusion.step(f.detections, f.t));
  }
  return out;
};

test('F8-01 every hub message survives the wire', () => {
  const snapshot = { seq: 3, t: 12.5, mode: 'care' as const, drill: { id: 'fall-living-room', seed: 1, elapsedS: 12.5 }, doors: [], tracks: [] };
  const messages: HubMessage[] = [
    { type: 'welcome', version: PROTOCOL_VERSION, snapshot, alerts: [], scene, plan: plan, drills: [] },
    { type: 'state', snapshot },
    { type: 'alerts', alerts: [] },
    { type: 'pong', nonce: 7, t: 1 },
    { type: 'error', code: 'unknown_drill', message: '没有这个演练' },
  ];
  for (const message of messages) {
    const back = parseHubMessage(encode(message));
    assert.equal(back.ok, true);
    assert.deepEqual(back.ok && back.value, message);
  }
});

test('F8-01 what the engine produces goes on the wire unchanged in meaning', () => {
  let states = 0;
  let alerts = 0;
  for (const frame of frames()) {
    const snapshot = { seq: states, t: frame.t, mode: 'care' as const, drill: null, doors: [], tracks: frame.tracks.map(toWireTrack) };
    const parsed = parseHubMessage(encode({ type: 'state', snapshot }));
    assert.equal(parsed.ok, true, `t=${frame.t}`);
    assert.deepEqual(SnapshotSchema.parse(snapshot).tracks.length, frame.tracks.length);
    states++;
    for (const e of frame.anomalies) {
      const back = parseHubMessage(encode({ type: 'alert', alert: {
        id: e.id, type: e.type, severity: e.severity, status: 'open', recurrences: 0, raisedAt: e.t, trackId: e.trackId,
        pos: e.pos, roomId: e.roomId, residentId: e.residentId, message: e.message, evidence: e.evidence,
        modalities: e.modalities, suppressed: false,
      } }));
      assert.equal(back.ok, true);
      alerts++;
    }
  }
  assert.ok(states > 1000 && alerts >= 1, `${states} states, ${alerts} alerts`);
});

test('F8-01 numbers on the wire keep only the precision a person could notice', () => {
  const wire = toWireTrack({
    id: 1, pos: [1.2345678, 2.3456789], vel: [0.123456, -0.987654], speed: 0.4567891, heightM: 0.9876543, posture: 'standing',
    identity: 'unknown', nonHuman: false, residentId: undefined, confidence: 0.87654321, state: 'confirmed', sigmaM: 0.2345678, sensors: ['a'],
    rrBpm: 14.5678, hrBpm: 72.3456, vitalQuality: 0.9876543, inBed: false, roomId: undefined, ageS: 12.34567, downForS: 0,
    lowBreathingForS: 0, fastBreathingForS: 0, strangerForS: 0, stillForS: 3.45678, inBedForS: 0, roomForS: 9.87654,
    lastUprightAgoS: 0.34567, inBedAgoS: 1000000, downSensors: [],
  });
  assert.deepEqual(wire.pos, [1.23, 2.35]);
  assert.deepEqual(wire.vel, [0.12, -0.99]);
  assert.equal(wire.heightM, 0.99);
  assert.equal(wire.rrBpm, 14.6);
  assert.equal(wire.stillForS, 3.5);
  assert.equal(wire.posture, 'standing');
});

test('F8-01 client messages parse, and anything else is refused without throwing', () => {
  assert.deepEqual(parseClientMessage('{"type":"hello","clientId":"phone","version":1}'), { ok: true, value: { type: 'hello', clientId: 'phone', version: 1 } });
  assert.equal(parseClientMessage('{"type":"mode.set","mode":"night"}').ok, true);
  assert.equal(parseClientMessage('{"type":"drill.start","drillId":"apnea-in-bed","seed":3}').ok, true);
  assert.equal(parseClientMessage('{"type":"drill.stop"}').ok, true);
  assert.equal(parseClientMessage('{"type":"alert.ack","alertId":"fall:1","note":"已到场"}').ok, true);
  assert.equal(parseClientMessage('{"type":"mode.set","mode":"holiday"}').ok, false, 'no such mode');
  assert.equal(parseClientMessage('{"type":"reboot"}').ok, false, 'no such message');
  assert.equal(parseClientMessage('not json').ok, false);
  assert.equal(parseClientMessage('[]').ok, false);
  assert.equal(parseHubMessage('{"type":"state","snapshot":{"seq":1}}').ok, false, 'a snapshot with pieces missing');
  const refused = parseClientMessage('{"type":"hello","clientId":"","version":1}');
  assert.equal(refused.ok, false);
  assert.equal(refused.ok === false && refused.error.includes('clientId'), true, 'the reason names the field');
});

test('F8-01 the protocol version is a positive whole number', () => {
  assert.ok(Number.isInteger(PROTOCOL_VERSION) && PROTOCOL_VERSION >= 1);
});
