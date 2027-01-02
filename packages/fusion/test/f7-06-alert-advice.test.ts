// F7-06 富内容告警（WU-279，审计 R1-C-03 / K26）：每条规则在 raised / escalated 时给家属一句“建议做什么”，
// cleared 不带建议。口径见 SRS-NFR §8.7：非专业家属看得懂、说清发生了什么、在哪、建议做什么。
import assert from 'node:assert/strict';
import test from 'node:test';
import type { AnomalyEvent } from '@hearth/fusion';
import { DRILLS } from '@hearth/spec';
import { demoScene, events, handPlan, play } from './drills.ts';

const scene = demoScene();
// RED-CAST: AnomalyEvent has no `advice` before the fix.
const adviceOf = (event: AnomalyEvent): unknown => (event as unknown as { advice?: unknown }).advice;

test('F7-06 every raised or escalated anomaly carries one sentence of advice, and cleared ones carry none', () => {
  const seen = new Map<string, string>();
  for (const drill of DRILLS) {
    const steps = play(scene, handPlan(scene), drill, 1);
    for (const event of events(steps)) {
      const advice = adviceOf(event);
      if (event.phase === 'cleared') {
        assert.equal(advice, undefined, `${event.type} 清除后不应再带建议：${String(advice)}`);
        continue;
      }
      assert.equal(typeof advice, 'string', `${event.type} ${event.phase} 缺少处置建议`);
      const text = advice as string;
      assert.ok(text.trim().length >= 8 && text.length <= 80, `${event.type} 的建议应是一句话：${text}`);
      if (event.phase === 'raised') seen.set(event.type, text);
    }
  }
  assert.ok(seen.has('fall'), '夹具：演练里有跌倒');
  assert.ok(seen.has('apnea'), '夹具：演练里有呼吸暂停');
  assert.notEqual(seen.get('fall'), seen.get('apnea'), '不同规则的建议不同');
  assert.ok(!/^(请|应)?(立即|马上)(搬|扶|拉)/.test(seen.get('fall') ?? ''), '跌倒建议不叫家属立即搬动');
});
