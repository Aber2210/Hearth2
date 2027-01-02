// F8-06 回放（WU-279，审计 R1-C-08）：回放面板与告警面板对“回放中能否处置”必须说同一件事——
// 回放中的告警只读、不可处置（告警面板与通知面板在回放态收起操作入口）。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = (relative: string): string => readFileSync(new URL(relative, import.meta.url), 'utf8');

test('F8-06 the replay panel agrees with the alert panel: alerts in replay are read-only', () => {
  const replay = source('../src/components/ReplayPanel.tsx');
  assert.ok(
    !replay.includes('告警处置、演练与模式操作仍作用于实时状态'),
    '回放面板仍称回放中可以处置告警，与告警面板的“只读不可处置”互斥',
  );
  assert.ok(replay.includes('只读不可处置'), '回放面板应与告警面板用同一句话：只读不可处置');
});
