// What the fusion engine publishes: tracked people and the anomalies found on them (F5, F6).
import type { Identity, Point, Posture } from '@hearth/spec';

export type TrackState = 'tentative' | 'confirmed' | 'lost';

export interface TrackView {
  id: number;
  pos: Point;
  vel: Point;
  speed: number;
  /** Height of the body centre above the floor, metres. */
  heightM: number;
  posture: Posture;
  identity: Identity;
  /** True for a small, low-height target judged non-human (pet); anomaly rules ignore it (F5-08). */
  nonHuman: boolean;
  residentId?: string;
  confidence: number;
  state: TrackState;
  /** 1σ position uncertainty in metres; large when only non-localising sensors see the person. */
  sigmaM: number;
  /** Placement ids of the sensors that reported on the latest step. */
  sensors: string[];
  rrBpm?: number;
  hrBpm?: number;
  vitalQuality: number;
  /** Lying on a bed or sofa. */
  inBed: boolean;
  roomId?: string;
  /** Seconds since the track was first seen. */
  ageS: number;
  /** How long each condition has held (0 when it does not). */
  downForS: number;
  lowBreathingForS: number;
  fastBreathingForS: number;
  strangerForS: number;
  stillForS: number;
  inBedForS: number;
  roomForS: number;
  /** Seconds since the person was last upright or moving, and since last in bed (`neverAgoS` if never). */
  lastUprightAgoS: number;
  inBedAgoS: number;
  /** Sensors whose latest report showed a body near the floor. */
  downSensors: string[];
}

/** Stands in for "never" in an age, since JSON has no infinity. */
export const neverAgoS = 1e6;

export const ANOMALY_TYPES = [
  'fall', 'apnea', 'bradypnea', 'tachypnea', 'intrusion', 'stranger',
  'night-out-of-bed', 'immobility', 'in-bed-too-long', 'toilet-timeout', 'no-activity',
  'sensor-offline', 'sensor-abnormal', 'routine-deviation',
] as const;
export type AnomalyType = (typeof ANOMALY_TYPES)[number];

export const SEVERITIES = ['info', 'warning', 'severe', 'critical'] as const;
export type Severity = (typeof SEVERITIES)[number];

export type AnomalyPhase = 'raised' | 'escalated' | 'cleared';

export interface AnomalyEvent {
  /** Stable per anomaly and person, so a client can update a card in place. */
  id: string;
  type: AnomalyType;
  severity: Severity;
  phase: AnomalyPhase;
  /** Seconds since the run started. */
  t: number;
  trackId?: number;
  pos?: Point;
  roomId?: string;
  residentId?: string;
  message: string;
  /** Which sensors, which rule, for how long (F7-07). */
  evidence: string[];
  /** Physical modalities that independently support the finding (F6-13). */
  modalities: string[];
  /** One sentence telling the family what to do now (F7-06); absent once the anomaly clears. */
  advice?: string;
}

export interface FusionFrame {
  t: number;
  tracks: TrackView[];
  anomalies: AnomalyEvent[];
}
