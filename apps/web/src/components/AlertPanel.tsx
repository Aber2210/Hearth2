// Alerts as the hub keeps them (F7-04, F7-06, F7-07): the gravest still open on top, each saying why it was
// raised, and each with a way to record that someone has seen to it.
import { useState } from 'react';
import type { AlertRecord, ReplayFrame } from '@hearth/protocol';
import { ALERT_LABEL, SEVERITY_LABEL, clock } from '../lib/text.ts';
import { snapshotSummary, vitalTrendView } from '../lib/alertContextView.ts';
import { useSession } from '../lib/session.tsx';
import { Card } from './Card.tsx';

export function AlertPanel({ replay = null }: { replay?: ReplayFrame | null } = {}) {
  const session = useSession();
  const [notes, setNotes] = useState<Readonly<Record<string, string>>>({});
  const replaying = replay !== null;
  const shown = (replay === null ? session.alerts : replay.alerts).filter((a) => !a.suppressed);
  const open = shown.filter((a) => a.status !== 'closed');
  const closed = shown.filter((a) => a.status === 'closed');
  const noteOf = (alert: AlertRecord): string => notes[alert.id] ?? '';

  return (
    <Card
      title="告警"
      action={open.length > 0 ? <span className="count">{open.length}</span> : undefined}
    >
      {replaying && <p className="hint">回放中：以下为该时刻的告警记录，只读不可处置。</p>}
      {shown.length === 0 ? (
        <p className="hint">
          {replaying ? '回放时刻没有告警记录。' : session.snapshot ? '没有进行中的告警。' : '还没有收到状态。'}
        </p>
      ) : (
        <>
          {open.length === 0 && <p className="hint">没有进行中的告警。</p>}
          <ul className="alerts">
            {open.map((alert) => (
              <li key={alert.id} className={`alert sev-${alert.severity}`}>
                <div className="alert-top">
                  <span className="sev">{SEVERITY_LABEL[alert.severity]}</span>
                  <b>{ALERT_LABEL[alert.type]}</b>
                  <time>{clock(alert.raisedAt)}</time>
                  {alert.escalatedAt !== undefined && <span className="tag">已升级</span>}
                  {alert.status === 'acknowledged' && <span className="tag ok">已确认</span>}
                </div>
                <p>{alert.message}</p>
                {/* What to do now, in one sentence (F7-06); it goes once the alert ends. */}
                {alert.advice !== undefined && <p className="advice">建议：{alert.advice}</p>}
                {(alert.snapshot !== undefined || alert.vitalTrend !== undefined) && (
                  <div className="alert-context" style={{ fontSize: 12, margin: '4px 0' }}>
                    {alert.snapshot !== undefined && <p className="snapshot-line">{snapshotSummary(alert.snapshot)}</p>}
                    {alert.vitalTrend !== undefined && (
                      alert.vitalTrend.length === 0 ? <p className="hint">无关联人员体征序列</p> : (
                        <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
                          {vitalTrendView(alert.vitalTrend).map((item) => (
                            <li key={item.metric}>
                              <span>{item.label}：{item.latestText}（{item.rangeText}）</span>
                              <svg width={160} height={36} viewBox="0 0 160 36" role="img" aria-label={item.label} style={{ display: 'block' }}>
                                <polyline fill="none" stroke="currentColor" strokeWidth={1.5} points={item.polyline} />
                              </svg>
                            </li>
                          ))}
                        </ul>
                      )
                    )}
                  </div>
                )}
                <details>
                  <summary>依据（{alert.evidence.length} 条）</summary>
                  <ul>
                    {alert.evidence.map((line, at) => (
                      <li key={at}>{line}</li>
                    ))}
                  </ul>
                </details>
                {alert.recurrences > 0 && <p className="hint">清除后又出现，这是第 {alert.recurrences + 1} 次。</p>}
                {replaying ? (
                  alert.status === 'acknowledged' && alert.acknowledgedBy !== undefined ? (
                    <p className="hint">
                      {session.accountName(alert.acknowledgedBy)} 已确认{alert.note ? `：${alert.note}` : ''}
                    </p>
                  ) : alert.status === 'open' ? (
                    <p className="hint">回放时为未处置。</p>
                  ) : null
                ) : alert.status === 'open' ? (
                  <form
                    className="row"
                    onSubmit={(event) => {
                      event.preventDefault();
                      session.acknowledge(alert.id, noteOf(alert).trim() || undefined);
                    }}
                  >
                    <input
                      value={noteOf(alert)}
                      onChange={(event) => setNotes({ ...notes, [alert.id]: event.target.value })}
                      placeholder="处置备注（可不填）"
                      aria-label="处置备注"
                    />
                    <button type="submit" className="primary">
                      确认处置
                    </button>
                  </form>
                ) : (
                  <p className="hint">
                    {session.accountName(alert.acknowledgedBy)} 已确认{alert.note ? `：${alert.note}` : ''}
                  </p>
                )}
              </li>
            ))}
          </ul>
          {closed.length > 0 && (
            <details className="closed">
              <summary>已结束（{closed.length}）</summary>
              <ul>
                {closed.map((alert) => (
                  <li key={alert.id}>
                    <span className={`sev sev-${alert.severity}`}>{SEVERITY_LABEL[alert.severity]}</span>
                    {ALERT_LABEL[alert.type]} · {clock(alert.clearedAt ?? alert.raisedAt)} · {alert.message}
                    {alert.acknowledgedBy ? `（${session.accountName(alert.acknowledgedBy)} 确认）` : ''}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </Card>
  );
}
