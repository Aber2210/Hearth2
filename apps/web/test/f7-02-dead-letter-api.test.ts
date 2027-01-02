// F7-02 通知死信 Web API 客户端：通过隧道读取死信、编码 id 重放、校验响应格式与传播错误。
import assert from 'node:assert/strict';
import test from 'node:test';
import type { ApiTunnelRequestInput } from '@hearth/protocol';
import { createHubApi } from '../src/lib/hubApi.ts';

const deadLetter = {
  id: '2026-12-17T09:00:00.000Z|fall:1|hook|0',
  deadLetteredAt: '2026-12-17T09:00:05.000Z',
  at: '2026-12-17T09:00:00.000Z',
  alertId: 'fall:1',
  type: 'fall',
  severity: 'warning' as const,
  channelId: 'hook',
  kind: 'webhook' as const,
  escalation: 0,
  attempts: 2,
  lastAttempt: 2,
  replayCount: 0,
  maxReplays: 3,
  policyHosts: ['example.com'],
  outcome: 'failed' as const,
  detail: 'HTTP 503',
  responseStatus: 503,
  responseBody: 'down',
};

const api = (tunnel: (input: ApiTunnelRequestInput) => Promise<{ status: number; body: unknown }>) =>
  createHubApi({
    base: () => '', token: () => 'owner-token', code: () => undefined, transport: () => 'relay', tunnel,
  });

test('F7-02 dead-letter client reads the list and replays an encoded id over the tunnel', async () => {
  const requests: ApiTunnelRequestInput[] = [];
  const client = api(async (input) => {
    requests.push(input);
    if (input.method === 'GET') {
      return {
        status: 200,
        body: { at: '2026-12-17T09:00:06.000Z', total: 1, offset: 0, limit: 100, deadLetters: [deadLetter] },
      };
    }
    return { status: 200, body: { ok: true, at: '2026-12-17T09:00:07.000Z', delivered: true } };
  });
  assert.deepEqual(await client.deadLetters(), [deadLetter]);
  assert.deepEqual(requests[0], { method: 'GET', path: '/api/notifications/dead-letters', token: 'owner-token' });
  assert.equal(await client.replayDeadLetter(deadLetter.id), true);
  assert.deepEqual(requests[1], {
    method: 'POST',
    path: `/api/notifications/dead-letters/${encodeURIComponent(deadLetter.id)}/replay`,
    token: 'owner-token',
    body: {},
  });

  const failedClient = api(async () => ({ status: 200, body: { ok: true, at: '2026-12-17T09:00:08.000Z', delivered: false } }));
  assert.equal(await failedClient.replayDeadLetter(deadLetter.id), false);
});

test('F7-02 dead-letter client passes limit and offset pagination options over the tunnel', async () => {
  const requests: ApiTunnelRequestInput[] = [];
  const client = api(async (input) => {
    requests.push(input);
    return {
      status: 200,
      body: { at: '2026-12-17T09:00:06.000Z', total: 5, offset: 1, limit: 2, deadLetters: [deadLetter] },
    };
  });
  assert.deepEqual(await client.deadLetters({ limit: 2, offset: 1 }), [deadLetter]);
  assert.deepEqual(await client.deadLetters({ limit: 2 }), [deadLetter]);
  assert.deepEqual(await client.deadLetters({ offset: 0 }), [deadLetter]);
  assert.deepEqual(requests.map((request) => request.path), [
    '/api/notifications/dead-letters?limit=2&offset=1',
    '/api/notifications/dead-letters?limit=2',
    '/api/notifications/dead-letters?offset=0',
  ]);
});

test('F7-02 dead-letter client removes an encoded id and surfaces hub errors', async () => {
  const requests: ApiTunnelRequestInput[] = [];
  const client = api(async (input) => {
    requests.push(input);
    return { status: 200, body: { ok: true, at: '2026-12-17T09:00:09.000Z' } };
  });
  await client.removeDeadLetter(deadLetter.id);
  assert.deepEqual(requests[0], {
    method: 'POST',
    path: `/api/notifications/dead-letters/${encodeURIComponent(deadLetter.id)}/remove`,
    token: 'owner-token',
    body: {},
  });
  const malformed = api(async () => ({ status: 200, body: { ok: false } }));
  await assert.rejects(() => malformed.removeDeadLetter(deadLetter.id), /网关死信删除响应格式不正确/);
  const missing = api(async () => ({ status: 404, body: { error: 'unknown_dead_letter', message: '没有死信 x' } }));
  await assert.rejects(() => missing.removeDeadLetter('x'), /没有死信 x/);
});

test('F7-02 dead-letter client rejects malformed responses and surfaces hub error messages', async () => {
  const malformed = api(async () => ({
    status: 200, body: { at: '2026-12-17T09:00:06.000Z', total: 1, offset: 0, limit: 100, deadLetters: [{ id: 1 }] },
  }));
  await assert.rejects(() => malformed.deadLetters(), /网关死信列表格式不正确/);
  const missingMeta = api(async () => ({ status: 200, body: { at: '2026-12-17T09:00:06.000Z', deadLetters: [] } }));
  await assert.rejects(() => missingMeta.deadLetters(), /网关死信列表格式不正确/);
  const badReplay = api(async () => ({ status: 200, body: { ok: true } }));
  await assert.rejects(() => badReplay.replayDeadLetter(deadLetter.id), /网关死信重放响应格式不正确/);
  const missing = api(async () => ({ status: 404, body: { error: 'unknown_dead_letter', message: '没有死信 x' } }));
  await assert.rejects(() => missing.replayDeadLetter('x'), /没有死信 x/);
});
