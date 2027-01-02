// Response component schemas for the owner-only ops routes (F15-03 / F13-04, WU-258).
// Pure JSON Schema objects mirrored from `packages/protocol/src/ops.ts`; no runtime I/O.

const number = { type: 'number' } as const;
const string = { type: 'string' } as const;

export const OPS_RESPONSE_SCHEMAS: Record<string, Record<string, unknown>> = {
  OpsRetention: {
    type: 'object',
    required: ['eventDays', 'auditDays', 'tempPhotoMinutes'],
    properties: { eventDays: number, auditDays: number, tempPhotoMinutes: number },
  },
  OpsCheck: {
    type: 'object',
    required: ['name', 'ok'],
    properties: {
      name: { type: 'string', description: '检查项名称（audit_chain/alerts_chain/replay_chain/event_loop/watchdog）' },
      ok: { type: 'boolean' },
      detail: { type: 'string', description: '失败或附加说明（可选）' },
    },
  },
  OpsDrillRef: {
    type: 'object',
    required: ['id', 'seed', 'elapsedS'],
    properties: { id: string, seed: number, elapsedS: number },
  },
  OpsWatchdogSnapshot: {
    type: 'object',
    required: ['enabled', 'stallMs', 'checkEveryMs', 'lagMs', 'maxLagMs', 'stalled', 'recoveries', 'checks'],
    properties: {
      enabled: { type: 'boolean', description: '启用时恒为 true' },
      stallMs: number,
      checkEveryMs: number,
      lagMs: number,
      maxLagMs: number,
      stalled: { type: 'boolean' },
      recoveries: number,
      lastStallReason: string,
      lastStallMs: number,
      tickAgeMs: number,
      checks: number,
    },
  },
  OpsDiagnosticsMetrics: {
    type: 'object',
    required: ['uptimeS', 'startedAt', 'node', 'memory', 'mode', 'drill', 'viewers', 'alerts', 'journal', 'replay', 'steps', 'watchdog'],
    properties: {
      uptimeS: number,
      startedAt: string,
      node: string,
      memory: {
        type: 'object',
        required: ['rssBytes', 'heapUsedBytes', 'heapTotalBytes'],
        properties: { rssBytes: number, heapUsedBytes: number, heapTotalBytes: number },
      },
      mode: string,
      drill: { anyOf: [{ $ref: '#/components/schemas/OpsDrillRef' }, { type: 'null' }] },
      viewers: number,
      alerts: {
        type: 'object',
        required: ['total', 'open', 'acknowledged', 'closed', 'suppressed'],
        properties: {
          total: number, open: number, acknowledged: number, closed: number, suppressed: number,
        },
      },
      journal: {
        type: 'object',
        required: ['auditLines', 'alertLines'],
        properties: { auditLines: number, alertLines: number },
      },
      replay: {
        type: 'object',
        required: ['runs', 'frames', 'bytes'],
        properties: { runs: number, frames: number, bytes: number },
      },
      steps: number,
      lastTickAgeMs: number,
      watchdog: { anyOf: [{ $ref: '#/components/schemas/OpsWatchdogSnapshot' }, { type: 'null' }] },
    },
  },
  OpsDiagnosticsResponse: {
    type: 'object',
    required: ['ok', 'at', 'status', 'checks', 'metrics'],
    properties: {
      ok: { type: 'boolean', description: '成功时恒为 true' },
      at: string,
      status: { type: 'string', enum: ['ok', 'degraded'] },
      checks: { type: 'array', items: { $ref: '#/components/schemas/OpsCheck' } },
      metrics: { $ref: '#/components/schemas/OpsDiagnosticsMetrics' },
    },
  },
  OpsLogLine: {
    type: 'object',
    required: ['at', 'kind', 'data', 'prev', 'hash'],
    properties: {
      at: string,
      kind: { type: 'string', minLength: 1 },
      data: { type: 'object', additionalProperties: true },
      prev: string,
      hash: string,
    },
  },
  OpsLogsResponse: {
    type: 'object',
    required: ['ok', 'at', 'kind', 'total', 'lines'],
    properties: {
      ok: { type: 'boolean', description: '成功时恒为 true' },
      at: string,
      kind: { type: 'string', enum: ['audit', 'alerts'] },
      total: number,
      matched: { type: 'integer', minimum: 0, description: '命中 q 关键词的日志行数（WU-256）' },
      offset: { type: 'integer', minimum: 0 },
      limit: { type: 'integer', minimum: 1 },
      lines: { type: 'array', items: { $ref: '#/components/schemas/OpsLogLine' } },
    },
  },
  OpsTraceSpan: {
    type: 'object',
    required: ['traceId', 'method', 'path', 'status', 'startedAt', 'durationMs'],
    properties: {
      traceId: { type: 'string', minLength: 1 },
      method: { type: 'string', minLength: 1 },
      path: { type: 'string', minLength: 1 },
      status: number,
      startedAt: string,
      durationMs: number,
    },
  },
  OpsTracesResponse: {
    type: 'object',
    required: ['ok', 'at', 'total', 'stored', 'maxEntries', 'spans'],
    properties: {
      ok: { type: 'boolean', description: '成功时恒为 true' },
      at: string,
      total: number,
      stored: number,
      matched: { type: 'integer', minimum: 0, description: '命中 q 关键词的跨度数（WU-256）' },
      maxEntries: number,
      offset: { type: 'integer', minimum: 0 },
      limit: { type: 'integer', minimum: 1 },
      spans: { type: 'array', items: { $ref: '#/components/schemas/OpsTraceSpan' } },
    },
  },
  OpsConfigBackup: {
    type: 'object',
    required: ['format', 'exportedAt', 'retention', 'notifyPolicy', 'consents'],
    properties: {
      format: { type: 'integer', description: '备份格式版本，当前为 1' },
      exportedAt: string,
      retention: { $ref: '#/components/schemas/OpsRetention' },
      notifyPolicy: { type: 'object', additionalProperties: true, description: '通知策略（NotifyPolicySchema）' },
      consents: {
        type: 'array', maxItems: 1000,
        items: { type: 'object', additionalProperties: true, description: '本地同意记录（ConsentRecord）' },
      },
      checksum: { type: 'string', pattern: '^[0-9a-f]{64}$', description: '非 checksum 字段规范化 JSON 的 SHA-256（旧备份可省略）' },
    },
  },
  OpsBackupResponse: {
    type: 'object',
    required: ['ok', 'at', 'backup'],
    properties: {
      ok: { type: 'boolean', description: '成功时恒为 true' },
      at: string,
      backup: { $ref: '#/components/schemas/OpsConfigBackup' },
    },
  },
  OpsRestoreSummary: {
    type: 'object',
    required: ['format', 'exportedAt', 'retention', 'channels', 'escalationSteps', 'consentsInBackup', 'consentsAdded'],
    properties: {
      format: { type: 'integer', description: '恢复的备份格式版本（1）' },
      exportedAt: string,
      retention: { $ref: '#/components/schemas/OpsRetention' },
      channels: number,
      escalationSteps: number,
      consentsInBackup: number,
      consentsAdded: number,
    },
  },
  OpsRestoreResponse: {
    type: 'object',
    required: ['ok', 'at', 'restored'],
    properties: {
      ok: { type: 'boolean', description: '成功时恒为 true' },
      at: string,
      restored: { $ref: '#/components/schemas/OpsRestoreSummary' },
    },
  },
};
