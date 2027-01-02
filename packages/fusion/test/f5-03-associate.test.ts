// F5-03 数据关联：匈牙利指派最优；两人交错而过仍是两条轨迹，各归各。
import assert from 'node:assert/strict';
import test from 'node:test';
import { assignRows } from '@hearth/fusion';
import { plan } from '@hearth/planner';
import type { Point } from '@hearth/spec';
import { DRILLS } from '@hearth/spec';
import { confirmed, demoScene, events, play } from './drills.ts';

/** Smallest total cost over every way of pairing rows with distinct columns, leaving the rest alone at `max`. */
const bruteForce = (cost: number[][], max: number): number => {
  let best = Number.POSITIVE_INFINITY;
  const used: boolean[] = new Array(cost[0]?.length ?? 0).fill(false);
  const walk = (i: number, total: number): void => {
    if (total >= best) return;
    if (i === cost.length) {
      best = total;
      return;
    }
    walk(i + 1, total + max);
    cost[i]!.forEach((c, j) => {
      if (used[j]) return;
      used[j] = true;
      walk(i + 1, total + c);
      used[j] = false;
    });
  };
  walk(0, 0);
  return best;
};

test('F5-03 the assignment is the cheapest on hundreds of random cost tables', () => {
  let seed = 12345;
  const next = (): number => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  for (let k = 0; k < 400; k++) {
    const rows = 1 + Math.floor(next() * 5);
    const cols = 1 + Math.floor(next() * 5);
    const cost: number[][] = Array.from({ length: rows }, () => Array.from({ length: cols }, () => (next() < 0.4 ? 9 : +(next() * 9).toFixed(3))));
    const out = assignRows(cost, 9);
    let total = 0;
    out.forEach((j, i) => {
      total += j >= 0 ? cost[i]![j]! : 9;
    });
    const unique = new Set(out.filter((j) => j >= 0)).size === out.filter((j) => j >= 0).length;
    assert.ok(unique, `two rows given one column: ${JSON.stringify(cost)} → ${JSON.stringify(out)}`);
    assert.ok(Math.abs(total - bruteForce(cost, 9)) < 1e-6, `${JSON.stringify(cost)} → ${JSON.stringify(out)} costs ${total}, best ${bruteForce(cost, 9)}`);
  }
});

test('F5-03 a pairing dearer than the maximum is never made', () => {
  assert.deepEqual(assignRows([[0.5]], 9), [0]);
  assert.deepEqual(assignRows([[9.5]], 9), [-1]);
  assert.deepEqual(assignRows([[8, 20], [20, 8]], 9), [0, 1]);
  assert.deepEqual(assignRows([[20, 21], [22, 23]], 9), [-1, -1]);
  assert.deepEqual(assignRows([[0.5], [0.2]], 9), [-1, 0], 'one report goes to the better of two tracks');
  assert.deepEqual(assignRows([], 9), []);
});

const crossing = DRILLS[3]!;

/** For each person, the distance to the track nearest to them: every person is followed by someone. */
const nearestTrack = (tracks: readonly { pos: Point }[], people: readonly { pos: Point }[]): number[] =>
  people.map((p) => Math.min(...tracks.map((x) => Math.hypot(x.pos[0] - p.pos[0], x.pos[1] - p.pos[1]))));

test('F5-03 two people crossing keep two tracks and their ids', () => {
  const scene = demoScene();
  const planned = plan(scene).plan;
  for (const seed of [3, 5, 10]) {
    const steps = play(scene, planned, crossing, seed);
    const idsAt = (t: number): number[] => {
      const s = steps.find((x) => Math.abs(x.t - t) < 0.051);
      return confirmed(s ?? { t, truth: [], detections: [], frame: { t, tracks: [], anomalies: [] } }).map((x) => x.id).sort();
    };
    for (const t of [5, 18, 22, 30, 59]) assert.equal(idsAt(t).length, 2, `seed ${seed}: ${idsAt(t).length} tracks at t=${t}`);
    assert.deepEqual(idsAt(59), idsAt(5), `seed ${seed}: ids switched`);
    for (const t of [8, 26, 45]) {
      const s = steps.find((x) => Math.abs(x.t - t) < 0.051)!;
      const gaps = nearestTrack(confirmed(s), s.truth);
      assert.ok(gaps.every((g) => g < 1.0), `seed ${seed}: at t=${t} people are ${gaps.map((g) => g.toFixed(2)).join(' / ')} m from the nearest track`);
    }
    assert.equal(events(steps, 'raised').length, 0, `seed ${seed}: an alert during an ordinary walk`);
  }
});
