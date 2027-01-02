// F15-01 smart-home rule form edit/delete helpers (WU-177): existing single-action rules map into the form,
// edits keep their own id and replace only that rule, and delete removes a rule by id without touching the source.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { SmartDevice, SmartRule } from '@hearth/protocol';
import {
  buildSmartRuleFromForm, canEditSmartRuleViaForm, smartRuleFormFromRule, withoutSmartRule,
} from '../src/lib/smartHome.ts';

const SINGLE: SmartRule = {
  id: 'fall-light', name: '跌倒开灯', enabled: false,
  trigger: { type: 'fall', minSeverity: 'severe', roomId: 'living' },
  actions: [{ deviceId: 'living-light', command: 'on' }], cooldownS: 60,
};
const MULTI: SmartRule = {
  id: 'night-curtain', name: '夜间拉帘', enabled: true, trigger: { type: 'any' },
  actions: [{ deviceId: 'bedroom-curtain', command: 'open' }, { deviceId: 'bedroom-curtain', command: 'close' }],
};

test('F15-01 rule form maps existing single-action and multi-action rules (WU-177/198)', () => {
  assert.equal(canEditSmartRuleViaForm(SINGLE), true);
  assert.equal(canEditSmartRuleViaForm(MULTI), true);
  assert.equal(canEditSmartRuleViaForm({ ...MULTI, actions: Array.from({ length: 9 }, () => MULTI.actions[0]!) }), false);
  assert.deepEqual(smartRuleFormFromRule(SINGLE), {
    id: 'fall-light', name: '跌倒开灯', enabled: false, triggerType: 'fall', minSeverity: 'severe', roomId: 'living',
    actions: [{ deviceId: 'living-light', command: 'on' }], cooldownS: '60',
  });
  assert.deepEqual(smartRuleFormFromRule(MULTI), {
    id: 'night-curtain', name: '夜间拉帘', enabled: true, triggerType: 'any', minSeverity: '', roomId: '',
    actions: [{ deviceId: 'bedroom-curtain', command: 'open' }, { deviceId: 'bedroom-curtain', command: 'close' }],
    cooldownS: '',
  });
  assert.deepEqual(smartRuleFormFromRule({ ...SINGLE, cooldownS: 0, trigger: { type: 'any' } }), {
    id: 'fall-light', name: '跌倒开灯', enabled: false, triggerType: 'any', minSeverity: '', roomId: '',
    actions: [{ deviceId: 'living-light', command: 'on' }], cooldownS: '0',
  });
});

test('F15-01 editing keeps the rule id and replaces only the edited rule; delete removes by id (WU-177)', () => {
  const devices: SmartDevice[] = [
    { id: 'living-light', name: '客厅灯', kind: 'light', roomId: 'living', level: 0 },
    { id: 'kitchen-valve', name: '厨房燃气阀', kind: 'gas-valve', roomId: 'kitchen', level: 0 },
  ];
  const rules = [SINGLE, MULTI];
  const form = { ...smartRuleFormFromRule(SINGLE), name: '跌倒开灯并关气', actions: [{ deviceId: 'kitchen-valve', command: 'close' as const }], cooldownS: '' };
  const edited = buildSmartRuleFromForm(form, devices, rules, SINGLE.id);
  assert.equal(edited.ok, true);
  if (!edited.ok) return;
  assert.equal(edited.rule.id, 'fall-light');
  assert.equal(edited.rule.name, '跌倒开灯并关气');
  assert.deepEqual(edited.rule.actions, [{ deviceId: 'kitchen-valve', command: 'close' }]);
  assert.equal(edited.rule.cooldownS, undefined);
  assert.deepEqual(edited.rule.trigger, { type: 'fall', minSeverity: 'severe', roomId: 'living' });
  const multiEdit = buildSmartRuleFromForm({
    ...smartRuleFormFromRule(MULTI),
    actions: [
      { deviceId: 'living-light', command: 'on' },
      { deviceId: 'kitchen-valve', command: 'close' },
    ],
  }, devices, rules, MULTI.id);
  assert.equal(multiEdit.ok, true);
  if (multiEdit.ok) {
    assert.equal(multiEdit.rule.id, 'night-curtain');
    assert.deepEqual(multiEdit.rule.actions, [
      { deviceId: 'living-light', command: 'on' },
      { deviceId: 'kitchen-valve', command: 'close' },
    ]);
  }
  const replaced = rules.map((rule) => (rule.id === SINGLE.id ? edited.rule : rule));
  assert.deepEqual(replaced.map((rule) => rule.id), ['fall-light', 'night-curtain']);
  assert.equal(replaced[1], MULTI);

  const renamedId = buildSmartRuleFromForm({ ...form, id: 'night-curtain' }, devices, rules, SINGLE.id);
  assert.equal(renamedId.ok, false);
  if (!renamedId.ok) assert.match(renamedId.error, /已存在/);
  const newId = buildSmartRuleFromForm({ ...form, id: 'new-id' }, devices, rules, SINGLE.id);
  assert.equal(newId.ok, true);
  if (newId.ok) assert.equal(newId.rule.id, 'new-id');

  const remaining = withoutSmartRule(rules, SINGLE.id);
  assert.deepEqual(remaining.map((rule) => rule.id), ['night-curtain']);
  assert.equal(rules.length, 2, 'source list stays intact');
  assert.deepEqual(withoutSmartRule(rules, 'missing').map((rule) => rule.id), ['fall-light', 'night-curtain']);
});
