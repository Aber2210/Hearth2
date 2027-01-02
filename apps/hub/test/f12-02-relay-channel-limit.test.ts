// F12-02 / NFR-S 远程中继按通道帧配额（WU-099）：默认 3000 帧/60 s、hub/viewer 同通道共享固定窗口、
// 超限仅关闭发送连接（4429）并通知对端 4000、不转发超限帧、其他通道不受影响、钳制与关闭开关。
import assert from 'node:assert/strict';
import test from 'node:test';
import { WebSocket } from 'ws';
import {
  createRelay, DEFAULT_RELAY_CHANNEL_RATE_LIMIT_MAX, RELAY_CLOSE_RATE_LIMITED, relayEndpoint,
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

test('F12 relay channel quota is shared across hub and viewer and does not affect other channels', async () => {
  assert.equal(DEFAULT_RELAY_CHANNEL_RATE_LIMIT_MAX, 3000);
  const limited: Array<[string, string]> = [];
  const forwarded: string[] = [];
  const relay = await createRelay({
    port: 0, rateLimit: false, globalRateLimit: false, maxConnections: false, maxChannels: false,
    channelRateLimit: { maxMessages: 2, windowMs: 60_000 },
    onRateLimited: (role, channel) => limited.push([role, channel]),
    onForward: (_from, data) => forwarded.push(data),
  });
  try {
    const a = await pair(relay.url, 'channel-a');
    const b = await pair(relay.url, 'channel-b');
    await waitFor(() => relay.status().some((item) => item.channel === 'channel-a' && item.hub && item.viewer)
      && relay.status().some((item) => item.channel === 'channel-b' && item.hub && item.viewer), '两通道就绪');
    a.viewer.send('one');
    await waitFor(() => a.hubInbox.length === 1, 'viewer 首帧转发');
    a.hub.send('two');
    await waitFor(() => a.viewerInbox.length === 1, 'hub 第二帧转发');
    b.viewer.send('other');
    await waitFor(() => b.hubInbox.length === 1, '其他通道不受通道配额影响');
    const aViewerClosed = closedCode(a.viewer);
    const aHubClosed = closedCode(a.hub);
    a.viewer.send('three');
    assert.equal(await aViewerClosed, RELAY_CLOSE_RATE_LIMITED);
    assert.equal(await aHubClosed, 4000, '对端收到 4000');
    assert.equal(RELAY_CLOSE_RATE_LIMITED, 4429);
    assert.equal(b.viewer.readyState, WebSocket.OPEN, '其他通道连接保持');
    assert.deepEqual(limited, [['viewer', 'channel-a']]);
    assert.deepEqual(forwarded, ['one', 'two', 'other']);
    assert.equal(a.hubInbox.includes('three'), false, '超通道配额帧不转发');
    await waitFor(() => relay.status().every((item) => item.channel !== 'channel-a'), '超限通道清理');
    b.hub.close();
    b.viewer.close();
  } finally {
    await relay.close();
  }
});

test('F12 relay channel quota clamps options and can be disabled', async () => {
  const limited: Array<[string, string]> = [];
  const forwarded: string[] = [];
  const relay = await createRelay({
    port: 0, rateLimit: false, globalRateLimit: false, maxConnections: false,
    channelRateLimit: { maxMessages: 0, windowMs: 5 },
    onRateLimited: (role, channel) => limited.push([role, channel]),
    onForward: (_from, data) => forwarded.push(data),
  });
  try {
    const { hub, viewer, hubInbox } = await pair(relay.url, 'clamp-channel');
    await waitFor(() => relay.status().some((item) => item.channel === 'clamp-channel' && item.hub && item.viewer), '钳制通道就绪');
    viewer.send('first');
    await waitFor(() => hubInbox.length === 1, '首帧转发');
    const viewerClosed = closedCode(viewer);
    const hubClosed = closedCode(hub);
    viewer.send('second');
    assert.equal(await viewerClosed, RELAY_CLOSE_RATE_LIMITED);
    assert.equal(await hubClosed, 4000);
    assert.deepEqual(limited, [['viewer', 'clamp-channel']]);
    assert.deepEqual(forwarded, ['first']);
    assert.equal(hubInbox.includes('second'), false);
  } finally {
    await relay.close();
  }
  const off = await createRelay({
    port: 0, rateLimit: false, globalRateLimit: false, maxConnections: false, channelRateLimit: false,
  });
  try {
    const { hub, viewer, hubInbox, viewerInbox } = await pair(off.url, 'off-channel');
    await waitFor(() => off.status().some((item) => item.channel === 'off-channel' && item.hub && item.viewer), '关闭通道配额通道就绪');
    viewer.send('v0');
    await waitFor(() => hubInbox.length === 1, 'v0 转发');
    hub.send('h1');
    await waitFor(() => viewerInbox.length === 1, 'h1 转发');
    viewer.send('v2');
    await waitFor(() => hubInbox.length === 2, 'v2 转发');
    hub.send('h3');
    await waitFor(() => viewerInbox.length === 2, 'h3 转发');
    assert.deepEqual(hubInbox, ['v0', 'v2']);
    assert.deepEqual(viewerInbox, ['h1', 'h3']);
    assert.equal(viewer.readyState, WebSocket.OPEN);
    assert.equal(hub.readyState, WebSocket.OPEN);
    hub.close();
    viewer.close();
  } finally {
    await off.close();
  }
});
