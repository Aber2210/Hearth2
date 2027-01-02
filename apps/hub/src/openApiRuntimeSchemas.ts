// Response component schemas for the runtime self-adaptation routes (F15-03 / F3-07, WU-265).
// Pure JSON Schema objects mirrored from `packages/protocol/src/runtime.ts`; no runtime I/O.

const point = {
  type: 'array', prefixItems: [{ type: 'number' }, { type: 'number' }], minItems: 2, maxItems: 2,
  description: '[x, y] 平面坐标（米）',
} as const;
const suggestion = { $ref: '#/components/schemas/RuntimeSuggestion' } as const;

export const RUNTIME_RESPONSE_SCHEMAS: Record<string, Record<string, unknown>> = {
  RuntimeSuggestion: {
    type: 'object',
    required: ['kind', 'zoneId', 'zoneName', 'fromQ', 'toQ', 'reason'],
    properties: {
      kind: { type: 'string', enum: ['relocate', 'retune', 'add'] },
      zoneId: { type: 'string' },
      zoneName: { type: 'string' },
      placementId: { type: 'string' },
      techId: { type: 'string' },
      mount: { type: 'string' },
      pos: point,
      heightM: { type: 'number' },
      yawDeg: { type: 'number' },
      tiltDeg: { type: 'number' },
      parameter: { type: 'string' },
      fromQ: { type: 'number' },
      toQ: { type: 'number' },
      reason: { type: 'string' },
    },
  },
  RuntimeAdvisory: {
    type: 'object',
    required: ['id', 'type', 'phase', 't', 'zoneId', 'zoneName', 'baseline', 'quality', 'dropRatio', 'reports', 'suggestions'],
    properties: {
      id: { type: 'string' },
      type: { type: 'string', enum: ['zone-degraded'] },
      phase: { type: 'string', enum: ['raised', 'cleared'] },
      t: { type: 'number' },
      zoneId: { type: 'string' },
      zoneName: { type: 'string' },
      baseline: { type: 'number' },
      quality: { type: 'number' },
      dropRatio: { type: 'number' },
      reports: { type: 'number' },
      suggestions: { type: 'array', items: suggestion },
    },
  },
  RuntimeAdvisoryHistory: {
    type: 'object',
    required: ['id', 'type', 'zoneId', 'zoneName', 'raisedAt', 'baseline', 'quality', 'dropRatio', 'reports', 'suggestions'],
    properties: {
      id: { type: 'string' },
      type: { type: 'string', enum: ['zone-degraded'] },
      zoneId: { type: 'string' },
      zoneName: { type: 'string' },
      raisedAt: { type: 'number' },
      clearedAt: { type: 'number' },
      baseline: { type: 'number' },
      quality: { type: 'number' },
      dropRatio: { type: 'number' },
      reports: { type: 'number' },
      clearedQuality: { type: 'number' },
      suggestions: { type: 'array', items: suggestion },
    },
  },
  RuntimeZoneView: {
    type: 'object',
    required: ['zoneId', 'zoneName', 'status', 'reports', 'baselineProgress', 'degradedWindows'],
    properties: {
      zoneId: { type: 'string' },
      zoneName: { type: 'string' },
      status: { type: 'string', enum: ['learning', 'ok', 'degraded', 'insufficient'] },
      baseline: { type: 'number' },
      quality: { type: 'number' },
      dropRatio: { type: 'number' },
      reports: { type: 'number' },
      baselineProgress: { type: 'number' },
      degradedWindows: { type: 'number' },
    },
  },
  RuntimeMapRoom: {
    type: 'object',
    required: ['id', 'name', 'polygon'],
    properties: {
      id: { type: 'string' },
      name: { type: 'string' },
      polygon: { type: 'array', minItems: 3, items: point },
    },
  },
  RuntimeMap: {
    type: 'object',
    required: ['size', 'rooms', 'entries'],
    properties: {
      size: point,
      rooms: { type: 'array', items: { $ref: '#/components/schemas/RuntimeMapRoom' } },
      entries: { type: 'array', items: point },
    },
  },
  RuntimeAdaptationResponse: {
    type: 'object',
    required: ['at', 'zones', 'advisories'],
    properties: {
      at: { type: 'string' },
      zones: { type: 'array', items: { $ref: '#/components/schemas/RuntimeZoneView' } },
      advisories: { type: 'array', items: { $ref: '#/components/schemas/RuntimeAdvisory' } },
      history: { type: 'array', items: { $ref: '#/components/schemas/RuntimeAdvisoryHistory' } },
      map: { $ref: '#/components/schemas/RuntimeMap' },
    },
  },
  RuntimeHistoryClearResponse: {
    type: 'object',
    required: ['ok', 'at'],
    properties: {
      ok: { type: 'boolean', description: '成功时恒为 true' },
      at: { type: 'string' },
    },
  },
  RuntimeHistoryRemoveResponse: {
    type: 'object',
    required: ['ok', 'removed', 'remaining', 'at'],
    properties: {
      ok: { type: 'boolean', description: '成功时恒为 true' },
      removed: { $ref: '#/components/schemas/RuntimeAdvisoryHistory' },
      remaining: { type: 'integer', minimum: 0 },
      at: { type: 'string' },
    },
  },
};
