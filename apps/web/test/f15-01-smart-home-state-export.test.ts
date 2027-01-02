// F15-01 smart-home full snapshot export (WU-163): deterministic JSON envelope around devices, rules and
// executions for offline audit/backup; reset itself is a gateway API covered by hub tests.
import assert from 'node:assert/strict';
import test from 'node:test';
import { SmartHomeSnapshotSchema } from '@hearth/protocol';
import { serializeSmartHomeSnapshot } from '../src/lib/smartHome.ts';

const SNAPSHOT = SmartHomeSnapshotSchema.parse({
  at: '2026-12-22T04:30:00.000Z',
  driver: 'virtual',
  devices: [
    { id: 'living-light', name: '客厅灯', kind: 'light', roomId: 'living', level: 100, lastCommand: 'on', updatedAt: '2026-12-22T04:29:00.000Z' },
    { id: 'kitchen-valve', name: '厨房燃气阀', kind: 'gas-valve', roomId: 'kitchen', level: 0 },
  ],
  rules: [{
    id: 'fall-light', name: '跌倒开灯', enabled: true,
    trigger: { type: 'fall', minSeverity: 'severe', roomId: 'living' },
    actions: [{ deviceId: 'living-light', command: 'on' }], cooldownS: 60,
  }],
  executions: [{
    id: 'exec-3', ruleId: 'fall-light', ruleName: '跌倒开灯', alertId: 'a1', alertType: 'fall', alertSeverity: 'severe',
    deviceId: 'living-light', command: 'on', ok: true, detail: '开灯：level 0 → 100', at: '2026-12-22T04:29:00.000Z', drill: false,
  }],
});
const EMPTY = SmartHomeSnapshotSchema.parse({
  at: '2026-12-22T05:00:00.000Z', driver: 'virtual', devices: [], rules: [], executions: [],
});

test('F15-01 snapshot export wraps the complete state in deterministic pretty JSON (WU-163)', () => {
  const text = serializeSmartHomeSnapshot(SNAPSHOT);
  assert.equal(text, serializeSmartHomeSnapshot(SNAPSHOT));
  assert.ok(text.startsWith('{\n  "schemaVersion": 1,'));
  const raw = JSON.parse(text) as { schemaVersion: number; exportedAt: string; snapshot: unknown };
  assert.equal(raw.schemaVersion, 1);
  assert.equal(raw.exportedAt, '2026-12-22T04:30:00.000Z');
  assert.deepEqual(raw.snapshot, SNAPSHOT);
  assert.deepEqual(SmartHomeSnapshotSchema.parse(raw.snapshot), SNAPSHOT);
  const parsed = raw as unknown as { snapshot: { devices: { level: number }[] } };
  parsed.snapshot.devices[0]!.level = 0;
  assert.equal(SNAPSHOT.devices[0]?.level, 100, 'parsed export does not alias the source snapshot');
  assert.ok(serializeSmartHomeSnapshot(SNAPSHOT).includes('"level": 100'));
});

test('F15-01 snapshot export accepts empty devices, rules and executions (WU-163)', () => {
  const raw = JSON.parse(serializeSmartHomeSnapshot(EMPTY)) as {
    schemaVersion: number; exportedAt: string; snapshot: { at: string; devices: unknown[]; rules: unknown[]; executions: unknown[] };
  };
  assert.equal(raw.schemaVersion, 1);
  assert.equal(raw.exportedAt, EMPTY.at);
  assert.deepEqual(raw.snapshot, EMPTY);
  assert.deepEqual(raw.snapshot.devices, []);
  assert.deepEqual(raw.snapshot.rules, []);
  assert.deepEqual(raw.snapshot.executions, []);
});
