// F15-01 smart-home rule JSON editing helpers (WU-159): serialize/export the full rules table and parse edited
// JSON back with schema validation and Chinese error messages (device references stay gateway-validated).
import assert from 'node:assert/strict';
import test from 'node:test';
import type { SmartRule } from '@hearth/protocol';
import { describeSmartRule, parseSmartRulesJson, serializeSmartRules } from '../src/lib/smartHome.ts';

const RULES: SmartRule[] = [
  {
    id: 'fall-light', name: '跌倒开灯', enabled: true,
    trigger: { type: 'fall', minSeverity: 'severe', roomId: 'living' },
    actions: [{ deviceId: 'living-light', command: 'on' }], cooldownS: 60,
  },
  {
    id: 'night-curtain', name: '夜间拉帘', enabled: false, trigger: { type: 'any' },
    actions: [{ deviceId: 'bedroom-curtain', command: 'open' }, { deviceId: 'bedroom-curtain', command: 'close' }],
  },
];

test('F15-01 smart-home rules serialize to JSON and parse back losslessly (WU-159)', () => {
  const text = serializeSmartRules(RULES);
  assert.equal(text, serializeSmartRules(RULES), 'serialization is deterministic');
  const raw = JSON.parse(text) as { rules: SmartRule[] };
  assert.deepEqual(raw.rules, RULES);
  assert.ok(text.includes('\n  "rules": ['), 'pretty-printed with two-space indentation');
  assert.match(describeSmartRule(RULES[0]!), /跌倒开灯/);

  const parsed = parseSmartRulesJson(text);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.deepEqual(parsed.rules, RULES);
  assert.equal(parsed.rules[0]?.cooldownS, 60);
  assert.equal(parsed.rules[1]?.enabled, false);
  // Parsed rules are independent objects: editing them does not touch the source table or later parses.
  parsed.rules[0]?.actions.push({ deviceId: 'kitchen-valve', command: 'close' });
  const renamed = parsed.rules[0];
  if (renamed) renamed.name = '被改掉';
  assert.equal(RULES[0]?.name, '跌倒开灯');
  assert.equal(RULES[0]?.actions.length, 1);
  const again = parseSmartRulesJson(text);
  assert.equal(again.ok, true);
  if (again.ok) assert.equal(again.rules[0]?.name, '跌倒开灯');

  const empty = parseSmartRulesJson(serializeSmartRules([]));
  assert.equal(empty.ok, true);
  if (empty.ok) assert.deepEqual(empty.rules, []);
});

test('F15-01 smart-home rule JSON parsing rejects bad JSON and schema-invalid rules in Chinese (WU-159)', () => {
  const rule = { id: 'r1', name: '规则', enabled: true, trigger: { type: 'fall' }, actions: [{ deviceId: 'living-light', command: 'on' }] };
  const cases: [string, RegExp][] = [
    ['{', /不是合法 JSON/],
    ['[]', /规则不合法/],
    ['{}', /规则不合法/],
    [JSON.stringify({ rules: [{ ...rule, actions: [] }] }), /actions/],
    [JSON.stringify({ rules: [{ ...rule, trigger: { type: 'smoke' } }] }), /trigger/],
    [JSON.stringify({ rules: [{ ...rule, actions: [{ deviceId: 'living-light', command: 'toggle' }] }] }), /actions/],
    [JSON.stringify({ rules: [{ ...rule, id: 'bad id' }] }), /规则不合法/],
    [JSON.stringify({ rules: [{ ...rule, name: '规则', cooldownS: 1.5 }] }), /cooldownS/],
    [JSON.stringify({ rules: Array.from({ length: 65 }, (_, index) => ({ ...rule, id: `r${index}` })) }), /规则不合法/],
  ];
  for (const [input, pattern] of cases) {
    const result = parseSmartRulesJson(input);
    assert.equal(result.ok, false, `expected failure for ${input.slice(0, 60)}`);
    if (result.ok) continue;
    assert.match(result.error, /^(规则 JSON 不是合法 JSON|规则不合法：)/);
    assert.match(result.error, pattern, input.slice(0, 60));
  }
  const empty = parseSmartRulesJson(JSON.stringify({ rules: [] }));
  assert.deepEqual(empty, { ok: true, rules: [] });
});
