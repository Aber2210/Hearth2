// Response component schemas for the smart-home routes (F15-03 / F15-01, WU-263).
// Pure JSON Schema objects mirrored from `packages/protocol/src/smartHome.ts`; no runtime I/O.

const id = { type: 'string', minLength: 1, maxLength: 64, pattern: '^[A-Za-z0-9._-]+$' } as const;
const command = { type: 'string', enum: ['on', 'off', 'open', 'close'] } as const;
const severity = { type: 'string', enum: ['info', 'warning', 'severe', 'critical'] } as const;
const ANOMALY_TYPES = [
  'fall', 'apnea', 'bradypnea', 'tachypnea', 'intrusion', 'stranger', 'night-out-of-bed',
  'immobility', 'in-bed-too-long', 'toilet-timeout', 'no-activity', 'sensor-offline',
  'sensor-abnormal', 'routine-deviation',
] as const;
const anomalyType = { type: 'string', enum: [...ANOMALY_TYPES] } as const;

export const SMART_HOME_RESPONSE_SCHEMAS: Record<string, Record<string, unknown>> = {
  SmartDevice: {
    type: 'object',
    required: ['id', 'name', 'kind', 'level'],
    properties: {
      id,
      name: { type: 'string', minLength: 1, maxLength: 64 },
      kind: { type: 'string', enum: ['light', 'gas-valve', 'curtain'] },
      roomId: { type: 'string', minLength: 1, maxLength: 64 },
      level: { type: 'integer', minimum: 0, maximum: 100, description: '0–100（off/close … on/open，窗帘为开启百分比）' },
      lastCommand: command,
      updatedAt: { type: 'string' },
    },
  },
  SmartRuleTrigger: {
    type: 'object',
    required: ['type'],
    properties: {
      type: { type: 'string', enum: ['any', ...ANOMALY_TYPES] },
      minSeverity: severity,
      roomId: { type: 'string', minLength: 1, maxLength: 64 },
    },
  },
  SmartRuleAction: {
    type: 'object',
    required: ['deviceId', 'command'],
    properties: { deviceId: id, command },
  },
  SmartRule: {
    type: 'object',
    required: ['id', 'name', 'enabled', 'trigger', 'actions'],
    properties: {
      id,
      name: { type: 'string', minLength: 1, maxLength: 64 },
      enabled: { type: 'boolean' },
      trigger: { $ref: '#/components/schemas/SmartRuleTrigger' },
      actions: { type: 'array', minItems: 1, maxItems: 8, items: { $ref: '#/components/schemas/SmartRuleAction' } },
      cooldownS: { type: 'integer', minimum: 0, maximum: 86400, description: '同一规则两次触发最小告警时间间隔（秒，0/省略为不限制）' },
    },
  },
  SmartExecution: {
    type: 'object',
    required: [
      'id', 'ruleId', 'ruleName', 'alertId', 'alertType', 'alertSeverity',
      'deviceId', 'command', 'ok', 'detail', 'at', 'drill',
    ],
    properties: {
      id: { type: 'string' },
      ruleId: { type: 'string' },
      ruleName: { type: 'string' },
      alertId: { type: 'string' },
      alertType: anomalyType,
      alertSeverity: severity,
      deviceId: { type: 'string' },
      command,
      ok: { type: 'boolean', description: '模拟执行器恒为 true' },
      detail: { type: 'string', description: '状态变更中文摘要（如 `level 100 → 0`）' },
      at: { type: 'string' },
      drill: { type: 'boolean' },
    },
  },
  SmartHomeSnapshot: {
    type: 'object',
    required: ['at', 'driver', 'devices', 'rules', 'executions'],
    properties: {
      at: { type: 'string' },
      driver: { type: 'string', enum: ['virtual'], description: '当前仅模拟执行器（真实 Matter/HomeKit 未实现）' },
      devices: { type: 'array', items: { $ref: '#/components/schemas/SmartDevice' } },
      rules: { type: 'array', maxItems: 64, items: { $ref: '#/components/schemas/SmartRule' } },
      executions: { type: 'array', items: { $ref: '#/components/schemas/SmartExecution' } },
    },
  },
  SmartCommandResponse: {
    type: 'object',
    required: ['at', 'ok', 'device'],
    properties: {
      at: { type: 'string' },
      ok: { type: 'boolean', description: '成功时恒为 true' },
      device: { $ref: '#/components/schemas/SmartDevice' },
    },
  },
};
