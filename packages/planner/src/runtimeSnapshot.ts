// Serializable runtime adaptation snapshots (WU-135): the planner captures learned baselines and open
// advisories, the hub persists them, and a restored snapshot is accepted only when the version, window
// length and room layout still match. Validation is strict; a rejected snapshot changes nothing.

export const RUNTIME_SNAPSHOT_VERSION = 1;

export interface RuntimeSuggestion {
  kind: 'relocate' | 'retune' | 'add';
  zoneId: string;
  zoneName: string;
  /** Placement the suggestion changes (relocate / retune). */
  placementId?: string;
  /** Technology of the changed or added sensor. */
  techId?: string;
  mount?: string;
  pos?: [number, number];
  heightM?: number;
  yawDeg?: number;
  tiltDeg?: number;
  /** Parameter family tuned by a `retune` suggestion (`aim`, or `review` for a manual check). */
  parameter?: string;
  /** Mean link quality over the degraded room before (measured on the current placement) and after. */
  fromQ: number;
  toQ: number;
  reason: string;
}

export interface RuntimeAdvisory {
  id: string;
  type: 'zone-degraded';
  phase: 'raised' | 'cleared';
  /** Seconds on the monitor's clock: when the window that decided this was closed. */
  t: number;
  zoneId: string;
  zoneName: string;
  /** Mean report confidence in the baseline windows. */
  baseline: number;
  /** Mean report confidence in the window that decided this. */
  quality: number;
  /** 1 - quality / baseline (clamped at 0). */
  dropRatio: number;
  /** Reports in the window that decided this. */
  reports: number;
  suggestions: RuntimeSuggestion[];
}

/** Bounded history of runtime advisories (WU-150): raised/cleared cycles, newest first. */
export interface RuntimeAdvisoryHistory {
  id: string;
  type: 'zone-degraded';
  zoneId: string;
  zoneName: string;
  raisedAt: number;
  /** When the advisory cleared; absent while it is still open. */
  clearedAt?: number;
  baseline: number;
  /** Mean report confidence in the raising window. */
  quality: number;
  dropRatio: number;
  reports: number;
  /** Mean report confidence in the clearing window. */
  clearedQuality?: number;
  suggestions: RuntimeSuggestion[];
}

/** How many advisory cycles the runtime keeps (newest first). */
export const RUNTIME_HISTORY_LIMIT = 20;

export interface RuntimeZoneSnapshot {
  zoneId: string;
  zoneName: string;
  reports: number;
  confSum: number;
  lastReports: number;
  lastQuality?: number;
  baselineSamples: number[];
  baseline?: number;
  sensor: { sensorId: string; reports: number; confSum: number }[];
  sensorBase: { sensorId: string; mean: number }[];
  sensorBaseAgg: { sensorId: string; sum: number; count: number }[];
  lastSensorMean: { sensorId: string; mean: number; reports: number }[];
  streak: number;
  lastDegradedEndT?: number;
  active?: RuntimeAdvisory;
}

export interface RuntimeAdaptationSnapshot {
  version: 1;
  windowS: number;
  currentWin: number;
  zones: RuntimeZoneSnapshot[];
  /** Raised/cleared advisory cycles, newest first (WU-150); absent in older snapshots. */
  history?: RuntimeAdvisoryHistory[];
}

/** Validated snapshot state ready to replace the runtime's in-memory zone state. */
export interface RuntimeSnapshotZoneState {
  reports: number;
  confSum: number;
  lastReports: number;
  lastQuality?: number;
  baselineSamples: number[];
  baseline?: number;
  sensor: Map<string, { reports: number; confSum: number }>;
  sensorBase: Map<string, number>;
  sensorBaseAgg: Map<string, { sum: number; count: number }>;
  lastSensorMean?: Map<string, { mean: number; reports: number }>;
  streak: number;
  lastDegradedEndT?: number;
  active?: RuntimeAdvisory;
}

export interface RuntimeSnapshotState {
  currentWin: number;
  zones: RuntimeSnapshotZoneState[];
  history?: RuntimeAdvisoryHistory[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

const isNonNegative = (value: unknown): value is number => isFiniteNumber(value) && value >= 0;

const parseSuggestion = (value: unknown): RuntimeSuggestion | undefined => {
  if (!isRecord(value)) return undefined;
  const { kind, zoneId, zoneName, placementId, techId, mount, pos, heightM, yawDeg, tiltDeg, parameter, fromQ, toQ, reason } = value;
  if (kind !== 'relocate' && kind !== 'retune' && kind !== 'add') return undefined;
  if (typeof zoneId !== 'string' || typeof zoneName !== 'string' || typeof reason !== 'string') return undefined;
  if (!isFiniteNumber(fromQ) || !isFiniteNumber(toQ)) return undefined;
  if (placementId !== undefined && typeof placementId !== 'string') return undefined;
  if (techId !== undefined && typeof techId !== 'string') return undefined;
  if (mount !== undefined && typeof mount !== 'string') return undefined;
  if (parameter !== undefined && typeof parameter !== 'string') return undefined;
  if (heightM !== undefined && !isFiniteNumber(heightM)) return undefined;
  if (yawDeg !== undefined && !isFiniteNumber(yawDeg)) return undefined;
  if (tiltDeg !== undefined && !isFiniteNumber(tiltDeg)) return undefined;
  if (pos !== undefined && (!Array.isArray(pos) || pos.length !== 2 || !isFiniteNumber(pos[0]) || !isFiniteNumber(pos[1]))) return undefined;
  return {
    kind, zoneId, zoneName, fromQ, toQ, reason,
    ...(placementId === undefined ? {} : { placementId }),
    ...(techId === undefined ? {} : { techId }),
    ...(mount === undefined ? {} : { mount }),
    ...(pos === undefined ? {} : { pos: [pos[0] as number, pos[1] as number] as [number, number] }),
    ...(heightM === undefined ? {} : { heightM }),
    ...(yawDeg === undefined ? {} : { yawDeg }),
    ...(tiltDeg === undefined ? {} : { tiltDeg }),
    ...(parameter === undefined ? {} : { parameter }),
  };
};

const parseAdvisory = (value: unknown, expectedZoneId: string): RuntimeAdvisory | undefined => {
  if (!isRecord(value)) return undefined;
  const { id, type, phase, t, zoneId, zoneName, baseline, quality, dropRatio, reports, suggestions } = value;
  if (typeof id !== 'string' || type !== 'zone-degraded') return undefined;
  if (phase !== 'raised') return undefined;
  if (!isFiniteNumber(t) || zoneId !== expectedZoneId || typeof zoneName !== 'string') return undefined;
  if (!isFiniteNumber(baseline) || !isFiniteNumber(quality) || !isFiniteNumber(dropRatio) || !isNonNegative(reports)) return undefined;
  if (!Array.isArray(suggestions)) return undefined;
  const parsed: RuntimeSuggestion[] = [];
  for (const raw of suggestions) {
    const suggestion = parseSuggestion(raw);
    if (suggestion === undefined) return undefined;
    parsed.push(suggestion);
  }
  return {
    id, type: 'zone-degraded', phase, t, zoneId, zoneName, baseline, quality, dropRatio, reports, suggestions: parsed,
  };
};

const parseHistoryEntry = (value: unknown): RuntimeAdvisoryHistory | undefined => {
  if (!isRecord(value)) return undefined;
  const { id, type, zoneId, zoneName, raisedAt, clearedAt, baseline, quality, dropRatio, reports, clearedQuality, suggestions } = value;
  if (typeof id !== 'string' || type !== 'zone-degraded' || typeof zoneId !== 'string' || typeof zoneName !== 'string') return undefined;
  if (!isNonNegative(raisedAt) || !isFiniteNumber(baseline) || !isFiniteNumber(quality) || !isFiniteNumber(dropRatio) || !isNonNegative(reports)) return undefined;
  if (clearedAt !== undefined && (!isNonNegative(clearedAt) || clearedAt < raisedAt)) return undefined;
  if (clearedQuality !== undefined && !isFiniteNumber(clearedQuality)) return undefined;
  if (!Array.isArray(suggestions)) return undefined;
  const parsed: RuntimeSuggestion[] = [];
  for (const raw of suggestions) {
    const suggestion = parseSuggestion(raw);
    if (suggestion === undefined) return undefined;
    parsed.push(suggestion);
  }
  return {
    id, type: 'zone-degraded', zoneId, zoneName, raisedAt, baseline, quality, dropRatio, reports, suggestions: parsed,
    ...(clearedAt === undefined ? {} : { clearedAt }),
    ...(clearedQuality === undefined ? {} : { clearedQuality }),
  };
};

const parseZone = (
  raw: unknown,
  expected: { id: string; name: string },
): RuntimeSnapshotZoneState | undefined => {
  if (!isRecord(raw)) return undefined;
  if (raw.zoneId !== expected.id || raw.zoneName !== expected.name) return undefined;
  const { reports, confSum, lastReports, lastQuality, baselineSamples, baseline, sensor, sensorBase, sensorBaseAgg, lastSensorMean, streak, lastDegradedEndT, active } = raw;
  if (!isNonNegative(reports) || !isFiniteNumber(confSum) || !isNonNegative(lastReports) || !isNonNegative(streak)) return undefined;
  if (lastQuality !== undefined && !isFiniteNumber(lastQuality)) return undefined;
  if (baseline !== undefined && !isFiniteNumber(baseline)) return undefined;
  if (lastDegradedEndT !== undefined && !isFiniteNumber(lastDegradedEndT)) return undefined;
  if (!Array.isArray(baselineSamples)) return undefined;
  const samples: number[] = [];
  for (const sample of baselineSamples) {
    if (!isFiniteNumber(sample)) return undefined;
    samples.push(sample);
  }
  if (!Array.isArray(sensor) || !Array.isArray(sensorBase) || !Array.isArray(sensorBaseAgg) || !Array.isArray(lastSensorMean)) return undefined;
  const tallies = new Map<string, { reports: number; confSum: number }>();
  for (const item of sensor) {
    if (!isRecord(item) || typeof item.sensorId !== 'string' || !isNonNegative(item.reports) || !isFiniteNumber(item.confSum)) return undefined;
    tallies.set(item.sensorId, { reports: item.reports, confSum: item.confSum });
  }
  const base = new Map<string, number>();
  for (const item of sensorBase) {
    if (!isRecord(item) || typeof item.sensorId !== 'string' || !isFiniteNumber(item.mean)) return undefined;
    base.set(item.sensorId, item.mean);
  }
  const agg = new Map<string, { sum: number; count: number }>();
  for (const item of sensorBaseAgg) {
    if (!isRecord(item) || typeof item.sensorId !== 'string' || !isFiniteNumber(item.sum) || !isNonNegative(item.count)) return undefined;
    agg.set(item.sensorId, { sum: item.sum, count: item.count });
  }
  const means = new Map<string, { mean: number; reports: number }>();
  for (const item of lastSensorMean) {
    if (!isRecord(item) || typeof item.sensorId !== 'string' || !isFiniteNumber(item.mean) || !isNonNegative(item.reports)) return undefined;
    means.set(item.sensorId, { mean: item.mean, reports: item.reports });
  }
  let open: RuntimeAdvisory | undefined;
  if (active !== undefined) {
    open = parseAdvisory(active, expected.id);
    if (open === undefined) return undefined;
  }
  return {
    reports, confSum, lastReports, streak,
    ...(lastQuality === undefined ? {} : { lastQuality }),
    baselineSamples: samples,
    ...(baseline === undefined ? {} : { baseline }),
    sensor: tallies,
    sensorBase: base,
    sensorBaseAgg: agg,
    ...(means.size === 0 ? {} : { lastSensorMean: means }),
    ...(lastDegradedEndT === undefined ? {} : { lastDegradedEndT }),
    ...(open === undefined ? {} : { active: open }),
  };
};

/** Validate an untrusted snapshot against the runtime it would be restored into; undefined means reject. */
export const restoreRuntimeSnapshotInput = (
  input: unknown,
  expected: { windowS: number; zones: readonly { id: string; name: string }[] },
): RuntimeSnapshotState | undefined => {
  if (!isRecord(input)) return undefined;
  if (input.version !== RUNTIME_SNAPSHOT_VERSION) return undefined;
  if (input.windowS !== expected.windowS) return undefined;
  const currentWin = input.currentWin;
  if (!isFiniteNumber(currentWin) || !Number.isInteger(currentWin) || currentWin < -1) return undefined;
  if (!Array.isArray(input.zones) || input.zones.length !== expected.zones.length) return undefined;
  const zones: RuntimeSnapshotZoneState[] = [];
  for (let i = 0; i < expected.zones.length; i += 1) {
    const want = expected.zones[i];
    if (want === undefined) return undefined;
    const parsed = parseZone(input.zones[i], want);
    if (parsed === undefined) return undefined;
    zones.push(parsed);
  }
  let history: RuntimeAdvisoryHistory[] | undefined;
  if (input.history !== undefined) {
    if (!Array.isArray(input.history) || input.history.length > RUNTIME_HISTORY_LIMIT) return undefined;
    history = [];
    for (const raw of input.history) {
      const entry = parseHistoryEntry(raw);
      if (entry === undefined) return undefined;
      history.push(entry);
    }
  }
  return { currentWin, zones, ...(history === undefined ? {} : { history }) };
};
