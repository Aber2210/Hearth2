// What the 3D adaptive deployment engine picked (F3-09 / WU-148 / WU-151): the voxel model and candidate
// funnel, fused 3D requirement coverage, the greedy placement steps, and adoption into the live demo.
import { getTech } from '@hearth/catalog';
import type { Adaptive3DOptions, Adaptive3DResult } from '@hearth/planner';
import type { Scene } from '@hearth/spec';
import { CAPABILITY_LABEL, MOUNT_LABEL, cny } from '../lib/text.ts';
import type { KeyboardEvent } from 'react';
import { adaptiveStepKeyDirection, adaptiveStepRowClass, describeAdaptiveOptions, describeAdaptiveVolume } from './adaptive.ts';

export function AdaptiveReport({ scene, result, options, selected, stale = false, adoptable, onAdopt, onExport, onSelect, onStep }: {
  scene: Scene;
  result: Adaptive3DResult;
  options?: Adaptive3DOptions | null;
  selected?: string | null;
  stale?: boolean;
  adoptable: boolean;
  onAdopt: () => void;
  onExport?: () => void;
  onSelect?: (placementId: string) => void;
  onStep?: (direction: -1 | 1) => void;
}) {
  const selectedStep = selected == null ? -1 : result.steps.findIndex((step) => step.placementId === selected);
  const selectedPlacement = selected == null ? undefined : result.placements.find((placement) => placement.id === selected);
  const handleStepKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    const direction = adaptiveStepKeyDirection(event.key, event);
    if (direction === null || onStep === undefined || result.steps.length === 0) return;
    event.preventDefault();
    onStep(direction);
  };
  const zoneName = (id: string): string => (id === 'any' ? '全屋' : scene.rooms.find((room) => room.id === id)?.name ?? id);
  const needLabel = (requirementId: string): string => {
    const need = scene.requirements.find((req) => req.id === requirementId);
    return need ? `${zoneName(need.zoneId)} · ${CAPABILITY_LABEL[need.capability]} ≥ ${need.minLevel}` : requirementId;
  };
  return (
    <div className="report" onKeyDown={handleStepKey}>
      <h2>三维自适应布点（F3-09）</h2>
      <div className="tiles">
        <div className="tile">
          <small>3D 目标分</small>
          <b>{result.objective.toFixed(2)}</b>
        </div>
        <div className="tile">
          <small>总花费</small>
          <b>{cny(result.totalCostCny)}</b>
          <small>预算 {cny(scene.constraints.budgetCny ?? 0)}</small>
        </div>
        <div className="tile">
          <small>设备</small>
          <b>{result.placements.length}</b>
          <small>{result.steps.length} 步贪心</small>
        </div>
        <div className="tile">
          <small>3D 目标</small>
          <b>{result.targetCount}</b>
          <small>体素 {result.volume.cols}×{result.volume.rows}×{result.volume.layers}</small>
        </div>
      </div>
      <p className="hint">{describeAdaptiveVolume(result)}</p>
      {options != null && <p className="hint">{describeAdaptiveOptions(options)}</p>}
      {selected != null && (
        <p className="hint">
          {selectedPlacement
            ? `已选三维自适应设备：${getTech(selectedPlacement.techId)?.name ?? selectedPlacement.techId} @ (${selectedPlacement.pos[0].toFixed(1)}, ${selectedPlacement.pos[1].toFixed(1)})${selectedStep >= 0 ? ` · 第 ${selectedStep + 1} 步` : ' · 未进入贪心步骤'}`
            : `已选三维自适应设备 ${selected}（不在当前结果中）`}
        </p>
      )}
      {result.warnings.length > 0 && (
        <div className="box">
          <b>需要注意</b>
          <ul>
            {result.warnings.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      )}
      {result.placements.length === 0 && (
        <div className="box bad">当前预算与约束下三维自适应没有找到可改善需求的设备。</div>
      )}
      <h2>需求满足（3D 目标）</h2>
      <ul className="needs">
        {result.requirements.map((item) => (
          <li key={item.requirementId}>
            <span className="need">{needLabel(item.requirementId)}</span>
            <span className="meter">
              <i style={{ width: `${Math.round(item.ratio * 100)}%` }} />
            </span>
            <span className="num">{Math.round(item.ratio * 100)}%</span>
            <small>满意度 {item.satisfaction.toFixed(2)} · 目标 {item.targetCount}</small>
          </li>
        ))}
      </ul>
      <h2>三维自适应步骤</h2>
      {onSelect !== undefined && <p className="hint">点击步骤可选中或取消画布上对应的菱形。</p>}
      {onStep !== undefined && result.steps.length > 0 && (
        <div className="row wrap">
          <button type="button" onClick={() => onStep(-1)} disabled={selectedStep === 0}>上一步</button>
          <button type="button" onClick={() => onStep(1)} disabled={selectedStep === result.steps.length - 1}>下一步</button>
          <span className="hint">{selectedStep >= 0 ? `第 ${selectedStep + 1} / ${result.steps.length} 步` : `共 ${result.steps.length} 步`} · 可用 ←/→ 方向键切换</span>
        </div>
      )}
      <ul className="family-reasons">
        {result.steps.map((step, index) => {
          const label = `${index + 1}. ${getTech(step.techId)?.name ?? step.techId}（${MOUNT_LABEL[step.mount] ?? step.mount}）@ (${step.pos[0].toFixed(1)}, ${step.pos[1].toFixed(1)}) · ${cny(step.costCny)} · 增益 +${step.gain.toFixed(3)} · 目标分 ${step.objectiveAfter.toFixed(2)} · 累计 ${cny(step.totalCostCny)}`;
          return (
            <li key={`${step.placementId}-${index}`} className={adaptiveStepRowClass(selected ?? null, step.placementId)}>
              {onSelect === undefined ? label : (
                <button
                  type="button"
                  className="step-link"
                  aria-pressed={index === selectedStep}
                  onClick={() => onSelect(step.placementId)}
                >
                  {label}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {stale ? (
        <p className="hint bad">参数已变更，当前三维自适应结果已失效；重新运行三维自适应布点后才能在本机演示里采用。</p>
      ) : adoptable ? (
        <button className="primary wide" onClick={onAdopt}>
          在本机演示里运行三维方案
        </button>
      ) : (
        <p className="hint">三维自适应结果只读展示；在线模式下方案由网关决定，采用并运行仅本机演示可用。</p>
      )}
      {onExport !== undefined && (
        <button type="button" className="wide" onClick={onExport}>
          导出三维自适应结果 JSON
        </button>
      )}
    </div>
  );
}
