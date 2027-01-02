// F12-02 / NFR-S 远程中继连接帧限流（WU-076）：中继每条连接独立固定窗口、超限 4429 关闭且不转发超限帧、通知对端 4000、回调观测与关闭开关。
import assert from 'node:assert/strict';
import test from 'node:test';
import { WebSocket } from 'ws';
import { createRelay, RELAY_CLOSE_RATE_LIMITED, relayEndpoint } from '../src/relay.ts';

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

test('F12 relay closes a viewer with 4429 after exceeding its inbound frame limit and drops the over-limit frame', async () => {
  const limited: Array<[string, string]> = [];
  const forwarded: Array<{ from: string; data: string }> = [];
  const relay = await createRelay({
    port: 0, rateLimit: { maxMessages: 2, windowMs: 60_000 },
    onRateLimited: (role, channel) => limited.push([role, channel]),
    onForward: (from, data) => forwarded.push({ from, data }),
  });
  try {
    const channel = 'limit-viewer';
    const { hub, viewer, hubInbox, viewerInbox } = await pair(relay.url, channel);
    await waitFor(() => relay.status().some((s) => s.channel === channel && s.hub && s.viewer), '通道就绪');
    const hubClosed = closedCode(hub);
    const viewerClosed = closedCode(viewer);
    viewer.send('one');
    viewer.send('two');
    await waitFor(() => hubInbox.length === 2, '前两帧转发');
    assert.deepEqual(hubInbox, ['one', 'two']);
    viewer.send('three');
    assert.equal(await viewerClosed, RELAY_CLOSE_RATE_LIMITED);
    assert.equal(RELAY_CLOSE_RATE_LIMITED, 4429);
    assert.equal(await hubClosed, 4000, 'the peer is told the other side closed');
    assert.deepEqual(limited, [['viewer', channel]]);
    assert.deepEqual(forwarded.map((item) => item.data), ['one', 'two']);
    assert.equal(hubInbox.includes('three'), false, 'the over-limit frame is never forwarded');
    assert.deepEqual(viewerInbox, []);
    await waitFor(() => relay.status().every((s) => s.channel !== channel), '空通道清理');
  } finally {
    await relay.close();
  }
});

test('F12 relay limits hub frames with clamped options and can disable the limit', async () => {
  const limited: Array<[string, string]> = [];
  const relay = await createRelay({
    port: 0, rateLimit: { maxMessages: 0, windowMs: 5 },
    onRateLimited: (role, channel) => limited.push([role, channel]),
  });
  try {
    const channel = 'limit-hub';
    const { hub, viewer, viewerInbox } = await pair(relay.url, channel);
    await waitFor(() => relay.status().some((s) => s.channel === channel && s.hub && s.viewer), '通道就绪');
    const hubClosed = closedCode(hub);
    const viewerClosed = closedCode(viewer);
    hub.send('a');
    await waitFor(() => viewerInbox.length === 1, '首帧转发');
    hub.send('b');
    assert.equal(await hubClosed, RELAY_CLOSE_RATE_LIMITED);
    assert.equal(await viewerClosed, 4000);
    assert.deepEqual(limited, [['hub', channel]]);
    assert.deepEqual(viewerInbox, ['a']);
  } finally {
    await relay.close();
  }
  const openRelay = await createRelay({ port: 0, rateLimit: false });
  try {
    const channel = 'limit-off';
    const { hub, viewer, hubInbox } = await pair(openRelay.url, channel);
    await waitFor(() => openRelay.status().some((s) => s.channel === channel && s.hub && s.viewer), '通道就绪');
    for (let index = 0; index < 5; index += 1) viewer.send(`frame-${index}`);
    await waitFor(() => hubInbox.length === 5, '关闭限流后全部转发');
    assert.deepEqual(hubInbox, ['frame-0', 'frame-1', 'frame-2', 'frame-3', 'frame-4']);
    assert.equal(viewer.readyState, WebSocket.OPEN);
    hub.close();
    viewer.close();
  } finally {
    await openRelay.close();
  }
});
