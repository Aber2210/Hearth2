// F15-01 smart-home linkage (WU-152): local rule engine over a simulated actuator driver, atomic rule
// validation, alert-time filtering/dedupe/cooldown/drill policy, audited manual commands and the hub HTTP API.
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  SmartCommandResponseSchema, SmartHomeSnapshotSchema,
  type AlertRecord, type SmartDeviceConfig, type SmartRule, type SmartRuleAction,
} from '@hearth/protocol';
import { createJournal } from '../src/journal.ts';
import { createSmartHomeService } from '../src/smartHome.ts';
import { describeSmartHome, loadSmartHomeConfig } from '../src/smartHomeConfig.ts';
import type { AccountConfig } from '../src/auth.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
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

const lightDevice: SmartDeviceConfig = { id: 'living-light', name: '客厅灯', kind: 'light', roomId: 'living' };
const valveDevice: SmartDeviceConfig = { id: 'kitchen-valve', name: '厨房燃气阀', kind: 'gas-valve', roomId: 'kitchen' };
const curtainDevice: SmartDeviceConfig = { id: 'bedroom-curtain', name: '卧室窗帘', kind: 'curtain', roomId: 'bedroom' };
const DEVICES: SmartDeviceConfig[] = [lightDevice, valveDevice, curtainDevice];

const fallLight: SmartRule = {
  id: 'fall-light', name: '跌倒开灯', enabled: true,
  trigger: { type: 'fall', minSeverity: 'severe', roomId: 'living' },
  actions: [{ deviceId: 'living-light', command: 'on' }],
};
const intrusionRule: SmartRule = {
  id: 'intrusion-light-curtain', name: '入侵开灯拉帘', enabled: true,
  trigger: { type: 'intrusion', minSeverity: 'warning' },
  actions: [{ deviceId: 'living-light', command: 'on' }, { deviceId: 'bedroom-curtain', command: 'open' }],
};
const criticalGas: SmartRule = {
  id: 'critical-gas', name: '危重关气', enabled: true,
  trigger: { type: 'any', minSeverity: 'critical' },
  actions: [{ deviceId: 'kitchen-valve', command: 'close' }],
};
const immobilityCurtain: SmartRule = {
  id: 'immobility-curtain', name: '久卧合帘', enabled: true,
  trigger: { type: 'immobility' },
  actions: [{ deviceId: 'bedroom-curtain', command: 'close' }],
  cooldownS: 60,
};
const disabledRule: SmartRule = {
  id: 'disabled-light', name: '停用规则', enabled: false,
  trigger: { type: 'any' },
  actions: [{ deviceId: 'living-light', command: 'off' }],
};
const RULES: SmartRule[] = [fallLight, intrusionRule, criticalGas, immobilityCurtain, disabledRule];

const alert = (overrides: Partial<AlertRecord> & Pick<AlertRecord, 'id' | 'type' | 'severity' | 'raisedAt'>): AlertRecord => ({
  status: 'open', recurrences: 0, message: '测试告警', evidence: [], modalities: [], suppressed: false, ...overrides,
});

test('F15-01 smart-home engine validates rules, fires matching alerts and keeps bounded audited executions (WU-152)', () => {
  const journal = createJournal(mkdtempSync(join(tmpdir(), 'hearth-f15-01-engine-')));
  const clock = '2026-12-22T01:00:00.000Z';
  const service = createSmartHomeService({ journal, now: () => clock, devices: DEVICES, rules: RULES });

  const initial = service.snapshot();
  assert.equal(initial.at, clock);
  assert.equal(initial.driver, 'virtual');
  assert.equal(initial.devices.length, 3);
  assert.ok(initial.devices.every((device) => device.level === 0 && device.lastCommand === undefined && device.updatedAt === undefined));
  assert.equal(initial.rules.length, 5);
  assert.deepEqual(initial.executions, []);
  assert.ok(journal.read('audit').some((line) => line.kind === 'smarthome.configured'
    && line.data.devices === 3 && line.data.rules === 5 && line.data.driver === 'virtual'));

  // Snapshots are copies: editing what the caller got back must not reach the engine.
  const copy = service.snapshot();
  const firstRule = copy.rules[0];
  assert.ok(firstRule);
  firstRule.name = '被改掉';
  firstRule.trigger.type = 'any';
  firstRule.actions.push({ deviceId: 'kitchen-valve', command: 'close' });
  const firstDevice = copy.devices[0];
  assert.ok(firstDevice);
  firstDevice.level = 99;
  assert.equal(service.snapshot().rules[0]?.name, '跌倒开灯');
  assert.equal(service.snapshot().rules[0]?.trigger.type, 'fall');
  assert.equal(service.snapshot().rules[0]?.actions.length, 1);
  assert.equal(service.snapshot().devices[0]?.level, 0);

  // Rule validation is atomic: rejected replacements leave the active rules and audit untouched.
  const auditBeforeRules = journal.read('audit').length;
  const missingDevice: SmartRule = { ...fallLight, actions: [{ deviceId: 'missing', command: 'on' }] };
  const wrongCommand: SmartRule = { ...fallLight, actions: [{ deviceId: 'living-light', command: 'close' }] };
  assert.throws(() => service.setRules({ rules: [missingDevice] }), /未知设备/);
  assert.throws(() => service.setRules({ rules: [wrongCommand] }), /不适用/);
  assert.throws(() => service.setRules({ rules: [fallLight, fallLight] }), /规则 id 重复/);
  assert.throws(() => service.setRules({ rules: [{ ...fallLight, actions: [] }] }), /规则不合法/);
  assert.throws(() => service.setRules({ rules: 'no' }), /规则不合法/);
  assert.equal(service.snapshot().rules.length, 5);
  assert.equal(journal.read('audit').length, auditBeforeRules);

  // Manual actuator commands: validated, stateful, audited with the actor.
  assert.throws(() => service.command('missing', 'on', ACTOR), /未知智能家居设备/);
  assert.throws(() => service.command('living-light', 'close', ACTOR), /不支持指令/);
  const valveOpen = service.command('kitchen-valve', 'open', ACTOR);
  assert.equal(valveOpen.level, 100);
  assert.equal(valveOpen.lastCommand, 'open');
  assert.equal(valveOpen.updatedAt, clock);
  assert.equal(service.command('living-light', 'on', ACTOR).level, 100);
  assert.equal(service.command('living-light', 'off', ACTOR).level, 0);
  assert.equal(service.command('living-light', 'off', ACTOR).lastCommand, 'off');

  // Raised alert matching type/severity/room fires once; acknowledged/closed replays do not fire again.
  const fallCreated = service.fire([alert({ id: 'a1', type: 'fall', severity: 'severe', roomId: 'living', raisedAt: 10 })], { drill: false });
  assert.equal(fallCreated.length, 1);
  assert.deepEqual(fallCreated[0], {
    id: 'exec-1', ruleId: 'fall-light', ruleName: '跌倒开灯', alertId: 'a1', alertType: 'fall', alertSeverity: 'severe',
    deviceId: 'living-light', command: 'on', ok: true, detail: '开灯：level 0 → 100', at: clock, drill: false,
  });
  assert.equal(service.snapshot().devices.find((device) => device.id === 'living-light')?.level, 100);
  assert.equal(journal.read('audit').filter((line) => line.kind === 'smarthome.action').length, 1);
  const ackReplay = service.fire([alert({ id: 'a1', type: 'fall', severity: 'severe', roomId: 'living', raisedAt: 10, status: 'acknowledged' })], { drill: false });
  assert.deepEqual(ackReplay, []);
  assert.deepEqual(service.fire([alert({ id: 'a1', type: 'fall', severity: 'severe', raisedAt: 10, status: 'closed' })], { drill: false }), []);
  assert.deepEqual(service.fire([alert({ id: 'a2', type: 'fall', severity: 'severe', roomId: 'bedroom', raisedAt: 11 })], { drill: false }), []);
  assert.deepEqual(service.fire([alert({ id: 'a3', type: 'fall', severity: 'warning', roomId: 'living', raisedAt: 12 })], { drill: false }), []);
  assert.equal(journal.read('audit').filter((line) => line.kind === 'smarthome.action').length, 1, 'deduped/filtered alerts write no action audit');

  // Drills are skipped by default, even when the alert matches a rule.
  assert.deepEqual(service.fire([alert({ id: 'a-drill', type: 'intrusion', severity: 'warning', raisedAt: 15 })], { drill: true }), []);
  assert.equal(service.snapshot().devices.find((device) => device.id === 'bedroom-curtain')?.level, 0);

  // One alert can drive several actions in order; snapshot executions are newest first.
  const intrusion = service.fire([alert({ id: 'a4', type: 'intrusion', severity: 'warning', raisedAt: 20 })], { drill: false });
  assert.deepEqual(intrusion.map((entry) => [entry.id, entry.deviceId, entry.command, entry.detail]), [
    ['exec-2', 'living-light', 'on', '开灯：level 100 → 100'],
    ['exec-3', 'bedroom-curtain', 'open', '打开：level 0 → 100'],
  ]);
  assert.deepEqual(service.snapshot().executions.map((entry) => entry.deviceId), [
    'bedroom-curtain', 'living-light', 'living-light',
  ]);

  // Any-type rule with a minimum severity closes the gas valve opened manually before.
  const critical = service.fire([alert({ id: 'a5', type: 'apnea', severity: 'critical', raisedAt: 30 })], { drill: false });
  assert.equal(critical.length, 1);
  assert.equal(critical[0]?.ruleId, 'critical-gas');
  assert.equal(critical[0]?.detail, '关闭：level 100 → 0');
  assert.equal(service.snapshot().devices.find((device) => device.id === 'kitchen-valve')?.level, 0);

  // Cooldown is measured in alert-time seconds per rule.
  const imm1 = service.fire([alert({ id: 'a-imm1', type: 'immobility', severity: 'warning', raisedAt: 100 })], { drill: false });
  assert.equal(imm1.length, 1);
  assert.equal(service.snapshot().devices.find((device) => device.id === 'bedroom-curtain')?.level, 0);
  assert.equal(service.command('bedroom-curtain', 'open', ACTOR).level, 100);
  assert.deepEqual(service.fire([alert({ id: 'a-imm2', type: 'immobility', severity: 'warning', raisedAt: 130 })], { drill: false }), []);
  assert.equal(service.snapshot().devices.find((device) => device.id === 'bedroom-curtain')?.level, 100, 'cooldown blocks the second close');
  const imm3 = service.fire([alert({ id: 'a-imm3', type: 'immobility', severity: 'warning', raisedAt: 161 })], { drill: false });
  assert.equal(imm3.length, 1);
  assert.equal(service.snapshot().devices.find((device) => device.id === 'bedroom-curtain')?.level, 0);
  assert.equal(journal.read('audit').filter((line) => line.kind === 'smarthome.action').length, 6);

  // Replacing rules is audited with the actor; a brand-new alert matches only the new rule.
  const newRule: SmartRule = {
    id: 'new-rule', name: '任意告警开灯', enabled: true, trigger: { type: 'any' },
    actions: [{ deviceId: 'living-light', command: 'on' }],
  };
  const replaced = service.setRules({ rules: [newRule] }, ACTOR);
  assert.equal(replaced.length, 1);
  assert.equal(replaced[0]?.name, '任意告警开灯');
  const fresh = service.fire([alert({ id: 'a-new', type: 'fall', severity: 'info', raisedAt: 300 })], { drill: false });
  assert.equal(fresh.length, 1);
  assert.equal(fresh[0]?.ruleId, 'new-rule');
  assert.equal(service.snapshot().executions.length, 7);
  const rulesAudit = journal.read('audit').filter((line) => line.kind === 'smarthome.rules_updated');
  assert.equal(rulesAudit.length, 1);
  assert.equal(rulesAudit[0]?.data.by, 'owner');
  assert.equal(rulesAudit[0]?.data.role, 'owner');
  assert.equal(rulesAudit[0]?.data.count, 1);
  assert.equal(service.setRules({ rules: [] }, ACTOR).length, 0);
  assert.deepEqual(service.fire([alert({ id: 'a-none', type: 'fall', severity: 'critical', raisedAt: 310 })], { drill: false }), []);
  const commands = journal.read('audit').filter((line) => line.kind === 'smarthome.command');
  assert.equal(commands.length, 5, 'valve open, light on, light off twice, curtain open');
  assert.ok(commands.every((line) => line.data.by === 'owner' && line.data.role === 'owner'));
  assert.deepEqual(commands.map((line) => [line.data.command, line.data.fromLevel, line.data.toLevel]), [
    ['open', 0, 100], ['on', 0, 100], ['off', 100, 0], ['off', 0, 0], ['open', 0, 100],
  ]);

  // Drill alerts can fire when explicitly allowed, and history is bounded (newest first).
  const drillService = createSmartHomeService({
    journal: createJournal(mkdtempSync(join(tmpdir(), 'hearth-f15-01-drill-'))),
    now: () => clock, devices: DEVICES, rules: [fallLight], allowDuringDrills: true, historyLimit: 1,
  });
  const drillOne = drillService.fire([alert({ id: 'a-d1', type: 'fall', severity: 'severe', roomId: 'living', raisedAt: 5 })], { drill: true });
  assert.equal(drillOne.length, 1);
  assert.equal(drillOne[0]?.drill, true);
  const drillTwo = drillService.fire([alert({ id: 'a-d2', type: 'fall', severity: 'severe', roomId: 'living', raisedAt: 6 })], { drill: true });
  assert.equal(drillTwo.length, 1);
  assert.deepEqual(drillService.snapshot().executions.map((entry) => entry.alertId), ['a-d2']);
});

test('F15-01 smart-home config loader parses JSON, defaults and fails fast with Chinese messages (WU-152)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hearth-f15-01-config-'));
  const path = join(dir, 'smart-home.json');
  writeFileSync(path, JSON.stringify({ devices: DEVICES, rules: [fallLight], allowDuringDrills: true }));
  const loaded = loadSmartHomeConfig(path);
  assert.deepEqual(loaded.devices, DEVICES);
  assert.deepEqual(loaded.rules, [fallLight]);
  assert.equal(loaded.allowDuringDrills, true);
  assert.equal(
    describeSmartHome(loaded),
    '智能家居联动：3 个设备 / 1 条规则（启用 1 条），本地模拟执行器（未接入真实 Matter/HomeKit 设备；演练期间也触发），状态持久化：开启',
  );
  assert.equal(
    describeSmartHome({ devices: [], rules: [] }),
    '智能家居联动：0 个设备 / 0 条规则（启用 0 条），本地模拟执行器（未接入真实 Matter/HomeKit 设备；演练期间不触发），状态持久化：开启',
  );
  assert.equal(describeSmartHome(undefined), undefined);

  const defaultsPath = join(dir, 'defaults.json');
  writeFileSync(defaultsPath, JSON.stringify({ devices: [] }));
  assert.deepEqual(loadSmartHomeConfig(defaultsPath), { devices: [], rules: [] });
  const brokenPath = join(dir, 'broken.json');
  writeFileSync(brokenPath, '{');
  assert.throws(() => loadSmartHomeConfig(brokenPath), /无法读取智能家居配置/);
  const invalidPath = join(dir, 'invalid.json');
  writeFileSync(invalidPath, JSON.stringify({ rules: [{ id: 'x' }] }));
  assert.throws(() => loadSmartHomeConfig(invalidPath), /智能家居配置不合法/);

  const journal = createJournal(join(dir, 'journal'));
  assert.throws(() => createSmartHomeService({ journal, devices: [lightDevice, lightDevice] }), /id 重复/);
  assert.throws(() => createSmartHomeService({
    journal, devices: [{ ...lightDevice, kind: 'tv' } as unknown as SmartDeviceConfig],
  }), /设备配置不合法/);
  assert.throws(() => createSmartHomeService({ journal, rules: [fallLight] }), /未知设备/);
  const emptyActions: SmartRuleAction[] = [];
  assert.throws(() => createSmartHomeService({ journal, devices: DEVICES, rules: [{ ...fallLight, actions: emptyActions }] }), /规则不合法/);
});

test('F15-01 smart-home hub API enforces RBAC, audits commands and fires rules on raised alerts (WU-152)', async () => {
  const apiRule: SmartRule = {
    id: 'fall-linkage', name: '跌倒联动', enabled: true,
    trigger: { type: 'fall', minSeverity: 'severe' },
    actions: [{ deviceId: 'living-light', command: 'on' }, { deviceId: 'kitchen-valve', command: 'close' }],
  };
  const hub = await createHub({
    scene, plan, dataDir: mkdtempSync(join(tmpdir(), 'hearth-f15-01-api-')), port: 0, clock: false,
    accounts: ACCOUNTS, purgeEveryMs: 0, notifications: { tickMs: 0 },
    smartHome: { devices: DEVICES, rules: [apiRule] },
  });
  try {
    const getSnapshot = async (token: string) => {
      const response = await fetch(`${hub.url}/api/smarthome`, { headers: { authorization: `Bearer ${token}` } });
      assert.equal(response.status, 200);
      return SmartHomeSnapshotSchema.parse(await response.json());
    };
    assert.equal((await fetch(`${hub.url}/api/smarthome`)).status, 401);
    const auditBeforeRead = hub.journal.read('audit').length;
    const initial = await getSnapshot('guest-token');
    assert.equal(initial.driver, 'virtual');
    assert.equal(initial.devices.length, 3);
    assert.ok(initial.devices.every((device) => device.level === 0));
    assert.equal(initial.rules.length, 1);
    assert.equal(initial.rules[0]?.id, 'fall-linkage');
    assert.deepEqual(initial.executions, []);
    assert.equal((await getSnapshot('care-token')).devices.length, 3);
    assert.equal(hub.journal.read('audit').length, auditBeforeRead, 'reading smart-home state writes no audit');

    // Only owner may command devices or replace rules.
    const deniedCommand = await fetch(`${hub.url}/api/smarthome/command`, {
      method: 'POST', headers: AUTH('care-token'), body: JSON.stringify({ deviceId: 'living-light', command: 'on' }),
    });
    assert.equal(deniedCommand.status, 403);
    assert.equal(((await deniedCommand.json()) as { error: string }).error, 'forbidden');
    const deniedRules = await fetch(`${hub.url}/api/smarthome/rules`, {
      method: 'POST', headers: AUTH('guest-token'), body: JSON.stringify({ rules: [] }),
    });
    assert.equal(deniedRules.status, 403);
    assert.ok(hub.journal.read('audit').some((line) => line.kind === 'authz.denied' && line.data.action === 'smarthome.write'));
    assert.equal((await getSnapshot('guest-token')).devices.find((device) => device.id === 'living-light')?.level, 0);

    // Owner manual commands update state and audit the transition.
    const openValve = await fetch(`${hub.url}/api/smarthome/command`, {
      method: 'POST', headers: AUTH('owner-token'), body: JSON.stringify({ deviceId: 'kitchen-valve', command: 'open' }),
    });
    assert.equal(openValve.status, 200);
    const openAnswer = SmartCommandResponseSchema.parse(await openValve.json());
    assert.equal(openAnswer.ok, true);
    assert.equal(openAnswer.device.level, 100);
    assert.equal(openAnswer.device.lastCommand, 'open');
    const lightOn = await fetch(`${hub.url}/api/smarthome/command`, {
      method: 'POST', headers: AUTH('owner-token'), body: JSON.stringify({ deviceId: 'living-light', command: 'on' }),
    });
    assert.equal(lightOn.status, 200);
    assert.equal(SmartCommandResponseSchema.parse(await lightOn.json()).device.level, 100);
    const commandAudit = hub.journal.read('audit').filter((line) => line.kind === 'smarthome.command');
    assert.equal(commandAudit.length, 2);
    assert.equal(commandAudit[0]?.data.deviceId, 'kitchen-valve');
    assert.equal(commandAudit[0]?.data.command, 'open');
    assert.equal(commandAudit[0]?.data.fromLevel, 0);
    assert.equal(commandAudit[0]?.data.toLevel, 100);
    assert.equal(commandAudit[0]?.data.by, 'owner');
    assert.equal(commandAudit[0]?.data.role, 'owner');

    // Rejected command bodies answer 400 with the service's Chinese reason and change nothing.
    const badBodies: [string, string][] = [
      ['{"deviceId":"living-light","command":"open"}', '不支持指令'],
      ['{"deviceId":"missing","command":"on"}', '未知智能家居设备'],
      ['{"deviceId":"living-light","command":"dance"}', '设备指令不合法'],
      ['{', '不是合法的 JSON'],
    ];
    for (const [body, message] of badBodies) {
      const response = await fetch(`${hub.url}/api/smarthome/command`, { method: 'POST', headers: AUTH('owner-token'), body });
      assert.equal(response.status, 400, `${body} -> ${response.status}`);
      const answer = (await response.json()) as { error: string; message: string };
      assert.equal(answer.error, 'bad_smart_home_command');
      assert.match(answer.message, new RegExp(message));
    }

    // Rule replacements validate the schema and references atomically.
    const badSchema = await fetch(`${hub.url}/api/smarthome/rules`, {
      method: 'POST', headers: AUTH('owner-token'),
      body: JSON.stringify({ rules: [{ id: 'bad', name: '坏规则', enabled: true, trigger: { type: 'fall' }, actions: [] }] }),
    });
    assert.equal(badSchema.status, 400);
    assert.equal(((await badSchema.json()) as { error: string }).error, 'bad_smart_home_rules');
    const badReference = await fetch(`${hub.url}/api/smarthome/rules`, {
      method: 'POST', headers: AUTH('owner-token'),
      body: JSON.stringify({ rules: [{ ...apiRule, actions: [{ deviceId: 'missing', command: 'on' }] }] }),
    });
    assert.equal(badReference.status, 400);
    assert.match(((await badReference.json()) as { message: string }).message, /未知设备/);
    assert.equal((await getSnapshot('guest-token')).rules.length, 1);

    const updated = await fetch(`${hub.url}/api/smarthome/rules`, {
      method: 'POST', headers: AUTH('owner-token'), body: JSON.stringify({ rules: [{ ...apiRule, name: '跌倒联动（更新）' }] }),
    });
    assert.equal(updated.status, 200);
    const updatedSnapshot = SmartHomeSnapshotSchema.parse(await updated.json());
    assert.equal(updatedSnapshot.rules.length, 1);
    assert.equal(updatedSnapshot.rules[0]?.name, '跌倒联动（更新）');
    const ruleAudit = hub.journal.read('audit').filter((line) => line.kind === 'smarthome.rules_updated');
    assert.equal(ruleAudit.length, 1);
    assert.equal(ruleAudit[0]?.data.by, 'owner');
    assert.equal(ruleAudit[0]?.data.count, 1);

    // A raised alert ingested through the API fires the rule synchronously.
    const ingest = await fetch(`${hub.url}/api/alerts/ingest`, {
      method: 'POST', headers: AUTH('owner-token'),
      body: JSON.stringify({
        events: [{ id: 'evt-fall-1', type: 'fall', severity: 'severe', phase: 'raised', t: 10, message: '客厅跌倒', evidence: [], modalities: [] }],
      }),
    });
    assert.equal(ingest.status, 200);
    const afterAlert = await getSnapshot('guest-token');
    assert.equal(afterAlert.devices.find((device) => device.id === 'living-light')?.level, 100);
    assert.equal(afterAlert.devices.find((device) => device.id === 'kitchen-valve')?.level, 0, 'rule closed the gas valve');
    assert.equal(afterAlert.executions.length, 2);
    assert.ok(afterAlert.executions.some((entry) => entry.ruleName === '跌倒联动（更新）' && entry.alertId === 'evt-fall-1'));
    assert.ok(afterAlert.executions.some((entry) => entry.deviceId === 'kitchen-valve' && entry.command === 'close'
      && entry.detail === '关闭：level 100 → 0' && entry.drill === false));
    const actionAudit = (): number => hub.journal.read('audit').filter((line) => line.kind === 'smarthome.action').length;
    assert.equal(actionAudit(), 2);

    // Drill alerts do not drive actuators by default, even though the drill raises a fall alert.
    assert.equal(hub.startDrill('fall-living-room', 1), true);
    hub.tick(400);
    assert.ok(hub.alerts.list().some((record) => record.type === 'fall'), 'the fall drill raised a fall alert');
    assert.equal(actionAudit(), 2, 'drill alerts are not linked by default');
    assert.equal((await getSnapshot('care-token')).executions.length, 2);
    hub.stopDrill();
  } finally {
    await hub.close();
  }
});
