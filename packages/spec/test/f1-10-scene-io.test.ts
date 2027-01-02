// F16-01 / F16-04: Scene JSON import/export, field-level errors and provenance helpers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_SCENE_JSON_CHARS, markUserEdited, oneBedroomScene, parseSceneImport, serializeScene, withProvenance,
} from '@hearth/spec';

test('F16-01 a valid Scene JSON round-trips and reports missing provenance as a warning', () => {
  const scene = oneBedroomScene();
  const parsed = parseSceneImport(serializeScene(scene));
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.deepEqual(parsed.scene, scene);
  assert.equal(parsed.warnings.length, 1);

  const tagged = markUserEdited(scene, ['room.living.polygon', 'constraints.allowDrilling']);
  const parsedTagged = parseSceneImport(serializeScene(tagged));
  assert.equal(parsedTagged.ok, true);
  if (parsedTagged.ok) {
    assert.equal(parsedTagged.warnings.length, 0);
    assert.equal(parsedTagged.scene.provenance['room.living.polygon']?.source, 'user');
    assert.equal(parsedTagged.scene.provenance['constraints.allowDrilling']?.confidence, 1);
  }
  assert.equal(scene.provenance['room.living.polygon'], undefined, 'input scene is not mutated');
});

test('F16-04 provenance merges without dropping existing entries and rejects invalid entries', () => {
  const base = withProvenance(oneBedroomScene(), { 'wall.material': { source: 'user', confidence: 0.8 } });
  const next = withProvenance(base, { 'interference.0': { source: 'image-inference', confidence: 0.4, note: '初稿' } });
  assert.equal(next.provenance['wall.material']?.source, 'user');
  assert.equal(next.provenance['interference.0']?.source, 'image-inference');
  assert.throws(() => withProvenance(base, { bad: { source: 'user', confidence: 2 } }));
});

test('F16-01 invalid JSON and schema errors return field paths instead of throwing', () => {
  const badJson = parseSceneImport('{bad');
  assert.equal(badJson.ok, false);
  if (!badJson.ok) assert.match(badJson.errors[0]!.message, /JSON 解析失败/);

  const missingRooms = { ...oneBedroomScene(), rooms: [] };
  const bad = parseSceneImport(JSON.stringify(missingRooms));
  assert.equal(bad.ok, false);
  if (!bad.ok) {
    assert.ok(bad.errors.some((e) => e.path === 'rooms'), JSON.stringify(bad.errors));
  }

  const badSource = parseSceneImport(JSON.stringify({ ...oneBedroomScene(), provenance: { x: { source: 'guess', confidence: 1 } } }));
  assert.equal(badSource.ok, false);
  if (!badSource.ok) assert.ok(badSource.errors.some((e) => e.path.startsWith('provenance.x.source')));

  assert.equal(parseSceneImport('').ok, false);
  assert.equal(parseSceneImport(' '.repeat(MAX_SCENE_JSON_CHARS + 1)).ok, false);
});

test('F16-04 an unknown key in the constraints is rejected with its path instead of being dropped (WU-276)', () => {
  const scene = oneBedroomScene();
  const unknown = parseSceneImport(JSON.stringify({ ...scene, constraints: { ...scene.constraints, noGoZones: [] } }));
  assert.equal(unknown.ok, false);
  // zod reports an unknown key on the object itself and names the key in the message.
  if (!unknown.ok) assert.ok(unknown.errors.some((e) => e.path === 'constraints' && e.message.includes('noGoZones')), JSON.stringify(unknown.errors));
  assert.equal(parseSceneImport(JSON.stringify(scene)).ok, true, 'the known keys still import');
});
