// Data association: pair each report with the track it most likely belongs to (F5-03).

const BLOCKED = 1e9;

/** Column chosen for every row, or −1 when every real option costs more than `maxCost`. */
export function assignRows(cost: readonly (readonly number[])[], maxCost: number): number[] {
  const n = cost.length;
  if (n === 0) return [];
  const cols = Math.max(1, ...cost.map((row) => row.length));
  // Real columns are padded to a square block, then each row gets one "stay unassigned" column.
  const real = Math.max(n, cols);
  const total = real + n;
  const price = (i: number, j: number): number => {
    if (j >= real) return maxCost;
    if (j >= (cost[i]?.length ?? 0)) return BLOCKED;
    return cost[i]?.[j] ?? BLOCKED;
  };

  // Hungarian method with potentials (Kuhn–Munkres), rows n ≤ columns total.
  const u = new Float64Array(n + 1);
  const v = new Float64Array(total + 1);
  const match = new Int32Array(total + 1);
  const from = new Int32Array(total + 1);
  for (let i = 1; i <= n; i++) {
    match[0] = i;
    let j0 = 0;
    const least = new Float64Array(total + 1).fill(Number.POSITIVE_INFINITY);
    const used = new Uint8Array(total + 1);
    do {
      used[j0] = 1;
      const i0 = match[j0] ?? 0;
      let delta = Number.POSITIVE_INFINITY;
      let j1 = 0;
      for (let j = 1; j <= total; j++) {
        if (used[j]) continue;
        const candidate = price(i0 - 1, j - 1) - (u[i0] ?? 0) - (v[j] ?? 0);
        if (candidate < (least[j] ?? Number.POSITIVE_INFINITY)) {
          least[j] = candidate;
          from[j] = j0;
        }
        if ((least[j] ?? Number.POSITIVE_INFINITY) < delta) {
          delta = least[j] ?? Number.POSITIVE_INFINITY;
          j1 = j;
        }
      }
      if (!Number.isFinite(delta)) break;
      for (let j = 0; j <= total; j++) {
        if (used[j]) {
          u[match[j] ?? 0] = (u[match[j] ?? 0] ?? 0) + delta;
          v[j] = (v[j] ?? 0) - delta;
        } else if (j > 0) {
          least[j] = (least[j] ?? 0) - delta;
        }
      }
      j0 = j1;
    } while ((match[j0] ?? 0) !== 0);
    do {
      const j1 = from[j0] ?? 0;
      match[j0] = match[j1] ?? 0;
      j0 = j1;
    } while (j0 !== 0);
  }

  const out: number[] = new Array<number>(n).fill(-1);
  for (let j = 1; j <= real; j++) {
    const row = match[j] ?? 0;
    if (row > 0 && j - 1 < (cost[row - 1]?.length ?? 0)) out[row - 1] = j - 1;
  }
  return out;
}
