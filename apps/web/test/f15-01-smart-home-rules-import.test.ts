// F15-01 smart-home rules JSON file import (WU-168): file checks run before reading and imported text
// reuses the existing rules JSON parser; nothing is auto-saved or uploaded.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SMART_RULES_FILE_MAX_BYTES, checkSmartRulesFile, parseSmartRulesJson, serializeSmartRules,
} from '../src/lib/smartHome.ts';

test('F15-01 rules file checks accept .json up to 64 KiB and reject other names or sizes (WU-168)', () => {
  assert.equal(SMART_RULES_FILE_MAX_BYTES, 64 * 1024);
  assert.deepEqual(checkSmartRulesFile({ name: 'rules.json', size: 10 }), { ok: true });
  assert.deepEqual(checkSmartRulesFile({ name: 'RULES.JSON', size: SMART_RULES_FILE_MAX_BYTES }), { ok: true });
  assert.deepEqual(checkSmartRulesFile({ name: 'rules.txt', size: 10 }), { ok: false, error: '请选择 .json 格式的规则文件' });
  assert.deepEqual(checkSmartRulesFile({ name: 'rules', size: 10 }), { ok: false, error: '请选择 .json 格式的规则文件' });
  assert.deepEqual(checkSmartRulesFile({ name: 'rules.json', size: 0 }), { ok: false, error: '规则文件为空' });
  assert.deepEqual(checkSmartRulesFile({ name: 'rules.json' }), { ok: false, error: '规则文件为空' });
  assert.deepEqual(checkSmartRulesFile({ name: 'rules.json', size: Number.NaN }), { ok: false, error: '规则文件为空' });
  assert.deepEqual(checkSmartRulesFile({ name: 'rules.json', size: SMART_RULES_FILE_MAX_BYTES + 1 }), {
    ok: false, error: '规则文件过大（最多 64 KiB）',
  });
});

test('F15-01 imported rules text round-trips through parse and canonical serialization (WU-168)', () => {
  const rules = [{
    id: 'fall-light', name: '跌倒开灯', enabled: true,
    trigger: { type: 'fall' as const, minSeverity: 'severe' as const, roomId: 'living' },
    actions: [{ deviceId: 'living-light', command: 'on' as const }], cooldownS: 60,
  }];
  const text = serializeSmartRules(rules);
  assert.deepEqual(checkSmartRulesFile({ name: 'export.json', size: text.length }), { ok: true });
  const parsed = parseSmartRulesJson(text);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.deepEqual(parsed.rules, rules);
  assert.equal(serializeSmartRules(parsed.rules), text, 'canonical draft matches the exported file');
  const bad = parseSmartRulesJson('{"rules":[{"id":"x"}]}');
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.match(bad.error, /^规则不合法：/);
});
