// F15-01 smart-home presentation helpers (WU-152): Chinese summaries for simulated devices, rules,
// executions and command buttons, plus schema validation of smart-home payloads.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SmartCommandInputSchema, SmartCommandResponseSchema, SmartHomeSnapshotSchema, SmartRulesReplaceInputSchema,
} from '@hearth/protocol';
import {
  SMART_COMMAND_LABEL, SMART_DEVICE_COMMANDS, SMART_KIND_LABEL, describeSmartDevice, describeSmartExecution,
  describeSmartRule, summarizeSmartHome,
} from '../src/lib/smartHome.ts';

test('F15-01 smart-home helpers describe devices, rules and executions in Chinese (WU-152)', () => {
  assert.deepEqual(SMART_KIND_LABEL, { light: '灯', 'gas-valve': '燃气阀', curtain: '窗帘' });
  assert.deepEqual(SMART_COMMAND_LABEL, { on: '开灯', off: '关灯', open: '打开', close: '关闭' });
  assert.deepEqual(SMART_DEVICE_COMMANDS.light.map((item) => [item.command, item.label]), [['on', '开灯'], ['off', '关灯']]);
  assert.deepEqual(SMART_DEVICE_COMMANDS['gas-valve'].map((item) => [item.command, item.label]), [['close', '关气'], ['open', '开阀']]);
  assert.deepEqual(SMART_DEVICE_COMMANDS.curtain.map((item) => [item.command, item.label]), [['open', '拉开'], ['close', '合上']]);

  const payload = SmartHomeSnapshotSchema.parse({
    at: '2026-12-22T01:00:00.000Z',
    driver: 'virtual',
    devices: [
      { id: 'living-light', name: '客厅灯', kind: 'light', roomId: 'living', level: 100, lastCommand: 'on', updatedAt: '2026-12-22T01:00:00.000Z' },
      { id: 'kitchen-valve', name: '厨房燃气阀', kind: 'gas-valve', roomId: 'kitchen', level: 0, lastCommand: 'close' },
      { id: 'bedroom-curtain', name: '卧室窗帘', kind: 'curtain', level: 40 },
      { id: 'hall-light', name: '走廊灯', kind: 'light', level: 0, lastCommand: 'off' },
    ],
    rules: [
      {
        id: 'fall-light', name: '跌倒开灯', enabled: true,
        trigger: { type: 'fall', minSeverity: 'severe', roomId: 'living' },
        actions: [{ deviceId: 'living-light', command: 'on' }], cooldownS: 60,
      },
      {
        id: 'night-curtain', name: '夜间拉帘', enabled: false, trigger: { type: 'any' },
        actions: [{ deviceId: 'bedroom-curtain', command: 'open' }, { deviceId: 'hall-light', command: 'off' }],
      },
      {
        id: 'apnea-gas', name: '呼吸暂停关气', enabled: true, trigger: { type: 'apnea' },
        actions: [{ deviceId: 'kitchen-valve', command: 'close' }],
      },
    ],
    executions: [
      {
        id: 'exec-2', ruleId: 'fall-light', ruleName: '跌倒开灯', alertId: 'a1', alertType: 'fall', alertSeverity: 'severe',
        deviceId: 'living-light', command: 'on', ok: true, detail: '开灯：level 0 → 100', at: '2026-12-22T01:00:00.000Z', drill: false,
      },
      {
        id: 'exec-1', ruleId: 'apnea-gas', ruleName: '呼吸暂停关气', alertId: 'a0', alertType: 'apnea', alertSeverity: 'critical',
        deviceId: 'kitchen-valve', command: 'close', ok: false, detail: '设备离线', at: '2026-12-22T00:59:00.000Z', drill: true,
      },
    ],
  });
  const [light, valve, curtain, hallLight] = payload.devices;
  assert.ok(light && valve && curtain && hallLight);
  assert.equal(describeSmartDevice(light), '客厅灯（灯）：已开 · 房间 living · 最近指令 开灯');
  assert.equal(describeSmartDevice(valve), '厨房燃气阀（燃气阀）：已关闭（关气） · 房间 kitchen · 最近指令 关闭');
  assert.equal(describeSmartDevice(curtain), '卧室窗帘（窗帘）：开度 40%');
  assert.equal(describeSmartDevice(hallLight), '走廊灯（灯）：已关 · 最近指令 关灯');

  const [fallRule, nightRule, apneaRule] = payload.rules;
  assert.ok(fallRule && nightRule && apneaRule);
  assert.equal(describeSmartRule(fallRule), '跌倒开灯（fall-light）：fall ≥severe @living → living-light:on，冷却 60 s');
  assert.equal(describeSmartRule(nightRule), '夜间拉帘（night-curtain，已停用）：任意告警 → bedroom-curtain:open, hall-light:off');
  assert.equal(describeSmartRule(apneaRule), '呼吸暂停关气（apnea-gas）：apnea → kitchen-valve:close');

  const [done, failed] = payload.executions;
  assert.ok(done && failed);
  assert.equal(
    describeSmartExecution(done),
    '2026-12-22T01:00:00.000Z 规则「跌倒开灯」因告警 a1（fall/severe）触发：living-light on 成功（开灯：level 0 → 100）',
  );
  assert.equal(
    describeSmartExecution(failed),
    '2026-12-22T00:59:00.000Z 规则「呼吸暂停关气」因告警 a0（apnea/critical）触发：kitchen-valve close 失败（设备离线）（演练）',
  );
  assert.deepEqual(summarizeSmartHome(payload), { devices: 4, rules: 3, enabled: 2, executions: 2 });

  const commandResponse = SmartCommandResponseSchema.parse({
    at: '2026-12-22T01:01:00.000Z', ok: true, device: { ...valve, level: 100, lastCommand: 'open' },
  });
  assert.equal(commandResponse.device.level, 100);
  assert.equal(SmartCommandInputSchema.safeParse({ deviceId: 'living-light', command: 'on' }).success, true);
  assert.equal(SmartCommandInputSchema.safeParse({ deviceId: 'living-light', command: 'toggle' }).success, false);
});

test('F15-01 smart-home schemas reject unknown kinds, out-of-range levels and malformed rules (WU-152)', () => {
  const base = {
    at: '2026-12-22T01:00:00.000Z', driver: 'virtual' as const, devices: [], rules: [], executions: [],
  };
  assert.equal(SmartHomeSnapshotSchema.safeParse(base).success, true);
  assert.equal(SmartHomeSnapshotSchema.safeParse({ ...base, driver: 'matter' }).success, false);
  assert.equal(SmartHomeSnapshotSchema.safeParse({
    ...base, devices: [{ id: 'tv-1', name: '电视', kind: 'tv', level: 0 }],
  }).success, false);
  assert.equal(SmartHomeSnapshotSchema.safeParse({
    ...base, devices: [{ id: 'living-light', name: '客厅灯', kind: 'light', level: 101 }],
  }).success, false);
  const rule = {
    id: 'r1', name: '规则', enabled: true, trigger: { type: 'fall' }, actions: [{ deviceId: 'living-light', command: 'on' }],
  };
  assert.equal(SmartRulesReplaceInputSchema.safeParse({ rules: [rule] }).success, true);
  assert.equal(SmartRulesReplaceInputSchema.safeParse({ rules: [{ ...rule, actions: [] }] }).success, false);
  assert.equal(SmartRulesReplaceInputSchema.safeParse({ rules: [{ ...rule, trigger: { type: 'smoke' } }] }).success, false);
  assert.equal(SmartRulesReplaceInputSchema.safeParse({
    rules: Array.from({ length: 65 }, (_, index) => ({ ...rule, id: `r${index}` })),
  }).success, false);
  assert.equal(SmartRulesReplaceInputSchema.safeParse({ rules: [{ ...rule, id: 'bad id' }] }).success, false);
  assert.equal(SmartRulesReplaceInputSchema.safeParse({ rules: [{ ...rule, cooldownS: 1.5 }] }).success, false);
});
