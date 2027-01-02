// F4-01 统一设备接口：仿真驱动按固定步长出帧、可启停、随演练切换模式，接口与真实驱动一致。
import assert from 'node:assert/strict';
import test from 'node:test';
import { createDriver } from '../src/driver.ts';
import { demoPlan, demoScene } from '../src/demo.ts';

const scene = demoScene();
const plan = demoPlan(scene);

test('F4-01 nothing steps while no drill is running, and an unknown drill is refused', () => {
  const driver = createDriver(scene, plan);
  assert.equal(driver.step(), undefined);
  assert.equal(driver.drill, undefined);
  assert.equal(driver.start('no-such-drill'), false);
  assert.equal(driver.step(), undefined);
});

test('F4-01 a drill advances a tenth of a second per step and sets the mode its script calls for', () => {
  const driver = createDriver(scene, plan);
  assert.equal(driver.start('fall-living-room', 3), true);
  assert.equal(driver.mode, 'care');
  assert.deepEqual(driver.drill, { id: 'fall-living-room', seed: 3, elapsedS: 0 });
  const first = driver.step();
  const tenth = driver.step();
  assert.ok(first && tenth);
  assert.ok(Math.abs(first.t - 0.1) < 1e-9 && Math.abs(tenth.t - 0.2) < 1e-9);
  assert.ok(Array.isArray(first.frame.tracks) && Array.isArray(first.frame.anomalies));

  assert.equal(driver.start('intrusion-while-away'), true);
  assert.equal(driver.mode, 'away');
  driver.setMode('night');
  assert.equal(driver.mode, 'night');
});

test('F4-01 stopping clears the drill and the engine, so the next drill starts from nobody', () => {
  const driver = createDriver(scene, plan);
  driver.start('fall-living-room', 1);
  let last = driver.step();
  for (let i = 0; i < 150; i++) last = driver.step();
  assert.ok(last && last.frame.tracks.length >= 1, 'someone is tracked 15 s in');
  driver.stop();
  assert.equal(driver.drill, undefined);
  assert.equal(driver.step(), undefined);
  driver.start('fall-living-room', 1);
  const fresh = driver.step();
  assert.ok(fresh);
  assert.equal(fresh.t, 0.1);
  const first = fresh.frame.tracks[0];
  assert.ok(first !== undefined && first.ageS < 0.2 && fresh.frame.tracks.length === 1, 'one brand-new track');
});

test('F4-01 a looping drill starts over without yesterday\'s tracks meeting today\'s people', () => {
  const driver = createDriver(scene, plan);
  driver.start('two-people-crossing', 5);
  const established = (step: ReturnType<typeof driver.step>): number => step?.frame.tracks.filter((x) => x.state === 'confirmed').length ?? -1;
  let most = 0;
  const afterWrap: number[] = [];
  for (let steps = 0; steps < 620; steps++) {
    const step = driver.step();
    if (!step) break;
    const count = established(step);
    if (steps < 600) most = Math.max(most, count);
    else afterWrap.push(count);
  }
  assert.equal(most, 2, 'two people tracked');
  assert.deepEqual(afterWrap.slice(-10), [2, 2, 2, 2, 2, 2, 2, 2, 2, 2], 'a second after starting over, the same two and nobody else');
});
