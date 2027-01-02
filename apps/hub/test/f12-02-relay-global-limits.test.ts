// F12-02 / NFR-S 远程中继全局连接/通道上限与全局限流（WU-095）：全局连接与通道上限（503 拒绝、关闭释放）、
// 跨连接/角色的全局固定窗口帧配额（4429 关闭且不转发、对端 4000、回调观测）与关闭开关/默认值。
import assert from 'node:assert/strict';
import test from 'node:test';
import { WebSocket } from 'ws';
import {
  createRelay, DEFAULT_RELAY_GLOBAL_RATE_LIMIT_MAX, DEFAULT_RELAY_MAX_CHANNELS, DEFAULT_RELAY_MAX_CONNECTIONS,
  RELAY_CLOSE_RATE_LIMITED, relayEndpoint,
} from '../src/relay.ts';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check: () => boolean, what: string, timeoutMs = 5000): Promise<void> {
  const began = Date.now();
  while (!check()) {
    if (Date.now() - began > timeoutMs) throw new Error(`等待超时：${what}`);
    await sleep(10);
  }
}

const open = (url: string): Promise<WebSocket> => new Promise((resolve, reject) => {
  const ws = new WebSocket(url);
  ws.addEventListener('open', () => resolve(ws), { once: true });
  ws.addEventListener('error', () => reject(new Error(`无法连接中继：${url}`)), { once: true });
});

const closedCode = (ws: WebSocket): Promise<number> => new Promise((resolve) => {
  ws.addEventListener('close', (event) => resolve(event.code), { once: true });
});

const refusedStatus = (url: string): Promise<string> => new Promise((resolve) => {
  let done = false;
  const finish = (value: string): void => {
    if (done) return;
    done = true;
    resolve(value);
  };
  const ws = new WebSocket(url);
  ws.on('unexpected-response', (_req, res) => {
    res.resume();
    finish(`status:${res.statusCode ?? 0}`);
    ws.terminate();
  });
  ws.on('open', () => {
    finish('open');
    ws.close();
  });
  ws.on('error', (error) => finish(`error:${error.message}`));
});

async function pair(relayUrl: string, channel: string): Promise<{
  hub: WebSocket; viewer: WebSocket; hubInbox: string[]; viewerInbox: string[];
}> {
  const hub = await open(relayEndpoint(relayUrl, channel, 'hub'));
  const hubInbox: string[] = [];
  hub.addEventListener('message', (event) => hubInbox.push(String(event.data)));
  const viewer = await open(relayEndpoint(relayUrl, channel, 'viewer'));
  const viewerInbox: string[] = [];
  viewer.addEventListener('message', (event) => viewerInbox.push(String(event.data)));
  return { hub, viewer, hubInbox, viewerInbox };
}

test('F12 relay global connection cap rejects upgrades with 503, clamps zero to one and releases slots', async () => {
  assert.equal(DEFAULT_RELAY_MAX_CONNECTIONS, 64);
  assert.equal(DEFAULT_RELAY_MAX_CHANNELS, 32);
  assert.equal(DEFAULT_RELAY_GLOBAL_RATE_LIMIT_MAX, 6000);
  const relay = await createRelay({ port: 0, maxConnections: 1, rateLimit: false, globalRateLimit: false });
  try {
    const first = await open(relayEndpoint(relay.url, 'cap-one', 'hub'));
    await waitFor(() => relay.status().some((item) => item.channel === 'cap-one' && item.hub), '首连接建立');
    assert.equal(await refusedStatus(relayEndpoint(relay.url, 'cap-two', 'hub')), 'status:503');
    const firstClosed = closedCode(first);
    first.close();
    await firstClosed;
    await waitFor(() => relay.status().every((item) => item.channel !== 'cap-one'), '首通道清理');
    const second = await open(relayEndpoint(relay.url, 'cap-two', 'hub'));
    await waitFor(() => relay.status().some((item) => item.channel === 'cap-two' && item.hub), '释放后可连接');
    const secondClosed = closedCode(second);
    second.close();
    await secondClosed;
  } finally {
    await relay.close();
  }
  const clamped = await createRelay({ port: 0, maxConnections: 0, rateLimit: false, globalRateLimit: false });
  try {
    const only = await open(relayEndpoint(clamped.url, 'clamp-one', 'hub'));
    await waitFor(() => clamped.status().some((item) => item.channel === 'clamp-one' && item.hub), '钳制首连接');
    assert.equal(await refusedStatus(relayEndpoint(clamped.url, 'clamp-two', 'hub')), 'status:503');
    const onlyClosed = closedCode(only);
    only.close();
    await onlyClosed;
  } finally {
    await clamped.close();
  }
});

test('F12 relay global channel cap rejects new channels but still allows existing ones until empty', async () => {
  const relay = await createRelay({
    port: 0, maxChannels: 1, maxConnections: false, rateLimit: false, globalRateLimit: false,
  });
  try {
    const hubA = await open(relayEndpoint(relay.url, 'chan-a', 'hub'));
    const viewerA = await open(relayEndpoint(relay.url, 'chan-a', 'viewer'));
    await waitFor(() => relay.status().some((item) => item.channel === 'chan-a' && item.hub && item.viewer), '通道 A 就绪');
    assert.equal(await refusedStatus(relayEndpoint(relay.url, 'chan-b', 'hub')), 'status:503');
    const extraHubClosed = await new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(relayEndpoint(relay.url, 'chan-a', 'hub'));
      let opened = false;
      ws.on('open', () => { opened = true; });
      ws.on('close', (code) => resolve(code));
      ws.on('error', (error) => { if (!opened) reject(error); });
    });
    assert.equal(extraHubClosed, 4409, '既有通道升级不被 503，按 hub_exists 关闭');
    const hubAClosed = closedCode(hubA);
    viewerA.close();
    assert.equal(await hubAClosed, 4000, 'viewer 关闭通知对端');
    await waitFor(() => relay.status().every((item) => item.channel !== 'chan-a'), '空通道释放');
    const hubB = await open(relayEndpoint(relay.url, 'chan-b', 'hub'));
    await waitFor(() => relay.status().some((item) => item.channel === 'chan-b' && item.hub), '释放后新通道允许');
    const hubBClosed = closedCode(hubB);
    hubB.close();
    await hubBClosed;
  } finally {
    await relay.close();
  }
});

test('F12 relay global frame quota is shared across channels/roles, closes only the sender and can be disabled', async () => {
  const limited: Array<[string, string]> = [];
  const forwarded: string[] = [];
  const relay = await createRelay({
    port: 0, rateLimit: false, maxConnections: false, maxChannels: false,
    globalRateLimit: { maxMessages: 2, windowMs: 60_000 },
    onRateLimited: (role, channel) => limited.push([role, channel]),
    onForward: (_from, data) => forwarded.push(data),
  });
  try {
    const a = await pair(relay.url, 'global-a');
    const b = await pair(relay.url, 'global-b');
    await waitFor(() => relay.status().some((item) => item.channel === 'global-a' && item.hub && item.viewer)
      && relay.status().some((item) => item.channel === 'global-b' && item.hub && item.viewer), '两通道就绪');
    a.viewer.send('one');
    await waitFor(() => a.hubInbox.length === 1, '第一帧转发');
    b.hub.send('two');
    await waitFor(() => b.viewerInbox.length === 1, '第二帧跨角色转发');
    const aViewerClosed = closedCode(a.viewer);
    const aHubClosed = closedCode(a.hub);
    a.viewer.send('three');
    assert.equal(await aViewerClosed, RELAY_CLOSE_RATE_LIMITED);
    assert.equal(await aHubClosed, 4000, '对端收到 4000');
    assert.equal(b.viewer.readyState, WebSocket.OPEN, '其他通道连接保持');
    assert.deepEqual(limited, [['viewer', 'global-a']]);
    assert.deepEqual(forwarded, ['one', 'two']);
    assert.equal(a.hubInbox.includes('three'), false, '超全局配额帧不转发');
    await waitFor(() => relay.status().every((item) => item.channel !== 'global-a'), '超限通道清理');
    b.hub.close();
    b.viewer.close();
  } finally {
    await relay.close();
  }
  const off = await createRelay({ port: 0, rateLimit: false, globalRateLimit: false });
  try {
    const channel = 'global-off';
    const { hub, viewer, hubInbox } = await pair(off.url, channel);
    await waitFor(() => off.status().some((item) => item.channel === channel && item.hub && item.viewer), '关闭全局配额通道');
    for (let index = 0; index < 4; index += 1) viewer.send(`frame-${index}`);
    await waitFor(() => hubInbox.length === 4, '关闭全局配额后全部转发');
    assert.equal(viewer.readyState, WebSocket.OPEN);
    hub.close();
    viewer.close();
  } finally {
    await off.close();
  }
});
