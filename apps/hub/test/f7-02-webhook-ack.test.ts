// F7-02 / NFR-S Webhook 可选接收端 ACK 校验（WU-084）：2xx 响应须为 { ack: true, deliveryId } 且匹配请求
// 中的 deliveryId 才算送达；默认关闭保持兼容；失败沿用既有重试与死信/人工重放语义。
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { AlertRecord } from '@hearth/protocol';
import type { AccountConfig } from '../src/auth.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import { createJournal } from '../src/journal.ts';
import { createNotifyService } from '../src/notify.ts';
import { createDefaultTransport } from '../src/notifyTransport.ts';
import type { NotifyMessage } from '../src/notifyTypes.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';
import { parseWebhookAck, WEBHOOK_ACK_MISSING_DETAIL } from '../src/webhookReceipt.ts';

const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f7-ack-'));
const hookChannels = (target: string) => [
  { id: 'in-app', kind: 'in_app' as const, enabled: true, minSeverity: 'severe' as const },
  { id: 'hook', kind: 'webhook' as const, enabled: true, minSeverity: 'warning' as const, target },
];
const warning = (id: string): AlertRecord => ({
  id, type: 'fall', severity: 'warning', status: 'open', recurrences: 0, raisedAt: 1,
  message: '疑似跌倒', evidence: ['规则'], modalities: ['rf'], suppressed: false,
});
const publicLookup = async (): Promise<string[]> => ['93.184.216.34'];
const message = (): NotifyMessage => ({
  at: '2026-12-17T09:00:00.000Z',
  alert: warning('ack-transport'),
  channel: { id: 'hook', kind: 'webhook', enabled: true, minSeverity: 'warning', target: 'https://hooks.example.com/hook' },
  contact: undefined,
  escalation: 0,
  target: 'https://hooks.example.com/hook',
});
const ack = (deliveryId: string): Response => new Response(JSON.stringify({ ack: true, deliveryId }), { status: 200 });
const deliveryIdOf = (init?: RequestInit): string => (JSON.parse(String(init?.body ?? '{}')) as { deliveryId: string }).deliveryId;

const transportWith = (
  requireAck: boolean,
  respond: (deliveryId: string) => Response,
  seen: string[] = [],
): ReturnType<typeof createDefaultTransport> => createDefaultTransport('webhook', {
  fetch: async (_url, init) => {
    const deliveryId = deliveryIdOf(init);
    seen.push(deliveryId);
    return respond(deliveryId);
  },
  now: () => 1_767_000_000_000,
  nonce: () => 'nonce-ack',
  currentSigning: () => undefined,
  previousSigning: () => undefined,
  requireAck,
});

test('F7-02 webhook ack parsing is strict and acknowledge matching is opt-in', async () => {
  assert.equal(parseWebhookAck(undefined, 'd1'), false);
  assert.equal(parseWebhookAck('', 'd1'), false);
  assert.equal(parseWebhookAck('ok', 'd1'), false);
  assert.equal(parseWebhookAck('null', 'd1'), false);
  assert.equal(parseWebhookAck('[]', 'd1'), false);
  assert.equal(parseWebhookAck('{"ack":true}', 'd1'), false);
  assert.equal(parseWebhookAck('{"ack":true,"deliveryId":1}', 'd1'), false);
  assert.equal(parseWebhookAck('{"ack":false,"deliveryId":"d1"}', 'd1'), false);
  assert.equal(parseWebhookAck('{"ack":true,"deliveryId":"other"}', 'd1'), false);
  assert.equal(parseWebhookAck('{"ack":true,"deliveryId":"d1"', 'd1'), false);
  assert.equal(parseWebhookAck('{"ack":true,"deliveryId":"d1"}', 'd1'), true);
  assert.equal(parseWebhookAck('{"ack":true,"deliveryId":"d1","note":"extra"}', 'd1'), true);

  const seenCompat: string[] = [];
  const compatible = transportWith(false, () => new Response('ok', { status: 200 }), seenCompat);
  assert.ok(compatible);
  const compatResult = await compatible(message());
  assert.equal(typeof compatResult === 'boolean' ? compatResult : compatResult.delivered, true, 'plain 2xx stays delivered by default');
  assert.equal(seenCompat.length, 1);

  const seenOk: string[] = [];
  const strictOk = transportWith(true, (deliveryId) => ack(deliveryId), seenOk);
  assert.ok(strictOk);
  const okResult = await strictOk(message());
  assert.ok(typeof okResult !== 'boolean' && okResult.delivered === true);
  assert.equal(okResult.responseStatus, 200);
  const okBody = typeof okResult.responseBody === 'string' ? okResult.responseBody : '';
  assert.ok(okBody.includes('"ack":true'));
  assert.equal(okResult.detail, undefined);
  assert.equal(seenOk[0], message().at + '|ack-transport|hook|0', 'the ack echoes the sent deliveryId');

  const cases: Array<{ label: string; response: (id: string) => Response; status: number; detail?: string }> = [
    { label: 'wrong deliveryId', response: () => new Response('{"ack":true,"deliveryId":"other"}', { status: 200 }), status: 200, detail: WEBHOOK_ACK_MISSING_DETAIL },
    { label: 'plain body', response: () => new Response('ok', { status: 200 }), status: 200, detail: WEBHOOK_ACK_MISSING_DETAIL },
    { label: 'ack false', response: (id) => new Response(JSON.stringify({ ack: false, deliveryId: id }), { status: 200 }), status: 200, detail: WEBHOOK_ACK_MISSING_DETAIL },
    { label: 'empty body', response: () => new Response(null, { status: 204 }), status: 204, detail: WEBHOOK_ACK_MISSING_DETAIL },
    { label: 'non-JSON', response: () => new Response('<html>ok</html>', { status: 200 }), status: 200, detail: WEBHOOK_ACK_MISSING_DETAIL },
    { label: 'HTTP 500 with valid ack', response: (id) => new Response(JSON.stringify({ ack: true, deliveryId: id }), { status: 500 }), status: 500 },
  ];
  for (const item of cases) {
    const transport = transportWith(true, item.response);
    assert.ok(transport);
    const result = await transport(message());
    assert.ok(typeof result !== 'boolean', item.label);
    assert.equal(result.delivered, false, item.label);
    assert.equal(result.responseStatus, item.status, item.label);
    assert.equal(result.detail, item.detail, item.label);
  }
});

test('F7-02 ack failures follow webhook retry and dead-letter/replay semantics once the receiver acknowledges', async () => {
  const dir = freshDir();
  const journal = createJournal(dir);
  let calls = 0;
  let mode: 'retry-then-ack' | 'no-ack' | 'ack' = 'retry-then-ack';
  const fetchMock: typeof fetch = async (_url, init) => {
    calls += 1;
    const deliveryId = deliveryIdOf(init);
    if (mode === 'ack') return ack(deliveryId);
    if (mode === 'retry-then-ack') return calls === 1 ? new Response('ok', { status: 200 }) : ack(deliveryId);
    return new Response('ok', { status: 200 });
  };
  const service = createNotifyService({
    journal, fetch: fetchMock, lookup: publicLookup, webhookRetries: 1, webhookRetryDelayMs: 0,
    requireWebhookAck: true, deadLettersFile: join(dir, 'notify-dead-letters.json'),
    now: () => 1_767_000_000_000,
  });
  service.updatePolicy({ channels: hookChannels('https://hooks.example.com/hook'), webhookAllowedHosts: ['hooks.example.com'] });
  service.observe(warning('ack-retry'), { drill: false, at: '2026-12-17T09:00:00.000Z' });
  await service.flush();
  assert.equal(calls, 2, 'an invalid 2xx ack is retried like any failed attempt');
  const rows = service.deliveries().filter((item) => item.alertId === 'ack-retry' && item.channelId === 'hook');
  assert.equal(rows.length, 2);
  assert.equal(rows[0]?.outcome, 'failed');
  assert.equal(rows[0]?.attempt, 1);
  assert.equal(rows[0]?.detail, WEBHOOK_ACK_MISSING_DETAIL);
  assert.equal(rows[0]?.responseStatus, 200);
  assert.equal(rows[1]?.outcome, 'delivered');
  assert.equal(rows[1]?.attempt, 2);
  assert.equal(service.deadLetters().length, 0, 'a retry with a valid ack does not dead-letter');

  mode = 'no-ack';
  service.observe(warning('ack-dead'), { drill: false, at: '2026-12-17T09:00:00.000Z' });
  await service.flush();
  const dead = service.deadLetters();
  assert.equal(dead.length, 1, 'missing acks after all retries dead-letter the delivery');
  assert.equal(dead[0]?.alertId, 'ack-dead');
  assert.equal(dead[0]?.attempts, 2);
  assert.equal(dead[0]?.lastAttempt, 2);
  assert.equal(dead[0]?.responseStatus, 200);
  assert.equal(dead[0]?.detail, WEBHOOK_ACK_MISSING_DETAIL);
  const deadId = dead[0]?.id;
  assert.ok(deadId !== undefined);
  mode = 'ack';
  assert.equal(await service.replayDeadLetter(deadId), true, 'manual replay succeeds with a valid ack');
  assert.equal(service.deadLetters().length, 0);
  const replayed = service.deliveries().filter((item) => item.alertId === 'ack-dead' && item.channelId === 'hook' && item.outcome === 'delivered');
  assert.equal(replayed.at(-1)?.responseStatus, 200);
});

test('F7-02 hub requireWebhookAck option marks missing-ack deliveries failed and succeeds on acknowledgement', async () => {
  const scene = demoScene();
  const plan = demoPlan(scene);
  const dir = freshDir();
  const accounts: AccountConfig[] = [{ id: 'owner', role: 'owner', token: 'owner-token' }];
  let requireAck = false;
  const fetchMock: typeof fetch = async (_url, init) => {
    const deliveryId = deliveryIdOf(init);
    return requireAck ? ack(deliveryId) : new Response('ok', { status: 200 });
  };
  const hub = await createHub({
    scene, plan, dataDir: dir, port: 0, clock: false, accounts,
    notifications: {
      tickMs: 0, allowPrivateTargets: true, fetch: fetchMock, webhookRetries: 0,
      requireWebhookAck: true, maxDeadLetterReplays: 2,
    },
  });
  try {
    hub.notify.updatePolicy({ channels: hookChannels('http://127.0.0.1:9/hook'), webhookAllowedHosts: ['127.0.0.1'] });
    hub.notify.observe(warning('ack-hub-fail'), { drill: false, at: '2026-12-17T09:00:00.000Z' });
    await hub.notify.flush();
    assert.equal(hub.notify.deadLetters().length, 1);
    const failed = hub.notify.deliveries().filter((item) => item.alertId === 'ack-hub-fail' && item.channelId === 'hook');
    assert.equal(failed.length, 1);
    assert.equal(failed[0]?.outcome, 'failed');
    assert.equal(failed[0]?.detail, WEBHOOK_ACK_MISSING_DETAIL);
    assert.equal(failed[0]?.responseStatus, 200);

    requireAck = true;
    hub.notify.observe(warning('ack-hub-ok'), { drill: false, at: '2026-12-17T09:00:01.000Z' });
    await hub.notify.flush();
    const delivered = hub.notify.deliveries().filter((item) => item.alertId === 'ack-hub-ok' && item.channelId === 'hook');
    assert.equal(delivered.length, 1);
    assert.equal(delivered[0]?.outcome, 'delivered');
    assert.equal(delivered[0]?.responseStatus, 200);
    assert.equal(hub.notify.deadLetters().length, 1, 'only the unacknowledged delivery stays dead-lettered');
    assert.equal(hub.journal.verify('audit'), true);
  } finally {
    await hub.close();
  }
});
