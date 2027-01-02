// F13-05 config backup/restore: owner exports non-secret config (retention/notify/consents), restores it
// on another hub, survives restart and rejects malformed backups without changing current config.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { demoPlan, demoScene } from '../src/demo.ts';
import { createHub } from '../src/server.ts';

const scene = demoScene();
const plan = demoPlan(scene);
const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f13-05-'));
const AUTH = (token: string): Record<string, string> => ({
  authorization: `Bearer ${token}`,
  'content-type': 'application/json',
});
const BASE = { scene, plan, port: 0, clock: false, watchdog: false as const, purgeEveryMs: 0, notifications: { tickMs: 0 } };

test('F13-05 config backup restores retention, notification policy and consents across hubs and restarts', async () => {
  const hubA = await createHub({ ...BASE, dataDir: freshDir(), token: 'backup-token-a' });
  let backup: Record<string, unknown>;
  let originalConsents: ReturnType<typeof hubA.consents.list>;
  let originalRetention: ReturnType<typeof hubA.retention.policy>;
  let originalPolicy: ReturnType<typeof hubA.notify.policy>;
  try {
    const first = hubA.consents.grant({ techIds: ['rssi'], grantedBy: '住户', note: '原始同意' });
    hubA.consents.revoke(first.id, '住户');
    hubA.consents.grant({ techIds: ['mmwave-fmcw'], grantedBy: '家属', note: '卧室雷达' });
    hubA.retention.update({ eventDays: 30, auditDays: 90, tempPhotoMinutes: 5 });
    hubA.notify.updatePolicy({ quietHours: { enabled: true, start: '23:00', end: '06:30', utcOffsetMinutes: 480 } });
    originalConsents = hubA.consents.list();
    originalRetention = hubA.retention.policy();
    originalPolicy = hubA.notify.policy();
    assert.equal(originalConsents.length, 2);
    assert.ok(originalConsents[0]?.revokedAt);

    const exported = await fetch(`${hubA.url}/api/ops/backup`, { headers: AUTH('backup-token-a') });
    assert.equal(exported.status, 200);
    const body = await exported.json() as { ok: boolean; at: string; backup: Record<string, unknown> & { format: number; exportedAt: string; consents: unknown[]; retention: { eventDays: number }; notifyPolicy: { quietHours: { enabled: boolean } } } };
    assert.equal(body.ok, true);
    assert.equal(body.backup.format, 1);
    assert.ok(Number.isFinite(Date.parse(body.backup.exportedAt)));
    assert.equal(body.backup.retention.eventDays, 30);
    assert.equal(body.backup.notifyPolicy.quietHours.enabled, true);
    assert.equal(body.backup.consents.length, 2);
    backup = body.backup;
    const serialized = JSON.stringify(body);
    assert.equal(serialized.includes('backup-token-a'), false);
    assert.equal(serialized.includes('totpSecret') || serialized.includes('credentialsKey'), false);
    assert.ok(hubA.journal.read('audit').some((line) => line.kind === 'ops.backup_exported' && line.data.by === 'owner' && line.data.consents === 2));
  } finally {
    await hubA.close();
  }

  const dirB = freshDir();
  const hubB = await createHub({ ...BASE, dataDir: dirB, token: 'backup-token-b' });
  let hubBClosed = false;
  try {
    assert.equal(hubB.retention.policy().eventDays, 90);
    assert.equal(hubB.consents.list().length, 0);

    const restored = await fetch(`${hubB.url}/api/ops/backup/restore`, {
      method: 'POST', headers: AUTH('backup-token-b'), body: JSON.stringify(backup),
    });
    assert.equal(restored.status, 200);
    const restoredBody = await restored.json() as {
      ok: boolean;
      restored: { consentsAdded: number; consentsInBackup: number; retention: { eventDays: number }; channels: number; escalationSteps: number };
    };
    assert.equal(restoredBody.ok, true);
    assert.equal(restoredBody.restored.consentsInBackup, 2);
    assert.equal(restoredBody.restored.consentsAdded, 2);
    assert.equal(restoredBody.restored.retention.eventDays, 30);
    assert.equal(restoredBody.restored.channels, originalPolicy.channels.length);
    assert.equal(restoredBody.restored.escalationSteps, originalPolicy.escalation.length);
    assert.deepEqual(hubB.consents.list(), originalConsents);
    assert.deepEqual(hubB.retention.policy(), originalRetention);
    assert.deepEqual(hubB.notify.policy(), originalPolicy);
    assert.ok(hubB.journal.read('audit').some((line) => line.kind === 'ops.backup_restored' && line.data.by === 'owner' && line.data.consentsAdded === 2));

    // Restoring the same backup merges consents instead of duplicating them.
    const again = await fetch(`${hubB.url}/api/ops/backup/restore`, {
      method: 'POST', headers: AUTH('backup-token-b'), body: JSON.stringify(backup),
    });
    assert.equal(again.status, 200);
    assert.equal(((await again.json()) as { restored: { consentsAdded: number } }).restored.consentsAdded, 0);
    assert.equal(hubB.consents.list().length, 2);

    // Malformed backups are rejected with 400 and leave current config untouched.
    const badFormat = await fetch(`${hubB.url}/api/ops/backup/restore`, {
      method: 'POST', headers: AUTH('backup-token-b'), body: JSON.stringify({ format: 2 }),
    });
    assert.equal(badFormat.status, 400);
    assert.equal(((await badFormat.json()) as { error: string }).error, 'bad_backup');
    const badRetention = await fetch(`${hubB.url}/api/ops/backup/restore`, {
      method: 'POST', headers: AUTH('backup-token-b'),
      body: JSON.stringify({ ...backup, retention: { ...originalRetention, eventDays: 0 } }),
    });
    assert.equal(badRetention.status, 400);
    const badPolicy = await fetch(`${hubB.url}/api/ops/backup/restore`, {
      method: 'POST', headers: AUTH('backup-token-b'),
      body: JSON.stringify({ ...backup, notifyPolicy: { ...originalPolicy, quietHours: { enabled: true, start: '25:00', end: '07:00', utcOffsetMinutes: 0 } } }),
    });
    assert.equal(badPolicy.status, 400);
    const malformed = await fetch(`${hubB.url}/api/ops/backup/restore`, {
      method: 'POST', headers: AUTH('backup-token-b'), body: '{not json',
    });
    assert.equal(malformed.status, 400);
    assert.equal(((await malformed.json()) as { error: string }).error, 'bad_request');
    assert.equal(hubB.retention.policy().eventDays, 30);
    assert.deepEqual(hubB.notify.policy(), originalPolicy);
    assert.equal(hubB.consents.list().length, 2);
    const failedAudits = hubB.journal.read('audit').filter((line) => line.kind === 'ops.backup_restore_failed');
    assert.equal(failedAudits.length, 3);

    // Restored config and audit chains survive a restart (F13-02 recovery check on the same data dir).
    await hubB.close();
    hubBClosed = true;
  } finally {
    if (!hubBClosed) await hubB.close();
  }

  const hubC = await createHub({ ...BASE, dataDir: dirB, token: 'backup-token-c' });
  try {
    assert.deepEqual(hubC.consents.list(), originalConsents);
    assert.deepEqual(hubC.retention.policy(), originalRetention);
    assert.deepEqual(hubC.notify.policy(), originalPolicy);
    assert.equal(hubC.journal.verify('audit'), true);
    assert.equal(hubC.journal.verify('alerts'), true);
    const health = await fetch(`${hubC.url}/api/health`, { headers: AUTH('backup-token-c') });
    assert.equal(health.status, 200);
    assert.equal(((await health.json()) as { ok: boolean }).ok, true);
  } finally {
    await hubC.close();
  }
});
