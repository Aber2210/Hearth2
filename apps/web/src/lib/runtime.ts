// Runtime adaptation presentation helpers (F3-07 / WU-133): pure Chinese labels and summaries shared by
// the live RuntimePanel and its unit tests.

import type {
  RuntimeAdaptationResponse, RuntimeAdvisoryHistoryRecord, RuntimeAdvisoryRecord, RuntimeSuggestionRecord,
  RuntimeZoneRecord,
} from '@hearth/protocol';

export const RUNTIME_STATUS_LABEL: Record<RuntimeZoneRecord['status'], string> = {
  learning: '学习中',
  ok: '正常',
  degraded: '退化',
  insufficient: '样本不足',
};

export const RUNTIME_KIND_LABEL: Record<RuntimeSuggestionRecord['kind'], string> = {
  relocate: '移位',
  retune: '调向',
  add: '增点',
};

/** One-line Chinese summary of a zone's learned quality view. */
export const describeRuntimeZone = (zone: RuntimeZoneRecord): string => {
  const parts = [`${zone.zoneName}（${RUNTIME_STATUS_LABEL[zone.status]}）`];
  if (zone.baseline !== undefined) parts.push(`基线 ${zone.baseline.toFixed(2)}`);
  if (zone.quality !== undefined) parts.push(`当前 ${zone.quality.toFixed(2)}`);
  if (zone.dropRatio !== undefined) parts.push(`降幅 ${Math.round(zone.dropRatio * 100)}%`);
  parts.push(`基线进度 ${zone.baselineProgress} 窗`);
  if (zone.degradedWindows > 0) parts.push(`连续退化 ${zone.degradedWindows} 窗`);
  if (zone.reports > 0) parts.push(`上窗报告 ${zone.reports}`);
  return parts.join('，');
};

/** One-line Chinese summary of a suggested relocation/retune/add sensor change. */
export const describeRuntimeSuggestion = (suggestion: RuntimeSuggestionRecord): string => {
  const kind = RUNTIME_KIND_LABEL[suggestion.kind];
  const target = suggestion.techId === undefined ? '' : ` ${suggestion.techId}`;
  const where = suggestion.pos === undefined ? '' : ` @ (${suggestion.pos[0].toFixed(1)}, ${suggestion.pos[1].toFixed(1)})`;
  const param = suggestion.parameter === undefined ? '' : ` [${suggestion.parameter}]`;
  return `${kind}${target}${where}${param}：${suggestion.fromQ.toFixed(2)} → ${suggestion.toQ.toFixed(2)}（${suggestion.reason}）`;
};

/** One-line Chinese summary of a zone-degraded advisory. */
export const describeRuntimeAdvisory = (advisory: RuntimeAdvisoryRecord): string => {
  const phase = advisory.phase === 'raised' ? '触发' : '清除';
  return `${phase} ${advisory.zoneName}：基线 ${advisory.baseline.toFixed(2)} → ${advisory.quality.toFixed(2)}（降幅 ${Math.round(advisory.dropRatio * 100)}%，${Math.round(advisory.reports)} 条报告，t=${advisory.t.toFixed(1)} s）`;
};

/** Aggregate counts for the panel badge. */
export const summarizeRuntime = (data: RuntimeAdaptationResponse): { total: number; degraded: number; open: number } => ({
  total: data.zones.length,
  degraded: data.zones.filter((zone) => zone.status === 'degraded').length,
  open: data.advisories.length,
});

/** One-line Chinese summary of a raised/cleared advisory cycle from the history log (WU-150). */
export const describeRuntimeHistory = (entry: RuntimeAdvisoryHistoryRecord): string => {
  const parts = [
    `${entry.zoneName}：t=${entry.raisedAt.toFixed(1)} s 触发`,
    `基线 ${entry.baseline.toFixed(2)} → ${entry.quality.toFixed(2)}（降幅 ${Math.round(entry.dropRatio * 100)}%）`,
  ];
  if (entry.clearedAt === undefined) parts.push('尚未清除');
  else {
    const recovered = entry.clearedQuality === undefined ? '' : `，恢复 ${entry.clearedQuality.toFixed(2)}`;
    parts.push(`t=${entry.clearedAt.toFixed(1)} s 清除（持续 ${(entry.clearedAt - entry.raisedAt).toFixed(1)} s${recovered}）`);
  }
  parts.push(`建议 ${entry.suggestions.length} 条`);
  return parts.join('，');
};

export interface RuntimeMapMarker {
  key: string;
  kind: RuntimeSuggestionRecord['kind'];
  zoneId: string;
  zoneName: string;
  /** Floor-plan coordinates in metres, copied from the suggestion. */
  pos: [number, number];
  /** Short Chinese label (移位/调向/增点). */
  text: string;
  /** Full Chinese suggestion text for tooltips. */
  detail: string;
}

/** Suggestions that carry a concrete floor-plan position, in advisory order (WU-139). */
export const runtimeMapMarkers = (data: RuntimeAdaptationResponse): RuntimeMapMarker[] => {
  const markers: RuntimeMapMarker[] = [];
  for (const advisory of data.advisories) {
    advisory.suggestions.forEach((suggestion, index) => {
      if (suggestion.pos === undefined) return;
      markers.push({
        key: `${advisory.id}-${index}`,
        kind: suggestion.kind,
        zoneId: suggestion.zoneId,
        zoneName: suggestion.zoneName,
        pos: [suggestion.pos[0], suggestion.pos[1]],
        text: RUNTIME_KIND_LABEL[suggestion.kind],
        detail: describeRuntimeSuggestion(suggestion),
      });
    });
  }
  return markers;
};

/** Learned status for the room behind a map polygon (room ids match runtime zone ids), if present. */
export const runtimeRoomStatus = (
  data: RuntimeAdaptationResponse,
  roomId: string,
): RuntimeZoneRecord['status'] | undefined => data.zones.find((zone) => zone.zoneId === roomId)?.status;

export type RuntimeHistoryFilter = 'all' | 'open' | 'cleared';

export const RUNTIME_HISTORY_FILTER_LABEL: Record<RuntimeHistoryFilter, string> = {
  all: '全部', open: '未清除', cleared: '已清除',
};

export type RuntimeHistoryKindFilter = 'all' | RuntimeSuggestionRecord['kind'];

export const RUNTIME_HISTORY_KIND_LABEL: Record<RuntimeHistoryKindFilter, string> = {
  all: '全部类型', ...RUNTIME_KIND_LABEL,
};

export interface RuntimeHistoryZone {
  zoneId: string;
  zoneName: string;
  count: number;
}

/** Zones present in the history log with entry counts, sorted by zone id (WU-165). */
export function runtimeHistoryZones(
  history: readonly RuntimeAdvisoryHistoryRecord[] | undefined,
): RuntimeHistoryZone[] {
  const zones = new Map<string, RuntimeHistoryZone>();
  for (const entry of history ?? []) {
    const current = zones.get(entry.zoneId);
    if (current) current.count += 1;
    else zones.set(entry.zoneId, { zoneId: entry.zoneId, zoneName: entry.zoneName, count: 1 });
  }
  return [...zones.values()].sort((a, b) => a.zoneId.localeCompare(b.zoneId));
}

/** Stable identity of one history cycle for list keys and remove confirmations (WU-192). */
export function runtimeHistoryKey(entry: RuntimeAdvisoryHistoryRecord): string {
  return `${entry.id}|${entry.zoneId}|${entry.raisedAt}`;
}

/** Index of the original newest-first history entry matching a cycle, or -1 (WU-192). */
export function originalRuntimeHistoryIndex(
  history: readonly RuntimeAdvisoryHistoryRecord[] | undefined,
  entry: RuntimeAdvisoryHistoryRecord,
): number {
  return (history ?? []).findIndex((candidate) =>
    candidate.id === entry.id && candidate.zoneId === entry.zoneId && candidate.raisedAt === entry.raisedAt);
}

/** One-line Chinese notice after removing one history cycle (WU-192). */
export function describeRuntimeHistoryRemoved(entry: RuntimeAdvisoryHistoryRecord, remaining: number): string {
  return `已删除建议历史「${entry.zoneName}」（t=${entry.raisedAt.toFixed(1)} s 触发）；剩余 ${remaining} 条，已学基线与未清除建议保持不变。`;
}

export interface RuntimeHistoryRange {
  /** Inclusive lower bound on raisedAt (simulation seconds), or null when unbounded. */
  fromS: number | null;
  /** Inclusive upper bound on raisedAt (simulation seconds), or null when unbounded. */
  toS: number | null;
  /** Present when an input is not a non-negative finite number or fromS > toS. */
  error?: string;
}

/** Validate the optional raisedAt (simulation seconds) bounds typed in the runtime history filter (WU-220). */
export function parseRuntimeHistoryRange(fromText: string, toText: string): RuntimeHistoryRange {
  const parse = (text: string, label: string): { ok: true; value: number | null } | { ok: false; error: string } => {
    const trimmed = text.trim();
    if (trimmed === '') return { ok: true, value: null };
    const value = Number(trimmed);
    if (!Number.isFinite(value)) return { ok: false, error: `${label}必须是数字` };
    if (value < 0) return { ok: false, error: `${label}不能小于 0` };
    return { ok: true, value };
  };
  const from = parse(fromText, '触发起始秒');
  if (!from.ok) return { fromS: null, toS: null, error: from.error };
  const to = parse(toText, '触发结束秒');
  if (!to.ok) return { fromS: null, toS: null, error: to.error };
  if (from.value !== null && to.value !== null && from.value > to.value) {
    return { fromS: null, toS: null, error: '触发起始秒不能大于结束秒' };
  }
  return { fromS: from.value, toS: to.value };
}

/** Copy history entries matching a status, optional zone and optional suggestion kind filter (WU-160/165/191). */
export function filterRuntimeHistory(
  history: readonly RuntimeAdvisoryHistoryRecord[] | undefined,
  filter: RuntimeHistoryFilter,
  zoneId: string | null = null,
  kind: RuntimeHistoryKindFilter = 'all',
  fromS: number | null = null,
  toS: number | null = null,
): RuntimeAdvisoryHistoryRecord[] {
  const zone = zoneId === null || zoneId === '' ? null : zoneId;
  const entries = (history ?? []).filter((entry) =>
    (zone === null || entry.zoneId === zone)
    && (kind === 'all' || entry.suggestions.some((suggestion) => suggestion.kind === kind)));
  const ranged = fromS === null && toS === null
    ? entries
    : entries.filter((entry) => (fromS === null || entry.raisedAt >= fromS) && (toS === null || entry.raisedAt <= toS));
  const picked = filter === 'open'
    ? ranged.filter((entry) => entry.clearedAt === undefined)
    : filter === 'cleared'
      ? ranged.filter((entry) => entry.clearedAt !== undefined)
      : ranged;
  return picked.map((entry) => ({ ...entry }));
}

/** Exportable runtime advisory history JSON (WU-157/160/165): newest first, optional status/zone filters. */
export function serializeRuntimeHistory(
  data: Pick<RuntimeAdaptationResponse, 'at' | 'history'>,
  filter: RuntimeHistoryFilter = 'all',
  zoneId: string | null = null,
  kind: RuntimeHistoryKindFilter = 'all',
  fromS: number | null = null,
  toS: number | null = null,
): string {
  const zone = zoneId === null || zoneId === '' ? null : zoneId;
  const history = filterRuntimeHistory(data.history, filter, zone, kind, fromS, toS);
  return JSON.stringify({
    schemaVersion: 1,
    exportedAt: data.at,
    ...(filter === 'all' ? {} : { filter }),
    ...(zone === null ? {} : { zoneId: zone }),
    ...(kind === 'all' ? {} : { kind }),
    ...(fromS !== null || toS !== null ? { raisedAtRangeS: { fromS, toS } } : {}),
    count: history.length,
    history,
  }, null, 2);
}

/** Download name for filtered history exports; zone ids are sanitized to ASCII (WU-165/191/220). */
export function runtimeHistoryFileName(
  filter: RuntimeHistoryFilter = 'all',
  zoneId: string | null = null,
  kind: RuntimeHistoryKindFilter = 'all',
  fromS: number | null = null,
  toS: number | null = null,
): string {
  const zone = zoneId === null || zoneId === '' ? null : zoneId;
  const parts: string[] = [];
  if (filter !== 'all') parts.push(filter);
  if (zone !== null) {
    const safe = zone.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
    parts.push(safe === '' ? 'zone' : safe);
  }
  if (kind !== 'all') parts.push(kind);
  if (fromS !== null) parts.push(`from-${fromS}`);
  if (toS !== null) parts.push(`to-${toS}`);
  return parts.length === 0 ? 'runtime-history.json' : `runtime-history-${parts.join('-')}.json`;
}

export const RUNTIME_APPLY_DRAFT_FILE = 'runtime-apply-draft.json';

export interface RuntimeApplyDraftSuggestion {
  index: number;
  kind: RuntimeSuggestionRecord['kind'];
  kindLabel: string;
  placementId?: string;
  techId?: string;
  mount?: string;
  pos?: [number, number];
  heightM?: number;
  yawDeg?: number;
  tiltDeg?: number;
  parameter?: string;
  fromQ: number;
  toQ: number;
  reason: string;
  summary: string;
}

export interface RuntimeApplyDraftAdvisory {
  advisoryId: string;
  zoneId: string;
  zoneName: string;
  phase: RuntimeAdvisoryRecord['phase'];
  t: number;
  baseline: number;
  quality: number;
  dropRatio: number;
  reports: number;
  suggestions: RuntimeApplyDraftSuggestion[];
}

export interface RuntimeApplyDraft {
  schemaVersion: 1;
  exportedAt: string;
  /** Always false: this is a review draft, nothing was written back to a plan (WU-179). */
  applied: false;
  count: number;
  advisories: RuntimeApplyDraftAdvisory[];
}

/** Review-only apply draft from open advisories that carry suggestions; deep copies, no plan mutation (WU-179). */
export function buildRuntimeApplyDraft(
  data: Pick<RuntimeAdaptationResponse, 'at' | 'advisories'>,
): RuntimeApplyDraft {
  const advisories: RuntimeApplyDraftAdvisory[] = [];
  let count = 0;
  for (const advisory of data.advisories) {
    if (advisory.suggestions.length === 0) continue;
    const suggestions = advisory.suggestions.map((suggestion, index): RuntimeApplyDraftSuggestion => ({
      index,
      kind: suggestion.kind,
      kindLabel: RUNTIME_KIND_LABEL[suggestion.kind],
      ...(suggestion.placementId === undefined ? {} : { placementId: suggestion.placementId }),
      ...(suggestion.techId === undefined ? {} : { techId: suggestion.techId }),
      ...(suggestion.mount === undefined ? {} : { mount: suggestion.mount }),
      ...(suggestion.pos === undefined ? {} : { pos: [suggestion.pos[0], suggestion.pos[1]] as [number, number] }),
      ...(suggestion.heightM === undefined ? {} : { heightM: suggestion.heightM }),
      ...(suggestion.yawDeg === undefined ? {} : { yawDeg: suggestion.yawDeg }),
      ...(suggestion.tiltDeg === undefined ? {} : { tiltDeg: suggestion.tiltDeg }),
      ...(suggestion.parameter === undefined ? {} : { parameter: suggestion.parameter }),
      fromQ: suggestion.fromQ,
      toQ: suggestion.toQ,
      reason: suggestion.reason,
      summary: describeRuntimeSuggestion(suggestion),
    }));
    count += suggestions.length;
    advisories.push({
      advisoryId: advisory.id, zoneId: advisory.zoneId, zoneName: advisory.zoneName, phase: advisory.phase,
      t: advisory.t, baseline: advisory.baseline, quality: advisory.quality, dropRatio: advisory.dropRatio,
      reports: advisory.reports, suggestions,
    });
  }
  return { schemaVersion: 1, exportedAt: data.at, applied: false, count, advisories };
}

/** One-line Chinese summary of an apply draft with per-kind counts (WU-179). */
export function describeRuntimeApplyDraft(draft: RuntimeApplyDraft): string {
  const counts: Record<RuntimeSuggestionRecord['kind'], number> = { relocate: 0, retune: 0, add: 0 };
  for (const advisory of draft.advisories) for (const item of advisory.suggestions) counts[item.kind] += 1;
  return `建议应用草案（未应用）：${draft.advisories.length} 条建议、共 ${draft.count} 项调整（移位 ${counts.relocate} / 调向 ${counts.retune} / 增点 ${counts.add}）；需人工复核后再修改方案。`;
}

/** Pretty deterministic JSON of the apply draft (2-space indent; WU-179). */
export function serializeRuntimeApplyDraft(data: Pick<RuntimeAdaptationResponse, 'at' | 'advisories'>): string {
  return JSON.stringify(buildRuntimeApplyDraft(data), null, 2);
}

export const RUNTIME_HISTORY_CSV_HEADER = [
  'id', 'zoneId', 'zoneName', 'raisedAt', 'clearedAt', 'durationS', 'baseline', 'quality', 'dropRatio', 'reports',
  'clearedQuality', 'suggestionCount', 'suggestionKinds',
] as const;

const csvCell = (value: string | number | boolean | null): string => {
  if (value === null) return '';
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/** CSV of filtered advisory history (WU-185): RFC 4180 quoting, CRLF rows, empty cells for open entries. */
export function serializeRuntimeHistoryCsv(
  data: Pick<RuntimeAdaptationResponse, 'at' | 'history'>,
  filter: RuntimeHistoryFilter = 'all',
  zoneId: string | null = null,
  kind: RuntimeHistoryKindFilter = 'all',
  fromS: number | null = null,
  toS: number | null = null,
): string {
  const history = filterRuntimeHistory(data.history, filter, zoneId, kind, fromS, toS);
  const rows: string[] = [RUNTIME_HISTORY_CSV_HEADER.join(',')];
  for (const entry of history) {
    const clearedAt = entry.clearedAt === undefined ? null : entry.clearedAt;
    const durationS = entry.clearedAt === undefined ? null : Math.round((entry.clearedAt - entry.raisedAt) * 1000) / 1000;
    const kinds = [...new Set(entry.suggestions.map((suggestion) => suggestion.kind))].join(';');
    rows.push([
      entry.id, entry.zoneId, entry.zoneName, entry.raisedAt, clearedAt, durationS, entry.baseline, entry.quality,
      entry.dropRatio, entry.reports, entry.clearedQuality ?? null, entry.suggestions.length, kinds,
    ].map((value) => csvCell(value)).join(','));
  }
  return `${rows.join('\r\n')}\r\n`;
}

/** CSV download name following the JSON advisory-history naming rules with a .csv suffix (WU-185/191/220). */
export function runtimeHistoryCsvFileName(
  filter: RuntimeHistoryFilter = 'all',
  zoneId: string | null = null,
  kind: RuntimeHistoryKindFilter = 'all',
  fromS: number | null = null,
  toS: number | null = null,
): string {
  return runtimeHistoryFileName(filter, zoneId, kind, fromS, toS).replace(/\.json$/, '.csv');
}

/** Fixed download name for the runtime suggestion map and current states JSON (WU-216). */
export const RUNTIME_MAP_FILE = 'runtime-map.json';

/**
 * Runtime suggestion map JSON (WU-216): floor-plan geometry (metres), zone quality views and open
 * advisories with suggestions. Returns null when the response has no map yet (older hub).
 */
export function serializeRuntimeMap(
  data: Pick<RuntimeAdaptationResponse, 'at' | 'zones' | 'advisories' | 'map'>,
): string | null {
  if (data.map === undefined) return null;
  return `${JSON.stringify({
    schemaVersion: 1,
    exportedAt: data.at,
    map: data.map,
    zones: data.zones,
    advisories: data.advisories,
  }, null, 2)}\n`;
}
