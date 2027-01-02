// Drill evaluation report panel (F14-02 / WU-162 / WU-166 / WU-175): latest ended round and bounded history on
// the hub, polled every 5 s while online. Reads and exports write no audit; exports download locally as JSON.
// Owners can clear the persisted history after a two-step confirmation (audited on the hub).
import { useCallback, useEffect, useRef, useState } from 'react';
import type { DrillReportListResponse } from '@hearth/protocol';
import { useSession } from '../lib/session.tsx';
import {
  DRILL_REPORT_COMPARISON_FILE, DRILL_REPORT_FILTER_LABEL, DRILL_REPORT_WINDOW_LABEL, compareDrillReports,
  describeDrillReportAlert, describeDrillReportComparison, describeDrillReportMetrics, describeDrillReportOutcome,
  describeDrillReportRemoved, describeDrillReportsCleared, drillReportComparisonPair, drillReportFileName,
  DRILL_REPORT_PAGE_SIZE, drillReportHistoryCsvFileName, drillReportPageIndex, drillReportPageRange, drillReportPageSlice,
  originalDrillReportIndex,
  drillReportHistoryDrills, drillReportHistoryFileName, filterDrillReports, latestDrillReport, searchDrillReports,
  serializeDrillReport, serializeDrillReportComparison, serializeDrillReportHistory, serializeDrillReportHistoryCsv,
  type DrillReportHistoryFilter, type DrillReportTimeWindow,
} from '../lib/drillReport.ts';
import { Card } from './Card.tsx';

export function DrillReportPanel() {
  const session = useSession();
  const { link, role, drillReports, drillReportsCsv, clearDrillReports, removeDrillReport } = session;
  const [data, setData] = useState<DrillReportListResponse | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [confirmDeleteIndex, setConfirmDeleteIndex] = useState<number | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [csvExporting, setCsvExporting] = useState(false);
  const [csvError, setCsvError] = useState<string | undefined>(undefined);
  const [historyFilter, setHistoryFilter] = useState<DrillReportHistoryFilter>('all');
  const [historyWindow, setHistoryWindow] = useState<DrillReportTimeWindow>('all');
  const [historyQuery, setHistoryQuery] = useState('');
  const [historyDrill, setHistoryDrill] = useState<string | null>(null);
  const [historyPage, setHistoryPage] = useState(1);
  const [compareCandidate, setCompareCandidate] = useState<number | null>(null);
  const [compareBaseline, setCompareBaseline] = useState<number | null>(null);
  const ticket = useRef(0);

  const load = useCallback((): void => {
    const mine = ++ticket.current;
    setBusy(true);
    drillReports()
      .then((next) => {
        if (ticket.current !== mine) return;
        setData(next);
        setHistoryDrill((drill) => (drill !== null && next.reports.some((entry) => entry.drillId === drill) ? drill : null));
        setCompareCandidate((index) => (index !== null && index >= 0 && index < next.reports.length ? index : null));
        setCompareBaseline((index) => (index !== null && index >= 0 && index < next.reports.length ? index : null));
        setConfirmDeleteIndex((index) => (index !== null && index >= 0 && index < next.reports.length ? index : null));
        if (next.reports.length === 0) setConfirmClear(false);
        setError(undefined);
      })
      .catch((cause: unknown) => {
        if (ticket.current !== mine) return;
        setError(cause instanceof Error ? cause.message : '演练评测报告历史读取失败');
      })
      .finally(() => {
        if (ticket.current === mine) setBusy(false);
      });
  }, [drillReports]);

  useEffect(() => {
    if (link !== 'online') return;
    load();
    const timer = window.setInterval(load, 5000);
    return () => {
      window.clearInterval(timer);
      ticket.current += 1;
    };
  }, [link, load]);

  const reports = data?.reports ?? [];
  const drills = drillReportHistoryDrills(reports);
  const activeDrill = historyDrill !== null && drills.some((entry) => entry.drillId === historyDrill) ? historyDrill : null;
  const filteredReports = searchDrillReports(
    filterDrillReports(reports, historyFilter, activeDrill, historyWindow, data?.at),
    historyQuery,
  );
  const pageInfo = drillReportPageRange(filteredReports.length, historyPage);
  const pagedReports = drillReportPageSlice(filteredReports, pageInfo.page);
  useEffect(() => {
    setHistoryPage((page) => drillReportPageIndex(filteredReports.length, page));
  }, [filteredReports.length]);
  const report = data === undefined ? null : latestDrillReport(data);
  const comparisonPair = drillReportComparisonPair(reports, compareCandidate, compareBaseline);
  const candidateIndex = comparisonPair?.candidateIndex ?? null;
  const baselineIndex = comparisonPair?.baselineIndex ?? null;
  const comparison = comparisonPair === null ? null : compareDrillReports(comparisonPair.baseline, comparisonPair.candidate);
  const exportReport = (): void => {
    if (!data || !report) return;
    const blob = new Blob([serializeDrillReport({ at: data.at, report })], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const linkElement = document.createElement('a');
    linkElement.href = url;
    linkElement.download = drillReportFileName(report);
    linkElement.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const exportHistory = (): void => {
    if (!data || filteredReports.length === 0) return;
    const blob = new Blob([serializeDrillReportHistory(data, historyFilter, activeDrill, historyWindow, historyQuery)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const linkElement = document.createElement('a');
    linkElement.href = url;
    linkElement.download = drillReportHistoryFileName(historyFilter, activeDrill, historyWindow, historyQuery);
    linkElement.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const exportHistoryCsv = (): void => {
    if (!data || filteredReports.length === 0) return;
    const blob = new Blob([serializeDrillReportHistoryCsv(data, historyFilter, activeDrill, historyWindow, historyQuery)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const linkElement = document.createElement('a');
    linkElement.href = url;
    linkElement.download = drillReportHistoryCsvFileName(historyFilter, activeDrill, historyWindow, historyQuery);
    linkElement.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const exportHistoryCsvFromHub = (): void => {
    if (csvExporting || filteredReports.length === 0) return;
    setCsvExporting(true);
    setCsvError(undefined);
    drillReportsCsv(historyFilter, activeDrill, historyWindow, historyQuery)
      .then((text) => {
        const blob = new Blob([text], { type: 'text/csv;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const linkElement = document.createElement('a');
        linkElement.href = url;
        linkElement.download = drillReportHistoryCsvFileName(historyFilter, activeDrill, historyWindow, historyQuery);
        linkElement.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      })
      .catch((cause: unknown) => {
        setCsvError(cause instanceof Error ? cause.message : '服务端 CSV 导出失败');
      })
      .finally(() => setCsvExporting(false));
  };
  const exportComparison = (): void => {
    if (comparison === null) return;
    const blob = new Blob([serializeDrillReportComparison(comparison)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const linkElement = document.createElement('a');
    linkElement.href = url;
    linkElement.download = DRILL_REPORT_COMPARISON_FILE;
    linkElement.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const deleteReport = (index: number): void => {
    if (deleting) return;
    setDeleting(true);
    setError(undefined);
    removeDrillReport(index)
      .then((result) => {
        setConfirmDeleteIndex(null);
        setNotice(describeDrillReportRemoved(result.removed, result.remaining));
        load();
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : '删除演练评测报告历史失败'))
      .finally(() => setDeleting(false));
  };
  const clearHistory = (): void => {
    setClearing(true);
    setError(undefined);
    clearDrillReports()
      .then((result) => {
        setConfirmClear(false);
        setNotice(describeDrillReportsCleared(result.cleared));
        load();
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : '清除演练评测报告历史失败'))
      .finally(() => setClearing(false));
  };

  return (
    <Card
      title="演练评测报告"
      action={report === null ? undefined : <span className={report.pass ? 'count' : 'count bad'}>{report.pass ? '通过' : '未通过'}</span>}
    >
      <p className="hint">
        最近一次已结束演练的告警层评测（召回/误报/模拟延迟，F14-02）及最近 20 条历史报告（最新在前，可按结果/演练/时间范围/关键词筛选并按当前筛选本地导出 JSON/CSV，在线可由网关按同一筛选导出 CSV）；只读，刷新与导出不写审计；列表每页显示 10 条（导出仍为当前筛选全部结果）；≥2 条历史时可将所选轮次与基准轮对比并导出；owner 可逐条确认删除某条历史或二次确认清除全部历史（写审计，保留进行中轮次）。
        {busy || clearing || deleting ? ' 处理中……' : ''}
      </p>
      {error !== undefined && <p className="hint bad">{error}</p>}
      {csvError !== undefined && <p className="hint bad">服务端 CSV 导出失败：{csvError}</p>}
      {notice !== undefined && <p className="hint">{notice}</p>}
      {data === undefined ? (
        error === undefined && <p className="hint">还没有演练评测报告。</p>
      ) : report === null ? (
        <p className="hint">尚未完成任何演练轮次；启动并结束一次演练后在此显示报告。</p>
      ) : (
        <>
          <p className="hint">报告时间 {data.at} · 开始 {report.startedAt} · 结束 {report.endedAt}</p>
          <b className={report.pass ? undefined : 'bad'}>{describeDrillReportOutcome(report)}</b>
          <p className="hint">{describeDrillReportMetrics(report)}</p>
          <b>告警汇总（按首次触发时间）</b>
          {report.alerts.length === 0 ? (
            <p className="hint">本轮未触发任何告警。</p>
          ) : (
            <ul className="family-reasons">
              {report.alerts.map((alert) => (
                <li key={alert.type}>{describeDrillReportAlert(alert)}</li>
              ))}
            </ul>
          )}
          <div className="row wrap">
            <b>历史报告（最近 {reports.length} 条，最新在前；含上方最新一份）</b>
            <label className="hint">
              结果筛选{' '}
              <select aria-label="结果筛选" value={historyFilter} onChange={(event) => { setHistoryFilter(event.target.value as DrillReportHistoryFilter); setHistoryPage(1); }}>
                {(Object.keys(DRILL_REPORT_FILTER_LABEL) as DrillReportHistoryFilter[]).map((key) => (
                  <option key={key} value={key}>{DRILL_REPORT_FILTER_LABEL[key]}</option>
                ))}
              </select>
            </label>
            <label className="hint">
              演练筛选{' '}
              <select aria-label="演练筛选" value={activeDrill ?? ''} onChange={(event) => { setHistoryDrill(event.target.value === '' ? null : event.target.value); setHistoryPage(1); }}>
                <option value="">全部演练</option>
                {drills.map((entry) => (
                  <option key={entry.drillId} value={entry.drillId}>{entry.name}（{entry.count}）</option>
                ))}
              </select>
            </label>
            <label className="hint">
              时间范围{' '}
              <select aria-label="时间范围" value={historyWindow} onChange={(event) => { setHistoryWindow(event.target.value as DrillReportTimeWindow); setHistoryPage(1); }}>
                {(Object.keys(DRILL_REPORT_WINDOW_LABEL) as DrillReportTimeWindow[]).map((key) => (
                  <option key={key} value={key}>{DRILL_REPORT_WINDOW_LABEL[key]}</option>
                ))}
              </select>
            </label>
            <label className="hint">
              搜索{' '}
              <input
                type="search"
                aria-label="搜索演练报告历史"
                value={historyQuery}
                placeholder="演练/名称/原因/误报类型"
                disabled={busy}
                onChange={(event) => { setHistoryQuery(event.target.value); setHistoryPage(1); }}
              />
            </label>
            <span className="hint">显示 {filteredReports.length} / 共 {reports.length} 条</span>
          </div>
          {filteredReports.length > 0 && (
            <div className="row wrap">
              <span className="hint">第 {pageInfo.page} / {pageInfo.pages} 页（每页 {DRILL_REPORT_PAGE_SIZE} 条，第 {pageInfo.start}–{pageInfo.end} 条）</span>
              <button type="button" aria-label="上一页" disabled={pageInfo.page <= 1 || busy || clearing || deleting} onClick={() => setHistoryPage(pageInfo.page - 1)}>上一页</button>
              <button type="button" aria-label="下一页" disabled={pageInfo.page >= pageInfo.pages || busy || clearing || deleting} onClick={() => setHistoryPage(pageInfo.page + 1)}>下一页</button>
            </div>
          )}
          {reports.length === 0 ? (
            <p className="hint">尚无历史报告。</p>
          ) : filteredReports.length === 0 ? (
            <p className="hint">当前筛选/搜索下没有历史报告。</p>
          ) : (
            <ul className="family-reasons">
              {pagedReports.map((item, index) => {
                const sourceIndex = originalDrillReportIndex(reports, item);
                const confirming = sourceIndex >= 0 && confirmDeleteIndex === sourceIndex;
                return (
                  <li key={`${item.drillId}-${item.endedAt}-${index}`}>
                    {describeDrillReportOutcome(item)}；{describeDrillReportMetrics(item)}
                    {role === 'owner' && sourceIndex >= 0 && (confirming ? (
                      <>
                        {' '}
                        <button type="button" disabled={busy || clearing || deleting || deleting} onClick={() => deleteReport(sourceIndex)}>
                          {deleting ? '删除中……' : '确认删除此条'}
                        </button>
                        <button type="button" disabled={busy || clearing || deleting || deleting} onClick={() => setConfirmDeleteIndex(null)}>取消</button>
                      </>
                    ) : (
                      <>
                        {' '}
                        <button type="button" disabled={busy || clearing || deleting || deleting} onClick={() => setConfirmDeleteIndex(sourceIndex)}>
                          删除此条
                        </button>
                      </>
                    ))}
                  </li>
                );
              })}
            </ul>
          )}
          {comparison !== null && comparisonPair !== null && candidateIndex !== null && baselineIndex !== null && (
            <>
              <div className="row wrap">
                <b>轮次对比（所选轮次 vs 基准轮）</b>
                <label className="hint">
                  对比轮次{' '}
                  <select aria-label="对比轮次" value={candidateIndex} onChange={(event) => setCompareCandidate(Number(event.target.value))}>
                    {reports.map((item, index) => (
                      <option key={`${item.drillId}-${item.endedAt}-${index}`} value={index}>
                        {item.name} · {item.endedAt} · {item.pass ? '通过' : '未通过'}{index === 0 ? '（最新）' : ''}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="hint">
                  基准轮次{' '}
                  <select aria-label="基准轮次" value={baselineIndex} onChange={(event) => setCompareBaseline(Number(event.target.value))}>
                    {reports.map((item, index) => index === candidateIndex ? null : (
                      <option key={`${item.drillId}-${item.endedAt}-${index}`} value={index}>
                        {item.name} · {item.endedAt} · {item.pass ? '通过' : '未通过'}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <ul className="family-reasons">
                {describeDrillReportComparison(comparison).map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
      <div className="row wrap">
        <button type="button" disabled={busy || clearing || deleting} onClick={load}>{busy ? '刷新中…' : '刷新演练报告'}</button>
        <button type="button" disabled={busy || clearing || deleting || report === null} onClick={exportReport}>导出演练报告 JSON</button>
        <button type="button" disabled={busy || clearing || deleting || filteredReports.length === 0} onClick={exportHistory}>导出报告历史 JSON</button>
        <button type="button" disabled={busy || clearing || deleting || filteredReports.length === 0} onClick={exportHistoryCsv}>导出报告历史 CSV</button>
        <button type="button" disabled={busy || clearing || deleting || csvExporting || filteredReports.length === 0} onClick={exportHistoryCsvFromHub}>
          {csvExporting ? '网关导出中……' : '从网关导出筛选 CSV'}
        </button>
        <button type="button" disabled={busy || clearing || deleting || comparison === null} onClick={exportComparison}>导出轮次对比 JSON</button>
        {role === 'owner' && (confirmClear ? (
          <>
            <button type="button" disabled={busy || clearing || deleting || reports.length === 0} onClick={clearHistory}>
              {clearing ? '清除中……' : '确认清除报告历史'}
            </button>
            <button type="button" disabled={busy || clearing || deleting} onClick={() => setConfirmClear(false)}>取消清除</button>
          </>
        ) : (
          <button type="button" disabled={busy || clearing || deleting || reports.length === 0} onClick={() => setConfirmClear(true)}>
            清除报告历史
          </button>
        ))}
      </div>
    </Card>
  );
}
