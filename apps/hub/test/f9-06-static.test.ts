// F9-06 one process is the whole product: the hub serves the built page next to its API and stream.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { demoPlan, demoScene } from '../src/demo.ts';
import { type Hub } from '../src/server.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';

let hub: Hub;
const shell = '<!doctype html><html lang="zh-CN"><title>安巢</title><script type="module" src="/assets/index-abc123.js"></script></html>';

before(async () => {
  const root = mkdtempSync(join(tmpdir(), 'hearth-web-'));
  writeFileSync(join(root, 'index.html'), shell);
  writeFileSync(join(root, 'manifest.webmanifest'), '{"name":"安巢"}');
  writeFileSync(join(root, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  mkdirSync(join(root, 'assets'));
  writeFileSync(join(root, 'assets', 'index-abc123.js'), 'console.log("安巢")');
  // A file next to the build that must never be handed out.
  writeFileSync(join(root, '..', 'hearth-web-secret.txt'), 'not yours');
  const dataDir = mkdtempSync(join(tmpdir(), 'hearth-hub-'));
  hub = await createHub({ scene: demoScene(), plan: demoPlan(demoScene()), dataDir, token: undefined, port: 0, clock: false, webDir: root });
});

after(async () => {
  await hub.close();
});

test('F9-06 the page, its assets and its manifest come from the hub, hashed assets kept for good', async () => {
  const page = await fetch(`${hub.url}/`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type') ?? '', /text\/html/);
  assert.equal(page.headers.get('cache-control'), 'no-cache', 'the page itself is always asked for anew');
  assert.ok((await page.text()).includes('安巢'));

  const script = await fetch(`${hub.url}/assets/index-abc123.js`);
  assert.equal(script.status, 200);
  assert.match(script.headers.get('content-type') ?? '', /text\/javascript/);
  assert.match(script.headers.get('cache-control') ?? '', /immutable/);

  const manifest = await fetch(`${hub.url}/manifest.webmanifest`);
  assert.match(manifest.headers.get('content-type') ?? '', /manifest\+json/);
  assert.equal(await fetch(`${hub.url}/icon.svg`).then((r) => r.status), 200);
});

test('F9-06 a path the page routes itself is answered with the page, so that reloading deep in the app works', async () => {
  for (const path of ['/planner', '/alerts/fall:1', '/assets/gone-since-the-last-build.js']) {
    const answer = await fetch(`${hub.url}${path}`);
    assert.equal(answer.status, 200, path);
    assert.ok((await answer.text()).includes('安巢'), path);
  }
});

test('F8-04 nothing outside the build is served, and the API is still the API', async () => {
  const escape = await fetch(`${hub.url}/..%2Fhearth-web-secret.txt`);
  assert.equal(escape.status, 200, 'answered with the page rather than an error that says what exists');
  assert.ok((await escape.text()).includes('<!doctype html>'), 'the shell, not the file');
  assert.equal((await fetch(`${hub.url}/api/health`)).status, 200, 'the API is not shadowed by static files');
});
