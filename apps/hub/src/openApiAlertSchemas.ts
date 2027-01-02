// Response component schemas for the alert routes (F15-03 / F8-04, WU-264).
// Pure JSON Schema objects mirrored from `packages/protocol/src/messages.ts`; no runtime I/O.

const ANOMALY_TYPES = [
  'fall', 'apnea', 'bradypnea', 'tachypnea', 'intrusion', 'stranger', 'night-out-of-bed',
  'immobility', 'in-bed-too-long', 'toilet-timeout', 'no-activity', 'sensor-offline',
  'sensor-abnormal', 'routine-deviation',
] as const;
const severity = { type: 'string', enum: ['info', 'warning', 'severe', 'critical'] } as const;
const point = {
  type: 'array', prefixItems: [{ type: 'number' }, { type: 'number' }], minItems: 2, maxItems: 2,
  description: '[x, y] 平面坐标（米）',
} as const;

export const ALERT_RESPONSE_SCHEMAS: Record<string, Record<string, unknown>> = {
  AlertRecord: {
    type: 'object',
    required: ['id', 'type', 'severity', 'status', 'recurrences', 'raisedAt', 'message', 'evidence', 'modalities', 'suppressed'],
    properties: {
      id: { type: 'string' },
      type: { type: 'string', enum: [...ANOMALY_TYPES] },
      severity,
      status: { type: 'string', enum: ['open', 'acknowledged', 'closed'] },
      recurrences: { type: 'integer', minimum: 0, description: '清除后在冷却期内再次触发并复用的次数（F7-05）' },
      raisedAt: { type: 'number' },
      escalatedAt: { type: 'number' },
      clearedAt: { type: 'number' },
      acknowledgedAt: { type: 'number' },
      acknowledgedBy: { type: 'string' },
      note: { type: 'string' },
      trackId: { type: 'integer' },
      pos: point,
      roomId: { type: 'string' },
      residentId: { type: 'string' },
      message: { type: 'string' },
      evidence: { type: 'array', items: { type: 'string' } },
      modalities: { type: 'array', items: { type: 'string' } },
      advice: { type: 'string', description: '给家属的一句处置建议（F7-06）；告警结束后不再带' },
      snapshot: {
        type: 'object',
        required: ['takenAt', 't', 'tracks'],
        description: '告警时刻的场景状态快照（隐私保全：仅位置与姿态，不含影像或人脸；F7-06）',
        properties: {
          takenAt: { type: 'string' },
          t: { type: 'number' },
          tracks: {
            type: 'array', maxItems: 16,
            items: {
              type: 'object',
              required: ['trackId', 'x', 'y', 'posture'],
              properties: {
                trackId: { type: 'integer' }, roomId: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' },
                posture: { type: 'string', enum: ['standing', 'sitting', 'lying', 'fallen'] }, inBed: { type: 'boolean' },
              },
            },
          },
        },
      },
      vitalTrend: {
        type: 'array', maxItems: 2,
        description: '告警关联人员的近期呼吸/心率序列（每条最多 60 点；无关联人员时为空数组；F7-06）',
        items: {
          type: 'object',
          required: ['metric', 'points'],
          properties: {
            metric: { type: 'string', enum: ['rrBpm', 'hrBpm'] },
            points: {
              type: 'array', maxItems: 60,
              items: { type: 'object', required: ['t', 'value'], properties: { t: { type: 'number' }, value: { type: 'number' } } },
            },
          },
        },
      },
      suppressed: { type: 'boolean', description: '疑似同一告警的重复读数：保留但不推送' },
    },
  },
  AlertRecordList: {
    type: 'array',
    items: { $ref: '#/components/schemas/AlertRecord' },
    description: '进行中告警在前（按严重度/时间），其后为最近关闭的告警',
  },
  AlertsIngestResponse: {
    type: 'object',
    required: ['ok', 'changed', 'alerts'],
    properties: {
      ok: { type: 'boolean', description: '成功时恒为 true' },
      changed: { type: 'integer', minimum: 0, description: '本次 ingest 改变/新增的告警条数' },
      alerts: { type: 'array', items: { $ref: '#/components/schemas/AlertRecord' } },
    },
  },
  AlertAckResponse: {
    type: 'object',
    required: ['ok', 'alert'],
    properties: {
      ok: { type: 'boolean', description: '成功时恒为 true' },
      alert: { $ref: '#/components/schemas/AlertRecord' },
    },
  },
};
