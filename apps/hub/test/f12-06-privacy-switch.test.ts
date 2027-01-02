// F12-06 privacy switch product entry (WU-279, audit R1-C-02 / K25): with --privacy-switch the hub owns a latching
// switch that a loopback-only owner endpoint toggles, so the HAL has a way into the product beyond the tests.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { demoPlan, demoScene } from '../src/demo.ts';
import { createPrivacySwitch } from '../src/privacySwitch.ts';
import { type Hub } from '../src/server.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';

const scene = demoScene();
const plan = demoPlan(scene);
const TOKEN = 'switch-token';
const headers = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f12-06-switch-'));

const toggle = (hub: Hub, engaged: boolean): Promise<Response> =>
  fetch(`${hub.url}/api/privacy/switch`, { method: 'POST', headers, body: JSON.stringify({ engaged }) });
const setMode = async (hub: Hub, mode: string): Promise<{ status: number; error?: string }> => {
  const response = await fetch(`${hub.url}/api/mode`, { method: 'POST', headers, body: JSON.stringify({ mode }) });
  return { status: response.status, ...(response.status === 200 ? {} : (await response.json()) as { error: string }) };
};
const auditData = (hub: Hub, kind: string): Record<string, unknown>[] =>
  hub.journal.read('audit').filter((line) => line.kind === kind).map((line) => line.data);

test('F12-06 the loopback switch endpoint engages the latch, locks resume and releases back to the prior mode', async () => {
  const hub = await createHub({
    scene, plan, dataDir: freshDir(), token: TOKEN, port: 0, clock: false, privacySwitch: createPrivacySwitch(), purgeEveryMs: 0,
  });
  try {
    assert.equal((await setMode(hub, 'night')).status, 200);

    const engaged = await toggle(hub, true);
    assert.equal(engaged.status, 200, `拨动开关被拒：${engaged.status === 200 ? '' : await engaged.text()}`);
    assert.deepEqual(await engaged.json(), { ok: true, engaged: true, mode: 'privacy' });
    assert.equal(hub.driver.mode, 'privacy');
    assert.equal(auditData(hub, 'privacy.paused').at(-1)?.via, 'switch', '审计写明是物理开关');

    // A latched switch refuses to resume through the ordinary mode switch, exactly like a pressed button.
    const locked = await setMode(hub, 'care');
    assert.equal(locked.status, 409);
    assert.equal(locked.error, 'privacy_locked');

    const released = await toggle(hub, false);
    assert.equal(released.status, 200);
    assert.deepEqual(await released.json(), { ok: true, engaged: false, mode: 'night' });
    assert.equal(hub.driver.mode, 'night', '解除开关后回到拨动前的模式');
    assert.equal(auditData(hub, 'privacy.resumed').at(-1)?.via, 'switch');
  } finally {
    await hub.close();
  }
});

test('F12-06 the switch endpoint exists only where a switch is configured', async () => {
  const plain = await createHub({ scene, plan, dataDir: freshDir(), token: TOKEN, port: 0, clock: false, purgeEveryMs: 0 });
  try {
    const response = await toggle(plain, true);
    assert.equal(response.status, 404);
    assert.equal(((await response.json()) as { error: string }).error, 'no_privacy_switch');
    assert.equal(plain.driver.mode, 'care');
  } finally {
    await plain.close();
  }
});
