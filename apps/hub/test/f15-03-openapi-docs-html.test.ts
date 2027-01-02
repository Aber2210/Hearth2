// F15-03 OpenAPI HTML docs viewer (WU-196): a dependency-free server-rendered page from the same route
// catalog as /api/openapi.json, served to every authenticated role with no audit and no client scripts.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { AccountConfig } from '../src/auth.ts';
import { renderOpenApiHtml } from '../src/apiDocsHtml.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import { API_ROUTE_DOCS, OPENAPI_API_VERSION, OPENAPI_TITLE, OPENAPI_VERSION } from '../src/openApi.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';

const scene = demoScene();
const plan = demoPlan(scene);
const ACCOUNTS: AccountConfig[] = [
  { id: 'owner', role: 'owner', token: 'owner-token' },
  { id: 'caregiver', role: 'caregiver', token: 'care-token' },
  { id: 'guest', role: 'guest', token: 'guest-token' },
];

test('F15-03 HTML docs page renders every catalog route without scripts (WU-196)', () => {
  const html = renderOpenApiHtml();
  assert.ok(html.startsWith('<!doctype html>'));
  assert.ok(html.includes('<html lang="zh-CN">'));
  assert.ok(html.includes(OPENAPI_TITLE));
  assert.ok(html.includes(`OpenAPI ${OPENAPI_VERSION}`));
  assert.ok(html.includes(`API ${OPENAPI_API_VERSION}`));
  assert.ok(html.includes(`共 ${API_ROUTE_DOCS.length} 条路由`));
  assert.ok(html.includes('<style>'));
  assert.equal(html.includes('<script'), false, 'no client scripts');
  assert.equal((html.match(/<tr id="/g) ?? []).length, API_ROUTE_DOCS.length, 'one row per catalog operation');
  assert.equal((html.match(/<section id="tag-/g) ?? []).length, new Set(API_ROUTE_DOCS.map((route) => route.tag)).size);

  assert.ok(html.includes('<code>/api/docs</code>'));
  assert.ok(html.includes('<code>/api/openapi.json</code>'));
  assert.ok(html.includes('<code>/api/drills/reports.csv</code>'));
  assert.ok(html.includes('<code>/api/runtime/adaptation/history/remove</code>'));
  assert.ok(html.includes('仅 owner'));
  assert.ok(html.includes('任意已认证角色'));
  assert.ok(html.includes('owner 或 caregiver'));
  assert.ok(html.includes('<code>runtime.write</code>'));
  assert.ok(html.includes('查询参数：'));
  assert.ok(html.includes('result'));
  assert.ok(html.includes('drill'));
  assert.ok(html.includes('window'));
  assert.equal(renderOpenApiHtml(), html, 'rendering is deterministic');
});

test('F15-03 hub serves HTML docs to authenticated roles without audit (WU-196)', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'hearth-f15-03-docs-'));
  const hub = await createHub({
    scene, plan, dataDir, port: 0, clock: false, accounts: ACCOUNTS, purgeEveryMs: 0, notifications: { tickMs: 0 },
  });
  try {
    assert.equal((await fetch(`${hub.url}/api/docs`)).status, 401);
    const auditBefore = hub.journal.read('audit').length;
    for (const token of ['owner-token', 'care-token', 'guest-token']) {
      const response = await fetch(`${hub.url}/api/docs`, { headers: { authorization: `Bearer ${token}` } });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8');
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.equal(await response.text(), renderOpenApiHtml());
    }
    assert.equal(hub.journal.read('audit').length, auditBefore, 'reading the HTML docs writes no audit');
    const wrongMethod = await fetch(`${hub.url}/api/docs`, {
      method: 'POST', headers: { authorization: 'Bearer owner-token', 'content-type': 'application/json' }, body: '{}',
    });
    assert.equal(wrongMethod.status, 404);
    assert.equal(((await wrongMethod.json()) as { error: string }).error, 'not_found');
    assert.equal(hub.journal.read('audit').length, auditBefore);
    const jsonResponse = await fetch(`${hub.url}/api/openapi.json`, { headers: { authorization: 'Bearer owner-token' } });
    assert.equal(jsonResponse.status, 200);
    assert.equal(jsonResponse.headers.get('content-type'), 'application/json; charset=utf-8');
  } finally {
    await hub.close();
  }
});
