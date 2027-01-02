// F13-04 observability: owner-only self-diagnostics (chain checks + metrics) and local audit/alert log tails.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { AccountConfig } from '../src/auth.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';

const scene = demoScene();
const plan = demoPlan(scene);
const ACCOUNTS: AccountConfig[] = [
  { id: 'owner', role: 'owner', token: 'owner-token' },
  { id: 'caregiver', role: 'caregiver', token: 'care-token' },
  { id: 'guest', role: 'guest', token: 'guest-token' },
];
const AUTH = (token: string): Record<string, string> => ({
  authorization: `Bearer ${token}`,
  'content-type': 'application/json',
});

interface DiagnosticsBody {
  ok: boolean;
  at: string;
  status: string;
  checks: Array<{ name: string; ok: boolean; detail?: string }>;
  metrics: {
    uptimeS: number;
    startedAt: string;
    node: string;
    memory: { rssBytes: number; heapUsedBytes: number; heapTotalBytes: number };
    mode: string;
    drill: { id: string; seed: number; elapsedS: number } | null;
    viewers: number;
    alerts: { total: number; open: number; acknowledged: number; closed: number; suppressed: number };
    journal: { auditLines: number; alertLines: number };
    replay: { runs: number; frames: number; bytes: number };
    steps: number;
    lastTickAgeMs?: number;
    watchdog: { enabled: boolean; stallMs: number; recoveries: number; stalled: boolean } | null;
  };
}

test('F13-04 owner diagnostics aggregate chain checks and live metrics; logs expose validated local tails', async () => {
  const hub = await createHub({
    scene, plan, dataDir: mkdtempSync(join(tmpdir(), 'hearth-f13-04-')), port: 0, clock: false,
    accounts: ACCOUNTS, purgeEveryMs: 0, notifications: { tickMs: 0 },
  });
  try {
    const auditLinesBefore = hub.journal.read('audit').length;
    assert.equal((await fetch(`${hub.url}/api/ops/diagnostics`)).status, 401);
    assert.equal((await fetch(`${hub.url}/api/ops/diagnostics`, { headers: AUTH('guest-token') })).status, 403);
    assert.equal((await fetch(`${hub.url}/api/ops/diagnostics`, { headers: AUTH('care-token') })).status, 403);
    const denied = hub.journal.read('audit').filter((line) => line.kind === 'authz.denied' && line.data.action === 'ops.read');
    assert.equal(denied.length, 2);

    const firstResponse = await fetch(`${hub.url}/api/ops/diagnostics`, { headers: AUTH('owner-token') });
    assert.equal(firstResponse.status, 200);
    const first = await firstResponse.json() as DiagnosticsBody;
    assert.equal(first.ok, true);
    assert.equal(first.status, 'ok');
    assert.ok(first.at.length > 0);
    for (const name of ['audit_chain', 'alerts_chain', 'replay_chain', 'event_loop', 'watchdog']) {
      const check = first.checks.find((item) => item.name === name);
      assert.ok(check, `missing check ${name}`);
      assert.equal(check.ok, true, `${name} should be ok`);
    }
    assert.equal(first.metrics.mode, 'care');
    assert.equal(first.metrics.drill, null);
    assert.equal(first.metrics.alerts.total, 0);
    assert.equal(first.metrics.replay.runs, 0);
    assert.equal(first.metrics.journal.auditLines, auditLinesBefore + 3, '新增审计恰为 two authz.denied plus the refused unauthenticated call');
    assert.ok(first.metrics.memory.rssBytes > 0);
    assert.ok(first.metrics.uptimeS >= 0);
    assert.ok(first.metrics.node.length > 0);
    assert.ok(first.metrics.watchdog);
    assert.equal(first.metrics.watchdog.enabled, true);
    assert.equal(first.metrics.watchdog.stallMs, 10_000);

    assert.equal(hub.startDrill('fall-living-room', 1), true);
    hub.tick(330);
    const secondResponse = await fetch(`${hub.url}/api/ops/diagnostics`, { headers: AUTH('owner-token') });
    const second = await secondResponse.json() as DiagnosticsBody;
    assert.equal(second.status, 'ok');
    assert.ok(second.metrics.alerts.total >= 1);
    assert.ok(second.metrics.alerts.open >= 1);
    assert.equal(second.metrics.replay.runs, 1);
    assert.ok(second.metrics.replay.frames > 0);
    assert.ok(second.metrics.replay.bytes > 0);
    assert.ok(second.metrics.steps >= 1);
    assert.equal(second.metrics.drill?.id, 'fall-living-room');
    assert.ok((second.metrics.lastTickAgeMs ?? -1) >= 0);
    assert.ok(second.metrics.journal.alertLines >= 1);

    const auditResponse = await fetch(`${hub.url}/api/ops/logs?kind=audit&limit=3`, { headers: AUTH('owner-token') });
    assert.equal(auditResponse.status, 200);
    const auditBody = await auditResponse.json() as {
      ok: boolean; at: string; kind: string; total: number;
      lines: Array<{ at: string; kind: string; data: Record<string, unknown>; hash: string }>;
    };
    assert.equal(auditBody.ok, true);
    assert.equal(auditBody.kind, 'audit');
    assert.equal(auditBody.total, hub.journal.read('audit').length);
    assert.equal(auditBody.lines.length, 3);
    assert.deepEqual(auditBody.lines, hub.journal.read('audit').slice(-3));
    assert.ok(auditBody.lines.every((line) => typeof line.kind === 'string' && typeof line.hash === 'string'));

    const alertResponse = await fetch(`${hub.url}/api/ops/logs?kind=alerts&limit=2`, { headers: AUTH('owner-token') });
    assert.equal(alertResponse.status, 200);
    const alertBody = await alertResponse.json() as { kind: string; total: number; lines: Array<{ kind: string; data: Record<string, unknown> }> };
    assert.equal(alertBody.kind, 'alerts');
    assert.ok(alertBody.total >= 1);
    assert.ok(alertBody.lines.length >= 1 && alertBody.lines.length <= 2);
    assert.deepEqual(alertBody.lines, hub.journal.read('alerts').slice(-2));

    const offsetResponse = await fetch(`${hub.url}/api/ops/logs?kind=audit&limit=2&offset=1`, { headers: AUTH('owner-token') });
    assert.equal(offsetResponse.status, 200);
    const offsetBody = await offsetResponse.json() as { total: number; offset: number; limit: number; lines: Array<{ hash: string }> };
    const allAudit = hub.journal.read('audit');
    assert.equal(offsetBody.total, allAudit.length);
    assert.equal(offsetBody.offset, 1);
    assert.equal(offsetBody.limit, 2);
    assert.deepEqual(offsetBody.lines, allAudit.slice(Math.max(0, allAudit.length - 3), Math.max(0, allAudit.length - 1)));
    const beyondResponse = await fetch(`${hub.url}/api/ops/logs?kind=audit&limit=2&offset=99999`, { headers: AUTH('owner-token') });
    assert.equal(beyondResponse.status, 200);
    const beyondBody = await beyondResponse.json() as { total: number; offset: number; lines: unknown[] };
    assert.equal(beyondBody.total, allAudit.length);
    assert.equal(beyondBody.offset, 99999);
    assert.deepEqual(beyondBody.lines, []);

    const deniedAudit = allAudit.filter((line) => line.kind === 'authz.denied');
    assert.ok(deniedAudit.length >= 2);
    const queryResponse = await fetch(`${hub.url}/api/ops/logs?kind=audit&limit=2&q=${encodeURIComponent('AUTHZ.DENIED')}`, { headers: AUTH('owner-token') });
    assert.equal(queryResponse.status, 200);
    const queryBody = await queryResponse.json() as { total: number; matched: number; offset: number; limit: number; lines: Array<{ hash: string }> };
    assert.equal(queryBody.total, allAudit.length);
    assert.equal(queryBody.matched, deniedAudit.length);
    assert.equal(queryBody.offset, 0);
    assert.equal(queryBody.limit, 2);
    assert.deepEqual(queryBody.lines, deniedAudit.slice(-2));
    const queryOffsetResponse = await fetch(`${hub.url}/api/ops/logs?kind=audit&limit=1&offset=1&q=authz.denied`, { headers: AUTH('owner-token') });
    assert.equal(queryOffsetResponse.status, 200);
    const queryOffsetBody = await queryOffsetResponse.json() as { total: number; matched: number; offset: number; limit: number; lines: Array<{ hash: string }> };
    assert.equal(queryOffsetBody.total, allAudit.length);
    assert.equal(queryOffsetBody.matched, deniedAudit.length);
    assert.equal(queryOffsetBody.offset, 1);
    assert.deepEqual(queryOffsetBody.lines, deniedAudit.slice(Math.max(0, deniedAudit.length - 2), deniedAudit.length - 1));
    const queryNoneResponse = await fetch(`${hub.url}/api/ops/logs?kind=audit&q=no-such-log-key`, { headers: AUTH('owner-token') });
    assert.equal(queryNoneResponse.status, 200);
    const queryNoneBody = await queryNoneResponse.json() as { total: number; matched: number; lines: unknown[] };
    assert.equal(queryNoneBody.total, allAudit.length);
    assert.equal(queryNoneBody.matched, 0);
    assert.deepEqual(queryNoneBody.lines, []);
    const queryLongResponse = await fetch(`${hub.url}/api/ops/logs?kind=audit&q=${'x'.repeat(201)}`, { headers: AUTH('owner-token') });
    assert.equal(queryLongResponse.status, 400);
    assert.equal(((await queryLongResponse.json()) as { error: string }).error, 'bad_log_query');

    for (const query of ['kind=foo', 'limit=0', 'limit=501', 'limit=abc', 'offset=-1', 'offset=abc', 'offset=1.5']) {
      const bad = await fetch(`${hub.url}/api/ops/logs?${query}`, { headers: AUTH('owner-token') });
      assert.equal(bad.status, 400, query);
      assert.equal(((await bad.json()) as { error: string }).error, 'bad_log_query');
    }
    assert.equal((await fetch(`${hub.url}/api/ops/logs`, { headers: AUTH('care-token') })).status, 403);
    assert.equal((await fetch(`${hub.url}/api/ops/logs`, { headers: AUTH('guest-token') })).status, 403);
    const deniedAfter = hub.journal.read('audit').filter((line) => line.kind === 'authz.denied' && line.data.action === 'ops.read');
    assert.equal(deniedAfter.length, 4);
    assert.equal((await fetch(`${hub.url}/api/ops/backup`, { headers: AUTH('care-token') })).status, 403);

    const serialized = JSON.stringify({ second, auditBody, alertBody });
    assert.equal(serialized.includes('owner-token') || serialized.includes('care-token') || serialized.includes('guest-token'), false);
  } finally {
    await hub.close();
  }
});
