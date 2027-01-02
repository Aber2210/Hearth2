// F12-02 / NFR-S 远程中继字节配额与单帧上限（WU-100）：帧/字节固定窗口配额单元语义、每连接/每通道/全局
// 字节配额（跨角色共享/多通道隔离）、被拒不计、钳制与单帧 maxPayload 1009/关闭开关。
import assert from 'node:assert/strict';
import test from 'node:test';
import { WebSocket } from 'ws';
import {
  createRelay, DEFAULT_RELAY_CHANNEL_RATE_LIMIT_MAX_BYTES, DEFAULT_RELAY_GLOBAL_RATE_LIMIT_MAX_BYTES,
  DEFAULT_RELAY_MAX_FRAME_BYTES, DEFAULT_RELAY_RATE_LIMIT_MAX_BYTES, RELAY_CLOSE_RATE_LIMITED, relayEndpoint,
} from '../src/relay.ts';
import { createRelayFrameQuota } from '../src/relayQuota.ts';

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

test('F12 relay frame quota counts frames and bytes per window and clamps invalid options', () => {
  let clock = 1000;
  const quota = createRelayFrameQuota({ maxMessages: 2, maxBytes: 5, windowMs: 60_000, now: () => clock });
  assert.equal(quota.check(3), true);
  assert.equal(quota.check(3), false, 'byte total would exceed the limit and rejected frames are not counted');
  assert.equal(quota.check(2), true);
  assert.equal(quota.check(1), false, 'message count is exhausted');
  clock += 60_000;
  assert.equal(quota.check(5), true, 'a new window resets bytes and frames');
  assert.equal(quota.check(1), false, 'second frame in the new window exceeds bytes 5+1 > 5');
  const clamped = createRelayFrameQuota({ maxMessages: 0, maxBytes: 0, windowMs: 5, now: () => clock });
  assert.equal(clamped.check(1), true, 'clamped to 1 frame / 1 byte / 1000 ms');
  assert.equal(clamped.check(0), false);
  clock += 999;
  assert.equal(clamped.check(0), false);
  clock += 1;
  assert.equal(clamped.check(1), true);
  assert.equal(DEFAULT_RELAY_MAX_FRAME_BYTES, 256 * 1024);
  assert.equal(DEFAULT_RELAY_RATE_LIMIT_MAX_BYTES, 8 * 1024 * 1024);
  assert.equal(DEFAULT_RELAY_CHANNEL_RATE_LIMIT_MAX_BYTES, 32 * 1024 * 1024);
  assert.equal(DEFAULT_RELAY_GLOBAL_RATE_LIMIT_MAX_BYTES, 64 * 1024 * 1024);
});

test('F12 relay per-connection byte quota closes the sender with 4429 and drops the over-limit frame', async () => {
  const limited: Array<[string, string]> = [];
  const forwarded: string[] = [];
  const relay = await createRelay({
    port: 0, globalRateLimit: false, channelRateLimit: false,
    rateLimit: { maxMessages: 10, maxBytes: 5, windowMs: 60_000 },
    onRateLimited: (role, channel) => limited.push([role, channel]),
    onForward: (_from, data) => forwarded.push(data),
  });
  try {
    const a = await pair(relay.url, 'bytes-conn');
    await waitFor(() => relay.status().some((item) => item.channel === 'bytes-conn' && item.hub && item.viewer), '连接通道就绪');
    a.viewer.send('123');
    await waitFor(() => a.hubInbox.length === 1, '首帧 3 字节转发');
    const viewerClosed = closedCode(a.viewer);
    const hubClosed = closedCode(a.hub);
    a.viewer.send('456');
    assert.equal(await viewerClosed, RELAY_CLOSE_RATE_LIMITED);
    assert.equal(await hubClosed, 4000);
    assert.deepEqual(limited, [['viewer', 'bytes-conn']]);
    assert.deepEqual(forwarded, ['123']);
    assert.equal(a.hubInbox.includes('456'), false);
  } finally {
    await relay.close();
  }
});

test('F12 relay channel byte quota is shared by both roles while another channel keeps its own bytes', async () => {
  const limited: Array<[string, string]> = [];
  const forwarded: string[] = [];
  const relay = await createRelay({
    port: 0, rateLimit: false, globalRateLimit: false, maxConnections: false, maxChannels: false,
    channelRateLimit: { maxMessages: 10, maxBytes: 5, windowMs: 60_000 },
    onRateLimited: (role, channel) => limited.push([role, channel]),
    onForward: (_from, data) => forwarded.push(data),
  });
  try {
    const a = await pair(relay.url, 'bytes-a');
    const b = await pair(relay.url, 'bytes-b');
    await waitFor(() => relay.status().some((item) => item.channel === 'bytes-a' && item.hub && item.viewer)
      && relay.status().some((item) => item.channel === 'bytes-b' && item.hub && item.viewer), '两字节通道就绪');
    a.viewer.send('12');
    await waitFor(() => a.hubInbox.length === 1, '通道 A viewer 2 字节转发');
    a.hub.send('345');
    await waitFor(() => a.viewerInbox.length === 1, '通道 A hub 3 字节转发累计 5');
    b.viewer.send('other');
    await waitFor(() => b.hubInbox.length === 1, '通道 B 独立 5 字节配额');
    const viewerClosed = closedCode(a.viewer);
    const hubClosed = closedCode(a.hub);
    a.viewer.send('x');
    assert.equal(await viewerClosed, RELAY_CLOSE_RATE_LIMITED);
    assert.equal(await hubClosed, 4000);
    assert.equal(b.viewer.readyState, WebSocket.OPEN);
    assert.deepEqual(limited, [['viewer', 'bytes-a']]);
    assert.deepEqual(forwarded, ['12', '345', 'other']);
    assert.equal(a.hubInbox.includes('x'), false);
    b.hub.close();
    b.viewer.close();
  } finally {
    await relay.close();
  }
});

test('F12 relay global byte quota is shared across channels and roles', async () => {
  const limited: Array<[string, string]> = [];
  const forwarded: string[] = [];
  const relay = await createRelay({
    port: 0, rateLimit: false, channelRateLimit: false, maxConnections: false, maxChannels: false,
    globalRateLimit: { maxMessages: 10, maxBytes: 5, windowMs: 60_000 },
    onRateLimited: (role, channel) => limited.push([role, channel]),
    onForward: (_from, data) => forwarded.push(data),
  });
  try {
    const a = await pair(relay.url, 'global-bytes-a');
    const b = await pair(relay.url, 'global-bytes-b');
    await waitFor(() => relay.status().some((item) => item.channel === 'global-bytes-a' && item.hub && item.viewer)
      && relay.status().some((item) => item.channel === 'global-bytes-b' && item.hub && item.viewer), '两全局字节通道就绪');
    a.viewer.send('123');
    await waitFor(() => a.hubInbox.length === 1, '全局首帧 3 字节');
    b.hub.send('45');
    await waitFor(() => b.viewerInbox.length === 1, '全局第二帧 2 字节累计 5');
    const bViewerClosed = closedCode(b.viewer);
    const bHubClosed = closedCode(b.hub);
    b.viewer.send('x');
    assert.equal(await bViewerClosed, RELAY_CLOSE_RATE_LIMITED);
    assert.equal(await bHubClosed, 4000);
    assert.equal(a.viewer.readyState, WebSocket.OPEN);
    assert.equal(a.hub.readyState, WebSocket.OPEN);
    assert.deepEqual(limited, [['viewer', 'global-bytes-b']]);
    assert.deepEqual(forwarded, ['123', '45']);
    a.hub.close();
    a.viewer.close();
  } finally {
    await relay.close();
  }
});

test('F12 relay single-frame byte limit closes oversized frames with 1009 and can be disabled', async () => {
  const limited: Array<[string, string]> = [];
  const relay = await createRelay({
    port: 0, maxFrameBytes: 8, rateLimit: false, globalRateLimit: false, channelRateLimit: false,
    onRateLimited: (role, channel) => limited.push([role, channel]),
  });
  try {
    const a = await pair(relay.url, 'frame-limit');
    await waitFor(() => relay.status().some((item) => item.channel === 'frame-limit' && item.hub && item.viewer), '单帧限制通道就绪');
    a.viewer.send('12345678');
    await waitFor(() => a.hubInbox.length === 1, '恰好 8 字节帧转发');
    const viewerClosed = closedCode(a.viewer);
    const hubClosed = closedCode(a.hub);
    a.viewer.send('123456789');
    assert.equal(await viewerClosed, 1009, 'ws maxPayload violation closes with 1009');
    assert.equal(await hubClosed, 4000, 'peer is closed through the existing drop path');
    assert.equal(a.hubInbox.includes('123456789'), false);
    assert.deepEqual(limited, [], 'maxPayload close bypasses the frame quota callback');
  } finally {
    await relay.close();
  }
  const off = await createRelay({
    port: 0, maxFrameBytes: false, rateLimit: false, globalRateLimit: false, channelRateLimit: false,
  });
  try {
    const { hub, viewer, hubInbox } = await pair(off.url, 'frame-limit-off');
    await waitFor(() => off.status().some((item) => item.channel === 'frame-limit-off' && item.hub && item.viewer), '关闭单帧限制通道就绪');
    const large = 'x'.repeat(300_000);
    viewer.send(large);
    await waitFor(() => hubInbox[0]?.length === large.length, '关闭单帧限制后 300 KB 帧转发', 10000);
    assert.equal(viewer.readyState, WebSocket.OPEN);
    assert.equal(hub.readyState, WebSocket.OPEN);
    hub.close();
    viewer.close();
  } finally {
    await off.close();
  }
});
