// F7-06 富内容告警（WU-279）：处置建议 `advice` 是可选字段，随异常事件与告警记录在协议里往返，缺省不报错。
import assert from 'node:assert/strict';
import test from 'node:test';
import { AlertRecordSchema, AnomalyEventSchema } from '../src/index.ts';

const ADVICE = '立即到床边查看呼吸，呼叫并轻拍肩膀；没有回应马上拨打急救电话';

test('F7-06 advice travels on anomaly events and alert records, and stays optional', () => {
  const event = AnomalyEventSchema.parse({
    id: 'apnea:1', type: 'apnea', severity: 'critical', phase: 'raised', t: 58,
    message: '呼吸暂停', evidence: ['持续 12 秒'], modalities: ['射频'], advice: ADVICE,
  });
  // RED-CAST: the schema drops `advice` before the fix.
  assert.equal((event as unknown as { advice?: unknown }).advice, ADVICE);

  const record = AlertRecordSchema.parse({
    id: 'apnea:1', type: 'apnea', severity: 'critical', status: 'open', recurrences: 0, raisedAt: 58,
    message: '呼吸暂停', evidence: ['持续 12 秒'], modalities: ['射频'], suppressed: false, advice: ADVICE,
  });
  assert.equal((record as unknown as { advice?: unknown }).advice, ADVICE);

  assert.equal((AnomalyEventSchema.parse({ ...event, advice: undefined }) as unknown as { advice?: unknown }).advice, undefined);
});
