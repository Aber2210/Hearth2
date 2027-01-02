// Runtime adaptation panel (F3-07 / WU-133): read-only zone quality and open advice on the live page.
// Polls every 5 s while online; the latest request wins; opening/polling writes no audit entry.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { RuntimeAdaptationResponse, RuntimeAdvisoryHistoryRecord } from '@hearth/protocol';
import { useSession } from '../lib/session.tsx';
import {
  describeRuntimeAdvisory, describeRuntimeApplyDraft, describeRuntimeHistory, describeRuntimeSuggestion,
  describeRuntimeHistoryRemoved, describeRuntimeZone, filterRuntimeHistory, originalRuntimeHistoryIndex,
  RUNTIME_APPLY_DRAFT_FILE, RUNTIME_HISTORY_FILTER_LABEL, RUNTIME_HISTORY_KIND_LABEL, RUNTIME_MAP_FILE, runtimeHistoryKey,
  buildRuntimeApplyDraft, parseRuntimeHistoryRange, runtimeHistoryCsvFileName, runtimeHistoryFileName, runtimeHistoryZones,
  serializeRuntimeApplyDraft, serializeRuntimeHistory, serializeRuntimeHistoryCsv, serializeRuntimeMap, summarizeRuntime,
  type RuntimeHistoryFilter, type RuntimeHistoryKindFilter,
} from '../lib/runtime.ts';
import { Card } from './Card.tsx';
import { RuntimeMap } from './RuntimeMap.tsx';

export function RuntimePanel() {
  const session = useSession();
  const { runtimeAdaptation, link, role, clearRuntimeHistory, removeRuntimeHistory } = session;
  const [data, setData] = useState<RuntimeAdaptationResponse | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [historyFilter, setHistoryFilter] = useState<RuntimeHistoryFilter>('all');
  const [historyZone, setHistoryZone] = useState<string | null>(null);
  const [historyKind, setHistoryKind] = useState<RuntimeHistoryKindFilter>('all');
  const [historyFromS, setHistoryFromS] = useState('');
  const [historyToS, setHistoryToS] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);
  const [confirmRemoveKey, setConfirmRemoveKey] = useState<string | null>(null);
  const [removingKey, setRemovingKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const ticket = useRef(0);

  const load = useCallback((): void => {
    const mine = ++ticket.current;
    setBusy(true);
    runtimeAdaptation()
      .then((next) => {
        if (ticket.current !== mine) return;
        setData(next);
        setHistoryZone((zone) => (zone !== null && (next.history ?? []).some((entry) => entry.zoneId === zone) ? zone : null));
        setConfirmRemoveKey((key) => (key !== null && (next.history ?? []).some((entry) => runtimeHistoryKey(entry) === key) ? key : null));
        setError(undefined);
      })
      .catch((cause: unknown) => {
        if (ticket.current !== mine) return;
        setError(cause instanceof Error ? cause.message : '运行期自适配数据读取失败');
      })
      .finally(() => {
        if (ticket.current === mine) setBusy(false);
      });
  }, [runtimeAdaptation]);

  useEffect(() => {
    if (link !== 'online') return;
    load();
    const timer = window.setInterval(load, 5000);
    return () => {
      window.clearInterval(timer);
      ticket.current += 1;
    };
  }, [link, load]);

  const counts = data === undefined ? undefined : summarizeRuntime(data);
  const open = data?.advisories ?? [];
  const history = data?.history ?? [];
  const zones = runtimeHistoryZones(history);
  const activeZone = historyZone !== null && zones.some((zone) => zone.zoneId === historyZone) ? historyZone : null;
  const historyRange = parseRuntimeHistoryRange(historyFromS, historyToS);
  const filteredHistory = filterRuntimeHistory(history, historyFilter, activeZone, historyKind, historyRange.fromS, historyRange.toS);
  const applyDraft = data === undefined ? null : buildRuntimeApplyDraft(data);
  const exportApplyDraft = (): void => {
    if (data === undefined || applyDraft === null || applyDraft.count === 0) return;
    const blob = new Blob([serializeRuntimeApplyDraft(data)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = RUNTIME_APPLY_DRAFT_FILE;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const exportHistory = (): void => {
    if (data === undefined || filteredHistory.length === 0 || historyRange.error !== undefined) return;
    const blob = new Blob([serializeRuntimeHistory(data, historyFilter, activeZone, historyKind, historyRange.fromS, historyRange.toS)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = runtimeHistoryFileName(historyFilter, activeZone, historyKind, historyRange.fromS, historyRange.toS);
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const exportHistoryCsv = (): void => {
    if (data === undefined || filteredHistory.length === 0 || historyRange.error !== undefined) return;
    const blob = new Blob([serializeRuntimeHistoryCsv(data, historyFilter, activeZone, historyKind, historyRange.fromS, historyRange.toS)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = runtimeHistoryCsvFileName(historyFilter, activeZone, historyKind, historyRange.fromS, historyRange.toS);
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const exportRuntimeMap = (): void => {
    if (data === undefined) return;
    const text = serializeRuntimeMap(data);
    if (text === null) return;
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = RUNTIME_MAP_FILE;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const clearHistory = (): void => {
    if (clearing) return;
    setClearing(true);
    clearRuntimeHistory()
      .then(() => {
        setError(undefined);
        setNotice(undefined);
        setHistoryZone(null);
        setConfirmClear(false);
        setConfirmRemoveKey(null);
        load();
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : '清除建议历史失败'))
      .finally(() => setClearing(false));
  };
  const removeHistory = (entry: RuntimeAdvisoryHistoryRecord): void => {
    if (removingKey !== null) return;
    const index = originalRuntimeHistoryIndex(history, entry);
    if (index < 0) return;
    const key = runtimeHistoryKey(entry);
    setRemovingKey(key);
    removeRuntimeHistory(index)
      .then((answer) => {
        setError(undefined);
        setNotice(describeRuntimeHistoryRemoved(answer.removed, answer.remaining));
        setConfirmRemoveKey(null);
        load();
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : '删除建议历史失败'))
      .finally(() => setRemovingKey(null));
  };
  return (
    <Card
      title="运行期自适配"
      action={counts === undefined
        ? undefined
        : <span className={counts.degraded > 0 || counts.open > 0 ? 'count bad' : 'count'}>{counts.degraded} 退化 / {counts.open} 建议</span>}
    >
      <p className="hint">
        按各房间实际上报置信度学习质量基线（F3-07）；退化时只给出移位/调向/增点建议，不自动改配或写回方案。下方保留本次运行最近 20 条触发/清除历史，可按状态、区域、建议类型与触发秒范围筛选；建议历史按当前筛选导出 JSON/CSV（文件名含状态/区域/类型/触发范围），任意角色可导出未清除建议的“应用草案 JSON”（明确未应用、需人工复核后再改方案），owner 可逐条两步确认删除或清除全部历史（不清除已学基线与未清除建议）。{busy || clearing || removingKey !== null ? ' 处理中……' : ''}
      </p>
      {error !== undefined && <p className="hint bad">{error}</p>}
      {notice !== undefined && <p className="hint">{notice}</p>}
      {applyDraft !== null && applyDraft.count > 0 && <p className="hint">{describeRuntimeApplyDraft(applyDraft)}</p>}
      {data === undefined ? (
        error === undefined && <p className="hint">还没有运行期质量数据。</p>
      ) : (
        <>
          <p className="hint">
            观测时间 {data.at}：{counts?.total ?? 0} 个区域，退化 {counts?.degraded ?? 0}，当前未清除建议 {counts?.open ?? 0} 条。
          </p>
          <RuntimeMap data={data} />
          <ul className="family-reasons">
            {data.zones.map((zone) => (
              <li key={zone.zoneId}>{describeRuntimeZone(zone)}</li>
            ))}
          </ul>
          {open.length > 0 && (
            <>
              <b>当前建议（未清除）</b>
              <ul className="family-reasons">
                {open.map((advisory) => (
                  <li key={advisory.id}>
                    {describeRuntimeAdvisory(advisory)}
                    {advisory.suggestions.length > 0 && (
                      <ul>
                        {advisory.suggestions.map((suggestion, index) => (
                          <li key={`${advisory.id}-${index}`} className="hint">{describeRuntimeSuggestion(suggestion)}</li>
                        ))}
                      </ul>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
          {open.length === 0 && <p className="hint">当前没有未清除的退化建议。</p>}
          <div className="row wrap">
            <b>建议历史（最近 {history.length} 条，含仍开启与已清除）</b>
            <label className="hint">
              状态筛选{' '}
              <select value={historyFilter} onChange={(event) => setHistoryFilter(event.target.value as RuntimeHistoryFilter)}>
                {(Object.keys(RUNTIME_HISTORY_FILTER_LABEL) as RuntimeHistoryFilter[]).map((key) => (
                  <option key={key} value={key}>{RUNTIME_HISTORY_FILTER_LABEL[key]}</option>
                ))}
              </select>
            </label>
            <label className="hint">
              区域筛选{' '}
              <select value={activeZone ?? ''} onChange={(event) => setHistoryZone(event.target.value === '' ? null : event.target.value)}>
                <option value="">全部区域</option>
                {zones.map((zone) => (
                  <option key={zone.zoneId} value={zone.zoneId}>{zone.zoneName}（{zone.count}）</option>
                ))}
              </select>
            </label>
            <label className="hint">
              类型筛选{' '}
              <select
                aria-label="建议类型筛选"
                value={historyKind}
                onChange={(event) => setHistoryKind(event.target.value as RuntimeHistoryKindFilter)}
              >
                {(Object.keys(RUNTIME_HISTORY_KIND_LABEL) as RuntimeHistoryKindFilter[]).map((key) => (
                  <option key={key} value={key}>{RUNTIME_HISTORY_KIND_LABEL[key]}</option>
                ))}
              </select>
            </label>
            <label className="hint">
              触发≥s{' '}
              <input
                type="number"
                min="0"
                step="1"
                aria-label="触发起始秒"
                value={historyFromS}
                onChange={(event) => setHistoryFromS(event.target.value)}
              />
            </label>
            <label className="hint">
              触发≤s{' '}
              <input
                type="number"
                min="0"
                step="1"
                aria-label="触发结束秒"
                value={historyToS}
                onChange={(event) => setHistoryToS(event.target.value)}
              />
            </label>
            <span className="hint">显示 {filteredHistory.length} / 共 {history.length} 条</span>
          </div>
          {historyRange.error !== undefined && <p className="hint bad">{historyRange.error}</p>}
          {history.length === 0 ? (
            <p className="hint">尚无历史建议记录。</p>
          ) : filteredHistory.length === 0 ? (
            <p className="hint">当前筛选下没有历史建议记录。</p>
          ) : (
            <ul className="family-reasons">
              {filteredHistory.map((entry) => (
                <li key={runtimeHistoryKey(entry)}>
                  {describeRuntimeHistory(entry)}
                  {entry.suggestions.length > 0 && (
                    <ul>
                      {entry.suggestions.map((suggestion, suggestionIndex) => (
                        <li key={`${entry.id}-${entry.raisedAt}-${suggestionIndex}`} className="hint">
                          {describeRuntimeSuggestion(suggestion)}
                        </li>
                      ))}
                    </ul>
                  )}
                  {role === 'owner' && (
                    <span className="hint">
                      {confirmRemoveKey === runtimeHistoryKey(entry) ? (
                        <>
                          <button type="button" disabled={busy || clearing || removingKey !== null} onClick={() => removeHistory(entry)}>
                            {removingKey === runtimeHistoryKey(entry) ? '删除中……' : '确认删除此条'}
                          </button>
                          <button type="button" disabled={busy || clearing || removingKey !== null} onClick={() => setConfirmRemoveKey(null)}>取消删除</button>
                        </>
                      ) : (
                        <button type="button" disabled={busy || clearing || removingKey !== null} onClick={() => setConfirmRemoveKey(runtimeHistoryKey(entry))}>
                          删除此条
                        </button>
                      )}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <div className="row wrap">
        <button type="button" disabled={busy} onClick={load}>{busy ? '刷新中……' : '刷新运行期视图'}</button>
        {history.length > 0 && (
          <button type="button" disabled={filteredHistory.length === 0 || historyRange.error !== undefined} onClick={exportHistory}>导出建议历史 JSON</button>
        )}
        <button type="button" disabled={busy || clearing || filteredHistory.length === 0 || historyRange.error !== undefined} onClick={exportHistoryCsv}>
          导出建议历史 CSV
        </button>
        <button
          type="button"
          disabled={busy || clearing || applyDraft === null || applyDraft.count === 0}
          title="导出未清除退化建议的应用审计草案 JSON（未应用、需人工复核，不修改方案）"
          onClick={exportApplyDraft}
        >
          导出建议应用草案 JSON
        </button>
        <button
          type="button"
          disabled={busy || clearing || removingKey !== null || data?.map === undefined}
          title="导出运行期建议地图（房间/出入口几何）与区域质量、未清除建议 JSON（不写审计、不含令牌）"
          onClick={exportRuntimeMap}
        >
          导出地图与建议 JSON
        </button>
        {role === 'owner' && (confirmClear ? (
          <>
            <button type="button" disabled={busy || clearing || removingKey !== null || history.length === 0} onClick={clearHistory}>
              {clearing ? '清除中……' : '确认清除建议历史'}
            </button>
            <button type="button" disabled={busy || clearing || removingKey !== null} onClick={() => setConfirmClear(false)}>取消清除</button>
          </>
        ) : (
          <button type="button" disabled={busy || clearing || removingKey !== null || history.length === 0} onClick={() => setConfirmClear(true)}>
            清除建议历史
          </button>
        ))}
      </div>
    </Card>
  );
}
