// Replay controls (F8-06): list recorded drill runs and scrub a timeline; every request asks the hub for the
// last recorded frame at or before the chosen moment. The latest request wins while dragging. Also shows the
// hub's frame hash-chain and rewrite-anchor verification status (WU-089).
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReplayFrame, ReplayRun, ReplayVerifyResponse } from '@hearth/protocol';
import { useSession } from '../lib/session.tsx';
import {
  describeReplayVerify, formatReplayTime, REPLAY_STEP_S, REPLAY_VERIFY_REPORT_FILE, serializeReplayVerifyReport,
} from '../lib/replay.ts';
import { Card } from './Card.tsx';

export function ReplayPanel({
  active, onFrame, onExit,
}: {
  active: boolean;
  onFrame: (frame: ReplayFrame | null) => void;
  onExit: () => void;
}) {
  const session = useSession();
  const [runs, setRuns] = useState<ReplayRun[] | undefined>(undefined);
  const [runId, setRunId] = useState('');
  const [t, setT] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [verify, setVerify] = useState<ReplayVerifyResponse | undefined>(undefined);
  const [verifyError, setVerifyError] = useState<string | undefined>(undefined);
  const [verifying, setVerifying] = useState(false);
  const ticket = useRef(0);
  const verifyTicket = useRef(0);
  const selected = runs?.find((run) => run.runId === runId);
  const { replayRuns, replayFrame, replayVerify } = session;

  const loadRuns = useCallback((): void => {
    setError(undefined);
    replayRuns()
      .then((list) => {
        setRuns(list);
        setRunId((current) => (list.some((run) => run.runId === current) ? current : ''));
      })
      .catch((cause: unknown) => {
        setRuns([]);
        setError(cause instanceof Error ? cause.message : '回放记录读取失败');
      });
  }, [replayRuns]);

  const loadVerify = useCallback((): void => {
    const mine = ++verifyTicket.current;
    setVerifying(true);
    setVerifyError(undefined);
    replayVerify()
      .then((result) => {
        if (verifyTicket.current !== mine) return;
        setVerify(result);
      })
      .catch((cause: unknown) => {
        if (verifyTicket.current !== mine) return;
        setVerify(undefined);
        setVerifyError(cause instanceof Error ? cause.message : '回放完整性校验失败');
      })
      .finally(() => {
        if (verifyTicket.current === mine) setVerifying(false);
      });
  }, [replayVerify]);

  useEffect(() => {
    if (session.link === 'online') {
      loadRuns();
      loadVerify();
    }
  }, [session.link, loadRuns, loadVerify]);

  const seek = (nextRunId: string, nextT: number): void => {
    const mine = ++ticket.current;
    setT(nextT);
    setBusy(true);
    replayFrame(nextRunId, nextT)
      .then((response) => {
        if (ticket.current !== mine) return;
        setError(undefined);
        setT(response.actualT);
        onFrame(response.frame);
      })
      .catch((cause: unknown) => {
        if (ticket.current !== mine) return;
        setError(cause instanceof Error ? cause.message : '回放加载失败');
      })
      .finally(() => {
        if (ticket.current === mine) setBusy(false);
      });
  };

  const exit = (): void => {
    ticket.current += 1;
    setBusy(false);
    onExit();
  };

  const exportVerifyReport = (): void => {
    if (verify === undefined) return;
    const blob = new Blob([serializeReplayVerifyReport(verify)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const linkElement = document.createElement('a');
    linkElement.href = url;
    linkElement.download = REPLAY_VERIFY_REPORT_FILE;
    linkElement.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const verifyView = verify === undefined ? undefined : describeReplayVerify(verify);

  return (
    <Card title="回放">
      {runs === undefined ? (
        <p className="hint">正在读取回放记录……</p>
      ) : runs.length === 0 ? (
        <p className="hint">还没有可回放的演练。运行一次演练后，网关会把状态帧追加到回放日志。</p>
      ) : (
        <>
          <div className="row">
            <select
              value={runId}
              aria-label="选择回放的演练"
              onChange={(event) => {
                const next = event.target.value;
                setRunId(next);
                const run = runs.find((candidate) => candidate.runId === next);
                if (run) seek(run.runId, 0);
                else exit();
              }}
            >
              <option value="">选择一次演练……</option>
              {runs.map((run) => (
                <option key={run.runId} value={run.runId}>
                  {run.drillId} · {run.startedAt.slice(11, 19)} · {formatReplayTime(run.durationS)}
                </option>
              ))}
            </select>
            <button type="button" onClick={loadRuns}>刷新</button>
          </div>
          {selected && (
            <>
              <input
                className="range"
                type="range"
                min={0}
                max={selected.durationS}
                step={REPLAY_STEP_S}
                value={Math.min(t, selected.durationS)}
                aria-label="回放时间"
                onChange={(event) => seek(selected.runId, Number(event.target.value))}
              />
              <div className="row wrap">
                <span className="hint">{formatReplayTime(t)} / {formatReplayTime(selected.durationS)}</span>
                <span className="hint">{busy ? '加载中……' : `共 ${selected.frames} 帧`}</span>
                {active && <button type="button" onClick={exit}>退出回放</button>}
              </div>
            </>
          )}
        </>
      )}
      {error !== undefined && <p className="hint">{error}</p>}
      <div className="row wrap">
        <button type="button" onClick={loadVerify} disabled={verifying}>
          {verifying ? '校验中……' : '校验回放链'}
        </button>
        {verifyError !== undefined ? (
          <span className="hint bad">回放链校验失败：{verifyError}</span>
        ) : verifyView !== undefined ? (
          <span className={`hint${verifyView.ok ? '' : ' bad'}`}>{verifyView.text}</span>
        ) : (
          <span className="hint">{verifying ? '正在校验回放链……' : '尚未校验回放链'}</span>
        )}
        {verify !== undefined && (
          <button type="button" onClick={exportVerifyReport} disabled={verifying}>导出校验报告 JSON</button>
        )}
      </div>
      <p className="hint">回放按网关记录的状态帧重建 3D 位置、轨迹、人员与告警卡片；回放中的告警只读不可处置，通知策略同样只读；演练与模式操作仍作用于实时状态。</p>
    </Card>
  );
}
