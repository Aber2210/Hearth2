// F3-07 runtime suggestion map geometry (WU-139): the read-only adaptation API includes room polygons,
// scene size and entries matching the driver scene alongside zones/advisories.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { RuntimeAdaptationResponseSchema } from '@hearth/protocol';
import type { AccountConfig } from '../src/auth.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';

const ACCOUNTS: AccountConfig[] = [
  { id: 'owner', role: 'owner', token: 'owner-token' },
];

test('F3-07 runtime adaptation API includes the floor-plan map for suggestion overlays (WU-139)', async () => {
  const scene = demoScene();
  const plan = demoPlan(scene);
  const dataDir = mkdtempSync(join(tmpdir(), 'hearth-f3-07-map-'));
  const hub = await createHub({ scene, plan, dataDir, port: 0, clock: false, accounts: ACCOUNTS });
  try {
    const unauth = await fetch(`${hub.url}/api/runtime/adaptation`);
    assert.equal(unauth.status, 401);
    const response = await fetch(`${hub.url}/api/runtime/adaptation`, {
      headers: { authorization: 'Bearer owner-token' },
    });
    assert.equal(response.status, 200);
    const parsed = RuntimeAdaptationResponseSchema.parse(await response.json());
    assert.ok(parsed.map, 'runtime response carries the optional floor-plan map');
    assert.deepEqual(parsed.map, hub.driver.runtimeMap());
    assert.deepEqual(parsed.map.size, scene.size);
    assert.deepEqual(parsed.map.entries, scene.entries);
    assert.deepEqual(parsed.map.rooms, scene.rooms.map((room) => ({
      id: room.id, name: room.name, polygon: room.polygon,
    })));
    assert.equal(parsed.map.rooms.length, parsed.zones.length, 'each room corresponds to a runtime zone');
    const legacy = RuntimeAdaptationResponseSchema.parse({ at: parsed.at, zones: parsed.zones, advisories: parsed.advisories });
    assert.equal(legacy.map, undefined, 'responses without the map still parse for older hubs');
  } finally {
    await hub.close();
  }
});
