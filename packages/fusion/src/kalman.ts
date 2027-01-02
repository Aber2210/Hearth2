// A constant-velocity Kalman filter in the floor plane: smooth trajectories from noisy positions (F5-02).

/** How sharply a person's velocity can change, in m/s² per √s. Low on purpose: smooth beats twitchy (F5-02). */
const ACCEL_NOISE = 1.2;
/** Uncertainty stops growing here while nobody reports. Under white acceleration it grows with time squared,
 * and a track out of view for three seconds would become a cloud several metres wide that any stray report,
 * however far, could claim. A person is at most a short walk from where they were last placed. */
const COAST_SIGMA_M = 1.5;
const COAST_VAR = COAST_SIGMA_M * COAST_SIGMA_M;

export interface Kalman {
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Covariance, row-major 4×4 over (x, y, vx, vy). */
  p: Float64Array;
}

export function createKalman(x: number, y: number, sigma: number): Kalman {
  const p = new Float64Array(16);
  p[0] = sigma * sigma;
  p[5] = sigma * sigma;
  // Velocity starts unknown within about ±1 m/s.
  p[10] = 1;
  p[15] = 1;
  return { x, y, vx: 0, vy: 0, p };
}

/** Move the estimate forward by `dt` seconds and widen its uncertainty. */
export function predict(k: Kalman, dt: number): void {
  const p = k.p;
  const m = (i: number): number => p[i] ?? 0;
  const d = dt;
  k.x += k.vx * d;
  k.y += k.vy * d;

  // P = F P Fᵀ for F = [[1,0,d,0],[0,1,0,d],[0,0,1,0],[0,0,0,1]]. F P shifts each covariance by d times its
  // velocity row; multiplying by Fᵀ on the right does the same for the columns.
  const a = [
    m(0) + d * m(8), m(1) + d * m(9), m(2) + d * m(10), m(3) + d * m(11),
    m(4) + d * m(12), m(5) + d * m(13), m(6) + d * m(14), m(7) + d * m(15),
    m(8), m(9), m(10), m(11),
    m(12), m(13), m(14), m(15),
  ];
  for (let i = 0; i < 4; i++) {
    const r = i * 4;
    p[r] = (a[r] ?? 0) + d * (a[r + 2] ?? 0);
    p[r + 1] = (a[r + 1] ?? 0) + d * (a[r + 3] ?? 0);
    p[r + 2] = a[r + 2] ?? 0;
    p[r + 3] = a[r + 3] ?? 0;
  }

  // Process noise of a white-acceleration model.
  const q = ACCEL_NOISE * ACCEL_NOISE;
  const d2 = d * d;
  const d3 = d2 * d;
  const d4 = d2 * d2;
  p[0] = (p[0] ?? 0) + (q * d4) / 4;
  p[5] = (p[5] ?? 0) + (q * d4) / 4;
  p[2] = (p[2] ?? 0) + (q * d3) / 2;
  p[8] = (p[8] ?? 0) + (q * d3) / 2;
  p[7] = (p[7] ?? 0) + (q * d3) / 2;
  p[13] = (p[13] ?? 0) + (q * d3) / 2;
  p[10] = (p[10] ?? 0) + q * d2;
  p[15] = (p[15] ?? 0) + q * d2;

  // Shrinking the whole matrix keeps it consistent; clipping single entries would not.
  const widest = Math.max(p[0] ?? 0, p[5] ?? 0);
  if (widest > COAST_VAR) {
    const shrink = COAST_VAR / widest;
    for (let i = 0; i < 16; i++) p[i] = (p[i] ?? 0) * shrink;
  }
}

/** Fold in a position report whose noise has standard deviation `sigma` metres. */
export function update(k: Kalman, zx: number, zy: number, sigma: number): void {
  const p = k.p;
  const r = sigma * sigma;
  // S = H P Hᵀ + R for H = [[1,0,0,0],[0,1,0,0]].
  const s00 = (p[0] ?? 0) + r;
  const s01 = p[1] ?? 0;
  const s10 = p[4] ?? 0;
  const s11 = (p[5] ?? 0) + r;
  const det = s00 * s11 - s01 * s10;
  if (det <= 1e-12) return;
  const i00 = s11 / det;
  const i01 = -s01 / det;
  const i10 = -s10 / det;
  const i11 = s00 / det;
  const row = (i: number) => i * 4;
  // K = P Hᵀ S⁻¹, where P Hᵀ is the first two columns of P.
  const gain = new Float64Array(8);
  for (let i = 0; i < 4; i++) {
    const c0 = p[row(i)] ?? 0;
    const c1 = p[row(i) + 1] ?? 0;
    gain[i * 2] = c0 * i00 + c1 * i10;
    gain[i * 2 + 1] = c0 * i01 + c1 * i11;
  }
  const yx = zx - k.x;
  const yy = zy - k.y;
  k.x += (gain[0] ?? 0) * yx + (gain[1] ?? 0) * yy;
  k.y += (gain[2] ?? 0) * yx + (gain[3] ?? 0) * yy;
  k.vx += (gain[4] ?? 0) * yx + (gain[5] ?? 0) * yy;
  k.vy += (gain[6] ?? 0) * yx + (gain[7] ?? 0) * yy;
  // P = (I − K H) P.
  const r0 = [p[0] ?? 0, p[1] ?? 0, p[2] ?? 0, p[3] ?? 0];
  const r1 = [p[4] ?? 0, p[5] ?? 0, p[6] ?? 0, p[7] ?? 0];
  for (let i = 0; i < 4; i++) {
    const k0 = gain[i * 2] ?? 0;
    const k1 = gain[i * 2 + 1] ?? 0;
    for (let j = 0; j < 4; j++) {
      p[row(i) + j] = (p[row(i) + j] ?? 0) - k0 * (r0[j] ?? 0) - k1 * (r1[j] ?? 0);
    }
  }
}

/** Current 1σ position uncertainty in metres. */
export function positionSigma(k: Kalman): number {
  return Math.sqrt(Math.max(1e-6, Math.min(k.p[0] ?? 1, k.p[5] ?? 1)));
}
