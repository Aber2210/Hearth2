// Response component schemas for the drill routes (F15-03 / F14, WU-266).
// Pure JSON Schema objects mirrored from `packages/protocol/src/messages.ts` and `drillReport.ts`; no runtime I/O.

const MODES = ['care', 'away', 'night', 'privacy', 'drill'] as const;
const EXPECT_ALERTS = ['fall', 'apnea', 'intrusion', 'none', 'in-bed-too-long', 'toilet-timeout', 'night-out-of-bed', 'immobility'] as const;
const ANOMALY_TYPES = [
  'fall', 'apnea', 'bradypnea', 'tachypnea', 'intrusion', 'stranger', 'night-out-of-bed',
  'immobility', 'in-bed-too-long', 'toilet-timeout', 'no-activity', 'sensor-offline',
  'sensor-abnormal', 'routine-deviation',
] as const;
const severity = { type: 'string', enum: ['info', 'warning', 'severe', 'critical'] } as const;
const anomalyType = { type: 'string', enum: [...ANOMALY_TYPES] } as const;
const reportRef = { $ref: '#/components/schemas/DrillReport' } as const;

export const DRILL_RESPONSE_SCHEMAS: Record<string, Record<string, unknown>> = {
  DrillSummary: {
    type: 'object',
    required: ['id', 'name', 'description', 'mode', 'durationS', 'expectAlert'],
    properties: {
      id: { type: 'string' },
      name: { type: 'string' },
      description: { type: 'string' },
      mode: { type: 'string', enum: [...MODES] },
      durationS: { type: 'number', exclusiveMinimum: 0 },
      expectAlert: { type: 'string', enum: [...EXPECT_ALERTS] },
    },
  },
  DrillSummaryList: {
    type: 'array',
    items: { $ref: '#/components/schemas/DrillSummary' },
  },
  DrillReportAlert: {
    type: 'object',
    required: ['type', 'count', 'firstAtS', 'severity'],
    properties: {
      type: anomalyType,
      count: { type: 'integer', minimum: 1 },
      firstAtS: { type: 'number', minimum: 0 },
      severity,
    },
  },
  DrillReport: {
    type: 'object',
    required: [
      'drillId', 'name', 'mode', 'expectAlert', 'startedAt', 'endedAt', 'reason', 'durationS', 'elapsedS',
      'expectedRaises', 'falsePositives', 'falsePositiveTypes', 'recall', 'latencyS', 'pass', 'alerts',
    ],
    properties: {
      drillId: { type: 'string' },
      name: { type: 'string' },
      mode: { type: 'string', enum: [...MODES] },
      expectAlert: { type: 'string', enum: [...EXPECT_ALERTS] },
      startedAt: { type: 'string' },
      endedAt: { type: 'string' },
      reason: { type: 'string', description: '用户停止/切换演练/循环回绕/隐私暂停/看门狗停止' },
      durationS: { type: 'number', minimum: 0 },
      elapsedS: { type: 'number', minimum: 0 },
      expectedRaises: { type: 'integer', minimum: 0 },
      falsePositives: { type: 'integer', minimum: 0 },
      falsePositiveTypes: { type: 'array', items: anomalyType },
      recall: { type: ['number', 'null'], minimum: 0, maximum: 1, description: '期望告警是否命中（1/0），负对照为 null' },
      latencyS: { type: ['number', 'null'], minimum: 0, description: '期望告警首次触发的模拟秒；未命中或负对照为 null' },
      pass: { type: 'boolean' },
      alerts: { type: 'array', items: { $ref: '#/components/schemas/DrillReportAlert' } },
    },
  },
  DrillReportResponse: {
    type: 'object',
    required: ['at', 'report'],
    properties: {
      at: { type: 'string' },
      report: { anyOf: [reportRef, { type: 'null' }] },
    },
  },
  DrillReportListResponse: {
    type: 'object',
    required: ['at', 'reports'],
    properties: {
      at: { type: 'string' },
      reports: { type: 'array', items: reportRef },
    },
  },
  DrillReportClearResponse: {
    type: 'object',
    required: ['ok', 'cleared', 'at'],
    properties: {
      ok: { type: 'boolean', description: '成功时恒为 true' },
      cleared: { type: 'integer', minimum: 0 },
      at: { type: 'string' },
    },
  },
  DrillReportDeleteResponse: {
    type: 'object',
    required: ['ok', 'removed', 'remaining', 'at'],
    properties: {
      ok: { type: 'boolean', description: '成功时恒为 true' },
      removed: reportRef,
      remaining: { type: 'integer', minimum: 0 },
      at: { type: 'string' },
    },
  },
  DrillStatus: {
    type: 'object',
    required: ['id', 'seed', 'elapsedS'],
    properties: {
      id: { type: 'string' },
      seed: { type: 'integer' },
      elapsedS: { type: 'number', minimum: 0 },
    },
  },
  DrillStartResponse: {
    type: 'object',
    required: ['ok', 'drill'],
    properties: {
      ok: { type: 'boolean', description: '成功时恒为 true' },
      drill: { $ref: '#/components/schemas/DrillStatus' },
    },
  },
  DrillStopResponse: {
    type: 'object',
    required: ['ok', 'drill'],
    properties: {
      ok: { type: 'boolean', description: '成功时恒为 true' },
      drill: { type: 'null' },
    },
  },
};
