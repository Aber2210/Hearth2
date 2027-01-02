// F13-01 watchdog: event-loop lag and starved clock ticks trigger one bounded recovery per stall episode.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { demoPlan, demoScene } from '../src/demo.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';
import { createWatchdog, type WatchdogStall } from '../src/watchdog.ts';

test('F13-01 watchdog detects event-loop lag and starved ticks, recovers once per episode and stops cleanly', () => {
  let now = 0;
  let scheduled: (() => void) | undefined;
  let cancelled = false;
  const stalls: WatchdogStall[] = [];
  const watchdog = createWatchdog({
    stallMs: 100,
    checkEveryMs: 25,
    watchTicks: true,
    now: () => now,
    schedule: (fn) => {
      scheduled = fn;
      return () => {
        cancelled = true;
      };
    },
    onStall: (stall) => stalls.push(stall),
  });
  const check = (): void => {
    assert.ok(scheduled);
    scheduled();
  };

  for (let i = 0; i < 4; i++) {
    now += 25;
    watchdog.beat();
    check();
  }
  assert.equal(stalls.length, 0);
  assert.equal(watchdog.snapshot().checks, 4);
  assert.equal(watchdog.snapshot().lagMs, 0);

  // A 150 ms gap on a 25 ms schedule: lag is 125 ms > 100 ms.
  now += 150;
  watchdog.beat();
  check();
  assert.equal(stalls.length, 1);
  assert.equal(stalls[0]?.reason, 'event_loop_lag');
  assert.equal(stalls[0]?.elapsedMs, 125);
  let snap = watchdog.snapshot();
  assert.equal(snap.stalled, true);
  assert.equal(snap.recoveries, 1);
  assert.equal(snap.lastStallReason, 'event_loop_lag');
  assert.equal(snap.maxLagMs, 125);

  // An on-time check clears the episode without firing recovery again.
  now += 25;
  watchdog.beat();
  check();
  assert.equal(stalls.length, 1);
  assert.equal(watchdog.snapshot().stalled, false);

  // No beat while checks stay on time: tick age 100 ms is not a stall yet, 125 ms is.
  for (let i = 0; i < 4; i++) {
    now += 25;
    check();
  }
  assert.equal(stalls.length, 1);
  now += 25;
  check();
  assert.equal(stalls.length, 2);
  assert.equal(stalls[1]?.reason, 'tick_stalled');
  assert.equal(stalls[1]?.elapsedMs, 125);
  assert.equal(stalls[1]?.tickAgeMs, 125);

  now += 25;
  watchdog.beat();
  check();
  assert.equal(watchdog.snapshot().stalled, false);
  const checks = watchdog.snapshot().checks;
  watchdog.stop();
  assert.equal(cancelled, true);
  now += 25;
  check();
  assert.equal(watchdog.snapshot().checks, checks, 'no checks after stop');
});

test('F13-01 hub watchdog stops an active drill and audits recovery after an event-loop stall', async () => {
  const scene = demoScene();
  const plan = demoPlan(scene);
  const dataDir = mkdtempSync(join(tmpdir(), 'hearth-f13-01-'));
  const hub = await createHub({
    scene, plan, dataDir, token: 'watch-token', port: 0, clock: false, purgeEveryMs: 0,
    notifications: { tickMs: 0 },
    watchdog: { stallMs: 50, checkEveryMs: 10 },
  });
  try {
    // Let any startup jitter settle so the deliberate block below is the stall under test.
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(hub.startDrill('fall-living-room', 1), true);
    hub.tick(40);
    const end = Date.now() + 150;
    while (Date.now() < end) {
      // Deliberately block the event loop past the watchdog threshold.
    }
    let recovered = hub.journal.read('audit').find((line) => line.kind === 'ops.watchdog_recovered' && line.data.action === 'stopped_drill') ?? undefined;
    const deadline = Date.now() + 3000;
    while (recovered === undefined && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      recovered = hub.journal.read('audit').find((line) => line.kind === 'ops.watchdog_recovered' && line.data.action === 'stopped_drill') ?? undefined;
    }
    assert.ok(recovered, 'watchdog recovered the drill after the event-loop stall');
    assert.equal(recovered.data.reason, 'event_loop_lag');
    assert.equal(hub.driver.drill, undefined);
    assert.equal(hub.replay.runId, undefined);

    const response = await fetch(`${hub.url}/api/ops/diagnostics`, { headers: { authorization: 'Bearer watch-token' } });
    assert.equal(response.status, 200);
    const body = await response.json() as { metrics: { watchdog: { enabled: boolean; recoveries: number } | null } };
    assert.ok(body.metrics.watchdog);
    assert.equal(body.metrics.watchdog.enabled, true);
    assert.ok(body.metrics.watchdog.recoveries >= 1);
  } finally {
    await hub.close();
  }
});
