// F7-06 / R1-C-03 (WU-285, ADR-035): alert records carry a privacy-preserving structured scene snapshot
// (positions/postures only, <=16 tracks) and vital trend series (respiration/heart rate, <=60 points each).
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { AnomalyEvent } from '@hearth/fusion';
import {
  AlertRecordSchema, AlertSnapshotSchema, TrackViewSchema, VitalTrendSeriesSchema,
} from '@hearth/protocol';
import { Identity } from '@hearth/spec';
import { createHubAlertContext } from '../src/alerts.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';

const track = (id: number, over: Record<string, unknown> = {}) => TrackViewSchema.parse({
  id, pos: [1.2, 3.4], vel: [0, 0], speed: 0, heightM: 1.6, posture: 'lying',
  identity: Identity.options[0], confidence: 0.9, state: 'confirmed', sigmaM: 0.2,
  sensors: ['mmwave-fmcw'], vitalQuality: 0.8, inBed: true, roomId: 'bedroom',
  ageS: 10, downForS: 0, lowBreathingForS: 0, fastBreathingForS: 0, strangerForS: 0,
  stillForS: 0, inBedForS: 30, roomForS: 30, lastUprightAgoS: 0, inBedAgoS: 0, downSensors: [],
  rrBpm: 16, hrBpm: 72,
  ...over,
});

const event = (phase: AnomalyEvent['phase'], over: Partial<AnomalyEvent> = {}): AnomalyEvent => ({
  id: 'fall:7', type: 'fall', severity: 'severe', phase, t: 10, trackId: 7, pos: [1.2, 3.4], roomId: 'bedroom',
  message: '疑似跌倒', evidence: ['毫米波'], modalities: ['rf'],
  ...(phase === 'cleared' ? {} : { advice: '先呼叫对方确认意识，不要直接扶起' }),
  ...over,
});

test('F7-06 raised alerts attach schema-valid snapshot and bounded vital trends, cleared keeps them', () => {
  let clockMs = Date.parse('2027-01-02T00:00:00.000Z');
  const ctx = createHubAlertContext(() => new Date(clockMs).toISOString());

  // 80 samples spaced 5 s apart (t = 0..395 s, all inside the 600 s window): ring buffer keeps the newest 60.
  for (let i = 0; i < 80; i += 1) {
    ctx.sample(i * 5, [track(7, { rrBpm: 16 + (i % 5), hrBpm: 72 + (i % 4) })]);
  }
  clockMs += 5_000;
  const raised = ctx.alerts.apply([event('raised')]);
  assert.equal(raised.length, 1);
  const record = raised[0];
  assert.ok(record !== undefined);
  const parsed = AlertRecordSchema.parse(record);
  const snap = AlertSnapshotSchema.parse(parsed.snapshot);
  assert.equal(snap.takenAt, new Date(clockMs).toISOString());
  assert.equal(snap.tracks.length, 1);
  assert.deepEqual(snap.tracks[0], { trackId: 7, roomId: 'bedroom', x: 1.2, y: 3.4, posture: 'lying', inBed: true });

  const trends = (parsed.vitalTrend ?? []).map((s) => VitalTrendSeriesSchema.parse(s));
  assert.equal(trends.length, 2);
  const rr = trends.find((s) => s.metric === 'rrBpm');
  const hr = trends.find((s) => s.metric === 'hrBpm');
  assert.equal(rr?.points.length, 60, '呼吸序列环形缓冲最多保留 60 点');
  assert.equal(hr?.points.length, 60, '心率序列环形缓冲最多保留 60 点');
  assert.equal(rr?.points[0]?.t, 100, '只保留最近 60 点（第 20 个采样 t=100 起）');
  assert.equal(rr?.points.at(-1)?.t, 395);
  assert.equal(rr?.points.at(-1)?.value, 16 + (79 % 5));

  // Cleared events do not overwrite snapshot/vitalTrend; advice drops per F7-06 while snapshot persists on record.
  const cleared = ctx.alerts.apply([event('cleared', { t: 15 })])[0];
  assert.equal(cleared?.status, 'closed');
  assert.equal(cleared?.advice, undefined);
  assert.deepEqual(cleared?.snapshot, parsed.snapshot, '解除后记录保留告警时快照供回溯');
  assert.deepEqual(cleared?.vitalTrend, parsed.vitalTrend);
});

test('F7-06 snapshot tracks cap at 16 and unassociated alerts get empty vitalTrend', () => {
  const ctx = createHubAlertContext(() => '2027-01-02T00:00:00.000Z');
  const many = Array.from({ length: 20 }, (_, i) => track(100 + i, { roomId: undefined }));
  ctx.sample(1, many);
  const noTrack = ctx.alerts.apply([event('raised', { id: 'no-track', trackId: undefined, pos: undefined })])[0];
  assert.ok(noTrack !== undefined);
  assert.equal(noTrack.snapshot?.tracks.length, 16, '快照最多记录 16 个目标');
  assert.deepEqual(noTrack.vitalTrend, [], '无关联 trackId 时 vitalTrend 为空数组');
  AlertRecordSchema.parse(noTrack);

  // Records persisted before WU-285 without snapshot/vitalTrend still pass protocol validation.
  const legacy = AlertRecordSchema.parse(noTrack);
  delete legacy.snapshot;
  delete legacy.vitalTrend;
  assert.equal(AlertRecordSchema.safeParse(legacy).success, true, '旧告警记录无新可选字段仍可校验通过');
});

test('F7-06 live hub drill produces alerts with snapshot/vitalTrend over HTTP and documents them in OpenAPI', async () => {
  const scene = demoScene();
  const plan = demoPlan(scene);
  const hub = await createHub({
    scene, plan, dataDir: mkdtempSync(join(tmpdir(), 'hearth-f7-06-hub-')), port: 0, clock: false,
    token: 'ctx-token', purgeEveryMs: 0,
  });
  try {
    assert.equal(hub.startDrill('fall-living-room', 1), true);
    hub.tick(330);
    const headers = { authorization: 'Bearer ctx-token' };
    const listed = await fetch(`${hub.url}/api/alerts`, { headers });
    assert.equal(listed.status, 200);
    const body = await listed.json() as unknown;
    const records = AlertRecordSchema.array().parse(body);
    const fall = records.find((r) => r.type === 'fall');
    assert.ok(fall !== undefined, 'fall-living-room 演练在 33 s 内产生跌倒告警');
    assert.ok(fall.snapshot !== undefined, '网关跌倒告警记录包含场景快照');
    AlertSnapshotSchema.parse(fall.snapshot);
    assert.ok(Array.isArray(fall.vitalTrend), '网关告警记录包含 vitalTrend 数组字段');
    assert.ok(fall.vitalTrend.every((s) => s.points.length <= 60));
    assert.ok(records.every((r) => (r.vitalTrend ?? []).length <= 2));

    type PropNode = { maxItems?: number; items?: PropNode; properties?: Record<string, PropNode> };
    const doc = await fetch(`${hub.url}/api/openapi.json`, { headers }).then((r) => r.json()) as {
      components: { schemas: Record<string, { properties?: Record<string, PropNode> }> };
    };
    const props = doc.components.schemas.AlertRecord?.properties;
    assert.ok(props?.snapshot !== undefined, 'OpenAPI AlertRecord 声明 snapshot');
    assert.ok(props?.vitalTrend !== undefined, 'OpenAPI AlertRecord 声明 vitalTrend');
    assert.equal(props?.snapshot?.properties?.tracks?.maxItems, 16);
    assert.equal(props?.vitalTrend?.items?.properties?.points?.maxItems, 60);
  } finally {
    await hub.close();
  }
});
