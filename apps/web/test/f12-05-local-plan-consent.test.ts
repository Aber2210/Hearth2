// F12-05 / D8 / R1-C-05 (WU-285, ADR-035): offline adoption confirmation gate + persistent local consent ledger.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  LOCAL_PLAN_CONSENT_KEY, LOCAL_PLAN_CONSENT_LIMIT, activeLocalPlanConsents, offlineAdoptionGate,
  readLocalPlanConsents, recordLocalPlanConsent, revokeLocalPlanConsent, type KeyValueStorage,
} from '../src/lib/localPlanConsent.ts';
import { canAdoptWithConfirmation } from '../src/lib/planConsent.ts';

const memoryStorage = (): KeyValueStorage & { map: Map<string, string> } => {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => { map.set(k, String(v)); },
  };
};

const scene = { id: 'demo-home', name: '演示户型' };
const plain = { sceneId: scene.id, seed: 1, placements: [{ techId: 'pir' }, { techId: 'thermal-ir' }] };
const camera = { sceneId: scene.id, seed: 2, placements: [{ techId: 'pir' }, { techId: 'rgb-camera' }] };

test('F12-05 offlineAdoptionGate requires explicit panel confirmation for sensitive plans and never window.confirm', () => {
  const storage = memoryStorage();
  assert.equal(canAdoptWithConfirmation(camera, undefined), false);
  assert.equal(canAdoptWithConfirmation(camera, false), false);
  assert.equal(canAdoptWithConfirmation(camera, true), true);

  const unconfirmed = offlineAdoptionGate(scene, camera, undefined, '2027-01-02T00:00:00.000Z', storage);
  assert.equal(unconfirmed.ok, false);
  assert.ok(unconfirmed.notice?.includes('知情同意'));
  assert.equal(readLocalPlanConsents(storage).length, 0, '未确认时不写任何同意台账也不采用');

  const confirmedFalse = offlineAdoptionGate(scene, camera, false, '2027-01-02T00:00:00.000Z', storage);
  assert.equal(confirmedFalse.ok, false);

  const ok = offlineAdoptionGate(scene, camera, true, '2027-01-02T00:00:00.000Z', storage);
  assert.equal(ok.ok, true);
  assert.ok(ok.notice?.includes('已记录本机知情同意'));
  const records = readLocalPlanConsents(storage);
  assert.equal(records.length, 1);
  assert.deepEqual(records[0]?.techIds, ['rgb-camera']);
  assert.equal(records[0]?.sceneId, scene.id);
  assert.equal(records[0]?.planSeed, 2);

  // Plans without sensitive sensors adopt without needing confirmation or a consent record.
  const plainOk = offlineAdoptionGate(scene, plain, undefined, '2027-01-02T00:00:00.000Z', storage);
  assert.equal(plainOk.ok, true);
  assert.equal(readLocalPlanConsents(storage).length, 1, '无敏感传感器方案不新增台账记录');
});

test('F12-05 local plan consent ledger survives reload, revokes without erasing history, and fails closed on write error', () => {
  const storage = memoryStorage();
  const r1 = recordLocalPlanConsent(storage, {
    sceneId: scene.id, planSeed: 1, planSummary: '3 个点位', techIds: ['rgb-camera', 'rgb-camera'],
    grantedAt: '2027-01-02T00:00:00.000Z', grantedBy: '本机面板确认',
  });
  assert.deepEqual(r1.techIds, ['rgb-camera'], '技术列表去重');

  // Simulate page reload: fresh read from raw persisted string.
  assert.equal(readLocalPlanConsents(storage).length, 1);
  assert.ok((storage.getItem(LOCAL_PLAN_CONSENT_KEY) ?? '').includes('rgb-camera'));

  const revoked = revokeLocalPlanConsent(storage, r1.id, '2027-01-02T01:00:00.000Z');
  assert.equal(revoked?.revokedAt, '2027-01-02T01:00:00.000Z');
  assert.equal(activeLocalPlanConsents(readLocalPlanConsents(storage)).length, 0);
  assert.equal(readLocalPlanConsents(storage).length, 1, '撤销保留历史台账行');
  assert.equal(revokeLocalPlanConsent(storage, 'lpc-404', '2027-01-02T02:00:00.000Z'), undefined);

  // Storage write failure (quota / private mode) makes gate return ok:false instead of adopting.
  const failing: KeyValueStorage = {
    getItem: () => null,
    setItem: () => { throw new Error('QuotaExceededError'); },
  };
  const gate = offlineAdoptionGate(scene, camera, true, '2027-01-02T00:00:00.000Z', failing);
  assert.equal(gate.ok, false);
  assert.ok(gate.notice?.includes('知情同意台账写入失败'));
  assert.equal(offlineAdoptionGate(scene, camera, true, '2027-01-02T00:00:00.000Z', undefined).ok, false);

  // Corrupted JSON recovers to empty list instead of crashing; capacity bound is enforced.
  storage.setItem(LOCAL_PLAN_CONSENT_KEY, '{broken json');
  assert.deepEqual(readLocalPlanConsents(storage), []);
  for (let i = 0; i < LOCAL_PLAN_CONSENT_LIMIT + 5; i += 1) {
    recordLocalPlanConsent(storage, {
      sceneId: scene.id, planSeed: i, planSummary: `p${i}`, techIds: ['rgb-camera'],
      grantedAt: '2027-01-02T00:00:00.000Z', grantedBy: 't',
    });
  }
  const bounded = readLocalPlanConsents(storage);
  assert.equal(bounded.length, LOCAL_PLAN_CONSENT_LIMIT, '台账最多保留最近 100 条');
  assert.equal(new Set(bounded.map((r) => r.id)).size, LOCAL_PLAN_CONSENT_LIMIT, '记录 id 不重复');
});
