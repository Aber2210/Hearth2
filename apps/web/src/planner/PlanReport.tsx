// What the planner came back with (F2-02, F2-04, F2-05, F3-09): the devices and where each goes, the bill of
// materials, how well each need is met, and what could not be done.
import { getTech } from '@hearth/catalog';
import type { Plan, Scene } from '@hearth/spec';
import { CAPABILITY_LABEL, MOUNT_LABEL, cny } from '../lib/text.ts';
import { PLAN_BOM_CSV_FILE, planBomLineTotal, serializePlanBomCsv } from './planBomCsv.ts';
import { PLAN_PLACEMENTS_CSV_FILE, serializePlanPlacementsCsv } from './planPlacementsCsv.ts';

export interface Result {
  scene: Scene;
  plan: Plan;
}

export function PlanReport({ result, selected, onSelect }: { result: Result; selected: string | null; onSelect: (id: string | null) => void }) {
  const { scene, plan } = result;
  const roomOf = (id: string | undefined): string => scene.rooms.find((r) => r.id === id)?.name ?? '全屋';
  const needOf = (id: string): string => {
    const need = scene.requirements.find((r) => r.id === id);
    return need ? `${need.zoneId === 'any' ? '全屋' : roomOf(need.zoneId)} · ${CAPABILITY_LABEL[need.capability]} ≥ ${need.minLevel}` : id;
  };
  const score = (x: number): string => x.toFixed(2);
  const downloadBomCsv = (): void => {
    const blob = new Blob([serializePlanBomCsv(plan, (id) => getTech(id)?.name ?? id)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const linkElement = document.createElement('a');
    linkElement.href = url;
    linkElement.download = PLAN_BOM_CSV_FILE;
    linkElement.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const downloadPlacementsCsv = (): void => {
    const blob = new Blob([serializePlanPlacementsCsv(plan, (id) => getTech(id)?.name ?? id, (id) => roomOf(id))], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const linkElement = document.createElement('a');
    linkElement.href = url;
    linkElement.download = PLAN_PLACEMENTS_CSV_FILE;
    linkElement.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="report">
      <div className="tiles">
        <div className="tile">
          <small>综合得分</small>
          <b>{score(plan.overallScore)}</b>
        </div>
        <div className="tile">
          <small>总花费</small>
          <b>{cny(plan.totalCostCny)}</b>
          <small>预算 {cny(scene.constraints.budgetCny ?? 0)}</small>
        </div>
        <div className="tile">
          <small>设备</small>
          <b>{plan.placements.length}</b>
          <small>{plan.modalityDiversity} 种感知模态</small>
        </div>
        <div className="tile">
          <small>隐私侵入</small>
          <b>{plan.privacy.meanIntrusion.toFixed(1)} / 5</b>
          <small>越低越好</small>
        </div>
      </div>
      <p className="hint">
        规划用时 {plan.elapsedMs} 毫秒。得分是各项需求按权重的加权满足率，0 到 1。
      </p>

      {plan.privacy.violations.length > 0 && (
        <div className="box bad">
          <b>有设备看得到隐私区</b>
          <ul>
            {plan.privacy.violations.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      )}
      {plan.warnings.length > 0 && (
        <div className="box">
          <b>需要注意</b>
          <ul>
            {plan.warnings.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      )}
      {plan.placements.length === 0 && <div className="box bad">这个预算下买不到有效的覆盖，试试提高预算或放宽需求。</div>}

      <div className="row wrap">
        <h2>设备与位置</h2>
        <button type="button" onClick={downloadPlacementsCsv}>导出点位 CSV</button>
      </div>
      <ol className="devices">
        {plan.placements.map((placement, index) => {
          const tech = getTech(placement.techId);
          const facing = placement.yawDeg === 0 && placement.tiltDeg === 0 ? '' : `，朝向 ${Math.round(placement.yawDeg)}°、俯角 ${Math.round(placement.tiltDeg)}°`;
          return (
            <li key={placement.id}>
              <button className={`device ${selected === placement.id ? 'on' : ''}`} onClick={() => onSelect(selected === placement.id ? null : placement.id)}>
                <i className="num">{index + 1}</i>
                <span>
                  <b>{tech?.name ?? placement.techId}</b>
                  <small>
                    {MOUNT_LABEL[placement.mount] ?? placement.mount} · {roomOf(placement.roomId)} · 高 {placement.heightM.toFixed(2)} 米{facing}
                  </small>
                </span>
                <span className="money">{cny(placement.costCny)}</span>
              </button>
              {selected === placement.id && tech && (
                <p className="device-note">
                  {tech.summary} 单台 {cny(tech.cost.unitCny[1])} 左右；定位误差约 ±{tech.sigmaM?.toFixed(2) ?? '—'} 米；隐私侵入 {tech.privacy.intrusion}/5。
                </p>
              )}
            </li>
          );
        })}
      </ol>

      <div className="row wrap">
        <h2>清单</h2>
        <button type="button" onClick={downloadBomCsv}>导出清单 CSV</button>
      </div>
      <table className="table">
        <thead>
          <tr>
            <th>设备</th>
            <th>数量</th>
            <th>单价</th>
            <th>安装</th>
            <th>小计</th>
          </tr>
        </thead>
        <tbody>
          {plan.bom.map((line) => (
            <tr key={line.techId}>
              <td>{getTech(line.techId)?.name ?? line.techId}</td>
              <td>{line.qty}</td>
              <td>{cny(line.unitCostCny)}</td>
              <td>{cny(line.installCny)}</td>
              <td>{cny(planBomLineTotal(line))}</td>
            </tr>
          ))}
          <tr className="total">
            <td>合计</td>
            <td colSpan={3} />
            <td>{cny(plan.totalCostCny)}</td>
          </tr>
        </tbody>
      </table>

      <h2>需求满足</h2>
      <ul className="needs">
        {plan.requirements.map((item) => (
          <li key={item.requirementId}>
            <span className="need">{needOf(item.requirementId)}</span>
            <span className="meter">
              <i style={{ width: `${Math.round(item.ratio * 100)}%` }} />
            </span>
            <span className="num">{Math.round(item.ratio * 100)}%</span>
            <small>平均 {item.meanLevel.toFixed(1)} / 5</small>
          </li>
        ))}
      </ul>
    </div>
  );
}
