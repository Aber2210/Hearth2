// F3-07 runtime advisory history single-cycle remove view helpers (WU-192): stable cycle keys, mapping a
// filtered row back to its original newest-first index, removal notice and protocol schema checks.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { RuntimeAdvisoryHistoryRecord } from '@hearth/protocol';
import { RuntimeHistoryRemoveInputSchema, RuntimeHistoryRemoveResponseSchema } from '@hearth/protocol';
import {
  describeRuntimeHistoryRemoved, originalRuntimeHistoryIndex, runtimeHistoryKey,
} from '../src/lib/runtime.ts';

const entry = (patch: Partial<RuntimeAdvisoryHistoryRecord> = {}): RuntimeAdvisoryHistoryRecord => ({
  id: 'zone-degraded:living', type: 'zone-degraded', zoneId: 'living', zoneName: '客厅',
  raisedAt: 610, clearedAt: 910, baseline: 0.8, quality: 0.4, dropRatio: 0.5, reports: 6,
  clearedQuality: 0.8, suggestions: [], ...patch,
});
const NEWEST = entry();
const OLDER = entry({ raisedAt: 410, clearedAt: 710, zoneId: 'hall', zoneName: '走廊' });
const HISTORY = [NEWEST, OLDER];

test('F3-07 runtime history keys and original indices survive filtering (WU-192)', () => {
  assert.equal(runtimeHistoryKey(NEWEST), 'zone-degraded:living|living|610');
  assert.notEqual(runtimeHistoryKey(NEWEST), runtimeHistoryKey(OLDER));
  assert.notEqual(runtimeHistoryKey(NEWEST), runtimeHistoryKey(entry({ raisedAt: 611 })));
  assert.equal(originalRuntimeHistoryIndex(HISTORY, NEWEST), 0);
  assert.equal(originalRuntimeHistoryIndex(HISTORY, OLDER), 1);
  assert.equal(originalRuntimeHistoryIndex(HISTORY, { ...OLDER }), 1, 'matches by id, zone and raisedAt');
  assert.equal(originalRuntimeHistoryIndex(HISTORY, entry({ raisedAt: 999 })), -1);
  assert.equal(originalRuntimeHistoryIndex([OLDER], NEWEST), -1);
  assert.equal(originalRuntimeHistoryIndex(undefined, NEWEST), -1);
  assert.equal(originalRuntimeHistoryIndex([], NEWEST), -1);
  assert.equal(runtimeHistoryKey(NEWEST), runtimeHistoryKey(entry_existing_key()));

  function entry_existing_key(): RuntimeAdvisoryHistoryRecord {
    return entry();
  }

  assert.equal(
    describeRuntimeHistoryRemoved(NEWEST, 0),
    '已删除建议历史「客厅」（t=610.0 s 触发）；剩余 0 条，已学基线与未清除建议保持不变。',
  );
  assert.equal(
    describeRuntimeHistoryRemoved(OLDER, 3),
    '已删除建议历史「走廊」（t=410.0 s 触发）；剩余 3 条，已学基线与未清除建议保持不变。',
  );
});

test('F3-07 runtime history remove schemas accept valid payloads and reject malformed ones (WU-192)', () => {
  assert.deepEqual(RuntimeHistoryRemoveInputSchema.parse({ index: 0 }), { index: 0 });
  assert.deepEqual(RuntimeHistoryRemoveInputSchema.parse({ index: 2 }), { index: 2 });
  for (const bad of [{ index: -1 }, { index: 1.5 }, { index: '0' }, {}, { index: null }]) {
    assert.equal(RuntimeHistoryRemoveInputSchema.safeParse(bad).success, false, JSON.stringify(bad));
  }

  const parsed = RuntimeHistoryRemoveResponseSchema.parse({
    ok: true, removed: NEWEST, remaining: 1, at: '2026-12-22T12:00:00.000Z',
  });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.removed.raisedAt, 610);
  assert.equal(parsed.remaining, 1);
  for (const bad of [
    { ok: false, removed: NEWEST, remaining: 1, at: 'x' },
    { ok: true, removed: NEWEST, remaining: -1, at: 'x' },
    { ok: true, removed: { ...NEWEST, suggestions: undefined }, remaining: 0, at: 'x' },
    { ok: true, remaining: 0, at: 'x' },
    { ok: true, removed: NEWEST, remaining: 0 },
  ]) {
    assert.equal(RuntimeHistoryRemoveResponseSchema.safeParse(bad).success, false, JSON.stringify(bad));
  }
});
