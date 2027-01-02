// Anomaly rules over the tracked people: falls, breathing trouble, intrusions, and routines broken (F6).

import type { Point, Scene } from '@hearth/spec';
import { RESTING_MPS } from './track.ts';
import type { AnomalyEvent, AnomalyPhase, AnomalyType, Severity, TrackView } from './types.ts';

export interface FusionThresholds {
  /** A body on the floor must be seen for this long before a fall is raised, and escalates after this long down. */
  fallHoldS: number;
  fallEscalateS: number;
  /** A fall needs activity this recent: someone who has been on the floor longer did not just fall. */
  fallRecentUprightS: number;
  apneaHoldS: number;
  apneaBpm: number;
  recoveredBpm: number;
  bradyBpm: number;
  tachyBpm: number;
  rateHoldS: number;
  intrusionHoldS: number;
  strangerHoldS: number;
  /** Night-time: out of bed this long without returning. */
  outOfBedS: number;
  /** Out of bed, the person was in bed this recently. */
  inBedMemoryS: number;
  immobilityS: number;
  inBedS: number;
  toiletS: number;
  noActivityS: number;
  /** A raised anomaly clears this long after its condition stops holding. */
  clearAfterS: number;
}

/** Defaults are the SRS F6 acceptance values: a fall unrisen for 60 s and apnea of 12 s are critical, abnormal
 * breathing rates must hold 60 s, toilet 20 min, out of bed at night 15 min, in bed by day 3 h, without moving
 * 4 h. Hours-long rules are exercised in tests with shortened thresholds. */
export const DEFAULT_THRESHOLDS: FusionThresholds = {
  fallHoldS: 2,
  fallEscalateS: 60,
  fallRecentUprightS: 15,
  apneaHoldS: 12,
  apneaBpm: 3,
  recoveredBpm: 6,
  bradyBpm: 8,
  tachyBpm: 28,
  rateHoldS: 60,
  intrusionHoldS: 1,
  strangerHoldS: 2,
  outOfBedS: 900,
  inBedMemoryS: 300,
  immobilityS: 4 * 3600,
  inBedS: 3 * 3600,
  toiletS: 20 * 60,
  noActivityS: 6 * 3600,
  clearAfterS: 3,
};

/** What the monitor needs to know about a sensor to explain its findings. */
export interface SensorBrief {
  name: string;
  modality: string;
}

interface Condition {
  sinceS?: number;
  raisedS?: number;
  escalated: boolean;
  goneSinceS?: number;
}

interface Finding {
  type: AnomalyType;
  key: string;
  track?: TrackView;
  active: boolean;
  /** For how long the condition has held. */
  heldS: number;
  holdS: number;
  mayRaise: boolean;
  severity: Severity;
  escalateAfterS?: number;
  clearMessage: (track?: TrackView) => string;
  /** `advice`: one sentence telling the family what to do now (F7-06). */
  describe: (phase: AnomalyPhase, heldS: number) => { message: string; evidence: string[]; modalities: string[]; advice: string };
}

/** The finding as is when its rule applies in the current mode; otherwise inactive, so that anything it had
 * raised is ended with `text` instead of being left open or dropped. */
const gated = (f: Finding, on: boolean, text: string): Finding =>
  (on ? f : { ...f, active: false, mayRaise: false, clearMessage: () => text });

const who = (scene: Scene, track?: TrackView): string =>
  (track?.residentId !== undefined ? scene.residents.find((r) => r.id === track.residentId)?.name : undefined) ?? '有人';
const roomName = (scene: Scene, track?: TrackView): string =>
  (track?.roomId !== undefined ? scene.rooms.find((r) => r.id === track.roomId)?.name : undefined) ?? '家中';
const minutes = (s: number): number => Math.round(s / 60);
const hours = (s: number): number => Math.round(s / 3600);

/** Keeps one condition per anomaly and person and turns them into raised / escalated / cleared events (F7-05). */
export function createAnomalyMonitor(
  scene: Scene,
  thresholds: FusionThresholds = DEFAULT_THRESHOLDS,
  describeSensor: (placementId: string) => SensorBrief = () => ({ name: '传感器', modality: '未知' }),
) {
  const conditions = new Map<string, Condition>();
  /** People who got out of bed this night: the out-of-bed clock keeps running past the in-bed memory. */
  const outOfBedLatch = new Set<string>();
  let emptySinceS: number | undefined;

  const run = (f: Finding, t: number): AnomalyEvent[] => {
    const out: AnomalyEvent[] = [];
    const c = conditions.get(f.key) ?? { escalated: false };
    const base = {
      id: f.key,
      type: f.type,
      trackId: f.track?.id,
      pos: f.track ? [f.track.pos[0], f.track.pos[1]] as Point : undefined,
      roomId: f.track?.roomId,
      residentId: f.track?.residentId,
    };
    if (f.active) {
      c.sinceS = Math.min(c.sinceS ?? t, t - f.heldS);
      c.goneSinceS = undefined;
      const held = t - c.sinceS;
      const detail = (phase: AnomalyPhase): AnomalyEvent => ({
        ...base,
        phase,
        t,
        severity: phase === 'escalated' ? 'critical' : f.severity,
        ...f.describe(phase, held),
      });
      if (c.raisedS === undefined) {
        if (f.mayRaise && held >= f.holdS) {
          c.raisedS = t;
          out.push(detail('raised'));
        }
      } else if (f.escalateAfterS !== undefined && !c.escalated && held >= f.escalateAfterS) {
        c.escalated = true;
        out.push(detail('escalated'));
      }
      conditions.set(f.key, c);
    } else if (c.raisedS !== undefined) {
      c.goneSinceS ??= t;
      if (t - c.goneSinceS >= thresholds.clearAfterS) {
        out.push({
          ...base, phase: 'cleared', t, severity: 'info', message: f.clearMessage(f.track),
          evidence: [`持续 ${Math.round((c.goneSinceS ?? t) - c.raisedS)} 秒`], modalities: [],
        });
        conditions.delete(f.key);
      } else {
        conditions.set(f.key, c);
      }
    } else {
      conditions.delete(f.key);
    }
    return out;
  };

  const sensorsOf = (ids: readonly string[]): SensorBrief[] => ids.map(describeSensor);

  return {
    /** Forget every raised condition and timer; used by engine resets and privacy pause. */
    reset(): void {
      conditions.clear();
      outOfBedLatch.clear();
      emptySinceS = undefined;
    },
    /** Evaluate every rule; returns the events this step produced. `adaptiveOf` may scale limits per person. */
    update(
      tracks: readonly TrackView[], mode: string, t: number, daytime = true,
      adaptiveOf?: (track: TrackView) => Partial<FusionThresholds> | undefined,
    ): AnomalyEvent[] {
      const events: AnomalyEvent[] = [];
      const people = tracks.filter((x) => x.state === 'confirmed');
      const armed = mode === 'away';
      // SRS §5: away turns the vital-sign alerts off, and care never reports strangers.
      const vitalSignsOn = mode !== 'away';
      const strangerOn = mode !== 'care';
      for (const x of people) {
        const name = who(scene, x);
        const room = roomName(scene, x);
        // A known resident's own baseline may scale the long-duration limits (F6-12).
        const lim = adaptiveOf ? { ...thresholds, ...(adaptiveOf(x) ?? {}) } : thresholds;
        // A body on the floor, after activity: a fall until proven otherwise. One flickering frame does not
        // reset the finding (F6-04); getting up ends it.
        {
          const down = x.heightM < 0.4 && (x.posture === 'fallen' || x.posture === 'lying');
          const seen = sensorsOf(x.downSensors);
          const modalities = [...new Set(seen.map((s) => s.modality))];
          events.push(...run(gated({
            type: 'fall', key: `fall:${x.id}`, track: x, active: down, heldS: x.downForS, holdS: thresholds.fallHoldS,
            mayRaise: x.lastUprightAgoS <= thresholds.fallRecentUprightS,
            severity: 'severe', escalateAfterS: thresholds.fallEscalateS,
            clearMessage: () => `${name}已起身`,
            describe: (phase, held) => ({
              message: phase === 'escalated'
                ? `${name}跌倒后 ${Math.round(held)} 秒未起身（${room}）`
                : `${name}疑似跌倒，倒在${room}`,
              evidence: [
                `规则：身体中心离地 ${x.heightM.toFixed(2)} m（低于 0.4 m）且判定为倒地，已持续 ${Math.round(held)} 秒`,
                phase === 'escalated' ? `倒地 ${Math.round(held)} 秒内未检测到起身` : `跌倒前 ${Math.round(x.lastUprightAgoS)} 秒内仍在活动`,
                `传感器：${seen.map((s) => s.name).join('、') || '无'}`,
                modalities.length >= 2 ? `交叉确认：${modalities.join('、')} ${modalities.length} 种物理模态` : `仅 ${modalities[0] ?? '单一'} 一种物理模态，存在盲区`,
              ],
              modalities,
              advice: phase === 'escalated' ? '仍未起身：立即拨打急救电话，并让家属或邻居到场' : `先出声询问并到${room}查看，不要立即搬动；没有回应立即拨打急救电话`,
            }),
          }, vitalSignsOn, `已切换到离家模式：${name}的跌倒告警结束`), t));
        }

        const rr = x.rrBpm;
        // Breathing is only judged at rest and off a usable signal: a rate read off someone walking is motion.
        const resting = rr !== undefined && x.vitalQuality > 0.2 && x.speed < RESTING_MPS;
        events.push(...run(gated({
          type: 'apnea', key: `apnea:${x.id}`, track: x, active: resting && rr < thresholds.apneaBpm,
          heldS: x.lowBreathingForS, holdS: thresholds.apneaHoldS, mayRaise: true, severity: 'critical',
          clearMessage: () => (x.rrBpm === undefined ? `${name}的呼吸数据已中断` : `${name}呼吸恢复（${Math.round(x.rrBpm)} 次/分）`),
          describe: (_phase, held) => ({
            message: `${name}呼吸暂停已超过 ${Math.round(held)} 秒（${room}）`,
            evidence: [
              `规则：连续 ${Math.round(held)} 秒呼吸率低于 ${thresholds.apneaBpm} 次/分（SRS F6-06：≥ 12 秒）`,
              `最近估计：${Math.round(rr ?? 0)} 次/分，数据质量 ${(x.vitalQuality * 100).toFixed(0)}%`,
              `传感器：${sensorsOf(x.sensors).map((s) => s.name).join('、') || '无'}`,
            ],
            modalities: [...new Set(sensorsOf(x.sensors).map((s) => s.modality))],
            advice: `立即到${room}床边查看呼吸，呼叫并轻拍肩膀；没有回应马上拨打急救电话`,
          }),
        }, vitalSignsOn, `已切换到离家模式：${name}的呼吸暂停告警结束`), t));
        events.push(...run(gated({
          type: 'bradypnea', key: `bradypnea:${x.id}`, track: x, active: resting && rr >= thresholds.apneaBpm && rr < thresholds.bradyBpm,
          heldS: x.lowBreathingForS, holdS: thresholds.rateHoldS, mayRaise: true, severity: 'warning',
          clearMessage: () => `${name}呼吸频率恢复（${Math.round(x.rrBpm ?? 0)} 次/分）`,
          describe: () => ({ message: `${name}呼吸过缓（${Math.round(rr ?? 0)} 次/分）`, evidence: [`规则：呼吸率低于 ${thresholds.bradyBpm} 次/分并持续 ${thresholds.rateHoldS} 秒`], modalities: [], advice: `到${room}查看是否安睡、有无口唇发紫；叫不醒或伴憋气立即拨打急救电话` }),
        }, vitalSignsOn, `已切换到离家模式：${name}的呼吸过缓告警结束`), t));
        events.push(...run(gated({
          type: 'tachypnea', key: `tachypnea:${x.id}`, track: x, active: resting && rr > thresholds.tachyBpm,
          heldS: x.fastBreathingForS, holdS: thresholds.rateHoldS, mayRaise: true, severity: 'warning',
          clearMessage: () => `${name}呼吸频率恢复（${Math.round(x.rrBpm ?? 0)} 次/分）`,
          describe: () => ({ message: `${name}呼吸过速（${Math.round(rr ?? 0)} 次/分）`, evidence: [`规则：呼吸率高于 ${thresholds.tachyBpm} 次/分并持续 ${thresholds.rateHoldS} 秒`], modalities: [], advice: `到${room}查看有无发热、气促或不适；持续或加重请尽快就医` }),
        }, vitalSignsOn, `已切换到离家模式：${name}的呼吸过速告警结束`), t));

        if (armed) {
          events.push(...run({
            type: 'intrusion', key: `intrusion:${x.id}`, track: x, active: x.identity !== 'resident', heldS: x.ageS,
            holdS: thresholds.intrusionHoldS, mayRaise: true, severity: 'critical',
            clearMessage: () => `离家布防期间 ${room}的人员已离开或已确认为住户`,
            describe: (_phase, held) => ({
              message: `布防期间${room}出现未识别人员，疑似入侵`,
              evidence: [
                `规则：离家模式下出现未能确认为住户的已确认目标，已持续 ${Math.round(held)} 秒`,
                `身份判定：${x.identity === 'stranger' ? '陌生人' : '未知'}`,
                `传感器：${sensorsOf(x.sensors).map((s) => s.name).join('、') || '无'}`,
              ],
              modalities: [...new Set(sensorsOf(x.sensors).map((s) => s.modality))],
              advice: '不要正面接触，先在应用里确认是否家人；确认异常立即报警并联系邻居',
            }),
          }, t));
        } else {
          // Disarming does not drop a raised intrusion: it ends like any other condition, with a cleared event.
          events.push(...run({
            type: 'intrusion', key: `intrusion:${x.id}`, track: x, active: false, heldS: 0,
            holdS: thresholds.intrusionHoldS, mayRaise: false, severity: 'critical',
            clearMessage: () => `已撤防：${room}的入侵告警结束`, describe: () => ({ message: '', evidence: [], modalities: [], advice: '' }),
          }, t));
          events.push(...run(gated({
            type: 'stranger', key: `stranger:${x.id}`, track: x, active: x.identity === 'stranger', heldS: x.strangerForS,
            holdS: thresholds.strangerHoldS, mayRaise: true, severity: 'warning',
            clearMessage: () => `${room}的陌生人已离开`,
            describe: () => ({ message: `${room}出现陌生人`, evidence: [`规则：目标被识别为陌生人并持续 ${thresholds.strangerHoldS} 秒`], modalities: [], advice: '打开语义视图确认来人身份；不是熟人就电话核实，必要时报警' }),
          }, strangerOn, `已切换到日常看护模式：${room}的陌生人告警结束`), t));
        }

        const bathroom = scene.rooms.find((r) => r.id === x.roomId)?.kind === 'bathroom';
        // Night out of bed: latch once someone who was in bed gets up, so the 15-minute hold can outlast
        // the 5-minute memory of being in bed; getting back in bed, daytime or another mode clears it.
        const outOfBedKey = `night-out-of-bed:${x.id}`;
        if (mode === 'night' && !x.inBed && x.inBedAgoS <= thresholds.inBedMemoryS) outOfBedLatch.add(outOfBedKey);
        if (mode !== 'night' || x.inBed) outOfBedLatch.delete(outOfBedKey);
        events.push(...run({
          type: 'night-out-of-bed', key: outOfBedKey, track: x,
          active: outOfBedLatch.has(outOfBedKey), heldS: x.inBedAgoS,
          holdS: thresholds.outOfBedS, mayRaise: true, severity: 'warning',
          clearMessage: () => `${name}已回到床上`,
          describe: () => ({ message: `${name}夜间离床已 ${minutes(x.inBedAgoS)} 分钟未归`, evidence: [`规则：夜间模式下离床超过 ${minutes(thresholds.outOfBedS)} 分钟`], modalities: [], advice: `到${room}查看是否需要搀扶或如厕，注意地面与楼梯` }),
        }, t));
        events.push(...run({
          type: 'immobility', key: `immobility:${x.id}`, track: x, active: !x.inBed && x.stillForS >= 1, heldS: x.stillForS,
          holdS: lim.immobilityS, mayRaise: true, severity: 'info',
          clearMessage: () => `${name}恢复活动`,
          describe: () => ({ message: `${name}已 ${minutes(x.stillForS)} 分钟没有移动（${room}）`, evidence: [`规则：持续静止超过 ${minutes(lim.immobilityS)} 分钟`], modalities: [], advice: `到${room}查看是否入睡或身体不适；叫不应再按跌倒处理` }),
        }, t));
        events.push(...run({
          type: 'in-bed-too-long', key: `in-bed-too-long:${x.id}`, track: x, active: x.inBed, heldS: x.inBedForS,
          holdS: lim.inBedS, mayRaise: true, severity: 'info',
          clearMessage: () => `${name}已离床`,
          describe: () => ({ message: `${name}已卧床超过 ${hours(x.inBedForS)} 小时`, evidence: [`规则：卧床超过 ${hours(lim.inBedS)} 小时`], modalities: [], advice: '查看是否身体不适或情绪低落，必要时联系医生' }),
        }, t));
        events.push(...run({
          type: 'toilet-timeout', key: `toilet-timeout:${x.id}`, track: x, active: bathroom, heldS: x.roomForS,
          holdS: thresholds.toiletS, mayRaise: true, severity: 'warning',
          clearMessage: () => `${name}已离开卫生间`,
          describe: () => ({ message: `${name}在卫生间停留已超过 ${minutes(x.roomForS)} 分钟`, evidence: [`规则：卫生间内停留超过 ${minutes(thresholds.toiletS)} 分钟`], modalities: [], advice: '到卫生间门口询问；没有回应立即开门查看，防止跌倒或晕厥' }),
        }, t));
      }

      // No one seen for hours while the household should be up (F6-11).
      if (people.length === 0 && mode === 'care' && daytime) {
        emptySinceS ??= t;
        events.push(...run({
          type: 'no-activity', key: 'no-activity:home', active: true, heldS: t - emptySinceS,
          holdS: thresholds.noActivityS, mayRaise: true, severity: 'info',
          clearMessage: () => '家中恢复活动',
          describe: () => ({ message: `家中已 ${hours(t - (emptySinceS ?? t))} 小时没有任何活动`, evidence: [`规则：白天持续 ${hours(thresholds.noActivityS)} 小时无任何活动目标`], modalities: [], advice: '确认是否外出；应当在家却没有活动时，电话联系或请邻居查看' }),
        }, t));
      } else {
        emptySinceS = undefined;
        conditions.delete('no-activity:home');
      }
      return events;
    },

    /** A track is gone for good: close what was raised on it, saying so. */
    drop(trackId: number, t: number): AnomalyEvent[] {
      const out: AnomalyEvent[] = [];
      for (const key of [...outOfBedLatch]) if (key.endsWith(`:${trackId}`)) outOfBedLatch.delete(key);
      for (const [key, c] of conditions) {
        if (!key.endsWith(`:${trackId}`) || c.raisedS === undefined) continue;
        out.push({ id: key, type: key.slice(0, key.indexOf(':')) as AnomalyType, severity: 'info', phase: 'cleared', t, trackId, message: '已看不到该人员，告警自动结束', evidence: ['目标离开监测范围'], modalities: [] });
        conditions.delete(key);
      }
      return out;
    },
  };
}
