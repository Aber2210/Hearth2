// F13-04/F13-05 operations Web panel: pure formatting helpers, protocol schemas and hubApi ops calls over a tunnel.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  OpsBackupResponseSchema, OpsDiagnosticsResponseSchema, OpsLogsResponseSchema, OpsRestoreResponseSchema,
  OpsTracesResponseSchema,
  type ApiTunnelRequestInput, type OpsDiagnosticsResponse, type OpsRestoreSummary, type OpsTraceSpan,
} from '@hearth/protocol';
import { createHubApi } from '../src/lib/hubApi.ts';
import {
  backupChecksumHint, backupFilename, checkText, diagnosticsRows, formatBytes, formatDuration, logLineSummary,
  metricsSummary, OPS_STATUS_LABEL, parseBackupJson, restoreNotice, traceSpanSummary, tracesSummary,
} from '../src/lib/opsForm.ts';

const diagnostics = (): OpsDiagnosticsResponse => ({
  ok: true,
  at: '2026-12-19T00:00:00.000Z',
  status: 'ok',
  checks: [
    { name: 'audit_chain', ok: true },
    { name: 'replay_chain', ok: false, detail: '1 个回放运行' },
  ],
  metrics: {
    uptimeS: 3661,
    startedAt: '2026-12-19T00:00:00.000Z',
    node: 'v22.0.0',
    memory: { rssBytes: 1536, heapUsedBytes: 5 * 1024 * 1024, heapTotalBytes: 8 * 1024 * 1024 },
    mode: 'care',
    drill: { id: 'fall-living-room', seed: 1, elapsedS: 65 },
    viewers: 2,
    alerts: { total: 5, open: 1, acknowledged: 2, closed: 1, suppressed: 1 },
    journal: { auditLines: 8, alertLines: 9 },
    replay: { runs: 1, frames: 3, bytes: 2048 },
    steps: 11,
    lastTickAgeMs: 5,
    watchdog: {
      enabled: true, stallMs: 10_000, checkEveryMs: 1_000, lagMs: 12, maxLagMs: 50,
      stalled: false, recoveries: 4, checks: 7,
    },
  },
});

const restoreSummary = (): OpsRestoreSummary => ({
  format: 1,
  exportedAt: '2026-12-19T00:00:00.000Z',
  retention: { eventDays: 45, auditDays: 120, tempPhotoMinutes: 10 },
  channels: 2,
  escalationSteps: 1,
  consentsInBackup: 1,
  consentsAdded: 1,
});

test('F13-04 ops panel helpers format diagnostics, logs and backup summaries', () => {
  assert.deepEqual(OPS_STATUS_LABEL, { ok: '诊断正常', degraded: '诊断降级' });
  assert.equal(formatDuration(0), '0 秒');
  assert.equal(formatDuration(65), '1 分 5 秒');
  assert.equal(formatDuration(3661), '1 小时 1 分 1 秒');
  assert.equal(formatDuration(Number.NaN), '0 秒');
  assert.equal(formatDuration(-5), '0 秒');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(1536), '1.5 KiB');
  assert.equal(formatBytes(5 * 1024 * 1024), '5.0 MiB');
  assert.equal(formatBytes(2 * 1024 * 1024 * 1024), '2.0 GiB');
  assert.equal(formatBytes(Number.NaN), '0 B');

  const rows = diagnosticsRows(diagnostics());
  const byLabel = new Map(rows.map((row) => [row.label, row.value]));
  assert.equal(byLabel.get('运行时长'), '1 小时 1 分 1 秒');
  assert.equal(byLabel.get('模式'), 'care');
  assert.equal(byLabel.get('演练'), 'fall-living-room · 1 分 5 秒');
  assert.match(byLabel.get('告警') ?? '', /共 5 条 · 未处理 1 · 已确认 2 · 已关闭 1 · 已抑制 1/);
  assert.equal(byLabel.get('回放'), '1 次 · 3 帧 · 2.0 KiB');
  assert.equal(byLabel.get('日志'), '审计 8 行 · 告警 9 行');
  assert.equal(byLabel.get('实时查看'), '2 人');
  assert.equal(byLabel.get('步骤'), '11 步');
  assert.equal(byLabel.get('看门狗'), '恢复 4 次 · 滞后 12 ms · 阈值 10000 ms');
  assert.equal(byLabel.get('内存'), 'RSS 1.5 KiB · 堆 5.0 MiB / 8.0 MiB');
  assert.equal(byLabel.get('最近节拍'), '5 ms 前');

  const quiet: OpsDiagnosticsResponse = {
    ...diagnostics(),
    status: 'degraded',
    metrics: { ...diagnostics().metrics, drill: null, watchdog: null, lastTickAgeMs: undefined },
  };
  delete (quiet.metrics as { lastTickAgeMs?: number }).lastTickAgeMs;
  const quietRows = diagnosticsRows(quiet);
  assert.equal(quietRows.some((row) => row.label === '最近节拍'), false);
  assert.equal(quietRows.find((row) => row.label === '演练')?.value, '未在演练');
  assert.equal(quietRows.find((row) => row.label === '看门狗')?.value, '已关闭（事件循环不监控）');

  assert.equal(checkText({ name: 'audit_chain', ok: true }), '审计链：通过');
  assert.equal(checkText({ name: 'replay_chain', ok: false, detail: '链断开' }), '回放链：失败（链断开）');
  assert.equal(checkText({ name: 'custom_check', ok: true }), 'custom_check：通过');

  const line = {
    at: '2026-12-19T00:00:00.000Z', kind: 'ops.backup_exported',
    data: { by: 'owner', long: 'x'.repeat(200) }, prev: '0'.repeat(64), hash: 'f'.repeat(64),
  };
  const summary = logLineSummary(line);
  assert.ok(summary.startsWith('2026-12-19T00:00:00.000Z · ops.backup_exported · '));
  assert.ok(summary.endsWith('…'));
  assert.ok(summary.length < 200);
  assert.match(logLineSummary({ ...line, data: { n: 1 } }), /"n":1\}$/);

  assert.deepEqual(parseBackupJson(''), { ok: false, error: '请粘贴配置备份 JSON' });
  assert.deepEqual(parseBackupJson('  {bad'), { ok: false, error: '备份 JSON 格式不正确' });
  assert.deepEqual(parseBackupJson('[]'), { ok: false, error: '备份 JSON 必须是对象' });
  assert.deepEqual(parseBackupJson('123'), { ok: false, error: '备份 JSON 必须是对象' });
  assert.deepEqual(parseBackupJson(' {"format":1} '), { ok: true, backup: { format: 1 } });

  assert.equal(backupChecksumHint({ checksum: 'a'.repeat(64) }), 'a'.repeat(12));
  assert.equal(backupChecksumHint({ checksum: 5 }), '无');
  assert.equal(backupChecksumHint({}), '无');
  assert.equal(
    restoreNotice(restoreSummary()),
    '已恢复配置备份：新增同意 1 条（备份含 1 条），渠道 2 项、升级步骤 1 步，留存事件 45 天',
  );
  assert.equal(backupFilename('2026-12-19T07:54:08.123Z'), 'hearth-backup-2026-12-19T07-54-08-123Z.json');
  assert.equal(backupFilename(''), 'hearth-backup-export.json');

  assert.equal(metricsSummary('# HELP hearth_up\nhearth_up 1\n\nhearth_diagnostics_degraded 0\n'), '2 条指标 / 3 行');
  assert.equal(metricsSummary('  \n'), '0 条指标 / 0 行');
  const span: OpsTraceSpan = {
    traceId: 'abcdef0123456789abcdef0123456789', method: 'GET', path: '/api/ops/diagnostics', status: 200,
    startedAt: '2026-12-19T00:00:00.000Z', durationMs: 12.4,
  };
  assert.equal(
    traceSpanSummary(span),
    '2026-12-19T00:00:00.000Z · GET /api/ops/diagnostics → 200 · 12 ms · trace abcdef012345…',
  );
  assert.equal(traceSpanSummary({ ...span, traceId: 'short', durationMs: -3 }), '2026-12-19T00:00:00.000Z · GET /api/ops/diagnostics → 200 · 0 ms · trace short');
  assert.equal(traceSpanSummary({ ...span, durationMs: Number.NaN }), '2026-12-19T00:00:00.000Z · GET /api/ops/diagnostics → 200 · 0 ms · trace abcdef012345…');
  assert.equal(tracesSummary(12, 5, 200), '共记录 12 条 · 内存保留 5 / 200 条');
  assert.equal(tracesSummary(Number.NaN, -1, 200), '共记录 0 条 · 内存保留 0 / 200 条');
});

test('F13-04 ops schemas and hubApi tunnel calls parse responses and surface errors', async () => {
  const parsed = OpsDiagnosticsResponseSchema.parse(diagnostics());
  assert.equal(parsed.status, 'ok');
  assert.equal(OpsDiagnosticsResponseSchema.safeParse({ ...diagnostics(), status: 'bad' }).success, false);
  assert.equal(OpsDiagnosticsResponseSchema.safeParse({ ...diagnostics(), checks: [{ name: 'x', ok: 'yes' }] }).success, false);
  const logLine = { at: '2026-12-19T00:00:00.000Z', kind: 'ops.backup_exported', data: { n: 1 }, prev: '0', hash: 'f' };
  assert.equal(OpsLogsResponseSchema.safeParse({ ok: true, at: 'x', kind: 'audit', total: 1, lines: [logLine] }).success, true);
  assert.equal(OpsLogsResponseSchema.safeParse({ ok: true, at: 'x', kind: 'other', total: 0, lines: [] }).success, false);
  assert.equal(OpsBackupResponseSchema.safeParse({ ok: true, at: 'x', backup: { format: 1 } }).success, true);
  assert.equal(OpsBackupResponseSchema.safeParse({ ok: true, at: 'x', backup: [] }).success, false);
  const backupValue = { format: 1, exportedAt: '2026-12-19T00:00:00.000Z', checksum: 'a'.repeat(64) };
  const restoreBody = { ok: true, at: 'x', restored: restoreSummary() };
  assert.equal(OpsRestoreResponseSchema.safeParse(restoreBody).success, true);
  assert.equal(OpsRestoreResponseSchema.safeParse({ ok: true, at: 'x', restored: { format: 1 } }).success, false);
  const traceSpan = {
    traceId: 'trace-1234567890', method: 'GET', path: '/api/ops/diagnostics', status: 200,
    startedAt: '2026-12-19T00:00:00.000Z', durationMs: 12,
  };
  const tracesBody = { ok: true, at: '2026-12-19T00:00:00.000Z', total: 3, stored: 2, maxEntries: 200, spans: [traceSpan] };
  assert.equal(OpsTracesResponseSchema.safeParse(tracesBody).success, true);
  assert.equal(OpsTracesResponseSchema.safeParse({ ...tracesBody, ok: false }).success, false);
  assert.equal(OpsTracesResponseSchema.safeParse({ ...tracesBody, spans: [{ ...traceSpan, status: '200' }] }).success, false);
  assert.equal(OpsTracesResponseSchema.safeParse({ ...tracesBody, spans: [{ ...traceSpan, path: '' }] }).success, false);

  const requests: ApiTunnelRequestInput[] = [];
  const client = createHubApi({
    base: () => '', token: () => 'owner-token', code: () => undefined, transport: () => 'relay',
    tunnel: async (input) => {
      requests.push(input);
      if (input.path === '/api/ops/diagnostics') return { status: 200, body: diagnostics() };
      if (input.path?.startsWith('/api/ops/logs')) {
        return { status: 200, body: { ok: true, at: '2026-12-19T00:00:00.000Z', kind: 'audit', total: 2, lines: [logLine] } };
      }
      if (input.path === '/api/ops/backup') {
        return { status: 200, body: { ok: true, at: '2026-12-19T00:00:00.000Z', backup: backupValue } };
      }
      if (input.path === '/api/ops/backup/restore') return { status: 200, body: restoreBody };
      if (input.path === '/api/ops/metrics') return { status: 200, body: { message: '# HELP hearth_up\nhearth_up 1\n' } };
      if (input.path?.startsWith('/api/ops/traces')) return { status: 200, body: tracesBody };
      return { status: 404, body: { error: 'not_found', message: '不存在' } };
    },
  });

  const diag = await client.opsDiagnostics();
  assert.equal(diag.metrics.watchdog?.recoveries, 4);
  assert.deepEqual(requests[0], { method: 'GET', path: '/api/ops/diagnostics', token: 'owner-token' });

  const logs = await client.opsLogs('audit', 20);
  assert.equal(logs.total, 2);
  assert.equal(logs.lines[0]?.kind, 'ops.backup_exported');
  assert.deepEqual(requests[1], { method: 'GET', path: '/api/ops/logs?kind=audit&limit=20', token: 'owner-token' });
  await client.opsLogs('alerts');
  assert.deepEqual(requests[2], { method: 'GET', path: '/api/ops/logs?kind=alerts', token: 'owner-token' });

  assert.deepEqual(await client.exportOpsBackup(), backupValue);
  assert.deepEqual(requests[3], { method: 'GET', path: '/api/ops/backup', token: 'owner-token' });

  const restored = await client.restoreOpsBackup(backupValue);
  assert.equal(restored.consentsAdded, 1);
  assert.deepEqual(requests[4], {
    method: 'POST', path: '/api/ops/backup/restore', token: 'owner-token', body: backupValue,
  });

  assert.equal(await client.opsMetrics(), '# HELP hearth_up\nhearth_up 1\n');
  assert.deepEqual(requests[5], { method: 'GET', path: '/api/ops/metrics', token: 'owner-token' });
  const traces = await client.opsTraces(20);
  assert.equal(traces.total, 3);
  assert.equal(traces.stored, 2);
  assert.equal(traces.maxEntries, 200);
  assert.equal(traces.spans[0]?.traceId, 'trace-1234567890');
  assert.deepEqual(requests[6], { method: 'GET', path: '/api/ops/traces?limit=20', token: 'owner-token' });
  await client.opsTraces();
  assert.deepEqual(requests[7], { method: 'GET', path: '/api/ops/traces', token: 'owner-token' });
  const offsetLogs = await client.opsLogs('audit', 20, 20);
  assert.equal(offsetLogs.total, 2);
  assert.deepEqual(requests[8], { method: 'GET', path: '/api/ops/logs?kind=audit&limit=20&offset=20', token: 'owner-token' });
  const offsetTraces = await client.opsTraces(20, 10);
  assert.equal(offsetTraces.total, 3);
  assert.deepEqual(requests[9], { method: 'GET', path: '/api/ops/traces?limit=20&offset=10', token: 'owner-token' });
  await client.opsLogs('audit', 20, 0);
  assert.deepEqual(requests[10], { method: 'GET', path: '/api/ops/logs?kind=audit&limit=20', token: 'owner-token' });
  await client.opsLogs('audit', 20, 20, 'backup');
  assert.deepEqual(requests[11], { method: 'GET', path: '/api/ops/logs?kind=audit&limit=20&offset=20&q=backup', token: 'owner-token' });
  await client.opsTraces(20, 10, 'ops');
  assert.deepEqual(requests[12], { method: 'GET', path: '/api/ops/traces?limit=20&offset=10&q=ops', token: 'owner-token' });
  await client.opsLogs('audit', 20, 0, '');
  assert.deepEqual(requests[13], { method: 'GET', path: '/api/ops/logs?kind=audit&limit=20', token: 'owner-token' });

  const malformed = createHubApi({
    base: () => '', token: () => 'owner-token', code: () => undefined, transport: () => 'relay',
    tunnel: async (input) => {
      if (input.path === '/api/ops/diagnostics') return { status: 200, body: { ok: true } };
      if (input.path?.startsWith('/api/ops/logs')) return { status: 200, body: { ok: true, at: 'x', kind: 'audit', total: 0, lines: [{}] } };
      if (input.path === '/api/ops/backup') return { status: 200, body: { ok: true, at: 'x', backup: [] } };
      if (input.path === '/api/ops/backup/restore') return { status: 200, body: { ok: true, at: 'x', restored: { format: 1 } } };
      if (input.path === '/api/ops/metrics') return { status: 200, body: { message: '   ' } };
      if (input.path?.startsWith('/api/ops/traces')) return { status: 200, body: { ok: true, at: 'x', total: 0, stored: 0, spans: [] } };
      return { status: 403, body: { message: '权限不足：caregiver 不能执行 ops.read' } };
    },
  });
  await assert.rejects(() => malformed.opsDiagnostics(), /网关运维诊断格式不正确/);
  await assert.rejects(() => malformed.opsLogs('audit'), /网关运维日志格式不正确/);
  await assert.rejects(() => malformed.exportOpsBackup(), /网关配置备份格式不正确/);
  await assert.rejects(() => malformed.restoreOpsBackup({}), /网关配置恢复响应格式不正确/);
  await assert.rejects(() => malformed.opsMetrics(), /网关 Prometheus 指标格式不正确/);
  await assert.rejects(() => malformed.opsTraces(20), /网关运维链路格式不正确/);
  const emptyMetrics = createHubApi({
    base: () => '', token: () => 'owner-token', code: () => undefined, transport: () => 'relay',
    tunnel: async (input) => (input.path === '/api/ops/metrics'
      ? { status: 403, body: { message: '权限不足：guest 不能执行 ops.read' } }
      : { status: 200, body: { ok: true, at: 'x', total: 0, stored: 0, maxEntries: 200, spans: [] } }),
  });
  await assert.rejects(() => emptyMetrics.opsMetrics(), /权限不足：guest 不能执行 ops\.read/);
  const forbidden = createHubApi({
    base: () => '', token: () => 'care-token', code: () => undefined, transport: () => 'relay',
    tunnel: async () => ({ status: 403, body: { error: 'forbidden', message: '权限不足：caregiver 不能执行 ops.read' } }),
  });
  await assert.rejects(() => forbidden.opsDiagnostics(), /权限不足：caregiver 不能执行 ops\.read/);
  await assert.rejects(() => forbidden.opsMetrics(), /权限不足：caregiver 不能执行 ops\.read/);
});
