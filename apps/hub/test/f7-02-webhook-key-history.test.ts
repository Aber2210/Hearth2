// F7-02 / NFR-S Webhook 签名密钥轮换历史：由审计解析、limit 钳制、跳过非法行、重启一致与网关只读 API（无密钥）。
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { NotifyWebhookKeyHistoryResponseSchema } from '@hearth/protocol';
import type { AccountConfig } from '../src/auth.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import { createJournal } from '../src/journal.ts';
import { createNotifyService } from '../src/notify.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';

const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f7-keyhist-'));
const NOW = 1_767_000_000_000;

test('F7-02 webhook key rotation history lists valid audit entries, clamps the limit and survives reload', () => {
  const dir = freshDir();
  const journal = createJournal(dir);
  let clock = NOW;
  const service = createNotifyService({ journal, now: () => clock, fetch: async () => new Response(null, { status: 204 }) });
  assert.deepEqual(service.webhookKeyHistory(), []);
  service.setWebhookSecret('top-secret-one', 'k1');
  clock += 60_000;
  service.setWebhookSecret('top-secret-two');
  const firstEntry = { rotatedAt: new Date(NOW).toISOString(), keyId: 'k1' };
  const secondEntry = { rotatedAt: new Date(NOW + 60_000).toISOString() };
  const auditLines = journal.read('audit').filter((line) => line.kind === 'notify.webhook_key_rotated');
  assert.equal(auditLines.length, 2);
  const history = service.webhookKeyHistory();
  assert.equal(history.length, 2);
  assert.deepEqual(history.map(({ rotatedAt, keyId }) => ({ rotatedAt, ...(keyId === undefined ? {} : { keyId }) })), [firstEntry, secondEntry]);
  assert.equal(history[0]?.at, auditLines[0]?.at);
  assert.equal(history[1]?.at, auditLines[1]?.at);
  assert.equal(readFileSync(join(dir, 'audit.jsonl'), 'utf8').includes('top-secret'), false, 'history never exposes the secret');

  journal.audit('notify.webhook_key_rotated', { rotatedAt: 'not-a-date' });
  journal.audit('notify.webhook_key_rotated', { rotatedAt: 123 });
  journal.audit('notify.webhook_key_rotated', { rotatedAt: new Date(NOW + 120_000).toISOString(), keyId: '' });
  journal.audit('notify.webhook_key_rotated', { rotatedAt: new Date(NOW + 120_000).toISOString(), keyId: 7 });
  journal.audit('notify.delivery', { rotatedAt: new Date(NOW + 120_000).toISOString() });
  assert.equal(service.webhookKeyHistory().length, 2, 'malformed or unrelated audit lines are skipped');
  assert.equal(service.webhookKeyHistory(1).length, 1);
  assert.deepEqual(service.webhookKeyHistory(1)[0]?.rotatedAt, secondEntry.rotatedAt);
  assert.equal(service.webhookKeyHistory(0).length, 1, 'limit clamps to at least 1');
  assert.equal(service.webhookKeyHistory(Number.NaN).length, 2);
  assert.equal(service.webhookKeyHistory(999).length, 2);

  const reloaded = createNotifyService({ journal: createJournal(dir), now: () => clock });
  assert.deepEqual(reloaded.webhookKeyHistory(), history, 'history comes from the persisted audit journal');
});

test('F7-02 hub exposes read-only webhook key rotation history to authenticated roles without secrets', async () => {
  const scene = demoScene();
  const plan = demoPlan(scene);
  const dir = freshDir();
  const accounts: AccountConfig[] = [
    { id: 'owner', role: 'owner', token: 'owner-token' },
    { id: 'guest', role: 'guest', token: 'guest-token' },
  ];
  const hub = await createHub({
    scene, plan, dataDir: dir, port: 0, clock: false, accounts,
    notifications: { tickMs: 0, webhookSecret: 'env-secret', webhookKeyId: 'env-key' },
  });
  const auth = (token: string): Record<string, string> => ({ authorization: `Bearer ${token}` });
  try {
    const empty = await fetch(`${hub.url}/api/notifications/webhook-key/history`, { headers: auth('guest-token') });
    assert.equal(empty.status, 200);
    assert.deepEqual(NotifyWebhookKeyHistoryResponseSchema.parse(await empty.json()).history, []);
    assert.equal((await fetch(`${hub.url}/api/notifications/webhook-key/history`)).status, 401);

    const rotate = (body: Record<string, unknown>) => fetch(`${hub.url}/api/notifications/webhook-key/rotate`, {
      method: 'POST', headers: { ...auth('owner-token'), 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const first = await rotate({ secret: 'new-secret-one', keyId: 'k2' });
    assert.equal(first.status, 200);
    const firstBody = await first.json() as { rotatedAt: string; keyId?: string };
    const second = await rotate({ secret: 'new-secret-two' });
    assert.equal(second.status, 200);
    const secondBody = await second.json() as { rotatedAt: string; keyId?: string };
    assert.equal((await fetch(`${hub.url}/api/notifications/webhook-key/history`, { headers: auth('guest-token') })).status, 200);

    const listed = await fetch(`${hub.url}/api/notifications/webhook-key/history`, { headers: auth('guest-token') });
    const raw = await listed.text();
    assert.equal(raw.includes('new-secret'), false, 'response never contains key material');
    const parsed = NotifyWebhookKeyHistoryResponseSchema.parse(JSON.parse(raw));
    assert.equal(parsed.history.length, 2);
    assert.equal(parsed.history[0]?.rotatedAt, firstBody.rotatedAt);
    assert.equal(parsed.history[0]?.keyId, 'k2');
    assert.equal(parsed.history[1]?.rotatedAt, secondBody.rotatedAt);
    assert.equal(parsed.history[1]?.keyId, undefined);
  } finally {
    await hub.close();
  }
});
