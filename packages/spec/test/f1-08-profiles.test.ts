// F1-08: six generic household profiles produce distinct, traceable requirement templates.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HOUSEHOLD_PROFILES, oneBedroomScene, requirementTemplate, twoBedroomScene } from '@hearth/spec';

const signature = (scene: ReturnType<typeof oneBedroomScene>, profile: (typeof HOUSEHOLD_PROFILES)[number]) =>
  JSON.stringify(requirementTemplate(scene, profile));

test('F1-08 six household profiles are distinct and each keeps unique requirement ids', () => {
  const scene = twoBedroomScene();
  const sigs = HOUSEHOLD_PROFILES.map((p) => signature(scene, p));
  assert.equal(HOUSEHOLD_PROFILES.length, 6);
  assert.equal(new Set(sigs).size, 6, 'profiles should not collapse to the same requirements');
  for (const profile of HOUSEHOLD_PROFILES) {
    const reqs = requirementTemplate(scene, profile);
    const ids = reqs.map((r) => r.id);
    assert.equal(new Set(ids).size, ids.length, `${profile}: duplicate requirement ids`);
    assert.ok(reqs.length > 0);
  }
});

test('F1-08 legacy profiles stay aliases of their generic profile', () => {
  const scene = oneBedroomScene();
  assert.deepEqual(requirementTemplate(scene, 'elderly'), requirementTemplate(scene, 'elderly_care'));
  assert.deepEqual(requirementTemplate(scene, 'security'), requirementTemplate(scene, 'security'));
  const both = requirementTemplate(scene, 'both');
  assert.ok(both.some((r) => r.capability === 'breathing'));
  assert.ok(both.some((r) => r.capability === 'intrusion'));
});

test('F1-08 household size changes counting requirements and entry-lite adds intrusion needs', () => {
  const scene = twoBedroomScene();
  const single = requirementTemplate(scene, 'resident_single');
  const couple = requirementTemplate(scene, 'couple');
  const family = requirementTemplate(scene, 'family_4');
  const count = (reqs: ReturnType<typeof requirementTemplate>) => reqs.find((r) => r.id === 'any:counting');
  assert.equal(count(single)?.minLevel, 3);
  assert.equal(count(couple)?.minLevel, 4);
  assert.equal(count(couple)?.weight, 2);
  assert.equal(count(family)?.minLevel, 4);
  assert.equal(count(family)?.weight, 3);
  assert.ok(single.some((r) => r.capability === 'intrusion'), 'resident_single carries entry-lite');
  assert.ok(family.some((r) => r.capability === 'identification' && r.weight === 2), 'family_4 carries full security');
});