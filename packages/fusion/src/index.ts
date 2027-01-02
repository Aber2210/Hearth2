// @hearth/fusion — many sensors, one picture of who is where and what is wrong with them (F5, F6).
// Public entry: other packages import from '@hearth/fusion' only.
export { createFusion } from './engine.ts';
export type { Fusion, FusionOptions } from './engine.ts';
export { ANOMALY_TYPES, SEVERITIES, neverAgoS } from './types.ts';
export type {
  AnomalyEvent, AnomalyPhase, AnomalyType, FusionFrame, Severity, TrackState, TrackView,
} from './types.ts';
export { DEFAULT_THRESHOLDS, createAnomalyMonitor } from './anomaly.ts';
export type { FusionThresholds, SensorBrief } from './anomaly.ts';
export { DEFAULT_HEALTH_THRESHOLDS, createSensorHealthMonitor, isMalformedReport } from './health.ts';
export type {
  HealthSensor, SensorHealthMonitor, SensorHealthThresholds, SensorHealthView,
} from './health.ts';
export { DEFAULT_ROUTINE_THRESHOLDS, createRoutineBaseline } from './routine.ts';
export type {
  RoutineAdaptiveThresholds, RoutineBaseline, RoutineBaselineView, RoutineSlotView, RoutineThresholds,
} from './routine.ts';
export { assignRows } from './associate.ts';
