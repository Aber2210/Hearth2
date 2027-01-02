// F15-01 smart-home rule form helpers (WU-176): defaults, device-linked commands and schema-validated rule
// construction with Chinese errors; the panel reuses updateSmartRules to persist the appended rule.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { SmartDevice, SmartRule } from '@hearth/protocol';
import {
  SMART_RULE_MAX_ACTIONS, SMART_SEVERITY_OPTIONS, SMART_TRIGGER_TYPE_OPTIONS, buildSmartRuleFromForm, emptySmartFormAction,
  emptySmartRuleForm, nextSmartRuleId, parseSmartRulesJson, serializeSmartRules, smartCommandsForDevice, type SmartRuleForm,
} from '../src/lib/smartHome.ts';

const DEVICES: SmartDevice[] = [
  { id: 'living-light', name: '客厅灯', kind: 'light', roomId: 'living', level: 0 },
  { id: 'kitchen-valve', name: '厨房燃气阀', kind: 'gas-valve', roomId: 'kitchen', level: 0 },
  { id: 'bedroom-curtain', name: '卧室窗帘', kind: 'curtain', roomId: 'bedroom', level: 50 },
];
const RULES: SmartRule[] = [{
  id: 'rule-1', name: '跌倒开灯', enabled: true, trigger: { type: 'fall' },
  actions: [{ deviceId: 'living-light', command: 'on' }],
}];
const FORM: SmartRuleForm = {
  id: 'rule-2', name: '燃气关阀', enabled: true, triggerType: 'any', minSeverity: '', roomId: '',
  actions: [{ deviceId: 'kitchen-valve', command: 'close' }], cooldownS: '',
};

test('F15-01 rule form options and defaults follow configured devices and existing rules (WU-176)', () => {
  assert.equal(nextSmartRuleId([]), 'rule-1');
  assert.equal(nextSmartRuleId(RULES), 'rule-2');
  assert.equal(nextSmartRuleId([...RULES, { ...RULES[0]!, id: 'rule-2' }]), 'rule-3');
  assert.equal(nextSmartRuleId([{ ...RULES[0]!, id: 'rule-2' }]), 'rule-3');
  assert.deepEqual(SMART_TRIGGER_TYPE_OPTIONS[0], { value: 'any', label: '任意告警' });
  assert.ok(SMART_TRIGGER_TYPE_OPTIONS.some((item) => item.value === 'fall' && item.label === '跌倒'));
  assert.equal(SMART_TRIGGER_TYPE_OPTIONS.length, 15);
  assert.deepEqual(SMART_SEVERITY_OPTIONS.map((item) => item.value), ['info', 'warning', 'severe', 'critical']);
  assert.deepEqual(smartCommandsForDevice(DEVICES, 'kitchen-valve').map((item) => item.command), ['close', 'open']);
  assert.deepEqual(smartCommandsForDevice(DEVICES, 'missing'), []);
  assert.equal(SMART_RULE_MAX_ACTIONS, 8);
  assert.deepEqual(emptySmartFormAction(DEVICES), { deviceId: 'living-light', command: 'on' });
  assert.deepEqual(emptySmartFormAction([DEVICES[1]!]), { deviceId: 'kitchen-valve', command: 'close' });
  assert.deepEqual(emptySmartFormAction([]), { deviceId: '', command: 'on' });
  assert.deepEqual(emptySmartRuleForm(DEVICES, RULES), {
    id: 'rule-2', name: '', enabled: true, triggerType: 'any', minSeverity: '', roomId: '',
    actions: [{ deviceId: 'living-light', command: 'on' }], cooldownS: '',
  });
  assert.deepEqual(emptySmartRuleForm([DEVICES[1]!], []), {
    id: 'rule-1', name: '', enabled: true, triggerType: 'any', minSeverity: '', roomId: '',
    actions: [{ deviceId: 'kitchen-valve', command: 'close' }], cooldownS: '',
  });
  assert.deepEqual(emptySmartRuleForm([], []).actions, [{ deviceId: '', command: 'on' }]);
});

test('F15-01 rule form builds schema-valid rules and rejects bad input in Chinese (WU-176)', () => {
  const full = buildSmartRuleFromForm({ ...FORM, triggerType: 'fall', minSeverity: 'severe', roomId: ' kitchen ', cooldownS: '60' }, DEVICES, RULES);
  assert.equal(full.ok, true);
  if (!full.ok) return;
  assert.deepEqual(full.rule, {
    id: 'rule-2', name: '燃气关阀', enabled: true,
    trigger: { type: 'fall', minSeverity: 'severe', roomId: 'kitchen' },
    actions: [{ deviceId: 'kitchen-valve', command: 'close' }], cooldownS: 60,
  });
  const parsed = parseSmartRulesJson(serializeSmartRules([...RULES, full.rule]));
  assert.equal(parsed.ok, true);
  if (parsed.ok) assert.deepEqual(parsed.rules, [...RULES, full.rule]);
  const multi = buildSmartRuleFromForm({
    ...FORM,
    actions: [
      { deviceId: ' kitchen-valve ', command: 'close' },
      { deviceId: 'living-light', command: 'on' },
      { deviceId: 'bedroom-curtain', command: 'open' },
    ],
  }, DEVICES, RULES);
  assert.equal(multi.ok, true);
  if (multi.ok) {
    assert.deepEqual(multi.rule.actions, [
      { deviceId: 'kitchen-valve', command: 'close' },
      { deviceId: 'living-light', command: 'on' },
      { deviceId: 'bedroom-curtain', command: 'open' },
    ]);
    assert.equal(parseSmartRulesJson(serializeSmartRules([...RULES, multi.rule])).ok, true);
  }
  const plain = buildSmartRuleFromForm(FORM, DEVICES, RULES);
  assert.equal(plain.ok, true);
  if (plain.ok) {
    assert.deepEqual(plain.rule.trigger, { type: 'any' });
    assert.equal('cooldownS' in plain.rule, false);
    assert.equal(serializeSmartRules([...RULES, plain.rule]), serializeSmartRules([...RULES, plain.rule]));
  }
  const cases: [SmartRuleForm, RegExp][] = [
    [{ ...FORM, id: ' ' }, /ID 不能为空/],
    [{ ...FORM, name: '  ' }, /名称不能为空/],
    [{ ...FORM, id: 'rule-1' }, /已存在/],
    [{ ...FORM, actions: [{ deviceId: 'missing', command: 'close' }] }, /请选择一台已配置的设备/],
    [{ ...FORM, actions: [{ deviceId: 'kitchen-valve', command: 'close' }, { deviceId: 'living-light', command: 'close' }] }, /不支持该指令/],
    [{ ...FORM, actions: [] }, /至少需要 1 个动作/],
    [{ ...FORM, actions: Array.from({ length: SMART_RULE_MAX_ACTIONS + 1 }, () => ({ deviceId: 'kitchen-valve', command: 'close' as const })) }, /最多 8 个动作/],
    [{ ...FORM, cooldownS: '1.5' }, /0–86400 的整数秒/],
    [{ ...FORM, cooldownS: '-1' }, /0–86400 的整数秒/],
    [{ ...FORM, cooldownS: '86401' }, /0–86400 的整数秒/],
    [{ ...FORM, id: 'bad id' }, /规则不合法：id/],
  ];
  for (const [form, pattern] of cases) {
    const result = buildSmartRuleFromForm(form, DEVICES, RULES);
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error, pattern);
  }
  const zero = buildSmartRuleFromForm({ ...FORM, cooldownS: '0' }, DEVICES, RULES);
  assert.equal(zero.ok, true);
  if (zero.ok) assert.equal(zero.rule.cooldownS, 0);
});
