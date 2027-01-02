// F7-02 Webhook 签名密钥轮换 Web API 客户端：隧道 GET 元数据/历史、POST 轮换 body/解析、错误透传与畸形响应。
import assert from 'node:assert/strict';
import test from 'node:test';
import type { ApiTunnelRequestInput } from '@hearth/protocol';
import { createHubApi } from '../src/lib/hubApi.ts';

const api = (tunnel: (input: ApiTunnelRequestInput) => Promise<{ status: number; body: unknown }>) =>
  createHubApi({ base: () => '', token: () => 'owner-token', code: () => undefined, transport: () => 'relay', tunnel });

test('F7-02 webhook key client reads metadata and rotates with or without a key id over the tunnel', async () => {
  const requests: ApiTunnelRequestInput[] = [];
  const client = api(async (input) => {
    requests.push(input);
    if (input.method === 'GET') {
      return {
        status: 200,
        body: {
          at: '2026-12-17T09:00:00.000Z', configured: true, keyId: 'k1', rotatedAt: '2026-12-17T08:00:00.000Z',
          previousConfigured: true, previousKeyId: 'k0', secret: 'must-not-leak',
        },
      };
    }
    const body = input.body as { keyId?: string };
    return {
      status: 200,
      body: {
        ok: true, at: '2026-12-17T09:00:05.000Z', configured: true,
        ...(body.keyId === undefined ? {} : { keyId: body.keyId }), rotatedAt: '2026-12-17T09:00:05.000Z',
        previousConfigured: true, previousKeyId: 'k1',
      },
    };
  });
  assert.deepEqual(await client.webhookKeyInfo(), {
    configured: true, keyId: 'k1', rotatedAt: '2026-12-17T08:00:00.000Z',
    previousConfigured: true, previousKeyId: 'k0',
  });
  assert.deepEqual(requests[0], { method: 'GET', path: '/api/notifications/webhook-key', token: 'owner-token' });
  const rotated = await client.rotateWebhookKey('new-secret', 'k2');
  assert.equal(rotated.keyId, 'k2');
  assert.equal(rotated.rotatedAt, '2026-12-17T09:00:05.000Z');
  assert.equal(rotated.previousConfigured, true);
  assert.equal(rotated.previousKeyId, 'k1');
  assert.deepEqual(requests[1], {
    method: 'POST', path: '/api/notifications/webhook-key/rotate', token: 'owner-token',
    body: { secret: 'new-secret', keyId: 'k2' },
  });
  const noId = await client.rotateWebhookKey('new-secret', '');
  assert.equal(noId.keyId, undefined);
  assert.deepEqual(requests[2], {
    method: 'POST', path: '/api/notifications/webhook-key/rotate', token: 'owner-token', body: { secret: 'new-secret' },
  });
});

test('F7-02 webhook key client rejects malformed responses and surfaces hub validation errors', async () => {
  const malformed = api(async () => ({ status: 200, body: { configured: 'yes' } }));
  await assert.rejects(() => malformed.webhookKeyInfo(), /网关 Webhook 密钥状态格式不正确/);
  const badRotate = api(async () => ({ status: 200, body: { ok: true, configured: true } }));
  await assert.rejects(() => badRotate.rotateWebhookKey('s'), /网关 Webhook 密钥轮换响应格式不正确/);
  const invalid = api(async () => ({ status: 400, body: { error: 'bad_webhook_key', message: 'Webhook 签名密钥不能为空' } }));
  await assert.rejects(() => invalid.rotateWebhookKey('   '), /Webhook 签名密钥不能为空/);
});

test('F7-02 webhook key client reads rotation history and rejects malformed responses', async () => {
  const requests: ApiTunnelRequestInput[] = [];
  const client = api(async (input) => {
    requests.push(input);
    return {
      status: 200,
      body: {
        at: '2026-12-17T09:30:00.000Z',
        history: [
          { at: '2026-12-17T08:00:00.000Z', rotatedAt: '2026-12-17T08:00:00.000Z', keyId: 'k1' },
          { at: '2026-12-17T09:00:00.000Z', rotatedAt: '2026-12-17T09:00:00.000Z', secret: 'must-not-leak' },
        ],
      },
    };
  });
  assert.deepEqual(await client.webhookKeyHistory(), [
    { at: '2026-12-17T08:00:00.000Z', rotatedAt: '2026-12-17T08:00:00.000Z', keyId: 'k1' },
    { at: '2026-12-17T09:00:00.000Z', rotatedAt: '2026-12-17T09:00:00.000Z' },
  ]);
  assert.deepEqual(requests[0], { method: 'GET', path: '/api/notifications/webhook-key/history', token: 'owner-token' });
  const malformed = api(async () => ({ status: 200, body: { at: '2026-12-17T09:30:00.000Z', history: [{ rotatedAt: 1 }] } }));
  await assert.rejects(() => malformed.webhookKeyHistory(), /网关 Webhook 密钥轮换历史格式不正确/);
});
