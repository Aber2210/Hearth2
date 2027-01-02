// F12 / NFR-S WebSocket 连接消息限流：每连接固定窗口、默认 120 条/10 s，超限返回 rate_limited 并以 4008 关闭、未处理消息不生效、写审计且可关闭。
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { demoPlan, demoScene } from '../src/demo.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';
import { Client } from './client.ts';

const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f12-wsrl-'));
const scene = demoScene();
const plan = demoPlan(scene);
const TOKEN = 'ws-rate-token';

test('F12 hub limits inbound WS messages per connection and closes abusers with code 4008', async () => {
  const hub = await createHub({
    scene, plan, dataDir: freshDir(), token: TOKEN, port: 0, clock: false,
    wsRateLimit: { maxMessages: 2, windowMs: 60_000 },
  });
  try {
    const client = await Client.watch(hub.wsUrl, 'burst', { token: TOKEN });
    client.send({ type: 'ping', nonce: 1 });
    const pong = await client.until((m) => m.type === 'pong' && m.nonce === 1);
    assert.equal(pong.type, 'pong');
    client.send({ type: 'ping', nonce: 2 });
    const error = await client.until((m) => m.type === 'error');
    assert.equal(error.type === 'error' && error.code, 'rate_limited');
    assert.equal(error.type === 'error' && error.message, '消息过于频繁，请稍后重试');
    assert.equal(await client.closed, 4008);
    assert.equal(
      client.inbox.some((m) => m.type === 'pong' && m.nonce === 2), false,
      'the over-limit message is not processed',
    );
    const lines = hub.journal.read('audit').filter((line) => line.kind === 'viewer.rate_limited');
    assert.equal(lines.length, 1);
    assert.equal(lines[0]?.data.clientId, 'burst');
    assert.equal(typeof lines[0]?.data.viewer, 'number');
    assert.equal(typeof lines[0]?.data.remote, 'string');
    assert.equal(hub.journal.verify('audit'), true);
  } finally {
    await hub.close();
  }
});

test('F12 WS message limit defaults to 120 messages per window and can be disabled', async () => {
  const limited = await createHub({ scene, plan, dataDir: freshDir(), token: TOKEN, port: 0, clock: false });
  try {
    const client = await Client.watch(limited.wsUrl, 'default-limit', { token: TOKEN });
    for (let nonce = 1; nonce <= 119; nonce += 1) client.send({ type: 'ping', nonce });
    const last = await client.until((m) => m.type === 'pong' && m.nonce === 119);
    assert.equal(last.type, 'pong', 'hello (1) + 119 pings fit in the default 120-message window');
    client.send({ type: 'ping', nonce: 120 });
    const error = await client.until((m) => m.type === 'error');
    assert.equal(error.type === 'error' && error.code, 'rate_limited');
    assert.equal(await client.closed, 4008);
  } finally {
    await limited.close();
  }
  const open = await createHub({
    scene, plan, dataDir: freshDir(), token: TOKEN, port: 0, clock: false, wsRateLimit: false,
  });
  try {
    const client = await Client.watch(open.wsUrl, 'unlimited', { token: TOKEN });
    for (let nonce = 1; nonce <= 130; nonce += 1) client.send({ type: 'ping', nonce });
    const last = await client.until((m) => m.type === 'pong' && m.nonce === 130);
    assert.equal(last.type, 'pong');
    assert.equal(client.inbox.some((m) => m.type === 'error'), false);
    client.drop();
  } finally {
    await open.close();
  }
});
