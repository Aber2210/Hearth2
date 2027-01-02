// Sensor health management (F5-09): watches each placed sensor's report stream for silence after it has been
// active and for abnormal data rates or malformed reports, and raises / clears health alerts on the same
// anomaly stream as the people rules (F6).

import { DETECTION_KINDS, IDENTITIES, POSTURES, type Detection, type Point } from '@hearth/spec';
import type { AnomalyEvent } from './types.ts';

export interface SensorHealthThresholds {
  /** A sensor that has reported before and then stays silent this long is offline (default 600 s). */
  offlineAfterS: number;
  /** Sliding window over which the reporting frame rate and the malformed share are judged (default 60 s). */
  windowS: number;
  /** Reporting frames per second above `rateHz × maxFrameRateFactor` are abnormal (default factor 3). */
  maxFrameRateFactor: number;
  /** Malformed share of the window's reports above this is abnormal (default 0.5). */
  maxInvalidRatio: number;
  /** Fewest reports in the window before the malformed share is judged (default 5). */
  minSamples: number;
  /** An abnormal frame rate or malformed share must hold this long before it is raised (default 5 s). */
  holdS: number;
  /** A raised health alert clears this long after its condition stops holding (default 3 s). */
  clearAfterS: number;
}

export const DEFAULT_HEALTH_THRESHOLDS: SensorHealthThresholds = {
  offlineAfterS: 600,
  windowS: 60,
  maxFrameRateFactor: 3,
  maxInvalidRatio: 0.5,
  minSamples: 5,
  holdS: 5,
  clearAfterS: 3,
};

/** What the health monitor needs to know about one placed sensor. */
export interface HealthSensor {
  id: string;
  name: string;
  modality: string;
  pos: Point;
  /** Nominal sampling rate of the sensor's technology, in frames per second. */
  rateHz: number;
}

export interface SensorHealthView {
  id: string;
  /** `offline`: silent after having reported; `abnormal`: too many frames or malformed reports; else `ok`. */
  state: 'ok' | 'offline' | 'abnormal';
  /** Seconds since the last report, or undefined if it has never reported. */
  lastReportAgoS?: number;
  /** Reporting frames per second over the sliding window. */
  frameRateHz: number;
  /** Share of malformed reports over the sliding window. */
  invalidRatio: number;
  /** Reports in the sliding window. */
  samples: number;
}

export interface SensorHealthMonitor {
  /** Feed the reports of one step; returns the health alerts raised or cleared on it. */
  step(detections: readonly Detection[], t: number): AnomalyEvent[];
  /** Current state of every placed sensor. */
  views(t: number): SensorHealthView[];
  /** Forget everything observed; used by engine resets and privacy pause. */
  reset(): void;
}

const KINDS: readonly string[] = DETECTION_KINDS;
const POSTURE_NAMES: readonly string[] = POSTURES;
const IDENTITY_NAMES: readonly string[] = IDENTITIES;

const inRange = (v: number, lo: number, hi: number): boolean => Number.isFinite(v) && v >= lo && v <= hi;

/** A report whose own fields make no sense: the "abnormal data" half of F5-09. */
export function isMalformedReport(d: Detection): boolean {
  if (!Number.isFinite(d.pos[0]) || !Number.isFinite(d.pos[1])) return true;
  if (!inRange(d.confidence, 0, 1)) return true;
  // A body point above the floor: 0 m (floor) to 3 m (tall person with an arm raised).
  if (!inRange(d.heightM, 0, 3)) return true;
  if (!KINDS.includes(d.kind) || !POSTURE_NAMES.includes(d.posture) || !IDENTITY_NAMES.includes(d.identity)) return true;
  const vital = d.vital;
  if (vital) {
    if (!inRange(vital.quality, 0, 1)) return true;
    if (vital.rrBpm !== undefined && !inRange(vital.rrBpm, 0, 120)) return true;
    if (vital.hrBpm !== undefined && !inRange(vital.hrBpm, 0, 300)) return true;
  }
  return false;
}

interface WindowSample {
  t: number;
  frames: number;
  reports: number;
  invalid: number;
}

interface Entry {
  sensor: HealthSensor;
  /** True once the sensor has delivered at least one report since the monitor (re)started. */
  seen: boolean;
  lastReportT?: number;
  window: WindowSample[];
  /** Since when the abnormal frame-rate / malformed-share condition has held without a break. */
  abnormalSinceT?: number;
}

interface Condition {
  raisedT?: number;
  goneSinceT?: number;
}

interface Metrics {
  samples: number;
  invalidRatio: number;
  frameRateHz: number;
  flooded: boolean;
  badData: boolean;
}

export function createSensorHealthMonitor(
  sensors: readonly HealthSensor[],
  thresholds: Partial<SensorHealthThresholds> = {},
): SensorHealthMonitor {
  const pick = (v: number | undefined, fallback: number): number => (v !== undefined && Number.isFinite(v) ? v : fallback);
  const limits: SensorHealthThresholds = {
    offlineAfterS: Math.max(0, pick(thresholds.offlineAfterS, DEFAULT_HEALTH_THRESHOLDS.offlineAfterS)),
    windowS: Math.max(1, pick(thresholds.windowS, DEFAULT_HEALTH_THRESHOLDS.windowS)),
    maxFrameRateFactor: Math.max(0, pick(thresholds.maxFrameRateFactor, DEFAULT_HEALTH_THRESHOLDS.maxFrameRateFactor)),
    maxInvalidRatio: Math.min(1, Math.max(0, pick(thresholds.maxInvalidRatio, DEFAULT_HEALTH_THRESHOLDS.maxInvalidRatio))),
    minSamples: Math.max(1, Math.floor(pick(thresholds.minSamples, DEFAULT_HEALTH_THRESHOLDS.minSamples))),
    holdS: Math.max(0, pick(thresholds.holdS, DEFAULT_HEALTH_THRESHOLDS.holdS)),
    clearAfterS: Math.max(0, pick(thresholds.clearAfterS, DEFAULT_HEALTH_THRESHOLDS.clearAfterS)),
  };
  const entries = new Map<string, Entry>();
  for (const sensor of sensors) {
    if (entries.has(sensor.id)) continue;
    entries.set(sensor.id, { sensor, seen: false, window: [] });
  }
  /** Open conditions, keyed `offline:<sensorId>` or `abnormal:<sensorId>`. */
  const conditions = new Map<string, Condition>();
  let startedAtT: number | undefined;

  const metricsOf = (e: Entry, t: number): Metrics => {
    const cutoff = t - limits.windowS - 1e-9;
    let frames = 0;
    let reports = 0;
    let invalid = 0;
    for (const w of e.window) {
      if (w.t < cutoff) continue;
      frames += w.frames;
      reports += w.reports;
      invalid += w.invalid;
    }
    const spanS = Math.min(limits.windowS, Math.max(1, t - (startedAtT ?? t)));
    const frameRateHz = frames / spanS;
    const invalidRatio = reports > 0 ? invalid / reports : 0;
    return {
      samples: reports,
      invalidRatio,
      frameRateHz,
      flooded: frameRateHz > e.sensor.rateHz * limits.maxFrameRateFactor,
      badData: reports >= limits.minSamples && invalidRatio > limits.maxInvalidRatio,
    };
  };

  const offlineSince = (e: Entry, t: number): number | undefined => {
    if (!e.seen || e.lastReportT === undefined) return undefined;
    const since = e.lastReportT + limits.offlineAfterS;
    return t >= since ? since : undefined;
  };

  const roll = (
    rule: 'offline' | 'abnormal',
    e: Entry,
    activeSinceT: number | undefined,
    holdS: number,
    t: number,
    describe: (heldS: number) => { message: string; evidence: string[] },
    clearMessage: string,
  ): AnomalyEvent[] => {
    const type = rule === 'offline' ? 'sensor-offline' : 'sensor-abnormal';
    const key = `${rule}:${e.sensor.id}`;
    const id = `${type}:${e.sensor.id}`;
    const pos: Point = [e.sensor.pos[0], e.sensor.pos[1]];
    const c = conditions.get(key) ?? {};
    if (activeSinceT !== undefined) {
      c.goneSinceT = undefined;
      const held = t - activeSinceT;
      if (c.raisedT === undefined && held >= holdS) {
        c.raisedT = t;
        conditions.set(key, c);
        const detail = describe(held);
        const event: AnomalyEvent = {
          id, type, severity: 'warning', phase: 'raised', t, pos, message: detail.message, evidence: detail.evidence, modalities: [],
          advice: rule === 'offline' ? '检查该传感器是否断电或掉线；长时间离线会让这一带成为监测盲区' : '检查该传感器是否被遮挡、松动或被移动，必要时重新安装',
        };
        return [event];
      }
      conditions.set(key, c);
      return [];
    }
    if (c.raisedT === undefined) {
      conditions.delete(key);
      return [];
    }
    c.goneSinceT ??= t;
    if (t - c.goneSinceT < limits.clearAfterS) {
      conditions.set(key, c);
      return [];
    }
    conditions.delete(key);
    const event: AnomalyEvent = {
      id, type, severity: 'info', phase: 'cleared', t, pos, message: clearMessage,
      evidence: [`持续 ${Math.round(c.goneSinceT - c.raisedT)} 秒`], modalities: [],
    };
    return [event];
  };

  return {
    reset(): void {
      conditions.clear();
      startedAtT = undefined;
      for (const e of entries.values()) {
        e.seen = false;
        e.lastReportT = undefined;
        e.window = [];
        e.abnormalSinceT = undefined;
      }
    },

    step(detections: readonly Detection[], t: number): AnomalyEvent[] {
      if (startedAtT === undefined) startedAtT = t;
      const counts = new Map<string, { reports: number; invalid: number }>();
      for (const d of detections) {
        if (!entries.has(d.sensorId)) continue;
        const c = counts.get(d.sensorId) ?? { reports: 0, invalid: 0 };
        c.reports += 1;
        if (isMalformedReport(d)) c.invalid += 1;
        counts.set(d.sensorId, c);
      }
      const events: AnomalyEvent[] = [];
      const cutoff = t - limits.windowS - 1e-9;
      for (const e of entries.values()) {
        const c = counts.get(e.sensor.id);
        if (c !== undefined) {
          e.seen = true;
          e.lastReportT = t;
          e.window.push({ t, frames: 1, reports: c.reports, invalid: c.invalid });
        }
        while (e.window.length > 0 && (e.window[0]?.t ?? t) < cutoff) e.window.shift();
        const m = metricsOf(e, t);
        const s = e.sensor;

        const offSince = offlineSince(e, t);
        events.push(...roll('offline', e, offSince, 0, t, (held) => ({
          message: `传感器「${s.name}」失联 ${Math.max(1, Math.round(held))} 秒未上报`,
          evidence: [
            `规则：该传感器此前正常上报，之后连续 ${Math.round(held)} 秒未收到任何数据（阈值 ${Math.round(limits.offlineAfterS)} 秒）`,
            `传感器：${s.name}（${s.modality}）`,
            '影响：该布点覆盖区域暂失感知，建议检查供电、网络与设备状态',
          ],
        }), `传感器「${s.name}」已恢复上报`));

        if (m.flooded || m.badData) e.abnormalSinceT ??= t;
        else e.abnormalSinceT = undefined;
        const abnSince = e.abnormalSinceT;
        events.push(...roll('abnormal', e, abnSince, limits.holdS, t, () => {
          const issues: string[] = [];
          if (m.flooded) {
            issues.push(`上报帧率 ${m.frameRateHz.toFixed(1)} 帧/秒超过标称 ${s.rateHz} Hz 的 ${limits.maxFrameRateFactor} 倍`);
          }
          if (m.badData) {
            issues.push(`异常数据占比 ${(m.invalidRatio * 100).toFixed(0)}% 超过阈值 ${(limits.maxInvalidRatio * 100).toFixed(0)}%`);
          }
          return {
            message: `传感器「${s.name}」数据率异常：${m.flooded ? '上报过于频繁' : '异常数据过多'}`,
            evidence: [
              `规则：${Math.round(limits.windowS)} 秒滑动窗口内 ${issues.join('；')}`,
              `窗口统计：上报 ${m.samples} 条，帧率 ${m.frameRateHz.toFixed(1)} 帧/秒，异常占比 ${(m.invalidRatio * 100).toFixed(0)}%`,
              `传感器：${s.name}（${s.modality}）`,
              '影响：该传感器数据可能不可信，建议检查设备连接或重新上电',
            ],
          };
        }, `传感器「${s.name}」上报数据恢复正常`));
      }
      return events;
    },

    views(t: number): SensorHealthView[] {
      return [...entries.values()].map((e) => {
        const m = metricsOf(e, t);
        const off = offlineSince(e, t) !== undefined;
        const state: SensorHealthView['state'] = off ? 'offline' : m.flooded || m.badData ? 'abnormal' : 'ok';
        return {
          id: e.sensor.id,
          state,
          lastReportAgoS: e.lastReportT === undefined ? undefined : Math.max(0, t - e.lastReportT),
          frameRateHz: m.frameRateHz,
          invalidRatio: m.invalidRatio,
          samples: m.samples,
        };
      });
    },
  };
}
