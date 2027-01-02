// The live page (F8-02, F10): the full-colour view of the home, and beside it what to do about what it shows.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReplayFrame } from '@hearth/protocol';
import { AccountPanel } from '../components/AccountPanel.tsx';
import { AlertPanel } from '../components/AlertPanel.tsx';
import { ConsentPanel } from '../components/ConsentPanel.tsx';
import { Controls, LinkCard } from '../components/Controls.tsx';
import { People } from '../components/People.tsx';
import { NotifyPanel } from '../components/NotifyPanel.tsx';
import { OpsPanel } from '../components/OpsPanel.tsx';
import { ReplayPanel } from '../components/ReplayPanel.tsx';
import { DrillReportPanel } from '../components/DrillReportPanel.tsx';
import { RuntimePanel } from '../components/RuntimePanel.tsx';
import { SmartHomePanel } from '../components/SmartHomePanel.tsx';
import { formatReplayTime, toReplaySnapshot } from '../lib/replay.ts';
import { useSession } from '../lib/session.tsx';
import { waitingText } from '../lib/localFallback.ts';
import { voxelOverlayInWorker } from '../lib/plannerClient.ts';
import { ReconView } from '../recon/ReconView.tsx';
import type { Quality, ReconWorld, ViewMode } from '../recon/world.ts';
import { describeVoxelRequirement, VOXEL_PALETTE_LABEL, type VoxelOverlay, type VoxelPalette } from '../recon/voxel.ts';
import { serializeVoxelOverlay, serializeVoxelTargetsCsv, voxelExportFileName, voxelLegendFor, voxelLevelCounts, voxelTargetLabels, voxelTargetsCsvFileName } from '../recon/voxelExport.ts';
import { loadVoxelPalette, saveVoxelPalette } from '../recon/voxelPalettePref.ts';

const VIEW_LABEL: Record<ViewMode, string> = { top: '俯视', follow: '跟随', free: '自由' };
const QUALITY_LABEL: Record<Quality, string> = { auto: '自动', high: '高', medium: '中', low: '省' };
const VIEWS: readonly ViewMode[] = ['top', 'follow', 'free'];
const QUALITIES: readonly Quality[] = ['auto', 'high', 'medium', 'low'];

/** What did not go as asked, said once, and gone again in a few seconds. */
function Toast() {
  const session = useSession();
  const { notice, dismissNotice } = session;
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(dismissNotice, 6000);
    return () => window.clearTimeout(timer);
  }, [notice, dismissNotice]);
  if (!notice) return null;
  return (
    <div className="toast" role="status">
      {notice}
      <button onClick={dismissNotice}>知道了</button>
    </div>
  );
}

const stamp = (): string => new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');

export function LivePage() {
  const session = useSession();
  const [view, setView] = useState<ViewMode>('top');
  const [quality, setQuality] = useState<Quality>('auto');
  const [cutaway, setCutaway] = useState(false);
  const [coverage, setCoverage] = useState(true);
  const [showVoxel, setShowVoxel] = useState(false);
  const [showHeat, setShowHeat] = useState(false);
  const [voxelRequirements, setVoxelRequirements] = useState<string[]>([]);
  const toggleVoxelRequirement = (requirementId: string): void => {
    setVoxelRequirements((current) => (current.includes(requirementId)
      ? current.filter((item) => item !== requirementId)
      : [...current, requirementId]));
  };
  const [voxelPalette, setVoxelPalette] = useState<VoxelPalette>(() => {
    try {
      return loadVoxelPalette(typeof localStorage === 'undefined' ? null : localStorage);
    } catch {
      return 'default';
    }
  });
  const changeVoxelPalette = (next: VoxelPalette): void => {
    setVoxelPalette(next);
    try {
      saveVoxelPalette(next, typeof localStorage === 'undefined' ? null : localStorage);
    } catch {
      // Storage unavailable (private mode or policy): the palette still applies for this page.
    }
  };
  const [replayFrame, setReplayFrame] = useState<ReplayFrame | null>(null);
  useEffect(() => {
    if (session.link !== 'online') setReplayFrame(null);
  }, [session.link]);
  const world = useRef<ReconWorld | null>(null);
  const onReady = useCallback((made: ReconWorld | null): void => {
    world.current = made;
  }, []);
  const [overlay, setOverlay] = useState<VoxelOverlay | null>(null);
  const [overlayBusy, setOverlayBusy] = useState(false);
  const [overlayError, setOverlayError] = useState<string | undefined>(undefined);
  const overlayActive = showVoxel || showHeat;
  useEffect(() => {
    if (!session.scene || !overlayActive) {
      setOverlay(null);
      setOverlayError(undefined);
      setOverlayBusy(false);
      return;
    }
    let stale = false;
    setOverlayBusy(true);
    setOverlayError(undefined);
    voxelOverlayInWorker(session.scene, session.plan, undefined, voxelRequirements)
      .then((next) => {
        if (stale) return;
        setOverlay(next);
      })
      .catch((cause: unknown) => {
        if (stale) return;
        setOverlay(null);
        setOverlayError(cause instanceof Error ? cause.message : '三维叠加计算失败');
      })
      .finally(() => {
        if (!stale) setOverlayBusy(false);
      });
    return () => {
      stale = true;
    };
  }, [session.scene, session.plan, overlayActive, voxelRequirements]);

  /** The view as a picture: handed to whatever the device offers to do with a file, else downloaded. */
  const save = async (): Promise<void> => {
    const blob = (await world.current?.exportImage()) ?? null;
    if (!blob) return;
    const file = new File([blob], `安巢-${stamp()}.png`, { type: 'image/png' });
    const share = navigator.share?.bind(navigator);
    if (share && navigator.canShare?.({ files: [file] })) {
      try {
        await share({ files: [file], title: '安巢 · 实时重建' });
        return;
      } catch {
        // Called off: fall through to a download.
      }
    }
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = file.name;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  /** Download the current 3D overlay (legend, requirement summaries and target levels) as JSON. */
  const exportOverlay = (): void => {
    if (!session.scene || !overlay) return;
    const blob = new Blob([serializeVoxelOverlay(session.scene, overlay, voxelPalette)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = voxelExportFileName(session.scene, overlay);
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  /** Download the current 3D overlay targets as CSV (index/state/position/level/need/outcome). */
  const exportTargetsCsv = (): void => {
    if (!session.scene || !overlay) return;
    const blob = new Blob([serializeVoxelTargetsCsv(overlay)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = voxelTargetsCsvFileName(session.scene, overlay);
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const offline = session.link === 'offline';
  const overlayScene = session.scene;
  const voxelLegend = voxelLegendFor(voxelPalette);
  const voxelCounts = overlay === null ? null : voxelLevelCounts(overlay);
  const voxelTargets = overlay === null ? [] : voxelTargetLabels(overlay);
  return (
    <div className="live">
      <div className="stage-wrap">
        <ReconView
          scene={session.scene}
          plan={session.plan}
          snapshot={replayFrame ? toReplaySnapshot(replayFrame) : session.snapshot}
          truth={offline && replayFrame === null ? session.people : []}
          view={view}
          quality={quality}
          cutaway={cutaway}
          coverage={coverage}
          overlay={overlay}
          showVoxel={showVoxel}
          showHeat={showHeat}
          voxelPalette={voxelPalette}
          onReady={onReady}
          waiting={waitingText({ link: session.link, transport: session.transport, localFailure: session.localFailure, connectFailure: session.connectFailure })}
        />
        <div className="toolbar">
          <div className="seg">
            {VIEWS.map((candidate) => (
              <button key={candidate} className={view === candidate ? 'on' : ''} onClick={() => setView(candidate)}>
                {VIEW_LABEL[candidate]}
              </button>
            ))}
          </div>
          <div className="seg">
            {QUALITIES.map((candidate) => (
              <button key={candidate} className={quality === candidate ? 'on' : ''} onClick={() => setQuality(candidate)}>
                {QUALITY_LABEL[candidate]}
              </button>
            ))}
          </div>
          <label className="switch">
            <input type="checkbox" checked={cutaway} onChange={(event) => setCutaway(event.target.checked)} />
            剖开墙体
          </label>
          <label className="switch">
            <input type="checkbox" checked={coverage} onChange={(event) => setCoverage(event.target.checked)} />
            覆盖范围
          </label>
          <label className="switch">
            <input type="checkbox" checked={showVoxel} onChange={(event) => setShowVoxel(event.target.checked)} />
            3D 体素
          </label>
          <label className="switch">
            <input type="checkbox" checked={showHeat} onChange={(event) => setShowHeat(event.target.checked)} />
            3D 热力
          </label>
          {overlayActive && overlay && overlayScene && (
            <>
              <label className="switch" title="按一个或多个需求筛选 3D 目标覆盖与达标统计（图例按钮可组合多个需求；灰色为未被所选需求覆盖的姿态目标）">
                需求筛选
                <select
                  aria-label="3D 需求筛选"
                  value={voxelRequirements.length === 0 ? '' : voxelRequirements.length === 1 ? voxelRequirements[0] : '__multi__'}
                  onChange={(event) => {
                    const next = event.target.value;
                    if (next !== '__multi__') setVoxelRequirements(next === '' ? [] : [next]);
                  }}
                >
                  <option value="">全部需求</option>
                  {voxelRequirements.length > 1 && (
                    <option value="__multi__" disabled>已组合 {voxelRequirements.length} 个需求（用图例按钮增减）</option>
                  )}
                  {overlay.stats.requirements.map((item) => (
                    <option key={item.requirementId} value={item.requirementId}>
                      {describeVoxelRequirement(overlayScene, item)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="switch" title="切换 3D 热力与图例色阶（色盲友好为 Okabe-Ito 色板）">
                色阶
                <select
                  aria-label="3D 色阶"
                  value={voxelPalette}
                  onChange={(event) => changeVoxelPalette(event.target.value as VoxelPalette)}
                >
                  {(Object.keys(VOXEL_PALETTE_LABEL) as VoxelPalette[]).map((key) => (
                    <option key={key} value={key}>{VOXEL_PALETTE_LABEL[key]}</option>
                  ))}
                </select>
              </label>
              <span className="hint" title="三维体素占用与融合 0–5 级目标覆盖（灰色为未被需求覆盖的姿态目标）">
                体素 {overlay.stats.wallVoxels + overlay.stats.furnitureVoxels} · 3D 目标 {overlay.stats.targetCount} · 监护 {overlay.stats.requiredTargets} · 达标 {overlay.stats.metTargets}
                {overlay.stats.filterRequirementIds.length === 0 ? ' · 全部需求' : overlay.stats.filterRequirementIds.length === 1 ? ' · 已按需求筛选' : ` · 已按 ${overlay.stats.filterRequirementIds.length} 个需求组合筛选`}
                {overlayBusy ? ' · 计算中……' : ''}
              </span>
              <button onClick={exportOverlay} disabled={overlayBusy} title="导出当前 3D 叠加的统计、图例、需求摘要与逐目标等级 JSON">
                导出 3D 覆盖 JSON
              </button>
              <button onClick={exportTargetsCsv} disabled={overlayBusy || overlay.targets.length === 0} title="导出当前 3D 叠加的逐目标覆盖 CSV（状态/坐标/等级/需求/达标）">
                导出 3D 目标 CSV
              </button>
            </>
          )}
          {overlayActive && overlayError !== undefined && <span className="hint bad">{overlayError}</span>}
          {offline && (
            <label className="switch">
              <input type="checkbox" checked={session.truth} onChange={(event) => session.setTruth(event.target.checked)} />
              真实位置
            </label>
          )}
          {replayFrame && (
            <>
              <span className="badge line-offline">
                <i className="dot" />
                回放 {formatReplayTime(replayFrame.t)}
              </span>
              <button onClick={() => setReplayFrame(null)}>回到实时</button>
            </>
          )}
          <button onClick={() => void save()}>导出快照</button>
        </div>
        {overlayActive && overlay && overlayScene && (
          <div className="legend voxel-legend" aria-label="3D 覆盖图例与需求摘要">
            <span className="voxel-scale" title={`融合覆盖等级 0–5（${VOXEL_PALETTE_LABEL[voxelPalette]}）：0 未监测/无覆盖 → 5 达标`}>
              {voxelLegend.map((item) => {
                const count = voxelCounts?.[item.level] ?? 0;
                return (
                  <span key={item.level} className="voxel-chip" title={`等级 ${item.level} · ${item.label} · 目标 ${count} 个`}>
                    <i style={{ background: item.color }} />
                    {item.level} {item.label} · {count}
                  </span>
                );
              })}
            </span>
            {overlay.stats.requirements.map((item) => {
              const active = voxelRequirements.includes(item.requirementId);
              return (
                <button
                  key={item.requirementId}
                  className={active ? 'on' : ''}
                  onClick={() => toggleVoxelRequirement(item.requirementId)}
                  title="点击加入或移除该需求，可组合多个需求筛选 3D 覆盖（全部取消恢复全部需求）"
                >
                  {describeVoxelRequirement(overlayScene, item)}
                </button>
              );
            })}
            {voxelTargets.length > 0 && (
              <details className="voxel-targets">
                <summary>逐目标数值标注（{voxelTargets.length} 个 · 监护 {overlay.stats.requiredTargets} · 达标 {overlay.stats.metTargets}）</summary>
                <ul className="family-reasons">
                  {voxelTargets.map((item) => (
                    <li key={item.key} className="hint">{item.text}</li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        )}
        <Toast />
      </div>
      <aside className="side">
        <LinkCard />
        <Controls />
        {session.link === 'online' && (
          <ReplayPanel
            active={replayFrame !== null}
            onFrame={setReplayFrame}
            onExit={() => setReplayFrame(null)}
          />
        )}
        {session.link === 'online' && <NotifyPanel replay={replayFrame} />}
        {session.link === 'online' && <RuntimePanel />}
        {session.link === 'online' && <DrillReportPanel />}
        {session.link === 'online' && <SmartHomePanel />}
        {session.link === 'online' && <ConsentPanel />}
        {session.link === 'online' && session.role === 'owner' && <AccountPanel />}
        {session.link === 'online' && session.role === 'owner' && <OpsPanel />}
        <People replay={replayFrame} />
        <AlertPanel replay={replayFrame} />
      </aside>
    </div>
  );
}
