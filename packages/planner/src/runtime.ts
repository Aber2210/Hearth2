// Runtime self-adaptation (F3-07): watches how well each room is actually being sensed from the detections that
// come in, notices when a room's report confidence falls away from its learned baseline, and suggests what to do
// — move a sensor, re-aim it, or add another modality. Advice is based on the link model and is never applied here.
import { availableTechs, getTech, type TechType } from '@hearth/catalog';
import {
  QUALITY_FLOOR, UPRIGHT_HEIGHT_M, buildContext, evaluateLink, privacyExposure, type PhysicsContext,
} from '@hearth/physics';
import type { Detection, Placement, Plan, Point, Scene } from '@hearth/spec';
import { generateCandidates } from './candidates.ts';
import type { RuntimeAdaptationSnapshot, RuntimeAdvisory, RuntimeAdvisoryHistory, RuntimeSuggestion, RuntimeSnapshotState } from './runtimeSnapshot.ts';
import { RUNTIME_SNAPSHOT_VERSION, restoreRuntimeSnapshotInput } from './runtimeSnapshot.ts';
import { createRuntimeHistoryLog } from './runtimeHistory.ts';

export interface RuntimeAdaptationThresholds {
  /** Length of one quality assessment window in seconds (default 3600 = 1 h). */
  windowS: number;
  /** Observed windows per room that form its baseline before degradation is judged (default 6). */
  baselineWindows: number;
  /** Mean-confidence drop from the baseline that counts as degraded, as a fraction (default 0.2). */
  degradeRatio: number;
  /** Reports in a room within one window needed before that window is judged (default 20). */
  minReports: number;
  /** Consecutive degraded windows that raise an advisory (default 2). */
  confirmWindows: number;
  /** An open advisory clears after this long without a degraded window (default 3 h). */
  clearAfterS: number;
  /** Relative quality gain a suggestion must promise over the current placement to be offered (default 0.05). */
  minGain: number;
}

export const DEFAULT_RUNTIME_THRESHOLDS: RuntimeAdaptationThresholds = {
  windowS: 3600,
  baselineWindows: 6,
  degradeRatio: 0.2,
  minReports: 20,
  confirmWindows: 2,
  clearAfterS: 3 * 3600,
  minGain: 0.05,
};

export interface RuntimeZoneView {
  zoneId: string;
  zoneName: string;
  status: 'learning' | 'ok' | 'degraded' | 'insufficient';
  baseline?: number;
  quality?: number;
  dropRatio?: number;
  reports: number;
  baselineProgress: number;
  degradedWindows: number;
}

export interface RuntimeAdaptation {
  /** Feed one step's detections; advisories raised or cleared from closed windows are returned. */
  observe(detections: readonly Detection[], t: number, scene?: Scene): RuntimeAdvisory[];
  /** Per-room state from the last closed window. */
  views(): RuntimeZoneView[];
  /** Open advisories. */
  advisories(): RuntimeAdvisory[];
  /** Raised/cleared advisory cycles, newest first (WU-150). */
  history(): RuntimeAdvisoryHistory[];
  clearHistory(): void;
  /** Remove one advisory-history cycle by newest-first index; returns a copy or null when out of range (WU-192). */
  removeHistory(index: number): RuntimeAdvisoryHistory | null;
  /** Forget everything learned and every open advisory (privacy pause, drill restart). */
  reset(): void;
  /** JSON-safe copy of everything learned so far (WU-135). */
  snapshot(): RuntimeAdaptationSnapshot;
  /** Restore a matching snapshot; invalid input leaves the current state untouched and returns false. */
  restore(input: unknown): boolean;
}

interface SensorTally {
  reports: number;
  confSum: number;
}

interface ZoneState {
  id: string;
  name: string;
  index: number;
  /** Counts for the window being filled now. */
  reports: number;
  confSum: number;
  sensor: Map<string, SensorTally>;
  /** Results of the last closed window. */
  lastReports: number;
  lastQuality?: number;
  lastSensorMean?: Map<string, { mean: number; reports: number }>;
  baselineSamples: number[];
  sensorBaseAgg: Map<string, { sum: number; count: number }>;
  sensorBase?: Map<string, number>;
  baseline?: number;
  dropRatio?: number;
  streak: number;
  lastDegradedEndT?: number;
  active?: RuntimeAdvisory;
}

interface PointSample {
  x: number;
  y: number;
}

const num = (v: number | undefined, fallback: number): number => (v !== undefined && Number.isFinite(v) ? v : fallback);

/** Sample points for a room: evenly thinned habitable grid cells (centroid if the room has no cells). */
function zonePoints(ctx: PhysicsContext, zoneIndex: number, maxPoints = 12): PointSample[] {
  const g = ctx.grid;
  const cells: number[] = [];
  for (const i of g.habitable) if (g.room[i] === zoneIndex) cells.push(i);
  const points: PointSample[] = [];
  if (cells.length > 0) {
    const step = Math.max(1, Math.ceil(cells.length / maxPoints));
    for (let k = 0; k < cells.length; k += step) {
      const i = cells[k]!;
      points.push({ x: g.centerX(i), y: g.centerY(i) });
    }
    return points;
  }
  const poly = ctx.scene.rooms[zoneIndex]?.polygon ?? [];
  if (poly.length > 0) {
    let x = 0;
    let y = 0;
    for (const p of poly) {
      x += p[0];
      y += p[1];
    }
    points.push({ x: x / poly.length, y: y / poly.length });
  }
  return points;
}

/** Mean link quality of one placement over a room's sample points (privacy mask applied by evaluateLink). */
function meanQuality(
  ctx: PhysicsContext, placement: Placement, tech: TechType, partner: Point | undefined, points: readonly PointSample[],
): number {
  if (points.length === 0) return 0;
  let sum = 0;
  for (const pt of points) sum += evaluateLink(ctx, placement, tech, { x: pt.x, y: pt.y, h: UPRIGHT_HEIGHT_M }, partner).q;
  return sum / points.length;
}

export function createRuntimeAdaptation(
  scene: Scene,
  plan: Plan,
  thresholds: Partial<RuntimeAdaptationThresholds> = {},
): RuntimeAdaptation {
  const D = DEFAULT_RUNTIME_THRESHOLDS;
  const limits: RuntimeAdaptationThresholds = {
    windowS: Math.max(1, num(thresholds.windowS, D.windowS)),
    baselineWindows: Math.max(1, Math.floor(num(thresholds.baselineWindows, D.baselineWindows))),
    degradeRatio: Math.min(1, Math.max(0, num(thresholds.degradeRatio, D.degradeRatio))),
    minReports: Math.max(0, Math.floor(num(thresholds.minReports, D.minReports))),
    confirmWindows: Math.max(1, Math.floor(num(thresholds.confirmWindows, D.confirmWindows))),
    clearAfterS: Math.max(0, num(thresholds.clearAfterS, D.clearAfterS)),
    minGain: Math.max(0, num(thresholds.minGain, D.minGain)),
  };

  const baseCtx = buildContext(scene);
  const pointsByZone = scene.rooms.map((_, index) => zonePoints(baseCtx, index));
  let currentWin = -1;
  let latestScene = scene;
  const historyLog = createRuntimeHistoryLog();

  const freshZone = (index: number): ZoneState => ({
    id: scene.rooms[index]?.id ?? `zone-${index}`,
    name: scene.rooms[index]?.name ?? `区域 ${index + 1}`,
    index, reports: 0, confSum: 0, sensor: new Map(), lastReports: 0,
    baselineSamples: [], sensorBaseAgg: new Map(), streak: 0,
  });
  const zones: ZoneState[] = scene.rooms.map((_, index) => freshZone(index));

  const routerOf = (s: Scene): Point | undefined => s.interference.find((x) => x.kind === 'wifi-ap')?.pos;

  const buildSuggestions = (sceneNow: Scene, st: ZoneState, dropRatio: number): RuntimeSuggestion[] => {
    const zone = sceneNow.rooms[st.index] ?? scene.rooms[st.index];
    if (!zone) return [];
    const out: RuntimeSuggestion[] = [];
    const pts = pointsByZone[st.index] ?? [];
    const ctx = buildContext(sceneNow);
    const router = routerOf(sceneNow);

    interface Coverer {
      placement: Placement;
      tech: TechType;
      partner?: Point;
      q: number;
      drop: number;
    }
    const coverers: Coverer[] = [];
    for (const placement of plan.placements) {
      const tech = getTech(placement.techId);
      if (!tech) continue;
      const partner = placement.mount === 'link-rx' ? router : undefined;
      const q = meanQuality(ctx, placement, tech, partner, pts);
      const sb = st.sensorBase?.get(placement.id);
      const cur = st.lastSensorMean?.get(placement.id);
      const drop = sb !== undefined && sb > 0 && cur !== undefined && cur.reports >= 2 ? Math.max(0, 1 - cur.mean / sb) : 0;
      if (q > 0.05 || drop > 0 || cur !== undefined) coverers.push({ placement, tech, partner, q, drop });
    }
    coverers.sort((a, b) => b.drop - a.drop || a.q - b.q || a.placement.id.localeCompare(b.placement.id));
    const primary = coverers[0];
    if (!primary) {
      out.push({
        kind: 'add', zoneId: zone.id, zoneName: zone.name, fromQ: 0, toQ: 0,
        reason: `区域「${zone.name}」上报质量下降 ${Math.round(dropRatio * 100)}%，但方案中未找到覆盖该区域的已布传感器，建议人工复核布点`,
      });
      return out;
    }
    const p0 = primary.placement;
    const t0 = primary.tech;
    const q0 = primary.q;
    const wantedQ = Math.max(q0 * (1 + limits.minGain), q0 + 0.02);
    const dropText = `区域「${zone.name}」平均上报置信度较基线下降 ${Math.round(dropRatio * 100)}%`;

    // 1. Tune the existing sensor in place: sweep yaw and tilt and keep the best aim.
    const shape = t0.coverage.type;
    if (shape === 'cone' || shape === 'ceiling') {
      let bestYaw = p0.yawDeg;
      let bestTilt = p0.tiltDeg;
      let bestQ = q0;
      for (const dy of [-30, -20, -10, 10, 20, 30]) {
        for (const dt of [0, -15, -10, -5, 5, 10, 15]) {
          const cand: Placement = {
            ...p0,
            yawDeg: (((p0.yawDeg + dy) % 360) + 360) % 360,
            tiltDeg: Math.min(90, Math.max(0, p0.tiltDeg + dt)),
          };
          const q = meanQuality(ctx, cand, t0, primary.partner, pts);
          if (q > bestQ + 1e-9) {
            bestQ = q;
            bestYaw = cand.yawDeg;
            bestTilt = cand.tiltDeg;
          }
        }
      }
      if (bestQ >= wantedQ) {
        out.push({
          kind: 'retune', zoneId: zone.id, zoneName: zone.name, placementId: p0.id, techId: t0.id,
          pos: [p0.pos[0], p0.pos[1]], heightM: p0.heightM, yawDeg: bestYaw, tiltDeg: bestTilt,
          parameter: 'aim', fromQ: q0, toQ: bestQ,
          reason: `${dropText}；建议将 ${p0.id}（${t0.name}）原位调参：朝向 ${Math.round(p0.yawDeg)}°→${Math.round(bestYaw)}°、俯仰 ${Math.round(p0.tiltDeg)}°→${Math.round(bestTilt)}°，预计区域平均链路质量 ${q0.toFixed(2)}→${bestQ.toFixed(2)}`,
        });
      }
    }

    // 2. Move the sensor to another candidate spot of the same technology.
    let moved: { placement: Placement; partner?: Point; q: number } | undefined;
    for (const cand of generateCandidates(sceneNow, ctx, [t0]).candidates) {
      if (cand.tech.id !== t0.id) continue;
      if (Math.hypot(cand.placement.pos[0] - p0.pos[0], cand.placement.pos[1] - p0.pos[1]) <= 0.25) continue;
      const q = meanQuality(ctx, cand.placement, t0, cand.partner, pts);
      if (!moved || q > moved.q) moved = { placement: cand.placement, partner: cand.partner, q };
    }
    if (moved && moved.q >= wantedQ && moved.q >= QUALITY_FLOOR
      && privacyExposure(ctx, moved.placement, t0, moved.partner).length === 0) {
      out.push({
        kind: 'relocate', zoneId: zone.id, zoneName: zone.name, placementId: p0.id, techId: t0.id,
        mount: moved.placement.mount, pos: [moved.placement.pos[0], moved.placement.pos[1]], heightM: moved.placement.heightM,
        yawDeg: moved.placement.yawDeg, tiltDeg: moved.placement.tiltDeg, fromQ: q0, toQ: moved.q,
        reason: `${dropText}；建议将 ${p0.id}（${t0.name}）移位至 ${moved.placement.mount} (${moved.placement.pos[0].toFixed(1)}, ${moved.placement.pos[1].toFixed(1)})，朝向 ${Math.round(moved.placement.yawDeg)}°、俯仰 ${Math.round(moved.placement.tiltDeg)}°，预计区域平均链路质量 ${q0.toFixed(2)}→${moved.q.toFixed(2)}`,
      });
    }

    // 3. No better spot for the same technology: try adding one of a different modality (best candidate of up to 3).
    if (out.every((s) => s.kind !== 'relocate')) {
      const c = sceneNow.constraints;
      const alts = availableTechs({ includeResearch: c.includeResearch })
        .filter((t) => t.id !== t0.id && t.modality !== t0.modality && t.coverage.type !== 'anchor'
          && !c.forbiddenTechs.includes(t.id)
          && (c.allowedTechs === undefined || c.allowedTechs.includes(t.id))
          && (c.allowCameras || t.privacy.intrusion < 4))
        .sort((a, b) => ((b.caps.presence ?? 0) + (b.caps.localization ?? 0) + (b.caps.fall ?? 0)) - ((a.caps.presence ?? 0) + (a.caps.localization ?? 0) + (a.caps.fall ?? 0)) || a.id.localeCompare(b.id))
        .slice(0, 3);
      let bestAlt: { tech: TechType; placement: Placement; partner?: Point; q: number } | undefined;
      for (const tech of alts) {
        for (const cand of generateCandidates(sceneNow, ctx, [tech]).candidates) {
          if (cand.tech.id !== tech.id) continue;
          const q = meanQuality(ctx, cand.placement, tech, cand.partner, pts);
          if (q < 0.25) continue;
          if (!bestAlt || q > bestAlt.q) bestAlt = { tech, placement: cand.placement, partner: cand.partner, q };
        }
      }
      if (bestAlt && privacyExposure(ctx, bestAlt.placement, bestAlt.tech, bestAlt.partner).length === 0) {
        out.push({
          kind: 'add', zoneId: zone.id, zoneName: zone.name, techId: bestAlt.tech.id,
          mount: bestAlt.placement.mount, pos: [bestAlt.placement.pos[0], bestAlt.placement.pos[1]],
          heightM: bestAlt.placement.heightM, yawDeg: bestAlt.placement.yawDeg, tiltDeg: bestAlt.placement.tiltDeg,
          fromQ: q0, toQ: bestAlt.q,
          reason: `${dropText}，主传感器 ${p0.id}（${t0.name}）移位收益不足；建议在 ${bestAlt.placement.mount} (${bestAlt.placement.pos[0].toFixed(1)}, ${bestAlt.placement.pos[1].toFixed(1)}) 增设不同模态的 ${bestAlt.tech.name}，预计区域平均链路质量 ${q0.toFixed(2)}→${bestAlt.q.toFixed(2)}`,
        });
      }
    }

    if (out.length === 0) {
      out.push({
        kind: 'retune', zoneId: zone.id, zoneName: zone.name, placementId: p0.id, techId: t0.id, parameter: 'review',
        fromQ: q0, toQ: q0,
        reason: `${dropText}；未找到可评估的替代位点或调参增益，建议检查 ${p0.id}（${t0.name}）附近新增干扰源并人工复核布点`,
      });
    }
    return out;
  };

  const finalize = (st: ZoneState, t: number): RuntimeAdvisory[] => {
    const out: RuntimeAdvisory[] = [];
    const reports = st.reports;
    const quality = reports >= limits.minReports ? st.confSum / reports : undefined;
    const sensorMeans = new Map<string, { mean: number; reports: number }>();
    for (const [id, s] of st.sensor) if (s.reports > 0) sensorMeans.set(id, { mean: s.confSum / s.reports, reports: s.reports });
    st.lastReports = reports;
    st.lastQuality = quality;
    if (quality === undefined) return out;
    st.lastSensorMean = sensorMeans;

    if (st.baseline === undefined) {
      st.baselineSamples.push(quality);
      for (const [id, m] of sensorMeans) {
        const agg = st.sensorBaseAgg.get(id) ?? { sum: 0, count: 0 };
        agg.sum += m.mean;
        agg.count += 1;
        st.sensorBaseAgg.set(id, agg);
      }
      if (st.baselineSamples.length >= limits.baselineWindows) {
        st.baseline = st.baselineSamples.reduce((a, b) => a + b, 0) / st.baselineSamples.length;
        st.sensorBase = new Map();
        for (const [id, agg] of st.sensorBaseAgg) if (agg.count > 0) st.sensorBase.set(id, agg.sum / agg.count);
      }
      return out;
    }

    const baseline = st.baseline;
    st.dropRatio = baseline > 0 ? 1 - quality / baseline : 0;
    const degraded = quality < baseline * (1 - limits.degradeRatio);
    if (degraded) {
      st.streak += 1;
      st.lastDegradedEndT = t;
    } else {
      st.streak = 0;
    }
    const dropRatio = Math.max(0, st.dropRatio);
    if (st.streak >= limits.confirmWindows && st.active === undefined) {
      const suggestions = buildSuggestions(latestScene, st, dropRatio);
      const advisory: RuntimeAdvisory = {
        id: `zone-degraded:${st.id}`, type: 'zone-degraded', phase: 'raised', t,
        zoneId: st.id, zoneName: st.name, baseline, quality, dropRatio, reports, suggestions,
      };
      st.active = advisory;
      historyLog.raised(advisory, st.id, st.name, t);
      out.push(advisory);
    } else if (st.active !== undefined) {
      st.active.quality = quality;
      st.active.reports = reports;
      st.active.dropRatio = dropRatio;
      if (st.streak === 0 && st.lastDegradedEndT !== undefined && t - st.lastDegradedEndT >= limits.clearAfterS) {
        out.push({
          id: st.active.id, type: 'zone-degraded', phase: 'cleared', t,
          zoneId: st.id, zoneName: st.name, baseline, quality, dropRatio, reports, suggestions: [],
        });
        historyLog.cleared(st.active.id, st.id, t, quality);
        st.active = undefined;
      }
    }
    return out;
  };

  const reset = (): void => {
    currentWin = -1;
    latestScene = scene;
    historyLog.clear();
    for (let i = 0; i < zones.length; i++) zones[i] = freshZone(i);
  };

  const snapshot = (): RuntimeAdaptationSnapshot => ({
    version: RUNTIME_SNAPSHOT_VERSION,
    windowS: limits.windowS,
    currentWin,
    zones: zones.map((st) => ({
      zoneId: st.id,
      zoneName: st.name,
      reports: st.reports,
      confSum: st.confSum,
      lastReports: st.lastReports,
      ...(st.lastQuality === undefined ? {} : { lastQuality: st.lastQuality }),
      baselineSamples: [...st.baselineSamples],
      ...(st.baseline === undefined ? {} : { baseline: st.baseline }),
      sensor: [...st.sensor].map(([sensorId, tally]) => ({ sensorId, reports: tally.reports, confSum: tally.confSum })),
      sensorBase: st.sensorBase === undefined ? [] : [...st.sensorBase].map(([sensorId, mean]) => ({ sensorId, mean })),
      sensorBaseAgg: [...st.sensorBaseAgg].map(([sensorId, agg]) => ({ sensorId, sum: agg.sum, count: agg.count })),
      lastSensorMean: st.lastSensorMean === undefined
        ? []
        : [...st.lastSensorMean].map(([sensorId, m]) => ({ sensorId, mean: m.mean, reports: m.reports })),
      streak: st.streak,
      ...(st.lastDegradedEndT === undefined ? {} : { lastDegradedEndT: st.lastDegradedEndT }),
      ...(st.active === undefined ? {} : { active: st.active }),
    })),
    history: historyLog.entries(),
  });

  const restore = (input: unknown): boolean => {
    const state: RuntimeSnapshotState | undefined = restoreRuntimeSnapshotInput(input, {
      windowS: limits.windowS,
      zones: zones.map((st) => ({ id: st.id, name: st.name })),
    });
    if (state === undefined) return false;
    currentWin = state.currentWin;
    for (let i = 0; i < zones.length; i += 1) {
      const st = zones[i];
      const src = state.zones[i];
      if (st === undefined || src === undefined) return false;
      st.reports = src.reports;
      st.confSum = src.confSum;
      st.sensor = src.sensor;
      st.lastReports = src.lastReports;
      st.lastQuality = src.lastQuality;
      st.baselineSamples = src.baselineSamples;
      st.sensorBaseAgg = src.sensorBaseAgg;
      st.sensorBase = src.sensorBase;
      st.lastSensorMean = src.lastSensorMean;
      st.baseline = src.baseline;
      st.dropRatio = undefined;
      st.streak = src.streak;
      st.lastDegradedEndT = src.lastDegradedEndT;
      st.active = src.active;
    }
    historyLog.replace(state.history);
    return true;
  };

  return {
    observe(detections, t, sceneNow): RuntimeAdvisory[] {
      if (sceneNow !== undefined) latestScene = sceneNow;
      if (!Number.isFinite(t) || t < 0) return [];
      const idx = Math.floor(t / limits.windowS);
      const out: RuntimeAdvisory[] = [];
      if (currentWin === -1 || idx < currentWin) {
        currentWin = idx;
        for (const st of zones) {
          st.reports = 0;
          st.confSum = 0;
          st.sensor.clear();
        }
      } else if (idx > currentWin) {
        for (const st of zones) out.push(...finalize(st, t));
        currentWin = idx;
        for (const st of zones) {
          st.reports = 0;
          st.confSum = 0;
          st.sensor.clear();
        }
      }
      const g = baseCtx.grid;
      for (const d of detections) {
        const col = Math.floor(d.pos[0] / g.cellM);
        const row = Math.floor(d.pos[1] / g.cellM);
        if (col < 0 || row < 0 || col >= g.cols || row >= g.rows) continue;
        const zi = g.room[row * g.cols + col] ?? -1;
        const st = zi >= 0 ? zones[zi] : undefined;
        if (!st) continue;
        st.reports += 1;
        st.confSum += d.confidence;
        const tally = st.sensor.get(d.sensorId) ?? { reports: 0, confSum: 0 };
        tally.reports += 1;
        tally.confSum += d.confidence;
        st.sensor.set(d.sensorId, tally);
      }
      return out;
    },

    views(): RuntimeZoneView[] {
      return zones.map((st) => ({
        zoneId: st.id,
        zoneName: st.name,
        status: st.active !== undefined ? 'degraded' : st.baseline === undefined ? 'learning' : st.lastQuality === undefined ? 'insufficient' : 'ok',
        baseline: st.baseline,
        quality: st.lastQuality,
        dropRatio: st.baseline !== undefined && st.lastQuality !== undefined && st.baseline > 0 ? 1 - st.lastQuality / st.baseline : undefined,
        reports: st.lastReports,
        baselineProgress: Math.min(limits.baselineWindows, st.baselineSamples.length),
        degradedWindows: st.streak,
      }));
    },

    advisories(): RuntimeAdvisory[] {
      const out: RuntimeAdvisory[] = [];
      for (const st of zones) if (st.active) out.push(st.active);
      return out;
    },

    history: () => historyLog.entries(), clearHistory: () => { historyLog.clear(); }, removeHistory: (index) => historyLog.remove(index),

    snapshot,

    restore,

    reset,
  };
}
