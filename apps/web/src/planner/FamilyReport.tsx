// Solution-family comparison, recommendation reasoning and deployment card (F16-05 / F16-06 / F16-07).
import type { ArgumentReport, DeploymentCard, PlanArgument } from '@hearth/planner';
import { cny } from '../lib/text.ts';
import { ADVERSARY_PATH_CSV_FILE, serializeAdversaryWorstPathCsv } from './adversaryOverlay.ts';
import {
  DEPLOYMENT_CARD_CSV_FILE, DEPLOYMENT_ROUTE_CSV_FILE, serializeDeploymentCardCsv, serializeDeploymentRouteCsv,
} from './deploymentCardCsv.ts';
import { FAMILY_COMPARISON_CSV_FILE, serializeFamilyComparisonCsv } from './familyComparison.ts';

function PlanRow({ plan, family }: { plan: PlanArgument; family: string }) {
  const dims = plan.sixDim;
  return (
    <tr className={plan.recommended ? 'picked' : ''}>
      <td>{plan.id.slice(family.length + 1)}{plan.pareto ? ' ◆' : ''}{plan.recommended ? ' ★' : ''}</td>
      <td>{dims.satisfaction.toFixed(2)}</td>
      <td>{(dims.coverage * 100).toFixed(0)}%</td>
      <td>{cny(dims.costCny)}</td>
      <td>{dims.privacy.toFixed(2)}</td>
      <td>{dims.installComplexity.toFixed(1)}</td>
      <td>{dims.confidence.toFixed(2)}</td>
    </tr>
  );
}

export function FamilyReport({ report, card }: { report: ArgumentReport; card: DeploymentCard | null }) {
  const adversary = report.adversary;
  const adversaryFamilies = report.adversaryFamilies;
  const adversaryTopPlans = report.adversaryTopPlans;
  const worstAdversary = adversary?.worst;
  const downloadWorstPathCsv = (): void => {
    const csv = serializeAdversaryWorstPathCsv(report);
    if (csv === null) return;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const linkElement = document.createElement('a');
    linkElement.href = url;
    linkElement.download = ADVERSARY_PATH_CSV_FILE;
    linkElement.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const downloadFamilyCsv = (): void => {
    const blob = new Blob([serializeFamilyComparisonCsv(report)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const linkElement = document.createElement('a');
    linkElement.href = url;
    linkElement.download = FAMILY_COMPARISON_CSV_FILE;
    linkElement.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const downloadDeploymentCsv = (): void => {
    if (card === null) return;
    const blob = new Blob([serializeDeploymentCardCsv(card)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const linkElement = document.createElement('a');
    linkElement.href = url;
    linkElement.download = DEPLOYMENT_CARD_CSV_FILE;
    linkElement.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const downloadDeploymentRouteCsv = (): void => {
    if (card === null) return;
    const blob = new Blob([serializeDeploymentRouteCsv(card)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const linkElement = document.createElement('a');
    linkElement.href = url;
    linkElement.download = DEPLOYMENT_ROUTE_CSV_FILE;
    linkElement.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <section className="card">
      <h2><span>方案族对比与论证</span></h2>
      <p className="hint">
        六维：需求满足度↑、覆盖↑（盲区 = 1 − 覆盖）、成本↓、隐私↑、安装复杂度↓、置信度↑。★ 为该族首选，◆ 为帕累托前沿。
        技术参数为规划估算，未经实测标定；同 seed 可复现。
      </p>
      <button type="button" onClick={downloadFamilyCsv}>导出方案族对比 CSV</button>
      {report.families.map((family) => {
        const best = family.plans.find((plan) => plan.id === family.recommendedPlanId);
        const modal = family.modal;
        return (
          <div className="box" key={family.family}>
            <b>{family.label}</b>
            {family.status !== 'ok' && (
              <p className="hint">{family.status === 'skipped' ? '跳过' : '无可行方案'}：{family.reason ?? '—'}</p>
            )}
            {family.status === 'ok' && (
              <table className="family-table">
                <thead>
                  <tr><th>#</th><th>满足</th><th>覆盖</th><th>成本</th><th>隐私</th><th>安装</th><th>置信</th></tr>
                </thead>
                <tbody>
                  {family.plans.map((plan) => <PlanRow key={plan.id} plan={plan} family={family.family} />)}
                </tbody>
              </table>
            )}
            {family.status === 'ok' && !best && (
              <p className="hint bad">
                全部候选含否决项：{family.plans.flatMap((plan) => plan.vetoes).join('；')}
              </p>
            )}
            {best && best.concerns.length > 0 && <p className="hint">注意：{best.concerns.join('；')}</p>}
            {modal && 'cameras' in modal && (
              <p className="hint">
                摄像头许可区覆盖 {(modal.permittedCoverageRatio * 100).toFixed(0)}%，视角重叠 {(modal.overlapRatio * 100).toFixed(0)}%，
                最坏盲区 {modal.worstBlindSpotM} m，遮挡格 {modal.occlusionCells}，隐私越界格 {modal.privacyCoveredCells}。
              </p>
            )}
            {modal && 'devices' in modal && (
              <p className="hint">
                穿墙为语义粒度、不输出图像；设备粒度：{[...new Set(modal.devices.map((d) => d.granularity))].join('、') || '—'}。
              </p>
            )}
            {modal && 'complementarity' in modal && (
              <p className="hint">
                模态 {modal.modalities.join('+') || '—'}，互补度 {(modal.complementarity * 100).toFixed(0)}%，
                降级路径 {modal.degradations.length} 条{modal.singleModality ? '（仅单一模态）' : ''}。
              </p>
            )}
          </div>
        );
      })}
      <div className="box">
        <b>推荐与否决理由</b>
        <ul className="family-reasons">
          {report.reasoning.map((line) => <li key={line}>{line}</li>)}
        </ul>
        {report.sensitivity && (
          <p className="hint">
            敏感性：{report.sensitivity.conclusion}
            {report.sensitivity.cases.map((item) => `；${item.note}`).join('')}
          </p>
        )}
      </div>
      {adversary && worstAdversary && (
        <div className="box">
          <b>对抗暴露评估（F3-08 / F14-03，推荐方案）</b>
          <p className="hint">{adversary.summary}</p>
          {worstAdversary.path.length > 0 && (
            <>
              <p className="hint">最差路径（品红虚线）与补点（黄点 +）已叠加在左侧户型图上，可用图例“对抗最差路径”开关控制。</p>
              <button type="button" onClick={downloadWorstPathCsv}>导出最差路径坐标表 CSV</button>
            </>
          )}
          {worstAdversary.suggestions.length > 0 && (
            <ul className="family-reasons">
              {worstAdversary.suggestions.map((suggestion, index) => (
                <li key={`${suggestion.pos[0]}-${suggestion.pos[1]}-${index}`}>
                  {suggestion.note}
                  {suggestion.gain !== undefined && (
                    <>
                      <br />
                      <span className="hint">
                        补装 {suggestion.gain.techName}（{suggestion.gain.techId}）后，同档案最小规避代价{' '}
                        {suggestion.gain.objectiveCostBefore.toFixed(2)} → {suggestion.gain.objectiveCostAfter.toFixed(2)}
                        （增益 +{suggestion.gain.objectiveCostGain.toFixed(2)}），最长盲段{' '}
                        {suggestion.gain.blindRunBeforeM.toFixed(1)} → {suggestion.gain.blindRunAfterM.toFixed(1)} m；
                        仅单点估算。
                      </span>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
          {adversary.joint && adversary.joint.steps.length > 0 && (
            <p className="hint">
              多点联合补点（{adversary.joint.steps.length} 处，{adversary.joint.techName}）：
              {adversary.joint.steps.map((step) => `${step.roomName} (${step.pos[0].toFixed(1)}, ${step.pos[1].toFixed(1)})`).join(' → ')}；
              同档案（{adversary.joint.profileLabel}）最小规避代价 {adversary.joint.objectiveCostBefore.toFixed(2)} →{' '}
              {adversary.joint.objectiveCostAfter.toFixed(2)}（总增益 +{adversary.joint.objectiveCostGain.toFixed(2)}，较单点最高增益多{' '}
              {adversary.joint.synergyGain.toFixed(2)}），最长盲段 {adversary.joint.blindRunBeforeM.toFixed(1)} →{' '}
              {adversary.joint.blindRunAfterM.toFixed(1)} m；仅同一最差路径贪心估算。
            </p>
          )}
          <p className="hint">{adversary.note}</p>
        </div>
      )}
      {adversaryFamilies && adversaryFamilies.length > 0 && (
        <div className="box">
          <b>对抗暴露逐族对比（F3-08 / F14-03，各族推荐方案）</b>
          <p className="hint">最差规避路径累计暴露越高，规避者越难隐蔽；同分依次比较平均暴露（高优先）与最长盲段（短优先）。</p>
          <ul className="family-reasons">
            {adversaryFamilies.map((item) => (
              <li key={item.family}>
                #{item.rank}「{item.label}」{item.planId}：累计暴露 {item.exposureScore.toFixed(2)}、平均{' '}
                {item.meanExposure.toFixed(2)}、最长盲段 {item.blindRunM.toFixed(1)} m、补点 {item.suggestionCount} 处
                {item.bestSuggestionGain > 0 ? `（单点最高增益 +${item.bestSuggestionGain.toFixed(2)}）` : ''}
              </li>
            ))}
          </ul>
        </div>
      )}
      {adversaryTopPlans && adversaryTopPlans.length > 0 && (
        <div className="box">
          <b>同族候选 Top-N 对抗对比（F3-08 / WU-128，含推荐方案）</b>
          <p className="hint">每族最多评估配置上限内的同族候选（始终含推荐方案，全否决族仅作信息参考）；暴露越高规避越难，★ 为族推荐。</p>
          <ul className="family-reasons">
            {adversaryTopPlans.map((item) => (
              <li key={item.family}>
                「{item.label}」{item.recommendedPlanId === undefined
                  ? `全否决（无推荐）；对抗暴露最高 ${item.bestExposurePlanId}`
                  : item.bestExposureIsRecommended
                    ? `推荐 ${item.recommendedPlanId} 即同族对抗最优`
                    : `推荐 ${item.recommendedPlanId}，同族对抗更优 ${item.bestExposurePlanId}（+${item.exposureDelta.toFixed(2)}）`}
                ：{item.plans.map((plan) =>
                  `${plan.recommended ? '★' : ''}${plan.planId} 暴露 ${plan.exposureScore.toFixed(2)}${plan.feasible ? '' : '（含否决项）'}`).join('、')}
              </li>
            ))}
          </ul>
        </div>
      )}
      {card && (
        <div className="box">
          <b>部署卡：{card.family ?? '推荐方案'}</b>
          <button type="button" onClick={downloadDeploymentCsv}>导出部署卡安装清单 CSV</button>
          <button type="button" onClick={downloadDeploymentRouteCsv}>导出验收路线 CSV</button>
          <p className="hint">
            BOM 价格区间 {cny(card.totalCostRangeCny[0])}–{cny(card.totalCostRangeCny[1])}，预计安装 {card.installMinutes} 分钟，
            总功耗 {card.powerWattsTotal} W，走动验收路线 {card.route.length} 站。
          </p>
          <ol className="family-steps">
            {card.items.map((item) => (
              <li key={item.placementId}>
                <b>{item.techName}</b> · {item.roomName}
                {item.corner ? ` · 距${item.corner.label}横 ${item.corner.dxM} m、纵 ${item.corner.dyM} m` : ''} · 高 {item.heightM} m
                · 朝向 {Math.round(item.yawDeg)}° / 俯角 {Math.round(item.tiltDeg)}°
                · 容差 ±{item.toleranceM} m / ±{item.toleranceDeg}°
                <br />
                <span className="hint">{item.installMethod}；{item.routing}</span>
              </li>
            ))}
          </ol>
          <p className="hint">
            验收路线：{card.route.map((point) => point.roomName).join(' → ')}。验收偏差超过容差会触发一次重规划，超出部分需现场复核。
          </p>
        </div>
      )}
    </section>
  );
}
