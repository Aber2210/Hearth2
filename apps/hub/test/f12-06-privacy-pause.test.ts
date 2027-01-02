// F12-06 physical privacy switch: one press pauses monitoring, silences alerts/replay/ingest and locks resume.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { demoPlan, demoScene } from '../src/demo.ts';
import { createPrivacySwitch } from '../src/privacySwitch.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';
import { Client } from './client.ts';

const scene = demoScene();
const plan = demoPlan(scene);
const TOKEN = 'privacy-token';
const headers = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f12-06-'));

const observation = (): Record<string, unknown> => ({
  id: 'fall:obs-privacy', type: 'fall', severity: 'severe', phase: 'raised', t: 100, trackId: 1,
  pos: [2, 2], roomId: 'living', message: '真实观察到的跌倒', evidence: ['外部传感器观察'], modalities: ['rf'],
});

test('F12-06 physical switch pauses immediately, locks resume, blocks ingest/drills and restores the prior mode', async () => {
  const sw = createPrivacySwitch();
  const hub = await createHub({
    scene, plan, dataDir: freshDir(), token: TOKEN, port: 0, clock: false, privacySwitch: sw, purgeEveryMs: 0,
  });
  try {
    const client = await Client.watch(hub.wsUrl, 'watch', { token: TOKEN });
    const mark = client.inbox.length;
    client.send({ type: 'mode.set', mode: 'night' });
    await client.until((m) => m.type === 'state' && m.snapshot.mode === 'night', 5000, mark);

    // One press of the physical switch pauses without any API/WS command; the state stream says so.
    const pausedFrom = client.inbox.length;
    sw.engage();
    const paused = await client.until((m) => m.type === 'state' && m.snapshot.mode === 'privacy', 5000, pausedFrom);
    assert.ok(paused.type === 'state');
    assert.deepEqual(paused.snapshot.tracks, []);
    assert.deepEqual(paused.snapshot.doors, []);
    const pausedAudit = hub.journal.read('audit').filter((line) => line.kind === 'privacy.paused');
    assert.equal(pausedAudit.length, 1);
    assert.equal(pausedAudit[0]?.data.via, 'switch');

    // Held switch: owner WS/API mode changes are refused and monitoring stays paused.
    const refusedFrom = client.inbox.length;
    client.send({ type: 'mode.set', mode: 'care' });
    const refused = await client.until((m) => m.type === 'error' && m.message.includes('物理隐私开关'), 5000, refusedFrom);
    assert.ok(refused.type === 'error');
    const apiLocked = await fetch(`${hub.url}/api/mode`, { method: 'POST', headers, body: JSON.stringify({ mode: 'care' }) });
    assert.equal(apiLocked.status, 409);
    assert.equal(((await apiLocked.json()) as { error: string }).error, 'privacy_locked');
    assert.equal(hub.driver.mode, 'privacy');

    // Drills cannot start during privacy pause (API and WS).
    const drillBlocked = await fetch(`${hub.url}/api/drill`, { method: 'POST', headers, body: JSON.stringify({ drillId: 'fall-living-room' }) });
    assert.equal(drillBlocked.status, 409);
    assert.equal(((await drillBlocked.json()) as { error: string }).error, 'privacy_paused');
    const drillFrom = client.inbox.length;
    client.send({ type: 'drill.start', drillId: 'fall-living-room' });
    const drillRefused = await client.until((m) => m.type === 'error' && m.message.includes('无法启动演练'), 5000, drillFrom);
    assert.ok(drillRefused.type === 'error');

    // Real observations are dropped before the ledger/stream/notifications and audited.
    const ingest = await fetch(`${hub.url}/api/alerts/ingest`, { method: 'POST', headers, body: JSON.stringify({ events: [observation()] }) });
    assert.equal(ingest.status, 200);
    const ingested = await ingest.json() as { changed: number; alerts: unknown[] };
    assert.equal(ingested.changed, 0);
    assert.deepEqual(ingested.alerts, []);
    assert.equal(hub.alerts.list().length, 0);
    assert.equal(hub.journal.alerts().length, 0);
    assert.ok(hub.journal.read('audit').some((line) => line.kind === 'privacy.ingest_blocked' && line.data.count === 1));

    // Releasing the switch resumes the mode that was active before the pause.
    const resumedFrom = client.inbox.length;
    sw.release();
    const resumed = await client.until((m) => m.type === 'state' && m.snapshot.mode === 'night', 5000, resumedFrom);
    assert.ok(resumed.type === 'state');
    assert.deepEqual(resumed.snapshot.tracks, []);
    const resumedAudit = hub.journal.read('audit').filter((line) => line.kind === 'privacy.resumed');
    assert.equal(resumedAudit.length, 1);
    assert.equal(resumedAudit[0]?.data.via, 'switch');
    assert.equal(resumedAudit[0]?.data.mode, 'night');

    // Mode API accepts only selectable modes and explains all of them.
    const bad = await fetch(`${hub.url}/api/mode`, { method: 'POST', headers, body: JSON.stringify({ mode: 'holiday' }) });
    assert.equal(bad.status, 400);
    assert.match(((await bad.json()) as { message: string }).message, /privacy/);
    const drillMode = await fetch(`${hub.url}/api/mode`, { method: 'POST', headers, body: JSON.stringify({ mode: 'drill' }) });
    assert.equal(drillMode.status, 400);

    // Owner-driven privacy pause is not released by the physical switch; the owner's next mode.set resumes it.
    const ownerFrom = client.inbox.length;
    client.send({ type: 'mode.set', mode: 'privacy' });
    await client.until((m) => m.type === 'state' && m.snapshot.mode === 'privacy', 5000, ownerFrom);
    sw.engage();
    sw.release();
    assert.equal(hub.driver.mode, 'privacy');
    assert.equal(hub.journal.read('audit').filter((line) => line.kind === 'privacy.resumed').length, 1);
    const awayFrom = client.inbox.length;
    client.send({ type: 'mode.set', mode: 'away' });
    await client.until((m) => m.type === 'state' && m.snapshot.mode === 'away', 5000, awayFrom);
    const resumedTwo = hub.journal.read('audit').filter((line) => line.kind === 'privacy.resumed');
    assert.equal(resumedTwo.length, 2);
    assert.equal(resumedTwo[1]?.data.via, 'ws');
    assert.equal(resumedTwo[1]?.data.mode, 'away');
    client.drop();
  } finally {
    await hub.close();
  }
});

test('F12-06 entering privacy ends the drill, closes open alerts, stops replay recording and allows drills after resume', async () => {
  const sw = createPrivacySwitch();
  const hub = await createHub({
    scene, plan, dataDir: freshDir(), token: TOKEN, port: 0, clock: false, privacySwitch: sw, purgeEveryMs: 0,
  });
  try {
    const client = await Client.watch(hub.wsUrl, 'privacy-drill', { token: TOKEN });
    const startedFrom = client.inbox.length;
    client.send({ type: 'drill.start', drillId: 'fall-living-room', seed: 1 });
    await client.until((m) => m.type === 'state' && m.snapshot.drill?.id === 'fall-living-room', 5000, startedFrom);
    hub.tick(330);
    const alertMsg = await client.until((m) => m.type === 'alert' && m.alert.type === 'fall' && m.alert.status === 'open');
    assert.ok(alertMsg.type === 'alert');
    const alertId = alertMsg.alert.id;
    const recorded = hub.replay.runs();
    assert.equal(recorded.length, 1);
    assert.ok((recorded[0]?.frames ?? 0) > 0);

    const pausedFrom = client.inbox.length;
    sw.engage();
    const paused = await client.until((m) => m.type === 'state' && m.snapshot.mode === 'privacy', 5000, pausedFrom);
    assert.ok(paused.type === 'state');
    assert.equal(paused.snapshot.drill, null);
    assert.deepEqual(paused.snapshot.tracks, []);
    const closed = hub.alerts.get(alertId);
    assert.equal(closed?.status, 'closed');
    assert.match(closed?.message ?? '', /隐私暂停/);
    assert.equal(hub.driver.drill, undefined);

    // Replay frames stop while paused and nothing new is recorded by further ticks.
    const framesBefore = hub.replay.runs().reduce((sum, run) => sum + run.frames, 0);
    hub.tick(20);
    assert.equal(hub.replay.runs().reduce((sum, run) => sum + run.frames, 0), framesBefore);
    assert.equal(hub.replay.runId, undefined);

    // Release resumes the drill's pre-pause mode (care) and a fresh drill can start and record again.
    const resumedFrom = client.inbox.length;
    sw.release();
    const resumed = await client.until((m) => m.type === 'state' && m.snapshot.mode === 'care', 5000, resumedFrom);
    assert.ok(resumed.type === 'state');
    assert.deepEqual(resumed.snapshot.tracks, []);
    client.send({ type: 'drill.start', drillId: 'fall-living-room', seed: 2 });
    await client.until((m) => m.type === 'state' && m.snapshot.drill?.id === 'fall-living-room', 5000, resumedFrom);
    hub.tick(5);
    assert.ok(hub.replay.runs().length >= 2);
    client.drop();
  } finally {
    await hub.close();
  }
});
