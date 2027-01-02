// Breathing and heart rate of one person, estimated from a stream of noisy readings (F6-01, F6-02).

export interface VitalSample {
  t: number;
  rrBpm: number;
  hrBpm?: number;
  quality: number;
}

export interface Vitals {
  samples: VitalSample[];
  rrBpm?: number;
  hrBpm?: number;
  /** 0 when there is nothing to go on; otherwise the best reading quality in the window. */
  quality: number;
}

export function createVitals(): Vitals {
  return { samples: [], quality: 0 };
}

/** Add a reading and forget those older than `windowS` seconds. */
export function pushVital(v: Vitals, sample: VitalSample, windowS: number): void {
  v.samples.push(sample);
  const cutoff = sample.t - windowS;
  while (v.samples.length > 0 && (v.samples[0]?.t ?? 0) < cutoff) v.samples.shift();
}

/** Refresh the estimates: a quality-weighted mean over the window, absent when the readings are too poor. */
export function summariseVitals(v: Vitals, minSamples: number): void {
  let weight = 0;
  let rr = 0;
  let hr = 0;
  let hrWeight = 0;
  let best = 0;
  for (const s of v.samples) {
    if (s.quality <= 0) continue;
    weight += s.quality;
    rr += s.quality * s.rrBpm;
    if (s.hrBpm !== undefined) {
      hrWeight += s.quality;
      hr += s.quality * s.hrBpm;
    }
    best = Math.max(best, s.quality);
  }
  v.quality = best;
  if (weight <= 0 || v.samples.length < minSamples) {
    v.rrBpm = undefined;
    v.hrBpm = undefined;
    return;
  }
  v.rrBpm = rr / weight;
  v.hrBpm = hrWeight > 0 ? hr / hrWeight : undefined;
}
