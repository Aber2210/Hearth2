// F3-07 runtime adaptation wiring in the hub driver: each step carries zone-quality advisories, privacy mutes them.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createDriver } from '../src/driver.ts';
import { demoPlan, demoScene } from '../src/demo.ts';

const scene = demoScene();
const plan = demoPlan(scene);

test('F3-07 the driver exposes per-step advisories and raises none while privacy-paused', () => {
  const driver = createDriver(scene, plan);
  assert.equal(driver.start('fall-living-room', 1), true);
  const first = driver.step();
  assert.ok(first);
  assert.ok(Array.isArray(first.advisories));
  assert.equal(first.advisories.length, 0, 'a short drill is far below the default baseline windows');
  for (let i = 0; i < 20; i++) {
    const next = driver.step();
    assert.ok(next && Array.isArray(next.advisories));
  }
  driver.setMode('privacy');
  const paused = driver.step();
  assert.ok(paused && Array.isArray(paused.advisories) && paused.advisories.length === 0);
  driver.stop();
  assert.equal(driver.step(), undefined);
});
