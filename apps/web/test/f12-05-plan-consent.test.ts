// F12-05 知情同意（WU-279，审计 R1-C-05）：离线页采用含需知情同意传感器的方案前，要用户确认已取得同意。
import assert from 'node:assert/strict';
import test from 'node:test';
import { consentConfirmed, sensitiveTechsOf } from '../src/lib/planConsent.ts';

test('F12-05 a plan with sensors that need consent is adopted only after the user confirms', () => {
  // A passive infrared sensor and a thermal camera neither intrude nor hide: nothing to ask.
  const plain = { placements: [{ techId: 'pir' }, { techId: 'thermal-ir' }] };
  assert.deepEqual(sensitiveTechsOf(plain), []);
  const unasked: string[] = [];
  assert.equal(consentConfirmed(plain, (message) => { unasked.push(message); return false; }), true, '无需同意的方案不问');
  assert.equal(unasked.length, 0);

  // An RGB camera intrudes (5): it is named in the question, and a "no" stops the adoption.
  const camera = { placements: [{ techId: 'pir' }, { techId: 'rgb-camera' }] };
  const sensitive = sensitiveTechsOf(camera);
  assert.deepEqual(sensitive.map((tech) => tech.id), ['rgb-camera']);
  assert.equal(sensitive[0]?.intrusion, 5);
  assert.equal(sensitive[0]?.covertness, 1, 'a camera does not hide: it is the intrusion that needs consent');
  const prompt: string[] = [];
  assert.equal(consentConfirmed(camera, (message) => { prompt.push(message); return false; }), false);
  assert.equal(consentConfirmed(camera, (message) => { prompt.push(message); return true; }), true);
  assert.equal(prompt.length, 2);
  assert.ok(prompt[0]?.includes(sensitive[0]?.name ?? ''), `提示要点名需要同意的技术：${prompt[0]}`);
  assert.ok(prompt[0]?.includes('同意'), prompt[0]);
});

test('F12-05 a technology the catalog does not know fails closed: it counts as needing consent', () => {
  const odd = { placements: [{ techId: 'pir' }, { techId: 'mystery-sensor' }] };
  assert.deepEqual(sensitiveTechsOf(odd).map((tech) => tech.id), ['mystery-sensor']);
  assert.equal(consentConfirmed(odd, () => false), false);
});
