// The planner page (F2-01 ~ F2-05, F3-01): say what the home must do and what may be spent; the planner says
// what to buy and where to put it; the plan can then be run in this page's own home.
import { useEffect, useRef, useState } from 'react';
import {
  interiorAreaM2, oneBedroomScene, parseSceneImport, requirementTemplate, serializeScene, twoBedroomScene,
  type CareProfile, type Capability, type Scene,
} from '@hearth/spec';
import type { Adaptive3DOptions, Adaptive3DResult } from '@hearth/planner';
import { compareInWorker, adaptive3dInWorker, planInWorker, voxelOverlayInWorker, type ArgumentAnswer } from '../lib/plannerClient.ts';
import { useSession } from '../lib/session.tsx';
import { CAPABILITY_LABEL, cny } from '../lib/text.ts';
import { CapturePanel } from '../capture/CapturePanel.tsx';
import { ArImportPanel } from '../capture/ArImportPanel.tsx';
import { AdaptiveAskForm } from './AdaptiveAskForm.tsx';
import { AdaptiveReport } from './AdaptiveReport.tsx';
import { OfflinePlanConsentLedger, usePlanAdopt } from './PlanAdoptConsent.tsx';
import { projectAdaptiveHeat, type AdaptiveHeatLayer } from './adaptiveHeat.ts';
import {
  adaptiveAskFromOptions, adaptiveOptionsEqual, adaptiveResultToPlan, DEFAULT_ADAPTIVE_ASK, nextAdaptiveStepSelection,
  parseAdaptiveAsk, parseAdaptiveResultImport, serializeAdaptiveResult, stepAdaptiveStepSelection, type AdaptiveAsk,
} from './adaptive.ts';
import { FamilyReport } from './FamilyReport.tsx';
import { PlanReport, type Result } from './PlanReport.tsx';
import { UnderlayEditor } from './UnderlayEditor.tsx';
import { drawPlan, pickPlacement, type PlanPicture } from './scene2d.ts';
import { buildAdversaryOverlay } from './adversaryOverlay.ts';

interface Ask {
  home: 'one' | 'two';
  budgetStep: number;
  profile: CareProfile;
  cameras: boolean;
  drilling: boolean;
  /** 0: as many as it takes. */
  maxSensors: number;
}

const BUDGETS = [300, 1500, 3000, 5000, 8000, 12000, 20000, 30000];
const COUNTS = [0, 3, 5, 8, 12];
const PROFILES: readonly CareProfile[] = ['elderly', 'security', 'both'];
const PROFILE_LABEL: Record<CareProfile, string> = { elderly: '健康看护', security: '安防', both: '两者兼顾' };

function sceneOf(ask: Ask): Scene {
  const base = ask.home === 'one' ? oneBedroomScene() : twoBedroomScene();
  return {
    ...base,
    requirements: requirementTemplate(base, ask.profile),
    constraints: {
      ...base.constraints,
      budgetCny: BUDGETS[ask.budgetStep] ?? 5000,
      allowCameras: ask.cameras,
      allowDrilling: ask.drilling,
      // The schema wants a number; "as many as it takes" is written as a great many.
      maxSensors: ask.maxSensors > 0 ? ask.maxSensors : 64,
    },
  };
}

function withRequirements(scene: Scene, profile: CareProfile): Scene {
  if (scene.requirements.length > 0) return scene;
  return { ...scene, requirements: requirementTemplate(scene, profile) };
}

export function PlannerPage({ onRun }: { onRun: () => void }) {
  const session = useSession();
  const [ask, setAsk] = useState<Ask>({ home: 'one', budgetStep: 3, profile: 'both', cameras: false, drilling: true, maxSensors: 0 });
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(true);
  const [failure, setFailure] = useState<string | null>(null);
  const [picture, setPicture] = useState<PlanPicture>({ capability: 'fall', selected: null, coverage: true });
  const [custom, setCustom] = useState<Scene | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [showEditor, setShowEditor] = useState(false);
  const [showCapture, setShowCapture] = useState(false);
  const [showArImport, setShowArImport] = useState(false);
  const [family, setFamily] = useState<ArgumentAnswer | null>(null);
  const [familyBusy, setFamilyBusy] = useState(false);
  const [familyError, setFamilyError] = useState<string | null>(null);
  const [adaptive, setAdaptive] = useState<Adaptive3DResult | null>(null);
  const [adaptiveBusy, setAdaptiveBusy] = useState(false);
  const [adaptiveError, setAdaptiveError] = useState<string | null>(null);
  const [adaptiveAsk, setAdaptiveAsk] = useState<AdaptiveAsk>(DEFAULT_ADAPTIVE_ASK);
  const [adaptiveOptionsUsed, setAdaptiveOptionsUsed] = useState<Adaptive3DOptions | null>(null);
  const [adaptiveImportError, setAdaptiveImportError] = useState<string | null>(null);
  const [adaptiveHeat, setAdaptiveHeat] = useState<AdaptiveHeatLayer | null>(null);
  const [adaptiveSelected, setAdaptiveSelected] = useState<string | null>(null);
  const [showAdaptive3D, setShowAdaptive3D] = useState(true);
  const [showAdversary, setShowAdversary] = useState(true);
  const canvas = useRef<HTMLCanvasElement>(null);
  const filePicker = useRef<HTMLInputElement>(null);
  const adaptivePicker = useRef<HTMLInputElement>(null);
  const ticket = useRef(0);
  const set = (patch: Partial<Ask>): void => setAsk((now) => ({ ...now, ...patch }));

  // Every change is planned again, a moment after the last one, off the page.
  useEffect(() => {
    const scene = custom ? withRequirements(custom, ask.profile) : sceneOf(ask);
    setFamily(null);
    setFamilyError(null);
    setFamilyBusy(false);
    setAdaptive(null);
    setAdaptiveError(null);
    setAdaptiveBusy(false);
    setAdaptiveOptionsUsed(null);
    setAdaptiveImportError(null);
    setAdaptiveSelected(null);
    const timer = window.setTimeout(() => {
      const mine = ++ticket.current;
      setBusy(true);
      planInWorker(scene).then(
        (plan) => {
          if (mine !== ticket.current) return;
          setFailure(null);
          setResult({ scene, plan });
          setBusy(false);
        },
        (error: unknown) => {
          if (mine !== ticket.current) return;
          setFailure(error instanceof Error ? error.message : '规划没有成功');
          setBusy(false);
        },
      );
    }, 250);
    return () => window.clearTimeout(timer);
  }, [ask, custom]);

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const scene = result?.scene ?? (custom ? withRequirements(custom, ask.profile) : sceneOf(ask));
    const overlay = buildAdversaryOverlay(family?.report, showAdversary);
    const adaptivePlan = adaptive !== null && showAdaptive3D ? adaptiveResultToPlan(scene, adaptive) : null;
    const frame: PlanPicture = { ...picture, adversary: overlay ?? null, adaptive: adaptivePlan, adaptiveHeat, adaptiveSelected };
    const draw = (): void => {
      if (result) drawPlan(element, result.scene, result.plan, frame);
      else drawPlan(element, scene, null, frame);
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(element);
    return () => observer.disconnect();
  }, [result, picture, ask, custom, family, showAdversary, adaptive, showAdaptive3D, adaptiveHeat, adaptiveSelected]);

  // 2D projection of the 3D adaptive coverage (WU-204): computed off the main thread with the overlay worker.
  useEffect(() => {
    if (!adaptive || !showAdaptive3D) {
      setAdaptiveHeat(null);
      return;
    }
    const scene = result?.scene ?? (custom ? withRequirements(custom, ask.profile) : sceneOf(ask));
    let stale = false;
    voxelOverlayInWorker(scene, adaptiveResultToPlan(scene, adaptive), 0.5)
      .then((overlay) => {
        if (!stale) setAdaptiveHeat(projectAdaptiveHeat(overlay));
      })
      .catch(() => {
        if (!stale) setAdaptiveHeat(null);
      });
    return () => {
      stale = true;
    };
  }, [result, ask, custom, adaptive, showAdaptive3D]);

  const applyCustom = (scene: Scene): void => {
    setImportError(null);
    setCustom(scene);
    setPicture((now) => ({ ...now, selected: null }));
  };

  const readJsonFile = async (file: File): Promise<void> => {
    try {
      const parsed = parseSceneImport(await file.text());
      if (!parsed.ok) {
        setImportError(parsed.errors.slice(0, 3).map((e) => `${e.path || '场景'}: ${e.message}`).join('；'));
        return;
      }
      setImportError(null);
      applyCustom(parsed.scene);
    } catch (error) {
      setImportError(error instanceof Error ? error.message : '文件读取失败');
    }
  };

  const exportSceneJson = (): void => {
    const scene = result?.scene ?? custom;
    if (!scene) return;
    const blob = new Blob([serializeScene(scene)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${scene.id}.json`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const resetPreset = (): void => {
    setCustom(null);
    setImportError(null);
    setPicture((now) => ({ ...now, selected: null }));
  };

  const runFamilies = async (): Promise<void> => {
    setFamilyBusy(true);
    setFamilyError(null);
    try {
      setFamily(await compareInWorker(shownScene));
    } catch (error) {
      setFamilyError(error instanceof Error ? error.message : '方案族对比失败');
    } finally {
      setFamilyBusy(false);
    }
  };

  const shownScene = result?.scene ?? (custom ? withRequirements(custom, ask.profile) : sceneOf(ask));
  const adaptiveAskNow = parseAdaptiveAsk(adaptiveAsk);
  const adaptiveStale = adaptive !== null && adaptiveOptionsUsed !== null
    && !(adaptiveAskNow.ok && adaptiveOptionsEqual(adaptiveAskNow.options, adaptiveOptionsUsed));
  const adversaryOverlay = buildAdversaryOverlay(family?.report, showAdversary);
  const hasAdversary = family?.report.adversary?.worst !== undefined;
  const capabilities: Capability[] = [];
  for (const layer of result?.plan.coverage ?? []) if (!capabilities.includes(layer.capability)) capabilities.push(layer.capability);
  const adoptable = result !== null && session.link === 'offline';
  const { requestAdopt, panel: planAdoptPanel } = usePlanAdopt();
  const adopt = (): void => {
    if (!result) return;
    requestAdopt(result.scene, result.plan, () => {
      setPicture({ ...picture, selected: null });
      onRun();
    });
  };

  const readAdaptiveFile = async (file: File): Promise<void> => {
    try {
      const parsed = parseAdaptiveResultImport(await file.text(), shownScene);
      if (!parsed.ok) {
        setAdaptiveImportError(parsed.error);
        return;
      }
      setAdaptiveImportError(null);
      setAdaptiveError(null);
      setAdaptive(parsed.result);
      setAdaptiveOptionsUsed(parsed.options ?? null);
      if (parsed.options !== undefined) setAdaptiveAsk(adaptiveAskFromOptions(parsed.options));
      setAdaptiveSelected(null);
      setShowAdaptive3D(true);
    } catch (error) {
      setAdaptiveImportError(error instanceof Error ? error.message : '文件读取失败');
    }
  };

  const runAdaptive = async (): Promise<void> => {
    const parsed = parseAdaptiveAsk(adaptiveAsk);
    if (!parsed.ok) {
      setAdaptiveError(parsed.error);
      return;
    }
    setAdaptiveBusy(true);
    setAdaptiveError(null);
    setAdaptiveImportError(null);
    setAdaptiveSelected(null);
    try {
      const next = await adaptive3dInWorker(result?.scene ?? shownScene, parsed.options);
      setAdaptive(next);
      setAdaptiveOptionsUsed(parsed.options);
    } catch (error) {
      setAdaptiveError(error instanceof Error ? error.message : '三维自适应布点失败');
    } finally {
      setAdaptiveBusy(false);
    }
  };

  const exportAdaptiveJson = (): void => {
    if (!adaptive) return;
    const scene = result?.scene ?? shownScene;
    const blob = new Blob([serializeAdaptiveResult(scene, adaptive, adaptiveOptionsUsed ?? undefined)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${scene.id}-adaptive3d.json`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const adoptAdaptive = (): void => {
    if (!adaptive) return;
    const scene = result?.scene ?? shownScene;
    requestAdopt(scene, adaptiveResultToPlan(scene, adaptive), () => {
      setPicture({ ...picture, selected: null });
      onRun();
    });
  };

  return (
    <div className="planner">
      <div className="plan-stage">
        <canvas
          ref={canvas}
          className="plan-canvas"
          aria-label="户型与传感器布点"
          onClick={(event) => {
            const adaptiveId = adaptive !== null && showAdaptive3D
              ? pickPlacement(event.currentTarget, shownScene, adaptiveResultToPlan(shownScene, adaptive), event.clientX, event.clientY)
              : null;
            if (adaptiveId !== null) {
              setAdaptiveSelected(adaptiveId);
              setPicture({ ...picture, selected: null });
              return;
            }
            setAdaptiveSelected(null);
            setPicture({ ...picture, selected: pickPlacement(event.currentTarget, shownScene, result?.plan ?? null, event.clientX, event.clientY) });
          }}
        />
        {busy && <div className="stage-note">规划中……</div>}
        {failure && <div className="stage-note bad">规划没有成功：{failure}</div>}
        <div className="legend">
          <label className="switch">
            <input type="checkbox" checked={picture.coverage} onChange={(event) => setPicture({ ...picture, coverage: event.target.checked })} />
            覆盖热力
          </label>
          {hasAdversary && (
            <label className="switch">
              <input type="checkbox" checked={showAdversary} onChange={(event) => setShowAdversary(event.target.checked)} />
              对抗最差路径
            </label>
          )}
          {adaptive && (
            <label className="switch">
              <input type="checkbox" checked={showAdaptive3D} onChange={(event) => setShowAdaptive3D(event.target.checked)} />
              三维自适应叠加
            </label>
          )}
          <div className="seg wrap">
            {capabilities.map((capability) => (
              <button key={capability} className={picture.capability === capability ? 'on' : ''} onClick={() => setPicture({ ...picture, capability })}>
                {CAPABILITY_LABEL[capability]}
              </button>
            ))}
          </div>
          <span className="hint">
            红虚线内是隐私区，橙圈是干扰源，绿点是出入口。点设备可以看详情。
            {hasAdversary ? '品红虚线为对抗最差路径（绿点入口 → 红环目标），黄点 + 为补点建议。' : ''}
            {adaptive && showAdaptive3D ? ' 琥珀色菱形 3D# 为三维自适应选点，热力色块为三维自适应目标覆盖的 2D 投影（蓝弱绿强）；点击菱形或步骤可双向选中并高亮，或用报告“上一步/下一步”按步骤切换。' : ''}
          </span>
        </div>
        {adversaryOverlay && <p className="hint">{adversaryOverlay.label}</p>}
      </div>

      <aside className="side">
        <section className="card">
          <h2>
            <span>这个家要做什么</span>
          </h2>
          <div className="row wrap">
            <button type="button" onClick={() => filePicker.current?.click()}>导入场景 JSON</button>
            <input
              ref={filePicker}
              type="file"
              accept=".json,application/json"
              style={{ display: 'none' }}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.currentTarget.value = '';
                if (file) void readJsonFile(file);
              }}
            />
            <button type="button" onClick={() => setShowEditor((open) => !open)}>
              {showEditor ? '收起户型图描线' : '从户型图描线'}
            </button>
            <button type="button" onClick={() => setShowCapture((open) => !open)}>
              {showCapture ? '收起拍照采集' : '引导拍照采集'}
            </button>
            <button type="button" onClick={() => setShowArImport((open) => !open)}>
              {showArImport ? '收起 AR 导入' : '导入 AR 扫描'}
            </button>
            <button type="button" onClick={exportSceneJson} disabled={!result && !custom}>导出场景 JSON</button>
            <button type="button" onClick={() => void runFamilies()} disabled={familyBusy || busy}>
              {familyBusy ? '方案族对比中……' : '方案族对比与部署卡'}
            </button>
            <button type="button" onClick={() => void runAdaptive()} disabled={adaptiveBusy || busy}>
              {adaptiveBusy ? '三维自适应中……' : '三维自适应布点'}
            </button>
            <button type="button" onClick={() => adaptivePicker.current?.click()} disabled={adaptiveBusy || busy}>
              导入三维自适应结果 JSON
            </button>
            <input
              ref={adaptivePicker}
              type="file"
              accept=".json,application/json"
              aria-label="选择三维自适应结果 JSON 文件"
              style={{ display: 'none' }}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.currentTarget.value = '';
                if (file) void readAdaptiveFile(file);
              }}
            />
          </div>
          {familyError && <p className="hint bad">方案族对比失败：{familyError}</p>}
          {adaptiveError && <p className="hint bad">三维自适应布点失败：{adaptiveError}</p>}
          {adaptiveImportError && <p className="hint bad">导入三维自适应结果失败：{adaptiveImportError}</p>}
          {adaptiveStale && <p className="hint bad">三维自适应参数已变更或无效，当前结果已失效；请重新点击“三维自适应布点”。</p>}
          <AdaptiveAskForm ask={adaptiveAsk} onChange={setAdaptiveAsk} disabled={adaptiveBusy || busy} />
          {importError && <p className="hint">导入失败：{importError}</p>}
          {custom && (
            <div className="box">
              <b>当前场景：{custom.name}</b>
              <p className="hint">
                {custom.rooms.length} 个房间 · {interiorAreaM2(custom).toFixed(1)} m² · 文件仅在浏览器本地读取，未上传。
              </p>
              <button type="button" onClick={resetPreset}>恢复预置户型</button>
            </div>
          )}
          <div hidden={custom !== null}>
          <label className="field">
            <span>户型</span>
            <span className="seg">
              <button className={ask.home === 'one' ? 'on' : ''} onClick={() => set({ home: 'one' })}>
                一居室
              </button>
              <button className={ask.home === 'two' ? 'on' : ''} onClick={() => set({ home: 'two' })}>
                两居室
              </button>
            </span>
          </label>
          <label className="field">
            <span>预算：{cny(BUDGETS[ask.budgetStep] ?? 0)}</span>
            <input type="range" min={0} max={BUDGETS.length - 1} step={1} value={ask.budgetStep} onChange={(event) => set({ budgetStep: Number(event.target.value) })} />
          </label>
          <label className="field">
            <span>侧重</span>
            <span className="seg">
              {PROFILES.map((profile) => (
                <button key={profile} className={ask.profile === profile ? 'on' : ''} onClick={() => set({ profile })}>
                  {PROFILE_LABEL[profile]}
                </button>
              ))}
            </span>
          </label>
          <label className="field">
            <span>设备数量上限</span>
            <span className="seg">
              {COUNTS.map((count) => (
                <button key={count} className={ask.maxSensors === count ? 'on' : ''} onClick={() => set({ maxSensors: count })}>
                  {count === 0 ? '不限' : `≤ ${count}`}
                </button>
              ))}
            </span>
          </label>
          <label className="switch">
            <input type="checkbox" checked={ask.cameras} onChange={(event) => set({ cameras: event.target.checked })} />
            允许摄像头（侵入等级高，默认不用）
          </label>
          <label className="switch">
            <input type="checkbox" checked={ask.drilling} onChange={(event) => set({ drilling: event.target.checked })} />
            允许在墙面、天花打孔
          </label>
          </div>
          <button className="primary wide" disabled={!adoptable} onClick={() => void adopt()}>
            在本机演示里运行这套方案
          </button>
          <p className="hint">{session.link === 'offline' ? '换方案后回到实时页，就能看到新布点下的感知结果。' : '只有本机演示可以换方案；连着网关时，方案由网关决定。'}</p>
        </section>
        {showEditor && <UnderlayEditor onScene={applyCustom} />}
        {showCapture && <CapturePanel onScene={applyCustom} />}
        {showArImport && <ArImportPanel profile={ask.profile} onScene={applyCustom} />}
        {planAdoptPanel}
        <OfflinePlanConsentLedger />
        {result && <PlanReport result={result} selected={picture.selected} onSelect={(id) => setPicture({ ...picture, selected: id })} />}
        {family && <FamilyReport report={family.report} card={family.card} />}
        {adaptive && (
          <AdaptiveReport
            scene={result?.scene ?? shownScene}
            result={adaptive}
            selected={adaptiveSelected}
            stale={adaptiveStale}
            onSelect={(id) => {
              setAdaptiveSelected((selected) => nextAdaptiveStepSelection(selected, id));
              setPicture((current) => (current.selected === null ? current : { ...current, selected: null }));
            }}
            onStep={(direction) => {
              const next = stepAdaptiveStepSelection(adaptiveSelected, adaptive.steps.map((step) => step.placementId), direction);
              if (next === null) return;
              setAdaptiveSelected(next);
              setPicture((current) => (current.selected === null ? current : { ...current, selected: null }));
            }}
            options={adaptiveOptionsUsed}
            adoptable={adoptable}
            onAdopt={() => void adoptAdaptive()}
            onExport={exportAdaptiveJson}
          />
        )}
      </aside>
    </div>
  );
}
