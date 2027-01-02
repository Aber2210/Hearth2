// F15-01 smart-home persistence follow-up (WU-154): device states, effective rules, recent executions and the
// execution counter survive restarts via dataDir/smart-home-state.json. Corrupt files fall back to config and
// write failures never block commands or alert linkage.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { SmartHomeSnapshotSchema, type AlertRecord, type SmartDeviceConfig, type SmartExecution, type SmartRule } from '@hearth/protocol';
import type { AccountConfig } from '../src/auth.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import { createJournal } from '../src/journal.ts';
import { createSmartHomeService } from '../src/smartHome.ts';
import { loadSmartHomeConfig, describeSmartHome } from '../src/smartHomeConfig.ts';
import { SMART_HOME_STATE_FILE, loadSmartHomeState, smartHomeStateFile } from '../src/smartHomeState.ts';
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
const CLOCK = '2026-12-22T03:00:00.000Z';

const lightDevice: SmartDeviceConfig = { id: 'living-light', name: '客厅灯', kind: 'light', roomId: 'living' };
const valveDevice: SmartDeviceConfig = { id: 'kitchen-valve', name: '厨房燃气阀', kind: 'gas-valve', roomId: 'kitchen' };
const curtainDevice: SmartDeviceConfig = { id: 'bedroom-curtain', name: '卧室窗帘', kind: 'curtain', roomId: 'bedroom' };
const DEVICES: SmartDeviceConfig[] = [lightDevice, valveDevice, curtainDevice];

const lightRule: SmartRule = {
  id: 'fall-light', name: '跌倒开灯', enabled: true,
  trigger: { type: 'fall', minSeverity: 'severe', roomId: 'living' },
  actions: [{ deviceId: 'living-light', command: 'on' }],
};
const valveRule: SmartRule = {
  id: 'valve-close', name: '跌倒关气', enabled: true,
  trigger: { type: 'fall', minSeverity: 'severe' },
  actions: [{ deviceId: 'kitchen-valve', command: 'close' }],
};
const alert = (overrides: Partial<AlertRecord> & Pick<AlertRecord, 'id' | 'type' | 'severity' | 'raisedAt'>): AlertRecord => ({
  status: 'open', recurrences: 0, message: '测试告警', evidence: [], modalities: [], suppressed: false, ...overrides,
});
const readJson = (file: string): Record<string, unknown> => JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
const auditKinds = (journal: ReturnType<typeof createJournal>, kind: string) =>
  journal.read('audit').filter((line) => line.kind === kind);

test('F15-01 smart-home state file round-trips device states, effective rules, executions and execSeq (WU-154)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hearth-f15-01-persist-'));
  assert.equal(SMART_HOME_STATE_FILE, 'smart-home-state.json');
  assert.equal(smartHomeStateFile(dir), join(dir, 'smart-home-state.json'));
  const file = smartHomeStateFile(dir);
  const journal = createJournal(join(dir, 'journal-1'));
  const first = createSmartHomeService({ journal, now: () => CLOCK, devices: DEVICES, rules: [lightRule], stateFile: file });

  first.command('kitchen-valve', 'open', ACTOR);
  first.command('living-light', 'on', ACTOR);
  const fired = first.fire([alert({ id: 'a1', type: 'fall', severity: 'severe', roomId: 'living', raisedAt: 10 })], { drill: false });
  assert.equal(fired.length, 1);
  assert.equal(fired[0]?.id, 'exec-1');
  first.setRules({ rules: [valveRule] }, ACTOR);
  assert.ok(existsSync(file), 'state file is written by commands, firings and rule replacement');
  const saved = readJson(file);
  assert.equal(saved.version, 1);
  assert.equal(saved.savedAt, CLOCK);
  assert.equal(saved.execSeq, 1);
  assert.deepEqual(saved.rules, [valveRule]);
  assert.deepEqual(saved.executions, fired);
  assert.deepEqual(saved.devices, [
    { id: 'living-light', level: 100, lastCommand: 'on', updatedAt: CLOCK },
    { id: 'kitchen-valve', level: 100, lastCommand: 'open', updatedAt: CLOCK },
    { id: 'bedroom-curtain', level: 0 },
  ]);

  // Restart with the original config rules: the saved effective rules and states win.
  const journal2 = createJournal(join(dir, 'journal-2'));
  const second = createSmartHomeService({ journal: journal2, now: () => CLOCK, devices: DEVICES, rules: [lightRule], stateFile: file });
  const restored = second.snapshot();
  assert.equal(restored.rules.length, 1);
  assert.equal(restored.rules[0]?.id, 'valve-close');
  assert.deepEqual(restored.executions.map((entry) => entry.id), ['exec-1']);
  assert.equal(restored.devices.find((device) => device.id === 'living-light')?.level, 100);
  assert.equal(restored.devices.find((device) => device.id === 'living-light')?.lastCommand, 'on');
  assert.equal(restored.devices.find((device) => device.id === 'kitchen-valve')?.level, 100);
  assert.equal(restored.devices.find((device) => device.id === 'kitchen-valve')?.lastCommand, 'open');
  assert.equal(restored.devices.find((device) => device.id === 'bedroom-curtain')?.level, 0);
  const loadedAudit = auditKinds(journal2, 'smarthome.state_loaded');
  assert.equal(loadedAudit.length, 1);
  assert.deepEqual(loadedAudit[0]?.data, { devices: 3, rules: 1, executions: 1 });
  assert.equal(auditKinds(journal2, 'smarthome.state_corrupt').length, 0);

  // execSeq continues after restart, and the new execution is persisted without resurrecting old rules.
  const next = second.fire([alert({ id: 'a2', type: 'fall', severity: 'severe', roomId: 'living', raisedAt: 20 })], { drill: false });
  assert.equal(next.length, 1);
  assert.equal(next[0]?.id, 'exec-2');
  assert.equal(next[0]?.ruleId, 'valve-close');
  assert.equal(next[0]?.detail, '关闭：level 100 → 0');
  assert.equal(second.snapshot().devices.find((device) => device.id === 'living-light')?.level, 100, 'old config rule is not active');
  assert.equal(second.snapshot().devices.find((device) => device.id === 'kitchen-valve')?.level, 0);
  const resaved = readJson(file);
  assert.equal(resaved.execSeq, 2);
  assert.deepEqual((resaved.executions as { id: string }[]).map((entry) => entry.id), ['exec-2', 'exec-1']);
  assert.equal((resaved.devices as { id: string; level: number }[]).find((device) => device.id === 'kitchen-valve')?.level, 0);
  assert.equal(auditKinds(journal2, 'smarthome.state_write_failed').length, 0);
});

test('F15-01 smart-home state rejects corrupt files, ignores removed devices and survives write failures (WU-154)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hearth-f15-01-persist-bad-'));
  const file = smartHomeStateFile(dir);
  const fallback = { devices: 3, rules: [lightRule], executions: [] as SmartExecution[] };
  const corruptReason = (content: string): string => {
    writeFileSync(file, content);
    const journal = createJournal(join(dir, `journal-${Math.random().toString(36).slice(2)}`));
    const service = createSmartHomeService({ journal, now: () => CLOCK, devices: DEVICES, rules: [lightRule], stateFile: file });
    const snapshot = service.snapshot();
    assert.deepEqual(snapshot.devices.map((device) => device.level), [0, 0, 0], 'corrupt state resets all levels');
    assert.deepEqual(snapshot.rules, fallback.rules);
    assert.deepEqual(snapshot.executions, []);
    const audit = auditKinds(journal, 'smarthome.state_corrupt');
    assert.equal(audit.length, 1);
    assert.equal(auditKinds(journal, 'smarthome.state_loaded').length, 0);
    return String(audit[0]?.data.reason);
  };
  const validBase = {
    version: 1, savedAt: CLOCK, execSeq: 0, devices: [], rules: [], executions: [],
  };
  assert.match(corruptReason('{'), /JSON/);
  assert.match(corruptReason(JSON.stringify({ ...validBase, version: 2 })), /版本|结构/);
  assert.match(corruptReason(JSON.stringify({ ...validBase, devices: [{ id: 'living-light', level: 101 }] })), /level/);
  assert.match(corruptReason(JSON.stringify({ ...validBase, devices: [{ id: 'living-light', level: 100, lastCommand: 'open' }] })), /不兼容/);
  assert.match(corruptReason(JSON.stringify({
    ...validBase, devices: [{ id: 'living-light', level: 0 }, { id: 'living-light', level: 100 }],
  })), /重复/);
  assert.match(corruptReason(JSON.stringify({ ...validBase, executions: [{}] })), /executions\[0\]/);
  assert.match(corruptReason(JSON.stringify({
    ...validBase, rules: [{ ...lightRule, actions: [] }],
  })), /规则不合法/);
  assert.match(corruptReason(JSON.stringify({
    ...validBase, rules: [{ ...lightRule, actions: [{ deviceId: 'missing', command: 'on' }] }],
  })), /未知设备/);

  // A corrupt file is overwritten by the next successful command.
  const journal = createJournal(join(dir, 'journal-recover'));
  writeFileSync(file, '{');
  const service = createSmartHomeService({ journal, now: () => CLOCK, devices: DEVICES, rules: [lightRule], stateFile: file });
  assert.equal(service.command('living-light', 'on', ACTOR).level, 100);
  assert.equal((readJson(file).devices as { level: number }[])[0]?.level, 100);
  assert.equal(loadSmartHomeState(file, new Map([['living-light', 'light'], ['kitchen-valve', 'gas-valve'], ['bedroom-curtain', 'curtain']])).status, 'ok');

  // Unknown saved device ids are ignored; matching ids load; saved rules may be empty.
  const partialFile = join(dir, 'partial.json');
  writeFileSync(partialFile, JSON.stringify({
    version: 1, savedAt: CLOCK, execSeq: 0, devices: [
      { id: 'removed-light', level: 100, lastCommand: 'on' },
      { id: 'living-light', level: 100, lastCommand: 'on' },
    ], rules: [], executions: [],
  }));
  const partialJournal = createJournal(join(dir, 'journal-partial'));
  const partial = createSmartHomeService({ journal: partialJournal, now: () => CLOCK, devices: DEVICES, rules: [lightRule], stateFile: partialFile });
  assert.equal(partial.snapshot().devices.find((device) => device.id === 'living-light')?.level, 100);
  assert.equal(partial.snapshot().rules.length, 0);
  assert.deepEqual(partialJournal.read('audit').filter((line) => line.kind === 'smarthome.state_loaded')[0]?.data, {
    devices: 1, rules: 0, executions: 0,
  });

  // A loaded execution id larger than saved execSeq advances the counter so new ids never collide.
  const seqFile = join(dir, 'seq.json');
  const oldExecution: SmartExecution = {
    id: 'exec-5', ruleId: 'fall-light', ruleName: '跌倒开灯', alertId: 'old', alertType: 'fall', alertSeverity: 'severe',
    deviceId: 'living-light', command: 'on', ok: true, detail: '开灯：level 0 → 100', at: CLOCK, drill: false,
  };
  writeFileSync(seqFile, JSON.stringify({
    version: 1, savedAt: CLOCK, execSeq: 0, devices: [], rules: [lightRule], executions: [oldExecution],
  }));
  const seqService = createSmartHomeService({
    journal: createJournal(join(dir, 'journal-seq')), now: () => CLOCK, devices: DEVICES, rules: [], stateFile: seqFile,
  });
  const created = seqService.fire([alert({ id: 'new', type: 'fall', severity: 'severe', roomId: 'living', raisedAt: 30 })], { drill: false });
  assert.equal(created[0]?.id, 'exec-6');

  // Write failures are audited but never block commands or alert linkage.
  const blocker = join(dir, 'blocker');
  writeFileSync(blocker, 'not a directory');
  const failFile = join(blocker, 'state.json');
  const failJournal = createJournal(join(dir, 'journal-fail'));
  const failing = createSmartHomeService({ journal: failJournal, now: () => CLOCK, devices: DEVICES, rules: [lightRule], stateFile: failFile });
  assert.equal(failing.command('living-light', 'on', ACTOR).level, 100);
  const failFired = failing.fire([alert({ id: 'f1', type: 'fall', severity: 'severe', roomId: 'living', raisedAt: 40 })], { drill: false });
  assert.equal(failFired.length, 1);
  assert.equal(failing.snapshot().devices.find((device) => device.id === 'living-light')?.level, 100);
  assert.equal(failing.snapshot().executions.length, 1);
  assert.equal(auditKinds(failJournal, 'smarthome.state_write_failed').length, 2);

  // persist:false neither loads nor writes the file.
  const disabledFile = join(dir, 'disabled.json');
  const disabledRaw = JSON.stringify({
    version: 1, savedAt: CLOCK, execSeq: 7, devices: [{ id: 'living-light', level: 100, lastCommand: 'on' }], rules: [valveRule], executions: [],
  });
  writeFileSync(disabledFile, disabledRaw);
  const disabledJournal = createJournal(join(dir, 'journal-disabled'));
  const disabled = createSmartHomeService({
    journal: disabledJournal, now: () => CLOCK, devices: DEVICES, rules: [lightRule], stateFile: disabledFile, persist: false,
  });
  assert.equal(disabled.snapshot().devices.find((device) => device.id === 'living-light')?.level, 0);
  assert.deepEqual(disabled.snapshot().rules, [lightRule]);
  disabled.command('living-light', 'on', ACTOR);
  assert.equal(readFileSync(disabledFile, 'utf8'), disabledRaw, 'persist:false leaves the state file untouched');
  assert.equal(auditKinds(disabledJournal, 'smarthome.state_loaded').length, 0);
  assert.equal(auditKinds(disabledJournal, 'smarthome.state_corrupt').length, 0);
  assert.equal(auditKinds(disabledJournal, 'smarthome.state_write_failed').length, 0);

  // Config accepts persist:false and the startup description reports persistence state.
  const configPath = join(dir, 'smart-home.json');
  writeFileSync(configPath, JSON.stringify({ devices: [lightDevice], rules: [lightRule], persist: false }));
  const loadedConfig = loadSmartHomeConfig(configPath);
  assert.equal(loadedConfig.persist, false);
  assert.match(describeSmartHome(loadedConfig) ?? '', /状态持久化：关闭/);
  assert.match(describeSmartHome({ devices: [], rules: [] }) ?? '', /状态持久化：开启/);
});

test('F15-01 hub restores persisted smart-home state after restart over the config rules (WU-154)', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'hearth-f15-01-persist-hub-'));
  const options = {
    scene, plan, dataDir, port: 0, clock: false, accounts: ACCOUNTS, purgeEveryMs: 0, notifications: { tickMs: 0 },
  };
  const hub1 = await createHub({ ...options, smartHome: { devices: DEVICES, rules: [lightRule] } });
  try {
    const command = async (token: string, deviceId: string, cmd: string): Promise<void> => {
      const response = await fetch(`${hub1.url}/api/smarthome/command`, {
        method: 'POST', headers: AUTH(token), body: JSON.stringify({ deviceId, command: cmd }),
      });
      assert.equal(response.status, 200);
    };
    await command('owner-token', 'kitchen-valve', 'open');
    await command('owner-token', 'living-light', 'on');
    const rules = await fetch(`${hub1.url}/api/smarthome/rules`, {
      method: 'POST', headers: AUTH('owner-token'), body: JSON.stringify({ rules: [valveRule] }),
    });
    assert.equal(rules.status, 200);
    const ingest = await fetch(`${hub1.url}/api/alerts/ingest`, {
      method: 'POST', headers: AUTH('owner-token'),
      body: JSON.stringify({
        events: [{ id: 'evt-persist', type: 'fall', severity: 'severe', phase: 'raised', t: 10, message: '客厅跌倒', evidence: [], modalities: [] }],
      }),
    });
    assert.equal(ingest.status, 200);
    const before = SmartHomeSnapshotSchema.parse(
      await (await fetch(`${hub1.url}/api/smarthome`, { headers: { authorization: 'Bearer guest-token' } })).json(),
    );
    assert.equal(before.rules[0]?.id, 'valve-close');
    assert.equal(before.executions.length, 1);
    assert.equal(before.devices.find((device) => device.id === 'kitchen-valve')?.level, 0);
    assert.ok(existsSync(join(dataDir, 'smart-home-state.json')));
  } finally {
    await hub1.close();
  }

  const hub2 = await createHub({ ...options, smartHome: { devices: DEVICES, rules: [lightRule] } });
  try {
    const response = await fetch(`${hub2.url}/api/smarthome`, { headers: { authorization: 'Bearer guest-token' } });
    assert.equal(response.status, 200);
    const after = SmartHomeSnapshotSchema.parse(await response.json());
    assert.equal(after.rules.length, 1);
    assert.equal(after.rules[0]?.id, 'valve-close');
    assert.deepEqual(after.executions.map((entry) => entry.alertId), ['evt-persist']);
    assert.equal(after.devices.find((device) => device.id === 'living-light')?.level, 100);
    assert.equal(after.devices.find((device) => device.id === 'living-light')?.lastCommand, 'on');
    assert.equal(after.devices.find((device) => device.id === 'kitchen-valve')?.level, 0);
    assert.equal(after.devices.find((device) => device.id === 'kitchen-valve')?.lastCommand, 'close');
    const loaded = hub2.journal.read('audit').filter((line) => line.kind === 'smarthome.state_loaded');
    assert.equal(loaded.length, 1);
    assert.deepEqual(loaded[0]?.data, { devices: 3, rules: 1, executions: 1 });
    assert.equal(hub2.journal.read('audit').filter((line) => line.kind === 'smarthome.state_corrupt').length, 0);
  } finally {
    await hub2.close();
  }
});
