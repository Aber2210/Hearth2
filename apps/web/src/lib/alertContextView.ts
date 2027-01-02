// Pure view-model helpers for F7-06 alert snapshot and vital trend rendering (ADR-035). No DOM needed.
import type { AlertRecord } from '@hearth/protocol';

const POSTURE_LABEL: Record<string, string> = {
  standing: '站立', sitting: '坐姿', lying: '躺卧', fallen: '跌倒', unknown: '未知', walking: '行走',
};

/** One-line Chinese summary of the privacy-preserving scene snapshot at alert time. */
export function snapshotSummary(snapshot: AlertRecord['snapshot']): string {
  if (snapshot === undefined) return '场景快照：无记录';
  if (snapshot.tracks.length === 0) return `告警时刻场景快照：当时无在场目标记录（t=${snapshot.t.toFixed(1)}s）`;
  const people = snapshot.tracks.map((tr) => {
    const room = tr.roomId ?? '位置未分区';
    const posture = POSTURE_LABEL[tr.posture] ?? tr.posture;
    return `${room}·${posture}(${tr.x.toFixed(1)},${tr.y.toFixed(1)})`;
  });
  return `告警时刻场景快照（${snapshot.tracks.length} 个目标）：${people.join('；')}`;
}

export interface VitalTrendViewItem {
  metric: 'rrBpm' | 'hrBpm';
  label: string;
  latestText: string;
  rangeText: string;
  polyline: string;
}

/** View model for rendering up to two sparkline series (呼吸 / 心率). */
export function vitalTrendView(vitalTrend: AlertRecord['vitalTrend']): VitalTrendViewItem[] {
  if (vitalTrend === undefined) return [];
  const out: VitalTrendViewItem[] = [];
  for (const series of vitalTrend) {
    const pts = series.points;
    if (pts.length === 0) continue;
    const values = pts.map((p) => p.value);
    const min = Math.min(...values);
    const max = Math.max(...values);
    const unit = series.metric === 'rrBpm' ? '次/分' : 'bpm';
    const coords = pts.map((_, i) => {
      const x = pts.length === 1 ? 80 : 4 + (152 * i) / (pts.length - 1);
      const y = max === min ? 18 : 32 - (28 * (values[i] as number - min)) / (max - min);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    out.push({
      metric: series.metric,
      label: series.metric === 'rrBpm' ? '呼吸趋势' : '心率趋势',
      latestText: `${Math.round(values[values.length - 1] as number)} ${unit}`,
      rangeText: `范围 ${Math.round(min)}–${Math.round(max)} · 最近 ${pts.length} 点`,
      polyline: coords.join(' '),
    });
  }
  return out;
}
