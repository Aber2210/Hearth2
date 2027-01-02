// F15-01 smart-home state reset (WU-163): simulated devices return to level 0, executions, dedupe keys and
// cooldowns clear while rules and the execution sequence stay; owner-only API is audited and persisted.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { SmartHomeSnapshotSchema, type AlertRecord, type SmartDeviceConfig, type SmartRule } from '@hearth/protocol';
import type { AccountConfig } from '../src/auth.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import { createJournal } from '../src/journal.ts';
import { createSmartHomeService } from '../src/smartHome.ts';
import { smartHomeStateFile } from '../src/smartHomeState.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';

const scene = demoScene();
const plan = demoPlan(scene);
const ACCOUNTS: AccountConfig[] = [
  { id: 'owner', role: 'owner', token: 'owner-token' },
  { id: 'care', role: 'caregiver', token: 'care-token' },
  { id: 'guest', role: 'guest', token: 'guest-token' },
];
const AUTH = (token: string): Record<string, string> => ({
  authorization: `Bearer ${token}`,
  'content-type': 'application/json',
});
const ACTOR = { by: 'owner', role: 'owner' };
const CLOCK = '2026-12-22T04:30:00.000Z';

const lightDevice: SmartDeviceConfig = { id: 'living-light', name: '客厅灯', kind: 'light', roomId: 'living' };
const valveDevice: SmartDeviceConfig = { id: 'kitchen-valve', name: '厨房燃气阀', kind: 'gas-valve', roomId: 'kitchen' };
const DEVICES: SmartDeviceConfig[] = [lightDevice, valveDevice];

const lightRule: SmartRule = {
  id: 'fall-light', name: '跌倒开灯', enabled: true,
  trigger: { type: 'fall', minSeverity: 'severe', roomId: 'living' },
  actions: [{ deviceId: 'living-light', command: 'on' }],
  cooldownS: 600,
};
const valveRule: SmartRule = {
  id: 'valve-close', name: '跌倒关气', enabled: true,
  trigger: { type: 'fall', minSeverity: 'severe' },
  actions: [{ deviceId: 'kitchen-valve', command: 'close' }],
};
const alert = (overrides: Partial<AlertRecord> & Pick<AlertRecord, 'id' | 'type' | 'severity' | 'raisedAt'>): AlertRecord => ({
  status: 'open', recurrences: 0, message: '测试告警', evidence: [], modalities: [], suppressed: false, ...overrides,
});
const auditKinds = (journal: ReturnType<typeof createJournal>, kind: string) =>
  journal.read('audit').filter((line) => line.kind === kind);

test('F15-01 smart-home reset clears levels, executions, dedupe and cooldown while keeping rules and execSeq (WU-163)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hearth-f15-01-reset-'));
  const file = smartHomeStateFile(dir);
  const journal = createJournal(join(dir, 'journal'));
  const service = createSmartHomeService({
    journal, now: () => CLOCK, devices: DEVICES, rules: [lightRule, valveRule], stateFile: file,
  });

  const a1 = alert({ id: 'a1', type: 'fall', severity: 'severe', roomId: 'living', raisedAt: 10 });
  const a2 = alert({ id: 'a2', type: 'fall', severity: 'severe', roomId: 'living', raisedAt: 20 });
  assert.equal(service.fire([a1], { drill: false }).length, 2);
  const cooled = service.fire([a2], { drill: false });
  assert.deepEqual(cooled.map((entry) => entry.ruleId), ['valve-close'], 'light rule is still in its cooldown');
  const before = service.snapshot();
  assert.deepEqual(before.executions.map((entry) => entry.id), ['exec-3', 'exec-2', 'exec-1']);
  assert.equal(before.devices.find((device) => device.id === 'living-light')?.level, 100);
  assert.equal(before.devices.find((device) => device.id === 'kitchen-valve')?.level, 0);

  const reset = service.reset(ACTOR);
  assert.equal(reset.at, CLOCK);
  assert.equal(reset.driver, 'virtual');
  assert.deepEqual(reset.rules, [lightRule, valveRule], 'rules are kept by reset');
  assert.deepEqual(reset.executions, [], 'executions are cleared');
  assert.deepEqual(reset.devices, [
    { id: 'living-light', name: '客厅灯', kind: 'light', roomId: 'living', level: 0 },
    { id: 'kitchen-valve', name: '厨房燃气阀', kind: 'gas-valve', roomId: 'kitchen', level: 0 },
  ]);
  for (const device of reset.devices) {
    assert.equal(Object.hasOwn(device, 'lastCommand'), false);
    assert.equal(Object.hasOwn(device, 'updatedAt'), false);
  }
  const audits = auditKinds(journal, 'smarthome.state_reset');
  assert.equal(audits.length, 1);
  assert.deepEqual(audits[0]?.data, { devices: 2, rules: 2, executionsCleared: 3, by: 'owner', role: 'owner' });

  const saved = JSON.parse(readFileSync(file, 'utf8')) as {
    execSeq: number; devices: Record<string, unknown>[]; rules: unknown[]; executions: unknown[];
  };
  assert.equal(saved.execSeq, 3, 'execution sequence is kept so new ids do not collide');
  assert.deepEqual(saved.devices, [{ id: 'living-light', level: 0 }, { id: 'kitchen-valve', level: 0 }]);
  assert.equal(saved.rules.length, 2);
  assert.deepEqual(saved.executions, []);

  const again = service.reset(ACTOR);
  assert.deepEqual(auditKinds(journal, 'smarthome.state_reset')[1]?.data, {
    devices: 2, rules: 2, executionsCleared: 0, by: 'owner', role: 'owner',
  });
  assert.deepEqual(again.devices.map((device) => device.level), [0, 0]);

  const refired = service.fire([a2], { drill: false });
  assert.deepEqual(refired.map((entry) => entry.id), ['exec-4', 'exec-5'], 'dedupe and cooldown memory were cleared');
  assert.deepEqual(refired.map((entry) => entry.ruleId), ['fall-light', 'valve-close']);
  assert.equal(service.snapshot().devices.find((device) => device.id === 'living-light')?.level, 100);
});

test('F15-01 reset API is owner-only, returns the reset snapshot, audits and persists across restart (WU-163)', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'hearth-f15-01-reset-hub-'));
  const options = {
    scene, plan, dataDir, port: 0, clock: false, accounts: ACCOUNTS, purgeEveryMs: 0, notifications: { tickMs: 0 },
  };
  const hub1 = await createHub({ ...options, smartHome: { devices: DEVICES, rules: [valveRule] } });
  try {
    const command = await fetch(`${hub1.url}/api/smarthome/command`, {
      method: 'POST', headers: AUTH('owner-token'), body: JSON.stringify({ deviceId: 'kitchen-valve', command: 'open' }),
    });
    assert.equal(command.status, 200);
    const ingest = await fetch(`${hub1.url}/api/alerts/ingest`, {
      method: 'POST', headers: AUTH('owner-token'),
      body: JSON.stringify({
        events: [{ id: 'evt-reset', type: 'fall', severity: 'severe', phase: 'raised', t: 10, message: '跌倒', evidence: [], modalities: [] }],
      }),
    });
    assert.equal(ingest.status, 200);
    const reopened = await fetch(`${hub1.url}/api/smarthome/command`, {
      method: 'POST', headers: AUTH('owner-token'), body: JSON.stringify({ deviceId: 'kitchen-valve', command: 'open' }),
    });
    assert.equal(reopened.status, 200);
    const before = SmartHomeSnapshotSchema.parse(
      await (await fetch(`${hub1.url}/api/smarthome`, { headers: { authorization: 'Bearer guest-token' } })).json(),
    );
    assert.equal(before.executions.length, 1);
    assert.equal(before.devices.find((device) => device.id === 'kitchen-valve')?.level, 100);
    assert.equal(before.devices.find((device) => device.id === 'living-light')?.lastCommand, undefined);

    const noAuth = await fetch(`${hub1.url}/api/smarthome/reset`, { method: 'POST' });
    assert.equal(noAuth.status, 401);
    for (const token of ['care-token', 'guest-token']) {
      const denied = await fetch(`${hub1.url}/api/smarthome/reset`, {
        method: 'POST', headers: AUTH(token), body: '{}',
      });
      assert.equal(denied.status, 403);
    }
    assert.equal(hub1.journal.read('audit').filter((line) => line.kind === 'smarthome.state_reset').length, 0);

    const resetResponse = await fetch(`${hub1.url}/api/smarthome/reset`, {
      method: 'POST', headers: AUTH('owner-token'), body: '{}',
    });
    assert.equal(resetResponse.status, 200);
    assert.equal(resetResponse.headers.get('content-type'), 'application/json; charset=utf-8');
    const reset = SmartHomeSnapshotSchema.parse(await resetResponse.json());
    assert.deepEqual(reset.devices.map((device) => [device.id, device.level]), [['living-light', 0], ['kitchen-valve', 0]]);
    assert.ok(reset.devices.every((device) => device.lastCommand === undefined && device.updatedAt === undefined));
    assert.deepEqual(reset.executions, []);
    assert.deepEqual(reset.rules, [valveRule]);
    const audits = auditKinds(hub1.journal, 'smarthome.state_reset');
    assert.equal(audits.length, 1);
    assert.deepEqual(audits[0]?.data, {
      devices: 2, rules: 1, executionsCleared: 1, by: 'owner', role: 'owner',
    });
    const readBack = SmartHomeSnapshotSchema.parse(
      await (await fetch(`${hub1.url}/api/smarthome`, { headers: { authorization: 'Bearer guest-token' } })).json(),
    );
    assert.equal(readBack.executions.length, 0);
    assert.deepEqual(readBack.devices.map((device) => device.level), [0, 0]);
  } finally {
    await hub1.close();
  }

  const hub2 = await createHub({ ...options, smartHome: { devices: DEVICES, rules: [valveRule] } });
  try {
    const response = await fetch(`${hub2.url}/api/smarthome`, { headers: { authorization: 'Bearer guest-token' } });
    assert.equal(response.status, 200);
    const after = SmartHomeSnapshotSchema.parse(await response.json());
    assert.deepEqual(after.devices.map((device) => device.level), [0, 0]);
    assert.deepEqual(after.executions, []);
    assert.deepEqual(after.rules, [valveRule]);
    const loaded = auditKinds(hub2.journal, 'smarthome.state_loaded');
    assert.deepEqual(loaded[0]?.data, { devices: 2, rules: 1, executions: 0 });
  } finally {
    await hub2.close();
  }
});
