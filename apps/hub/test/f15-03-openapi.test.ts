// F15-03 open API document (WU-153): the static route catalog must cover every literal hub route exactly once,
// describe auth/RBAC/write semantics, and be served by GET /api/openapi.json to every authenticated role.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { AccountConfig } from '../src/auth.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import { API_ROUTE_DOCS, OPENAPI_API_VERSION, OPENAPI_TITLE, OPENAPI_VERSION, buildOpenApiDocument, operationIdOf } from '../src/openApi.ts';
import { createHub } from '../src/server.ts';

interface OpenApiParameter {
  name: string; in: string; required: boolean; description?: string;
  schema?: { type?: string | string[]; enum?: string[]; minimum?: number; maximum?: number; maxLength?: number };
}
interface OpenApiOperation {
  operationId: string; tags: string[]; summary: string; description: string; security?: unknown[];
  'x-hearth-auth': string; 'x-hearth-action'?: string; parameters?: OpenApiParameter[];
  requestBody?: { required: boolean; description: string; content: { 'application/json': { schema: Record<string, unknown> } } };
  responses: Record<string, { description: string; content?: Record<string, { schema: unknown }> }>;
}
interface OpenApiDocument {
  openapi: string;
  info: { title: string; version: string; description: string };
  servers: { url: string; description: string }[];
  tags: { name: string }[];
  security: unknown[];
  paths: Record<string, Record<string, OpenApiOperation>>;
  components: {
    securitySchemes: Record<string, Record<string, unknown>>;
    schemas: Record<string, { type?: string; required?: string[]; properties?: Record<string, unknown> }>;
  };
}

const scene = demoScene();
const plan = demoPlan(scene);
const ACCOUNTS: AccountConfig[] = [
  { id: 'owner', role: 'owner', token: 'owner-token' },
  { id: 'care', role: 'caregiver', token: 'care-token' },
  { id: 'guest', role: 'guest', token: 'guest-token' },
];

const operations = (doc: OpenApiDocument): [string, string, OpenApiOperation][] => {
  const list: [string, string, OpenApiOperation][] = [];
  for (const [path, item] of Object.entries(doc.paths)) {
    for (const [method, operation] of Object.entries(item)) list.push([method.toUpperCase(), path, operation]);
  }
  return list;
};

test('F15-03 OpenAPI 3.1 document catalogs every hub route with auth, RBAC and schema annotations (WU-153)', () => {
  const doc = buildOpenApiDocument() as unknown as OpenApiDocument;
  assert.equal(OPENAPI_VERSION, '3.1.0');
  assert.equal(doc.openapi, '3.1.0');
  assert.equal(doc.info.title, OPENAPI_TITLE);
  assert.equal(doc.info.version, OPENAPI_API_VERSION);
  assert.match(doc.info.description, /Bearer/);
  assert.match(doc.info.description, /x-totp-code/);
  assert.deepEqual(doc.servers, [{ url: '/', description: 'Hearth 网关（本地/LAN、TLS 或经中继隧道）' }]);
  assert.equal((buildOpenApiDocument('https://home.example') as unknown as OpenApiDocument).servers[0]?.url, 'https://home.example');
  assert.equal(doc.components.securitySchemes.bearerAuth?.scheme, 'bearer');
  assert.equal(doc.components.securitySchemes.totpHeader?.name, 'x-totp-code');
  assert.deepEqual(doc.components.schemas.Error?.required, ['error', 'message']);

  // Every route in the catalog appears exactly once in paths, with a unique operationId.
  assert.equal(API_ROUTE_DOCS.length, 58);
  const keys = new Set<string>();
  const ids = new Set<string>();
  for (const route of API_ROUTE_DOCS) {
    const key = `${route.method} ${route.path}`;
    assert.ok(!keys.has(key), `duplicate route ${key}`);
    keys.add(key);
    assert.ok(!ids.has(operationIdOf(route)), `duplicate operationId ${operationIdOf(route)}`);
    ids.add(operationIdOf(route));
  }
  const ops = operations(doc);
  assert.equal(ops.length, 58);
  assert.equal(new Set(ops.map(([method, path]) => `${method} ${path}`)).size, 58);
  const tagNames = doc.tags.map((tag) => tag.name);
  assert.ok(tagNames.includes('认证') && tagNames.includes('智能家居') && tagNames.includes('元数据'));
  for (const [method, path, op] of ops) {
    const route = API_ROUTE_DOCS.find((entry) => entry.method === method && entry.path === path);
    assert.ok(route, `unexpected operation ${method} ${path}`);
    assert.ok(op.summary.length > 0 && op.description.includes('权限：'));
    assert.equal(op.tags[0], route.tag);
    assert.ok(tagNames.includes(route.tag));
    assert.ok(op.responses['200']?.description);
    assert.ok(op.responses.default);
    assert.equal(op['x-hearth-auth'], route.auth);
    assert.equal(op['x-hearth-action'], route.action);
    if (route.auth === 'public') {
      assert.deepEqual(op.security, []);
      assert.equal(op.responses['401'], undefined);
      assert.equal(op.responses['403'], undefined);
    } else {
      assert.equal(op.security, undefined);
      assert.ok(op.responses['401']);
      assert.equal(op.responses['403'] !== undefined, route.auth === 'owner' || route.auth === 'owner-or-caregiver');
      if (route.action !== undefined) assert.match(op.description, /RBAC/);
    }
    if (method === 'POST' && route.auth !== 'public') {
      assert.ok(route.action !== undefined, `${method} ${path} needs a write action`);
      assert.match(op.description, /写限流/);
    }
    assert.equal(op.requestBody !== undefined, route.request !== undefined, `${method} ${path} request body presence`);
  }

  // Key route semantics: public login, owner write, caregiver ack, read-only paths and content types.
  const session = doc.paths['/api/session']?.post;
  assert.ok(session);
  assert.equal(session['x-hearth-auth'], 'public');
  assert.deepEqual(session.requestBody?.content['application/json'].schema, { $ref: '#/components/schemas/SessionLogin' });
  assert.equal((session.responses['200']?.content?.['application/json']?.schema as { $ref?: string }).$ref, '#/components/schemas/SessionResponse');
  const ingest = doc.paths['/api/alerts/ingest']?.post;
  assert.ok(ingest);
  assert.equal(ingest['x-hearth-auth'], 'owner');
  assert.equal(ingest['x-hearth-action'], 'alerts.ingest');
  const ack = doc.paths['/api/alerts/{id}/ack']?.post;
  assert.ok(ack);
  assert.equal(ack['x-hearth-auth'], 'owner-or-caregiver');
  assert.equal(ack['x-hearth-action'], 'alert.ack');
  assert.deepEqual(ack.parameters, [{
    name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: '路径参数（URL 编码）',
  }]);
  const runtime = doc.paths['/api/runtime/adaptation']?.get;
  assert.ok(runtime);
  assert.equal(runtime['x-hearth-auth'], 'authenticated');
  assert.equal(runtime['x-hearth-action'], undefined);
  const clearHistory = doc.paths['/api/runtime/adaptation/history/clear']?.post;
  assert.ok(clearHistory);
  assert.equal(clearHistory['x-hearth-auth'], 'owner');
  assert.equal(clearHistory['x-hearth-action'], 'runtime.write');
  assert.ok(clearHistory.responses['403']);
  const removeHistory = doc.paths['/api/runtime/adaptation/history/remove']?.post;
  assert.ok(removeHistory);
  assert.equal(removeHistory['x-hearth-auth'], 'owner');
  assert.equal(removeHistory['x-hearth-action'], 'runtime.write');
  assert.deepEqual(removeHistory.requestBody?.content['application/json'].schema, { $ref: '#/components/schemas/RuntimeHistoryRemove' });
  assert.ok(removeHistory.responses['403']);
  assert.match(removeHistory.description, /runtime\.history_removed/);
  const drillReports = doc.paths['/api/drills/reports']?.get;
  assert.ok(drillReports);
  assert.equal(drillReports['x-hearth-auth'], 'authenticated');
  assert.equal(drillReports['x-hearth-action'], undefined);
  assert.equal(drillReports.responses['403'], undefined);
  const drillClear = doc.paths['/api/drills/reports/clear']?.post;
  assert.ok(drillClear);
  assert.equal(drillClear['x-hearth-auth'], 'owner');
  assert.equal(drillClear['x-hearth-action'], 'drill.write');
  assert.equal(drillClear.requestBody, undefined);
  assert.ok(drillClear.responses['403']);
  assert.match(drillClear.description, /drill\.reports_cleared/);
  const drillDelete = doc.paths['/api/drills/reports/delete']?.post;
  assert.ok(drillDelete);
  assert.equal(drillDelete['x-hearth-auth'], 'owner');
  assert.equal(drillDelete['x-hearth-action'], 'drill.write');
  assert.deepEqual(drillDelete.requestBody?.content['application/json'].schema, { $ref: '#/components/schemas/DrillReportDelete' });
  assert.ok(drillDelete.responses['403']);
  assert.match(drillDelete.description, /drill\.report_removed/);
  const drillCsv = doc.paths['/api/drills/reports.csv']?.get;
  assert.ok(drillCsv);
  assert.equal(drillCsv['x-hearth-auth'], 'authenticated');
  assert.equal(drillCsv['x-hearth-action'], undefined);
  assert.equal(drillCsv.responses['403'], undefined);
  assert.ok(drillCsv.responses['200']?.content?.['text/csv']);
  const smartRules = doc.paths['/api/smarthome/rules']?.post;
  assert.ok(smartRules);
  assert.equal(smartRules['x-hearth-action'], 'smarthome.write');
  assert.deepEqual(smartRules.requestBody?.content['application/json'].schema, { $ref: '#/components/schemas/SmartRulesReplace' });
  const smartCommand = doc.paths['/api/smarthome/command']?.post;
  assert.ok(smartCommand);
  assert.deepEqual(smartCommand.requestBody?.content['application/json'].schema, { $ref: '#/components/schemas/SmartCommand' });
  const smartReset = doc.paths['/api/smarthome/reset']?.post;
  assert.ok(smartReset);
  assert.equal(smartReset['x-hearth-auth'], 'owner');
  assert.equal(smartReset['x-hearth-action'], 'smarthome.write');
  assert.equal(smartReset.requestBody, undefined);
  assert.ok(smartReset.responses['403']);
  assert.match(smartReset.description, /smarthome\.state_reset/);
  const metrics = doc.paths['/api/ops/metrics']?.get;
  assert.ok(metrics);
  assert.equal(metrics['x-hearth-auth'], 'owner');
  assert.equal(metrics['x-hearth-action'], 'ops.read');
  assert.ok(metrics.responses['200']?.content?.['text/plain']);
  assert.equal(metrics.responses['200']?.content?.['application/json'], undefined);
  assert.ok(metrics.responses['403']);
  assert.equal(doc.paths['/api/ops/backup/restore']?.post?.['x-hearth-action'], 'ops.write');
  assert.equal(doc.paths['/api/accounts']?.get?.['x-hearth-action'], 'accounts.read');
  assert.equal(doc.paths['/api/accounts/{id}/revoke']?.post?.['x-hearth-action'], 'accounts.revoke');
  assert.equal(doc.paths['/api/openapi.json']?.get?.['x-hearth-auth'], 'authenticated');
  const docsHtml = doc.paths['/api/docs']?.get;
  assert.ok(docsHtml);
  assert.equal(docsHtml['x-hearth-auth'], 'authenticated');
  assert.equal(docsHtml['x-hearth-action'], undefined);
  assert.equal(docsHtml.responses['403'], undefined);
  assert.ok(docsHtml.responses['200']?.content?.['text/html']);
  const replayVerifyQuery = doc.paths['/api/replay/verify']?.get?.parameters;
  assert.deepEqual(replayVerifyQuery?.map((param) => param.name), ['archives']);
  assert.deepEqual(replayVerifyQuery?.[0]?.schema?.enum, ['0', '1']);
  const replayQuery = doc.paths['/api/replay']?.get?.parameters;
  assert.deepEqual(replayQuery?.map((param) => [param.name, param.in, param.required]), [['run', 'query', true], ['t', 'query', false]]);
  const deadQuery = doc.paths['/api/notifications/dead-letters']?.get?.parameters;
  assert.deepEqual(deadQuery?.map((param) => [param.name, param.in, param.required]), [['limit', 'query', false], ['offset', 'query', false]]);
  const logsQuery = doc.paths['/api/ops/logs']?.get?.parameters;
  assert.deepEqual(logsQuery?.map((param) => param.name), ['kind', 'limit', 'offset', 'q']);
  assert.deepEqual(logsQuery?.[0]?.schema?.enum, ['audit', 'alerts']);
  assert.equal(logsQuery?.[3]?.schema?.maxLength, 200);
  const tracesQuery = doc.paths['/api/ops/traces']?.get?.parameters;
  assert.deepEqual(tracesQuery?.map((param) => param.name), ['limit', 'offset', 'q']);
  assert.equal(tracesQuery?.[2]?.schema?.maxLength, 200);

  const opsSchemaNames = [
    'OpsRetention', 'OpsCheck', 'OpsDrillRef', 'OpsWatchdogSnapshot', 'OpsDiagnosticsMetrics',
    'OpsDiagnosticsResponse', 'OpsLogLine', 'OpsLogsResponse', 'OpsTraceSpan', 'OpsTracesResponse',
    'OpsConfigBackup', 'OpsBackupResponse', 'OpsRestoreSummary', 'OpsRestoreResponse',
  ];
  for (const name of opsSchemaNames) assert.ok(doc.components.schemas[name], `missing component schema ${name}`);
  const responseRef = (path: string, method: 'get' | 'post'): string | undefined => {
    const schema = doc.paths[path]?.[method]?.responses['200']?.content?.['application/json']?.schema;
    return (schema as { $ref?: string } | undefined)?.$ref;
  };
  assert.equal(responseRef('/api/ops/diagnostics', 'get'), '#/components/schemas/OpsDiagnosticsResponse');
  assert.equal(responseRef('/api/ops/logs', 'get'), '#/components/schemas/OpsLogsResponse');
  assert.equal(responseRef('/api/ops/traces', 'get'), '#/components/schemas/OpsTracesResponse');
  assert.equal(responseRef('/api/ops/backup', 'get'), '#/components/schemas/OpsBackupResponse');
  assert.equal(responseRef('/api/ops/backup/restore', 'post'), '#/components/schemas/OpsRestoreResponse');
  assert.equal(responseRef('/api/ops/metrics', 'get'), undefined);
  assert.deepEqual(doc.components.schemas.OpsDiagnosticsResponse?.required, ['ok', 'at', 'status', 'checks', 'metrics']);
  assert.deepEqual(doc.components.schemas.OpsLogsResponse?.required, ['ok', 'at', 'kind', 'total', 'lines']);
  assert.deepEqual(doc.components.schemas.OpsTracesResponse?.required, ['ok', 'at', 'total', 'stored', 'maxEntries', 'spans']);
  assert.deepEqual(doc.components.schemas.OpsWatchdogSnapshot?.required, ['enabled', 'stallMs', 'checkEveryMs', 'lagMs', 'maxLagMs', 'stalled', 'recoveries', 'checks']);
  assert.deepEqual(doc.components.schemas.OpsBackupResponse?.required, ['ok', 'at', 'backup']);
  assert.deepEqual(doc.components.schemas.OpsRestoreSummary?.required, ['format', 'exportedAt', 'retention', 'channels', 'escalationSteps', 'consentsInBackup', 'consentsAdded']);
  const logProps = doc.components.schemas.OpsLogsResponse?.properties as Record<string, { type?: string }>;
  assert.equal(logProps?.matched?.type, 'integer');
  assert.equal(logProps?.offset?.type, 'integer');
  assert.equal(logProps?.limit?.type, 'integer');
  const traceProps = doc.components.schemas.OpsTracesResponse?.properties as Record<string, { type?: string }>;
  assert.equal(traceProps?.matched?.type, 'integer');
  const metricProps = doc.components.schemas.OpsDiagnosticsMetrics?.properties as Record<string, { anyOf?: Array<{ $ref?: string }> }>;
  assert.equal(metricProps?.drill?.anyOf?.[0]?.$ref, '#/components/schemas/OpsDrillRef');
  assert.equal(metricProps?.watchdog?.anyOf?.[0]?.$ref, '#/components/schemas/OpsWatchdogSnapshot');

  const smartSchemaNames = [
    'SmartDevice', 'SmartRuleTrigger', 'SmartRuleAction', 'SmartRule', 'SmartExecution', 'SmartHomeSnapshot', 'SmartCommandResponse',
  ];
  for (const name of smartSchemaNames) assert.ok(doc.components.schemas[name], `missing component schema ${name}`);
  assert.equal(responseRef('/api/smarthome', 'get'), '#/components/schemas/SmartHomeSnapshot');
  assert.equal(responseRef('/api/smarthome/rules', 'post'), '#/components/schemas/SmartHomeSnapshot');
  assert.equal(responseRef('/api/smarthome/command', 'post'), '#/components/schemas/SmartCommandResponse');
  assert.equal(responseRef('/api/smarthome/reset', 'post'), '#/components/schemas/SmartHomeSnapshot');
  assert.deepEqual(doc.components.schemas.SmartHomeSnapshot?.required, ['at', 'driver', 'devices', 'rules', 'executions']);
  assert.deepEqual(doc.components.schemas.SmartDevice?.required, ['id', 'name', 'kind', 'level']);
  assert.deepEqual(doc.components.schemas.SmartRule?.required, ['id', 'name', 'enabled', 'trigger', 'actions']);
  assert.deepEqual(doc.components.schemas.SmartExecution?.required, [
    'id', 'ruleId', 'ruleName', 'alertId', 'alertType', 'alertSeverity', 'deviceId', 'command', 'ok', 'detail', 'at', 'drill',
  ]);
  assert.deepEqual(doc.components.schemas.SmartCommandResponse?.required, ['at', 'ok', 'device']);
  const ruleProps = doc.components.schemas.SmartRule?.properties as Record<string, { minItems?: number; maxItems?: number; items?: { $ref?: string } }>;
  assert.deepEqual([ruleProps?.actions?.minItems, ruleProps?.actions?.maxItems], [1, 8]);
  assert.equal(ruleProps?.actions?.items?.$ref, '#/components/schemas/SmartRuleAction');
  const deviceProps = doc.components.schemas.SmartDevice?.properties as Record<string, { $ref?: string; enum?: string[]; pattern?: string }>;
  assert.deepEqual(deviceProps?.kind?.enum, ['light', 'gas-valve', 'curtain']);
  assert.deepEqual(deviceProps?.lastCommand?.enum, ['on', 'off', 'open', 'close']);
  assert.equal(deviceProps?.id?.pattern, '^[A-Za-z0-9._-]+$');
  const triggerProps = doc.components.schemas.SmartRuleTrigger?.properties as Record<string, { enum?: string[] }>;
  assert.equal(triggerProps?.type?.enum?.[0], 'any');
  assert.equal(triggerProps?.type?.enum?.length, 15);
  assert.deepEqual(triggerProps?.minSeverity?.enum, ['info', 'warning', 'severe', 'critical']);
  const executionProps = doc.components.schemas.SmartExecution?.properties as Record<string, { enum?: string[] }>;
  assert.equal(executionProps?.alertType?.enum?.length, 14);
  const commandResponseProps = doc.components.schemas.SmartCommandResponse?.properties as Record<string, { $ref?: string }>;
  assert.equal(commandResponseProps?.device?.$ref, '#/components/schemas/SmartDevice');
  assert.deepEqual((doc.components.schemas.SmartHomeSnapshot?.properties as Record<string, { enum?: string[] }>)?.driver?.enum, ['virtual']);

  const alertSchemaNames = ['AlertRecord', 'AlertRecordList', 'AlertsIngestResponse', 'AlertAckResponse'];
  for (const name of alertSchemaNames) assert.ok(doc.components.schemas[name], `missing component schema ${name}`);
  assert.equal(responseRef('/api/alerts', 'get'), '#/components/schemas/AlertRecordList');
  assert.equal(responseRef('/api/alerts/ingest', 'post'), '#/components/schemas/AlertsIngestResponse');
  assert.equal(responseRef('/api/alerts/{id}/ack', 'post'), '#/components/schemas/AlertAckResponse');
  assert.deepEqual(doc.components.schemas.AlertRecord?.required, [
    'id', 'type', 'severity', 'status', 'recurrences', 'raisedAt', 'message', 'evidence', 'modalities', 'suppressed',
  ]);
  const alertListSchema = doc.components.schemas.AlertRecordList as unknown as { type?: string; items?: { $ref?: string } };
  assert.equal(alertListSchema.type, 'array');
  assert.equal(alertListSchema.items?.$ref, '#/components/schemas/AlertRecord');
  const alertProps = doc.components.schemas.AlertRecord?.properties as Record<
    string, { type?: string; enum?: string[]; $ref?: string; prefixItems?: Array<{ type?: string }>; items?: { type?: string } }
  >;
  assert.equal(alertProps?.type?.enum?.length, 14);
  assert.deepEqual(alertProps?.severity?.enum, ['info', 'warning', 'severe', 'critical']);
  assert.deepEqual(alertProps?.status?.enum, ['open', 'acknowledged', 'closed']);
  assert.equal(alertProps?.recurrences?.type, 'integer');
  assert.deepEqual(alertProps?.pos?.prefixItems?.map((item) => item.type), ['number', 'number']);
  assert.equal(alertProps?.evidence?.items?.type, 'string');
  assert.equal(alertProps?.suppressed?.type, 'boolean');
  const ingestResponse = doc.components.schemas.AlertsIngestResponse?.properties as Record<string, { $ref?: string; items?: { $ref?: string } }>;
  assert.deepEqual(doc.components.schemas.AlertsIngestResponse?.required, ['ok', 'changed', 'alerts']);
  assert.equal(ingestResponse?.alerts?.items?.$ref, '#/components/schemas/AlertRecord');
  const ackResponse = doc.components.schemas.AlertAckResponse?.properties as Record<string, { $ref?: string }>;
  assert.deepEqual(doc.components.schemas.AlertAckResponse?.required, ['ok', 'alert']);
  assert.equal(ackResponse?.alert?.$ref, '#/components/schemas/AlertRecord');

  const runtimeSchemaNames = [
    'RuntimeSuggestion', 'RuntimeAdvisory', 'RuntimeAdvisoryHistory', 'RuntimeZoneView',
    'RuntimeMapRoom', 'RuntimeMap', 'RuntimeAdaptationResponse', 'RuntimeHistoryClearResponse', 'RuntimeHistoryRemoveResponse',
  ];
  for (const name of runtimeSchemaNames) assert.ok(doc.components.schemas[name], `missing component schema ${name}`);
  assert.equal(responseRef('/api/runtime/adaptation', 'get'), '#/components/schemas/RuntimeAdaptationResponse');
  assert.equal(responseRef('/api/runtime/adaptation/history/clear', 'post'), '#/components/schemas/RuntimeHistoryClearResponse');
  assert.equal(responseRef('/api/runtime/adaptation/history/remove', 'post'), '#/components/schemas/RuntimeHistoryRemoveResponse');
  assert.deepEqual(doc.components.schemas.RuntimeAdaptationResponse?.required, ['at', 'zones', 'advisories']);
  assert.deepEqual(doc.components.schemas.RuntimeZoneView?.required, ['zoneId', 'zoneName', 'status', 'reports', 'baselineProgress', 'degradedWindows']);
  assert.deepEqual(doc.components.schemas.RuntimeAdvisory?.required, ['id', 'type', 'phase', 't', 'zoneId', 'zoneName', 'baseline', 'quality', 'dropRatio', 'reports', 'suggestions']);
  assert.deepEqual(doc.components.schemas.RuntimeHistoryRemoveResponse?.required, ['ok', 'removed', 'remaining', 'at']);
  const suggestionProps = doc.components.schemas.RuntimeSuggestion?.properties as Record<
    string, { enum?: string[]; prefixItems?: Array<{ type?: string }>; minItems?: number; maxItems?: number }
  >;
  assert.deepEqual(suggestionProps?.kind?.enum, ['relocate', 'retune', 'add']);
  assert.deepEqual(suggestionProps?.pos?.prefixItems?.map((item) => item.type), ['number', 'number']);
  const zoneProps = doc.components.schemas.RuntimeZoneView?.properties as Record<string, { enum?: string[] }>;
  assert.deepEqual(zoneProps?.status?.enum, ['learning', 'ok', 'degraded', 'insufficient']);
  const advisoryProps = doc.components.schemas.RuntimeAdvisory?.properties as Record<
    string, { enum?: string[]; items?: { $ref?: string } }
  >;
  assert.deepEqual(advisoryProps?.type?.enum, ['zone-degraded']);
  assert.deepEqual(advisoryProps?.phase?.enum, ['raised', 'cleared']);
  assert.equal(advisoryProps?.suggestions?.items?.$ref, '#/components/schemas/RuntimeSuggestion');
  const mapProps = doc.components.schemas.RuntimeMap?.properties as Record<
    string, { items?: { $ref?: string; prefixItems?: Array<{ type?: string }> }; prefixItems?: Array<{ type?: string }> }
  >;
  assert.equal(mapProps?.rooms?.items?.$ref, '#/components/schemas/RuntimeMapRoom');
  assert.deepEqual(mapProps?.entries?.items?.prefixItems?.map((item) => item.type), ['number', 'number']);
  assert.deepEqual(mapProps?.size?.prefixItems?.map((item) => item.type), ['number', 'number']);
  const roomProps = doc.components.schemas.RuntimeMapRoom?.properties as Record<
    string, { type?: string; minItems?: number; items?: { prefixItems?: Array<{ type?: string }> } }
  >;
  assert.equal(roomProps?.polygon?.type, 'array');
  assert.equal(roomProps?.polygon?.minItems, 3);
  assert.deepEqual(roomProps?.polygon?.items?.prefixItems?.map((item) => item.type), ['number', 'number']);
  const removeProps = doc.components.schemas.RuntimeHistoryRemoveResponse?.properties as Record<string, { $ref?: string; type?: string }>;
  assert.equal(removeProps?.removed?.$ref, '#/components/schemas/RuntimeAdvisoryHistory');
  assert.equal(removeProps?.remaining?.type, 'integer');
  assert.deepEqual(doc.components.schemas.RuntimeHistoryClearResponse?.required, ['ok', 'at']);

  const drillSchemaNames = [
    'DrillSummary', 'DrillSummaryList', 'DrillReportAlert', 'DrillReport', 'DrillReportResponse',
    'DrillReportListResponse', 'DrillReportClearResponse', 'DrillReportDeleteResponse',
    'DrillStatus', 'DrillStartResponse', 'DrillStopResponse',
  ];
  for (const name of drillSchemaNames) assert.ok(doc.components.schemas[name], `missing component schema ${name}`);
  assert.equal(responseRef('/api/drills', 'get'), '#/components/schemas/DrillSummaryList');
  assert.equal(responseRef('/api/drills/report', 'get'), '#/components/schemas/DrillReportResponse');
  assert.equal(responseRef('/api/drills/reports', 'get'), '#/components/schemas/DrillReportListResponse');
  assert.equal(responseRef('/api/drills/reports/clear', 'post'), '#/components/schemas/DrillReportClearResponse');
  assert.equal(responseRef('/api/drills/reports/delete', 'post'), '#/components/schemas/DrillReportDeleteResponse');
  assert.equal(responseRef('/api/drill', 'post'), '#/components/schemas/DrillStartResponse');
  assert.equal(responseRef('/api/drill/stop', 'post'), '#/components/schemas/DrillStopResponse');
  const summaryListSchema = doc.components.schemas.DrillSummaryList as unknown as { type?: string; items?: { $ref?: string } };
  assert.equal(summaryListSchema.type, 'array');
  assert.equal(summaryListSchema.items?.$ref, '#/components/schemas/DrillSummary');
  assert.deepEqual(doc.components.schemas.DrillSummary?.required, ['id', 'name', 'description', 'mode', 'durationS', 'expectAlert']);
  assert.deepEqual(doc.components.schemas.DrillReportAlert?.required, ['type', 'count', 'firstAtS', 'severity']);
  assert.deepEqual(doc.components.schemas.DrillReport?.required, [
    'drillId', 'name', 'mode', 'expectAlert', 'startedAt', 'endedAt', 'reason', 'durationS', 'elapsedS',
    'expectedRaises', 'falsePositives', 'falsePositiveTypes', 'recall', 'latencyS', 'pass', 'alerts',
  ]);
  assert.deepEqual(doc.components.schemas.DrillReportResponse?.required, ['at', 'report']);
  assert.deepEqual(doc.components.schemas.DrillReportClearResponse?.required, ['ok', 'cleared', 'at']);
  assert.deepEqual(doc.components.schemas.DrillReportDeleteResponse?.required, ['ok', 'removed', 'remaining', 'at']);
  assert.deepEqual(doc.components.schemas.DrillStatus?.required, ['id', 'seed', 'elapsedS']);
  assert.deepEqual(doc.components.schemas.DrillStartResponse?.required, ['ok', 'drill']);
  assert.deepEqual(doc.components.schemas.DrillStopResponse?.required, ['ok', 'drill']);
  const summaryProps = doc.components.schemas.DrillSummary?.properties as Record<
    string, { enum?: string[]; type?: string; exclusiveMinimum?: number }
  >;
  assert.deepEqual(summaryProps?.mode?.enum, ['care', 'away', 'night', 'privacy', 'drill']);
  assert.deepEqual(summaryProps?.expectAlert?.enum, ['fall', 'apnea', 'intrusion', 'none', 'in-bed-too-long', 'toilet-timeout', 'night-out-of-bed', 'immobility']);
  assert.equal(summaryProps?.durationS?.exclusiveMinimum, 0);
  const reportProps = doc.components.schemas.DrillReport?.properties as Record<
    string, { type?: string | string[]; items?: { $ref?: string; enum?: string[] }; anyOf?: Array<{ $ref?: string; type?: string }> }
  >;
  assert.deepEqual(reportProps?.recall?.type, ['number', 'null']);
  assert.deepEqual(reportProps?.latencyS?.type, ['number', 'null']);
  assert.deepEqual(reportProps?.falsePositiveTypes?.items?.enum, [
    'fall', 'apnea', 'bradypnea', 'tachypnea', 'intrusion', 'stranger', 'night-out-of-bed',
    'immobility', 'in-bed-too-long', 'toilet-timeout', 'no-activity', 'sensor-offline',
    'sensor-abnormal', 'routine-deviation',
  ]);
  assert.equal(reportProps?.alerts?.items?.$ref, '#/components/schemas/DrillReportAlert');
  const reportResponseProps = doc.components.schemas.DrillReportResponse?.properties as Record<
    string, { anyOf?: Array<{ $ref?: string; type?: string }> }
  >;
  assert.equal(reportResponseProps?.report?.anyOf?.[0]?.$ref, '#/components/schemas/DrillReport');
  assert.equal(reportResponseProps?.report?.anyOf?.[1]?.type, 'null');
  const reportListProps = doc.components.schemas.DrillReportListResponse?.properties as Record<string, { items?: { $ref?: string } }>;
  assert.equal(reportListProps?.reports?.items?.$ref, '#/components/schemas/DrillReport');
  const deleteProps = doc.components.schemas.DrillReportDeleteResponse?.properties as Record<string, { $ref?: string; type?: string }>;
  assert.equal(deleteProps?.removed?.$ref, '#/components/schemas/DrillReport');
  assert.equal(deleteProps?.remaining?.type, 'integer');
  const drillAlertProps = doc.components.schemas.DrillReportAlert?.properties as Record<string, { type?: string; enum?: string[]; minimum?: number }>;
  assert.equal(drillAlertProps?.count?.type, 'integer');
  assert.equal(drillAlertProps?.count?.minimum, 1);
  assert.equal(drillAlertProps?.type?.enum?.length, 14);
  assert.deepEqual(drillAlertProps?.severity?.enum, ['info', 'warning', 'severe', 'critical']);
  const startProps = doc.components.schemas.DrillStartResponse?.properties as Record<string, { $ref?: string }>;
  assert.equal(startProps?.drill?.$ref, '#/components/schemas/DrillStatus');
  assert.deepEqual((doc.components.schemas.DrillStopResponse?.properties as Record<string, { type?: string }>)?.drill?.type, 'null');

  const accountSchemaNames = [
    'AccountSummary', 'AccountsResponse', 'AccountCreateResponse', 'AccountUpdateResponse',
    'AccountTokenResponse', 'AccountTotpResponse', 'AccountRevokeResponse',
  ];
  for (const name of accountSchemaNames) assert.ok(doc.components.schemas[name], `missing component schema ${name}`);
  assert.equal(responseRef('/api/accounts', 'get'), '#/components/schemas/AccountsResponse');
  assert.equal(responseRef('/api/accounts', 'post'), '#/components/schemas/AccountCreateResponse');
  assert.equal(responseRef('/api/accounts/{id}/update', 'post'), '#/components/schemas/AccountUpdateResponse');
  assert.equal(responseRef('/api/accounts/{id}/token', 'post'), '#/components/schemas/AccountTokenResponse');
  assert.equal(responseRef('/api/accounts/{id}/totp', 'post'), '#/components/schemas/AccountTotpResponse');
  assert.equal(responseRef('/api/accounts/{id}/revoke', 'post'), '#/components/schemas/AccountRevokeResponse');
  assert.deepEqual(doc.components.schemas.AccountSummary?.required, ['id', 'role', 'totpRequired', 'revoked']);
  assert.deepEqual(doc.components.schemas.AccountsResponse?.required, ['accounts', 'at']);
  assert.deepEqual(doc.components.schemas.AccountCreateResponse?.required, ['ok', 'account', 'token', 'at']);
  assert.deepEqual(doc.components.schemas.AccountUpdateResponse?.required, ['ok', 'account', 'at']);
  assert.deepEqual(doc.components.schemas.AccountTokenResponse?.required, ['ok', 'account', 'token', 'at']);
  assert.deepEqual(doc.components.schemas.AccountTotpResponse?.required, ['ok', 'account', 'at']);
  assert.deepEqual(doc.components.schemas.AccountRevokeResponse?.required, ['ok', 'at']);
  const accountProps = doc.components.schemas.AccountSummary?.properties as Record<string, { enum?: string[]; minLength?: number }>;
  assert.deepEqual(accountProps?.role?.enum, ['owner', 'caregiver', 'guest']);
  assert.equal(accountProps?.id?.minLength, 1);
  const accountsProps = doc.components.schemas.AccountsResponse?.properties as Record<string, { items?: { $ref?: string } }>;
  assert.equal(accountsProps?.accounts?.items?.$ref, '#/components/schemas/AccountSummary');
  const createProps = doc.components.schemas.AccountCreateResponse?.properties as Record<string, { $ref?: string; minLength?: number }>;
  assert.equal(createProps?.account?.$ref, '#/components/schemas/AccountSummary');
  assert.equal(createProps?.token?.minLength, 1);
  assert.equal(createProps?.totpSecret?.minLength, 1);
  const tokenProps = doc.components.schemas.AccountTokenResponse?.properties as Record<string, { $ref?: string; minLength?: number }>;
  assert.equal(tokenProps?.account?.$ref, '#/components/schemas/AccountSummary');
  assert.equal(tokenProps?.token?.minLength, 1);
  const totpProps = doc.components.schemas.AccountTotpResponse?.properties as Record<string, { $ref?: string; minLength?: number }>;
  assert.equal(totpProps?.account?.$ref, '#/components/schemas/AccountSummary');
  assert.equal(totpProps?.totpSecret?.minLength, 1);
  const revokeProps = doc.components.schemas.AccountRevokeResponse?.properties as Record<string, { $ref?: string }>;
  assert.equal(revokeProps?.account?.$ref, '#/components/schemas/AccountSummary');

  // Parameter routes all document their path parameter.
  const parameterRoutes = API_ROUTE_DOCS.filter((route) => route.path.includes('{'));
  assert.equal(parameterRoutes.length, 8);
  for (const route of parameterRoutes) {
    const operation = doc.paths[route.path]?.[route.method.toLowerCase()];
    assert.ok(operation?.parameters?.some((param) => param.in === 'path' && param.name === 'id' && param.required), `${route.path} documents id`);
  }

  // Drift guard: every literal `'METHOD /api/...'` route in the hub sources is documented, and every documented
  // literal route exists in the sources (POST /api/session is dispatched via its url.pathname check).
  const source = ['api.ts', 'apiOps.ts', 'apiRuntime.ts', 'apiSmartHome.ts', 'apiDocs.ts', 'apiDrills.ts']
    .map((file) => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')).join('\n');
  const sourceRoutes = new Set<string>();
  for (const match of source.matchAll(/'((?:GET|POST) \/api\/[^']+)'/g)) {
    const literal = match[1];
    if (literal !== undefined && !literal.endsWith('/')) sourceRoutes.add(literal);
  }
  sourceRoutes.add('POST /api/session');
  const documentedLiterals = new Set(API_ROUTE_DOCS.filter((route) => !route.path.includes('{')).map((route) => `${route.method} ${route.path}`));
  for (const literal of sourceRoutes) assert.ok(documentedLiterals.has(literal), `source route not documented: ${literal}`);
  for (const literal of documentedLiterals) assert.ok(sourceRoutes.has(literal), `documented route missing from sources: ${literal}`);
});

test('F15-03 hub serves the OpenAPI document to authenticated roles and writes no audit (WU-153)', async () => {
  const hub = await createHub({
    scene, plan, dataDir: mkdtempSync(join(tmpdir(), 'hearth-f15-03-openapi-')), port: 0, clock: false,
    accounts: ACCOUNTS, purgeEveryMs: 0, notifications: { tickMs: 0 },
  });
  try {
    assert.equal((await fetch(`${hub.url}/api/openapi.json`)).status, 401);
    const auditBefore = hub.journal.read('audit').length;
    for (const token of ['owner-token', 'care-token', 'guest-token']) {
      const response = await fetch(`${hub.url}/api/openapi.json`, { headers: { authorization: `Bearer ${token}` } });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8');
      assert.equal(response.headers.get('cache-control'), 'no-store');
      const doc = (await response.json()) as OpenApiDocument;
      assert.equal(doc.openapi, '3.1.0');
      assert.equal(operations(doc).length, 58);
      assert.deepEqual(doc, buildOpenApiDocument() as unknown as OpenApiDocument);
    }
    assert.equal(hub.journal.read('audit').length, auditBefore, 'reading the OpenAPI document writes no audit');
    const wrongMethod = await fetch(`${hub.url}/api/openapi.json`, {
      method: 'POST', headers: { authorization: 'Bearer owner-token', 'content-type': 'application/json' }, body: '{}',
    });
    assert.equal(wrongMethod.status, 404);
    assert.equal(((await wrongMethod.json()) as { error: string }).error, 'not_found');
    assert.equal(hub.journal.read('audit').length, auditBefore);
  } finally {
    await hub.close();
  }
});
