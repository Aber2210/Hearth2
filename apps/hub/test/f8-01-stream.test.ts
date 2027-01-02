// F8-01 状态流、F8-04 访问、F8-05 多观看者、F8-07 审计、F9-03 断点续传：真 WebSocket，手拨时钟。
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { demoPlan, demoScene } from '../src/demo.ts';
import { type Hub } from '../src/server.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';
import type { HubMessage } from '@hearth/protocol';
import { Client } from './client.ts';

const TOKEN = 'pair-with-me';
const scene = demoScene();
const plan = demoPlan(scene);
let dataDir = '';
let hub: Hub;

before(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'hearth-hub-'));
  hub = await createHub({ scene, plan, dataDir, token: TOKEN, port: 0, clock: false });
});
after(async () => {
  await hub.close();
});

test('F8-04 a viewer without the pairing token is refused', async () => {
  const client = await Client.open(hub.wsUrl);
  client.send({ type: 'hello', clientId: 'stranger', version: 1, token: 'guess' });
  const answer = await client.until((m) => m.type === 'error');
  assert.equal(answer.type === 'error' && answer.code, 'unauthorized');
  assert.equal(await client.closed, 4001);
});

test('F8-04 a viewer speaking another protocol version is refused, and told which one the hub speaks', async () => {
  const client = await Client.open(hub.wsUrl);
  client.send({ type: 'hello', clientId: 'old-app', version: 99, token: TOKEN });
  const answer = await client.until((m) => m.type === 'error');
  assert.equal(answer.type === 'error' && answer.code, 'version_mismatch');
  assert.equal(await client.closed, 4000);
});

test('F8-01 a welcomed viewer is told everything: the home, the plan, the drills, the moment', async () => {
  const client = await Client.watch(hub.wsUrl, 'first-watch', { token: TOKEN });
  const welcome = client.inbox[0];
  assert.equal(welcome?.type, 'welcome');
  if (welcome?.type !== 'welcome') return;
  assert.equal(welcome.version, 1);
  assert.equal(welcome.scene.id, scene.id);
  assert.ok(welcome.plan.placements.length >= 5, 'the planner laid out the home');
  assert.deepEqual(welcome.drills.map((d) => d.id).sort(), [
    'apnea-in-bed', 'fall-living-room', 'immobility-living-room', 'in-bed-too-long',
    'intrusion-while-away', 'night-out-of-bed', 'toilet-timeout-bathroom', 'two-people-crossing',
  ]);
  assert.ok(welcome.snapshot.seq >= 0);
  assert.deepEqual(welcome.alerts, []);
  client.drop();
});

test('F8-01 over the stream: start a drill, watch it, acknowledge the alert, change the mode, stop', async () => {
  const client = await Client.watch(hub.wsUrl, 'watch', { token: TOKEN });
  client.send({ type: 'drill.start', drillId: 'fall-living-room', seed: 1 });
  const started = (await client.until((m) => m.type === 'state' && m.snapshot.drill?.id === 'fall-living-room'));
  assert.ok(started.type === 'state' && started.snapshot.t === 0);

  hub.tick(330);
  const alert = await client.until((m) => m.type === 'alert' && m.alert.type === 'fall' && m.alert.status === 'open');
  assert.ok(alert.type === 'alert' && alert.alert.severity === 'severe');
  assert.ok(alert.type === 'alert' && alert.alert.message.includes('跌倒'));
  const state = await client.until((m) => m.type === 'state' && m.snapshot.t >= 33);
  assert.ok(state.type === 'state');
  assert.ok(state.snapshot.tracks.length >= 1, 'someone is on the map');
  assert.ok(state.snapshot.tracks.some((x) => x.heightM < 0.4), 'and on the floor');
  const listed = await client.until((m) => m.type === 'alerts');
  assert.ok(listed.type === 'alerts' && listed.alerts.some((a) => a.id.startsWith('fall:') && a.status === 'open'));

  client.send({ type: 'alert.ack', alertId: alert.type === 'alert' ? alert.alert.id : '', note: '已打电话确认' });
  const acknowledged = await client.until((m) => m.type === 'alert' && m.alert.status === 'acknowledged');
  assert.ok(acknowledged.type === 'alert');
  assert.equal(acknowledged.alert.acknowledgedBy, 'watch');
  assert.equal(acknowledged.alert.note, '已打电话确认');

  client.send({ type: 'mode.set', mode: 'night' });
  const night = await client.until((m) => m.type === 'state' && m.snapshot.mode === 'night');
  assert.ok(night.type === 'state');
  const seqs = client.inbox.filter((m) => m.type === 'state').map((m) => (m.type === 'state' ? m.snapshot.seq : 0));
  assert.deepEqual(seqs, [...new Set(seqs)], 'sequence numbers only ever move forward');

  client.send({ type: 'drill.stop' });
  const stopped = (await client.until((m) => m.type === 'state' && m.snapshot.drill === null && m.snapshot.seq > (night.type === 'state' ? night.snapshot.seq : 0)));
  assert.ok(stopped.type === 'state' && stopped.snapshot.tracks.length === 0);
  const closed = await client.until((m) => m.type === 'alerts' && m.alerts.length > 0 && m.alerts.every((a) => a.status === 'closed'));
  assert.ok(closed.type === 'alerts');
  assert.deepEqual(client.errors, []);
  client.drop();
});

/** Send something and return the one message the hub answered it with. */
const answered = async (client: Client, send: () => void): Promise<HubMessage> => {
  const mark = client.inbox.length;
  send();
  return client.until(() => true, 5000, mark);
};
const codeOf = (message: HubMessage): string | undefined => (message.type === 'error' ? message.code : undefined);

test('F8-01 what cannot be done is refused with a reason, and a ping is answered', async () => {
  const client = await Client.watch(hub.wsUrl, 'nitpicker', { token: TOKEN });
  const before = client.inbox.length;
  const refused = await answered(client, () => client.send({ type: 'drill.start', drillId: 'no-such-drill' }));
  assert.equal(codeOf(refused), 'refused');
  assert.ok(refused.type === 'error' && refused.message.includes('no-such-drill'));
  assert.equal(codeOf(await answered(client, () => client.send({ type: 'alert.ack', alertId: 'fall:99' }))), 'refused');
  const pong = await answered(client, () => client.send({ type: 'ping', nonce: 42 }));
  assert.equal(pong.type === 'pong' && pong.nonce, 42);
  assert.equal(codeOf(await answered(client, () => client.sendRaw('{"type":"reboot"}'))), 'bad_message');
  assert.equal(client.inbox.length, before + 4, 'each command drew exactly one answer');
  client.drop();
});

test('F7-04 when a looping drill begins again, what it left open is closed, saying so', async () => {
  const client = await Client.watch(hub.wsUrl, 'looper', { token: TOKEN });
  hub.startDrill('fall-living-room', 1);
  hub.tick(330);
  const raised = hub.alerts.list().find((a) => a.id.startsWith('fall:'));
  assert.ok(raised, 'a fall is on record');
  assert.notEqual(raised.status, 'closed');
  // The script runs 130 seconds; past that it starts over.
  hub.tick(980);
  const closed = hub.alerts.get(raised.id);
  assert.equal(closed?.status, 'closed');
  assert.ok(closed?.message.endsWith('（演练重新开始）'));
  const told = (m: HubMessage): boolean => m.type === 'alerts' && m.alerts.some((a) => a.id === raised.id && a.status === 'closed');
  assert.ok(told(await client.until(told)), 'the viewer is told how the round ended');
  // She falls 31 seconds into the script, so a little later she has fallen again.
  const before = client.inbox.length;
  hub.tick(330);
  const fallIsOpen = (m: HubMessage): boolean => m.type === 'alerts' && m.alerts.some((a) => a.status === 'open');
  const again = await client.until(fallIsOpen, 5000, before);
  assert.ok(fallIsOpen(again), 'the viewer is told the fall is open again');
  assert.ok(again.type === 'alerts' && again.alerts.find((a) => a.id === raised.id)?.message.endsWith('（演练重新开始）'), 'and the last round stays closed');
  const open = hub.alerts.list().filter((a) => a.id.startsWith('fall:') && a.status === 'open');
  assert.equal(open.length, 1, 'one fall is open, not two');
  assert.notEqual(open[0]?.id, raised.id, 'and it is a new alert, the old one staying on record');
  hub.stopDrill();
  client.drop();
});

test('F8-05 five viewers at once all see the same stream', async () => {
  const watchers: Client[] = [];
  for (let i = 0; i < 5; i++) watchers.push(await Client.watch(hub.wsUrl, `viewer-${i}`, { token: TOKEN }));
  assert.ok(hub.viewers() >= 5, `${hub.viewers()} viewers`);
  hub.startDrill('apnea-in-bed', 1);
  hub.tick(30);
  const lasts = [];
  for (const w of watchers) {
    const state = await w.until((m) => m.type === 'state' && m.snapshot.t >= 3);
    assert.ok(state.type === 'state');
    lasts.push(state.snapshot.seq);
  }
  assert.equal(new Set(lasts).size, 1, 'every viewer ends on the same snapshot');
  for (const w of watchers) w.drop();
  hub.stopDrill();
});

test('F8-01 with two people at home the stream stays within 50 kbps', async () => {
  const client = await Client.watch(hub.wsUrl, 'meter', { token: TOKEN });
  // The welcome carries the home and the plan once; the stream is what comes after it.
  const before = client.bytes;
  hub.startDrill('two-people-crossing', 5);
  hub.tick(600);
  const end = await client.until((m) => m.type === 'state' && m.snapshot.t >= 60);
  assert.ok(end.type === 'state' && end.snapshot.tracks.length === 2, 'two people on the map');
  const bits = (client.bytes - before) * 8;
  assert.ok(bits / 60 <= 50_000, `${(bits / 60 / 1000).toFixed(1)} kbps`);
  hub.stopDrill();
  client.drop();
});

test('F8-04 the local API answers the same questions', async () => {
  const call = (path: string, init: RequestInit = {}, token: string | undefined = TOKEN): Promise<Response> =>
    fetch(`${hub.url}${path}`, { ...init, headers: { 'content-type': 'application/json', ...(token === undefined ? {} : { authorization: `Bearer ${token}` }) } });
  const health = (await (await call('/api/health')).json()) as { ok: boolean; drill: unknown };
  assert.equal(health.ok, true);
  assert.equal((await fetch(`${hub.url}/api/alerts`)).status, 401, 'the API wants the token too');
  assert.equal(((await (await call('/api/scene')).json()) as { id: string }).id, scene.id);
  assert.ok(Array.isArray(await (await call('/api/alerts')).json()));

  const started = await call('/api/drill', { method: 'POST', body: JSON.stringify({ drillId: 'apnea-in-bed', seed: 2 }) });
  assert.equal(started.status, 200);
  assert.equal((await call('/api/drill', { method: 'POST', body: JSON.stringify({ drillId: 'nope' }) })).status, 404);
  assert.equal((await call('/api/drill', { method: 'POST', body: JSON.stringify({ drillId: 'apnea-in-bed', seed: 0 }) })).status, 400);
  assert.equal((await call('/api/mode', { method: 'POST', body: JSON.stringify({ mode: 'holiday' }) })).status, 400);
  assert.equal((await call('/api/alerts/nope/ack', { method: 'POST', body: '{}' })).status, 404);
  assert.equal((await call('/api/nothing')).status, 404);

  hub.tick(600);
  const open = (await (await call('/api/alerts')).json()) as { id: string; status: string }[];
  const apnea = open.find((a) => a.id.startsWith('apnea:'));
  assert.ok(apnea, 'the apnea alert is on record');
  const ack = await call(`/api/alerts/${encodeURIComponent(apnea.id)}/ack`, { method: 'POST', body: JSON.stringify({ by: 'daughter' }) });
  assert.equal(ack.status, 200);
  assert.equal(((await ack.json()) as { alert: { acknowledgedBy: string } }).alert.acknowledgedBy, 'daughter');
  assert.equal((await call('/api/drill/stop', { method: 'POST' })).status, 200);
});

test('F8-07 / F9-03 the journal records who did what and every alert, and comes back after a restart', async () => {
  const audit = hub.journal.read('audit');
  assert.ok(audit.some((l) => l.kind === 'viewer.connected'));
  assert.ok(audit.some((l) => l.kind === 'viewer.refused'));
  assert.ok(audit.some((l) => l.kind === 'command'));
  assert.equal(hub.journal.verify('audit'), true);
  assert.equal(hub.journal.verify('alerts'), true);
  assert.ok(hub.journal.alerts().some((a) => a.id.startsWith('fall:')));

  // Leave an alert open, stop the hub, start it again: the alert is still on record, and closed with a reason.
  hub.startDrill('fall-living-room', 1);
  hub.tick(330);
  const open = hub.alerts.list().filter((a) => a.status !== 'closed');
  assert.ok(open.length >= 1, 'a fall is open when the hub goes down');
  await hub.close();
  // A fresh port: HTTP keep-alive sockets from the old hub are pooled by origin on the client side.
  hub = await createHub({ scene, plan, dataDir, token: TOKEN, port: 0, clock: false });
  const client = await Client.watch(hub.wsUrl, 'after-restart', { token: TOKEN });
  const welcome = client.inbox[0];
  assert.ok(welcome?.type === 'welcome');
  if (welcome.type !== 'welcome') return;
  const carried = welcome.alerts.filter((a) => open.some((o) => o.id === a.id));
  assert.equal(carried.length, open.length);
  assert.ok(carried.every((a) => a.status === 'closed' && a.message.endsWith('（网关重启时未结束）')));
  client.drop();
});

test('F12-04 a line removed or rewritten in the journal breaks the chain', () => {
  const path = join(dataDir, 'alerts.jsonl');
  const original = readFileSync(path, 'utf8');
  const lines = original.trim().split('\n');
  assert.ok(lines.length >= 3);
  const target = lines.findIndex((line) => line.includes('"severity":"severe"'));
  assert.ok(target >= 0, 'some alert on record was severe');
  const edited = lines.map((line, at) => (at === target ? line.replace('"severity":"severe"', '"severity":"info"') : line));
  assert.notDeepEqual(edited, lines, 'one line is rewritten');
  writeFileSync(path, edited.join('\n') + '\n');
  assert.equal(hub.journal.verify('alerts'), false);
  writeFileSync(path, lines.slice(1).join('\n') + '\n');
  assert.equal(hub.journal.verify('alerts'), false, 'the first line removed');
  writeFileSync(path, original);
  assert.equal(hub.journal.verify('alerts'), true);
});
