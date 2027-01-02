// Owner operations panel (F13-04/F13-05): local diagnostics snapshot, audit/alert log tail and config backup
// export/restore through the owner API. Mounted only for the owner role while online; every call goes through
// hubApi so it works over direct HTTP and the encrypted relay tunnel alike. No tokens or secrets are shown.
import { Fragment, useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import type { OpsDiagnosticsResponse, OpsLogsResponse, OpsTracesResponse } from '@hearth/protocol';
import {
  backupChecksumHint, backupFilename, checkOpsBackupFile, checkText, diagnosticsRows,
  logLineSummary, metricsSummary, OPS_DIAGNOSTICS_FILE, OPS_LOG_LIMIT_OPTIONS, OPS_METRICS_FILE, OPS_STATUS_LABEL,
  OPS_TRACE_LIMIT_OPTIONS, OPS_TRACES_FILE, opsLogTailFilename, opsLogTailText, opsMetricsDownloadText, parseBackupJson,
  restoreNotice, serializeOpsDiagnostics, serializeOpsTraces, traceSpanSummary, tracesSummary,
} from '../lib/opsForm.ts';
import { OPS_METRICS_CSV_FILE, opsMetricsHighlights, parsePrometheusText, serializePrometheusCsv } from '../lib/opsMetricsParse.ts';
import { useSession } from '../lib/session.tsx';
import { Card } from './Card.tsx';

export function OpsPanel() {
  const { opsDiagnostics, opsLogs, opsMetrics, opsTraces, exportOpsBackup, restoreOpsBackup } = useSession();
  const [diagnostics, setDiagnostics] = useState<OpsDiagnosticsResponse | undefined>(undefined);
  const [diagBusy, setDiagBusy] = useState(false);
  const [diagError, setDiagError] = useState<string | undefined>(undefined);
  const [logKind, setLogKind] = useState<'audit' | 'alerts'>('audit');
  const [logLimit, setLogLimit] = useState<number>(20);
  const [logOffset, setLogOffset] = useState(0);
  const [logs, setLogs] = useState<OpsLogsResponse | undefined>(undefined);
  const [logBusy, setLogBusy] = useState(false);
  const [logError, setLogError] = useState<string | undefined>(undefined);
  const [logQuery, setLogQuery] = useState('');
  const [metrics, setMetrics] = useState<string | undefined>(undefined);
  const [metricsBusy, setMetricsBusy] = useState(false);
  const [metricsError, setMetricsError] = useState<string | undefined>(undefined);
  const [traces, setTraces] = useState<OpsTracesResponse | undefined>(undefined);
  const [traceBusy, setTraceBusy] = useState(false);
  const [traceError, setTraceError] = useState<string | undefined>(undefined);
  const [traceLimit, setTraceLimit] = useState<number>(20);
  const [traceOffset, setTraceOffset] = useState(0);
  const [traceQuery, setTraceQuery] = useState('');
  const [backupText, setBackupText] = useState('');
  const [backupNotice, setBackupNotice] = useState<string | undefined>(undefined);
  const [backupError, setBackupError] = useState<string | undefined>(undefined);
  const [backupBusy, setBackupBusy] = useState(false);
  const [restoreNoticeText, setRestoreNoticeText] = useState<string | undefined>(undefined);
  const [restoreError, setRestoreError] = useState<string | undefined>(undefined);
  const [restoreBusy, setRestoreBusy] = useState(false);
  const backupPickerRef = useRef<HTMLInputElement>(null);
  const logTicket = useRef(0);
  const traceTicket = useRef(0);

  const shownLogs = logs === undefined ? [] : logs.lines;
  const shownTraces = traces === undefined ? [] : traces.spans;
  const metricHighlights = metrics === undefined ? [] : opsMetricsHighlights(metrics);

  const refreshDiagnostics = useCallback(async (): Promise<void> => {
    setDiagBusy(true);
    setDiagError(undefined);
    try {
      setDiagnostics(await opsDiagnostics());
    } catch (cause) {
      setDiagError(cause instanceof Error ? cause.message : '诊断读取失败');
    } finally {
      setDiagBusy(false);
    }
  }, [opsDiagnostics]);

  useEffect(() => {
    void refreshDiagnostics();
  }, [refreshDiagnostics]);

  const loadLogs = async (kind: 'audit' | 'alerts', offset = 0, query = logQuery): Promise<void> => {
    const mine = ++logTicket.current;
    setLogBusy(true);
    setLogError(undefined);
    try {
      const next = await opsLogs(kind, logLimit, offset, query);
      if (mine !== logTicket.current) return;
      setLogs(next);
      setLogOffset(offset);
    } catch (cause) {
      if (mine !== logTicket.current) return;
      setLogError(cause instanceof Error ? cause.message : '日志读取失败');
    } finally {
      if (mine === logTicket.current) setLogBusy(false);
    }
  };

  const downloadLogs = (): void => {
    if (logs === undefined || shownLogs.length === 0) return;
    const blob = new Blob([opsLogTailText({ ...logs, lines: shownLogs })], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = opsLogTailFilename(logs.kind);
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const loadMetrics = async (): Promise<void> => {
    setMetricsBusy(true);
    setMetricsError(undefined);
    try {
      setMetrics(await opsMetrics());
    } catch (cause) {
      setMetricsError(cause instanceof Error ? cause.message : '指标读取失败');
    } finally {
      setMetricsBusy(false);
    }
  };

  const loadTraces = async (offset = 0, query = traceQuery): Promise<void> => {
    const mine = ++traceTicket.current;
    setTraceBusy(true);
    setTraceError(undefined);
    try {
      const next = await opsTraces(traceLimit, offset, query);
      if (mine !== traceTicket.current) return;
      setTraces(next);
      setTraceOffset(offset);
    } catch (cause) {
      if (mine !== traceTicket.current) return;
      setTraceError(cause instanceof Error ? cause.message : '链路读取失败');
    } finally {
      if (mine === traceTicket.current) setTraceBusy(false);
    }
  };

  const downloadTraces = (): void => {
    if (traces === undefined || shownTraces.length === 0) return;
    const blob = new Blob([serializeOpsTraces({ ...traces, spans: shownTraces })], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = OPS_TRACES_FILE;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const downloadDiagnostics = (): void => {
    if (diagnostics === undefined) return;
    const blob = new Blob([serializeOpsDiagnostics(diagnostics)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = OPS_DIAGNOSTICS_FILE;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const downloadMetrics = (): void => {
    if (metrics === undefined || metrics.trim() === '') return;
    const blob = new Blob([opsMetricsDownloadText(metrics)], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = OPS_METRICS_FILE;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const downloadMetricsCsv = (): void => {
    if (metrics === undefined || metrics.trim() === '' || parsePrometheusText(metrics).length === 0) return;
    const blob = new Blob([serializePrometheusCsv(metrics)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = OPS_METRICS_CSV_FILE;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const exportBackup = async (): Promise<void> => {
    setBackupBusy(true);
    setBackupError(undefined);
    setBackupNotice(undefined);
    setRestoreNoticeText(undefined);
    setRestoreError(undefined);
    try {
      const backup = await exportOpsBackup();
      setBackupText(`${JSON.stringify(backup, null, 2)}\n`);
      setBackupNotice(`已导出配置备份（format ${String(backup.format)}，校验和 ${backupChecksumHint(backup)}…）`);
    } catch (cause) {
      setBackupError(cause instanceof Error ? cause.message : '配置备份导出失败');
    } finally {
      setBackupBusy(false);
    }
  };

  const downloadBackup = (): void => {
    if (backupText.trim() === '') return;
    const blob = new Blob([backupText], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = backupFilename(new Date().toISOString());
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const restoreBackup = async (): Promise<void> => {
    const parsed = parseBackupJson(backupText);
    if (!parsed.ok) {
      setRestoreError(parsed.error);
      setRestoreNoticeText(undefined);
      return;
    }
    setRestoreBusy(true);
    setRestoreError(undefined);
    setRestoreNoticeText(undefined);
    try {
      const summary = await restoreOpsBackup(parsed.backup);
      setRestoreNoticeText(restoreNotice(summary));
      void refreshDiagnostics();
    } catch (cause) {
      setRestoreError(cause instanceof Error ? cause.message : '配置恢复失败');
    } finally {
      setRestoreBusy(false);
    }
  };

  const onBackupFile = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const check = checkOpsBackupFile(file);
    if (!check.ok) {
      setRestoreError(check.error);
      setRestoreNoticeText(undefined);
      return;
    }
    file.text()
      .then((text) => {
        setBackupText(text);
        setBackupNotice(undefined);
        setBackupError(undefined);
        setRestoreError(undefined);
        setRestoreNoticeText(undefined);
      })
      .catch((cause: unknown) => setRestoreError(cause instanceof Error ? cause.message : '备份文件读取失败'));
  };

  const busy = backupBusy || restoreBusy || metricsBusy || traceBusy;
  return (
    <Card title="运维与诊断">
      <p className="hint">仅所有者可见：本地诊断、Prometheus 指标、请求链路、日志尾部与配置备份导入导出；不显示令牌或密钥。</p>
      <div className="row wrap">
        <button type="button" onClick={() => void refreshDiagnostics()} disabled={diagBusy || busy}>
          {diagBusy ? '诊断中……' : '刷新诊断'}
        </button>
        <button type="button" onClick={downloadDiagnostics} disabled={diagBusy || busy || diagnostics === undefined}>
          下载诊断 JSON
        </button>
        {diagnostics !== undefined && (
          <span className={`hint${diagnostics.status === 'ok' ? '' : ' bad'}`}>
            {OPS_STATUS_LABEL[diagnostics.status]} · {diagnostics.at}
          </span>
        )}
      </div>
      {diagError !== undefined && <p className="hint bad">诊断失败：{diagError}</p>}
      {diagnostics !== undefined && (
        <>
          <ul className="ops-checks">
            {diagnostics.checks.map((check) => (
              <li key={check.name} className={check.ok ? 'tag ok' : 'tag bad'}>{checkText(check)}</li>
            ))}
          </ul>
          <dl className="facts">
            {diagnosticsRows(diagnostics).map((row) => (
              <Fragment key={row.label}>
                <dt>{row.label}</dt>
                <dd>{row.value}</dd>
              </Fragment>
            ))}
          </dl>
        </>
      )}

      <h3>Prometheus 指标</h3>
      <div className="row wrap">
        <button type="button" onClick={() => void loadMetrics()} disabled={metricsBusy || busy}>
          {metricsBusy ? '读取中……' : '读取 Prometheus 指标'}
        </button>
        <button
          type="button"
          onClick={downloadMetrics}
          disabled={metricsBusy || busy || metrics === undefined || metrics.trim() === ''}
        >
          下载指标文本
        </button>
        <button
          type="button"
          onClick={downloadMetricsCsv}
          disabled={metricsBusy || busy || metrics === undefined || metrics.trim() === '' || parsePrometheusText(metrics).length === 0}
        >
          下载指标 CSV
        </button>
        {metrics !== undefined && <span className="hint">{metricsSummary(metrics)}</span>}
      </div>
      {metricsError !== undefined && <p className="hint bad">指标读取失败：{metricsError}</p>}
      {metrics !== undefined && metricHighlights.length > 0 && (
        <dl className="facts" aria-label="Prometheus 指标摘要">
          {metricHighlights.map((item) => (
            <Fragment key={item.key}>
              <dt>{item.label}</dt>
              <dd>{item.value}</dd>
            </Fragment>
          ))}
        </dl>
      )}
      {metrics !== undefined && (
        <pre className="ops-json ops-log" aria-label="Prometheus 指标">{metrics}</pre>
      )}

      <h3>请求链路追踪</h3>
      <div className="row wrap">
        <select
          value={traceLimit}
          aria-label="链路条数"
          onChange={(event) => setTraceLimit(Number(event.target.value))}
        >
          {OPS_TRACE_LIMIT_OPTIONS.map((value) => (
            <option key={value} value={value}>{`最近 ${value} 条`}</option>
          ))}
        </select>
        <input
          type="search"
          value={traceQuery}
          aria-label="筛选链路"
          placeholder="筛选链路（方法/路径/状态）"
          onChange={(event) => {
            const value = event.target.value;
            setTraceQuery(value);
            if (traces !== undefined) void loadTraces(0, value);
          }}
        />
        <button type="button" onClick={() => void loadTraces(0, traceQuery)} disabled={traceBusy || busy}>
          {traceBusy ? '读取中……' : '读取链路追踪'}
        </button>
        <button type="button" onClick={downloadTraces} disabled={traces === undefined || shownTraces.length === 0}>
          下载链路 JSON
        </button>
        {traces !== undefined && (
          <>
            <button
              type="button"
              aria-label="上一页链路"
              onClick={() => void loadTraces(Math.max(0, traceOffset - traceLimit), traceQuery)}
              disabled={traceBusy || busy || traceOffset <= 0}
            >
              上一页链路
            </button>
            <button
              type="button"
              aria-label="下一页链路"
              onClick={() => void loadTraces(traceOffset + traceLimit, traceQuery)}
              disabled={traceBusy || busy || traces.spans.length === 0 || traceOffset + traces.spans.length >= (traces.matched ?? traces.stored)}
            >
              下一页链路
            </button>
            <span className="hint">
              {traces.matched === undefined ? '' : `命中 ${traces.matched} 条 · `}
              {traceQuery.trim() === '' ? '' : `本页 ${shownTraces.length} 条 · `}
              {traceOffset > 0 ? `跳过最新 ${traceOffset} 条 · ` : ''}
              {tracesSummary(traces.total, traces.stored, traces.maxEntries)}
            </span>
          </>
        )}
      </div>
      {traceError !== undefined && <p className="hint bad">链路读取失败：{traceError}</p>}
      {traces !== undefined && traces.spans.length > 0 && shownTraces.length > 0 && (
        <pre className="ops-json ops-log" aria-label="运维链路">{shownTraces.map(traceSpanSummary).join('\n')}</pre>
      )}
      {traces !== undefined && shownTraces.length === 0 && traceQuery.trim() !== '' && (traces.matched ?? 0) === 0 && (
        <p className="hint">没有匹配“{traceQuery.trim()}”的请求链路。</p>
      )}
      {traces !== undefined && shownTraces.length === 0 && (traceQuery.trim() === '' || (traces.matched ?? 0) > 0) && (
        <p className="hint">暂无请求链路记录。</p>
      )}

      <h3>本地日志尾部</h3>
      <div className="row wrap">
        <select
          value={logKind}
          aria-label="日志类型"
          onChange={(event) => setLogKind(event.target.value === 'alerts' ? 'alerts' : 'audit')}
        >
          <option value="audit">审计日志</option>
          <option value="alerts">告警日志</option>
        </select>
        <select
          value={logLimit}
          aria-label="日志条数"
          onChange={(event) => setLogLimit(Number(event.target.value))}
        >
          {OPS_LOG_LIMIT_OPTIONS.map((value) => (
            <option key={value} value={value}>{`最近 ${value} 条`}</option>
          ))}
        </select>
        <input
          type="search"
          value={logQuery}
          aria-label="筛选日志"
          placeholder="筛选日志（时间/类型/详情）"
          onChange={(event) => {
            const value = event.target.value;
            setLogQuery(value);
            if (logs !== undefined) void loadLogs(logKind, 0, value);
          }}
        />
        <button type="button" onClick={() => void loadLogs(logKind, 0, logQuery)} disabled={logBusy || busy}>
          {logBusy ? '读取中……' : '读取日志尾部'}
        </button>
        <button type="button" onClick={downloadLogs} disabled={logs === undefined || shownLogs.length === 0}>
          下载日志文本
        </button>
        {logs !== undefined && (
          <>
            <button
              type="button"
              aria-label="上一页日志"
              onClick={() => void loadLogs(logs.kind, Math.max(0, logOffset - logLimit), logQuery)}
              disabled={logBusy || busy || logOffset <= 0}
            >
              上一页日志
            </button>
            <button
              type="button"
              aria-label="下一页日志"
              onClick={() => void loadLogs(logs.kind, logOffset + logLimit, logQuery)}
              disabled={logBusy || busy || logs.lines.length === 0 || logOffset + logs.lines.length >= (logs.matched ?? logs.total)}
            >
              下一页日志
            </button>
            <span className="hint">
              {logs.kind === 'audit' ? '审计' : '告警'} 显示 {shownLogs.length} 条（命中 {logs.matched ?? logs.total} / 共 {logs.total} 条）
              {logOffset > 0 ? ` · 跳过最新 ${logOffset} 条` : ''}
            </span>
          </>
        )}
      </div>
      {logError !== undefined && <p className="hint bad">日志读取失败：{logError}</p>}
      {logs !== undefined && logs.lines.length > 0 && shownLogs.length > 0 && (
        <pre className="ops-json ops-log" aria-label="运维日志">{shownLogs.map(logLineSummary).join('\n')}</pre>
      )}
      {logs !== undefined && shownLogs.length === 0 && logQuery.trim() !== '' && (logs.matched ?? 0) === 0 && (
        <p className="hint">没有匹配“{logQuery.trim()}”的日志。</p>
      )}
      {logs !== undefined && shownLogs.length === 0 && (logQuery.trim() === '' || (logs.matched ?? 0) > 0) && (
        <p className="hint">暂无日志记录。</p>
      )}

      <h3>配置备份导出与恢复</h3>
      <div className="row wrap">
        <button type="button" onClick={() => void exportBackup()} disabled={busy}>
          {backupBusy ? '导出中……' : '导出配置备份'}
        </button>
        <button type="button" onClick={downloadBackup} disabled={backupText.trim() === ''}>
          下载备份 JSON
        </button>
        <button
          type="button"
          className="primary"
          onClick={() => void restoreBackup()}
          disabled={busy || backupText.trim() === ''}
        >
          {restoreBusy ? '恢复中……' : '恢复此备份'}
        </button>
        <button type="button" onClick={() => backupPickerRef.current?.click()} disabled={busy}>
          选择备份文件
        </button>
        <input
          ref={backupPickerRef}
          type="file"
          accept=".json,application/json"
          style={{ display: 'none' }}
          onChange={onBackupFile}
        />
      </div>
      {backupNotice !== undefined && <p className="hint">{backupNotice}</p>}
      {backupError !== undefined && <p className="hint bad">导出失败：{backupError}</p>}
      {restoreNoticeText !== undefined && <p className="hint">{restoreNoticeText}</p>}
      {restoreError !== undefined && <p className="hint bad">恢复失败：{restoreError}</p>}
      <textarea
        className="ops-json"
        value={backupText}
        onChange={(event) => setBackupText(event.target.value)}
        aria-label="配置备份 JSON"
        spellCheck={false}
        placeholder="点击“导出配置备份”生成、粘贴备份 JSON 或选择备份文件后点击“恢复此备份”"
      />
      <p className="hint">备份含留存策略、通知策略与知情同意记录（带 SHA-256 校验和），不含账号令牌、密钥或历史日志；恢复为合并补缺并覆盖策略。</p>
    </Card>
  );
}
