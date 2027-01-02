// F7-02 通知策略修改历史 Web API 客户端：隧道 GET、响应解析与畸形错误。
import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_NOTIFY_POLICY, type ApiTunnelRequestInput } from '@hearth/protocol';
import { createHubApi } from '../src/lib/hubApi.ts';

test('F7-02 policy history client reads parsed history over the tunnel and rejects malformed responses', async () => {
  const requests: ApiTunnelRequestInput[] = [];
  const entry = { at: '2026-12-17T09:00:00.000Z', policy: DEFAULT_NOTIFY_POLICY };
  const client = createHubApi({
    base: () => '', token: () => 'guest-token', code: () => undefined, transport: () => 'relay',
    tunnel: async (input) => {
      requests.push(input);
      return { status: 200, body: { at: '2026-12-17T09:00:01.000Z', history: [entry] } };
    },
  });
  assert.deepEqual(await client.policyHistory(), [entry]);
  assert.deepEqual(requests[0], { method: 'GET', path: '/api/notifications/policy/history', token: 'guest-token' });

  const malformed = createHubApi({
    base: () => '', token: () => 'guest-token', code: () => undefined, transport: () => 'relay',
    tunnel: async () => ({ status: 200, body: { history: [{ at: 1 }] } }),
  });
  await assert.rejects(() => malformed.policyHistory(), /网关策略修改历史格式不正确/);
});
